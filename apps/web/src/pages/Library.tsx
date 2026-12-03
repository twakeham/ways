import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus, Library, Plus, Search, Settings2, Tag, Trash2, Upload, X } from 'lucide-react';
import { get, post, put, patch, del, errorMessage } from '../lib/api';
import { useSession } from '../lib/session';
import { cn, timeAgo } from '../lib/utils';
import { Badge, Button, Card, EmptyState, ErrorBox, Field, Input, Modal, PageLoading, Select, Textarea, useToast } from '../components/ui';

export interface FolderRow {
  id: string;
  parentId: string | null;
  name: string;
  level: 'view' | 'edit' | 'manage';
}

export interface WayRow {
  id: string;
  title: string;
  description: string;
  folderId: string;
  status: string;
  latestVersion: number | null;
  tags: string[];
  ownerName: string;
  updatedAt: string;
  canEdit: boolean;
  draftState?: string;
  snippet?: string;
}

export const useFolders = () => useQuery({ queryKey: ['folders'], queryFn: () => get<FolderRow[]>('/folders') });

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
  // Expand ancestors of the selected folder.
  useEffect(() => {
    if (!selected) return;
    const byId = new Map(folders.map((f) => [f.id, f]));
    const next: Record<string, boolean> = {};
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
            <Link to={`/folders/${f.id}`} className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5">
              {selected === f.id ? <FolderOpen className="h-4 w-4 shrink-0" /> : <Folder className="h-4 w-4 shrink-0 text-slate-400" />}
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

export function LibraryPage() {
  const { folderId } = useParams();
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
            <Select className="sm:w-56 md:hidden" value={folderId ?? ''} onChange={(e) => nav(e.target.value ? `/folders/${e.target.value}` : '/')} aria-label="Folder">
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
      <NewFolderDialog open={newFolder} onClose={() => setNewFolder(false)} parentId={folder?.level === 'manage' ? folderId : undefined} />
      {manage && <ManageFolderDialog folder={manage} onClose={() => setManage(null)} />}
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
    <Link to={`/w/${way.id}`}>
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
    if (open) setF({ title: '', description: '', tags: '', folderId: editable.some((x) => x.id === defaultFolder) ? defaultFolder! : editable[0]?.id ?? '' });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ id: string }>('/ways', { ...f, tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean) });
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
          <Button onClick={submit} loading={busy} disabled={!f.title.trim() || !f.folderId}>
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
        <Select value={f.folderId} onChange={(e) => setF({ ...f, folderId: e.target.value })}>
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

function NewFolderDialog({ open, onClose, parentId }: { open: boolean; onClose: () => void; parentId?: string }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [name, setName] = useState('');
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (open) setName('');
  }, [open]);
  const submit = async () => {
    try {
      const f = await post<{ id: string }>('/folders', { name, parentId: parentId ?? null });
      await qc.invalidateQueries({ queryKey: ['folders'] });
      onClose();
      nav(`/folders/${f.id}`);
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={parentId ? 'New subfolder' : 'New folder'}
      footer={
        <Button onClick={submit} disabled={!name.trim()}>
          Create
        </Button>
      }
    >
      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus onKeyDown={(e) => e.key === 'Enter' && name.trim() && submit()} />
      </Field>
      <ErrorBox error={error} />
    </Modal>
  );
}

interface Perm {
  principalType: 'user' | 'group' | 'everyone';
  principalId: string;
  level: 'view' | 'edit' | 'manage';
}

function ManageFolderDialog({ folder, onClose }: { folder: FolderRow; onClose: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const dir = useQuery({ queryKey: ['directory'], queryFn: () => get<{ users: { id: string; name: string; email: string }[]; groups: { id: string; name: string }[] }>('/users/directory') });
  const perms = useQuery({ queryKey: ['folder-perms', folder.id], queryFn: () => get<{ inheritPermissions: boolean; permissions: Perm[] }>(`/folders/${folder.id}/permissions`) });
  const [name, setName] = useState(folder.name);
  const [inherit, setInherit] = useState(true);
  const [list, setList] = useState<Perm[]>([]);
  const [error, setError] = useState<unknown>(null);
  const loaded = useRef(false);
  useEffect(() => {
    if (perms.data && !loaded.current) {
      loaded.current = true;
      setInherit(perms.data.inheritPermissions);
      setList(perms.data.permissions.map((p) => ({ principalType: p.principalType, principalId: p.principalId, level: p.level })));
    }
  }, [perms.data]);

  const save = async () => {
    setError(null);
    try {
      if (name.trim() !== folder.name) await patch(`/folders/${folder.id}`, { name: name.trim() });
      const r = await put<{ warning?: string }>(`/folders/${folder.id}/permissions`, { inheritPermissions: inherit, permissions: list.filter((p) => p.principalType === 'everyone' || p.principalId) });
      if (r.warning) toast(r.warning);
      await qc.invalidateQueries();
      onClose();
    } catch (e) {
      setError(e);
    }
  };
  const remove = async () => {
    if (!confirm(`Delete folder “${folder.name}”? It must be empty.`)) return;
    try {
      await del(`/folders/${folder.id}`);
      await qc.invalidateQueries({ queryKey: ['folders'] });
      onClose();
      nav('/');
    } catch (e) {
      setError(e);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Folder: ${folder.name}`}
      wide
      footer={
        <>
          <Button variant="danger" className="mr-auto" onClick={remove}>
            <Trash2 className="h-4 w-4" /> Delete
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save}>Save</Button>
        </>
      }
    >
      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className="mb-2 mt-4 text-sm font-semibold">Permissions</div>
      <label className="mb-3 flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5" checked={inherit} onChange={(e) => setInherit(e.target.checked)} />
        <span>
          Inherit permissions from the parent folder
          <span className="block text-xs text-slate-500">
            {inherit ? 'Grants below are added to inherited ones. By default everyone can view and authors can edit.' : 'Only the grants below apply (admins always have access).'}
          </span>
        </span>
      </label>
      <div className="space-y-2">
        {list.map((p, i) => (
          <div key={i} className="flex gap-2">
            <Select
              className="w-36"
              value={p.principalType}
              onChange={(e) => setList(list.map((x, j) => (j === i ? { ...x, principalType: e.target.value as Perm['principalType'], principalId: '' } : x)))}
            >
              <option value="everyone">Everyone</option>
              <option value="user">User</option>
              <option value="group">Group</option>
            </Select>
            {p.principalType !== 'everyone' ? (
              <Select className="flex-1" value={p.principalId} onChange={(e) => setList(list.map((x, j) => (j === i ? { ...x, principalId: e.target.value } : x)))}>
                <option value="">Choose…</option>
                {(p.principalType === 'user' ? dir.data?.users : dir.data?.groups)?.map((x: any) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                    {x.email ? ` (${x.email})` : ''}
                  </option>
                ))}
              </Select>
            ) : (
              <div className="flex-1" />
            )}
            <Select className="w-28" value={p.level} onChange={(e) => setList(list.map((x, j) => (j === i ? { ...x, level: e.target.value as Perm['level'] } : x)))}>
              <option value="view">View</option>
              <option value="edit">Edit</option>
              <option value="manage">Manage</option>
            </Select>
            <Button variant="ghost" size="icon" onClick={() => setList(list.filter((_, j) => j !== i))} aria-label="Remove">
              <X className="h-4 w-4" />
            </Button>
          </div>
        ))}
      </div>
      <Button variant="outline" size="sm" className="mt-2" onClick={() => setList([...list, { principalType: 'group', principalId: '', level: 'view' }])}>
        <Plus className="h-3.5 w-3.5" /> Add grant
      </Button>
      <p className="mt-3 text-xs text-slate-500">Edit and manage only take effect for users with the Author role. Followers are limited to viewing published Ways.</p>
      <div className="mt-3">
        <ErrorBox error={error} />
      </div>
    </Modal>
  );
}

function ImportDialog({ open, onClose, folders, defaultFolder }: { open: boolean; onClose: () => void; folders: FolderRow[]; defaultFolder?: string }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const editable = folders.filter((f) => f.level !== 'view');
  const [folderId, setFolderId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setFolderId(editable.some((x) => x.id === defaultFolder) ? defaultFolder! : editable[0]?.id ?? '');
      setFile(null);
      setError(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const text = await file.text();
      let r: { id: string };
      if (file.name.endsWith('.json')) {
        r = await post('/ways/import/bundle', { folderId, bundle: JSON.parse(text) });
      } else {
        // Mermaid: create a Way, then open the editor with the imported graph.
        const title = file.name.replace(/\.(mmd|mermaid|md|txt)$/i, '');
        r = await post('/ways', { folderId, title });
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
        <Button onClick={submit} loading={busy} disabled={!file || !folderId}>
          Import
        </Button>
      }
    >
      <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
        Import a <strong>Ways bundle</strong> (<code>.ways.json</code>, includes content and images) or a <strong>Mermaid</strong> flowchart (<code>.mmd</code>).
      </p>
      <Field label="File">
        <Input type="file" accept=".json,.mmd,.mermaid,.txt,.md" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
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
