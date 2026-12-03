import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, ChevronLeft, Eye, Map as MapIcon, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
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
  const { graph, state, readOnly } = adapter;
  const current = state.path[state.path.length - 1];
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const panel = useResizablePanel({ storageKey: 'ways-runner-panel', initial: 420, min: 240, reserve: 360, side: 'left' });
  const [chartHidden, setChartHidden] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);
  const visited = useMemo(() => new Set(state.path), [state.path]);
  const taken = useMemo(() => new Set(state.edgePath), [state.edgePath]);
  const displayId = previewId ?? current;
  const node = byId.get(displayId);
  const vars = { ...adapter.context, ...state.variables };

  useEffect(() => {
    setShowErrors(false);
    setPreviewId(null);
    headingRef.current?.focus();
  }, [current]);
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
  const isManualDecision = node?.type === 'decision' && node.decision?.mode !== 'automatic';
  const visitedCount = new Set(state.path.filter((id) => byId.get(id) && !isAutoDecision(byId.get(id)!))).size;
  const totalCount = graph.nodes.filter((n) => isVisitable(n) && !isAutoDecision(n)).length;

  const go = async (edgeId?: string) => {
    if (unmet.length) {
      setShowErrors(true);
      return;
    }
    await adapter.advance(edgeId);
  };

  const chart = (
    <FlowChart graph={graph} nodeExtra={nodeExtra} edgeExtra={edgeExtra} onNodeClick={onNodeClick} focusNodeId={displayId} showNotes={false} />
  );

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
                  }}
                />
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
  const steps = adapter.state.path.map((id) => adapter.graph.nodes.find((n) => n.id === id)).filter((n): n is FlowNode => !!n && !isAutoDecision(n));
  return (
    <div className="mt-4 grid gap-4 text-sm md:grid-cols-2">
      <div>
        <h3 className="mb-1 font-semibold">Path taken</h3>
        <ol className="list-inside list-decimal space-y-0.5 text-slate-700 dark:text-slate-300">
          {steps.map((n, i) => (
            <li key={`${n.id}-${i}`}>{n.title}</li>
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
