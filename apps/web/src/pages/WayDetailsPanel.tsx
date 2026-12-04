import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarClock, ClipboardCheck, Save, Send } from 'lucide-react';
import { patch, post } from '../lib/api';
import { useSession } from '../lib/session';
import { cn, formatDay } from '../lib/utils';
import { Badge, Button, ErrorBox, Field, Input, Modal, Select, Textarea, useToast } from '../components/ui';
import { describeInterval, REVIEW_PRESETS, useDirectory, useFolders } from '../components/folders';

export type ReviewState = 'none' | 'not_published' | 'ok' | 'due_soon' | 'overdue';
export type ResponsibleType = 'owner' | 'user' | 'group';

export interface WayReview {
  intervalMonths: number | null;
  effectiveMonths: number;
  source: 'way' | 'folder' | 'none';
  inheritedFrom: { folderId: string; folderName: string; months: number } | null;
  lastApprovedAt: string | null;
  dueAt: string | null;
  state: ReviewState;
  responsibleType: ResponsibleType;
  responsibleId: string | null;
  responsibleName: string;
  isResponsible: boolean;
  canStart: boolean;
  draftHasChanges: boolean;
}

interface DetailsWay {
  id: string;
  title: string;
  description: string;
  folderId: string;
  ownerId: string;
  allowResume: boolean;
  tags: string[];
  review: WayReview;
  pendingSettingsReview: { id: string; settings: { reviewIntervalMonths: number | null; reviewResponsibleType: ResponsibleType; reviewResponsibleId: string | null } } | null;
}

/** Badge for a Way's periodic-review state (nothing for "none"). */
export function ReviewStateBadge({ review }: { review: Pick<WayReview, 'state' | 'dueAt'> }) {
  switch (review.state) {
    case 'overdue':
      return <Badge color="red">Review overdue</Badge>;
    case 'due_soon':
      return <Badge color="amber">Review due {review.dueAt ? formatDay(review.dueAt) : 'soon'}</Badge>;
    case 'ok':
      return <Badge color="green">Reviewed</Badge>;
    default:
      return null;
  }
}

/** Editable details (immediate) and periodic-review settings (via an approver) for the Authoring panel. */
export function WayDetailsPanel({ way }: { way: DetailsWay }) {
  const qc = useQueryClient();
  const toast = useToast();
  const folders = useFolders();
  const dir = useDirectory();
  const initial = useMemo(
    () => ({ title: way.title, description: way.description, folderId: way.folderId, tags: way.tags.join(', '), ownerId: way.ownerId, allowResume: way.allowResume }),
    [way.title, way.description, way.folderId, way.tags, way.ownerId, way.allowResume],
  );
  const [f, setF] = useState(initial);
  useEffect(() => setF(initial), [initial]);
  const dirty = JSON.stringify(f) !== JSON.stringify(initial);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      await patch(`/ways/${way.id}`, { ...f, tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean) });
      await qc.invalidateQueries();
      toast('Details saved', 'success');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 grid gap-6 border-t border-slate-200 pt-4 dark:border-slate-800 lg:grid-cols-2">
      <section aria-labelledby="details-heading">
        <h3 id="details-heading" className="mb-2 text-sm font-semibold">
          Details
        </h3>
        <Field label="Title">
          <Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </Field>
        <Field label="Description">
          <Textarea rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Folder">
            <Select value={f.folderId} onChange={(e) => setF({ ...f, folderId: e.target.value })}>
              {folders.data
                ?.filter((x) => x.level !== 'view' || x.id === way.folderId)
                .map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Owner">
            <Select value={f.ownerId} onChange={(e) => setF({ ...f, ownerId: e.target.value })}>
              {!dir.data?.users.some((u) => u.id === f.ownerId) && <option value={f.ownerId}>Current owner</option>}
              {dir.data?.users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Tags" hint="Comma separated">
          <Input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} />
        </Field>
        <label className="mb-3 flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5" checked={f.allowResume} onChange={(e) => setF({ ...f, allowResume: e.target.checked })} />
          <span>
            Allow resuming runs
            <span className="block text-xs text-slate-500">Show “Continue where you left off” on the Way page. When off, Start always begins a fresh run.</span>
          </span>
        </label>
        <div className="flex items-center gap-2">
          <Button onClick={save} disabled={!dirty || !f.title.trim()} loading={busy}>
            Save details
          </Button>
          {dirty && (
            <Button variant="ghost" onClick={() => setF(initial)}>
              Discard
            </Button>
          )}
          <span className="text-xs text-slate-500">Saved immediately — no review needed.</span>
        </div>
        <ErrorBox error={error} />
      </section>
      <ReviewSettings way={way} />
    </div>
  );
}

function ReviewSettings({ way }: { way: DetailsWay }) {
  const qc = useQueryClient();
  const toast = useToast();
  const dir = useDirectory();
  const { isAdmin } = useSession();
  const r = way.review;
  const pending = way.pendingSettingsReview;
  const initial = useMemo(() => ({ months: r.intervalMonths, type: r.responsibleType, id: r.responsibleId ?? '' }), [r.intervalMonths, r.responsibleType, r.responsibleId]);
  const [s, setS] = useState(initial);
  useEffect(() => setS(initial), [initial]);
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const changed = s.months !== initial.months || s.type !== initial.type || (s.type !== 'owner' && s.id !== initial.id);
  const presetValue = s.months == null ? 'default' : s.months === 0 ? 'none' : REVIEW_PRESETS.includes(s.months) ? String(s.months) : 'custom';

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      await post(`/ways/${way.id}/review-settings`, { reviewIntervalMonths: s.months, reviewResponsibleType: s.type, reviewResponsibleId: s.type === 'owner' ? null : s.id || null, note, direct: isAdmin });
      await qc.invalidateQueries();
      setNote('');
      toast(isAdmin ? 'Review settings updated' : 'Change sent for approval', 'success');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="review-heading">
      <h3 id="review-heading" className="mb-2 flex items-center gap-2 text-sm font-semibold">
        <CalendarClock className="h-4 w-4" /> Periodic review
        <ReviewStateBadge review={r} />
      </h3>
      <ReviewStatusLine review={r} />
      {r.canStart && <StartPeriodicReview wayId={way.id} review={r} />}

      <fieldset disabled={!!pending} className="mt-3 disabled:opacity-60">
        <Field label="Review interval">
          <div className="flex gap-2">
            <Select
              aria-label="Review interval"
              value={presetValue}
              onChange={(e) => {
                const v = e.target.value;
                setS({ ...s, months: v === 'default' ? null : v === 'none' ? 0 : v === 'custom' ? (s.months && s.months > 0 ? s.months : 18) : Number(v) });
              }}
            >
              <option value="default">
                {r.inheritedFrom ? `Folder default (${describeInterval(r.inheritedFrom.months).toLowerCase()}, from ${r.inheritedFrom.folderName})` : 'Folder default (none set)'}
              </option>
              <option value="none">No periodic review</option>
              {REVIEW_PRESETS.map((m) => (
                <option key={m} value={m}>
                  {describeInterval(m)}
                </option>
              ))}
              <option value="custom">Custom…</option>
            </Select>
            {presetValue === 'custom' && (
              <div className="flex items-center gap-1.5">
                <Input type="number" min={1} max={120} className="w-20" value={s.months ?? ''} onChange={(e) => setS({ ...s, months: Math.max(1, Math.min(120, Number(e.target.value) || 1)) })} aria-label="Months" />
                <span className="text-sm text-slate-500">months</span>
              </div>
            )}
          </div>
        </Field>
        <Field label="Responsible for starting the review">
          <div className="flex gap-2">
            <Select className="w-40" value={s.type} onChange={(e) => setS({ ...s, type: e.target.value as ResponsibleType, id: '' })} aria-label="Responsible type">
              <option value="owner">The owner</option>
              <option value="user">A person</option>
              <option value="group">A group</option>
            </Select>
            {s.type !== 'owner' && (
              <Select className="flex-1" value={s.id} onChange={(e) => setS({ ...s, id: e.target.value })} aria-label={s.type === 'user' ? 'Responsible person' : 'Responsible group'}>
                <option value="">Choose…</option>
                {(s.type === 'user' ? dir.data?.users : dir.data?.groups)?.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            )}
          </div>
        </Field>
        {changed && !isAdmin && (
          <Field label="Note for the approver (optional)">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why the change?" />
          </Field>
        )}
      </fieldset>

      {pending ? (
        <p className="rounded-md border border-sky-200 bg-sky-50 p-2 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-200">
          A change to these settings is awaiting approval —{' '}
          <Link to={`/reviews/${pending.id}`} className="font-medium underline">
            open review
          </Link>
        </p>
      ) : (
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={submit} disabled={!changed || (s.type !== 'owner' && !s.id)} loading={busy}>
            {isAdmin ? <Save className="h-4 w-4" /> : <Send className="h-4 w-4" />} {isAdmin ? 'Save change' : 'Request change'}
          </Button>
          {changed && (
            <Button variant="ghost" onClick={() => setS(initial)}>
              Discard
            </Button>
          )}
          <span className="text-xs text-slate-500">{isAdmin ? 'Applied immediately (admin).' : 'Changes need an approver.'}</span>
        </div>
      )}
      <ErrorBox error={error} />
    </section>
  );
}

export function ReviewStatusLine({ review: r }: { review: WayReview }) {
  const who = `Responsible: ${r.responsibleType === 'owner' ? `${r.responsibleName} (owner)` : r.responsibleName}`;
  let when: string;
  if (r.state === 'none') when = 'Not under periodic review.';
  else if (r.state === 'not_published') when = `${describeInterval(r.effectiveMonths)}, starting when first published.`;
  else when = `${describeInterval(r.effectiveMonths)} · last approved ${formatDay(r.lastApprovedAt!)} · next due ${formatDay(r.dueAt!)}`;
  return (
    <p className="text-sm text-slate-600 dark:text-slate-300">
      {when}
      {r.state !== 'none' && <span className="block text-xs text-slate-500">{who}</span>}
    </p>
  );
}

/** Starts a periodic review: submit the Way (unchanged → approver signs off; with draft edits → new version). */
function StartPeriodicReview({ wayId, review: r }: { wayId: string; review: WayReview }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { isAdmin } = useSession();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<'direct' | 'review' | null>(null);
  const urgent = r.state === 'due_soon' || r.state === 'overdue';
  const submit = async (direct: boolean) => {
    setError(null);
    setBusy(direct ? 'direct' : 'review');
    try {
      const res = await post<{ version?: number | null }>(`/ways/${wayId}/reviews`, { periodic: true, note, direct });
      await qc.invalidateQueries();
      setOpen(false);
      toast(!direct ? 'Periodic review sent to approvers' : res.version ? `Published as v${res.version} — next review scheduled` : 'Signed off — next review scheduled', 'success');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <div className={cn('mt-3 rounded-md p-3', urgent && r.isResponsible ? 'border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950' : 'bg-slate-50 dark:bg-slate-800/50')}>
        {urgent && r.isResponsible && (
          <p className="mb-2 text-sm font-medium text-amber-900 dark:text-amber-200">
            {r.state === 'overdue' ? 'This review is overdue' : 'This review is due soon'} — you’re responsible for starting it.
          </p>
        )}
        <Button variant={urgent ? 'primary' : 'outline'} onClick={() => setOpen(true)}>
          <ClipboardCheck className="h-4 w-4" /> Start periodic review
        </Button>
      </div>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Start periodic review"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            {isAdmin ? (
              <>
                <Button variant="outline" onClick={() => submit(false)} loading={busy === 'review'} disabled={!!busy}>
                  Send to approvers
                </Button>
                <Button onClick={() => submit(true)} loading={busy === 'direct'} disabled={!!busy}>
                  {r.draftHasChanges ? 'Publish now' : 'Sign off now'}
                </Button>
              </>
            ) : (
              <Button onClick={() => submit(false)} loading={!!busy}>
                Send to approvers
              </Button>
            )}
          </>
        }
      >
        {r.draftHasChanges ? (
          <p className="mb-3 rounded-md border border-sky-200 bg-sky-50 p-2 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-200">
            The draft has edits that aren’t published yet. They’ll be included in this review and published as a new version if approved.
          </p>
        ) : (
          <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
            Check the Way is still accurate. If nothing needs to change, send it as it is — an approver signs it off and the next review is scheduled. To make changes first,{' '}
            <Link to={`/w/${wayId}/edit`} className="text-accent hover:underline">
              edit the flow
            </Link>{' '}
            and then start the review.
          </p>
        )}
        <Field label="Note for the approver">
          <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Reviewed with the waste team — still accurate" />
        </Field>
        <ErrorBox error={error} />
      </Modal>
    </>
  );
}