import type { ReactNode } from 'react';
import { cn } from '../lib/utils';

/** Shape coordinates are in the original image's pixels, so annotations scale with the image. */
export type Shape =
  | { id: string; type: 'arrow'; x1: number; y1: number; x2: number; y2: number; color: string; width: number }
  | { id: string; type: 'rect' | 'ellipse' | 'highlight' | 'redact'; x: number; y: number; w: number; h: number; color: string; width: number }
  | { id: string; type: 'pen'; points: number[]; color: string; width: number }
  | { id: string; type: 'text'; x: number; y: number; text: string; color: string; width: number }
  | { id: string; type: 'marker'; x: number; y: number; color: string; width: number };

export type ShapeType = Shape['type'];

export interface Annotations {
  /** Natural size of the image the shapes were drawn on. */
  w: number;
  h: number;
  crop?: { x: number; y: number; w: number; h: number } | null;
  shapes: Shape[];
}

export const hasAnnotations = (a: Annotations | null | undefined): a is Annotations => !!a && (a.shapes.length > 0 || !!a.crop);

/** Stroke unit: thickness presets look the same whatever the screenshot's resolution. */
export const unit = (a: Pick<Annotations, 'w' | 'h'>) => Math.max(1, Math.max(a.w, a.h) / 1000);

/** Marker numbers follow the order markers were placed (1, 2, 3…). */
export function markerNumbers(shapes: Shape[]): Map<string, number> {
  const m = new Map<string, number>();
  let n = 0;
  for (const s of shapes) if (s.type === 'marker') m.set(s.id, ++n);
  return m;
}

export function shapeBounds(s: Shape, k: number): { x: number; y: number; w: number; h: number } {
  switch (s.type) {
    case 'arrow':
      return { x: Math.min(s.x1, s.x2), y: Math.min(s.y1, s.y2), w: Math.abs(s.x2 - s.x1), h: Math.abs(s.y2 - s.y1) };
    case 'pen': {
      const xs = s.points.filter((_, i) => i % 2 === 0);
      const ys = s.points.filter((_, i) => i % 2 === 1);
      return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    }
    case 'text': {
      const size = 18 * k * s.width;
      return { x: s.x, y: s.y - size, w: Math.max(size, s.text.length * size * 0.55), h: size * 1.25 };
    }
    case 'marker': {
      const r = markerRadius(s, k);
      return { x: s.x - r, y: s.y - r, w: 2 * r, h: 2 * r };
    }
    default:
      return { x: Math.min(s.x, s.x + s.w), y: Math.min(s.y, s.y + s.h), w: Math.abs(s.w), h: Math.abs(s.h) };
  }
}

const markerRadius = (s: { width: number }, k: number) => 14 * k * Math.max(1, s.width * 0.6);

function arrowHead(x1: number, y1: number, x2: number, y2: number, size: number) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const p = (d: number) => `${x2 - size * Math.cos(a + d)},${y2 - size * Math.sin(a + d)}`;
  return `${x2},${y2} ${p(0.45)} ${p(-0.45)}`;
}

/** Draws one shape. `active` emphasises a marker (hover); `number` is a marker's label. */
export function ShapeView({ s, k, number, active, preview }: { s: Shape; k: number; number?: number; active?: boolean; preview?: boolean }) {
  const sw = 3 * k * s.width;
  const common = { stroke: s.color, strokeWidth: sw, fill: 'none', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  switch (s.type) {
    case 'arrow': {
      // Shorten the shaft so it doesn't poke through the head.
      const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1) || 1;
      const head = Math.max(sw * 3.5, 12 * k);
      const ex = s.x2 - ((s.x2 - s.x1) / len) * head * 0.6;
      const ey = s.y2 - ((s.y2 - s.y1) / len) * head * 0.6;
      return (
        <g>
          <line x1={s.x1} y1={s.y1} x2={ex} y2={ey} {...common} />
          <polygon points={arrowHead(s.x1, s.y1, s.x2, s.y2, head)} fill={s.color} stroke={s.color} strokeWidth={sw * 0.5} strokeLinejoin="round" />
        </g>
      );
    }
    case 'rect': {
      const b = shapeBounds(s, k);
      return <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={4 * k} {...common} />;
    }
    case 'ellipse': {
      const b = shapeBounds(s, k);
      return <ellipse cx={b.x + b.w / 2} cy={b.y + b.h / 2} rx={b.w / 2} ry={b.h / 2} {...common} />;
    }
    case 'highlight': {
      const b = shapeBounds(s, k);
      return <rect x={b.x} y={b.y} width={b.w} height={b.h} fill={s.color} fillOpacity={0.35} />;
    }
    case 'redact': {
      // Only seen while editing: saving bakes redactions into a new copy of the image.
      const b = shapeBounds(s, k);
      return (
        <g>
          <rect x={b.x} y={b.y} width={b.w} height={b.h} fill="#1e293b" fillOpacity={preview ? 0.85 : 1} />
          {preview && b.w > 60 * k && (
            <text x={b.x + b.w / 2} y={b.y + b.h / 2} fill="#fff" fontSize={11 * k} textAnchor="middle" dominantBaseline="middle" fontFamily="system-ui, sans-serif">
              Redacted on save
            </text>
          )}
        </g>
      );
    }
    case 'pen': {
      const d = s.points.reduce((acc, v, i) => (i % 2 === 0 ? `${acc}${i === 0 ? 'M' : 'L'}${v},` : `${acc}${v} `), '');
      return <path d={d} {...common} />;
    }
    case 'text': {
      const size = 18 * k * s.width;
      return (
        <text x={s.x} y={s.y} fill={s.color} fontSize={size} fontWeight={600} fontFamily="system-ui, sans-serif" stroke="#fff" strokeWidth={size * 0.18} paintOrder="stroke" style={{ whiteSpace: 'pre' }}>
          {s.text}
        </text>
      );
    }
    case 'marker': {
      const r = markerRadius(s, k);
      return (
        <g>
          {active && <circle cx={s.x} cy={s.y} r={r * 1.7} fill={s.color} fillOpacity={0.3} />}
          <circle cx={s.x} cy={s.y} r={r} fill={s.color} stroke="#fff" strokeWidth={r * 0.18} />
          <text x={s.x} y={s.y} fill="#fff" fontSize={r * 1.15} fontWeight={700} textAnchor="middle" dominantBaseline="central" fontFamily="system-ui, sans-serif">
            {number ?? '?'}
          </text>
        </g>
      );
    }
  }
}

/**
 * An image with its annotations, drawn as one SVG so shapes stay aligned at any size.
 * Markers can be highlighted (`activeMarker`) and report hovering (`onMarkerHover`).
 */
export function AnnotatedImage({
  src,
  alt,
  annotations: a,
  activeMarker,
  onMarkerHover,
  className,
  style,
}: {
  src: string;
  alt: string;
  annotations: Annotations;
  activeMarker?: number | null;
  onMarkerHover?: (n: number | null) => void;
  className?: string;
  style?: React.CSSProperties;
}) {
  const k = unit(a);
  const view = a.crop ?? { x: 0, y: 0, w: a.w, h: a.h };
  const numbers = markerNumbers(a.shapes);
  return (
    <svg viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`} role="img" aria-label={alt} className={cn('block h-auto max-w-full', className)} style={{ width: view.w, ...style }}>
      <image href={src} x={0} y={0} width={a.w} height={a.h} />
      {a.shapes.map((s) => {
        const n = numbers.get(s.id);
        const hover = n != null && onMarkerHover;
        return (
          <g key={s.id} onMouseEnter={hover ? () => onMarkerHover(n) : undefined} onMouseLeave={hover ? () => onMarkerHover(null) : undefined} style={hover ? { cursor: 'help' } : undefined}>
            <ShapeView s={s} k={k} number={n} active={n != null && n === activeMarker} />
          </g>
        );
      })}
    </svg>
  );
}

/** Inline numbered badge matching a marker (used in step text). */
export function MarkerBadge({ n, active, onHover, children }: { n: number; active?: boolean; onHover?: (n: number | null) => void; children?: ReactNode }) {
  return (
    <span
      className={cn(
        'not-prose mx-0.5 inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-rose-600 px-1 align-text-bottom text-[11px] font-bold leading-none text-white',
        active && 'ring-2 ring-rose-300 ring-offset-1',
      )}
      onMouseEnter={() => onHover?.(n)}
      onMouseLeave={() => onHover?.(null)}
      aria-label={`Marker ${n}`}
    >
      {n}
      {children}
    </span>
  );
}
