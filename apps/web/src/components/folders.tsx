import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Folder as FolderGlyph, ImageUp, Trash2, Users, X } from 'lucide-react';
import { del, get, patch, post, put, upload } from '../lib/api';
import { useSession } from '../lib/session';
import { cn } from '../lib/utils';
import { Button, ErrorBox, Field, Input, Modal, Select, Textarea, useToast } from './ui';

export type FolderLevel = 'view' | 'edit' | 'manage';

export interface FolderRow {
  id: string;
  parentId: string | null;
  name: string;
  /** Readable link path below /ways/. */
  path: string;
  description: string;
  ownerId: string | null;
  ownerName: string | null;
  iconUrl: string | null;
  sortOrder: number;
  reviewIntervalMonths: number | null;
  inheritPermissions: boolean;
  archived: boolean;
  archivedAt: string | null;
  wayCount: number;
  level: FolderLevel;
}

export const useFolders = (includeArchived = false) =>
  useQuery({ queryKey: ['folders', includeArchived ? 'all' : 'active'], queryFn: () => get<FolderRow[]>(`/folders${includeArchived ? '?includeArchived=1' : ''}`) });

interface Directory {
  users: { id: string; name: string; email: string }[];
  groups: { id: string; name: string }[];
}
export const useDirectory = (enabled = true) => useQuery({ queryKey: ['directory'], queryFn: () => get<Directory>('/users/directory'), enabled });

/** Deterministic tile colour for folders without an icon. */
const TILE_COLOURS = ['bg-sky-500', 'bg-emerald-500', 'bg-amber-500', 'bg-rose-500', 'bg-violet-500', 'bg-teal-500', 'bg-orange-500', 'bg-indigo-500'];
function tileColour(seed: string) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TILE_COLOURS[h % TILE_COLOURS.length];
}

/** A folder's square icon, or a coloured tile with a folder glyph when it has none. */
export function FolderIcon({ folder, size = 16, className }: { folder: Pick<FolderRow, 'id' | 'name' | 'iconUrl'>; size?: number; className?: string }) {
  const style = { width: size, height: size };
  if (folder.iconUrl) return <img src={folder.iconUrl} alt="" style={style} className={cn('shrink-0 rounded object-cover', className)} />;
  return (
    <span style={style} className={cn('inline-flex shrink-0 items-center justify-center rounded text-white', tileColour(folder.id), className)} aria-hidden>
      <FolderGlyph style={{ width: size * 0.62, height: size * 0.62 }} />
    </span>
  );
}

export const REVIEW_PRESETS = [3, 6, 12, 24];
export function describeInterval(months: number | null | undefined) {
  if (months == null) return 'Inherit from parent';
  if (months === 0) return 'No periodic review';
  return months % 12 === 0 ? `Every ${months / 12} year${months === 12 ? '' : 's'}` : `Every ${months} months`;
}

/** Folder default review interval: inherit (null), none (0), a preset, or a custom number of months. */
function ReviewIntervalPicker({ value, onChange, topLevel }: { value: number | null; onChange: (v: number | null) => void; topLevel: boolean }) {
  const custom = value != null && value !== 0 && !REVIEW_PRESETS.includes(value);
  const [customMode, setCustomMode] = useState(custom);
  const sel = value == null ? 'inherit' : value === 0 ? 'none' : customMode || custom ? 'custom' : String(value);
  return (
    <div className="flex gap-2">
      <Select
        value={sel}
        onChange={(e) => {
          const v = e.target.value;
          setCustomMode(v === 'custom');
          onChange(v === 'inherit' ? null : v === 'none' ? 0 : v === 'custom' ? (value && value > 0 ? value : 18) : Number(v));
        }}
        aria-label="Default review interval"
      >
        <option value="inherit">{topLevel ? 'Not set (no periodic review)' : 'Inherit from parent folder'}</option>
        <option value="none">No periodic review</option>
        {REVIEW_PRESETS.map((m) => (
          <option key={m} value={m}>
            {describeInterval(m)}
          </option>
        ))}
        <option value="custom">Custom…</option>
      </Select>
      {sel === 'custom' && (
        <div className="flex items-center gap-1.5">
          <Input type="number" min={1} max={120} className="w-20" value={value ?? ''} onChange={(e) => onChange(Math.max(1, Math.min(120, Number(e.target.value) || 1)))} aria-label="Months" />
          <span className="text-sm text-slate-500">months</span>
        </div>
      )}
    </div>
  );
}

interface Perm {
  principalType: 'user' | 'group' | 'everyone';
  principalId: string;
  level: FolderLevel;
}

const SECTIONS: { level: FolderLevel; title: string; help: string }[] = [
  { level: 'view', title: 'View & run', help: 'Can find and run published Ways.' },
  { level: 'edit', title: 'Create & edit', help: 'Can also create and edit Ways and submit them for review. No Author role needed.' },
  { level: 'manage', title: 'Manage', help: 'Can also rename the folder, change its icon, add subfolders, set permissions and archive it.' },
];

function PermissionSection({ level, title, help, perms, setPerms, dir }: { level: FolderLevel; title: string; help: string; perms: Perm[]; setPerms: (p: Perm[]) => void; dir?: Directory }) {
  const here = perms.filter((p) => p.level === level);
  const label = (p: Perm) =>
    p.principalType === 'everyone'
      ? 'Everyone'
      : p.principalType === 'group'
        ? (dir?.groups.find((g) => g.id === p.principalId)?.name ?? 'Unknown group')
        : (dir?.users.find((u) => u.id === p.principalId)?.name ?? 'Unknown user');
  const add = (value: string) => {
    if (!value) return;
    const [principalType, principalId = ''] = value.split(':') as [Perm['principalType'], string?];
    // A principal holds one level; adding it here moves it from any other section.
    setPerms([...perms.filter((p) => !(p.principalType === principalType && p.principalId === principalId)), { principalType, principalId, level }]);
  };
  const taken = new Set(here.map((p) => `${p.principalType}:${p.principalId}`));
  return (
    <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
      <div className="text-sm font-semibold">{title}</div>
      <p className="mb-2 text-xs text-slate-500">{help}</p>
      <div className="mb-2 flex flex-wrap gap-1.5">
        {here.length === 0 && <span className="text-xs italic text-slate-400">No one added here</span>}
        {here.map((p) => (
          <span key={`${p.principalType}:${p.principalId}`} className="inline-flex items-center gap-1 rounded-full bg-slate-100 py-0.5 pl-2 pr-1 text-xs dark:bg-slate-800">
            {p.principalType === 'group' && <Users className="h-3 w-3" />}
            {label(p)}
            <button
              className="rounded-full p-0.5 hover:bg-slate-200 dark:hover:bg-slate-700"
              onClick={() => setPerms(perms.filter((x) => x !== p))}
              aria-label={`Remove ${label(p)} from ${title}`}
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
      </div>
      <Select value="" onChange={(e) => add(e.target.value)} aria-label={`Add to ${title}`} className="h-8 text-xs">
        <option value="">Add…</option>
        {!taken.has('everyone:') && <option value="everyone:">Everyone</option>}
        {!!dir?.groups.length && (
          <optgroup label="Groups">
            {dir.groups
              .filter((g) => !taken.has(`group:${g.id}`))
              .map((g) => (
                <option key={g.id} value={`group:${g.id}`}>
                  {g.name}
                </option>
              ))}
          </optgroup>
        )}
        {!!dir?.users.length && (
          <optgroup label="Users">
            {dir.users
              .filter((u) => !taken.has(`user:${u.id}`))
              .map((u) => (
                <option key={u.id} value={`user:${u.id}`}>
                  {u.name} ({u.email})
                </option>
              ))}
          </optgroup>
        )}
      </Select>
    </div>
  );
}

/**
 * Create a folder (when `folder` is omitted) or edit one: details, icon, default review interval,
 * permissions, and archive/restore.
 */
export function FolderSettingsDialog({ folder, parentId, onClose, onCreated }: { folder?: FolderRow; parentId?: string | null; onClose: () => void; onCreated?: (id: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useSession();
  const editing = !!folder;
  const dir = useDirectory();
  const perms = useQuery({
    queryKey: ['folder-perms', folder?.id],
    queryFn: () => get<{ inheritPermissions: boolean; permissions: Perm[] }>(`/folders/${folder!.id}/permissions`),
    enabled: editing,
  });
  const [name, setName] = useState(folder?.name ?? '');
  const [description, setDescription] = useState(folder?.description ?? '');
  const [ownerId, setOwnerId] = useState<string>(folder ? (folder.ownerId ?? '') : (user?.id ?? ''));
  const [review, setReview] = useState<number | null>(folder?.reviewIntervalMonths ?? null);
  const [inherit, setInherit] = useState(true);
  const [list, setList] = useState<Perm[]>([]);
  const [iconUrl, setIconUrl] = useState(folder?.iconUrl ?? null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const loaded = useRef(false);
  useEffect(() => {
    if (perms.data && !loaded.current) {
      loaded.current = true;
      setInherit(perms.data.inheritPermissions);
      setList(perms.data.permissions.map(({ principalType, principalId, level }) => ({ principalType, principalId, level })));
    }
  }, [perms.data]);
  const topLevel = editing ? !folder!.parentId : !parentId;

  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      const details = { name: name.trim(), description, ownerId: ownerId || null, reviewIntervalMonths: review };
      let id = folder?.id;
      if (editing) await patch(`/folders/${id}`, details);
      else id = (await post<{ id: string }>('/folders', { ...details, parentId: parentId ?? null })).id;
      if (editing || list.length || !inherit) {
        const r = await put<{ warning?: string }>(`/folders/${id}/permissions`, { inheritPermissions: inherit, permissions: list });
        if (r.warning) toast(r.warning);
      }
      await qc.invalidateQueries();
      toast(editing ? 'Folder saved' : 'Folder created', 'success');
      onClose();
      if (!editing) onCreated?.(id!);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const setArchived = async (archived: boolean) => {
    if (archived && !confirm(`Archive “${folder!.name}”? It, its subfolders and their Ways will be hidden until restored. Runs in progress can still be finished.`)) return;
    try {
      await post(`/folders/${folder!.id}/${archived ? 'archive' : 'restore'}`);
      await qc.invalidateQueries();
      toast(archived ? 'Folder archived' : 'Folder restored', 'success');
      onClose();
    } catch (e) {
      setError(e);
    }
  };

  const onIcon = async (file?: File) => {
    if (!file || !folder) return;
    try {
      const r = (await upload(`/folders/${folder.id}/icon`, file)) as unknown as { iconUrl: string };
      setIconUrl(r.iconUrl);
      await qc.invalidateQueries({ queryKey: ['folders'] });
    } catch (e) {
      setError(e);
    }
  };
  const removeIcon = async () => {
    try {
      await del(`/folders/${folder!.id}/icon`);
      setIconUrl(null);
      await qc.invalidateQueries({ queryKey: ['folders'] });
    } catch (e) {
      setError(e);
    }
  };

  const users = useMemo(() => dir.data?.users ?? [], [dir.data]);
  return (
    <Modal
      open
      onClose={onClose}
      wide
      title={editing ? `Folder: ${folder!.name}` : parentId ? 'New subfolder' : 'New folder'}
      footer={
        <>
          {editing &&
            (folder!.archivedAt ? (
              <Button variant="outline" className="mr-auto" onClick={() => setArchived(false)}>
                <ArchiveRestore className="h-4 w-4" /> Restore
              </Button>
            ) : (
              <Button variant="danger" className="mr-auto" onClick={() => setArchived(true)}>
                <Archive className="h-4 w-4" /> Archive
              </Button>
            ))}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!name.trim()} loading={busy}>
            {editing ? 'Save' : 'Create'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-[1fr_auto]">
        <div>
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus={!editing} />
          </Field>
          <Field label="Description">
            <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What kind of processes live here?" />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Owner" hint="The owner can always manage this folder and its subfolders.">
              <Select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
                <option value="">No owner</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Default review interval" hint="Ways here are reviewed this often unless they override it. Subfolders inherit it.">
              <ReviewIntervalPicker value={review} onChange={setReview} topLevel={topLevel} />
            </Field>
          </div>
        </div>
        <div className="flex flex-col items-center gap-2">
          <span className="text-sm font-medium">Icon</span>
          <FolderIcon folder={{ id: folder?.id ?? name, name, iconUrl }} size={72} className="rounded-xl" />
          {editing ? (
            <div className="flex gap-1">
              <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                <ImageUp className="h-3.5 w-3.5" /> {iconUrl ? 'Replace' : 'Upload'}
              </Button>
              {iconUrl && (
                <Button variant="ghost" size="icon" onClick={removeIcon} aria-label="Remove icon">
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="hidden" onChange={(e) => onIcon(e.target.files?.[0])} aria-label="Icon file" />
            </div>
          ) : (
            <span className="max-w-[9rem] text-center text-xs text-slate-500">Add an icon after creating the folder.</span>
          )}
        </div>
      </div>

      <div className="mb-2 mt-4 text-sm font-semibold">Permissions</div>
      <label className="mb-3 flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5" checked={inherit} onChange={(e) => setInherit(e.target.checked)} />
        <span>
          Inherit from the parent folder
          <span className="block text-xs text-slate-500">
            {inherit
              ? 'People below are added to those inherited. By default everyone can view and users with the Author role can create & edit.'
              : 'Only the people below have access (plus the owner and admins).'}
          </span>
        </span>
      </label>
      <div className="grid gap-3 md:grid-cols-3">
        {SECTIONS.map((s) => (
          <PermissionSection key={s.level} {...s} perms={list} setPerms={setList} dir={dir.data} />
        ))}
      </div>
      <ErrorBox error={error} />
    </Modal>
  );
}
