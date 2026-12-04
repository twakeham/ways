import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, Circle, Crop, Eraser, Highlighter, Loader2, MousePointer2, Pencil, Redo2, Square, Trash2, Type, Undo2, X } from 'lucide-react';
import { Button } from '../components/ui';
import { cn, uid } from '../lib/utils';
import { errorMessage } from '../lib/api';
import { bakeRedactions } from './redact';
import { markerNumbers, ShapeView, shapeBounds, unit, type Annotations, type Shape, type ShapeType } from './shapes';

type Tool = 'select' | 'crop' | Exclude<ShapeType, never>;
type Crop = NonNullable<Annotations['crop']>;
interface Snapshot {
  shapes: Shape[];
  crop: Crop | null;
}

const TOOLS: { id: Tool; label: string; key: string; icon: typeof Square }[] = [
  { id: 'select', label: 'Select', key: 'v', icon: MousePointer2 },
  { id: 'arrow', label: 'Arrow', key: 'a', icon: ArrowUpRight },
  { id: 'rect', label: 'Rectangle', key: 'r', icon: Square },
  { id: 'ellipse', label: 'Ellipse', key: 'e', icon: Circle },
  { id: 'pen', label: 'Pen', key: 'p', icon: Pencil },
  { id: 'text', label: 'Text', key: 't', icon: Type },
  { id: 'marker', label: 'Numbered marker', key: 'n', icon: Circle },
  { id: 'highlight', label: 'Highlight', key: 'h', icon: Highlighter },
  { id: 'redact', label: 'Redact (permanent)', key: 'x', icon: Eraser },
  { id: 'crop', label: 'Crop', key: 'c', icon: Crop },
];
const KEYS = new Map(TOOLS.map((t) => [t.key, t.id]));
const COLORS = ['#e11d48', '#f97316', '#facc15', '#16a34a', '#2563eb', '#7c3aed', '#0f172a', '#ffffff'];
const WIDTHS = [
  { v: 1, label: 'Thin' },
  { v: 2, label: 'Medium' },
  { v: 3, label: 'Thick' },
];

type Drag =
  | { kind: 'draw'; shape: Shape }
  | { kind: 'crop'; x: number; y: number; crop: Crop }
  | { kind: 'move'; id: string; x: number; y: number; orig: Shape }
  | { kind: 'handle'; id: string; handle: string; orig: Shape };

function move(s: Shape, dx: number, dy: number): Shape {
  switch (s.type) {
    case 'arrow':
      return { ...s, x1: s.x1 + dx, y1: s.y1 + dy, x2: s.x2 + dx, y2: s.y2 + dy };
    case 'pen':
      return { ...s, points: s.points.map((v, i) => v + (i % 2 === 0 ? dx : dy)) };
    default:
      return { ...s, x: s.x + dx, y: s.y + dy } as Shape;
  }
}

const isBox = (s: Shape): s is Extract<Shape, { type: 'rect' | 'ellipse' | 'highlight' | 'redact' }> => ['rect', 'ellipse', 'highlight', 'redact'].includes(s.type);

/** Full-screen editor for annotating a screenshot. Saves editable shapes; redactions are baked into a new image. */
export function AnnotationEditor({
  src,
  alt,
  initial,
  wayId,
  onSave,
  onCancel,
}: {
  src: string;
  alt: string;
  initial: Annotations | null;
  wayId: string;
  onSave: (result: { annotations: Annotations | null; asset?: { id: string; url: string } }) => void;
  onCancel: () => void;
}) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(initial ? { w: initial.w, h: initial.h } : null);
  const [shapes, setShapes] = useState<Shape[]>(initial?.shapes ?? []);
  const [crop, setCrop] = useState<Crop | null>(initial?.crop ?? null);
  const [past, setPast] = useState<Snapshot[]>([]);
  const [future, setFuture] = useState<Snapshot[]>([]);
  const [tool, setTool] = useState<Tool>('arrow');
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(2);
  const [selected, setSelected] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; x: number; y: number; value: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    if (size) return;
    const img = new Image();
    img.onload = () => setSize({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => setError('Could not load the image');
    img.src = src;
  }, [src, size]);

  const k = size ? unit(size) : 1;
  const commit = useCallback(
    (next: Snapshot) => {
      setPast((p) => [...p.slice(-99), { shapes, crop }]);
      setFuture([]);
      setShapes(next.shapes);
      setCrop(next.crop);
    },
    [shapes, crop],
  );
  const update = (id: string, fn: (s: Shape) => Shape) => commit({ shapes: shapes.map((s) => (s.id === id ? fn(s) : s)), crop });
  const remove = (id: string) => {
    commit({ shapes: shapes.filter((s) => s.id !== id), crop });
    setSelected(null);
  };
  const undo = () => {
    const prev = past[past.length - 1];
    if (!prev) return;
    setFuture((f) => [{ shapes, crop }, ...f]);
    setPast((p) => p.slice(0, -1));
    setShapes(prev.shapes);
    setCrop(prev.crop);
    setSelected(null);
  };
  const redo = () => {
    const next = future[0];
    if (!next) return;
    setPast((p) => [...p, { shapes, crop }]);
    setFuture((f) => f.slice(1));
    setShapes(next.shapes);
    setCrop(next.crop);
  };

  const point = (e: { clientX: number; clientY: number }) => {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    return { x: Math.round(Math.max(0, Math.min(size!.w, p.x))), y: Math.round(Math.max(0, Math.min(size!.h, p.y))) };
  };

  // Changing colour/thickness also restyles the selected shape.
  const restyle = (patch: { color?: string; width?: number }) => {
    if (patch.color) setColor(patch.color);
    if (patch.width) setWidth(patch.width);
    if (selected) update(selected, (s) => ({ ...s, ...patch }) as Shape);
  };

  const startText = (x: number, y: number, existing?: Extract<Shape, { type: 'text' }>) => {
    setEditing({ id: existing?.id ?? null, x: existing?.x ?? x, y: existing?.y ?? y, value: existing?.text ?? '' });
  };
  const finishText = () => {
    if (!editing) return;
    const text = editing.value.trim();
    if (editing.id) {
      if (text) update(editing.id, (s) => ({ ...s, text }) as Shape);
      else remove(editing.id);
    } else if (text) {
      const id = uid('t_');
      commit({ shapes: [...shapes, { id, type: 'text', x: editing.x, y: editing.y, text, color, width }], crop });
      setSelected(id);
    }
    setEditing(null);
  };

  const onPointerDown = (e: RPointerEvent<SVGSVGElement>) => {
    if (!size || e.button !== 0) return;
    if (editing) return finishText();
    const p = point(e);
    if (tool === 'select') {
      setSelected(null);
      return;
    }
    svgRef.current!.setPointerCapture(e.pointerId);
    if (tool === 'crop') return setDrag({ kind: 'crop', x: p.x, y: p.y, crop: { x: p.x, y: p.y, w: 0, h: 0 } });
    if (tool === 'text') {
      // Keep focus for the text box that appears (the browser would otherwise move it on mouse-down).
      e.preventDefault();
      // Text needs room above the baseline.
      return startText(p.x, p.y + 18 * k * width);
    }
    if (tool === 'marker') {
      const id = uid('m_');
      commit({ shapes: [...shapes, { id, type: 'marker', x: p.x, y: p.y, color, width }], crop });
      setSelected(id);
      return;
    }
    const id = uid('s_');
    const c = tool === 'highlight' && color === COLORS[0] ? '#facc15' : color;
    const shape: Shape =
      tool === 'arrow'
        ? { id, type: 'arrow', x1: p.x, y1: p.y, x2: p.x, y2: p.y, color: c, width }
        : tool === 'pen'
          ? { id, type: 'pen', points: [p.x, p.y], color: c, width }
          : { id, type: tool as 'rect' | 'ellipse' | 'highlight' | 'redact', x: p.x, y: p.y, w: 0, h: 0, color: c, width };
    setDrag({ kind: 'draw', shape });
  };

  const onPointerMove = (e: RPointerEvent<SVGSVGElement>) => {
    if (!drag || !size) return;
    const p = point(e);
    if (drag.kind === 'draw') {
      const s = drag.shape;
      const next: Shape =
        s.type === 'arrow' ? { ...s, x2: p.x, y2: p.y } : s.type === 'pen' ? { ...s, points: [...s.points, p.x, p.y] } : isBox(s) ? { ...s, w: p.x - s.x, h: p.y - s.y } : s;
      setDrag({ kind: 'draw', shape: next });
    } else if (drag.kind === 'crop') {
      setDrag({ ...drag, crop: { x: Math.min(drag.x, p.x), y: Math.min(drag.y, p.y), w: Math.abs(p.x - drag.x), h: Math.abs(p.y - drag.y) } });
    } else if (drag.kind === 'move') {
      setShapes(shapes.map((s) => (s.id === drag.id ? move(drag.orig, p.x - drag.x, p.y - drag.y) : s)));
    } else if (drag.kind === 'handle') {
      const o = drag.orig;
      let next: Shape = o;
      if (o.type === 'arrow') next = drag.handle === 'p1' ? { ...o, x1: p.x, y1: p.y } : { ...o, x2: p.x, y2: p.y };
      else if (isBox(o)) {
        const b = shapeBounds(o, k);
        const left = drag.handle.includes('w') ? p.x : b.x;
        const right = drag.handle.includes('e') ? p.x : b.x + b.w;
        const top = drag.handle.includes('n') ? p.y : b.y;
        const bottom = drag.handle.includes('s') ? p.y : b.y + b.h;
        next = { ...o, x: left, y: top, w: right - left, h: bottom - top };
      }
      setShapes(shapes.map((s) => (s.id === drag.id ? next : s)));
    }
  };

  const onPointerUp = () => {
    if (!drag) return;
    const min = 4 * k;
    if (drag.kind === 'draw') {
      const s = drag.shape;
      const b = shapeBounds(s, k);
      const big = s.type === 'arrow' ? Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > min * 2 : s.type === 'pen' ? s.points.length > 4 : b.w > min && b.h > min;
      if (big) {
        // Store boxes with positive width/height.
        const shape = isBox(s) ? { ...s, ...b } : s;
        commit({ shapes: [...shapes, shape], crop });
        setSelected(s.id);
      }
    } else if (drag.kind === 'crop') {
      if (drag.crop.w > min * 4 && drag.crop.h > min * 4) commit({ shapes, crop: drag.crop });
      setTool('select');
    } else {
      // Moves/resizes were previewed live; record the pre-drag state for undo.
      const before = shapes.map((s) => (s.id === drag.id ? drag.orig : s));
      const after = shapes.map((s) => (s.id === drag.id && isBox(s) ? { ...s, ...shapeBounds(s, k) } : s));
      setPast((p) => [...p.slice(-99), { shapes: before, crop }]);
      setFuture([]);
      setShapes(after);
    }
    setDrag(null);
  };

  const grab = (e: RPointerEvent, s: Shape, handle?: string) => {
    if (tool !== 'select' || editing) return;
    e.stopPropagation();
    svgRef.current!.setPointerCapture(e.pointerId);
    setSelected(s.id);
    const p = point(e);
    setDrag(handle ? { kind: 'handle', id: s.id, handle, orig: s } : { kind: 'move', id: s.id, x: p.x, y: p.y, orig: s });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      // Our own text box handles its keys; nothing else may reach the step editor behind this dialog.
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return;
      e.stopPropagation();
      if (editing || saving) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
        e.preventDefault();
        remove(selected);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (selected) setSelected(null);
        else onCancel();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && KEYS.has(e.key.toLowerCase())) {
        e.preventDefault();
        setTool(KEYS.get(e.key.toLowerCase())!);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  // Take focus from the step editor so typing doesn't go into it.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  const save = async () => {
    if (!size) return;
    setSaving(true);
    setError(null);
    try {
      const redactions = shapes.filter((s) => s.type === 'redact').map((s) => shapeBounds(s, k));
      const asset = redactions.length ? await bakeRedactions(src, size.w, size.h, redactions, wayId) : undefined;
      const kept = shapes.filter((s) => s.type !== 'redact');
      onSave({ annotations: kept.length || crop ? { w: size.w, h: size.h, crop, shapes: kept } : null, asset });
    } catch (e) {
      setError(errorMessage(e));
      setSaving(false);
    }
  };

  const numbers = markerNumbers(shapes);
  const sel = shapes.find((s) => s.id === selected);
  const all = drag?.kind === 'draw' ? [...shapes, drag.shape] : shapes;
  const shownCrop = drag?.kind === 'crop' ? drag.crop : crop;
  const handleR = 6 * k;
  const svgBox = svgRef.current?.getBoundingClientRect();
  const scale = size && svgBox ? svgBox.width / size.w : 1;

  return createPortal(
    <div ref={rootRef} tabIndex={-1} className="fixed inset-0 z-50 flex flex-col bg-slate-900/95 text-slate-100 outline-none" role="dialog" aria-modal="true" aria-label="Annotate image">
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-700 bg-slate-900 px-3 py-2">
        <div className="flex items-center gap-0.5" role="toolbar" aria-label="Tools">
          {TOOLS.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                className={cn('relative rounded p-2 hover:bg-slate-700', tool === t.id && 'bg-accent text-white hover:bg-accent')}
                onClick={() => setTool(t.id)}
                title={`${t.label} (${t.key.toUpperCase()})`}
                aria-label={t.label}
                aria-pressed={tool === t.id}
              >
                <Icon className="h-4 w-4" />
                {t.id === 'marker' && <span className="absolute inset-0 flex items-center justify-center text-[9px] font-bold">1</span>}
              </button>
            );
          })}
        </div>
        <span className="mx-2 h-6 w-px bg-slate-700" />
        <div className="flex items-center gap-1" aria-label="Colour">
          {COLORS.map((c) => (
            <button
              key={c}
              className={cn('h-6 w-6 rounded-full border-2', (sel?.color ?? color) === c ? 'border-white' : 'border-slate-600')}
              style={{ background: c }}
              onClick={() => restyle({ color: c })}
              aria-label={`Colour ${c}`}
            />
          ))}
        </div>
        <span className="mx-2 h-6 w-px bg-slate-700" />
        <div className="flex items-center gap-1" aria-label="Thickness">
          {WIDTHS.map((w) => (
            <button key={w.v} className={cn('rounded px-2 py-1 text-xs hover:bg-slate-700', (sel?.width ?? width) === w.v && 'bg-slate-700')} onClick={() => restyle({ width: w.v })}>
              {w.label}
            </button>
          ))}
        </div>
        <span className="mx-2 h-6 w-px bg-slate-700" />
        <button className="rounded p-2 hover:bg-slate-700 disabled:opacity-40" onClick={undo} disabled={!past.length} title="Undo (Ctrl+Z)" aria-label="Undo">
          <Undo2 className="h-4 w-4" />
        </button>
        <button className="rounded p-2 hover:bg-slate-700 disabled:opacity-40" onClick={redo} disabled={!future.length} title="Redo (Ctrl+Y)" aria-label="Redo">
          <Redo2 className="h-4 w-4" />
        </button>
        <button className="rounded p-2 hover:bg-slate-700 disabled:opacity-40" onClick={() => selected && remove(selected)} disabled={!selected} title="Delete (Del)" aria-label="Delete shape">
          <Trash2 className="h-4 w-4" />
        </button>
        {crop && (
          <button className="ml-1 rounded px-2 py-1 text-xs hover:bg-slate-700" onClick={() => commit({ shapes, crop: null })}>
            Reset crop
          </button>
        )}
        <div className="ml-auto flex items-center gap-2">
          {error && <span className="text-sm text-red-300">{error}</span>}
          <Button variant="ghost" className="text-slate-200 hover:bg-slate-700" onClick={onCancel} disabled={saving}>
            <X className="h-4 w-4" /> Cancel
          </Button>
          <Button onClick={save} disabled={!size || saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save
          </Button>
        </div>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
        {!size ? (
          <Loader2 className="h-8 w-8 animate-spin text-slate-400" />
        ) : (
          <div className="relative">
            <svg
              ref={svgRef}
              data-testid="annotation-canvas"
              viewBox={`0 0 ${size.w} ${size.h}`}
              className={cn('block max-h-[calc(100vh-8rem)] max-w-full touch-none select-none shadow-2xl', tool === 'select' ? 'cursor-default' : 'cursor-crosshair')}
              style={{ width: size.w }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              aria-label={alt || 'Screenshot'}
            >
              <image href={src} x={0} y={0} width={size.w} height={size.h} />
              {all.map((s) => (
                <g key={s.id} onPointerDown={(e) => grab(e, s)} onDoubleClick={() => s.type === 'text' && startText(s.x, s.y, s)} style={{ cursor: tool === 'select' ? 'move' : undefined }}>
                  <ShapeView s={s} k={k} number={numbers.get(s.id) ?? (s.type === 'marker' ? numbers.size + 1 : undefined)} preview />
                  {tool === 'select' && (() => {
                    const b = shapeBounds(s, k);
                    return <rect x={b.x - 4 * k} y={b.y - 4 * k} width={b.w + 8 * k} height={b.h + 8 * k} fill="transparent" />;
                  })()}
                </g>
              ))}
              {sel && tool === 'select' && (
                <g>
                  {(() => {
                    const b = shapeBounds(sel, k);
                    return <rect x={b.x - 3 * k} y={b.y - 3 * k} width={b.w + 6 * k} height={b.h + 6 * k} fill="none" stroke="#38bdf8" strokeDasharray={`${4 * k} ${3 * k}`} strokeWidth={1.5 * k} pointerEvents="none" />;
                  })()}
                  {sel.type === 'arrow' &&
                    [
                      ['p1', sel.x1, sel.y1],
                      ['p2', sel.x2, sel.y2],
                    ].map(([h, x, y]) => <circle key={h as string} cx={x as number} cy={y as number} r={handleR} fill="#fff" stroke="#0284c7" strokeWidth={1.5 * k} style={{ cursor: 'crosshair' }} onPointerDown={(e) => grab(e, sel, h as string)} />)}
                  {isBox(sel) &&
                    (() => {
                      const b = shapeBounds(sel, k);
                      return (
                        [
                          ['nw', b.x, b.y],
                          ['ne', b.x + b.w, b.y],
                          ['sw', b.x, b.y + b.h],
                          ['se', b.x + b.w, b.y + b.h],
                        ] as const
                      ).map(([h, x, y]) => <rect key={h} x={x - handleR} y={y - handleR} width={handleR * 2} height={handleR * 2} fill="#fff" stroke="#0284c7" strokeWidth={1.5 * k} style={{ cursor: `${h}-resize` }} onPointerDown={(e) => grab(e, sel, h)} />);
                    })()}
                </g>
              )}
              {shownCrop && (
                <g pointerEvents="none">
                  <path d={`M0,0H${size.w}V${size.h}H0Z M${shownCrop.x},${shownCrop.y}v${shownCrop.h}h${shownCrop.w}v${-shownCrop.h}Z`} fill="#0f172a" fillOpacity={0.6} fillRule="evenodd" />
                  <rect x={shownCrop.x} y={shownCrop.y} width={shownCrop.w} height={shownCrop.h} fill="none" stroke="#fff" strokeDasharray={`${6 * k} ${4 * k}`} strokeWidth={1.5 * k} />
                </g>
              )}
            </svg>
            {editing && (
              <input
                autoFocus
                className="absolute rounded border border-sky-400 bg-white/95 px-1 text-slate-900 outline-none"
                style={{ left: editing.x * scale, top: (editing.y - 18 * k * width) * scale - 4, fontSize: Math.max(12, 18 * k * width * scale), color }}
                value={editing.value}
                placeholder="Type, then Enter"
                aria-label="Annotation text"
                onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') finishText();
                  if (e.key === 'Escape') setEditing(null);
                }}
                onBlur={finishText}
              />
            )}
          </div>
        )}
      </div>
      <div className="border-t border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-400">
        {tool === 'redact'
          ? 'Redact: drag over sensitive details. They are permanently blocked out in a new copy of the image when you save.'
          : tool === 'crop'
            ? 'Crop: drag the area to keep. Followers see only that area; you can reset it later.'
            : tool === 'marker'
              ? 'Click to place numbered markers — they number themselves in order. Reference them from the step text with the marker button.'
              : tool === 'select'
                ? 'Drag shapes to move them; drag handles to resize. Double-click text to edit. Delete removes the selected shape.'
                : 'Drag on the image to draw. Shortcuts: V select, A arrow, R rectangle, E ellipse, P pen, T text, N marker, H highlight, X redact, C crop.'}
      </div>
    </div>,
    document.body,
  );
}
