import { Fragment, type ReactNode } from 'react';
import { Download, Paperclip } from 'lucide-react';
import type { ChecklistItem, InputFieldAttrs, PMNode } from '@ways/schema';
import { renderTemplate, validateInputValue } from '@ways/engine';
import { cn, formatBytes, safeHref } from '../lib/utils';
import { CALLOUT_STYLES } from './extensions';

export interface InteractiveProps {
  values: Record<string, unknown>;
  onValue: (key: string, value: unknown) => void;
  checklist: Record<string, boolean>;
  onCheck: (id: string, checked: boolean) => void;
  disabled?: boolean;
  /** Show validation messages (after the follower tried to continue). */
  showErrors?: boolean;
  /** Variables supplied by a calling Way (read-only), and who supplied them. */
  locked?: { keys: string[]; by: string };
}

interface Ctx {
  vars: Record<string, unknown>;
  interactive?: InteractiveProps;
}

function embedFor(url: string): ReactNode {
  const yt = /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/.exec(url);
  if (yt)
    return (
      <iframe
        className="aspect-video w-full rounded-lg"
        src={`https://www.youtube-nocookie.com/embed/${yt[1]}`}
        title="YouTube video"
        allow="accelerometer; encrypted-media; picture-in-picture"
        allowFullScreen
        sandbox="allow-scripts allow-same-origin allow-presentation"
      />
    );
  const vimeo = /vimeo\.com\/(\d+)/.exec(url);
  if (vimeo)
    return (
      <iframe
        className="aspect-video w-full rounded-lg"
        src={`https://player.vimeo.com/video/${vimeo[1]}`}
        title="Vimeo video"
        allow="fullscreen; picture-in-picture"
        allowFullScreen
        sandbox="allow-scripts allow-same-origin allow-presentation"
      />
    );
  if (/\.(mp4|webm)(\?|$)/i.test(url)) return <video className="w-full rounded-lg" src={safeHref(url)} controls />;
  const href = safeHref(url);
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className="block rounded-lg border border-slate-200 p-3 text-accent hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">
      {url}
    </a>
  ) : null;
}

function renderText(n: PMNode, ctx: Ctx, key: number): ReactNode {
  let el: ReactNode = renderTemplate(n.text ?? '', ctx.vars);
  for (const m of n.marks ?? []) {
    switch (m.type) {
      case 'bold':
        el = <strong>{el}</strong>;
        break;
      case 'italic':
        el = <em>{el}</em>;
        break;
      case 'strike':
        el = <s>{el}</s>;
        break;
      case 'code':
        el = <code>{el}</code>;
        break;
      case 'link': {
        const href = safeHref(m.attrs?.href);
        el = href ? (
          <a href={href} target="_blank" rel="noopener noreferrer">
            {el}
          </a>
        ) : (
          el
        );
        break;
      }
    }
  }
  return <Fragment key={key}>{el}</Fragment>;
}

function InputFieldControl({ f, ctx }: { f: InputFieldAttrs; ctx: Ctx }) {
  const it = ctx.interactive;
  const value = it ? it.values[f.key] : undefined;
  const lockedBy = it?.locked?.keys.includes(f.key) ? it.locked.by : null;
  const disabled = !it || it.disabled || !!lockedBy;
  const set = (v: unknown) => it?.onValue(f.key, v);
  const error = it?.showErrors ? validateInputValue(f, value) : null;
  const id = `in_${f.key}`;
  const cls = cn(
    'w-full rounded-md border bg-white px-3 py-2 text-sm shadow-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-60 dark:bg-slate-900',
    error ? 'border-red-400' : 'border-slate-300 dark:border-slate-700',
  );
  let control: ReactNode;
  switch (f.type) {
    case 'textarea':
      control = <textarea id={id} className={cn(cls, 'min-h-[90px]')} value={(value as string) ?? ''} disabled={disabled} onChange={(e) => set(e.target.value)} />;
      break;
    case 'number':
      control = (
        <input
          id={id}
          type="number"
          className={cls}
          value={value == null ? '' : String(value)}
          min={f.min ?? undefined}
          max={f.max ?? undefined}
          disabled={disabled}
          onChange={(e) => set(e.target.value === '' ? null : Number(e.target.value))}
        />
      );
      break;
    case 'select':
      control =
        (f.options ?? []).length <= 5 ? (
          <div className="flex flex-col gap-1.5" role="radiogroup" aria-labelledby={`${id}_label`}>
            {(f.options ?? []).map((o) => (
              <label key={o} className={cn('flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm', value === o ? 'border-accent bg-accent/5' : 'border-slate-200 dark:border-slate-700')}>
                <input type="radio" name={id} checked={value === o} disabled={disabled} onChange={() => set(o)} className="accent-[rgb(var(--accent))]" />
                {o}
              </label>
            ))}
          </div>
        ) : (
          <select id={id} className={cls} value={(value as string) ?? ''} disabled={disabled} onChange={(e) => set(e.target.value || null)}>
            <option value="">Choose…</option>
            {(f.options ?? []).map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        );
      break;
    case 'multiselect': {
      const arr = Array.isArray(value) ? (value as string[]) : [];
      control = (
        <div className="flex flex-col gap-1.5">
          {(f.options ?? []).map((o) => (
            <label key={o} className={cn('flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm', arr.includes(o) ? 'border-accent bg-accent/5' : 'border-slate-200 dark:border-slate-700')}>
              <input type="checkbox" checked={arr.includes(o)} disabled={disabled} onChange={(e) => set(e.target.checked ? [...arr, o] : arr.filter((x) => x !== o))} />
              {o}
            </label>
          ))}
        </div>
      );
      break;
    }
    case 'boolean':
      control = (
        <label className="flex items-center gap-2 text-sm">
          <input id={id} type="checkbox" className="h-4 w-4" checked={value === true} disabled={disabled} onChange={(e) => set(e.target.checked)} />
          {f.help || 'Yes'}
        </label>
      );
      break;
    default:
      control = (
        <input
          id={id}
          type={f.type === 'date' ? 'date' : f.type === 'email' ? 'email' : 'text'}
          className={cls}
          value={(value as string) ?? ''}
          disabled={disabled}
          onChange={(e) => set(e.target.value)}
        />
      );
  }
  return (
    <div className="not-prose my-4">
      <label htmlFor={id} id={`${id}_label`} className="mb-1.5 block text-sm font-semibold">
        {f.label}
        {f.required && <span className="ml-0.5 text-red-500">*</span>}
      </label>
      {control}
      {lockedBy && <p className="mt-1 text-xs text-slate-500">Provided by {lockedBy}</p>}
      {f.help && f.type !== 'boolean' && <p className="mt-1 text-xs text-slate-500">{f.help}</p>}
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}

function ChecklistControl({ items, ctx }: { items: ChecklistItem[]; ctx: Ctx }) {
  const it = ctx.interactive;
  return (
    <ul className="not-prose my-4 space-y-1.5">
      {items.map((item) => {
        const checked = !!it?.checklist[item.id];
        const missing = it?.showErrors && item.required && !checked;
        return (
          <li key={item.id}>
            <label
              className={cn(
                'flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 text-sm transition-colors',
                checked ? 'border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40' : missing ? 'border-red-300' : 'border-slate-200 dark:border-slate-700',
              )}
            >
              <input type="checkbox" className="mt-0.5 h-4 w-4" checked={checked} disabled={!it || it.disabled} onChange={(e) => it?.onCheck(item.id, e.target.checked)} />
              <span className={cn(checked && 'text-slate-500 line-through')}>
                {renderTemplate(item.text, ctx.vars)}
                {item.required && <span className="ml-0.5 text-red-500">*</span>}
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

function renderNode(n: PMNode, ctx: Ctx, key: number): ReactNode {
  const kids = () => (n.content ?? []).map((c, i) => renderNode(c, ctx, i));
  switch (n.type) {
    case 'doc':
      return <Fragment key={key}>{kids()}</Fragment>;
    case 'text':
      return renderText(n, ctx, key);
    case 'paragraph':
      return <p key={key}>{kids()}</p>;
    case 'heading': {
      const level = Math.min(Math.max(Number(n.attrs?.level) || 2, 2), 4);
      const H = `h${level}` as 'h2' | 'h3' | 'h4';
      return <H key={key}>{kids()}</H>;
    }
    case 'bulletList':
      return <ul key={key}>{kids()}</ul>;
    case 'orderedList':
      return (
        <ol key={key} start={n.attrs?.start ?? 1}>
          {kids()}
        </ol>
      );
    case 'listItem':
      return <li key={key}>{kids()}</li>;
    case 'blockquote':
      return <blockquote key={key}>{kids()}</blockquote>;
    case 'codeBlock':
      return (
        <pre key={key}>
          <code>{(n.content ?? []).map((c) => c.text ?? '').join('')}</code>
        </pre>
      );
    case 'horizontalRule':
      return <hr key={key} />;
    case 'hardBreak':
      return <br key={key} />;
    case 'table':
      return (
        <div key={key} className="overflow-x-auto">
          <table>
            <tbody>{kids()}</tbody>
          </table>
        </div>
      );
    case 'tableRow':
      return <tr key={key}>{kids()}</tr>;
    case 'tableHeader':
      return (
        <th key={key} colSpan={n.attrs?.colspan ?? 1} rowSpan={n.attrs?.rowspan ?? 1}>
          {kids()}
        </th>
      );
    case 'tableCell':
      return (
        <td key={key} colSpan={n.attrs?.colspan ?? 1} rowSpan={n.attrs?.rowspan ?? 1}>
          {kids()}
        </td>
      );
    case 'callout': {
      const v = CALLOUT_STYLES[n.attrs?.variant] ?? CALLOUT_STYLES.info;
      const Icon = v.icon;
      return (
        <div key={key} role="note" className={cn('my-4 flex gap-3 rounded-lg border p-3 [&_p]:my-1', v.cls)}>
          <Icon className="mt-1 h-4 w-4 shrink-0 opacity-70" aria-label={v.label} />
          <div className="min-w-0 flex-1">{kids()}</div>
        </div>
      );
    }
    case 'image':
      return (
        <figure key={key} className="my-4">
          <a href={n.attrs?.src} target="_blank" rel="noopener noreferrer" title="Open full size">
            <img src={n.attrs?.src} alt={n.attrs?.alt ?? ''} className="max-w-full rounded-lg border border-slate-200 shadow-sm dark:border-slate-700" loading="lazy" />
          </a>
          {n.attrs?.caption && <figcaption className="text-center">{renderTemplate(n.attrs.caption, ctx.vars)}</figcaption>}
        </figure>
      );
    case 'attachment':
      return (
        <a
          key={key}
          href={`/api/v1/assets/${n.attrs?.assetId}?download=1`}
          className="not-prose my-3 flex items-center gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          <Paperclip className="h-4 w-4 text-slate-400" />
          <span className="flex-1 font-medium">{n.attrs?.filename}</span>
          <span className="text-xs text-slate-500">{formatBytes(n.attrs?.size ?? 0)}</span>
          <Download className="h-4 w-4 text-slate-400" />
        </a>
      );
    case 'embed':
      return (
        <div key={key} className="not-prose my-4">
          {embedFor(String(n.attrs?.url ?? ''))}
        </div>
      );
    case 'checklist':
      return <ChecklistControl key={key} items={n.attrs?.items ?? []} ctx={ctx} />;
    case 'inputField':
      return <InputFieldControl key={key} f={n.attrs as InputFieldAttrs} ctx={ctx} />;
    default:
      return n.content ? <Fragment key={key}>{kids()}</Fragment> : null;
  }
}

export function ContentRenderer({ doc, vars, interactive, className }: { doc: PMNode | undefined; vars: Record<string, unknown>; interactive?: InteractiveProps; className?: string }) {
  if (!doc) return null;
  return <div className={cn('prose prose-slate max-w-none dark:prose-invert prose-img:my-0', className)}>{renderNode(doc, { vars, interactive }, 0)}</div>;
}
