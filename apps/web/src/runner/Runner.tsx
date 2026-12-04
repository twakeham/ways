import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, ChevronLeft, ChevronRight, Eye, Map as MapIcon, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import type { FlowEdge, FlowNode } from '@ways/schema';
import { formatValue, isAutoDecision, isVisitable, nodeOptions, pathValues, unmetRequirements } from '@ways/engine';
import { FlowChart } from '../flow/FlowChart';
import type { RFEdge, WayNodeData } from '../flow/convert';
import { ContentRenderer } from '../content/ContentRenderer';
import { Badge, Button } from '../components/ui';
import { cn } from '../lib/utils';
import { SEPARATOR_CLASS, useResizablePanel } from '../components/useResizablePanel';
import type { RunnerAdapter } from './adapters';

export interface RunnerProps {
  adapter: RunnerAdapter;
  title: string;
  badge?: ReactNode;
  banner?: ReactNode;
  headerActions?: ReactNode;
  onExit?: () => void;
  completion?: ReactNode;
}

export function Runner({ adapter, title, badge, banner, headerActions, onExit, completion }: RunnerProps) {
  const { state, readOnly, trail } = adapter;
  const current = state.path[state.path.length - 1];
  const frameKey = `${trail.length}:${state.way?.wayId ?? ''}:${current}`;
  const [previewId, setPreviewId] = useState<string | null>(null);
  // Index into `trail` when looking at a calling Way's chart (read-only).
  const [viewing, setViewing] = useState<number | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const panel = useResizablePanel({ storageKey: 'ways-runner-panel', initial: 420, min: 240, reserve: 360, side: 'left' });
  const [chartHidden, setChartHidden] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const graph = adapter.graph;

  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);
  const visited = useMemo(() => new Set(state.path), [state.path]);
  const taken = useMemo(() => new Set(state.edgePath), [state.edgePath]);
  const displayId = previewId ?? current;
  const node = byId.get(displayId);
  const vars = { ...adapter.context, ...state.variables };

  useEffect(() => {
    setShowErrors(false);
    setPreviewId(null);
    setViewing(null);
    headingRef.current?.focus();
  }, [frameKey]);
  useEffect(() => {
    headingRef.current?.focus();
  }, [previewId]);

  const nodeExtra = useCallback(
    (n: FlowNode): Partial<WayNodeData> => {
      if (!isVisitable(n)) return {};
      if (n.id === previewId) return { status: 'previewing' };
      if (n.id === current) return { status: 'current' };
      return { status: visited.has(n.id) ? 'visited' : 'unvisited' };
    },
    [previewId, current, visited],
  );
  const edgeExtra = useCallback(
    (e: FlowEdge): Partial<RFEdge> =>
      taken.has(e.id)
        ? { className: 'edge-taken', zIndex: 5, data: { edge: e, emphasis: 'taken' } }
        : { className: 'edge-dim', data: { edge: e, emphasis: 'dim' } },
    [taken],
  );

  const onNodeClick = (n: FlowNode) => {
    if (!isVisitable(n)) return;
    setDrawer(false);
    if (n.id === current) return setPreviewId(null);
    if (visited.has(n.id) && !readOnly && !isAutoDecision(n)) {
      void adapter.back(n.id);
      return;
    }
    setPreviewId(n.id);
  };

  const options = node ? nodeOptions(graph, node) : [];
  const unmet = node && !previewId ? unmetRequirements(node, state) : [];
  const finishedSubflow = node?.type === 'subflow' && !previewId && !!state.returned?.[String(state.path.length - 1)];
  const isManualDecision = (node?.type === 'decision' && node.decision?.mode !== 'automatic') || (finishedSubflow && options.length > 1);
  const visitedCount = new Set(state.path.filter((id) => byId.get(id) && !isAutoDecision(byId.get(id)!))).size;
  const totalCount = graph.nodes.filter((n) => isVisitable(n) && !isAutoDecision(n)).length;

  const go = async (edgeId?: string) => {
    if (unmet.length) {
      setShowErrors(true);
      return;
    }
    await adapter.advance(edgeId);
  };

  const caller = viewing !== null ? trail[viewing] : null;
  const chart = caller ? (
    <FlowChart
      key={`caller-${viewing}`}
      graph={caller.graph}
      nodeExtra={(n) => (!isVisitable(n) ? {} : n.id === caller.path[caller.path.length - 1] ? { status: 'current' } : { status: caller.path.includes(n.id) ? 'visited' : 'unvisited' })}
      edgeExtra={(e) => (caller.edgePath.includes(e.id) ? { className: 'edge-taken', zIndex: 5, data: { edge: e, emphasis: 'taken' } } : { className: 'edge-dim', data: { edge: e, emphasis: 'dim' } })}
      focusNodeId={caller.path[caller.path.length - 1]}
      showNotes={false}
    />
  ) : (
    <FlowChart key={`frame-${trail.length}-${state.way?.wayId ?? ''}`} graph={graph} nodeExtra={nodeExtra} edgeExtra={edgeExtra} onNodeClick={onNodeClick} focusNodeId={displayId} showNotes={false} />
  );
  const crumbs = trail.length ? [...trail.map((t) => t.title), state.way?.title ?? title] : [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-3 dark:border-slate-800 dark:bg-slate-900">
        {onExit && (
          <Button variant="ghost" size="icon" onClick={onExit} aria-label="Exit">
            <ChevronLeft className="h-4 w-4" />
          </Button>
        )}
        <Button variant="ghost" size="icon" className="md:hidden" onClick={() => setDrawer(true)} aria-label="Show flowchart">
          <MapIcon className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" className="hidden md:inline-flex" onClick={() => setChartHidden((c) => !c)} aria-label={chartHidden ? 'Show flowchart' : 'Hide flowchart'}>
          {chartHidden ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
        </Button>
        <h1 className="truncate font-semibold">{title}</h1>
        {badge}
        <div className="ml-auto flex items-center gap-3">
          <span className="hidden text-xs text-slate-500 sm:inline" aria-label="Progress">
            {visitedCount} of {totalCount} steps visited
          </span>
          {headerActions}
        </div>
      </div>
      {banner}
      {crumbs.length > 0 && (
        <nav aria-label="Sub-flow" className="flex shrink-0 flex-wrap items-center gap-1 border-b border-slate-200 bg-slate-50 px-4 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-900/60">
          {crumbs.map((c, i) => {
            const isCurrent = i === crumbs.length - 1;
            const active = isCurrent ? viewing === null : viewing === i;
            return (
              <span key={i} className="flex items-center gap-1">
                {i > 0 && <ChevronRight className="h-3 w-3 text-slate-400" />}
                <button
                  className={cn('rounded px-1.5 py-0.5', active ? 'bg-accent/10 font-semibold text-accent' : 'text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-800')}
                  onClick={() => setViewing(isCurrent ? null : i)}
                  aria-current={isCurrent ? 'step' : undefined}
                  title={isCurrent ? 'The sub-flow you are in' : 'Show this Way’s chart (read-only)'}
                >
                  {c}
                </button>
              </span>
            );
          })}
          {caller && <span className="ml-2 text-slate-500">Viewing “{caller.title}” — read-only</span>}
        </nav>
      )}
      <div className="relative flex min-h-0 flex-1">
        {!chartHidden && (
          <>
            <aside className="hidden h-full shrink-0 border-r border-slate-200 dark:border-slate-800 md:block" style={{ width: panel.width }} aria-label="Flowchart">
              {chart}
            </aside>
            <div className={cn(SEPARATOR_CLASS, 'hidden md:block')} aria-label="Resize flowchart" {...panel.separatorProps} />
          </>
        )}
        {drawer && (
          <div className="fixed inset-0 z-40 md:hidden">
            <div className="absolute inset-0 bg-slate-900/50" onClick={() => setDrawer(false)} />
            <div className="absolute inset-y-0 left-0 flex w-[88%] flex-col bg-white dark:bg-slate-900">
              <div className="flex h-12 items-center justify-between border-b border-slate-200 px-3 dark:border-slate-800">
                <span className="font-semibold">Flowchart</span>
                <Button variant="ghost" size="icon" onClick={() => setDrawer(false)} aria-label="Close">
                  <X className="h-4 w-4" />
                </Button>
              </div>
              <div className="min-h-0 flex-1">{chart}</div>
            </div>
          </div>
        )}

        <section className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-5 py-8 md:px-10">
            {previewId && (
              <div className="mb-6 flex items-center gap-3 rounded-lg border border-sky-300 bg-sky-50 px-4 py-2.5 text-sm text-sky-900 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-100">
                <Eye className="h-4 w-4 shrink-0" />
                <span className="flex-1">Preview — this step is not part of your {readOnly ? 'path' : 'run yet'}.</span>
                <Button size="sm" variant="outline" onClick={() => setPreviewId(null)}>
                  Return to current step
                </Button>
              </div>
            )}
            {node && (
              <>
                <h2 ref={headingRef} tabIndex={-1} className="mb-4 text-2xl font-bold tracking-tight outline-none">
                  {node.title}
                </h2>
                <ContentRenderer
                  doc={node.content}
                  vars={vars}
                  interactive={{
                    values: state.variables,
                    onValue: adapter.setVariable,
                    checklist: state.checklist,
                    onCheck: adapter.setChecked,
                    disabled: readOnly || !!previewId || adapter.busy,
                    showErrors,
                    locked: state.locked?.length ? { keys: state.locked, by: trail[trail.length - 1]?.title ?? title } : undefined,
                  }}
                />
                {finishedSubflow && (
                  <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                    You’ve finished “{node.title}”. {options.length > 1 ? 'Choose how to continue.' : ''}
                  </p>
                )}
              </>
            )}

            {adapter.error && <div className="mt-6 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">{adapter.error}</div>}
            {showErrors && unmet.length > 0 && (
              <ul className="mt-6 list-inside list-disc rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
                {unmet.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            )}

            {!previewId && node?.type === 'end' && (
              <div className="mt-8 rounded-xl border border-emerald-200 bg-emerald-50 p-5 dark:border-emerald-900 dark:bg-emerald-950/40">
                <div className="flex items-center gap-2 text-lg font-semibold text-emerald-800 dark:text-emerald-200">
                  <CheckCircle2 className="h-5 w-5" /> Complete
                  {adapter.outcome && <Badge color="green">{adapter.outcome}</Badge>}
                </div>
                <RunSummary adapter={adapter} />
                {completion}
              </div>
            )}

            {!previewId && node && node.type !== 'end' && !readOnly && (
              <div className="mt-10 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-5 dark:border-slate-800">
                {adapter.previousStep && (
                  <Button variant="outline" onClick={() => adapter.back(adapter.previousStep!)} disabled={adapter.busy}>
                    <ArrowLeft className="h-4 w-4" /> Back
                  </Button>
                )}
                <div className="ml-auto flex flex-wrap justify-end gap-2">
                  {isManualDecision ? (
                    options.map((e) => (
                      <Button key={e.id} onClick={() => go(e.id)} loading={adapter.busy} variant={unmet.length ? 'secondary' : 'primary'}>
                        {e.label || 'Continue'}
                      </Button>
                    ))
                  ) : (
                    <Button onClick={() => go()} loading={adapter.busy} variant={unmet.length ? 'secondary' : 'primary'}>
                      {node.type === 'start' ? 'Start' : 'Next'} <ArrowRight className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

function RunSummary({ adapter }: { adapter: RunnerAdapter }) {
  const values = pathValues(adapter.graph, adapter.state).filter((v) => v.value !== undefined && v.value !== null && v.value !== '');
  const steps = adapter.history.length
    ? adapter.history
    : adapter.state.path
        .map((id) => adapter.graph.nodes.find((n) => n.id === id))
        .filter((n): n is FlowNode => !!n && !isAutoDecision(n))
        .map((n) => ({ nodeId: n.id, title: n.title, depth: 0 }));
  let top = 0;
  return (
    <div className="mt-4 grid gap-4 text-sm md:grid-cols-2">
      <div>
        <h3 className="mb-1 font-semibold">Path taken</h3>
        <ol className="space-y-0.5 text-slate-700 dark:text-slate-300">
          {steps.map((n, i) => (
            <li key={`${n.nodeId}-${i}`} style={{ marginLeft: n.depth * 16 }}>
              <span className="inline-block min-w-[1.5rem] text-slate-500">{n.depth ? '◦' : `${++top}.`}</span>
              {n.title}
            </li>
          ))}
        </ol>
      </div>
      {values.length > 0 && (
        <div>
          <h3 className="mb-1 font-semibold">Your answers</h3>
          <dl className="space-y-1">
            {values.map((v) => (
              <div key={v.field.key}>
                <dt className="text-xs text-slate-500">{v.field.label}</dt>
                <dd>{formatValue(v.value)}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}
