import { useMemo, useState, type DragEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, ChevronDown, ChevronRight, FolderPlus, GripVertical, Settings2 } from 'lucide-react';
import { patch, post } from '../lib/api';
import { useSession } from '../lib/session';
import { cn } from '../lib/utils';
import { Badge, Button, ErrorBox, PageLoading, useToast } from '../components/ui';
import { describeInterval, FolderIcon, FolderSettingsDialog, useFolders, type FolderRow } from '../components/folders';

type Drop = { id: string; where: 'before' | 'inside' | 'after' };

/** Admin → Folders: the folder tree with drag to move/reorder, settings, subfolders and archive. */
export function FoldersAdmin() {
  const { isAdmin } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [showArchived, setShowArchived] = useState(false);
  const folders = useFolders(true);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<FolderRow | null>(null);
  const [creating, setCreating] = useState<{ parentId: string | null } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [error, setError] = useState<unknown>(null);

  const list = useMemo(() => (folders.data ?? []).filter((f) => showArchived || !f.archived), [folders.data, showArchived]);
  const byId = useMemo(() => new Map(list.map((f) => [f.id, f])), [list]);
  const children = useMemo(() => {
    const m = new Map<string | null, FolderRow[]>();
    for (const f of list) (m.get(f.parentId) ?? m.set(f.parentId, []).get(f.parentId)!).push(f);
    for (const kids of m.values()) kids.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    return m;
  }, [list]);
  const isOpen = (id: string) => open[id] ?? true;
  const isDescendant = (id: string, of: string) => {
    for (let cur = byId.get(id)?.parentId; cur; cur = byId.get(cur)?.parentId ?? null) if (cur === of) return true;
    return false;
  };

  const refresh = () => qc.invalidateQueries();
  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setError(null);
    try {
      await fn();
      await refresh();
      if (done) toast(done, 'success');
    } catch (e) {
      setError(e);
    }
  };

  const canDropOn = (target: FolderRow, where: Drop['where']) => {
    if (!dragId || dragId === target.id || isDescendant(target.id, dragId)) return false;
    // Moving inside needs manage on the target; before/after needs manage on the target's parent (admins at top level).
    if (where === 'inside') return target.level === 'manage' && !target.archived;
    const parent = target.parentId ? byId.get(target.parentId) : null;
    return parent ? parent.level === 'manage' : isAdmin;
  };
  const onDragOver = (e: DragEvent, target: FolderRow) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    const where: Drop['where'] = y < 0.25 ? 'before' : y > 0.75 ? 'after' : 'inside';
    if (!canDropOn(target, where)) return setDrop(null);
    e.preventDefault();
    setDrop({ id: target.id, where });
  };
  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    const d = drop;
    const moving = dragId ? byId.get(dragId) : undefined;
    setDrop(null);
    setDragId(null);
    if (!d || !moving) return;
    const target = byId.get(d.id)!;
    await act(async () => {
      if (d.where === 'inside') {
        if (moving.parentId !== target.id) await patch(`/folders/${moving.id}`, { parentId: target.id });
        setOpen((o) => ({ ...o, [target.id]: true }));
        return;
      }
      const parentId = target.parentId;
      if (moving.parentId !== parentId) await patch(`/folders/${moving.id}`, { parentId });
      // Reorder all siblings (including archived ones, which may be hidden here) with the moved folder placed.
      const siblings = (folders.data ?? []).filter((f) => f.parentId === parentId && f.id !== moving.id).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
      const at = siblings.findIndex((f) => f.id === target.id) + (d.where === 'after' ? 1 : 0);
      siblings.splice(at, 0, moving);
      await post('/folders/reorder', { parentId, orderedIds: siblings.map((f) => f.id) });
    }, 'Folder moved');
  };

  const render = (parentId: string | null, depth: number): JSX.Element[] =>
    (children.get(parentId) ?? []).map((f) => {
      const kids = children.get(f.id) ?? [];
      const indicator = drop?.id === f.id ? drop.where : null;
      const manage = f.level === 'manage';
      return (
        <div key={f.id}>
          <div
            draggable={manage}
            onDragStart={(e) => {
              setDragId(f.id);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragEnd={() => {
              setDragId(null);
              setDrop(null);
            }}
            onDragOver={(e) => onDragOver(e, f)}
            onDragLeave={() => setDrop((d) => (d?.id === f.id ? null : d))}
            onDrop={onDrop}
            data-testid={`folder-row-${f.name}`}
            className={cn(
              'group relative flex items-center gap-2 rounded-lg border border-transparent py-1.5 pr-2 text-sm',
              f.archived && 'opacity-60',
              indicator === 'inside' ? 'border-accent bg-accent/10' : 'hover:bg-slate-50 dark:hover:bg-slate-800/60',
              dragId === f.id && 'opacity-40',
            )}
            style={{ paddingLeft: depth * 20 + 4 }}
          >
            {indicator === 'before' && <span className="absolute inset-x-0 -top-px h-0.5 rounded bg-accent" />}
            {indicator === 'after' && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded bg-accent" />}
            <GripVertical className={cn('h-4 w-4 shrink-0 text-slate-300', manage ? 'cursor-grab' : 'invisible')} aria-hidden />
            <button
              className="rounded p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              style={{ visibility: kids.length ? 'visible' : 'hidden' }}
              onClick={() => setOpen((o) => ({ ...o, [f.id]: !isOpen(f.id) }))}
              aria-label={isOpen(f.id) ? `Collapse ${f.name}` : `Expand ${f.name}`}
            >
              {isOpen(f.id) ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            </button>
            <FolderIcon folder={f} size={28} className="rounded-md" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate font-medium">{f.name}</span>
                {f.archived && <Badge>{f.archivedAt ? 'Archived' : 'Archived (parent)'}</Badge>}
              </div>
              <div className="truncate text-xs text-slate-500">
                {[f.ownerName ? `Owner: ${f.ownerName}` : 'No owner', `${f.wayCount} Way${f.wayCount === 1 ? '' : 's'}`, f.reviewIntervalMonths != null ? `Review: ${describeInterval(f.reviewIntervalMonths).toLowerCase()}` : null]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
            {manage && (
              <div className="flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                {!f.archived && (
                  <Button variant="ghost" size="icon" onClick={() => setCreating({ parentId: f.id })} aria-label={`New subfolder in ${f.name}`} title="New subfolder">
                    <FolderPlus className="h-4 w-4" />
                  </Button>
                )}
                <Button variant="ghost" size="icon" onClick={() => setEditing(f)} aria-label={`Settings for ${f.name}`} title="Settings">
                  <Settings2 className="h-4 w-4" />
                </Button>
                {f.archivedAt ? (
                  <Button variant="ghost" size="icon" onClick={() => act(() => post(`/folders/${f.id}/restore`), 'Folder restored')} aria-label={`Restore ${f.name}`} title="Restore">
                    <ArchiveRestore className="h-4 w-4" />
                  </Button>
                ) : (
                  !f.archived && (
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() =>
                        confirm(`Archive “${f.name}”? It, its subfolders and their Ways will be hidden until restored.`) && act(() => post(`/folders/${f.id}/archive`), 'Folder archived')
                      }
                      aria-label={`Archive ${f.name}`}
                      title="Archive"
                    >
                      <Archive className="h-4 w-4" />
                    </Button>
                  )
                )}
              </div>
            )}
          </div>
          {isOpen(f.id) && render(f.id, depth + 1)}
        </div>
      );
    });

  if (folders.isLoading) return <PageLoading />;
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="text-sm text-slate-500">Drag a folder onto another to nest it, or between folders to reorder. Hover a folder for its actions.</p>
        <label className="ml-auto flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
        </label>
        {isAdmin && (
          <Button onClick={() => setCreating({ parentId: null })}>
            <FolderPlus className="h-4 w-4" /> New folder
          </Button>
        )}
      </div>
      <ErrorBox error={error ?? folders.error} />
      <div className="rounded-xl border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-slate-900" role="tree" aria-label="Folders">
        {list.length ? render(null, 0) : <p className="p-4 text-sm text-slate-500">No folders yet.</p>}
      </div>
      {editing && <FolderSettingsDialog folder={editing} onClose={() => setEditing(null)} />}
      {creating && (
        <FolderSettingsDialog
          parentId={creating.parentId}
          onClose={() => setCreating(null)}
          onCreated={() => creating.parentId && setOpen((o) => ({ ...o, [creating.parentId!]: true }))}
        />
      )}
    </div>
  );
}
