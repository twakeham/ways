import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Download, Eye, FlaskConical, Lock, Pencil, Play, PlayCircle, Settings2 } from 'lucide-react';
import { get, post, patch, del, errorMessage } from '../lib/api';
import { formatDate, timeAgo } from '../lib/utils';
import { Badge, Button, Card, ErrorBox, Field, Input, Modal, PageLoading, Select, Tabs, Textarea, useToast } from '../components/ui';
import { useFolders } from './Library';

export interface WayDetail {
  id: string;
  title: string;
  description: string;
  folderId: string;
  status: string;
  latestVersion: number | null;
  ownerName: string;
  tags: string[];
  level: string;
  canEdit: boolean;
  versions: { number: number; title: string; publishedAt: string; publishedByName: string; submittedByName: string }[];
  draft?: { state: string; updatedAt: string; lock: { userId: string; userName: string } | null };
  pendingReview: { id: string } | null;
  lastDecision: { status: string; comment: string | null; reviewerName: string; decidedAt: string; reviewId: string } | null;
}

export function WayPage() {
  const { wayId } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['way', wayId], queryFn: () => get<WayDetail>(`/ways/${wayId}`) });
  const myRuns = useQuery({ queryKey: ['runs', 'way', wayId], queryFn: () => get<any[]>(`/runs?wayId=${wayId}`) });
  const [tab, setTab] = useState<'versions' | 'runs' | 'reviews'>('versions');
  const [editing, setEditing] = useState(false);
  const [starting, setStarting] = useState(false);

  if (q.isLoading) return <PageLoading />;
  if (q.error) return <div className="p-6"><ErrorBox error={q.error} /></div>;
  const way = q.data!;
  const inProgress = (myRuns.data ?? []).filter((r) => r.status === 'in_progress');
  const completed = (myRuns.data ?? []).filter((r) => r.status !== 'in_progress');

  const start = async () => {
    setStarting(true);
    try {
      const r = await post<{ id: string }>(`/ways/${way.id}/runs`);
      qc.invalidateQueries({ queryKey: ['runs'] });
      nav(`/runs/${r.id}`);
    } catch (e) {
      toast(errorMessage(e), 'error');
      setStarting(false);
    }
  };

  const archive = async () => {
    const archived = way.status !== 'archived';
    if (archived && !confirm('Archive this Way? Followers will no longer see it. Runs in progress can still be completed.')) return;
    await post(`/ways/${way.id}/archive`, { archived });
    qc.invalidateQueries();
  };

  const inReview = way.draft?.state === 'in_review';
  const lock = way.draft?.lock;

  return (
    <div className="mx-auto max-w-5xl p-4 md:p-8">
      <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-start">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">{way.title}</h1>
            {way.latestVersion ? <Badge color="green">v{way.latestVersion}</Badge> : <Badge color="amber">Unpublished</Badge>}
            {way.status === 'archived' && <Badge>Archived</Badge>}
            {inReview && <Badge color="blue">In review</Badge>}
          </div>
          {way.description && <p className="mt-2 text-slate-600 dark:text-slate-300">{way.description}</p>}
          <div className="mt-2 flex flex-wrap gap-1.5 text-xs text-slate-500">
            <span>Owner: {way.ownerName}</span>
            {way.tags.map((t) => (
              <Badge key={t}>{t}</Badge>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {way.latestVersion && way.status === 'active' && (
            <Button onClick={start} loading={starting} className="h-10 px-5 text-base">
              <Play className="h-4 w-4" /> Start
            </Button>
          )}
          {way.latestVersion && (
            <Link to={`/w/${way.id}/v/${way.latestVersion}`}>
              <Button variant="outline" className="h-10">
                <Eye className="h-4 w-4" /> Browse steps
              </Button>
            </Link>
          )}
        </div>
      </div>

      {inProgress.length > 0 && (
        <Card className="mb-6 p-4">
          <h2 className="mb-2 text-sm font-semibold">Continue where you left off</h2>
          <div className="space-y-2">
            {inProgress.map((r) => (
              <Link key={r.id} to={`/runs/${r.id}`} className="flex items-center gap-3 rounded-md border border-slate-200 px-3 py-2 text-sm hover:border-accent dark:border-slate-700">
                <PlayCircle className="h-5 w-5 text-accent" />
                <span className="flex-1">
                  At <strong>{r.currentStepTitle}</strong> · v{r.version}
                </span>
                <span className="text-xs text-slate-500">{timeAgo(r.updatedAt)}</span>
              </Link>
            ))}
          </div>
        </Card>
      )}

      {way.canEdit && (
        <Card className="mb-6 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-2 text-sm font-semibold">Authoring</h2>
            <Button onClick={() => nav(`/w/${way.id}/edit`)} disabled={way.status === 'archived'}>
              <Pencil className="h-4 w-4" /> {inReview ? 'View draft' : 'Edit flow'}
            </Button>
            <Button variant="outline" onClick={() => nav(`/w/${way.id}/preview`)}>
              <FlaskConical className="h-4 w-4" /> Preview draft
            </Button>
            <Button variant="outline" onClick={() => setEditing(true)}>
              <Settings2 className="h-4 w-4" /> Details
            </Button>
            <ExportMenu way={way} />
            <Button variant="ghost" onClick={archive}>
              {way.status === 'archived' ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
              {way.status === 'archived' ? 'Unarchive' : 'Archive'}
            </Button>
          </div>
          <div className="mt-3 space-y-2 text-sm">
            {lock && (
              <p className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
                <Lock className="h-4 w-4" /> Being edited by {lock.userName}
              </p>
            )}
            {way.draft && <p className="text-xs text-slate-500">Draft last saved {timeAgo(way.draft.updatedAt)}</p>}
            {way.pendingReview && (
              <p>
                Submitted for review —{' '}
                <Link to={`/reviews/${way.pendingReview.id}`} className="text-accent hover:underline">
                  open review
                </Link>
              </p>
            )}
            {!inReview && way.lastDecision?.status === 'rejected' && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950">
                <p className="font-medium text-amber-900 dark:text-amber-200">
                  Changes requested by {way.lastDecision.reviewerName} {timeAgo(way.lastDecision.decidedAt)}
                </p>
                <p className="mt-1 whitespace-pre-wrap text-amber-900 dark:text-amber-100">{way.lastDecision.comment}</p>
              </div>
            )}
          </div>
        </Card>
      )}

      {way.canEdit ? (
        <>
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              { value: 'versions', label: `Versions (${way.versions.length})` },
              { value: 'runs', label: 'Run history' },
              { value: 'reviews', label: 'Reviews' },
            ]}
          />
          <div className="mt-4">
            {tab === 'versions' && <Versions way={way} />}
            {tab === 'runs' && <RunHistory wayId={way.id} versions={way.versions.map((v) => v.number)} />}
            {tab === 'reviews' && <ReviewHistory wayId={way.id} />}
          </div>
        </>
      ) : (
        completed.length > 0 && (
          <Card className="p-4">
            <h2 className="mb-2 text-sm font-semibold">Your previous runs</h2>
            <RunsTable runs={completed} />
          </Card>
        )
      )}

      {editing && <DetailsDialog way={way} onClose={() => setEditing(false)} />}
    </div>
  );
}

function ExportMenu({ way }: { way: WayDetail }) {
  const [source, setSource] = useState(way.latestVersion ? 'latest' : 'draft');
  return (
    <div className="flex items-center gap-1 rounded-md border border-slate-300 pl-2 dark:border-slate-700">
      <Download className="h-4 w-4 text-slate-400" />
      <select className="h-8 bg-transparent text-sm" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Export source">
        <option value="draft">Draft</option>
        {way.latestVersion && <option value="latest">Published (v{way.latestVersion})</option>}
      </select>
      <a className="px-2 text-sm text-accent hover:underline" href={`/api/v1/ways/${way.id}/export/mermaid?source=${source}`}>
        Mermaid
      </a>
      <a className="px-2 text-sm text-accent hover:underline" href={`/api/v1/ways/${way.id}/export/bundle?source=${source}`}>
        Bundle
      </a>
    </div>
  );
}

function Versions({ way }: { way: WayDetail }) {
  const nav = useNavigate();
  const toast = useToast();
  const restore = async (n: number) => {
    if (!confirm(`Replace the current draft with v${n}? The restored draft will need approval before it is published.`)) return;
    try {
      await post(`/ways/${way.id}/draft/lock`);
      await post(`/ways/${way.id}/draft/restore/${n}`);
      await del(`/ways/${way.id}/draft/lock`);
      toast(`Draft restored from v${n}`, 'success');
      nav(`/w/${way.id}/edit`);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  if (!way.versions.length) return <p className="text-sm text-slate-500">No published versions yet. Submit the draft for review to publish v1.</p>;
  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500 dark:bg-slate-900">
          <tr>
            <th className="px-3 py-2">Version</th>
            <th className="px-3 py-2">Published</th>
            <th className="px-3 py-2">Author</th>
            <th className="px-3 py-2">Approved by</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {way.versions.map((v) => (
            <tr key={v.number} className="border-t border-slate-200 dark:border-slate-800">
              <td className="px-3 py-2 font-medium">
                v{v.number} {v.number === way.latestVersion && <Badge color="green">Latest</Badge>}
              </td>
              <td className="px-3 py-2">{formatDate(v.publishedAt)}</td>
              <td className="px-3 py-2">{v.submittedByName}</td>
              <td className="px-3 py-2">{v.publishedByName}</td>
              <td className="px-3 py-2 text-right">
                <Link to={`/w/${way.id}/v/${v.number}`} className="mr-3 text-accent hover:underline">
                  View
                </Link>
                {way.draft?.state !== 'in_review' && (
                  <button className="text-accent hover:underline" onClick={() => restore(v.number)}>
                    Restore to draft
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const statusBadge = (s: string) => (s === 'completed' ? <Badge color="green">Completed</Badge> : s === 'abandoned' ? <Badge color="amber">Abandoned</Badge> : <Badge color="blue">In progress</Badge>);

function RunsTable({ runs, showUser }: { runs: any[]; showUser?: boolean }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500 dark:bg-slate-900">
          <tr>
            {showUser && <th className="px-3 py-2">User</th>}
            <th className="px-3 py-2">Version</th>
            <th className="px-3 py-2">Status</th>
            <th className="px-3 py-2">Outcome</th>
            <th className="px-3 py-2">Started</th>
            <th className="px-3 py-2">Last activity</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.id} className="border-t border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-900">
              {showUser && (
                <td className="px-3 py-2">
                  <Link to={`/runs/${r.id}`} className="text-accent hover:underline">
                    {r.userName}
                  </Link>
                </td>
              )}
              <td className="px-3 py-2">{showUser ? `v${r.version}` : <Link to={`/runs/${r.id}`} className="text-accent hover:underline">v{r.version}</Link>}</td>
              <td className="px-3 py-2">{statusBadge(r.status)}</td>
              <td className="px-3 py-2">{r.outcome}</td>
              <td className="px-3 py-2">{formatDate(r.startedAt)}</td>
              <td className="px-3 py-2">{timeAgo(r.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RunHistory({ wayId, versions }: { wayId: string; versions: number[] }) {
  const [status, setStatus] = useState('');
  const [version, setVersion] = useState('');
  const q = useQuery({ queryKey: ['way-runs', wayId, status, version], queryFn: () => get<any[]>(`/ways/${wayId}/runs?status=${status}&version=${version}`) });
  return (
    <div>
      <div className="mb-3 flex gap-2">
        <Select className="w-40" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          <option value="in_progress">In progress</option>
          <option value="completed">Completed</option>
          <option value="abandoned">Abandoned</option>
        </Select>
        <Select className="w-36" value={version} onChange={(e) => setVersion(e.target.value)} aria-label="Version">
          <option value="">All versions</option>
          {versions.map((v) => (
            <option key={v} value={v}>
              v{v}
            </option>
          ))}
        </Select>
      </div>
      {q.data?.length ? <RunsTable runs={q.data} showUser /> : <p className="text-sm text-slate-500">No runs yet.</p>}
    </div>
  );
}

function ReviewHistory({ wayId }: { wayId: string }) {
  const q = useQuery({ queryKey: ['reviews', 'way', wayId], queryFn: () => get<any[]>(`/reviews?status=all&wayId=${wayId}`) });
  if (!q.data?.length) return <p className="text-sm text-slate-500">No reviews yet.</p>;
  return (
    <div className="space-y-2">
      {q.data.map((r) => (
        <Link key={r.id} to={`/reviews/${r.id}`} className="block rounded-lg border border-slate-200 p-3 text-sm hover:border-accent dark:border-slate-800">
          <div className="flex items-center gap-2">
            <ReviewStatus status={r.status} />
            <span>Submitted by {r.submittedByName}</span>
            <span className="ml-auto text-xs text-slate-500">{formatDate(r.createdAt)}</span>
          </div>
          {r.comment && <p className="mt-1 text-slate-600 dark:text-slate-300">“{r.comment}” — {r.reviewerName}</p>}
        </Link>
      ))}
    </div>
  );
}

export function ReviewStatus({ status }: { status: string }) {
  const map: Record<string, [any, string]> = {
    pending: ['blue', 'Pending'],
    approved: ['green', 'Approved'],
    rejected: ['red', 'Changes requested'],
    withdrawn: ['slate', 'Withdrawn'],
  };
  const [c, l] = map[status] ?? ['slate', status];
  return <Badge color={c}>{l}</Badge>;
}

function DetailsDialog({ way, onClose }: { way: WayDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const folders = useFolders();
  const [f, setF] = useState({ title: way.title, description: way.description, tags: way.tags.join(', '), folderId: way.folderId });
  const [error, setError] = useState<unknown>(null);
  useEffect(() => setError(null), [f]);
  const save = async () => {
    try {
      await patch(`/ways/${way.id}`, { ...f, tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean) });
      await qc.invalidateQueries();
      onClose();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Modal open onClose={onClose} title="Way details" footer={<Button onClick={save}>Save</Button>}>
      <Field label="Title">
        <Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      </Field>
      <Field label="Description">
        <Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
      </Field>
      <Field label="Folder">
        <Select value={f.folderId} onChange={(e) => setF({ ...f, folderId: e.target.value })}>
          {folders.data
            ?.filter((x) => x.level !== 'view')
            .map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
        </Select>
      </Field>
      <Field label="Tags" hint="Comma separated">
        <Input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} />
      </Field>
      <p className="text-xs text-slate-500">Details update immediately and do not require review.</p>
      <ErrorBox error={error} />
    </Modal>
  );
}
