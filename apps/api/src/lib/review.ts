import { prisma } from '../db';

export const DEFAULT_REVIEW_LEAD_DAYS = 30;
export const RESPONSIBLE_TYPES = ['owner', 'user', 'group'] as const;
export type ResponsibleType = (typeof RESPONSIBLE_TYPES)[number];

export interface ReviewSettings {
  reviewIntervalMonths: number | null;
  reviewResponsibleType: ResponsibleType;
  reviewResponsibleId: string | null;
}

type FolderLite = { id: string; parentId: string | null; name: string; reviewIntervalMonths: number | null };

/** The folder default for a folder: its own interval, or the nearest ancestor's (null = none set). */
export function folderDefaultInterval(folderId: string, folders: Map<string, FolderLite>): { months: number; folderId: string; folderName: string } | null {
  for (let f = folders.get(folderId), n = 0; f && n < 100; f = f.parentId ? folders.get(f.parentId) : undefined, n++) {
    if (f.reviewIntervalMonths != null) return { months: f.reviewIntervalMonths, folderId: f.id, folderName: f.name };
  }
  return null;
}

export function addMonths(d: Date, months: number) {
  const out = new Date(d);
  out.setUTCMonth(out.getUTCMonth() + months);
  return out;
}

export type ReviewState = 'none' | 'not_published' | 'ok' | 'due_soon' | 'overdue';

export interface ReviewSchedule {
  /** The Way's own setting (null = use folder default). */
  intervalMonths: number | null;
  /** The interval that applies (0 = no periodic review). */
  effectiveMonths: number;
  /** Where the effective interval comes from. */
  source: 'way' | 'folder' | 'none';
  inheritedFrom: { folderId: string; folderName: string; months: number } | null;
  lastApprovedAt: Date | null;
  dueAt: Date | null;
  state: ReviewState;
}

export function reviewSchedule(
  way: { folderId: string; reviewIntervalMonths: number | null; lastApprovedAt: Date | null; latestVersion: number | null },
  folders: Map<string, FolderLite>,
  now = new Date(),
  leadDays = DEFAULT_REVIEW_LEAD_DAYS,
): ReviewSchedule {
  const inherited = folderDefaultInterval(way.folderId, folders);
  const source = way.reviewIntervalMonths != null ? 'way' : inherited ? 'folder' : 'none';
  const effectiveMonths = way.reviewIntervalMonths ?? inherited?.months ?? 0;
  const base = { intervalMonths: way.reviewIntervalMonths, effectiveMonths, source, inheritedFrom: inherited, lastApprovedAt: way.lastApprovedAt } as const;
  if (!effectiveMonths) return { ...base, dueAt: null, state: 'none' };
  if (!way.latestVersion || !way.lastApprovedAt) return { ...base, dueAt: null, state: 'not_published' };
  const dueAt = addMonths(way.lastApprovedAt, effectiveMonths);
  const days = (dueAt.getTime() - now.getTime()) / 86_400_000;
  return { ...base, dueAt, state: days < 0 ? 'overdue' : days <= leadDays ? 'due_soon' : 'ok' };
}

export async function folderMap(): Promise<Map<string, FolderLite>> {
  const folders = await prisma.folder.findMany({ select: { id: true, parentId: true, name: true, reviewIntervalMonths: true } });
  return new Map(folders.map((f) => [f.id, f]));
}

/** Admin setting: how many days before the due date reminders start (and "due soon" begins). */
export async function reviewLeadDays(): Promise<number> {
  return (await prisma.settings.findUnique({ where: { id: 1 }, select: { reviewLeadDays: true } }))?.reviewLeadDays ?? DEFAULT_REVIEW_LEAD_DAYS;
}

/** Names for responsible parties, for listing many Ways at once. */
export async function responsibleNamer() {
  const [users, groups] = await Promise.all([prisma.user.findMany({ select: { id: true, name: true } }), prisma.userGroup.findMany({ select: { id: true, name: true } })]);
  const u = new Map(users.map((x) => [x.id, x.name]));
  const g = new Map(groups.map((x) => [x.id, x.name]));
  return (way: { ownerId: string; reviewResponsibleType: string; reviewResponsibleId: string | null }) =>
    way.reviewResponsibleType === 'group' && way.reviewResponsibleId
      ? (g.get(way.reviewResponsibleId) ?? 'Unknown group')
      : (u.get(way.reviewResponsibleType === 'user' && way.reviewResponsibleId ? way.reviewResponsibleId : way.ownerId) ?? 'Unknown user');
}

/** User ids responsible for a Way's periodic review (owner, a named user, or a group's members). */
export async function responsibleUserIds(way: { ownerId: string; reviewResponsibleType: string; reviewResponsibleId: string | null }): Promise<string[]> {
  if (way.reviewResponsibleType === 'user' && way.reviewResponsibleId) return [way.reviewResponsibleId];
  if (way.reviewResponsibleType === 'group' && way.reviewResponsibleId) {
    const members = await prisma.userGroupMember.findMany({ where: { groupId: way.reviewResponsibleId }, select: { userId: true } });
    return members.map((m) => m.userId);
  }
  return [way.ownerId];
}

export async function responsibleName(way: { ownerId: string; reviewResponsibleType: string; reviewResponsibleId: string | null }): Promise<string> {
  if (way.reviewResponsibleType === 'group' && way.reviewResponsibleId)
    return (await prisma.userGroup.findUnique({ where: { id: way.reviewResponsibleId }, select: { name: true } }))?.name ?? 'Unknown group';
  const id = way.reviewResponsibleType === 'user' && way.reviewResponsibleId ? way.reviewResponsibleId : way.ownerId;
  return (await prisma.user.findUnique({ where: { id }, select: { name: true } }))?.name ?? 'Unknown user';
}
