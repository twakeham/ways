import type { FlowGraph } from '@ways/schema';

/** Layout mode is a Way setting (not versioned): apply it to a published graph before showing it. */
export function withLayoutMode(graph: FlowGraph, mode: string): FlowGraph {
  return { ...graph, layout: { ...(graph.layout ?? {}), mode: mode === 'manual' ? 'manual' : 'auto' } };
}
