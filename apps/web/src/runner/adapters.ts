import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FlowGraph, FrameWay, RunState } from '@ways/schema';
import { initialState, runAdvance, runBack, runHistory, runPreviousStep, RunError, type GraphSource, type HistoryItem } from '@ways/engine';
import { get, post, patch, errorMessage } from '../lib/api';

/** A calling Way shown in the runner's breadcrumb (outermost first), with its chart and path. */
export interface TrailEntry {
  title: string;
  graph: FlowGraph;
  path: string[];
  edgePath: string[];
}

export interface RunnerAdapter {
  /** Chart of the frame the follower is in (the run's Way, or a sub-flow). */
  graph: FlowGraph;
  state: RunState;
  /** Calling Ways when inside a sub-flow. */
  trail: TrailEntry[];
  /** Steps taken (nested for sub-flows), once complete. */
  history: HistoryItem[];
  status: 'in_progress' | 'completed' | 'abandoned';
  outcome: string | null;
  context: Record<string, unknown>;
  readOnly: boolean;
  busy: boolean;
  error: string | null;
  previousStep: string | null;
  setVariable: (key: string, value: unknown) => void;
  setChecked: (id: string, checked: boolean) => void;
  advance: (edgeId?: string) => Promise<boolean>;
  back: (nodeId: string) => Promise<void>;
  restart?: () => void;
}

/** Graphs for a browser-side run of a Way: its draft, plus called Ways fetched through it. */
function browserGraphSource(wayId: string, root: FlowGraph): GraphSource {
  const cache = new Map<string, FlowGraph>();
  const fetchGraph = async (calledId: string, version?: number) => {
    const r = await get<{ way: FrameWay; graph: FlowGraph }>(`/ways/${wayId}/subflow-graph/${calledId}${version ? `?version=${version}` : ''}`).catch((e) => {
      throw new RunError(`This sub-flow can't be opened: ${errorMessage(e)}`, 'subflow-unavailable');
    });
    cache.set(`${r.way.wayId}@${r.way.version}`, r.graph);
    return r;
  };
  return {
    async graphOf(way) {
      if (!way) return root;
      return cache.get(`${way.wayId}@${way.version}`) ?? (await fetchGraph(way.wayId, way.version)).graph;
    },
    latest: (calledId) => fetchGraph(calledId),
  };
}

async function trailOf(src: GraphSource, state: RunState, rootTitle: string): Promise<TrailEntry[]> {
  return Promise.all((state.stack ?? []).map(async (f) => ({ title: f.way?.title ?? rootTitle, graph: await src.graphOf(f.way), path: f.path, edgePath: f.edgePath })));
}

interface LocalView {
  state: RunState;
  graph: FlowGraph;
  trail: TrailEntry[];
  previousStep: string | null;
  history: HistoryItem[];
}

/** Runs entirely in the browser (used for draft previews), entering sub-flows like a real run. */
export function useLocalRun(graph: FlowGraph | undefined, context: Record<string, unknown>, wayId: string, title: string): RunnerAdapter | null {
  const src = useMemo(() => (graph ? browserGraphSource(wayId, graph) : null), [graph, wayId]);
  const init = useCallback((): LocalView | null => {
    try {
      return graph ? { state: initialState(graph), graph, trail: [], previousStep: null, history: [] } : null;
    } catch {
      return null;
    }
  }, [graph]);
  const [view, setView] = useState<LocalView | null>(init);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setView(init()), [init]);

  const show = useCallback(
    async (state: RunState) => {
      const [g, trail, previousStep] = await Promise.all([src!.graphOf(state.way), trailOf(src!, state, title), runPreviousStep(src!, state)]);
      const done = !state.stack?.length && g.nodes.find((n) => n.id === state.path[state.path.length - 1])?.type === 'end';
      setView({ state, graph: g, trail, previousStep, history: done ? await runHistory(src!, state) : [] });
      setError(null);
    },
    [src, title],
  );

  if (!graph || !view || !src) return null;
  const { state } = view;
  const currentNode = view.graph.nodes.find((n) => n.id === state.path[state.path.length - 1]);
  const done = !state.stack?.length && currentNode?.type === 'end';
  const act = async (fn: () => Promise<RunState>) => {
    setBusy(true);
    try {
      await show(await fn());
      return true;
    } catch (e) {
      setError(e instanceof RunError ? e.message : errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return {
    graph: view.graph,
    state,
    trail: view.trail,
    history: view.history,
    status: done ? 'completed' : 'in_progress',
    outcome: done ? currentNode?.end?.outcome ?? null : null,
    context,
    readOnly: false,
    busy,
    error,
    previousStep: view.previousStep,
    setVariable: (k, v) => setView((s) => s && { ...s, state: { ...s.state, variables: { ...s.state.variables, [k]: v } } }),
    setChecked: (id, c) => setView((s) => s && { ...s, state: { ...s.state, checklist: { ...s.state.checklist, [id]: c } } }),
    advance: (edgeId) => act(async () => (await runAdvance(src, state, edgeId, context)).state),
    back: async (nodeId) => {
      await act(() => runBack(src, state, nodeId));
    },
    restart: () => setView(init()),
  };
}

export interface ServerRun {
  id: string;
  graph: FlowGraph;
  trail: TrailEntry[];
  history: HistoryItem[];
  state: RunState;
  status: 'in_progress' | 'completed' | 'abandoned';
  outcome: string | null;
  context: Record<string, unknown>;
  isOwner: boolean;
  previousStep: string | null;
}

/** Persists every change to the API; input changes are debounced. */
export function useServerRun(run: ServerRun | undefined, onChanged: () => void): RunnerAdapter | null {
  const [state, setState] = useState<RunState | undefined>(run?.state);
  const [frame, setFrame] = useState<{ graph: FlowGraph; trail: TrailEntry[] } | undefined>(run && { graph: run.graph, trail: run.trail ?? [] });
  const [history, setHistory] = useState<HistoryItem[]>(run?.history ?? []);
  const [status, setStatus] = useState(run?.status);
  const [outcome, setOutcome] = useState(run?.outcome ?? null);
  const [prev, setPrev] = useState(run?.previousStep ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<{ variables: Record<string, unknown>; checklist: Record<string, boolean> }>({ variables: {}, checklist: {} });
  const timer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    if (!run) return;
    setState(run.state);
    setFrame({ graph: run.graph, trail: run.trail ?? [] });
    setHistory(run.history ?? []);
    setStatus(run.status);
    setOutcome(run.outcome);
    setPrev(run.previousStep);
  }, [run?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const p = pending.current;
    if (!run || (!Object.keys(p.variables).length && !Object.keys(p.checklist).length)) return;
    pending.current = { variables: {}, checklist: {} };
    try {
      await patch(`/runs/${run.id}/state`, p);
    } catch (e) {
      setError(`Could not save: ${errorMessage(e)}`);
    }
  }, [run]);

  useEffect(() => {
    const onUnload = () => {
      const p = pending.current;
      if (run && (Object.keys(p.variables).length || Object.keys(p.checklist).length)) {
        void fetch(`/api/v1/runs/${run.id}/state`, {
          method: 'PATCH',
          keepalive: true,
          headers: { 'content-type': 'application/json', 'x-csrf-token': decodeURIComponent(document.cookie.match(/(?:^|;\s*)ways_csrf=([^;]+)/)?.[1] ?? '') },
          body: JSON.stringify(p),
        });
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      void flush();
    };
  }, [run, flush]);

  const schedule = (delay: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), delay);
  };

  return useMemo(() => {
    if (!run || !state || !status || !frame) return null;
    const applyFrame = (r: { graph?: FlowGraph; trail?: TrailEntry[] }) => r.graph && setFrame({ graph: r.graph, trail: r.trail ?? [] });
    return {
      graph: frame.graph,
      trail: frame.trail,
      history,
      state,
      status,
      outcome,
      context: run.context,
      readOnly: !run.isOwner || status !== 'in_progress',
      busy,
      error,
      previousStep: prev,
      setVariable: (k, v) => {
        setState((s) => s && { ...s, variables: { ...s.variables, [k]: v } });
        pending.current.variables[k] = v;
        schedule(500);
      },
      setChecked: (id, c) => {
        setState((s) => s && { ...s, checklist: { ...s.checklist, [id]: c } });
        pending.current.checklist[id] = c;
        schedule(50);
      },
      advance: async (edgeId) => {
        setBusy(true);
        setError(null);
        try {
          await flush();
          const r = await post<{
            state: RunState;
            status: 'in_progress' | 'completed';
            previousStep: string | null;
            transitions: any[];
            graph?: FlowGraph;
            trail?: TrailEntry[];
            history?: HistoryItem[];
          }>(`/runs/${run.id}/advance`, { edgeId });
          applyFrame(r);
          setState(r.state);
          setStatus(r.status);
          setPrev(r.previousStep);
          if (r.history) setHistory(r.history);
          const done = r.transitions.find((t) => t.type === 'complete');
          if (done) setOutcome(done.data?.outcome ?? '');
          if (done) onChanged();
          return true;
        } catch (e) {
          setError(errorMessage(e));
          return false;
        } finally {
          setBusy(false);
        }
      },
      back: async (nodeId) => {
        setBusy(true);
        setError(null);
        try {
          await flush();
          const r = await post<{ state: RunState; previousStep: string | null; graph?: FlowGraph; trail?: TrailEntry[] }>(`/runs/${run.id}/back`, { nodeId });
          applyFrame(r);
          setState(r.state);
          setPrev(r.previousStep);
        } catch (e) {
          setError(errorMessage(e));
        } finally {
          setBusy(false);
        }
      },
    };
  }, [run, state, frame, history, status, outcome, busy, error, prev, flush]); // eslint-disable-line react-hooks/exhaustive-deps
}
