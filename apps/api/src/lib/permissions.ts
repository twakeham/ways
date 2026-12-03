import type { PermissionLevel } from '@ways/schema';
import { prisma } from '../db';
import { type AuthUser, isAdmin, isApprover, isAuthor } from './auth';
import { forbidden, notFound } from './errors';

export type Level = PermissionLevel | null;
const RANK: Record<PermissionLevel, number> = { view: 1, edit: 2, manage: 3 };

export const atLeast = (have: Level, need: PermissionLevel) => !!have && RANK[have] >= RANK[need];
const maxLevel = (a: Level, b: Level): Level => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b);

interface FolderRow {
  id: string;
  parentId: string | null;
  inheritPermissions: boolean;
  permissions: { principalType: string; principalId: string; level: string }[];
}

/**
 * Effective permission per folder. Grants are additive from the folder up its ancestors until a folder
 * that breaks inheritance. If the chain reaches the top without a break, the default applies:
 * everyone can view, authors can edit. Non-authors are capped at view. Admins manage everything.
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
    if (!isAuthor(user) && level) level = 'view';
    out.set(f.id, level);
  }
  return out;
}

export async function folderLevels(user: AuthUser): Promise<Map<string, Level>> {
  const folders = await prisma.folder.findMany({ select: { id: true, parentId: true, inheritPermissions: true, permissions: true } });
  return computeLevels(user, folders);
}

export async function folderLevel(user: AuthUser, folderId: string): Promise<Level> {
  return (await folderLevels(user)).get(folderId) ?? null;
}

export async function requireFolder(user: AuthUser, folderId: string, need: PermissionLevel) {
  const level = await folderLevel(user, folderId);
  if (level === null) throw notFound('Folder not found');
  if (!atLeast(level, need)) throw forbidden();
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
  const level = await folderLevel(user, way.folderId);
  // Approvers must be able to see unpublished Ways in order to review them.
  const approverAccess = isApprover(user) && atLeast(level, 'view');
  if (!canViewWay(level, way) && !approverAccess) throw notFound('Way not found');
  if (!atLeast(level, need)) throw forbidden();
  return { way, level: level! };
}
