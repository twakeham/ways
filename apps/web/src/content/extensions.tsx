import { useState } from 'react';
import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { AlertTriangle, CheckSquare, FileText, Info, Lightbulb, ListChecks, Paperclip, PenLine, Plus, Trash2, Video, XOctagon } from 'lucide-react';
import { CALLOUT_VARIANTS, INPUT_FIELD_TYPES, type ChecklistItem, type InputFieldAttrs } from '@ways/schema';
import { cn, formatBytes, uid } from '../lib/utils';
import { AnnotatedImage, hasAnnotations, MarkerBadge, type Annotations } from '../annotate/shapes';
import { AnnotationEditor } from '../annotate/AnnotationEditor';

const card = 'node-card my-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-sm dark:border-slate-700 dark:bg-slate-800/60 not-prose';
const mini = 'h-7 rounded border border-slate-300 bg-white px-2 text-xs dark:border-slate-600 dark:bg-slate-900';

export const CALLOUT_STYLES: Record<string, { cls: string; icon: typeof Info; label: string }> = {
  info: { cls: 'border-sky-300 bg-sky-50 dark:border-sky-800 dark:bg-sky-950/50', icon: Info, label: 'Info' },
  tip: { cls: 'border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/50', icon: Lightbulb, label: 'Tip' },
  warning: { cls: 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/50', icon: AlertTriangle, label: 'Warning' },
  danger: { cls: 'border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-950/50', icon: XOctagon, label: 'Danger' },
};

// ---------- Callout ----------

function CalloutView({ node, updateAttributes, editor }: NodeViewProps) {
  const v = CALLOUT_STYLES[node.attrs.variant] ?? CALLOUT_STYLES.info;
  const Icon = v.icon;
  return (
    <NodeViewWrapper className={cn('my-2 flex gap-2 rounded-lg border p-3', v.cls)}>
      <div contentEditable={false} className="flex shrink-0 flex-col items-center gap-1">
        <Icon className="h-4 w-4 opacity-70" />
        {editor.isEditable && (
          <select className="rounded bg-transparent text-[10px] opacity-60 hover:opacity-100" value={node.attrs.variant} onChange={(e) => updateAttributes({ variant: e.target.value })} aria-label="Callout style">
            {CALLOUT_VARIANTS.map((c) => (
              <option key={c} value={c}>
                {CALLOUT_STYLES[c].label}
              </option>
            ))}
          </select>
        )}
      </div>
      <NodeViewContent className="min-w-0 flex-1 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0" />
    </NodeViewWrapper>
  );
}

export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes: () => ({ variant: { default: 'info' } }),
  parseHTML: () => [{ tag: 'div[data-callout]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes({ 'data-callout': '' }, HTMLAttributes), 0],
  addNodeView: () => ReactNodeViewRenderer(CalloutView),
});

// ---------- Image ----------

function ImageView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const a = node.attrs;
  const [annotating, setAnnotating] = useState(false);
  const annotations = a.annotations as Annotations | null;
  return (
    <NodeViewWrapper className={cn('my-3', selected && 'rounded ring-2 ring-accent')} data-drag-handle>
      <figure className="not-prose">
        <div className="group relative max-w-full">
          {hasAnnotations(annotations) ? (
            <AnnotatedImage src={a.src} alt={a.alt} annotations={annotations} className="rounded border border-slate-200 dark:border-slate-700" style={{ width: '100%', height: 'auto' }} />
          ) : (
            <img src={a.src} alt={a.alt} className="max-h-80 rounded border border-slate-200 dark:border-slate-700" draggable={false} />
          )}
          {editor.isEditable && (
            <button
              contentEditable={false}
              className="absolute right-2 top-2 flex items-center gap-1 rounded-md bg-slate-900/80 px-2 py-1 text-xs font-medium text-white shadow hover:bg-slate-900"
              onClick={() => setAnnotating(true)}
              title="Draw arrows, boxes, numbered markers, highlights and redactions"
            >
              <PenLine className="h-3.5 w-3.5" /> {hasAnnotations(annotations) ? 'Edit annotations' : 'Annotate'}
            </button>
          )}
        </div>
        {editor.isEditable ? (
          <div className="mt-1 grid grid-cols-2 gap-1" contentEditable={false}>
            <input className={cn(mini, !a.alt && 'border-amber-400')} placeholder="Alt text (required for accessibility)" value={a.alt ?? ''} onChange={(e) => updateAttributes({ alt: e.target.value })} />
            <input className={mini} placeholder="Caption" value={a.caption ?? ''} onChange={(e) => updateAttributes({ caption: e.target.value })} />
          </div>
        ) : (
          a.caption && <figcaption className="mt-1 text-xs text-slate-500">{a.caption}</figcaption>
        )}
      </figure>
      {annotating && (
        <AnnotationEditor
          src={a.src}
          alt={a.alt}
          initial={annotations}
          wayId={(editor.storage as { image?: { wayId?: string } }).image?.wayId ?? ''}
          onCancel={() => setAnnotating(false)}
          onSave={({ annotations: next, asset }) => {
            updateAttributes({ annotations: next, ...(asset ? { assetId: asset.id, src: asset.url } : {}) });
            setAnnotating(false);
          }}
        />
      )}
    </NodeViewWrapper>
  );
}

export const WayImage = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: true,
  addStorage: () => ({ wayId: '' }),
  addAttributes: () => ({ assetId: { default: null }, src: { default: '' }, alt: { default: '' }, caption: { default: '' }, annotations: { default: null } }),
  parseHTML: () => [{ tag: 'img[data-asset-id]' }],
  renderHTML: ({ HTMLAttributes }) => ['img', mergeAttributes(HTMLAttributes)],
  addNodeView: () => ReactNodeViewRenderer(ImageView),
});

// ---------- Marker reference ----------

function MarkerRefView({ node }: NodeViewProps) {
  return (
    <NodeViewWrapper as="span" className="inline">
      <MarkerBadge n={Number(node.attrs.n) || 1} />
    </NodeViewWrapper>
  );
}

/** Inline badge pointing at a numbered marker on the step's screenshot(s). */
export const MarkerRef = Node.create({
  name: 'markerRef',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => ({ n: { default: 1 } }),
  parseHTML: () => [{ tag: 'span[data-marker-ref]' }],
  renderHTML: ({ HTMLAttributes }) => ['span', mergeAttributes({ 'data-marker-ref': '' }, HTMLAttributes)],
  addNodeView: () => ReactNodeViewRenderer(MarkerRefView),
});

// ---------- Attachment ----------

function AttachmentView({ node, selected }: NodeViewProps) {
  const a = node.attrs;
  return (
    <NodeViewWrapper className={cn(card, 'flex items-center gap-2', selected && 'ring-2 ring-accent')} data-drag-handle>
      <Paperclip className="h-4 w-4 text-slate-400" />
      <span className="font-medium">{a.filename}</span>
      <span className="text-xs text-slate-500">{formatBytes(a.size ?? 0)}</span>
    </NodeViewWrapper>
  );
}

export const Attachment = Node.create({
  name: 'attachment',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes: () => ({ assetId: { default: null }, filename: { default: 'file' }, size: { default: 0 }, mimeType: { default: '' } }),
  parseHTML: () => [{ tag: 'div[data-attachment]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes({ 'data-attachment': '' }, HTMLAttributes)],
  addNodeView: () => ReactNodeViewRenderer(AttachmentView),
});

// ---------- Embed ----------

function EmbedView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  return (
    <NodeViewWrapper className={cn(card, selected && 'ring-2 ring-accent')} data-drag-handle>
      <div className="flex items-center gap-2">
        <Video className="h-4 w-4 shrink-0 text-slate-400" />
        {editor.isEditable ? (
          <input className={cn(mini, 'flex-1')} placeholder="https://www.youtube.com/watch?v=…" value={node.attrs.url} onChange={(e) => updateAttributes({ url: e.target.value })} />
        ) : (
          <span className="truncate">{node.attrs.url}</span>
        )}
      </div>
    </NodeViewWrapper>
  );
}

export const Embed = Node.create({
  name: 'embed',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes: () => ({ url: { default: '' } }),
  parseHTML: () => [{ tag: 'div[data-embed]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes({ 'data-embed': '' }, HTMLAttributes)],
  addNodeView: () => ReactNodeViewRenderer(EmbedView),
});

// ---------- Checklist ----------

function ChecklistView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const items: ChecklistItem[] = node.attrs.items ?? [];
  const set = (next: ChecklistItem[]) => updateAttributes({ items: next });
  const editable = editor.isEditable;
  return (
    <NodeViewWrapper className={cn(card, selected && 'ring-2 ring-accent')}>
      <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500" data-drag-handle>
        <ListChecks className="h-3.5 w-3.5" /> Checklist
      </div>
      <div className="space-y-1">
        {items.map((it, i) => (
          <div key={it.id} className="flex items-center gap-1.5">
            <CheckSquare className="h-4 w-4 shrink-0 text-slate-300" />
            {editable ? (
              <>
                <input
                  className={cn(mini, 'flex-1')}
                  value={it.text}
                  placeholder="Item text"
                  onChange={(e) => set(items.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      set([...items.slice(0, i + 1), { id: uid('c_'), text: '', required: it.required }, ...items.slice(i + 1)]);
                    }
                  }}
                />
                <label className="flex items-center gap-1 text-[11px] text-slate-500" title="Must be ticked before continuing">
                  <input type="checkbox" checked={!!it.required} onChange={(e) => set(items.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)))} />
                  Required
                </label>
                <button className="rounded p-1 text-slate-400 hover:text-red-500" onClick={() => set(items.filter((_, j) => j !== i))} aria-label="Remove item">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </>
            ) : (
              <span>
                {it.text} {it.required && <span className="text-red-500">*</span>}
              </span>
            )}
          </div>
        ))}
      </div>
      {editable && (
        <button className="mt-1.5 flex items-center gap-1 text-xs text-accent hover:underline" onClick={() => set([...items, { id: uid('c_'), text: '', required: true }])}>
          <Plus className="h-3 w-3" /> Add item
        </button>
      )}
    </NodeViewWrapper>
  );
}

export const Checklist = Node.create({
  name: 'checklist',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes: () => ({ items: { default: [] } }),
  parseHTML: () => [{ tag: 'div[data-checklist]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes({ 'data-checklist': '' }, HTMLAttributes)],
  addNodeView: () => ReactNodeViewRenderer(ChecklistView),
});

// ---------- Input field ----------

const TYPE_LABELS: Record<string, string> = {
  text: 'Short text',
  textarea: 'Long text',
  number: 'Number',
  select: 'Choice (one)',
  multiselect: 'Choice (many)',
  boolean: 'Yes/No checkbox',
  date: 'Date',
  email: 'Email',
};

export const toKey = (label: string) =>
  label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, '_$1')
    .slice(0, 40);

function InputFieldView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const a = node.attrs as InputFieldAttrs & { keyEdited?: boolean };
  const editable = editor.isEditable;
  const hasOptions = a.type === 'select' || a.type === 'multiselect';
  const lenOrRange = a.type === 'number' ? ['Min', 'Max'] : a.type === 'text' || a.type === 'textarea' ? ['Min length', 'Max length'] : null;
  return (
    <NodeViewWrapper className={cn(card, 'border-l-4 border-l-sky-400', selected && 'ring-2 ring-accent')}>
      <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500" data-drag-handle>
        <FileText className="h-3.5 w-3.5" /> Input field
        <code className="ml-auto rounded bg-slate-200 px-1 normal-case text-slate-700 dark:bg-slate-700 dark:text-slate-200">{`{{${a.key || '…'}}}`}</code>
      </div>
      {editable ? (
        <div className="grid grid-cols-2 gap-1.5">
          <input
            className={cn(mini, 'col-span-2')}
            placeholder="Question / label"
            value={a.label}
            onChange={(e) => updateAttributes({ label: e.target.value, ...(a.keyEdited ? {} : { key: toKey(e.target.value) }) })}
          />
          <input className={cn(mini, 'font-mono')} placeholder="variable_name" value={a.key} onChange={(e) => updateAttributes({ key: e.target.value.replace(/[^A-Za-z0-9_]/g, ''), keyEdited: true })} title="Variable name used in rules and {{templates}}" />
          <select className={mini} value={a.type} onChange={(e) => updateAttributes({ type: e.target.value })}>
            {INPUT_FIELD_TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABELS[t]}
              </option>
            ))}
          </select>
          {hasOptions && (
            <textarea
              className={cn(mini, 'col-span-2 h-16 py-1')}
              placeholder="One option per line"
              value={(a.options ?? []).join('\n')}
              onChange={(e) => updateAttributes({ options: e.target.value.split('\n') })}
              onBlur={(e) => updateAttributes({ options: e.target.value.split('\n').map((s) => s.trim()).filter(Boolean) })}
            />
          )}
          <input className={cn(mini, 'col-span-2')} placeholder="Help text (optional)" value={a.help ?? ''} onChange={(e) => updateAttributes({ help: e.target.value })} />
          {lenOrRange && (
            <>
              <input className={mini} type="number" placeholder={lenOrRange[0]} value={a.min ?? ''} onChange={(e) => updateAttributes({ min: e.target.value === '' ? null : Number(e.target.value) })} />
              <input className={mini} type="number" placeholder={lenOrRange[1]} value={a.max ?? ''} onChange={(e) => updateAttributes({ max: e.target.value === '' ? null : Number(e.target.value) })} />
            </>
          )}
          {a.type === 'text' && <input className={cn(mini, 'col-span-2 font-mono')} placeholder="Pattern (regex, optional)" value={a.pattern ?? ''} onChange={(e) => updateAttributes({ pattern: e.target.value })} />}
          {a.type !== 'boolean' && a.type !== 'multiselect' && (
            <input className={mini} placeholder="Default value" value={(a.defaultValue as string) ?? ''} onChange={(e) => updateAttributes({ defaultValue: e.target.value })} />
          )}
          <label className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
            <input type="checkbox" checked={!!a.required} onChange={(e) => updateAttributes({ required: e.target.checked })} /> Required
          </label>
        </div>
      ) : (
        <div>
          {a.label} <span className="text-xs text-slate-500">({TYPE_LABELS[a.type]})</span>
        </div>
      )}
    </NodeViewWrapper>
  );
}

export const InputField = Node.create({
  name: 'inputField',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes: () => ({
    key: { default: '' },
    label: { default: '' },
    type: { default: 'text' },
    required: { default: false },
    help: { default: '' },
    options: { default: [] },
    min: { default: null },
    max: { default: null },
    pattern: { default: '' },
    defaultValue: { default: '' },
    keyEdited: { default: false },
  }),
  parseHTML: () => [{ tag: 'div[data-input-field]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes({ 'data-input-field': '' }, HTMLAttributes)],
  addNodeView: () => ReactNodeViewRenderer(InputFieldView),
});
