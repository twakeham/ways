import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Plus, Trash2, UserPlus } from 'lucide-react';
import { ROLES, type Role } from '@ways/schema';
import { get, post, patch, put, del, upload, errorMessage } from '../lib/api';
import { cn, formatDate } from '../lib/utils';
import { Badge, Button, Card, ErrorBox, Field, Input, Modal, PageLoading, useToast } from '../components/ui';
import { useSession } from '../lib/session';
import { FoldersAdmin } from './AdminFolders';
import { ReviewSchedule } from './ReviewSchedule';

interface UserRow {
  id: string;
  email: string;
  name: string;
  roles: Role[];
  createdAt: string;
  disabledAt: string | null;
  groupIds: string[];
}

const ROLE_HELP: Record<Role, string> = {
  admin: 'Manage users, folders, settings',
  author: 'Create and edit Ways',
  approver: 'Approve or reject submissions',
  follower: 'Run published Ways',
};

export function AdminPage() {
  const { isAdmin } = useSession();
  const link = ({ isActive }: { isActive: boolean }) => cn('rounded-md px-3 py-1.5 text-sm font-medium', isActive ? 'bg-accent/10 text-accent' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800');
  // Folder owners/managers who aren't admins only get the Folders section.
  if (!isAdmin)
    return (
      <div className="mx-auto max-w-5xl p-4 md:p-8">
        <h1 className="mb-4 text-2xl font-bold tracking-tight">Folders</h1>
        <FoldersAdmin />
      </div>
    );
  return (
    <div className="mx-auto max-w-5xl p-4 md:p-8">
      <h1 className="mb-4 text-2xl font-bold tracking-tight">Administration</h1>
      <nav className="mb-6 flex gap-1">
        <NavLink to="/admin/users" className={link}>
          Users
        </NavLink>
        <NavLink to="/admin/groups" className={link}>
          Groups
        </NavLink>
        <NavLink to="/admin/folders" className={link}>
          Folders
        </NavLink>
        <NavLink to="/admin/review-schedule" className={link}>
          Review schedule
        </NavLink>
        <NavLink to="/admin/settings" className={link}>
          Settings
        </NavLink>
        <NavLink to="/admin/audit" className={link}>
          Audit log
        </NavLink>
      </nav>
      <Routes>
        <Route path="users" element={<Users />} />
        <Route path="groups" element={<Groups />} />
        <Route path="folders" element={<FoldersAdmin />} />
        <Route path="review-schedule" element={<ReviewSchedule />} />
        <Route path="settings" element={<SettingsPanel />} />
        <Route path="audit" element={<Audit />} />
        <Route path="*" element={<Navigate to="users" replace />} />
      </Routes>
    </div>
  );
}

function RolePicker({ value, onChange }: { value: Role[]; onChange: (r: Role[]) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {ROLES.map((r) => (
        <label key={r} className="flex items-start gap-2 rounded-md border border-slate-200 p-2 text-sm dark:border-slate-700">
          <input type="checkbox" className="mt-0.5" checked={value.includes(r)} onChange={(e) => onChange(e.target.checked ? [...value, r] : value.filter((x) => x !== r))} />
          <span>
            <span className="font-medium capitalize">{r}</span>
            <span className="block text-xs text-slate-500">{ROLE_HELP[r]}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

function InviteLink({ url }: { url: string }) {
  const toast = useToast();
  return (
    <div className="mt-3 rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm dark:border-emerald-800 dark:bg-emerald-950">
      <p className="mb-1 font-medium">Invite link (valid 7 days)</p>
      <div className="flex gap-2">
        <Input readOnly value={url} onFocus={(e) => e.target.select()} />
        <Button
          variant="outline"
          size="icon"
          onClick={() => {
            navigator.clipboard.writeText(url);
            toast('Copied');
          }}
          aria-label="Copy link"
        >
          <Copy className="h-4 w-4" />
        </Button>
      </div>
      <p className="mt-1 text-xs text-slate-500">It has also been emailed if SMTP is configured.</p>
    </div>
  );
}

function Users() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['users'], queryFn: () => get<UserRow[]>('/users') });
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [form, setForm] = useState({ name: '', email: '', password: '', roles: ['follower'] as Role[] });
  const [invite, setInvite] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const create = async () => {
    setError(null);
    try {
      const r = await post<{ inviteUrl?: string }>('/users', { ...form, password: form.password || undefined });
      qc.invalidateQueries({ queryKey: ['users'] });
      if (r.inviteUrl) setInvite(r.inviteUrl);
      else setCreating(false);
    } catch (e) {
      setError(e);
    }
  };
  const save = async () => {
    if (!editing) return;
    setError(null);
    try {
      await patch(`/users/${editing.id}`, { name: editing.name, roles: editing.roles, ...(form.password ? { password: form.password } : {}) });
      qc.invalidateQueries({ queryKey: ['users'] });
      setEditing(null);
    } catch (e) {
      setError(e);
    }
  };
  const toggleDisabled = async (u: UserRow) => {
    try {
      await patch(`/users/${u.id}`, { disabled: !u.disabledAt });
      qc.invalidateQueries({ queryKey: ['users'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  if (q.isLoading) return <PageLoading />;
  return (
    <div>
      <div className="mb-3 flex justify-end">
        <Button
          onClick={() => {
            setForm({ name: '', email: '', password: '', roles: ['follower'] });
            setInvite(null);
            setError(null);
            setCreating(true);
          }}
        >
          <UserPlus className="h-4 w-4" /> Add user
        </Button>
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500 dark:bg-slate-900">
            <tr>
              <th className="px-3 py-2">Name</th>
              <th className="px-3 py-2">Email</th>
              <th className="px-3 py-2">Roles</th>
              <th className="px-3 py-2">Created</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {q.data?.map((u) => (
              <tr key={u.id} className={cn('border-t border-slate-200 dark:border-slate-800', u.disabledAt && 'opacity-50')}>
                <td className="px-3 py-2 font-medium">
                  {u.name} {u.disabledAt && <Badge>Disabled</Badge>}
                </td>
                <td className="px-3 py-2">{u.email}</td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-1">
                    {u.roles.map((r) => (
                      <Badge key={r} color={r === 'admin' ? 'red' : r === 'approver' ? 'blue' : r === 'author' ? 'accent' : 'slate'}>
                        {r}
                      </Badge>
                    ))}
                  </div>
                </td>
                <td className="px-3 py-2 text-slate-500">{formatDate(u.createdAt)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">
                  <button
                    className="mr-3 text-accent hover:underline"
                    onClick={() => {
                      setForm({ ...form, password: '' });
                      setError(null);
                      setEditing({ ...u });
                    }}
                  >
                    Edit
                  </button>
                  <button
                    className="mr-3 text-accent hover:underline"
                    onClick={async () => {
                      const r = await post<{ inviteUrl: string }>(`/users/${u.id}/invite`);
                      setInvite(r.inviteUrl);
                      setEditing(null);
                      setCreating(true);
                    }}
                  >
                    Reset link
                  </button>
                  <button className="text-accent hover:underline" onClick={() => toggleDisabled(u)}>
                    {u.disabledAt ? 'Enable' : 'Disable'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title={invite ? 'Share this link' : 'Add user'}
        footer={
          invite ? (
            <Button onClick={() => setCreating(false)}>Done</Button>
          ) : (
            <Button onClick={create} disabled={!form.name || !form.email || !form.roles.length}>
              Create user
            </Button>
          )
        }
      >
        {invite ? (
          <InviteLink url={invite} />
        ) : (
          <>
            <Field label="Name">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus />
            </Field>
            <Field label="Email">
              <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </Field>
            <Field label="Initial password" hint="Leave blank to generate an invite link instead">
              <Input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </Field>
            <Field label="Roles">
              <RolePicker value={form.roles} onChange={(roles) => setForm({ ...form, roles })} />
            </Field>
            <ErrorBox error={error} />
          </>
        )}
      </Modal>

      {editing && (
        <Modal open onClose={() => setEditing(null)} title={`Edit ${editing.email}`} footer={<Button onClick={save}>Save</Button>}>
          <Field label="Name">
            <Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
          </Field>
          <Field label="Roles">
            <RolePicker value={editing.roles} onChange={(roles) => setEditing({ ...editing, roles })} />
          </Field>
          <Field label="Set new password" hint="Optional — signs the user out everywhere">
            <Input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </Field>
          <ErrorBox error={error} />
        </Modal>
      )}
    </div>
  );
}

function Groups() {
  const qc = useQueryClient();
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => get<{ id: string; name: string; memberIds: string[] }[]>('/groups') });
  const users = useQuery({ queryKey: ['users'], queryFn: () => get<UserRow[]>('/users') });
  const [edit, setEdit] = useState<{ id?: string; name: string; memberIds: string[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const save = async () => {
    if (!edit) return;
    try {
      if (edit.id) await put(`/groups/${edit.id}`, { name: edit.name, memberIds: edit.memberIds });
      else await post('/groups', { name: edit.name, memberIds: edit.memberIds });
      qc.invalidateQueries({ queryKey: ['groups'] });
      setEdit(null);
    } catch (e) {
      setError(e);
    }
  };
  const remove = async (id: string) => {
    if (!confirm('Delete this group? Folder permissions granted to it will be removed.')) return;
    await del(`/groups/${id}`);
    qc.invalidateQueries({ queryKey: ['groups'] });
  };
  const name = (id: string) => users.data?.find((u) => u.id === id)?.name ?? id;
  return (
    <div>
      <div className="mb-3 flex justify-end">
        <Button onClick={() => (setError(null), setEdit({ name: '', memberIds: [] }))}>
          <Plus className="h-4 w-4" /> New group
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {groups.data?.map((g) => (
          <Card key={g.id} className="p-4">
            <div className="flex items-center">
              <h3 className="flex-1 font-semibold">{g.name}</h3>
              <button className="mr-2 text-sm text-accent hover:underline" onClick={() => (setError(null), setEdit({ ...g }))}>
                Edit
              </button>
              <button className="text-slate-400 hover:text-red-500" onClick={() => remove(g.id)} aria-label="Delete group">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-sm text-slate-500">{g.memberIds.map(name).join(', ') || 'No members'}</p>
          </Card>
        ))}
        {!groups.data?.length && <p className="text-sm text-slate-500">Groups make it easy to grant folder access to teams (e.g. “HR”).</p>}
      </div>
      {edit && (
        <Modal open onClose={() => setEdit(null)} title={edit.id ? 'Edit group' : 'New group'} footer={<Button onClick={save} disabled={!edit.name.trim()}>Save</Button>}>
          <Field label="Name">
            <Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} autoFocus />
          </Field>
          <Field label="Members">
            <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border border-slate-200 p-2 dark:border-slate-700">
              {users.data?.map((u) => (
                <label key={u.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={edit.memberIds.includes(u.id)}
                    onChange={(e) => setEdit({ ...edit, memberIds: e.target.checked ? [...edit.memberIds, u.id] : edit.memberIds.filter((x) => x !== u.id) })}
                  />
                  {u.name} <span className="text-slate-500">{u.email}</span>
                </label>
              ))}
            </div>
          </Field>
          <ErrorBox error={error} />
        </Modal>
      )}
    </div>
  );
}

function SettingsPanel() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => get<{ appName: string; accentColor: string; runRetentionDays: number | null; reviewLeadDays: number; logoUrl: string | null }>('/settings') });
  const [f, setF] = useState({ appName: '', accentColor: '#4f46e5', runRetentionDays: '', reviewLeadDays: '30' });
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (q.data) setF({ appName: q.data.appName, accentColor: q.data.accentColor, runRetentionDays: q.data.runRetentionDays?.toString() ?? '', reviewLeadDays: String(q.data.reviewLeadDays ?? 30) });
  }, [q.data]);
  const save = async () => {
    setError(null);
    try {
      await patch('/settings', { appName: f.appName, accentColor: f.accentColor, runRetentionDays: f.runRetentionDays ? Number(f.runRetentionDays) : null, reviewLeadDays: Number(f.reviewLeadDays) || 30 });
      await qc.invalidateQueries();
      toast('Settings saved', 'success');
    } catch (e) {
      setError(e);
    }
  };
  if (q.isLoading) return <PageLoading />;
  return (
    <Card className="max-w-xl p-5">
      <h2 className="mb-3 font-semibold">Branding</h2>
      <Field label="Application name">
        <Input value={f.appName} onChange={(e) => setF({ ...f, appName: e.target.value })} />
      </Field>
      <Field label="Accent colour">
        <div className="flex items-center gap-2">
          <input type="color" value={f.accentColor} onChange={(e) => setF({ ...f, accentColor: e.target.value })} className="h-9 w-12 cursor-pointer rounded border border-slate-300 dark:border-slate-700" />
          <Input className="w-32 font-mono" value={f.accentColor} onChange={(e) => setF({ ...f, accentColor: e.target.value })} />
        </div>
      </Field>
      <Field label="Logo" hint="PNG, JPEG, GIF or WebP. Shown in the header.">
        <div className="flex items-center gap-3">
          {q.data?.logoUrl && <img src={q.data.logoUrl} alt="Current logo" className="h-10 max-w-[160px] rounded border border-slate-200 object-contain p-1 dark:border-slate-700" />}
          <Input
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            className="max-w-xs"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                await upload('/settings/logo', file);
                await qc.invalidateQueries();
              } catch (err) {
                toast(errorMessage(err), 'error');
              }
            }}
          />
          {q.data?.logoUrl && (
            <Button
              variant="ghost"
              size="sm"
              onClick={async () => {
                await del('/settings/logo');
                await qc.invalidateQueries();
              }}
            >
              Remove
            </Button>
          )}
        </div>
      </Field>
      <h2 className="mb-3 mt-6 font-semibold">Data retention</h2>
      <Field label="Delete finished runs after (days)" hint="Leave blank to keep runs forever. Applies to completed and abandoned runs. Runs are marked abandoned after 30 days of inactivity.">
        <Input type="number" min={1} className="w-40" value={f.runRetentionDays} onChange={(e) => setF({ ...f, runRetentionDays: e.target.value })} placeholder="Forever" />
      </Field>
      <h2 className="mb-3 mt-6 font-semibold">Periodic review</h2>
      <Field label="Start reminders this many days before a review is due" hint="Responsible people are reminded then, on the due date, and weekly while overdue. Ways in this window show as “Review due soon”.">
        <Input type="number" min={1} max={365} className="w-40" value={f.reviewLeadDays} onChange={(e) => setF({ ...f, reviewLeadDays: e.target.value })} />
      </Field>
      <ErrorBox error={error} />
      <Button className="mt-2" onClick={save}>
        Save settings
      </Button>
    </Card>
  );
}

function Audit() {
  const q = useQuery({ queryKey: ['audit'], queryFn: () => get<any[]>('/audit?take=300') });
  const users = useQuery({ queryKey: ['users'], queryFn: () => get<UserRow[]>('/users') });
  const name = (id: string | null) => (id ? users.data?.find((u) => u.id === id)?.name ?? id : 'system');
  if (q.isLoading) return <PageLoading />;
  return (
    <Card className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500 dark:bg-slate-900">
          <tr>
            <th className="px-3 py-2">When</th>
            <th className="px-3 py-2">Who</th>
            <th className="px-3 py-2">Action</th>
            <th className="px-3 py-2">Entity</th>
          </tr>
        </thead>
        <tbody>
          {q.data?.map((a) => (
            <tr key={a.id} className="border-t border-slate-200 align-top dark:border-slate-800">
              <td className="whitespace-nowrap px-3 py-1.5 text-slate-500">{formatDate(a.at)}</td>
              <td className="px-3 py-1.5">{name(a.actorId)}</td>
              <td className="px-3 py-1.5 font-mono text-xs">{a.action}</td>
              <td className="px-3 py-1.5 text-xs text-slate-500">
                {a.entityType}:{a.entityId}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
