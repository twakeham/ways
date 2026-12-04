import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { FlowGraph, RunState } from '@ways/schema';
import { advance, coercePrefill, getChecklistItems, getInputFields, goBack, initialState, pathVariables, previousStep, RunError } from '@ways/engine';
import { prisma } from '../db';
import { type AuthUser, requireUser } from '../lib/auth';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { audit } from '../lib/events';
import { atLeast, loadWay } from '../lib/permissions';
import { withLayoutMode } from '../lib/graph';
import { parse } from '../lib/validate';

const json = (v: unknown) => v as Prisma.InputJsonValue;

async function loadRun(user: AuthUser, id: string, write: boolean) {
  const run = await prisma.run.findUnique({ where: { id }, include: { version: true, way: { select: { id: true, title: true, folderId: true, latestVersion: true, status: true, layoutMode: true } } } });
  if (!run) throw notFound('Run not found');
  if (run.userId !== user.id) {
    if (write) throw forbidden();
    const { level } = await loadWay(user, run.wayId).catch(() => {
      throw notFound('Run not found');
    });
    if (!atLeast(level, 'edit')) throw notFound('Run not found');
  }
  if (write && run.status !== 'in_progress') throw conflict('This run is finished and read-only');
  return { run, graph: run.version.graph as unknown as FlowGraph, state: run.state as unknown as RunState };
}

function context(user: { name: string; email: string }, run: { startedAt: Date }) {
  return { user: { name: user.name, email: user.email }, run: { startedAt: run.startedAt.toISOString().slice(0, 10) } };
}

function engineError(e: unknown): never {
  if (e instanceof RunError) throw badRequest(e.message, { code: e.code });
  throw e;
}

export async function runRoutes(app: FastifyInstance) {
  app.post('/ways/:id/runs', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { way, folderArchived } = await loadWay(user, id);
    if (folderArchived) throw badRequest('This Way is in an archived folder');
    if (way.status !== 'active' || !way.latestVersion) throw badRequest('This Way has not been published');
    const body = parse(
      z.object({
        prefillFromRunId: z.string().optional(),
        // Untrusted values (e.g. from a deep link's query string); coerced to the Way's input fields.
        variables: z.record(z.union([z.string().max(4000), z.array(z.string().max(4000)).max(50)])).optional(),
      }),
      req.body ?? {},
    );
    const version = await prisma.version.findUniqueOrThrow({ where: { wayId_number: { wayId: id, number: way.latestVersion } } });
    const graph = version.graph as unknown as FlowGraph;
    let prefill: Record<string, unknown> = {};
    if (body.prefillFromRunId) {
      const prev = await prisma.run.findUnique({ where: { id: body.prefillFromRunId }, include: { version: true } });
      if (!prev || prev.userId !== user.id) throw notFound('Previous run not found');
      prefill = pathVariables(prev.version.graph as unknown as FlowGraph, prev.state as unknown as RunState);
    }
    if (body.variables) prefill = { ...prefill, ...coercePrefill(graph, body.variables) };
    let state: RunState;
    try {
      state = initialState(graph, prefill);
    } catch (e) {
      engineError(e);
    }
    const run = await prisma.run.create({
      data: {
        wayId: id,
        versionId: version.id,
        userId: user.id,
        state: json(state),
        events: { create: { type: 'enter', nodeId: state.path[0] } },
      },
    });
    await audit(user.id, 'run.started', 'run', run.id, { wayId: id, version: version.number });
    return { id: run.id };
  });

  app.get('/runs', async (req) => {
    const user = requireUser(req);
    const q = req.query as { status?: string; wayId?: string };
    const runs = await prisma.run.findMany({
      where: { userId: user.id, status: q.status || undefined, wayId: q.wayId || undefined },
      include: { way: { select: { title: true, latestVersion: true } }, version: { select: { number: true, graph: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
    return runs.map((r) => {
      const state = r.state as unknown as RunState;
      const graph = r.version.graph as unknown as FlowGraph;
      const current = graph.nodes.find((n) => n.id === state.path[state.path.length - 1]);
      return {
        id: r.id,
        wayId: r.wayId,
        wayTitle: r.way.title,
        version: r.version.number,
        latestVersion: r.way.latestVersion,
        status: r.status,
        outcome: r.outcome,
        currentStepTitle: current?.title,
        stepsVisited: state.path.length,
        startedAt: r.startedAt,
        updatedAt: r.updatedAt,
        completedAt: r.completedAt,
      };
    });
  });

  app.get('/runs/:id', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { run, graph, state } = await loadRun(user, id, false);
    const events = await prisma.runEvent.findMany({ where: { runId: id }, orderBy: { at: 'asc' } });
    const owner = run.userId === user.id ? user : await prisma.user.findUniqueOrThrow({ where: { id: run.userId } });
    return {
      id: run.id,
      wayId: run.wayId,
      wayTitle: run.way.title,
      version: run.version.number,
      latestVersion: run.way.latestVersion,
      status: run.status,
      outcome: run.outcome,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      userName: owner.name,
      isOwner: run.userId === user.id,
      graph: withLayoutMode(graph, run.way.layoutMode),
      state,
      previousStep: previousStep(graph, state),
      context: context(owner, run),
      events,
    };
  });

  app.patch('/runs/:id/state', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { graph, state } = await loadRun(user, id, true);
    const body = parse(z.object({ variables: z.record(z.unknown()).optional(), checklist: z.record(z.boolean()).optional() }), req.body);
    const keys = new Set(graph.nodes.flatMap((n) => getInputFields(n.content).map((f) => f.key)));
    const itemIds = new Set(graph.nodes.flatMap((n) => getChecklistItems(n.content).map((i) => i.id)));
    const next: RunState = { ...state, variables: { ...state.variables }, checklist: { ...state.checklist } };
    for (const [k, v] of Object.entries(body.variables ?? {})) if (keys.has(k)) next.variables[k] = v;
    for (const [k, v] of Object.entries(body.checklist ?? {})) if (itemIds.has(k)) next.checklist[k] = v;
    await prisma.run.update({ where: { id }, data: { state: json(next), updatedAt: new Date() } });
    return { state: next };
  });

  app.post('/runs/:id/advance', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { run, graph, state } = await loadRun(user, id, true);
    const { edgeId } = parse(z.object({ edgeId: z.string().optional() }), req.body ?? {});
    let result: ReturnType<typeof advance>;
    try {
      result = advance(graph, state, edgeId, context(user, run));
    } catch (e) {
      engineError(e);
    }
    const complete = result.transitions.find((t) => t.type === 'complete');
    await prisma.$transaction([
      prisma.run.update({
        where: { id },
        data: {
          state: json(result.state),
          updatedAt: new Date(),
          ...(complete ? { status: 'completed', outcome: String(complete.data?.outcome ?? ''), completedAt: new Date() } : {}),
        },
      }),
      prisma.runEvent.createMany({
        data: result.transitions.map((t) => ({ runId: id, type: t.type, nodeId: t.nodeId, edgeId: t.edgeId, data: t.data ? json(t.data) : undefined })),
      }),
    ]);
    if (complete) await audit(user.id, 'run.completed', 'run', id, { outcome: complete.data?.outcome });
    return { state: result.state, transitions: result.transitions, status: complete ? 'completed' : 'in_progress', previousStep: previousStep(graph, result.state) };
  });

  app.post('/runs/:id/back', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { graph, state } = await loadRun(user, id, true);
    const { nodeId } = parse(z.object({ nodeId: z.string() }), req.body);
    let next: RunState;
    try {
      next = goBack(graph, state, nodeId);
    } catch (e) {
      engineError(e);
    }
    await prisma.$transaction([
      prisma.run.update({ where: { id }, data: { state: json(next), updatedAt: new Date() } }),
      prisma.runEvent.create({ data: { runId: id, type: 'back', nodeId, data: json({ from: state.path[state.path.length - 1] }) } }),
    ]);
    return { state: next, previousStep: previousStep(graph, next) };
  });

  app.post('/runs/:id/abandon', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await loadRun(user, id, true);
    await prisma.run.update({ where: { id }, data: { status: 'abandoned', updatedAt: new Date() } });
    return { ok: true };
  });
}
