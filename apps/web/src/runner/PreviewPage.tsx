import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, FlaskConical, RotateCcw } from 'lucide-react';
import type { FlowGraph, FlowNode } from '@ways/schema';
import { isVisitable } from '@ways/engine';
import { get } from '../lib/api';
import { useSession } from '../lib/session';
import { Badge, Button, ErrorBox, PageLoading } from '../components/ui';
import { FlowChart } from '../flow/FlowChart';
import { ContentRenderer } from '../content/ContentRenderer';
import { useLocalRun } from './adapters';
import { Runner } from './Runner';

function useContextVars() {
  const { user } = useSession();
  return useMemo(() => ({ user: { name: user?.name, email: user?.email }, run: { startedAt: new Date().toISOString().slice(0, 10) } }), [user]);
}

/** Runs the current draft locally without saving a run. */
export function PreviewPage() {
  const { wayId } = useParams();
  const nav = useNavigate();
  const way = useQuery({ queryKey: ['way', wayId], queryFn: () => get(`/ways/${wayId}`) });
  const draft = useQuery({ queryKey: ['draft', wayId], queryFn: () => get<{ graph: FlowGraph }>(`/ways/${wayId}/draft`), staleTime: 0 });
  const ctx = useContextVars();
  const adapter = useLocalRun(draft.data?.graph, ctx);
  if (draft.isLoading || way.isLoading) return <PageLoading />;
  if (draft.error) return <div className="p-6"><ErrorBox error={draft.error} /></div>;
  if (!adapter) return <div className="p-6"><ErrorBox error="This draft cannot be previewed — it needs a Start node." /></div>;
  return (
    <Runner
      adapter={adapter}
      title={way.data?.title ?? 'Preview'}
      onExit={() => nav(-1)}
      badge={
        <Badge color="blue">
          <FlaskConical className="h-3 w-3" /> Draft preview
        </Badge>
      }
      headerActions={
        <Button size="sm" variant="outline" onClick={adapter.restart}>
          <RotateCcw className="h-3.5 w-3.5" /> Restart
        </Button>
      }
      banner={
        <div className="border-b border-sky-200 bg-sky-50 px-4 py-1.5 text-xs text-sky-900 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-100">
          Preview mode — nothing is saved. Variables: <code>{JSON.stringify(adapter.state.variables)}</code>
        </div>
      }
    />
  );
}

/** Read-only browsing of a published version (deep links to versions and steps). */
export function VersionPage() {
  const { wayId, version, nodeId } = useParams();
  const way = useQuery({ queryKey: ['way', wayId], queryFn: () => get(`/ways/${wayId}`) });
  const n = version ?? (way.data?.latestVersion ? String(way.data.latestVersion) : undefined);
  const v = useQuery({ queryKey: ['version', wayId, n], queryFn: () => get<{ number: number; title: string; graph: FlowGraph }>(`/ways/${wayId}/versions/${n}`), enabled: !!n });
  const [selected, setSelected] = useState<string | null>(nodeId ?? null);
  const ctx = useContextVars();

  if (way.isLoading || v.isLoading) return <PageLoading />;
  if (way.error || v.error) return <div className="p-6"><ErrorBox error={way.error ?? v.error} /></div>;
  if (!v.data) return <div className="p-6 text-slate-500">This Way has not been published yet.</div>;
  const graph = v.data.graph;
  const node: FlowNode | undefined = graph.nodes.find((x) => x.id === (selected ?? graph.nodes.find((s) => s.type === 'start')?.id));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-3 dark:border-slate-800 dark:bg-slate-900">
        <Link to={`/w/${wayId}`} className="rounded p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Back">
          <ChevronLeft className="h-4 w-4" />
        </Link>
        <h1 className="truncate font-semibold">{v.data.title}</h1>
        <Badge>v{v.data.number}</Badge>
        <span className="text-xs text-slate-500">Browsing — click any step to view it</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside className="h-72 shrink-0 border-b border-slate-200 dark:border-slate-800 md:h-auto md:w-[420px] md:border-b-0 md:border-r">
          <FlowChart
            graph={graph}
            focusNodeId={node?.id}
            nodeExtra={(x) => (isVisitable(x) ? { status: x.id === node?.id ? 'current' : undefined } : {})}
            onNodeClick={(x) => isVisitable(x) && setSelected(x.id)}
          />
        </aside>
        <section className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-5 py-8 md:px-10">
            {node && (
              <>
                <h2 className="mb-4 text-2xl font-bold tracking-tight">{node.title}</h2>
                <ContentRenderer doc={node.content} vars={ctx} interactive={{ values: {}, onValue: () => {}, checklist: {}, onCheck: () => {}, disabled: true }} />
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
