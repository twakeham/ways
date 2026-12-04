import type { PermissionLevel } from '@ways/schema';
import { prisma } from '../db';
import { type AuthUser, isAdmin, isApprover, isAuthor } from './auth';
import { badRequest, forbidden, notFound } from './errors';

export type Level = PermissionLevel | null;
const RANK: Record<PermissionLevel, number> = { view: 1, edit: 2, manage: 3 };

export const atLeast = (have: Level, need: PermissionLevel) => !!have && RANK[have] >= RANK[need];
const maxLevel = (a: Level, b: Level): Level => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b);

interface FolderRow {
  id: string;
  parentId: string | null;
  inheritPermissions: boolean;
  ownerId?: string | null;
  permissions: { principalType: string; principalId: string; level: string }[];
}

/**
 * Effective permission per folder (view = view & run, edit = create & edit, manage = administer).
 * Grants are additive from the folder up its ancestors until a folder that breaks inheritance; if the
 * chain reaches the top without a break, the default applies: everyone can view, users with the Author
 * role can edit. Group or user grants alone are enough to edit (no Author role needed). A folder's
 * owner manages it and its whole subtree. Admins manage everything.
 */
export function computeLevels(user: AuthUser, folders: FolderRow[]): Map<string, Level> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out = new Map<string, Level>();
  const applies = (p: FolderRow['permissions'][number]) =>
    p.principalType === 'everyone' ||
    (p.principalType === 'user' && p.principalId === user.id) ||
    (p.principalType === 'group' && user.groupIds.includes(p.principalId));

  for (const f of folders) {
    if (isAdmin(user)) {
      out.set(f.id, 'manage');
      continue;
    }
    let level: Level = null;
    let cur: FolderRow | undefined = f;
    let broke = false;
    const guard = new Set<string>();
    while (cur && !guard.has(cur.id)) {
      guard.add(cur.id);
      for (const p of cur.permissions) if (applies(p)) level = maxLevel(level, p.level as PermissionLevel);
      if (!cur.inheritPermissions) {
        broke = true;
        break;
      }
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    if (!broke) level = maxLevel(level, isAuthor(user) ? 'edit' : 'view');
    // Owners administer their folder and everything beneath it, regardless of inheritance breaks.
    for (let a: FolderRow | undefined = f, n = 0; a && n < 100; a = a.parentId ? byId.get(a.parentId) : undefined, n++) {
      if (a.ownerId && a.ownerId === user.id) {
        level = 'manage';
        break;
      }
    }
    out.set(f.id, level);
  }
  return out;
}

/** Ids of folders that are archived themselves or sit beneath an archived folder. */
export function archivedFolderIds(folders: { id: string; parentId: string | null; archivedAt: Date | null }[]): Set<string> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out = new Set<string>();
  for (const f of folders) {
    for (let a: typeof f | undefined = f, n = 0; a && n < 100; a = a.parentId ? byId.get(a.parentId) : undefined, n++) {
      if (a.archivedAt) {
        out.add(f.id);
        break;
      }
    }
  }
  return out;
}

const folderSelect = { id: true, parentId: true, inheritPermissions: true, ownerId: true, archivedAt: true, permissions: true } as const;

export async function folderLevels(user: AuthUser): Promise<Map<string, Level>> {
  return computeLevels(user, await prisma.folder.findMany({ select: folderSelect }));
}

/** Levels plus the set of archived folders, from one query. */
export async function folderAccess(user: AuthUser): Promise<{ levels: Map<string, Level>; archived: Set<string> }> {
  const folders = await prisma.folder.findMany({ select: folderSelect });
  return { levels: computeLevels(user, folders), archived: archivedFolderIds(folders) };
}

export async function folderLevel(user: AuthUser, folderId: string): Promise<Level> {
  return (await folderLevels(user)).get(folderId) ?? null;
}

export async function requireFolder(user: AuthUser, folderId: string, need: PermissionLevel, opts: { allowArchived?: boolean } = {}) {
  const { levels, archived } = await folderAccess(user);
  const level = levels.get(folderId) ?? null;
  // Archived folders are invisible except to those who can manage (and so restore) them.
  if (level === null || (archived.has(folderId) && !atLeast(level, 'manage'))) throw notFound('Folder not found');
  if (!atLeast(level, need)) throw forbidden();
  if (archived.has(folderId) && !opts.allowArchived) throw badRequest('This folder is archived');
  return level;
}

/** Whether the user can see the way at all (followers: only active published ways). */
export function canViewWay(level: Level, way: { status: string; latestVersion: number | null }) {
  if (atLeast(level, 'edit')) return true;
  return atLeast(level, 'view') && way.status === 'active' && way.latestVersion != null;
}

export async function loadWay(user: AuthUser, wayId: string, need: PermissionLevel = 'view') {
  const way = await prisma.way.findUnique({ where: { id: wayId } });
  if (!way) throw notFound('Way not found');
  const { levels, archived } = await folderAccess(user);
  const level = levels.get(way.folderId) ?? null;
  // Ways in archived folders are hidden except from those who manage the folder.
  if (archived.has(way.folderId) && !atLeast(level, 'manage')) throw notFound('Way not found');
  // Approvers must be able to see unpublished Ways in order to review them.
  const approverAccess = isApprover(user) && atLeast(level, 'view');
  if (!canViewWay(level, way) && !approverAccess) throw notFound('Way not found');
  if (!atLeast(level, need)) throw forbidden();
  return { way, level: level!, folderArchived: archived.has(way.folderId) };
}
