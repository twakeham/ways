import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, Position, type EdgeProps } from '@xyflow/react';
import { cn } from '../lib/utils';
import type { RFEdge } from './convert';
import { EDGE_RADIUS, EDGE_WIDTH, TAKEN_EDGE_WIDTH } from './styles';

/** Unit vector pointing into the target node for each handle position. */
const DIRECTION: Record<Position, { x: number; y: number }> = {
  [Position.Top]: { x: 0, y: 1 },
  [Position.Bottom]: { x: 0, y: -1 },
  [Position.Left]: { x: 1, y: 0 },
  [Position.Right]: { x: -1, y: 0 },
};

/** Orthogonal polyline with rounded corners. */
function roundedPath(points: { x: number; y: number }[], radius = 8): string {
  if (points.length < 2) return '';
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p0 = points[i - 1];
    const p = points[i];
    const p1 = points[i + 1];
    const r = Math.min(radius, Math.hypot(p.x - p0.x, p.y - p0.y) / 2, Math.hypot(p1.x - p.x, p1.y - p.y) / 2);
    const a = { x: p.x - (Math.sign(p.x - p0.x) * r || 0), y: p.y - (Math.sign(p.y - p0.y) * r || 0) };
    const b = { x: p.x + (Math.sign(p1.x - p.x) * r || 0), y: p.y + (Math.sign(p1.y - p.y) * r || 0) };
    d += ` L ${a.x} ${a.y} Q ${p.x} ${p.y} ${b.x} ${b.y}`;
  }
  const last = points[points.length - 1];
  return `${d} L ${last.x} ${last.y}`;
}

/** Edge drawn along the route computed by the auto-layout (falls back to smooth-step until a route exists). */
export const RoutedEdge = memo((props: EdgeProps<RFEdge>) => {
  const { id, data, label, style, selected, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, interactionWidth } = props;
  const route = data?.route;
  // The line stops at the arrowhead's base so its (round-capped) stroke never pokes past the tip.
  const strokeWidth = data?.emphasis === 'taken' ? TAKEN_EDGE_WIDTH : EDGE_WIDTH;
  const arrowLen = Math.max(9, strokeWidth * 3.4);
  const arrowHalf = arrowLen * 0.58;
  let path: string;
  let lx: number;
  let ly: number;
  let tip: { x: number; y: number };
  let dir: { x: number; y: number };
  if (route && route.points.length >= 2) {
    const pts = route.points.map((p) => ({ ...p }));
    const last = pts[pts.length - 1];
    const prev = pts[pts.length - 2];
    const len = Math.hypot(last.x - prev.x, last.y - prev.y) || 1;
    dir = { x: (last.x - prev.x) / len, y: (last.y - prev.y) / len };
    tip = { ...last };
    const back = Math.min(arrowLen, len - 1);
    pts[pts.length - 1] = { x: last.x - dir.x * back, y: last.y - dir.y * back };
    path = roundedPath(pts, EDGE_RADIUS);
    if (route.label) {
      lx = route.label.x + route.label.w / 2;
      ly = route.label.y + route.label.h / 2;
    } else {
      const mid = route.points[Math.floor(route.points.length / 2)];
      lx = mid.x;
      ly = mid.y;
    }
  } else {
    dir = DIRECTION[targetPosition];
    tip = { x: targetX, y: targetY };
    [path, lx, ly] = getSmoothStepPath({
      sourceX,
      sourceY,
      targetX: targetX - dir.x * arrowLen,
      targetY: targetY - dir.y * arrowLen,
      sourcePosition,
      targetPosition,
      borderRadius: EDGE_RADIUS,
    });
  }
  const base = { x: tip.x - dir.x * arrowLen, y: tip.y - dir.y * arrowLen };
  const arrow = `M ${tip.x} ${tip.y} L ${base.x - dir.y * arrowHalf} ${base.y + dir.x * arrowHalf} L ${base.x + dir.y * arrowHalf} ${base.y - dir.x * arrowHalf} Z`;
  const custom = (style as { stroke?: string } | undefined)?.stroke;
  return (
    <>
      <BaseEdge id={id} path={path} style={style} interactionWidth={interactionWidth ?? 16} />
      <path d={arrow} className="react-flow__edge-arrow" style={custom ? { fill: custom } : undefined} strokeLinejoin="round" />
      {label && (
        <EdgeLabelRenderer>
          <div
            className={cn(
              'nodrag nopan pointer-events-auto absolute rounded border px-1.5 py-px text-[11px] font-medium leading-4 shadow-sm',
              'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200',
              selected && 'border-accent text-accent',
              data?.emphasis === 'taken' && 'border-accent bg-accent text-accent-fg dark:bg-accent dark:text-accent-fg',
              data?.emphasis === 'dim' && 'opacity-40',
            )}
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
            title={data?.bundleTitle}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

export const edgeTypes = { routed: RoutedEdge };
