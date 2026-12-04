import { useCallback, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CheckSquare, XCircle } from 'lucide-react';
import type { FlowEdge, FlowGraph, FlowNode, PMNode } from '@ways/schema';
import { diffGraphs, diffText, type GraphDiff } from '@ways/engine';
import { get, post, errorMessage } from '../lib/api';
import { useSession } from '../lib/session';
import { cn, formatDate } from '../lib/utils';
import { Badge, Button, Card, EmptyState, ErrorBox, PageLoading, Tabs, Textarea, useToast } from '../components/ui';
import { FlowChart } from '../flow/FlowChart';
import type { RFEdge, WayNodeData } from '../flow/convert';
import { ContentRenderer } from '../content/ContentRenderer';
import { ReviewStatus } from './Way';
import { describeInterval } from '../components/folders';
import { AnnotatedImage, hasAnnotations, type Annotations } from '../annotate/shapes';

export function ReviewsPage() {
  const { isApprover } = useSession();
  const [tab, setTab] = useState<'pending' | 'all'>('pending');
  const q = useQuery({ queryKey: ['reviews', tab], queryFn: () => get<any[]>(`/reviews?status=${tab}`) });
  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8">
      <h1 className="mb-1 text-2xl font-bold tracking-tight">Reviews</h1>
      <p className="mb-4 text-sm text-slate-500">{isApprover ? 'Drafts submitted for approval. You cannot approve your own submissions.' : 'Your submissions.'}</p>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'pending', label: 'Pending' },
          { value: 'all', label: 'All' },
        ]}
      />
      <div className="mt-4 space-y-2">
        {q.isLoading && <PageLoading />}
        {!q.isLoading && !q.data?.length && <EmptyState icon={<CheckSquare className="h-12 w-12" />} title="Nothing to review" />}
        {q.data?.map((r) => (
          <Link key={r.id} to={`/reviews/${r.id}`}>
            <Card className="mb-2 p-3 hover:border-accent/60">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{r.wayTitle}</span>
                <ReviewStatus status={r.status} />
                {r.kind === 'settings' ? (
                  <Badge color="blue">Review settings</Badge>
                ) : (
                  <>
                    {r.kind === 'periodic' ? (
                      <Badge color="accent">Periodic review of v{r.baseVersionNumber}</Badge>
                    ) : (
                      <Badge>{r.baseVersionNumber ? `v${r.baseVersionNumber} → v${r.baseVersionNumber + 1}` : 'First version'}</Badge>
                    )}
                  </>
                )}
                <span className="ml-auto text-xs text-slate-500">
                  by {r.submittedByName} · {formatDate(r.createdAt)}
                </span>
              </div>
              {r.note && <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{r.note}</p>}
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}

/** Combines the new graph with removed nodes/edges from the base so the overlay shows everything. */
function overlayGraph(base: FlowGraph | null, next: FlowGraph, diff: GraphDiff): FlowGraph {
  const removedNodes = diff.nodes.filter((n) => n.kind === 'removed').map((n) => n.before!);
  const ids = new Set([...next.nodes.map((n) => n.id), ...removedNodes.map((n) => n.id)]);
  const removedEdges = diff.edges.filter((e) => e.kind === 'removed' && ids.has(e.before!.source) && ids.has(e.before!.target)).map((e) => e.before!);
  return {
    schemaVersion: 1,
    layout: next.layout,
    nodes: [...next.nodes, ...removedNodes.map((n) => (n.parentId && !ids.has(n.parentId) ? { ...n, parentId: undefined } : n))],
    edges: [...next.edges, ...removedEdges],
  };
}

function TextDiff({ a, b }: { a: string; b: string }) {
  const parts = diffText(a, b);
  return (
    <div className="whitespace-pre-wrap rounded-md bg-slate-50 p-3 text-sm leading-relaxed dark:bg-slate-900">
      {parts.map((p, i) => (
        <span key={i} className={cn(p.kind === 'added' && 'bg-emerald-200 dark:bg-emerald-800', p.kind === 'removed' && 'bg-red-200 line-through dark:bg-red-900')}>
          {p.text}
        </span>
      ))}
    </div>
  );
}

export function ReviewDetailPage() {
  const { reviewId } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useSession();
  const q = useQuery({ queryKey: ['review', reviewId], queryFn: () => get<any>(`/reviews/${reviewId}`) });
  const [view, setView] = useState<'overlay' | 'side'>('overlay');
  const [selected, setSelected] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const data = q.data;
  const base: FlowGraph | null = data?.baseGraph ?? null;
  const next: FlowGraph | undefined = data?.kind === 'settings' ? undefined : data?.snapshot;
  const diff = useMemo(() => (next ? diffGraphs(base, next) : null), [base, next]);
  const overlay = useMemo(() => (next && diff ? overlayGraph(base, next, diff) : null), [base, next, diff]);
  const kinds = useMemo(() => new Map([...(diff?.nodes ?? []).map((n) => [n.id, n.kind] as const)]), [diff]);
  const edgeKinds = useMemo(() => new Map([...(diff?.edges ?? []).map((e) => [e.id, e.kind] as const)]), [diff]);

  const nodeExtra = useCallback((n: FlowNode): Partial<WayNodeData> => ({ diff: kinds.get(n.id), status: n.id === selected ? 'previewing' : undefined }), [kinds, selected]);
  const edgeExtra = useCallback(
    (e: FlowEdge): Partial<RFEdge> => {
      const k = edgeKinds.get(e.id);
      const color = k === 'added' ? '#10b981' : k === 'removed' ? '#ef4444' : k === 'changed' ? '#f59e0b' : undefined;
      return color ? { style: { stroke: color, strokeWidth: 2.5, strokeDasharray: k === 'removed' ? '6 4' : undefined } } : {};
    },
    [edgeKinds],
  );

  if (q.isLoading) return <PageLoading />;
  if (q.error) return <div className="p-6"><ErrorBox error={q.error} /></div>;
  if (data?.kind === 'settings') return <SettingsReview data={data} />;
  if (!data || !diff || !overlay) return null;

  const decide = async (action: 'approve' | 'reject' | 'withdraw') => {
    setBusy(action);
    try {
      const r = await post<any>(`/reviews/${reviewId}/${action}`, action === 'withdraw' ? {} : { comment });
      toast(action === 'approve' ? (r.signedOff ? 'Signed off — next review scheduled' : `Published as v${r.version}`) : action === 'reject' ? 'Changes requested' : 'Review withdrawn', 'success');
      await qc.invalidateQueries();
      nav(action === 'withdraw' ? `/w/${data.wayId}` : '/reviews');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  const changed = diff.nodes.filter((n) => n.kind !== 'unchanged');
  const selDiff = diff.nodes.find((n) => n.id === selected);
  const selNode = selDiff?.after ?? selDiff?.before;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-2">
          <Link to={`/w/${data.wayId}`} className="text-lg font-semibold hover:underline">
            {data.title}
          </Link>
          <ReviewStatus status={data.status} />
          {data.kind === 'periodic' && <Badge color="accent">Periodic review</Badge>}
          {data.kind === 'periodic' && data.noChanges ? (
            <Badge>No changes since v{data.baseVersionNumber}</Badge>
          ) : (
            <Badge>{data.baseVersionNumber ? `v${data.baseVersionNumber} → v${data.baseVersionNumber + 1}` : 'First version'}</Badge>
          )}
          {data.baseTitle && data.baseTitle !== data.title && <Badge color="amber">Renamed from “{data.baseTitle}”</Badge>}
          <span className="text-sm text-slate-500">
            Submitted by {data.submittedByName} · {formatDate(data.createdAt)}
          </span>
          <span className="ml-auto flex gap-2 text-xs">
            <Badge color="green">+{diff.summary.added} added</Badge>
            <Badge color="amber">~{diff.summary.changed} changed</Badge>
            <Badge color="red">−{diff.summary.removed} removed</Badge>
          </span>
        </div>
        {data.note && <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">“{data.note}”</p>}
        {data.status !== 'pending' && data.comment && (
          <p className="mt-1 text-sm">
            <strong>{data.reviewerName}:</strong> {data.comment}
          </p>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="flex min-h-[320px] flex-1 flex-col">
          <div className="border-b border-slate-200 px-3 dark:border-slate-800">
            <Tabs
              value={view}
              onChange={setView}
              tabs={[
                { value: 'overlay', label: 'Overlay' },
                { value: 'side', label: 'Side by side' },
              ]}
            />
          </div>
          {view === 'overlay' ? (
            <FlowChart key="overlay" graph={overlay} nodeExtra={nodeExtra} edgeExtra={edgeExtra} onNodeClick={(n) => setSelected(n.id)} minimap />
          ) : (
            <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-slate-200 dark:divide-slate-800">
              <div className="flex min-h-0 flex-col">
                <div className="px-3 py-1 text-xs font-semibold uppercase text-slate-500">Published {data.baseVersionNumber ? `v${data.baseVersionNumber}` : '(none)'}</div>
                {base ? (
                  <FlowChart key="base" graph={base} nodeExtra={(n) => ({ diff: kinds.get(n.id) === 'removed' ? 'removed' : kinds.get(n.id) === 'changed' ? 'changed' : undefined })} onNodeClick={(n) => setSelected(n.id)} />
                ) : (
                  <EmptyState title="No published version" />
                )}
              </div>
              <div className="flex min-h-0 flex-col">
                <div className="px-3 py-1 text-xs font-semibold uppercase text-slate-500">Proposed</div>
                <FlowChart key="next" graph={next!} nodeExtra={(n) => ({ diff: kinds.get(n.id) === 'unchanged' ? undefined : kinds.get(n.id) })} onNodeClick={(n) => setSelected(n.id)} />
              </div>
            </div>
          )}
        </div>

        <aside className="w-full shrink-0 overflow-y-auto border-t border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 lg:w-[440px] lg:border-l lg:border-t-0">
          {data.canDecide && (
            <Card className="mb-4 p-3">
              <h3 className="mb-2 text-sm font-semibold">Your decision</h3>
              {data.noChanges && (
                <p className="mb-2 text-sm text-slate-600 dark:text-slate-300">
                  Nothing has changed since v{data.baseVersionNumber}. Signing off confirms the Way is still accurate and schedules the next review — no new version is published.
                </p>
              )}
              <Textarea placeholder="Comment (required when requesting changes)" value={comment} onChange={(e) => setComment(e.target.value)} />
              <div className="mt-2 flex gap-2">
                <Button onClick={() => decide('approve')} loading={busy === 'approve'} className="flex-1">
                  <CheckCircle2 className="h-4 w-4" /> {data.noChanges ? 'Sign off' : 'Approve & publish'}
                </Button>
                <Button variant="danger" onClick={() => decide('reject')} loading={busy === 'reject'} disabled={!comment.trim()} className="flex-1">
                  <XCircle className="h-4 w-4" /> Request changes
                </Button>
              </div>
            </Card>
          )}
          {data.status === 'pending' && data.submittedById === user?.id && <p className="mb-3 rounded-md bg-slate-100 p-2 text-sm dark:bg-slate-800">You submitted this — another approver must review it.</p>}
          {data.canWithdraw && (
            <Button variant="outline" size="sm" className="mb-4" onClick={() => decide('withdraw')} loading={busy === 'withdraw'}>
              Withdraw submission
            </Button>
          )}

          {selNode && selDiff ? (
            <div>
              <div className="mb-2 flex items-center gap-2">
                <button className="text-xs text-accent hover:underline" onClick={() => setSelected(null)}>
                  ← All changes
                </button>
              </div>
              <h3 className="text-base font-semibold">{selNode.title}</h3>
              <div className="mb-3 flex flex-wrap gap-1">
                <Badge color={selDiff.kind === 'added' ? 'green' : selDiff.kind === 'removed' ? 'red' : selDiff.kind === 'changed' ? 'amber' : 'slate'}>{selDiff.kind}</Badge>
                {selDiff.fields.filter((f) => f !== 'position').map((f) => (
                  <Badge key={f}>{f}</Badge>
                ))}
              </div>
              {selDiff.kind === 'changed' && selDiff.fields.includes('title') && (
                <p className="mb-2 text-sm">
                  Title: <s className="text-red-600">{selDiff.before!.title}</s> → <span className="text-emerald-600">{selDiff.after!.title}</span>
                </p>
              )}
              {selDiff.kind === 'changed' && selDiff.fields.includes('content') && (
                <>
                  <h4 className="mb-1 mt-3 text-xs font-semibold uppercase text-slate-500">Text changes</h4>
                  <TextDiff a={selDiff.textBefore ?? ''} b={selDiff.textAfter ?? ''} />
                  <ImageChanges before={selDiff.before!.content} after={selDiff.after!.content} />
                </>
              )}
              <h4 className="mb-1 mt-4 text-xs font-semibold uppercase text-slate-500">{selDiff.kind === 'removed' ? 'Removed content' : 'Proposed content'}</h4>
              <div className="rounded-md border border-slate-200 p-3 dark:border-slate-700">
                <ContentRenderer doc={selNode.content} vars={{}} className="prose-sm" interactive={{ values: {}, onValue: () => {}, checklist: {}, onCheck: () => {}, disabled: true }} />
                {!selNode.content && <p className="text-sm text-slate-400">No content.</p>}
              </div>
            </div>
          ) : (
            <div>
              <h3 className="mb-2 text-sm font-semibold">Changes</h3>
              {!changed.length && !diff.edges.some((e) => e.kind !== 'unchanged') && <p className="text-sm text-slate-500">No step changes (layout only).</p>}
              <ul className="space-y-1">
                {changed.map((n) => (
                  <li key={n.id}>
                    <button className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => setSelected(n.id)}>
                      <span className={cn('h-2 w-2 shrink-0 rounded-full', n.kind === 'added' ? 'bg-emerald-500' : n.kind === 'removed' ? 'bg-red-500' : 'bg-amber-500')} />
                      <span className="truncate">{(n.after ?? n.before)!.title || '(untitled)'}</span>
                      <span className="ml-auto text-xs text-slate-500">{n.kind === 'changed' ? n.fields.filter((f) => f !== 'position').join(', ') : n.kind}</span>
                    </button>
                  </li>
                ))}
                {diff.edges
                  .filter((e) => e.kind !== 'unchanged')
                  .map((e) => {
                    const ed = (e.after ?? e.before)!;
                    const name = (id: string) => overlay.nodes.find((n) => n.id === id)?.title ?? id;
                    return (
                      <li key={e.id} className="flex items-center gap-2 px-2 py-1 text-sm text-slate-600 dark:text-slate-300">
                        <span className={cn('h-0.5 w-3 shrink-0', e.kind === 'added' ? 'bg-emerald-500' : e.kind === 'removed' ? 'bg-red-500' : 'bg-amber-500')} />
                        <span className="truncate">
                          {name(ed.source)} → {name(ed.target)}
                          {ed.label ? ` “${ed.label}”` : ''}
                          {ed.condition ? ` [${ed.condition}]` : ''}
                        </span>
                        <span className="ml-auto text-xs text-slate-500">{e.kind}</span>
                      </li>
                    );
                  })}
              </ul>
              <p className="mt-4 text-xs text-slate-500">Click a step in the chart or list to see its content.</p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

interface SettingsSide {
  reviewIntervalMonths: number | null;
  effectiveMonths: number;
  reviewResponsibleType: 'owner' | 'user' | 'group';
  responsibleName: string;
}

const intervalText = (s: SettingsSide) =>
  s.reviewIntervalMonths == null ? `Folder default (${s.effectiveMonths ? describeInterval(s.effectiveMonths).toLowerCase() : 'none'})` : describeInterval(s.reviewIntervalMonths);
const responsibleText = (s: SettingsSide) => (s.reviewResponsibleType === 'owner' ? `${s.responsibleName} (the owner)` : s.reviewResponsibleType === 'group' ? `${s.responsibleName} (group)` : s.responsibleName);

/** Review screen for a periodic-review settings change: current vs proposed, then approve or reject. */
function SettingsReview({ data }: { data: any }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useSession();
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const { current, proposed } = data.settingsChange as { current: SettingsSide; proposed: SettingsSide };
  const decide = async (action: 'approve' | 'reject' | 'withdraw') => {
    setBusy(action);
    try {
      await post(`/reviews/${data.id}/${action}`, action === 'withdraw' ? {} : { comment });
      toast(action === 'approve' ? 'Review settings updated' : action === 'reject' ? 'Change rejected' : 'Change withdrawn', 'success');
      await qc.invalidateQueries();
      nav(action === 'withdraw' ? `/w/${data.wayId}` : '/reviews');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };
  const rows: [string, string, string][] = [
    ['Review interval', intervalText(current), intervalText(proposed)],
    ['Responsible', responsibleText(current), responsibleText(proposed)],
  ];
  return (
    <div className="mx-auto max-w-3xl p-4 md:p-8">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Link to={`/w/${data.wayId}`} className="text-lg font-semibold hover:underline">
          {data.title}
        </Link>
        <ReviewStatus status={data.status} />
        <Badge color="blue">Review settings</Badge>
        <span className="text-sm text-slate-500">
          Submitted by {data.submittedByName} · {formatDate(data.createdAt)}
        </span>
      </div>
      {data.note && <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">“{data.note}”</p>}
      {data.status !== 'pending' && data.comment && (
        <p className="mb-3 text-sm">
          <strong>{data.reviewerName}:</strong> {data.comment}
        </p>
      )}
      <Card className="mb-4 overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500 dark:bg-slate-800/50">
            <tr>
              <th className="px-3 py-2">Setting</th>
              <th className="px-3 py-2">{data.status === 'approved' ? 'Before' : 'Current'}</th>
              <th className="px-3 py-2">Proposed</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, a, b]) => (
              <tr key={label} className="border-t border-slate-200 dark:border-slate-800">
                <td className="px-3 py-2 font-medium">{label}</td>
                <td className={cn('px-3 py-2', a !== b && 'text-red-700 line-through dark:text-red-400')}>{a}</td>
                <td className={cn('px-3 py-2', a !== b && 'font-medium text-emerald-700 dark:text-emerald-400')}>{b}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {data.canDecide && (
        <Card className="mb-4 p-3">
          <h3 className="mb-2 text-sm font-semibold">Your decision</h3>
          <Textarea placeholder="Comment (required when rejecting)" value={comment} onChange={(e) => setComment(e.target.value)} />
          <div className="mt-2 flex gap-2">
            <Button onClick={() => decide('approve')} loading={busy === 'approve'} className="flex-1">
              <CheckCircle2 className="h-4 w-4" /> Approve change
            </Button>
            <Button variant="danger" onClick={() => decide('reject')} loading={busy === 'reject'} disabled={!comment.trim()} className="flex-1">
              <XCircle className="h-4 w-4" /> Reject
            </Button>
          </div>
        </Card>
      )}
      {data.status === 'pending' && data.submittedById === user?.id && <p className="mb-3 rounded-md bg-slate-100 p-2 text-sm dark:bg-slate-800">You submitted this — another approver must review it.</p>}
      {data.canWithdraw && (
        <Button variant="outline" size="sm" onClick={() => decide('withdraw')} loading={busy === 'withdraw'}>
          Withdraw change
        </Button>
      )}
    </div>
  );
}

/** Screenshots whose image or annotations changed, shown before → after. */
function ImageChanges({ before, after }: { before?: PMNode; after?: PMNode }) {
  const images = (doc?: PMNode) => {
    const out: Record<string, any>[] = [];
    const walk = (n: PMNode) => {
      if (n.type === 'image') out.push(n.attrs ?? {});
      n.content?.forEach(walk);
    };
    if (doc) walk(doc);
    return out;
  };
  const a = images(before);
  const b = images(after);
  const pairs = Array.from({ length: Math.max(a.length, b.length) }, (_, i) => [a[i], b[i]] as const).filter(
    ([x, y]) => JSON.stringify([x?.src, x?.annotations ?? null]) !== JSON.stringify([y?.src, y?.annotations ?? null]),
  );
  if (!pairs.length) return null;
  const show = (img?: Record<string, any>) =>
    !img ? <p className="text-xs text-slate-400">(none)</p> : hasAnnotations(img.annotations) ? <AnnotatedImage src={img.src} alt={img.alt ?? ''} annotations={img.annotations as Annotations} className="rounded border border-slate-200 dark:border-slate-700" /> : <img src={img.src} alt={img.alt ?? ''} className="max-w-full rounded border border-slate-200 dark:border-slate-700" />;
  return (
    <>
      <h4 className="mb-1 mt-3 text-xs font-semibold uppercase text-slate-500">Image changes</h4>
      {pairs.map(([x, y], i) => (
        <div key={i} className="mb-2 grid grid-cols-2 gap-2 text-xs">
          <div>
            <div className="mb-1 text-red-600">Before</div>
            {show(x)}
          </div>
          <div>
            <div className="mb-1 text-emerald-600">After</div>
            {show(y)}
          </div>
        </div>
      ))}
    </>
  );
}