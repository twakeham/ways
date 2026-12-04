import type { FlowGraph } from '@ways/schema';
import { graphAssetIds } from '@ways/engine';
import { prisma } from './db';
import { notify } from './lib/events';
import { archivedFolderIds } from './lib/permissions';
import { folderMap, responsibleUserIds, reviewLeadDays, reviewSchedule } from './lib/review';
import { deleteAsset } from './routes/assets';

const DAY = 86400_000;
export const ABANDON_AFTER_DAYS = 30;
export const ORPHAN_ASSET_DAYS = 7;

/** Marks stale runs abandoned, applies run retention, and purges unreferenced draft assets. */
export async function runMaintenance(log: (msg: string) => void = console.log) {
  const now = Date.now();

  const abandoned = await prisma.run.updateMany({
    where: { status: 'in_progress', updatedAt: { lt: new Date(now - ABANDON_AFTER_DAYS * DAY) } },
    data: { status: 'abandoned' },
  });

  const settings = await prisma.settings.findUnique({ where: { id: 1 } });
  let purgedRuns = 0;
  if (settings?.runRetentionDays) {
    const r = await prisma.run.deleteMany({
      where: { status: { in: ['completed', 'abandoned'] }, updatedAt: { lt: new Date(now - settings.runRetentionDays * DAY) } },
    });
    purgedRuns = r.count;
  }

  // Orphaned assets: older than 7 days and not referenced by the draft, any pending review, or any version.
  const candidates = await prisma.asset.findMany({ where: { wayId: { not: null }, createdAt: { lt: new Date(now - ORPHAN_ASSET_DAYS * DAY) } } });
  const byWay = new Map<string, typeof candidates>();
  for (const a of candidates) (byWay.get(a.wayId!) ?? byWay.set(a.wayId!, []).get(a.wayId!)!).push(a);
  let purgedAssets = 0;
  for (const [wayId, assets] of byWay) {
    const [draft, versions, reviews] = await Promise.all([
      prisma.draft.findUnique({ where: { wayId }, select: { graph: true } }),
      prisma.version.findMany({ where: { wayId }, select: { graph: true } }),
      prisma.review.findMany({ where: { wayId, status: 'pending' }, select: { snapshot: true } }),
    ]);
    const used = new Set([draft?.graph, ...versions.map((v) => v.graph), ...reviews.map((r) => r.snapshot)].filter(Boolean).flatMap((g) => graphAssetIds(g as unknown as FlowGraph)));
    for (const a of assets) {
      if (!used.has(a.id)) {
        await deleteAsset(a.id);
        purgedAssets++;
      }
    }
  }

  await prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await prisma.passwordResetToken.deleteMany({ where: { expiresAt: { lt: new Date(now - DAY) } } });

  if (abandoned.count || purgedRuns || purgedAssets) log(`[maintenance] abandoned ${abandoned.count} runs, purged ${purgedRuns} runs, ${purgedAssets} assets`);
  const reminders = await sendReviewReminders();
  if (reminders) log(`[maintenance] sent ${reminders} periodic-review reminders`);
}

/**
 * Notifies the responsible party when a Way's periodic review is due soon (within the lead days), on
 * the due date, and then weekly while overdue. The stage is remembered in Way.reviewReminderKey so
 * each reminder is sent once; approval resets it. Ways with a review already in progress are skipped.
 */
export async function sendReviewReminders(now = new Date()): Promise<number> {
  const [ways, folders, lead, archivedFolders] = await Promise.all([
    prisma.way.findMany({
      where: { status: 'active', latestVersion: { not: null }, reviews: { none: { status: 'pending', kind: { in: ['change', 'periodic'] } } } },
      select: { id: true, title: true, folderId: true, ownerId: true, latestVersion: true, lastApprovedAt: true, reviewIntervalMonths: true, reviewResponsibleType: true, reviewResponsibleId: true, reviewReminderKey: true },
    }),
    folderMap(),
    reviewLeadDays(),
    prisma.folder.findMany({ select: { id: true, parentId: true, archivedAt: true } }).then(archivedFolderIds),
  ]);
  let sent = 0;
  for (const way of ways) {
    if (archivedFolders.has(way.folderId)) continue;
    const s = reviewSchedule(way, folders, now, lead);
    if ((s.state !== 'due_soon' && s.state !== 'overdue') || !s.dueAt) continue;
    const due = s.dueAt.toISOString().slice(0, 10);
    const weeksOver = Math.floor((now.getTime() - s.dueAt.getTime()) / (7 * DAY));
    const key = s.state === 'due_soon' ? `soon:${due}` : weeksOver < 1 ? `due:${due}` : `overdue:${due}:${weeksOver}`;
    if (key === way.reviewReminderKey) continue;
    const recipients = await responsibleUserIds(way);
    if (recipients.length) await notify(recipients, 'review_due', { wayId: way.id, wayTitle: way.title, dueAt: s.dueAt, overdue: s.state === 'overdue' });
    await prisma.way.update({ where: { id: way.id }, data: { reviewReminderKey: key } });
    sent++;
  }
  return sent;
}

export function scheduleMaintenance(log: (msg: string) => void) {
  const tick = () => runMaintenance(log).catch((e) => log(`[maintenance] failed: ${e}`));
  setTimeout(tick, 30_000);
  return setInterval(tick, 6 * 3600_000);
}
