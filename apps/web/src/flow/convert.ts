import type { Edge, Node } from '@xyflow/react';
import type { FlowEdge, FlowGraph, FlowNode, LayoutMode } from '@ways/schema';
import type { EdgeRoute, LayoutResult } from './layout';
import { EDGE_RADIUS, edgeCss } from './styles';

export { EDGE_RADIUS };

export type NodeStatus = 'current' | 'visited' | 'unvisited' | 'previewing';
export type DiffKind = 'added' | 'removed' | 'changed' | 'unchanged';

export interface WayNodeData extends Record<string, unknown> {
  node: FlowNode;
  status?: NodeStatus;
  diff?: DiffKind;
  issueLevel?: 'error' | 'warning';
  editable?: boolean;
  /** Positions are computed; manual resizing is disabled. */
  autoLayout?: boolean;
  onToggleCollapse?: (id: string) => void;
}

export type RFNode = Node<WayNodeData>;
export type RFEdgeData = { edge: FlowEdge; route?: EdgeRoute; emphasis?: 'taken' | 'dim'; bundleTitle?: string };
export type RFEdge = Edge<RFEdgeData>;

/** Every node shares one width so chains line up; heights grow with the title (see nodeSize). */
export { NODE_WIDTH, nodeSize } from './nodeSize';
export const COLLAPSED_GROUP = { w: 220, h: 44 };
export const DEFAULT_SIZES: Record<string, { w: number; h: number }> = { group: { w: 320, h: 220 } };

/** Orders nodes so that every parent precedes its children (React Flow requirement). */
export function sortParentsFirst<T extends { id: string; parentId?: string }>(nodes: T[]): T[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depth = (n: T): number => {
    let d = 0;
    let cur = n.parentId ? byId.get(n.parentId) : undefined;
    while (cur && d < 50) {
      d++;
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return d;
  };
  return nodes
    .map((n, i) => ({ n, d: depth(n), i }))
    .sort((a, b) => a.d - b.d || a.i - b.i)
    .map((x) => x.n);
}

function hiddenByCollapse(n: FlowNode, byId: Map<string, FlowNode>): boolean {
  let cur = n.parentId ? byId.get(n.parentId) : undefined;
  let guard = 0;
  while (cur && guard++ < 50) {
    if (cur.group?.collapsed) return true;
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return false;
}

export function groupSize(n: FlowNode) {
  return n.group?.collapsed ? COLLAPSED_GROUP : n.size ?? DEFAULT_SIZES.group;
}

export function toRFNode(n: FlowNode, byId: Map<string, FlowNode>, extra: Partial<WayNodeData> = {}): RFNode {
  const isGroup = n.type === 'group';
  const size = isGroup ? groupSize(n) : undefined;
  return {
    id: n.id,
    type: n.type,
    position: n.position,
    parentId: n.parentId && byId.has(n.parentId) ? n.parentId : undefined,
    hidden: hiddenByCollapse(n, byId),
    data: { node: n, ...extra },
    ...(size ? { width: size.w, height: size.h, style: { width: size.w, height: size.h } } : {}),
    zIndex: isGroup ? -1 : 1,
  } as RFNode;
}

export function toRFNodes(graph: FlowGraph, extra: (n: FlowNode) => Partial<WayNodeData> = () => ({})): RFNode[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  return sortParentsFirst(graph.nodes).map((n) => toRFNode(n, byId, extra(n)));
}

/** Label for a bundle of connections (see withRoutes) whose labels differ. */
export const bundleLabel = (count: number) => `${count} paths`;

export function edgeLabel(e: FlowEdge): string | undefined {
  if (e.label?.trim()) return e.label;
  if (e.isDefault) return 'otherwise';
  if (e.condition?.trim()) return e.condition;
  return undefined;
}

export function toRFEdge(e: FlowEdge, extra: Partial<RFEdge> = {}): RFEdge {
  const { data, ...rest } = extra;
  return {
    id: e.id,
    source: e.source,
    target: e.target,
    label: edgeLabel(e),
    type: 'routed',
    style: edgeCss(e.style),
    labelBgPadding: [4, 2],
    labelBgBorderRadius: 4,
    ...rest,
    data: { edge: e, ...data },
  };
}

export function toRFEdges(graph: FlowGraph, extra: (e: FlowEdge) => Partial<RFEdge> = () => ({})): RFEdge[] {
  return graph.edges.map((e) => toRFEdge(e, extra(e)));
}

/** Positions nodes (and sizes groups) from a computed layout. */
export function withLayout(nodes: RFNode[], layout: LayoutResult): RFNode[] {
  return nodes.map((n) => {
    const p = layout.nodes.get(n.id);
    if (!p) return n;
    const next: RFNode = { ...n, position: { x: p.x, y: p.y } };
    if (n.type === 'group') Object.assign(next, { width: p.w, height: p.h, style: { ...n.style, width: p.w, height: p.h } });
    return next;
  });
}

/** Draws edges along their computed routes (re-targeted to collapsed groups where needed). */
export function withRoutes(edges: RFEdge[], layout: LayoutResult): RFEdge[] {
  const byId = new Map(edges.map((e) => [e.id, e]));
  return edges.map((e) => {
    const route = layout.edges.get(e.id);
    if (!route) return e;
    const routed: RFEdge = { ...e, type: 'routed', source: route.source, target: route.target, hidden: e.hidden || !!route.hidden, data: { ...e.data!, route } };
    return route.bundle ? bundled(routed, route.bundle.map((id) => byId.get(id)).filter((m): m is RFEdge => !!m)) : routed;
  });
}

/**
 * The single edge drawn for a bundle of connections merged by a collapsed group. It is labelled with
 * the shared label or "N paths" (hover lists them), and shows as taken if any member was taken.
 */
function bundled(edge: RFEdge, members: RFEdge[]): RFEdge {
  const labels = members.map((m) => (m.data?.edge ? edgeLabel(m.data.edge) : undefined));
  const same = labels.every((l) => l && l === labels[0]);
  const taken = members.find((m) => m.data?.emphasis === 'taken');
  const takenLabel = taken?.data?.edge ? edgeLabel(taken.data.edge) : undefined;
  const label = taken && !same ? `${takenLabel ?? bundleLabel(members.length)} +${members.length - 1}` : same ? labels[0] : bundleLabel(members.length);
  return {
    ...edge,
    ...(taken ? { className: taken.className, zIndex: taken.zIndex, style: { ...edge.style, ...taken.style } } : {}),
    label,
    // Selecting or deleting would act on only one of the hidden connections; expand the group to edit them.
    selectable: false,
    deletable: false,
    data: {
      ...edge.data!,
      ...(taken ? { emphasis: 'taken' as const } : {}),
      bundleTitle: labels.map((l) => l ?? '(unlabelled)').join(' · '),
    },
  };
}

export function fromRF(nodes: RFNode[], edges: RFEdge[], layoutMode: LayoutMode = 'auto'): FlowGraph {
  return {
    schemaVersion: 1,
    ...(layoutMode === 'manual' ? { layout: { mode: 'manual' as const } } : {}),
    nodes: nodes.map((n) => {
      const fn: FlowNode = { ...n.data.node, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) } };
      if (n.parentId) fn.parentId = n.parentId;
      else delete fn.parentId;
      if (fn.type === 'group' && !fn.group?.collapsed) {
        const w = n.measured?.width ?? n.width ?? (n.style?.width as number | undefined);
        const h = n.measured?.height ?? n.height ?? (n.style?.height as number | undefined);
        if (w && h) fn.size = { w: Math.round(w), h: Math.round(h) };
      }
      return fn;
    }),
    edges: edges.map((e) => ({ ...(e.data?.edge ?? { id: e.id, source: e.source, target: e.target }), id: e.id, source: e.source, target: e.target })),
  };
}
