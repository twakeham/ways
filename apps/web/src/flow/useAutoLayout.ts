import { useEffect, useMemo, useRef, useState } from 'react';
import type { FlowGraph } from '@ways/schema';
import { computeLayout, layoutKey, type LayoutResult } from './layout';

/**
 * Computes the auto-layout for a graph, recomputing only when its structure changes.
 * Returns null while the first layout is pending (or when disabled).
 */
export function useAutoLayout(graph: FlowGraph | null | undefined, enabled: boolean): { layout: LayoutResult | null; error: unknown } {
  const key = useMemo(() => (graph && enabled ? layoutKey(graph) : ''), [graph, enabled]);
  const [state, setState] = useState<{ key: string; layout: LayoutResult | null; error: unknown }>({ key: '', layout: null, error: null });
  const graphRef = useRef(graph);
  graphRef.current = graph;

  useEffect(() => {
    if (!key || !graphRef.current) return;
    let cancelled = false;
    computeLayout(graphRef.current).then(
      (layout) => !cancelled && setState({ key, layout, error: null }),
      (error) => !cancelled && setState((s) => ({ ...s, key, error })),
    );
    return () => {
      cancelled = true;
    };
  }, [key]);

  // Keep showing the previous layout while a new one is computed, to avoid flicker.
  return { layout: enabled ? state.layout : null, error: state.error };
}
