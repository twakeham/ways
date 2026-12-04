import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { FlowGraph } from '@ways/schema';
import { diffGraphs, hasErrors, validateGraph } from '@ways/engine';
import { prisma } from '../db';
import { isAdmin, isApprover, requireAdmin, requireApprover, requireUser } from '../lib/auth';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { approverIds, audit, notify } from '../lib/events';
import { archivedFolderIds, atLeast, folderLevels, loadWay } from '../lib/permissions';
import { folderMap, responsibleName, responsibleNamer, reviewLeadDays, reviewSchedule, type ReviewSettings } from '../lib/review';
import { parse } from '../lib/validate';
import { refreshSearchText } from './ways';
import { validateWay } from '../lib/subflows';

/** Whether a graph/title differs from a published version (ignoring layout-only moves). */
export async function hasChanges(wayId: string, versionNumber: number, graph: FlowGraph, title: string) {
  const latest = await prisma.version.findUniqueOrThrow({ where: { wayId_number: { wayId, number: versionNumber } } });
  const d = diffGraphs(latest.graph as unknown as FlowGraph, graph);
  return !!(d.summary.added || d.summary.removed || d.summary.changed) || latest.title !== title;
}

export const DIRECT_COMMENT = 'Published directly (admin)';

type Approver = { id: string; name: string };
type ReviewRow = Awaited<ReturnType<typeof prisma.review.findUniqueOrThrow>>;

/**
 * Approves a pending review: applies settings, signs off an unchanged periodic review, or publishes a new
 * version. `direct` means an admin is publishing their own change without review: the submitter is told
 * nothing (they did it) and the Way's owner is notified instead.
 */
export async function approveReview(review: ReviewRow, user: Approver, comment: string | undefined, direct = false) {
  const id = review.id;
  const now = new Date();
  const recipients = direct ? (await prisma.way.findUniqueOrThrow({ where: { id: review.wayId }, select: { ownerId: true } })).ownerId : review.submittedById;
  const tell = async (payload: Record<string, unknown>) => {
    if (recipients !== user.id) await notify([recipients], 'review_approved', { reviewId: id, wayId: review.wayId, wayTitle: review.title, byName: user.name, direct, ...payload });
  };
  const decided = { status: 'approved', reviewerId: user.id, comment: comment || null, decidedAt: now };
  if (review.kind === 'settings') {
    const s = review.settings as unknown as ReviewSettings;
    await prisma.$transaction([
      prisma.way.update({
        where: { id: review.wayId },
        data: { reviewIntervalMonths: s.reviewIntervalMonths, reviewResponsibleType: s.reviewResponsibleType, reviewResponsibleId: s.reviewResponsibleId, reviewReminderKey: null },
      }),
      prisma.review.update({ where: { id }, data: decided }),
    ]);
    await tell({ kind: 'settings' });
    await audit(user.id, 'review.approved', 'way', review.wayId, { reviewId: id, kind: 'settings', settings: s, direct });
    return { version: null, settingsApplied: true };
  }
  // Periodic review with nothing changed: the approver signs off; no new version, but the cycle restarts.
  if (review.kind === 'periodic' && review.baseVersionNumber && !(await hasChanges(review.wayId, review.baseVersionNumber, review.snapshot as unknown as FlowGraph, review.title))) {
    await prisma.$transaction([
      prisma.way.update({ where: { id: review.wayId }, data: { lastApprovedAt: now, reviewReminderKey: null } }),
      prisma.draft.update({ where: { wayId: review.wayId }, data: { state: 'editing' } }),
      prisma.review.update({ where: { id }, data: decided }),
    ]);
    await tell({ kind: 'periodic', signedOff: true });
    await audit(user.id, 'review.approved', 'way', review.wayId, { reviewId: id, kind: 'periodic', signedOff: true, direct });
    return { version: null, signedOff: true };
  }
  const number = await prisma.$transaction(async (tx) => {
    const way = await tx.way.findUniqueOrThrow({ where: { id: review.wayId } });
    const n = (way.latestVersion ?? 0) + 1;
    await tx.version.create({
      data: { wayId: way.id, number: n, title: review.title, graph: review.snapshot as Prisma.InputJsonValue, publishedById: user.id, submittedById: review.submittedById },
    });
    // A new published version restarts the periodic-review cycle.
    await tx.way.update({ where: { id: way.id }, data: { latestVersion: n, lastApprovedAt: now, reviewReminderKey: null } });
    await tx.draft.update({ where: { wayId: way.id }, data: { state: 'editing' } });
    await tx.review.update({ where: { id }, data: decided });
    return n;
  });
  await refreshSearchText(review.wayId);
  await tell({ version: number });
  await audit(user.id, 'review.approved', 'way', review.wayId, { reviewId: id, version: number, direct });
  return { version: number };
}

export async function reviewRoutes(app: FastifyInstance) {
  app.post('/ways/:id/reviews', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { way } = await loadWay(user, id, 'edit');
    const { note, periodic, direct } = parse(
      z.object({ note: z.string().max(4000).default(''), periodic: z.boolean().default(false), direct: z.boolean().default(false) }),
      req.body ?? {},
    );
    if (direct && !isAdmin(user)) throw forbidden('Only admins can publish without review');
    const draft = await prisma.draft.findUniqueOrThrow({ where: { wayId: id } });
    if (draft.state !== 'editing') throw conflict('This draft is already in review');
    if (draft.lockedById && draft.lockedById !== user.id && draft.lockExpiresAt && draft.lockExpiresAt > new Date())
      throw conflict('Someone else is editing this draft');
    if (periodic && !way.latestVersion) throw badRequest('Only published Ways can have a periodic review');
    const graph = draft.graph as unknown as FlowGraph;
    const issues = await validateWay(id, graph);
    if (hasErrors(issues)) throw badRequest('Fix the validation errors before submitting', issues);
    // A periodic review may have no changes (it's then a sign-off); ordinary submissions must change something.
    if (way.latestVersion && !periodic && !(await hasChanges(id, way.latestVersion, graph, way.title))) throw badRequest('There are no changes since the published version');
    const review = await prisma.$transaction(async (tx) => {
      const r = await tx.review.create({
        data: {
          wayId: id,
          kind: periodic ? 'periodic' : 'change',
          baseVersionNumber: way.latestVersion,
          snapshot: graph as unknown as Prisma.InputJsonValue,
          title: way.title,
          submittedById: user.id,
          note,
        },
      });
      await tx.draft.update({ where: { wayId: id }, data: { state: 'in_review', lockedById: null, lockExpiresAt: null } });
      return r;
    });
    await audit(user.id, 'review.submitted', 'way', id, { reviewId: review.id, kind: review.kind, direct });
    if (direct) return { id: review.id, ...(await approveReview(review, user, DIRECT_COMMENT, true)) };
    await notify((await approverIds()).filter((a) => a !== user.id), 'review_submitted', { reviewId: review.id, wayId: id, wayTitle: way.title, byName: user.name, kind: review.kind });
    return { id: review.id };
  });

  /** Admin → Review schedule: every published Way under periodic review, most urgent first. */
  app.get('/review-schedule', async (req) => {
    requireAdmin(req);
    const [ways, folders, lead, nameOf, archived, pending] = await Promise.all([
      prisma.way.findMany({ where: { status: 'active', latestVersion: { not: null } } }),
      folderMap(),
      reviewLeadDays(),
      responsibleNamer(),
      prisma.folder.findMany({ select: { id: true, parentId: true, archivedAt: true } }).then(archivedFolderIds),
      prisma.review.findMany({ where: { status: 'pending', kind: { in: ['change', 'periodic'] } }, select: { id: true, wayId: true, kind: true } }),
    ]);
    const pendingByWay = new Map(pending.map((r) => [r.wayId, r]));
    const rank: Record<string, number> = { overdue: 0, due_soon: 1, ok: 2, not_published: 3 };
    return ways
      .filter((w) => !archived.has(w.folderId))
      .map((w) => {
        const s = reviewSchedule(w, folders, new Date(), lead);
        return {
          id: w.id,
          title: w.title,
          folderId: w.folderId,
          folderName: folders.get(w.folderId)?.name ?? '',
          responsibleType: w.reviewResponsibleType,
          responsibleName: nameOf(w),
          effectiveMonths: s.effectiveMonths,
          source: s.source,
          lastApprovedAt: s.lastApprovedAt,
          dueAt: s.dueAt,
          state: s.state,
          pendingReview: pendingByWay.get(w.id) ?? null,
        };
      })
      .filter((r) => r.effectiveMonths > 0)
      .sort((a, b) => rank[a.state] - rank[b.state] || (a.dueAt?.getTime() ?? 0) - (b.dueAt?.getTime() ?? 0));
  });

  app.get('/reviews', async (req) => {
    const user = requireUser(req);
    const q = req.query as { status?: string; wayId?: string; mine?: string };
    const levels = await folderLevels(user);
    const reviews = await prisma.review.findMany({
      where: {
        status: q.status && q.status !== 'all' ? q.status : undefined,
        wayId: q.wayId || undefined,
        submittedById: q.mine === '1' || !isApprover(user) ? user.id : undefined,
      },
      include: { way: { select: { title: true, folderId: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const visible = reviews.filter((r) => levels.get(r.way.folderId));
    const ids = [...new Set(visible.flatMap((r) => [r.submittedById, r.reviewerId]).filter(Boolean) as string[])];
    const names = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    return visible.map((r) => ({
      id: r.id,
      wayId: r.wayId,
      wayTitle: r.way.title,
      title: r.title,
      kind: r.kind,
      status: r.status,
      note: r.note,
      comment: r.comment,
      baseVersionNumber: r.baseVersionNumber,
      submittedById: r.submittedById,
      submittedByName: names.get(r.submittedById),
      reviewerName: r.reviewerId ? names.get(r.reviewerId) : null,
      createdAt: r.createdAt,
      decidedAt: r.decidedAt,
    }));
  });

  app.get('/reviews/:id', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const review = await prisma.review.findUnique({ where: { id } });
    if (!review) throw notFound();
    const { level } = await loadWay(user, review.wayId).catch(() => {
      throw notFound();
    });
    if (!isApprover(user) && review.submittedById !== user.id && !atLeast(level, 'edit')) throw forbidden();
    const base = review.baseVersionNumber
      ? await prisma.version.findUnique({ where: { wayId_number: { wayId: review.wayId, number: review.baseVersionNumber } } })
      : null;
    const names = new Map(
      (await prisma.user.findMany({ where: { id: { in: [review.submittedById, review.reviewerId ?? ''] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]),
    );
    // For settings changes: the settings in force now, and readable names for both sides.
    let settingsChange = null;
    if (review.kind === 'settings') {
      const way = await prisma.way.findUniqueOrThrow({ where: { id: review.wayId } });
      const folders = await folderMap();
      const describe = async (s: ReviewSettings) => ({
        ...s,
        responsibleName: await responsibleName({ ownerId: way.ownerId, reviewResponsibleType: s.reviewResponsibleType, reviewResponsibleId: s.reviewResponsibleId }),
        effectiveMonths: reviewSchedule({ ...way, reviewIntervalMonths: s.reviewIntervalMonths }, folders).effectiveMonths,
      });
      const proposed = review.settings as unknown as ReviewSettings & { previous?: ReviewSettings };
      const inForce = { reviewIntervalMonths: way.reviewIntervalMonths, reviewResponsibleType: way.reviewResponsibleType as ReviewSettings['reviewResponsibleType'], reviewResponsibleId: way.reviewResponsibleId };
      settingsChange = {
        // Pending: compare with what's in force now; decided: with what was in force when submitted.
        current: await describe(review.status === 'pending' ? inForce : (proposed.previous ?? inForce)),
        proposed: await describe({ reviewIntervalMonths: proposed.reviewIntervalMonths, reviewResponsibleType: proposed.reviewResponsibleType, reviewResponsibleId: proposed.reviewResponsibleId }),
      };
    }
    return {
      ...review,
      settingsChange,
      // A periodic review that changes nothing is a sign-off (no new version).
      noChanges: review.kind === 'periodic' && !!review.baseVersionNumber && !(await hasChanges(review.wayId, review.baseVersionNumber, review.snapshot as unknown as FlowGraph, review.title)),
      submittedByName: names.get(review.submittedById),
      reviewerName: review.reviewerId ? names.get(review.reviewerId) : null,
      baseGraph: base?.graph ?? null,
      baseTitle: base?.title ?? null,
      canDecide: review.status === 'pending' && isApprover(user) && review.submittedById !== user.id,
      canWithdraw: review.status === 'pending' && (review.submittedById === user.id || atLeast(level, 'edit')),
    };
  });

  async function pending(id: string) {
    const review = await prisma.review.findUnique({ where: { id } });
    if (!review) throw notFound();
    if (review.status !== 'pending') throw conflict('This review has already been decided');
    return review;
  }

  app.post('/reviews/:id/approve', async (req) => {
    const user = requireApprover(req);
    const { id } = req.params as { id: string };
    const review = await pending(id);
    await loadWay(user, review.wayId);
    if (review.submittedById === user.id) throw forbidden('You cannot approve your own submission');
    const { comment } = parse(z.object({ comment: z.string().max(4000).optional() }), req.body ?? {});
    return approveReview(review, user, comment);
  });

  app.post('/reviews/:id/reject', async (req) => {
    const user = requireApprover(req);
    const { id } = req.params as { id: string };
    const review = await pending(id);
    await loadWay(user, review.wayId);
    if (review.submittedById === user.id) throw forbidden('You cannot review your own submission');
    const { comment } = parse(z.object({ comment: z.string().trim().min(1, 'A comment is required when rejecting').max(4000) }), req.body ?? {});
    await prisma.$transaction([
      prisma.review.update({ where: { id }, data: { status: 'rejected', reviewerId: user.id, comment, decidedAt: new Date() } }),
      // Settings changes don't lock the draft, so there's nothing to unlock.
      ...(review.kind === 'settings' ? [] : [prisma.draft.update({ where: { wayId: review.wayId }, data: { state: 'editing' } })]),
    ]);
    await notify([review.submittedById], 'review_rejected', { reviewId: id, wayId: review.wayId, wayTitle: review.title, comment, byName: user.name, kind: review.kind });
    await audit(user.id, 'review.rejected', 'way', review.wayId, { reviewId: id, comment });
    return { ok: true };
  });

  app.post('/reviews/:id/withdraw', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const review = await pending(id);
    const { level } = await loadWay(user, review.wayId);
    if (review.submittedById !== user.id && !atLeast(level, 'edit')) throw forbidden();
    await prisma.$transaction([
      prisma.review.update({ where: { id }, data: { status: 'withdrawn', decidedAt: new Date() } }),
      ...(review.kind === 'settings' ? [] : [prisma.draft.update({ where: { wayId: review.wayId }, data: { state: 'editing' } })]),
    ]);
    await audit(user.id, 'review.withdrawn', 'way', review.wayId, { reviewId: id });
    return { ok: true };
  });
}
