import type { FlowGraph, FrameWay, InputFieldAttrs } from '@ways/schema';
import { getInputFields, RunError, validateGraph, type GraphSource, type SubflowInfo } from '@ways/engine';
import { prisma } from '../db';
import { withLayoutMode } from './graph';

const calledWays = (graph: FlowGraph) => [...new Set(graph.nodes.filter((n) => n.type === 'subflow' && n.subflow?.wayId).map((n) => n.subflow!.wayId))];

/** The latest published version of a Way that can be called as a sub-flow (active and published), or null. */
async function latestVersion(wayId: string) {
  const way = await prisma.way.findUnique({ where: { id: wayId }, select: { id: true, status: true, latestVersion: true, layoutMode: true } });
  if (!way || way.status !== 'active' || !way.latestVersion) return null;
  const v = await prisma.version.findUnique({ where: { wayId_number: { wayId, number: way.latestVersion } } });
  return v ? { way, version: v } : null;
}

/**
 * Graphs for a run: the run's own version, the fixed versions of sub-flow frames, and the latest published
 * version when entering a sub-flow. Access to called Ways comes from the run (no folder check).
 */
export function runGraphSource(rootGraph: FlowGraph): GraphSource {
  const cache = new Map<string, FlowGraph>();
  return {
    async graphOf(way: FrameWay | undefined) {
      if (!way) return rootGraph;
      const key = `${way.wayId}@${way.version}`;
      if (!cache.has(key)) {
        const v = await prisma.version.findUnique({ where: { wayId_number: { wayId: way.wayId, number: way.version } } });
        if (!v) throw new RunError('A sub-flow of this run no longer exists', 'subflow-missing');
        cache.set(key, v.graph as unknown as FlowGraph);
      }
      return cache.get(key)!;
    },
    async latest(wayId: string) {
      const found = await latestVersion(wayId);
      if (!found) throw new RunError('This sub-flow is not available (it is not published)', 'subflow-unavailable');
      const graph = found.version.graph as unknown as FlowGraph;
      cache.set(`${wayId}@${found.version.number}`, graph);
      return { way: { wayId, version: found.version.number, title: found.version.title }, graph };
    },
  };
}

/** Layout-mode-adjusted graph of a frame, for showing it in the runner. */
export async function displayGraph(src: GraphSource, way: FrameWay | undefined, rootLayoutMode: string) {
  const graph = await src.graphOf(way);
  if (!way) return withLayoutMode(graph, rootLayoutMode);
  const w = await prisma.way.findUnique({ where: { id: way.wayId }, select: { layoutMode: true } });
  return withLayoutMode(graph, w?.layoutMode ?? 'auto');
}

/** What validation needs to know about each called Way (null = missing or unpublished). */
export async function subflowInfos(wayIds: string[]): Promise<Record<string, SubflowInfo | null>> {
  const out: Record<string, SubflowInfo | null> = {};
  const graphs = new Map<string, FlowGraph | null>();
  const load = async (id: string) => {
    if (!graphs.has(id)) graphs.set(id, ((await latestVersion(id))?.version.graph as unknown as FlowGraph) ?? null);
    return graphs.get(id)!;
  };
  for (const id of [...new Set(wayIds)]) {
    const found = await latestVersion(id);
    if (!found) {
      out[id] = null;
      continue;
    }
    const g = found.version.graph as unknown as FlowGraph;
    // Everything it calls, transitively, for cycle checks.
    const calls = new Set<string>();
    const queue = calledWays(g);
    while (queue.length && calls.size < 200) {
      const next = queue.shift()!;
      if (calls.has(next)) continue;
      calls.add(next);
      const sub = await load(next);
      if (sub) queue.push(...calledWays(sub));
    }
    out[id] = { title: found.version.title, inputs: inputsOf(g), outcomes: outcomesOf(g), calls: [...calls] };
  }
  return out;
}

export const inputsOf = (g: FlowGraph): InputFieldAttrs[] => g.nodes.flatMap((n) => getInputFields(n.content));
export const outcomesOf = (g: FlowGraph) => [...new Set(g.nodes.filter((n) => n.type === 'end').map((n) => n.end?.outcome?.trim() ?? '').filter(Boolean))];

/** Full validation, including sub-flow targets. */
export async function validateWay(wayId: string, graph: FlowGraph) {
  return validateGraph(graph, { wayId, subflows: await subflowInfos(calledWays(graph)) });
}

/** Ways reachable through sub-flows from these graphs (following each called Way's latest version). */
export async function reachableWays(roots: FlowGraph[]): Promise<Set<string>> {
  const seen = new Set<string>();
  const queue = roots.flatMap(calledWays);
  while (queue.length && seen.size < 200) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const found = await latestVersion(id);
    if (found) queue.push(...calledWays(found.version.graph as unknown as FlowGraph));
  }
  return seen;
}
