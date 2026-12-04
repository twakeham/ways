import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Folder, FolderPlus, Library, Plus, Search, Settings2, Tag, Upload, X } from 'lucide-react';
import { get, post, errorMessage } from '../lib/api';
import { useSession } from '../lib/session';
import { cn, timeAgo } from '../lib/utils';
import { Badge, Button, Card, EmptyState, ErrorBox, Field, Input, Modal, PageLoading, Select, Textarea } from '../components/ui';
import { FolderIcon, FolderSettingsDialog, useFolders, type FolderRow } from '../components/folders';
import { ReviewStateBadge, type ReviewState } from './WayDetailsPanel';

export { useFolders, type FolderRow };

export interface WayRow {
  id: string;
  title: string;
  description: string;
  folderId: string;
  /** Readable link path below /ways/. */
  path: string;
  status: string;
  latestVersion: number | null;
  tags: string[];
  ownerName: string;
  updatedAt: string;
  canEdit: boolean;
  draftState?: string;
  snippet?: string;
  /** Periodic-review state (editors only). */
  review?: { state: ReviewState; dueAt: string | null };
}


function useDebounced<T>(v: T, ms: number) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

function FolderTree({ folders, selected, onManage }: { folders: FolderRow[]; selected?: string; onManage: (f: FolderRow) => void }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const children = useMemo(() => {
    const m = new Map<string | null, FolderRow[]>();
    for (const f of folders) (m.get(f.parentId) ?? m.set(f.parentId, []).get(f.parentId)!).push(f);
    return m;
  }, [folders]);
  // Expand the selected folder (to show its subfolders) and its ancestors.
  useEffect(() => {
    if (!selected) return;
    const byId = new Map(folders.map((f) => [f.id, f]));
    const next: Record<string, boolean> = { [selected]: true };
    let cur = byId.get(selected)?.parentId;
    while (cur) {
      next[cur] = true;
      cur = byId.get(cur)?.parentId ?? null;
    }
    setOpen((o) => ({ ...o, ...next }));
  }, [selected, folders]);

  const render = (parent: string | null, depth: number) =>
    (children.get(parent) ?? []).map((f) => {
      const kids = children.get(f.id)?.length;
      const isOpen = open[f.id];
      return (
        <div key={f.id}>
          <div className={cn('group flex items-center rounded-md pr-1 text-sm', selected === f.id ? 'bg-accent/10 font-medium text-accent' : 'hover:bg-slate-100 dark:hover:bg-slate-800')} style={{ paddingLeft: depth * 12 }}>
            <button className="p-1 text-slate-400" onClick={() => setOpen((o) => ({ ...o, [f.id]: !o[f.id] }))} aria-label={isOpen ? 'Collapse' : 'Expand'} style={{ visibility: kids ? 'visible' : 'hidden' }}>
              {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
            <Link to={`/ways/${f.path}`} className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5">
              <FolderIcon folder={f} size={16} />
              <span className="truncate">{f.name}</span>
            </Link>
            {f.level === 'manage' && (
              <button className="rounded p-1 text-slate-400 opacity-0 hover:text-slate-700 group-hover:opacity-100 dark:hover:text-slate-200" onClick={() => onManage(f)} aria-label={`Manage ${f.name}`}>
                <Settings2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {isOpen && render(f.id, depth + 1)}
        </div>
      );
    });
  return <div>{render(null, 0)}</div>;
}

/** The library, optionally showing one folder (by `/folders/:folderId`, or a readable `/ways/...` link that resolved to it). */
export function LibraryPage({ folderId: resolvedId }: { folderId?: string } = {}) {
  const { folderId: routeId } = useParams();
  const folderId = resolvedId ?? routeId;
  const nav = useNavigate();
  const { isAuthor, isAdmin } = useSession();
  const folders = useFolders();
  const [q, setQ] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const dq = useDebounced(q, 250);
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<string[]>('/tags') });
  const params = new URLSearchParams();
  if (dq.trim()) params.set('q', dq.trim());
  if (folderId) params.set('folderId', folderId);
  if (tag) params.set('tag', tag);
  if (showArchived) params.set('includeArchived', '1');
  const ways = useQuery({ queryKey: ['ways', params.toString()], queryFn: () => get<WayRow[]>(`/ways?${params}`) });
  const [newWay, setNewWay] = useState(false);
  const [newFolder, setNewFolder] = useState(false);
  const [manage, setManage] = useState<FolderRow | null>(null);
  const [importing, setImporting] = useState(false);

  const folder = folders.data?.find((f) => f.id === folderId);
  const canCreateWay = isAuthor && (folder ? folder.level !== 'view' : folders.data?.some((f) => f.level !== 'view'));
  const canCreateFolder = isAdmin || folder?.level === 'manage';
  // Old /folders/:id links show the readable link instead.
  useEffect(() => {
    if (routeId && folder?.path) nav(`/ways/${folder.path}`, { replace: true });
  }, [routeId, folder?.path, nav]);

  return (
    <div className="flex h-full min-h-0">
      <aside className="hidden w-64 shrink-0 overflow-y-auto border-r border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900 md:block">
        <Link to="/" className={cn('mb-1 flex items-center gap-2 rounded-md px-2 py-1.5 text-sm', !folderId ? 'bg-accent/10 font-medium text-accent' : 'hover:bg-slate-100 dark:hover:bg-slate-800')}>
          <Library className="h-4 w-4" /> All Ways
        </Link>
        <div className="mb-1 mt-3 flex items-center justify-between px-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
          Folders
          {canCreateFolder && (
            <button onClick={() => setNewFolder(true)} className="rounded p-0.5 hover:text-slate-700 dark:hover:text-slate-200" aria-label={folder ? `New folder in ${folder.name}` : 'New folder'} title={folder ? `New folder in ${folder.name}` : 'New folder'}>
              <FolderPlus className="h-4 w-4" />
            </button>
          )}
        </div>
        {folders.data && <FolderTree folders={folders.data} selected={folderId} onManage={setManage} />}
      </aside>

      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl p-4 md:p-8">
          <div className="mb-5 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight">{folder?.name ?? 'All Ways'}</h1>
            <div className="ml-auto flex gap-2">
              {isAuthor && (
                <Button variant="outline" onClick={() => setImporting(true)}>
                  <Upload className="h-4 w-4" /> Import
                </Button>
              )}
              {canCreateWay && (
                <Button onClick={() => setNewWay(true)}>
                  <Plus className="h-4 w-4" /> New Way
                </Button>
              )}
            </div>
          </div>

          <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <Input className="pl-9" placeholder="Search titles and step content…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
            </div>
            <Select className="sm:w-56 md:hidden" value={folderId ?? ''} onChange={(e) => nav(e.target.value ? `/ways/${folders.data?.find((f) => f.id === e.target.value)?.path}` : '/')} aria-label="Folder">
              <option value="">All folders</option>
              {folders.data?.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
            {isAuthor && (
              <label className="flex items-center gap-1.5 whitespace-nowrap text-sm text-slate-600 dark:text-slate-300">
                <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
              </label>
            )}
          </div>

          {!!tags.data?.length && (
            <div className="mb-5 flex flex-wrap gap-1.5">
              {tags.data.map((t) => (
                <button
                  key={t}
                  onClick={() => setTag(tag === t ? null : t)}
                  className={cn('flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs', tag === t ? 'border-accent bg-accent text-accent-fg' : 'border-slate-300 hover:border-accent dark:border-slate-700')}
                >
                  <Tag className="h-3 w-3" /> {t}
                  {tag === t && <X className="h-3 w-3" />}
                </button>
              ))}
            </div>
          )}

          {ways.isLoading ? (
            <PageLoading />
          ) : ways.error ? (
            <ErrorBox error={ways.error} />
          ) : !ways.data?.length ? (
            <EmptyState icon={<Library className="h-12 w-12" />} title={dq || tag ? 'No Ways match your search' : 'No Ways here yet'}>
              {canCreateWay && !dq && <Button onClick={() => setNewWay(true)}>Create the first Way</Button>}
            </EmptyState>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {ways.data.map((w) => (
                <WayCard key={w.id} way={w} folderName={!folderId ? folders.data?.find((f) => f.id === w.folderId)?.name : undefined} />
              ))}
            </div>
          )}
        </div>
      </div>

      <NewWayDialog open={newWay} onClose={() => setNewWay(false)} folders={folders.data ?? []} defaultFolder={folderId} />
      {newFolder && <FolderSettingsDialog parentId={folder?.level === 'manage' ? folderId : undefined} onClose={() => setNewFolder(false)} onCreated={(id) => nav(`/folders/${id}`)} />}
      {manage && <FolderSettingsDialog folder={manage} onClose={() => setManage(null)} />}
      <ImportDialog open={importing} onClose={() => setImporting(false)} folders={folders.data ?? []} defaultFolder={folderId} />
    </div>
  );
}

function Snippet({ text }: { text: string }) {
  const parts = text.split(/(<<.*?>>)/g);
  return (
    <p className="mt-1 line-clamp-2 text-xs text-slate-500">
      {parts.map((p, i) => (p.startsWith('<<') ? <mark key={i} className="rounded bg-yellow-200 px-0.5 text-slate-900 dark:bg-yellow-700 dark:text-white">{p.slice(2, -2)}</mark> : p))}
    </p>
  );
}

function WayCard({ way, folderName }: { way: WayRow; folderName?: string }) {
  return (
    <Link to={`/ways/${way.path}`}>
      <Card className="h-full p-4 transition-shadow hover:border-accent/50 hover:shadow-md">
        <div className="flex items-start gap-2">
          <h3 className="flex-1 font-semibold leading-snug">{way.title}</h3>
          {way.status === 'archived' ? (
            <Badge color="slate">Archived</Badge>
          ) : way.latestVersion ? (
            <Badge color="green">v{way.latestVersion}</Badge>
          ) : (
            <Badge color="amber">Unpublished</Badge>
          )}
          {way.draftState === 'in_review' && <Badge color="blue">In review</Badge>}
          {(way.review?.state === 'due_soon' || way.review?.state === 'overdue') && <ReviewStateBadge review={way.review} />}
        </div>
        {way.description && <p className="mt-1 line-clamp-2 text-sm text-slate-600 dark:text-slate-400">{way.description}</p>}
        {way.snippet && <Snippet text={way.snippet} />}
        <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
          {folderName && (
            <span className="flex items-center gap-1">
              <Folder className="h-3 w-3" /> {folderName}
            </span>
          )}
          {way.tags.map((t) => (
            <Badge key={t}>{t}</Badge>
          ))}
          <span className="ml-auto">Updated {timeAgo(way.updatedAt)}</span>
        </div>
      </Card>
    </Link>
  );
}

function NewWayDialog({ open, onClose, folders, defaultFolder }: { open: boolean; onClose: () => void; folders: FolderRow[]; defaultFolder?: string }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const editable = folders.filter((f) => f.level !== 'view');
  const [f, setF] = useState({ title: '', description: '', tags: '', folderId: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setF({ title: '', description: '', tags: '', folderId: '' });
  }, [open]);
  // Until a folder is picked, default to the current folder (or the first editable one). Derived at render
  // time so it stays right even if the folder list loads or changes after the dialog opens.
  const folderId = editable.some((x) => x.id === f.folderId) ? f.folderId : editable.some((x) => x.id === defaultFolder) ? defaultFolder! : (editable[0]?.id ?? '');
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ id: string }>('/ways', { ...f, folderId, tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean) });
      qc.invalidateQueries({ queryKey: ['ways'] });
      nav(`/w/${r.id}/edit`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New Way"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={busy} disabled={!f.title.trim() || !folderId}>
            Create & open editor
          </Button>
        </>
      }
    >
      <Field label="Title">
        <Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus placeholder="e.g. Reset a user's VPN access" />
      </Field>
      <Field label="Description">
        <Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
      </Field>
      <Field label="Folder">
        <Select value={folderId} onChange={(e) => setF({ ...f, folderId: e.target.value })}>
          {editable.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Tags" hint="Comma separated">
        <Input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} placeholder="vpn, network" />
      </Field>
      <ErrorBox error={error} />
    </Modal>
  );
}

function ImportDialog({ open, onClose, folders, defaultFolder }: { open: boolean; onClose: () => void; folders: FolderRow[]; defaultFolder?: string }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const editable = folders.filter((f) => f.level !== 'view');
  const [folderId, setFolderId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setFolderId(editable.some((x) => x.id === defaultFolder) ? defaultFolder! : editable[0]?.id ?? '');
      setFile(null);
      setTitle('');
      setError(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = async (f: File | null) => {
    setFile(f);
    if (!f) return setTitle('');
    let t = f.name.replace(/\.(ways\.json|json|mmd|mermaid|md|txt)$/i, '');
    if (/\.json$/i.test(f.name)) {
      try {
        t = JSON.parse(await f.text())?.way?.title || t;
      } catch {
        // Invalid JSON is reported on import.
      }
    }
    setTitle(t);
  };
  const submit = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const text = await file.text();
      let r: { id: string };
      if (file.name.endsWith('.json')) {
        r = await post('/ways/import/bundle', { folderId, title: title.trim() || undefined, bundle: JSON.parse(text) });
      } else {
        // Mermaid: create a Way, then open the editor with the imported graph.
        r = await post('/ways', { folderId, title: title.trim() });
        sessionStorage.setItem(`ways-import-${r.id}`, text);
      }
      qc.invalidateQueries({ queryKey: ['ways'] });
      nav(`/w/${r.id}/edit`);
    } catch (e) {
      setError(new Error(errorMessage(e)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Import a Way"
      footer={
        <Button onClick={submit} loading={busy} disabled={!file || !folderId || !title.trim()}>
          Import
        </Button>
      }
    >
      <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
        Import a <strong>Ways bundle</strong> (<code>.ways.json</code>, includes content and images) or a <strong>Mermaid</strong> flowchart (<code>.mmd</code>).
      </p>
      <Field label="File">
        <Input type="file" accept=".json,.mmd,.mermaid,.txt,.md" onChange={(e) => choose(e.target.files?.[0] ?? null)} />
      </Field>
      <Field label="Title" hint="Must be different from other Ways in the folder">
        <Input value={title} onChange={(e) => setTitle(e.target.value)} disabled={!file} />
      </Field>
      <Field label="Folder">
        <Select value={folderId} onChange={(e) => setFolderId(e.target.value)}>
          {editable.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </Select>
      </Field>
      <ErrorBox error={error} />
    </Modal>
  );
}
