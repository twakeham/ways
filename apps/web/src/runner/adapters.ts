import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FlowGraph, RunState } from '@ways/schema';
import { advance as engineAdvance, goBack, initialState, previousStep, RunError } from '@ways/engine';
import { post, patch, errorMessage } from '../lib/api';

export interface RunnerAdapter {
  graph: FlowGraph;
  state: RunState;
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

/** Runs entirely in the browser (used for draft previews). */
export function useLocalRun(graph: FlowGraph | undefined, context: Record<string, unknown>): RunnerAdapter | null {
  const init = useCallback(() => {
    try {
      return graph ? initialState(graph) : null;
    } catch {
      return null;
    }
  }, [graph]);
  const [state, setState] = useState<RunState | null>(init);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setState(init()), [init]);
  if (!graph || !state) return null;
  const current = state.path[state.path.length - 1];
  const done = graph.nodes.find((n) => n.id === current)?.type === 'end';
  return {
    graph,
    state,
    status: done ? 'completed' : 'in_progress',
    outcome: done ? graph.nodes.find((n) => n.id === current)?.end?.outcome ?? null : null,
    context,
    readOnly: false,
    busy: false,
    error,
    previousStep: previousStep(graph, state),
    setVariable: (k, v) => setState((s) => s && { ...s, variables: { ...s.variables, [k]: v } }),
    setChecked: (id, c) => setState((s) => s && { ...s, checklist: { ...s.checklist, [id]: c } }),
    advance: async (edgeId) => {
      try {
        setState(engineAdvance(graph, state, edgeId, context).state);
        setError(null);
        return true;
      } catch (e) {
        setError(e instanceof RunError ? e.message : String(e));
        return false;
      }
    },
    back: async (nodeId) => {
      try {
        setState(goBack(graph, state, nodeId));
      } catch (e) {
        setError(errorMessage(e));
      }
    },
    restart: () => setState(init()),
  };
}

export interface ServerRun {
  id: string;
  graph: FlowGraph;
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
    if (!run || !state || !status) return null;
    return {
      graph: run.graph,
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
          const r = await post<{ state: RunState; status: 'in_progress' | 'completed'; previousStep: string | null; transitions: any[] }>(`/runs/${run.id}/advance`, { edgeId });
          setState(r.state);
          setStatus(r.status);
          setPrev(r.previousStep);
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
          const r = await post<{ state: RunState; previousStep: string | null }>(`/runs/${run.id}/back`, { nodeId });
          setState(r.state);
          setPrev(r.previousStep);
        } catch (e) {
          setError(errorMessage(e));
        } finally {
          setBusy(false);
        }
      },
    };
  }, [run, state, status, outcome, busy, error, prev, flush]); // eslint-disable-line react-hooks/exhaustive-deps
}
