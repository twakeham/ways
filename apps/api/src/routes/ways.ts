import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { emptyGraph, flowGraphSchema, type FlowGraph } from '@ways/schema';
import { exportMermaid, graphAssetIds, graphToText, importMermaid, validateGraph } from '@ways/engine';
import { prisma } from '../db';
import { type AuthUser, isAdmin, requireUser } from '../lib/auth';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { approverIds, audit, notify } from '../lib/events';
import { folderMap, RESPONSIBLE_TYPES, responsibleName, responsibleUserIds, reviewLeadDays, reviewSchedule } from '../lib/review';
import { approveReview, DIRECT_COMMENT, hasChanges } from './reviews';
import { atLeast, canViewWay, folderAccess, loadWay, requireFolder } from '../lib/permissions';
import { assertNameFree, folderPaths, loadFolderPaths, rememberPath, resolvePath, wayPath } from '../lib/paths';
import { withLayoutMode } from '../lib/graph';
import { reachableWays, subflowInfos, validateWay } from '../lib/subflows';
import { storage } from '../lib/storage';
import { parse } from '../lib/validate';

export const LOCK_MS = 2 * 60_000;

const lockActive = (d: { lockedById: string | null; lockExpiresAt: Date | null }) => !!d.lockedById && !!d.lockExpiresAt && d.lockExpiresAt > new Date();

async function setTags(wayId: string, tags: string[]) {
  const names = [...new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 30);
  await prisma.wayTag.deleteMany({ where: { wayId } });
  if (!names.length) return;
  // Insert-if-missing is atomic (unlike upsert), so concurrent requests adding the same new tag don't clash.
  await prisma.tag.createMany({ data: names.map((name) => ({ name })), skipDuplicates: true });
  const ids = await prisma.tag.findMany({ where: { name: { in: names } }, select: { id: true } });
  await prisma.wayTag.createMany({ data: ids.map((t) => ({ wayId, tagId: t.id })), skipDuplicates: true });
}

/** Rebuilds the full-text search document from metadata and the latest published version. */
export async function refreshSearchText(wayId: string) {
  const way = await prisma.way.findUniqueOrThrow({ where: { id: wayId }, include: { tags: { include: { tag: true } } } });
  const version = way.latestVersion ? await prisma.version.findUnique({ where: { wayId_number: { wayId, number: way.latestVersion } } }) : null;
  const text = [way.description, way.tags.map((t) => t.tag.name).join(' '), version ? graphToText(version.graph as unknown as FlowGraph) : ''].join('\n');
  await prisma.way.update({ where: { id: wayId }, data: { searchText: text } });
}

async function listWays(user: AuthUser, q: { folderId?: string; tag?: string; q?: string; includeArchived?: boolean }) {
  const { levels, archived } = await folderAccess(user);
  const [folders, lead] = await Promise.all([folderMap(), reviewLeadDays()]);
  let ids: string[] | undefined;
  const snippets = new Map<string, string>();
  if (q.q?.trim()) {
    const term = q.q.trim();
    const rows = await prisma.$queryRaw<{ id: string; rank: number; snippet: string }[]>`
      SELECT id,
        ts_rank(to_tsvector('english', title || ' ' || "searchText"), websearch_to_tsquery('english', ${term})) AS rank,
        ts_headline('english', "searchText", websearch_to_tsquery('english', ${term}), 'MaxWords=20, MinWords=8, StartSel=<<, StopSel=>>') AS snippet
      FROM "Way"
      WHERE to_tsvector('english', title || ' ' || "searchText") @@ websearch_to_tsquery('english', ${term})
         OR title ILIKE ${'%' + term.replace(/[%_\\]/g, (c) => '\\' + c) + '%'}
      ORDER BY rank DESC
      LIMIT 200`;
    ids = rows.map((r) => r.id);
    rows.forEach((r) => snippets.set(r.id, r.snippet));
  }
  const ways = await prisma.way.findMany({
    where: {
      id: ids ? { in: ids } : undefined,
      folderId: q.folderId || undefined,
      status: q.includeArchived ? undefined : 'active',
      tags: q.tag ? { some: { tag: { name: q.tag.toLowerCase() } } } : undefined,
    },
    include: {
      tags: { include: { tag: true } },
      owner: { select: { name: true } },
      draft: { select: { state: true, lockedById: true, lockExpiresAt: true, updatedAt: true } },
    },
    orderBy: { title: 'asc' },
  });
  const paths = folderPaths(folders.values());
  const out = ways
    .filter((w) => canViewWay(levels.get(w.folderId) ?? null, w))
    // Ways in archived folders are hidden (managers see them only when asking for archived items).
    .filter((w) => !archived.has(w.folderId) || (q.includeArchived && atLeast(levels.get(w.folderId) ?? null, 'manage')))
    .map((w) => {
      const level = levels.get(w.folderId)!;
      const canEdit = atLeast(level, 'edit');
      return {
        id: w.id,
        title: w.title,
        description: w.description,
        folderId: w.folderId,
        path: wayPath(paths, w),
        status: w.status,
        latestVersion: w.latestVersion,
        tags: w.tags.map((t) => t.tag.name),
        ownerName: w.owner.name,
        updatedAt: w.updatedAt,
        canEdit,
        draftState: canEdit ? w.draft?.state : undefined,
        // Periodic-review state is shown to people who can edit (not to followers).
        review: canEdit ? (({ state, dueAt }) => ({ state, dueAt }))(reviewSchedule(w, folders, new Date(), lead)) : undefined,
        snippet: snippets.get(w.id),
      };
    });
  if (ids) out.sort((a, b) => ids!.indexOf(a.id) - ids!.indexOf(b.id));
  return out;
}

export async function wayRoutes(app: FastifyInstance) {
  app.get('/ways', async (req) => {
    const user = requireUser(req);
    const q = req.query as { folderId?: string; tag?: string; q?: string; includeArchived?: string };
    return listWays(user, { ...q, includeArchived: q.includeArchived === '1' });
  });

  app.get('/search', async (req) => {
    const user = requireUser(req);
    const { q } = req.query as { q?: string };
    if (!q?.trim()) return [];
    return listWays(user, { q });
  });

  /** Resolves a readable link path to a folder or Way the user can see; `path` is its current (canonical) path. */
  app.get('/resolve', async (req) => {
    const user = requireUser(req);
    const { path } = req.query as { path?: string };
    const found = path ? await resolvePath(path) : null;
    if (!found) throw notFound('Nothing found at this link');
    if (found.kind === 'way') await loadWay(user, found.id);
    else await requireFolder(user, found.id, 'view', { allowArchived: true });
    return found;
  });

  app.get('/tags', async (req) => {
    requireUser(req);
    return (await prisma.tag.findMany({ orderBy: { name: 'asc' }, where: { ways: { some: {} } } })).map((t) => t.name);
  });

  app.post('/ways', async (req) => {
    const user = requireUser(req);
    const body = parse(
      z.object({ folderId: z.string(), title: z.string().trim().min(1).max(200), description: z.string().max(2000).default(''), tags: z.array(z.string()).default([]) }),
      req.body,
    );
    await requireFolder(user, body.folderId, 'edit');
    await assertNameFree(body.folderId, body.title);
    const way = await prisma.way.create({
      data: {
        folderId: body.folderId,
        title: body.title,
        description: body.description,
        ownerId: user.id,
        draft: { create: { graph: emptyGraph() as unknown as Prisma.InputJsonValue, updatedById: user.id } },
      },
    });
    await setTags(way.id, body.tags);
    await refreshSearchText(way.id);
    await audit(user.id, 'way.created', 'way', way.id, { title: way.title });
    return { id: way.id };
  });

  app.get('/ways/:id', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { way, level } = await loadWay(user, id);
    const canEdit = atLeast(level, 'edit');
    const [tags, owner, versions, draft, pendingReviews, lastReview, folders, responsible, lead, responsibleIds] = await Promise.all([
      prisma.wayTag.findMany({ where: { wayId: id }, include: { tag: true } }),
      prisma.user.findUnique({ where: { id: way.ownerId }, select: { name: true } }),
      prisma.version.findMany({ where: { wayId: id }, orderBy: { number: 'desc' }, select: { number: true, title: true, publishedAt: true, publishedById: true, submittedById: true } }),
      canEdit ? prisma.draft.findUnique({ where: { wayId: id } }) : null,
      prisma.review.findMany({ where: { wayId: id, status: 'pending' }, select: { id: true, kind: true, settings: true, submittedById: true, createdAt: true } }),
      canEdit ? prisma.review.findFirst({ where: { wayId: id, kind: { not: 'settings' }, status: { in: ['approved', 'rejected'] } }, orderBy: { decidedAt: 'desc' } }) : null,
      folderMap(),
      responsibleName(way),
      reviewLeadDays(),
      responsibleUserIds(way),
    ]);
    const userIds = [...new Set([...versions.flatMap((v) => [v.publishedById, v.submittedById]), draft?.lockedById, lastReview?.reviewerId].filter(Boolean) as string[])];
    const names = new Map((await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    const schedule = reviewSchedule(way, folders, new Date(), lead);
    const pendingSettings = pendingReviews.find((r) => r.kind === 'settings');
    const pendingChange = pendingReviews.find((r) => r.kind !== 'settings');
    const canStartPeriodic = canEdit && !!way.latestVersion && schedule.effectiveMonths > 0 && draft?.state === 'editing' && !pendingChange;
    return {
      id: way.id,
      title: way.title,
      description: way.description,
      folderId: way.folderId,
      path: wayPath(folderPaths(folders.values()), way),
      layoutMode: way.layoutMode,
      allowResume: way.allowResume,
      status: way.status,
      latestVersion: way.latestVersion,
      ownerId: way.ownerId,
      ownerName: owner?.name,
      tags: tags.map((t) => t.tag.name),
      level,
      canEdit,
      review: {
        ...schedule,
        responsibleType: way.reviewResponsibleType,
        responsibleId: way.reviewResponsibleId,
        responsibleName: responsible,
        isResponsible: responsibleIds.includes(user.id),
        canStart: canStartPeriodic,
        // The draft has unpublished edits that a periodic review would include.
        draftHasChanges: canStartPeriodic ? await hasChanges(id, way.latestVersion!, draft!.graph as unknown as FlowGraph, way.title) : false,
      },
      // Approvers can't approve their own submissions, so the same person on both sides means an admin published directly.
      versions: versions.map((v) => ({ ...v, direct: v.publishedById === v.submittedById, publishedByName: names.get(v.publishedById), submittedByName: names.get(v.submittedById) })),
      draft: draft
        ? {
            state: draft.state,
            updatedAt: draft.updatedAt,
            lock: lockActive(draft) ? { userId: draft.lockedById, userName: names.get(draft.lockedById!), expiresAt: draft.lockExpiresAt } : null,
          }
        : undefined,
      pendingReview: pendingChange ?? null,
      pendingSettingsReview: pendingSettings ? { id: pendingSettings.id, settings: pendingSettings.settings } : null,
      lastDecision: lastReview
        ? { status: lastReview.status, comment: lastReview.comment, reviewerName: names.get(lastReview.reviewerId ?? ''), decidedAt: lastReview.decidedAt, reviewId: lastReview.id }
        : null,
    };
  });

  app.patch('/ways/:id', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { way } = await loadWay(user, id, 'edit');
    const body = parse(
      z.object({
        title: z.string().trim().min(1).max(200).optional(),
        description: z.string().max(2000).optional(),
        tags: z.array(z.string()).optional(),
        folderId: z.string().optional(),
        ownerId: z.string().optional(),
        layoutMode: z.enum(['auto', 'manual']).optional(),
        allowResume: z.boolean().optional(),
      }),
      req.body,
    );
    if (body.folderId) await requireFolder(user, body.folderId, 'edit');
    if (body.ownerId && !(await prisma.user.count({ where: { id: body.ownerId, disabledAt: null } }))) throw badRequest('Owner not found');
    const next = { folderId: body.folderId ?? way.folderId, title: body.title ?? way.title };
    const moved = next.folderId !== way.folderId || next.title !== way.title;
    if (moved) await assertNameFree(next.folderId, next.title, { wayId: id });
    await prisma.way.update({ where: { id }, data: { title: body.title, description: body.description, folderId: body.folderId, ownerId: body.ownerId, layoutMode: body.layoutMode, allowResume: body.allowResume } });
    if (moved) {
      const paths = await loadFolderPaths();
      await rememberPath('way', id, wayPath(paths, way), wayPath(paths, next));
    }
    if (body.tags) await setTags(id, body.tags);
    await refreshSearchText(id);
    await audit(user.id, 'way.updated', 'way', id, body);
    return { ok: true };
  });

  /** Proposes new periodic-review settings; they apply only once an approver approves (no self-approval). */
  app.post('/ways/:id/review-settings', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { way } = await loadWay(user, id, 'edit');
    const body = parse(
      z.object({
        reviewIntervalMonths: z.number().int().min(0).max(120).nullable(),
        reviewResponsibleType: z.enum(RESPONSIBLE_TYPES),
        reviewResponsibleId: z.string().nullable().default(null),
        note: z.string().max(4000).default(''),
        /** Admins: apply straight away instead of asking an approver. */
        direct: z.boolean().default(false),
      }),
      req.body,
    );
    if (body.direct && !isAdmin(user)) throw forbidden('Only admins can change review settings without approval');
    const { note, direct, ...settings } = { ...body, reviewResponsibleId: body.reviewResponsibleType === 'owner' ? null : body.reviewResponsibleId };
    if (settings.reviewResponsibleType === 'user' && !(await prisma.user.count({ where: { id: settings.reviewResponsibleId ?? '', disabledAt: null } })))
      throw badRequest('Choose the responsible user');
    if (settings.reviewResponsibleType === 'group' && !(await prisma.userGroup.count({ where: { id: settings.reviewResponsibleId ?? '' } }))) throw badRequest('Choose the responsible group');
    if (
      settings.reviewIntervalMonths === way.reviewIntervalMonths &&
      settings.reviewResponsibleType === way.reviewResponsibleType &&
      settings.reviewResponsibleId === way.reviewResponsibleId
    )
      throw badRequest('These are already the review settings');
    if (await prisma.review.count({ where: { wayId: id, kind: 'settings', status: 'pending' } })) throw conflict('A review-settings change is already awaiting approval');
    const review = await prisma.review.create({
      data: {
        wayId: id,
        kind: 'settings',
        baseVersionNumber: way.latestVersion,
        snapshot: {},
        // Keep the settings in force at submission so a decided review still shows what changed.
        settings: {
          ...settings,
          previous: { reviewIntervalMonths: way.reviewIntervalMonths, reviewResponsibleType: way.reviewResponsibleType, reviewResponsibleId: way.reviewResponsibleId },
        } as unknown as Prisma.InputJsonValue,
        title: way.title,
        submittedById: user.id,
        note,
      },
    });
    await audit(user.id, 'review.submitted', 'way', id, { reviewId: review.id, kind: 'settings', settings, direct });
    if (direct) return { id: review.id, ...(await approveReview(review, user, DIRECT_COMMENT, true)) };
    await notify((await approverIds()).filter((a) => a !== user.id), 'review_submitted', { reviewId: review.id, wayId: id, wayTitle: way.title, byName: user.name, kind: 'settings' });
    return { id: review.id };
  });

  app.post('/ways/:id/archive', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await loadWay(user, id, 'edit');
    const { archived } = parse(z.object({ archived: z.boolean() }), req.body);
    await prisma.way.update({ where: { id }, data: { status: archived ? 'archived' : 'active' } });
    await audit(user.id, archived ? 'way.archived' : 'way.unarchived', 'way', id);
    return { ok: true };
  });

  // ---------- Draft ----------

  app.get('/ways/:id/draft', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await loadWay(user, id, 'edit');
    const draft = await prisma.draft.findUniqueOrThrow({ where: { wayId: id } });
    return { graph: draft.graph, state: draft.state, updatedAt: draft.updatedAt };
  });

  async function requireLock(user: AuthUser, wayId: string) {
    const draft = await prisma.draft.findUniqueOrThrow({ where: { wayId } });
    if (draft.state !== 'editing') throw conflict('This draft is in review and cannot be edited');
    if (!lockActive(draft) || draft.lockedById !== user.id) throw conflict('You no longer hold the edit lock. Reopen the editor to continue.', { code: 'lock_lost' });
    return draft;
  }

  app.put('/ways/:id/draft', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await loadWay(user, id, 'edit');
    const body = parse(z.object({ graph: flowGraphSchema }), req.body);
    await requireLock(user, id);
    const updatedAt = new Date();
    await prisma.draft.update({
      where: { wayId: id },
      data: { graph: body.graph as unknown as Prisma.InputJsonValue, updatedAt, updatedById: user.id, lockExpiresAt: new Date(Date.now() + LOCK_MS) },
    });
    return { updatedAt };
  });

  app.post('/ways/:id/draft/validate', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await loadWay(user, id, 'edit');
    const draft = await prisma.draft.findUniqueOrThrow({ where: { wayId: id } });
    return validateWay(id, draft.graph as unknown as FlowGraph);
  });

  /** For the editor: what each called Way (latest published) offers — inputs, outcomes and the Ways it calls. */
  app.get('/ways/:id/subflow-info', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await loadWay(user, id, 'edit');
    const ids = String((req.query as { ids?: string }).ids ?? '').split(',').filter(Boolean).slice(0, 50);
    return subflowInfos(ids);
  });

  /**
   * A called Way's graph (latest published, or `?version=`), for previews and Browse steps. Allowed when
   * it is reachable through sub-flows from this Way's latest version (or its draft, for editors).
   */
  app.get('/ways/:id/subflow-graph/:calledId', async (req) => {
    const user = requireUser(req);
    const { id, calledId } = req.params as { id: string; calledId: string };
    const { way, level } = await loadWay(user, id);
    const roots: FlowGraph[] = [];
    if (way.latestVersion) roots.push((await prisma.version.findUniqueOrThrow({ where: { wayId_number: { wayId: id, number: way.latestVersion } } })).graph as unknown as FlowGraph);
    if (atLeast(level, 'edit')) roots.push((await prisma.draft.findUniqueOrThrow({ where: { wayId: id } })).graph as unknown as FlowGraph);
    if (!(await reachableWays(roots)).has(calledId)) throw notFound('Sub-flow not found');
    const target = await prisma.way.findUnique({ where: { id: calledId }, select: { latestVersion: true, layoutMode: true, status: true } });
    const number = Number((req.query as { version?: string }).version) || target?.latestVersion;
    const v = number ? await prisma.version.findUnique({ where: { wayId_number: { wayId: calledId, number } } }) : null;
    if (!v || (!(req.query as { version?: string }).version && target?.status !== 'active')) throw notFound('This sub-flow is not published');
    return { way: { wayId: calledId, version: v.number, title: v.title }, graph: withLayoutMode(v.graph as unknown as FlowGraph, target?.layoutMode ?? 'auto') };
  });

  app.post('/ways/:id/draft/lock', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await loadWay(user, id, 'edit');
    const now = new Date();
    // Atomic acquire: only if free, expired, or already ours.
    const updated = await prisma.draft.updateMany({
      where: { wayId: id, state: 'editing', OR: [{ lockedById: null }, { lockExpiresAt: { lt: now } }, { lockedById: user.id }] },
      data: { lockedById: user.id, lockExpiresAt: new Date(now.getTime() + LOCK_MS) },
    });
    if (updated.count === 0) {
      const draft = await prisma.draft.findUniqueOrThrow({ where: { wayId: id } });
      if (draft.state !== 'editing') throw conflict('This draft is in review and cannot be edited', { code: 'in_review' });
      const holder = await prisma.user.findUnique({ where: { id: draft.lockedById! }, select: { name: true } });
      throw conflict(`Being edited by ${holder?.name ?? 'another user'}`, { code: 'locked', userId: draft.lockedById, userName: holder?.name });
    }
    return { ok: true, expiresAt: new Date(now.getTime() + LOCK_MS) };
  });

  app.post('/ways/:id/draft/heartbeat', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await loadWay(user, id, 'edit');
    await requireLock(user, id);
    await prisma.draft.update({ where: { wayId: id }, data: { lockExpiresAt: new Date(Date.now() + LOCK_MS) } });
    return { ok: true };
  });

  app.delete('/ways/:id/draft/lock', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { way } = await loadWay(user, id, 'edit');
    const force = (req.query as { force?: string }).force === '1';
    const draft = await prisma.draft.findUniqueOrThrow({ where: { wayId: id } });
    if (draft.lockedById && draft.lockedById !== user.id) {
      if (!force) return { ok: true };
      if (!isAdmin(user)) throw forbidden('Only admins can break another user’s lock');
      await notify([draft.lockedById], 'lock_broken', { wayId: id, wayTitle: way.title, byName: user.name });
      await audit(user.id, 'draft.lock_broken', 'way', id, { holder: draft.lockedById });
    }
    await prisma.draft.update({ where: { wayId: id }, data: { lockedById: null, lockExpiresAt: null } });
    return { ok: true };
  });

  app.post('/ways/:id/draft/restore/:number', async (req) => {
    const user = requireUser(req);
    const { id, number } = req.params as { id: string; number: string };
    await loadWay(user, id, 'edit');
    await requireLock(user, id);
    const v = await prisma.version.findUnique({ where: { wayId_number: { wayId: id, number: Number(number) } } });
    if (!v) throw notFound('Version not found');
    await prisma.draft.update({ where: { wayId: id }, data: { graph: v.graph as Prisma.InputJsonValue, updatedAt: new Date(), updatedById: user.id } });
    await audit(user.id, 'draft.restored', 'way', id, { version: v.number });
    return { graph: v.graph };
  });

  // ---------- Versions ----------

  app.get('/ways/:id/versions/:number', async (req) => {
    const user = requireUser(req);
    const { id, number } = req.params as { id: string; number: string };
    const { way } = await loadWay(user, id);
    const v = await prisma.version.findUnique({ where: { wayId_number: { wayId: id, number: Number(number) } } });
    if (!v) throw notFound('Version not found');
    return { number: v.number, title: v.title, graph: withLayoutMode(v.graph as unknown as FlowGraph, way.layoutMode), publishedAt: v.publishedAt };
  });

  // ---------- Import / export ----------

  async function graphFor(user: AuthUser, wayId: string, source: string | undefined): Promise<{ graph: FlowGraph; title: string }> {
    const { way, level } = await loadWay(user, wayId);
    if (!source || source === 'draft') {
      if (!atLeast(level, 'edit')) throw forbidden();
      const d = await prisma.draft.findUniqueOrThrow({ where: { wayId } });
      return { graph: d.graph as unknown as FlowGraph, title: way.title };
    }
    const n = source === 'latest' ? way.latestVersion : Number(source);
    const v = n ? await prisma.version.findUnique({ where: { wayId_number: { wayId, number: n } } }) : null;
    if (!v) throw notFound('Version not found');
    return { graph: v.graph as unknown as FlowGraph, title: v.title };
  }

  const safeFilename = (s: string) => s.replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-') || 'way';

  app.get('/ways/:id/export/mermaid', async (req, reply) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { graph, title } = await graphFor(user, id, (req.query as { source?: string }).source);
    reply.header('content-type', 'text/plain; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="${safeFilename(title)}.mmd"`);
    return exportMermaid(graph);
  });

  app.post('/ways/:id/draft/import/mermaid', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await loadWay(user, id, 'edit');
    const { text } = parse(z.object({ text: z.string().min(1).max(500_000) }), req.body);
    return importMermaid(text);
  });

  app.get('/ways/:id/export/bundle', async (req, reply) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { graph, title } = await graphFor(user, id, (req.query as { source?: string }).source);
    const way = await prisma.way.findUniqueOrThrow({ where: { id }, include: { tags: { include: { tag: true } } } });
    const assets = await prisma.asset.findMany({ where: { id: { in: graphAssetIds(graph) }, wayId: id } });
    const assetData = [];
    for (const a of assets) {
      const stream = await storage.get(a.key);
      const buf = Buffer.concat(await stream.toArray());
      assetData.push({ id: a.id, filename: a.filename, mimeType: a.mimeType, data: buf.toString('base64') });
    }
    reply.header('content-disposition', `attachment; filename="${safeFilename(title)}.ways.json"`);
    return { format: 'ways-bundle', formatVersion: 1, way: { title, description: way.description, tags: way.tags.map((t) => t.tag.name) }, graph, assets: assetData };
  });

  app.post('/ways/import/bundle', { bodyLimit: 500 * 1024 * 1024 }, async (req) => {
    const user = requireUser(req);
    const body = parse(
      z.object({
        folderId: z.string(),
        /** Overrides the bundle's title, e.g. to import a copy next to the original. */
        title: z.string().trim().min(1).max(200).optional(),
        bundle: z.object({
          format: z.literal('ways-bundle'),
          formatVersion: z.literal(1),
          way: z.object({ title: z.string().min(1), description: z.string().default(''), tags: z.array(z.string()).default([]) }),
          graph: flowGraphSchema,
          assets: z.array(z.object({ id: z.string(), filename: z.string(), mimeType: z.string(), data: z.string() })).default([]),
        }),
      }),
      req.body,
    );
    await requireFolder(user, body.folderId, 'edit');
    const title = body.title ?? body.bundle.way.title;
    await assertNameFree(body.folderId, title);
    const way = await prisma.way.create({
      data: { folderId: body.folderId, title, layoutMode: body.bundle.graph.layout?.mode === 'manual' ? 'manual' : 'auto', description: body.bundle.way.description, ownerId: user.id },
    });
    const idMap = new Map<string, string>();
    for (const a of body.bundle.assets) {
      const buf = Buffer.from(a.data, 'base64');
      const asset = await prisma.asset.create({
        data: { wayId: way.id, key: `${way.id}/${crypto.randomUUID()}`, filename: a.filename, mimeType: a.mimeType, size: buf.length, uploadedById: user.id },
      });
      await storage.put(asset.key, buf, a.mimeType);
      idMap.set(a.id, asset.id);
    }
    // Remap asset references inside node content.
    const json = JSON.stringify(body.bundle.graph).replace(/"assetId":"([^"]+)"/g, (m, old) => (idMap.has(old) ? `"assetId":"${idMap.get(old)}"` : m));
    await prisma.draft.create({ data: { wayId: way.id, graph: JSON.parse(json), updatedById: user.id } });
    await setTags(way.id, body.bundle.way.tags);
    await refreshSearchText(way.id);
    await audit(user.id, 'way.imported', 'way', way.id);
    return { id: way.id };
  });

  // ---------- Run history (authors) ----------

  app.get('/ways/:id/runs', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await loadWay(user, id, 'edit');
    const q = req.query as { status?: string; userId?: string; version?: string; outcome?: string };
    const runs = await prisma.run.findMany({
      where: {
        wayId: id,
        status: q.status || undefined,
        userId: q.userId || undefined,
        outcome: q.outcome || undefined,
        version: q.version ? { number: Number(q.version) } : undefined,
      },
      include: { user: { select: { name: true, email: true } }, version: { select: { number: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    });
    return runs.map((r) => ({
      id: r.id,
      userName: r.user.name,
      userEmail: r.user.email,
      version: r.version.number,
      status: r.status,
      outcome: r.outcome,
      startedAt: r.startedAt,
      updatedAt: r.updatedAt,
      completedAt: r.completedAt,
    }));
  });
}
