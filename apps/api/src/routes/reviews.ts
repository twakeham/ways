import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { FlowGraph } from '@ways/schema';
import { diffGraphs, hasErrors, validateGraph } from '@ways/engine';
import { prisma } from '../db';
import { isApprover, requireApprover, requireUser } from '../lib/auth';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { approverIds, audit, notify } from '../lib/events';
import { atLeast, folderLevels, loadWay } from '../lib/permissions';
import { folderMap, responsibleName, reviewSchedule, type ReviewSettings } from '../lib/review';
import { parse } from '../lib/validate';
import { refreshSearchText } from './ways';

export async function reviewRoutes(app: FastifyInstance) {
  app.post('/ways/:id/reviews', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { way } = await loadWay(user, id, 'edit');
    const { note } = parse(z.object({ note: z.string().max(4000).default('') }), req.body ?? {});
    const draft = await prisma.draft.findUniqueOrThrow({ where: { wayId: id } });
    if (draft.state !== 'editing') throw conflict('This draft is already in review');
    if (draft.lockedById && draft.lockedById !== user.id && draft.lockExpiresAt && draft.lockExpiresAt > new Date())
      throw conflict('Someone else is editing this draft');
    const graph = draft.graph as unknown as FlowGraph;
    const issues = validateGraph(graph);
    if (hasErrors(issues)) throw badRequest('Fix the validation errors before submitting', issues);
    if (way.latestVersion) {
      const latest = await prisma.version.findUniqueOrThrow({ where: { wayId_number: { wayId: id, number: way.latestVersion } } });
      const d = diffGraphs(latest.graph as unknown as FlowGraph, graph);
      if (!d.summary.added && !d.summary.removed && !d.summary.changed && latest.title === way.title) throw badRequest('There are no changes since the published version');
    }
    const review = await prisma.$transaction(async (tx) => {
      const r = await tx.review.create({
        data: { wayId: id, baseVersionNumber: way.latestVersion, snapshot: graph as unknown as Prisma.InputJsonValue, title: way.title, submittedById: user.id, note },
      });
      await tx.draft.update({ where: { wayId: id }, data: { state: 'in_review', lockedById: null, lockExpiresAt: null } });
      return r;
    });
    await notify((await approverIds()).filter((a) => a !== user.id), 'review_submitted', { reviewId: review.id, wayId: id, wayTitle: way.title, byName: user.name });
    await audit(user.id, 'review.submitted', 'way', id, { reviewId: review.id });
    return { id: review.id };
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
    const now = new Date();
    if (review.kind === 'settings') {
      const s = review.settings as unknown as ReviewSettings;
      await prisma.$transaction([
        prisma.way.update({
          where: { id: review.wayId },
          data: { reviewIntervalMonths: s.reviewIntervalMonths, reviewResponsibleType: s.reviewResponsibleType, reviewResponsibleId: s.reviewResponsibleId, reviewReminderKey: null },
        }),
        prisma.review.update({ where: { id }, data: { status: 'approved', reviewerId: user.id, comment: comment || null, decidedAt: now } }),
      ]);
      await notify([review.submittedById], 'review_approved', { reviewId: id, wayId: review.wayId, wayTitle: review.title, kind: 'settings', byName: user.name });
      await audit(user.id, 'review.approved', 'way', review.wayId, { reviewId: id, kind: 'settings', settings: s });
      return { version: null, settingsApplied: true };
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
      await tx.review.update({ where: { id }, data: { status: 'approved', reviewerId: user.id, comment: comment || null, decidedAt: now } });
      return n;
    });
    await refreshSearchText(review.wayId);
    await notify([review.submittedById], 'review_approved', { reviewId: id, wayId: review.wayId, wayTitle: review.title, version: number, byName: user.name });
    await audit(user.id, 'review.approved', 'way', review.wayId, { reviewId: id, version: number });
    return { version: number };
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
