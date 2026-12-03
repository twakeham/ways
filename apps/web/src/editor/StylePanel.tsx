import { useMemo, useState, type ReactNode } from 'react';
import { Ban, Bold, RotateCcw, Search, X } from 'lucide-react';
import { LINE_PATTERNS, type EdgeStyle, type FlowEdge, type FlowNode, type NodeStyle } from '@ways/schema';
import { Button, Input, Label } from '../components/ui';
import { cn } from '../lib/utils';
import { DASH, DEFAULT_ICON, ICONS, LINE_COLORS, nodeIcon, SOFT_SWATCHES, SOLID_SWATCHES, type Swatch } from '../flow/styles';
import { useEditor } from './store';

/** Drops unset keys; returns undefined when nothing is left. */
function clean<T extends object>(s: T): T | undefined {
  const out = Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined && v !== '')) as T;
  return Object.keys(out).length ? out : undefined;
}

const PATTERN_LABEL: Record<string, string> = { solid: 'Solid', dashed: 'Dashed', dotted: 'Dotted' };
const SHAPES_FOR = new Set(['start', 'end', 'step', 'input', 'subflow', 'note']);

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-5">
      <div className="mb-1.5 flex items-center justify-between">
        <Label className="mb-0">{title}</Label>
        {action}
      </div>
      {children}
    </div>
  );
}

function Segmented<T extends string | number>({ value, options, onChange, disabled }: { value: T; options: { value: T; label: ReactNode; title?: string }[]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <div className="inline-flex rounded-md border border-slate-200 p-0.5 dark:border-slate-700" role="radiogroup">
      {options.map((o) => (
        <button
          key={String(o.value)}
          role="radio"
          aria-checked={value === o.value}
          title={o.title}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={cn(
            'flex h-7 min-w-[2rem] items-center justify-center rounded px-2 text-xs font-medium disabled:opacity-50',
            value === o.value ? 'bg-accent text-accent-fg' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Colour value without alpha (for <input type=color>), and alpha 0–100. */
const splitAlpha = (hex: string | undefined): [string, number] => {
  if (!hex) return ['#ffffff', 100];
  return [hex.slice(0, 7), hex.length === 9 ? Math.round((parseInt(hex.slice(7, 9), 16) / 255) * 100) : 100];
};
const withAlpha = (hex: string, pct: number) => (pct >= 100 ? hex : `${hex}${Math.round((pct / 100) * 255).toString(16).padStart(2, '0')}`);

function ColorField({ label, value, onChange, disabled, alpha }: { label: string; value: string | undefined; onChange: (v: string | undefined) => void; disabled?: boolean; alpha?: boolean }) {
  const [base, pct] = splitAlpha(value);
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="mb-2">
      <div className="flex items-center gap-2">
        <span className="w-20 text-xs text-slate-600 dark:text-slate-300">{label}</span>
        <input
          type="color"
          aria-label={`${label} colour`}
          disabled={disabled}
          value={base}
          onChange={(e) => onChange(alpha ? withAlpha(e.target.value, pct) : e.target.value)}
          className={cn('h-7 w-9 cursor-pointer rounded border border-slate-300 bg-transparent p-0.5 dark:border-slate-600', !value && 'opacity-40')}
        />
        <Input
          className="h-7 w-[6.5rem] font-mono text-xs"
          placeholder="Default"
          disabled={disabled}
          value={draft ?? value ?? ''}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft === null) return;
            const v = draft.trim().toLowerCase();
            if (!v) onChange(undefined);
            else if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(v)) onChange(v);
            setDraft(null);
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          aria-label={`${label} hex value`}
        />
        {value && (
          <button className="rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200" onClick={() => onChange(undefined)} disabled={disabled} aria-label={`Reset ${label.toLowerCase()}`} title="Use default">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {alpha && value && (
        <div className="ml-[5.5rem] mt-1 flex items-center gap-2">
          <input
            type="range"
            min={5}
            max={100}
            step={5}
            value={pct}
            disabled={disabled}
            onChange={(e) => onChange(withAlpha(base, Number(e.target.value)))}
            className="w-32 accent-[rgb(var(--accent))]"
            aria-label={`${label} opacity`}
          />
          <span className="text-xs tabular-nums text-slate-500">{pct}%</span>
        </div>
      )}
    </div>
  );
}

function SwatchRow({ swatches, current, onPick, disabled }: { swatches: Swatch[]; current: NodeStyle | undefined; onPick: (s: Swatch) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {swatches.map((s) => {
        const active = current?.background === s.style.background && current?.border === s.style.border && (current?.text ?? undefined) === s.style.text;
        return (
          <button
            key={s.name}
            title={s.name}
            aria-label={s.name}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => onPick(s)}
            className={cn('h-7 w-7 rounded-md border-2 transition-transform hover:scale-110 disabled:opacity-50', active && 'ring-2 ring-accent ring-offset-1 dark:ring-offset-slate-900')}
            style={{ backgroundColor: s.style.background, borderColor: s.style.border }}
          >
            {s.style.text && <span className="text-[10px] font-bold" style={{ color: s.style.text }}>A</span>}
          </button>
        );
      })}
    </div>
  );
}

function IconPicker({ node, onPick, disabled }: { node: FlowNode; onPick: (name: string | undefined) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const current = node.style?.icon;
  const Current = nodeIcon(node);
  const names = useMemo(() => Object.keys(ICONS).filter((n) => n.includes(q.trim().toLowerCase())), [q]);
  const defaultName = node.type === 'decision' ? (node.decision?.mode === 'automatic' ? 'zap' : 'git-branch') : DEFAULT_ICON[node.type];
  return (
    <div>
      <div className="flex items-center gap-2">
        <div className="flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 dark:border-slate-700">
          {Current ? <Current className="h-5 w-5" /> : <Ban className="h-4 w-4 text-slate-400" />}
        </div>
        <div className="min-w-0 flex-1 text-xs text-slate-500">{current === 'none' ? 'No icon' : current ? current : `Default (${defaultName ?? 'none'})`}</div>
        <Button size="sm" variant="outline" onClick={() => setOpen((o) => !o)} disabled={disabled}>
          {open ? 'Done' : 'Change'}
        </Button>
      </div>
      {open && (
        <div className="mt-2 rounded-lg border border-slate-200 p-2 dark:border-slate-700">
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-slate-400" />
            <Input className="h-7 pl-7 text-xs" placeholder="Search icons" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          </div>
          <div className="mb-2 flex gap-1.5">
            <button className={cn('rounded border px-2 py-1 text-xs', !current ? 'border-accent text-accent' : 'border-slate-200 dark:border-slate-700')} onClick={() => onPick(undefined)}>
              Default
            </button>
            <button className={cn('rounded border px-2 py-1 text-xs', current === 'none' ? 'border-accent text-accent' : 'border-slate-200 dark:border-slate-700')} onClick={() => onPick('none')}>
              No icon
            </button>
          </div>
          <div className="grid max-h-56 grid-cols-8 gap-1 overflow-y-auto">
            {names.map((name) => {
              const Icon = ICONS[name];
              return (
                <button
                  key={name}
                  title={name}
                  aria-label={name}
                  onClick={() => onPick(name)}
                  className={cn('flex h-8 items-center justify-center rounded hover:bg-slate-100 dark:hover:bg-slate-800', current === name && 'bg-accent/15 text-accent ring-1 ring-accent')}
                >
                  <Icon className="h-4 w-4" />
                </button>
              );
            })}
            {!names.length && <p className="col-span-8 py-2 text-center text-xs text-slate-500">No matching icons</p>}
          </div>
        </div>
      )}
    </div>
  );
}

export function NodeStylePanel({ node, editable }: { node: FlowNode; editable: boolean }) {
  const updateNode = useEditor((s) => s.updateNode);
  const s = node.style ?? {};
  const set = (patch: Partial<NodeStyle>, key = 'style') => updateNode(node.id, { style: clean({ ...s, ...patch }) }, key);
  const disabled = !editable;
  const defaultShape = node.type === 'start' || node.type === 'end' ? 'pill' : node.type === 'note' ? 'square' : 'rounded';

  return (
    <div>
      <Section title="Icon">
        <IconPicker node={node} onPick={(icon) => set({ icon }, 'icon')} disabled={disabled} />
      </Section>

      <Section
        title="Colour"
        action={
          (s.background || s.border || s.text) && (
            <button className="text-xs text-accent hover:underline disabled:opacity-50" disabled={disabled} onClick={() => set({ background: undefined, border: undefined, text: undefined })}>
              Default
            </button>
          )
        }
      >
        <p className="mb-1 text-[11px] uppercase tracking-wide text-slate-400">Soft</p>
        <SwatchRow swatches={SOFT_SWATCHES} current={node.style} onPick={(sw) => set(sw.style)} disabled={disabled} />
        <p className="mb-1 mt-2 text-[11px] uppercase tracking-wide text-slate-400">Solid</p>
        <SwatchRow swatches={SOLID_SWATCHES} current={node.style} onPick={(sw) => set(sw.style)} disabled={disabled} />
      </Section>

      <Section title="Custom colours">
        <ColorField label="Border" value={s.border} onChange={(border) => set({ border }, 'border')} disabled={disabled} />
        <ColorField label="Background" value={s.background} onChange={(background) => set({ background }, 'background')} disabled={disabled} alpha />
        <ColorField label="Text & icon" value={s.text} onChange={(text) => set({ text }, 'text')} disabled={disabled} />
      </Section>

      <Section title="Border">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            value={s.borderPattern ?? 'solid'}
            disabled={disabled}
            onChange={(v) => set({ borderPattern: v === 'solid' ? undefined : v })}
            options={LINE_PATTERNS.map((p) => ({
              value: p,
              title: PATTERN_LABEL[p],
              label: (
                <svg width="28" height="8" aria-label={PATTERN_LABEL[p]}>
                  <line x1="2" y1="4" x2="26" y2="4" stroke="currentColor" strokeWidth="2" strokeDasharray={DASH[p]} strokeLinecap="round" />
                </svg>
              ),
            }))}
          />
          <Segmented
            value={s.borderWidth ?? (node.type === 'group' ? 2 : 1)}
            disabled={disabled}
            onChange={(v) => set({ borderWidth: v })}
            options={[1, 2, 3, 4].map((w) => ({ value: w, title: `${w}px`, label: <span className="block rounded-full bg-current" style={{ width: 16, height: w }} /> }))}
          />
        </div>
      </Section>

      {SHAPES_FOR.has(node.type) && (
        <Section title="Corners">
          <Segmented
            value={s.shape ?? defaultShape}
            disabled={disabled}
            onChange={(v) => set({ shape: v === defaultShape ? undefined : v })}
            options={(node.type === 'note' ? (['square', 'rounded'] as const) : (['rounded', 'square', 'pill'] as const)).map((shape) => ({
              value: shape,
              title: shape[0].toUpperCase() + shape.slice(1),
              label: <span className={cn('block h-3.5 w-6 border-2 border-current', shape === 'rounded' ? 'rounded' : shape === 'pill' ? 'rounded-full' : 'rounded-none')} />,
            }))}
          />
        </Section>
      )}

      <Section title="Title">
        <button
          disabled={disabled}
          onClick={() => set({ bold: s.bold ? undefined : true })}
          aria-pressed={!!s.bold}
          className={cn('flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium disabled:opacity-50', s.bold ? 'border-accent bg-accent text-accent-fg' : 'border-slate-200 dark:border-slate-700')}
        >
          <Bold className="h-3.5 w-3.5" /> Bold
        </button>
      </Section>

      {node.style && (
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => updateNode(node.id, { style: undefined })}>
          <RotateCcw className="h-3.5 w-3.5" /> Reset all styling
        </Button>
      )}
    </div>
  );
}

export function EdgeStylePanel({ edge, editable }: { edge: FlowEdge; editable: boolean }) {
  const updateEdge = useEditor((s) => s.updateEdge);
  const s = edge.style ?? {};
  const set = (patch: Partial<EdgeStyle>, key = 'style') => updateEdge(edge.id, { style: clean({ ...s, ...patch }) }, key);
  const disabled = !editable;
  return (
    <div>
      <Section
        title="Line colour"
        action={
          s.color && (
            <button className="text-xs text-accent hover:underline" disabled={disabled} onClick={() => set({ color: undefined })}>
              Default
            </button>
          )
        }
      >
        <div className="mb-2 flex flex-wrap gap-1.5">
          {LINE_COLORS.map((c) => (
            <button
              key={c.name}
              title={c.name}
              aria-label={c.name}
              aria-pressed={s.color === c.color}
              disabled={disabled}
              onClick={() => set({ color: c.color })}
              className={cn('h-7 w-7 rounded-full transition-transform hover:scale-110 disabled:opacity-50', s.color === c.color && 'ring-2 ring-accent ring-offset-1 dark:ring-offset-slate-900')}
              style={{ backgroundColor: c.color }}
            />
          ))}
        </div>
        <ColorField label="Custom" value={s.color} onChange={(color) => set({ color }, 'color')} disabled={disabled} />
      </Section>
      <Section title="Line pattern">
        <Segmented
          value={s.pattern ?? 'solid'}
          disabled={disabled}
          onChange={(v) => set({ pattern: v === 'solid' ? undefined : v })}
          options={LINE_PATTERNS.map((p) => ({
            value: p,
            title: PATTERN_LABEL[p],
            label: (
              <svg width="28" height="8" aria-label={PATTERN_LABEL[p]}>
                <line x1="2" y1="4" x2="26" y2="4" stroke="currentColor" strokeWidth="2" strokeDasharray={DASH[p]} strokeLinecap="round" />
              </svg>
            ),
          }))}
        />
      </Section>
      {edge.style && (
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => updateEdge(edge.id, { style: undefined })}>
          <RotateCcw className="h-3.5 w-3.5" /> Reset line style
        </Button>
      )}
    </div>
  );
}
