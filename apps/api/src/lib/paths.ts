import { prisma } from '../db';
import { badRequest, conflict } from './errors';

/**
 * Readable link paths: `/ways/{folder}/{sub-folder}/{way}` built from names, e.g. "Book a Hard-Waste
 * Collection!" → "book-a-hard-waste-collection". Names must produce distinct slugs within a parent, so
 * a path always identifies one folder or Way. Old paths are remembered (PathRedirect) when renamed/moved.
 */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

type FolderNode = { id: string; parentId: string | null; name: string };

/** Folder id → readable path (slugs joined with "/"). */
export function folderPaths(folders: Iterable<FolderNode>): Map<string, string> {
  const byId = new Map([...folders].map((f) => [f.id, f]));
  const out = new Map<string, string>();
  const pathOf = (id: string, depth = 0): string => {
    const known = out.get(id);
    if (known !== undefined) return known;
    const f = byId.get(id);
    if (!f) return '';
    const p = f.parentId && depth < 100 ? `${pathOf(f.parentId, depth + 1)}/${slugify(f.name)}` : slugify(f.name);
    out.set(id, p);
    return p;
  };
  for (const id of byId.keys()) pathOf(id);
  return out;
}

export const wayPath = (paths: Map<string, string>, way: { folderId: string; title: string }) => `${paths.get(way.folderId) ?? ''}/${slugify(way.title)}`;

export async function loadFolderPaths() {
  return folderPaths(await prisma.folder.findMany({ select: { id: true, parentId: true, name: true } }));
}

/** Rejects a name whose slug is empty or already used by another folder or Way in the same parent. */
export async function assertNameFree(parentFolderId: string | null, name: string, self: { wayId?: string; folderId?: string } = {}) {
  const slug = slugify(name);
  if (!slug) throw badRequest('Names need at least one letter or number');
  const [folders, ways] = await Promise.all([
    prisma.folder.findMany({ where: { parentId: parentFolderId, id: { not: self.folderId } }, select: { name: true } }),
    parentFolderId ? prisma.way.findMany({ where: { folderId: parentFolderId, id: { not: self.wayId } }, select: { title: true } }) : [],
  ]);
  const folder = folders.find((f) => slugify(f.name) === slug);
  if (folder) throw conflict(`There is already a folder called “${folder.name}” here`);
  const way = ways.find((w) => slugify(w.title) === slug);
  if (way) throw conflict(`There is already a Way called “${way.title}” in this folder`);
}

/** Remembers a previous path so links to it keep working after a rename or move. */
export async function rememberPath(kind: 'folder' | 'way', targetId: string, oldPath: string, newPath: string) {
  if (oldPath === newPath) return;
  await prisma.pathRedirect.upsert({ where: { path: oldPath }, create: { path: oldPath, kind, targetId }, update: { kind, targetId, createdAt: new Date() } });
}

export type Resolved = { kind: 'folder' | 'way'; id: string; path: string; rest: string[] };

/** Resolves live names only. Ways sit at the end of a folder path; anything after them is returned as `rest`. */
async function resolveLive(segments: string[]): Promise<Resolved | null> {
  const folders = await prisma.folder.findMany({ select: { id: true, parentId: true, name: true }, orderBy: { createdAt: 'asc' } });
  let parent: string | null = null;
  for (let i = 0; i < segments.length; i++) {
    const folder = folders.find((f) => f.parentId === parent && slugify(f.name) === segments[i]);
    if (folder) {
      parent = folder.id;
      continue;
    }
    if (!parent) return null;
    const ways = await prisma.way.findMany({ where: { folderId: parent }, select: { id: true, title: true }, orderBy: { createdAt: 'asc' } });
    const way = ways.find((w) => slugify(w.title) === segments[i]);
    return way ? { kind: 'way', id: way.id, path: segments.slice(0, i + 1).join('/'), rest: segments.slice(i + 1) } : null;
  }
  return parent ? { kind: 'folder', id: parent, path: segments.join('/'), rest: [] } : null;
}

/** Resolves a readable path; falls back to the longest remembered old prefix and rewrites it to the target's current path. */
export async function resolvePath(raw: string): Promise<Resolved | null> {
  const segments = raw.split('/').filter(Boolean).map((s) => s.toLowerCase());
  if (!segments.length) return null;
  const live = await resolveLive(segments);
  if (live) return live;
  const prefixes = segments.map((_, i) => segments.slice(0, i + 1).join('/'));
  const redirects = await prisma.pathRedirect.findMany({ where: { path: { in: prefixes } } });
  redirects.sort((a, b) => b.path.length - a.path.length);
  for (const r of redirects) {
    const paths = await loadFolderPaths();
    let current: string | undefined;
    if (r.kind === 'folder') current = paths.get(r.targetId);
    else {
      const way = await prisma.way.findUnique({ where: { id: r.targetId }, select: { folderId: true, title: true } });
      current = way ? wayPath(paths, way) : undefined;
    }
    if (!current || current === r.path) continue;
    const rest = segments.slice(r.path.split('/').length);
    const found = await resolveLive([...current.split('/'), ...rest]);
    if (found) return found;
  }
  return null;
}
