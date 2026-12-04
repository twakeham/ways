import type { ElkExtendedEdge, ElkNode, ElkPoint } from 'elkjs/lib/elk-api';
import type { FlowGraph, FlowNode } from '@ways/schema';
import { bundleLabel, COLLAPSED_GROUP, edgeLabel } from './convert';
import { nodeSize } from './nodeSize';

let elkPromise: Promise<{ layout: (g: ElkNode) => Promise<ElkNode> }> | null = null;
const getElk = () => (elkPromise ??= import('elkjs/lib/elk.bundled.js').then((m) => new m.default()));

const ROOT_OPTIONS: Record<string, string> = {
  'elk.algorithm': 'layered',
  'elk.direction': 'DOWN',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.edgeRouting': 'ORTHOGONAL',
  // Nodes are supplied in flow order (see flowOrder); only true loop-backs are reversed.
  'elk.layered.cycleBreaking.strategy': 'MODEL_ORDER',
  // Straight vertical chains, parents centred over evenly spaced branches.
  'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
  'elk.layered.nodePlacement.bk.fixedAlignment': 'BALANCED',
  // Keep decision options in the order the author created them (left to right).
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.crossingMinimization.forceNodeModelOrder': 'true',
  'elk.spacing.nodeNode': '50',
  'elk.layered.spacing.nodeNodeBetweenLayers': '50',
  'elk.layered.spacing.edgeNodeBetweenLayers': '30',
  'elk.spacing.edgeNode': '24',
  'elk.spacing.edgeEdge': '20',
  'elk.spacing.componentComponent': '60',
  'elk.edgeLabels.placement': 'CENTER',
  'elk.spacing.edgeLabel': '4',
};

/** Labels sit on their line (ELK reserves room for them there, so they never overlap other labels). */
const LABEL_OPTIONS = { 'elk.edgeLabels.inline': 'true', 'elk.edgeLabels.placement': 'CENTER' };

const GROUP_PADDING = '[top=44,left=24,bottom=24,right=24]';
const EMPTY_GROUP = { w: 240, h: 120 };
/** Radius of the connection sockets (handles) drawn on node borders; see `handleCls` in nodes.tsx. */
export const SOCKET_RADIUS = 5;

export interface EdgeRoute {
  /** Rendered endpoints; differ from the edge's own when an endpoint is hidden inside a collapsed group. */
  source: string;
  target: string;
  points: { x: number; y: number }[];
  label?: { x: number; y: number; w: number; h: number };
  /** Both endpoints are hidden inside the same collapsed group, or the edge is drawn as part of a bundle. */
  hidden?: boolean;
  /**
   * Set on the one edge drawn for several connections that a collapsed group merges onto the same
   * visible source and target: the ids of every connection in the bundle (this one first).
   */
  bundle?: string[];
  /** Set on the other members of a bundle: the id of the edge that is drawn for them. */
  bundledInto?: string;
}

export interface LayoutResult {
  /** Position relative to the parent group (React Flow convention); w/h for every laid-out node. */
  nodes: Map<string, { x: number; y: number; w: number; h: number }>;
  /** Absolute edge routes. */
  edges: Map<string, EdgeRoute>;
}

const labelSize = (text: string) => ({ width: Math.ceil(text.length * 6.6) + 14, height: 20 });

export function leafSize(n: FlowNode) {
  if (n.type === 'group') return n.group?.collapsed ? COLLAPSED_GROUP : EMPTY_GROUP;
  return nodeSize(n);
}

/**
 * Rank of each node in "flow order": a topological order from Start (reverse DFS post-order) in which
 * a decision's options keep their authored left-to-right order. Edges to an earlier rank are loop-backs.
 */
export function flowOrder(graph: FlowGraph): Map<string, number> {
  const out = new Map<string, string[]>();
  for (const e of graph.edges) (out.get(e.source) ?? out.set(e.source, []).get(e.source)!).push(e.target);
  const visited = new Set<string>();
  const post: string[] = [];
  const visit = (id: string) => {
    visited.add(id);
    // Visit later options first so that, after reversal, earlier options come first.
    for (const t of [...(out.get(id) ?? [])].reverse()) if (!visited.has(t)) visit(t);
    post.push(id);
  };
  const roots = [...graph.nodes.filter((n) => n.type === 'start'), ...graph.nodes.filter((n) => n.type !== 'start')];
  // Each root's post-order is prepended so earlier roots (Start first) end up first after reversal.
  const chunks: string[][] = [];
  for (const n of roots) {
    if (visited.has(n.id)) continue;
    post.length = 0;
    visit(n.id);
    chunks.push([...post].reverse());
  }
  return new Map(chunks.flat().map((id, i) => [id, i]));
}

/**
 * Lays out the graph top-down. Every node has one input port (top centre) and one output port
 * (bottom centre) so chains line up vertically and branches fan out evenly beneath decisions.
 * Groups are compound nodes; collapsed groups are leaves and edges to their contents attach to the group.
 */
export async function computeLayout(graph: FlowGraph): Promise<LayoutResult> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const parentOf = (n: FlowNode) => (n.parentId && byId.get(n.parentId)?.type === 'group' ? n.parentId : undefined);
  const children = new Map<string | undefined, FlowNode[]>();
  for (const n of graph.nodes) {
    const p = parentOf(n);
    (children.get(p) ?? children.set(p, []).get(p)!).push(n);
  }

  // Order siblings by flow order; a group takes the earliest rank of its contents.
  const rank = flowOrder(graph);
  const groupRank = (n: FlowNode): number =>
    n.type === 'group' ? Math.min(Infinity, ...(children.get(n.id) ?? []).map(groupRank)) : rank.get(n.id) ?? Infinity;
  for (const list of children.values()) list.sort((a, b) => groupRank(a) - groupRank(b));

  /** The node an id is drawn as: itself, or its outermost collapsed ancestor group. */
  const visible = (id: string): string => {
    let rep = id;
    let cur = byId.get(id);
    let guard = 0;
    while (cur && guard++ < 50) {
      const p = parentOf(cur);
      if (!p) break;
      if (byId.get(p)!.group?.collapsed) rep = p;
      cur = byId.get(p);
    }
    return rep;
  };

  const elkById = new Map<string, ElkNode>();
  const build = (n: FlowNode): ElkNode => {
    const kids = children.get(n.id) ?? [];
    if (n.type === 'group' && !n.group?.collapsed && kids.length) {
      const g: ElkNode = { id: n.id, layoutOptions: { 'elk.padding': GROUP_PADDING }, children: kids.map(build), edges: [] };
      elkById.set(n.id, g);
      return g;
    }
    const { w, h } = leafSize(n);
    return {
      id: n.id,
      width: w,
      height: h,
      layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
      ports: [
        { id: `${n.id}__in`, x: w / 2, y: 0, width: 0, height: 0, layoutOptions: { 'elk.port.side': 'NORTH' } },
        { id: `${n.id}__out`, x: w / 2, y: h, width: 0, height: 0, layoutOptions: { 'elk.port.side': 'SOUTH' } },
      ],
    };
  };
  const root: ElkNode = { id: '__root', layoutOptions: ROOT_OPTIONS, children: (children.get(undefined) ?? []).map(build), edges: [] };

  const ancestors = (id: string): string[] => {
    const out: string[] = [];
    let p = parentOf(byId.get(id)!);
    while (p && out.length < 50) {
      out.push(p);
      p = parentOf(byId.get(p)!);
    }
    return out;
  };

  const routes = new Map<string, EdgeRoute>();
  const elkEdges = new Map<string, ElkExtendedEdge>();
  /** Visible "source>target" -> the edge drawn for connections re-targeted onto a collapsed group. */
  const bundleRep = new Map<string, string>();
  const orderedEdges = graph.edges
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (rank.get(a.e.source) ?? Infinity) - (rank.get(b.e.source) ?? Infinity) || a.i - b.i)
    .map((x) => x.e);
  for (const e of orderedEdges) {
    if (!byId.has(e.source) || !byId.has(e.target)) continue;
    const source = visible(e.source);
    const target = visible(e.target);
    if (source === target && source !== e.source) {
      routes.set(e.id, { source, target, points: [], hidden: true });
      continue;
    }
    // Connections that a collapsed group merges onto the same visible endpoints are drawn once.
    if (source !== e.source || target !== e.target) {
      const key = `${source}>${target}`;
      const rep = bundleRep.get(key);
      if (rep) {
        const r = routes.get(rep)!;
        r.bundle = [...(r.bundle ?? [rep]), e.id];
        routes.set(e.id, { source, target, points: [], hidden: true, bundledInto: rep });
        continue;
      }
      bundleRep.set(key, e.id);
    }
    const text = edgeLabel(e);
    const edge: ElkExtendedEdge = {
      id: e.id,
      sources: [`${source}__out`],
      targets: [`${target}__in`],
      ...(text ? { labels: [{ text, ...labelSize(text), layoutOptions: LABEL_OPTIONS }] } : {}),
    };
    // ELK reports coordinates relative to the edge's lowest common ancestor, so define it there.
    const targetAncestors = new Set(ancestors(target));
    const lca = ancestors(source).find((a) => targetAncestors.has(a));
    (elkById.get(lca ?? '')?.edges ?? root.edges!).push(edge);
    elkEdges.set(e.id, edge);
    routes.set(e.id, { source, target, points: [] });
  }

  // Bundle labels: the shared label, or "N paths". Reserve room for the runner's "<taken label> +N" too.
  const edgeById = new Map(graph.edges.map((e) => [e.id, e]));
  for (const [id, route] of routes) {
    if (!route.bundle) continue;
    const labels = route.bundle.map((m) => edgeLabel(edgeById.get(m)!));
    const same = labels.every((l) => l && l === labels[0]);
    const text = same ? labels[0]! : bundleLabel(labels.length);
    const widest = [text, ...labels.map((l) => `${l ?? bundleLabel(labels.length)} +${labels.length - 1}`)]
      .map((t) => labelSize(t))
      .reduce((a, b) => (b.width > a.width ? b : a));
    elkEdges.get(id)!.labels = [{ text, ...widest, layoutOptions: LABEL_OPTIONS }];
  }

  const result = await (await getElk()).layout(root);

  const nodes = new Map<string, { x: number; y: number; w: number; h: number }>();
  // Edge coordinates are relative to the container the edge is defined in.
  const collect = (n: ElkNode, ox: number, oy: number) => {
    for (const e of n.edges ?? []) {
      const route = routes.get(e.id);
      if (!route) continue;
      const pts: ElkPoint[] = [];
      for (const s of e.sections ?? []) {
        if (!pts.length) pts.push(s.startPoint);
        pts.push(...(s.bendPoints ?? []), s.endPoint);
      }
      route.points = pts.map((p) => ({ x: Math.round(p.x + ox), y: Math.round(p.y + oy) }));
      // End the arrow at the outer edge of the target's socket rather than its centre (on the node border).
      const last = route.points[route.points.length - 1];
      const prev = route.points[route.points.length - 2];
      if (last && prev && byId.get(route.target)?.type !== 'group' && prev.x === last.x && prev.y < last.y - SOCKET_RADIUS) last.y -= SOCKET_RADIUS;
      const l = e.labels?.[0];
      if (l) {
        const label = { x: (l.x ?? 0) + ox, y: (l.y ?? 0) + oy, w: l.width ?? 0, h: l.height ?? 0 };
        // ELK puts labels beside the line; centre them on the vertical segment they sit next to.
        const cy = label.y + label.h / 2;
        for (let i = 1; i < route.points.length; i++) {
          const a = route.points[i - 1];
          const b = route.points[i];
          if (a.x === b.x && cy >= Math.min(a.y, b.y) && cy <= Math.max(a.y, b.y)) {
            label.x = a.x - label.w / 2;
            break;
          }
        }
        route.label = label;
      }
    }
    for (const c of n.children ?? []) {
      nodes.set(c.id, { x: Math.round(c.x ?? 0), y: Math.round(c.y ?? 0), w: Math.round(c.width ?? 0), h: Math.round(c.height ?? 0) });
      if (!c.children?.length) absLeaves.push({ x: ox + (c.x ?? 0), y: oy + (c.y ?? 0), w: c.width ?? 0, h: c.height ?? 0 });
      collect(c, ox + (c.x ?? 0), oy + (c.y ?? 0));
    }
  };
  const absLeaves: Box[] = [];
  collect(result, 0, 0);
  uncrossConverging(routes, absLeaves);
  removeSmallJogs(routes, absLeaves);
  return { nodes, edges: routes };
}

type Box = { x: number; y: number; w: number; h: number };
type Pt = { x: number; y: number };
type Seg = [Pt, Pt];

const segments = (r: EdgeRoute): Seg[] => r.points.slice(1).map((b, i) => [r.points[i], b]);

/** Whether two orthogonal segments cross (or run along each other within 2px). */
function conflict([a, b]: Seg, [c, d]: Seg): boolean {
  const h1 = a.y === b.y;
  const h2 = c.y === d.y;
  if (h1 !== h2) {
    const [[h0, h1p], [v0, v1]] = h1 ? [[a, b], [c, d]] : [[c, d], [a, b]];
    const x = v0.x;
    const y = h0.y;
    return x > Math.min(h0.x, h1p.x) && x < Math.max(h0.x, h1p.x) && y > Math.min(v0.y, v1.y) && y < Math.max(v0.y, v1.y);
  }
  // Parallel: conflicting if (nearly) on the same line with overlapping extents.
  if (h1) return Math.abs(a.y - c.y) <= 2 && Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)) > 2;
  return Math.abs(a.x - c.x) <= 2 && Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)) > 2;
}

/** Whether a segment passes through a node (touching its border at the segment's own ends is fine). */
const hitsNode = ([a, b]: Seg, leaves: Box[]) => {
  const x1 = Math.min(a.x, b.x);
  const x2 = Math.max(a.x, b.x);
  const y1 = Math.min(a.y, b.y);
  const y2 = Math.max(a.y, b.y);
  return leaves.some((n) => x2 > n.x + 1 && x1 < n.x + n.w - 1 && y2 > n.y + 1 && y1 < n.y + n.h - 1);
};

/**
 * Lines converging on one node each come down their own "lane" (the last vertical run before they
 * merge). ELK keeps those lanes in model order, which can put the line arriving from the left in the
 * right-hand lane and make the two cross. Swap the lanes of such pairs when that removes crossings
 * and the moved lanes stay clear of nodes; labels on the lanes move with them.
 */
export function uncrossConverging(routes: Map<string, EdgeRoute>, leaves: Box[]) {
  const visible = [...routes.values()].filter((r) => !r.hidden && r.points.length >= 2);
  const byTarget = new Map<string, EdgeRoute[]>();
  for (const r of visible) (byTarget.get(r.target) ?? byTarget.set(r.target, []).get(r.target)!).push(r);
  const crossings = (subject: EdgeRoute[]) => {
    let n = 0;
    for (const r of subject)
      for (const o of visible) {
        if (o === r || (subject.includes(o) && subject.indexOf(o) < subject.indexOf(r))) continue;
        for (const s of segments(r)) for (const t of segments(o)) if (conflict(s, t)) n++;
      }
    return n;
  };
  /** Index k of the lane run p[k] -> p[k+1]: vertical, entered by a horizontal and left by a horizontal. */
  const lane = (r: EdgeRoute) => {
    const p = r.points;
    for (let k = p.length - 3; k >= 1; k--) {
      if (p[k].x === p[k + 1].x && p[k].y < p[k + 1].y && p[k - 1].y === p[k].y && p[k + 1].y === p[k + 2].y) return k;
    }
    return -1;
  };
  const moveLane = (r: EdgeRoute, k: number, x: number) => {
    const p = r.points;
    const from = p[k].x;
    if (r.label && Math.abs(r.label.x + r.label.w / 2 - from) < 1) {
      const cy = r.label.y + r.label.h / 2;
      if (cy >= p[k].y && cy <= p[k + 1].y) r.label.x += x - from;
    }
    p[k].x = x;
    p[k + 1].x = x;
  };

  for (const incoming of byTarget.values()) {
    if (incoming.length < 2) continue;
    for (let i = 0; i < incoming.length; i++)
      for (let j = i + 1; j < incoming.length; j++) {
        const [a, b] = [incoming[i], incoming[j]];
        const [ka, kb] = [lane(a), lane(b)];
        if (ka < 0 || kb < 0) continue;
        const [xa, xb] = [a.points[ka].x, b.points[kb].x];
        if (xa === xb) continue;
        const before = crossings([a, b]);
        if (before === 0) continue;
        moveLane(a, ka, xb);
        moveLane(b, kb, xa);
        const moved = [a.points.slice(ka - 1, ka + 3), b.points.slice(kb - 1, kb + 3)].flatMap((pts) => pts.slice(1).map((q, n) => [pts[n], q] as Seg));
        if (crossings([a, b]) < before && !moved.some((s) => hitsNode(s, leaves))) continue;
        // Not an improvement: put them back.
        moveLane(a, ka, xa);
        moveLane(b, kb, xb);
      }
  }
}

/** Horizontal jogs narrower than this between two vertical runs are straightened out. */
const MAX_JOG = 16;
/** Minimum gap kept between a straightened run and other lines. */
const LINE_CLEARANCE = 6;

/**
 * ELK sometimes leaves a tiny sideways step in an otherwise straight vertical line (typically where it
 * crosses a group boundary), which the rounded corners turn into an S-bend. Slide one of the two
 * vertical runs across to line up with the other, when that end isn't attached to a socket and the
 * moved run stays clear of nodes and other lines.
 */
function removeSmallJogs(routes: Map<string, EdgeRoute>, leaves: Box[]) {
  const visible = [...routes.values()].filter((r) => !r.hidden && r.points.length >= 4);
  const verticals = (except: EdgeRoute) =>
    visible.flatMap((r) => (r === except ? [] : r.points.slice(1).flatMap((b, i) => (r.points[i].x === b.x ? [{ x: b.x, y1: Math.min(r.points[i].y, b.y), y2: Math.max(r.points[i].y, b.y) }] : []))));
  const clear = (r: EdgeRoute, x: number, y1: number, y2: number) => {
    const lo = Math.min(y1, y2);
    const hi = Math.max(y1, y2);
    // Nodes: the run may only touch nodes at its own ends (sockets), so shrink by a pixel.
    if (leaves.some((b) => x > b.x && x < b.x + b.w && lo + 1 < b.y + b.h && hi - 1 > b.y)) return false;
    return !verticals(r).some((v) => Math.abs(v.x - x) < LINE_CLEARANCE && v.y1 < hi && v.y2 > lo);
  };

  for (const r of visible) {
    let changed = true;
    while (changed) {
      changed = false;
      const p = r.points;
      for (let i = 1; i + 2 < p.length; i++) {
        const [a, b, c, d] = [p[i - 1], p[i], p[i + 1], p[i + 2]];
        const jog = Math.abs(c.x - b.x);
        if (!(a.x === b.x && b.y === c.y && c.x === d.x && jog > 0 && jog < MAX_JOG)) continue;
        // Prefer moving the lower run onto the upper one; never move a run attached to a socket.
        const options: { run: [Pt, Pt]; to: number; endpoint: boolean }[] = [
          { run: [c, d], to: b.x, endpoint: i + 2 === p.length - 1 },
          { run: [a, b], to: c.x, endpoint: i - 1 === 0 },
        ];
        const pick = options.find((o) => !o.endpoint && clear(r, o.to, o.run[0].y, o.run[1].y));
        if (!pick) continue;
        const from = pick.run[0].x;
        if (r.label && Math.abs(r.label.x + r.label.w / 2 - from) < 1) {
          const cy = r.label.y + r.label.h / 2;
          if (cy >= Math.min(pick.run[0].y, pick.run[1].y) && cy <= Math.max(pick.run[0].y, pick.run[1].y)) r.label.x += pick.to - from;
        }
        pick.run[0].x = pick.to;
        pick.run[1].x = pick.to;
        // Drop the now zero-length jog and any collinear points.
        r.points = p.filter((q, k) => {
          const prev = p[k - 1];
          const next = p[k + 1];
          if (prev && q.x === prev.x && q.y === prev.y) return false;
          return !(prev && next && ((prev.x === q.x && q.x === next.x) || (prev.y === q.y && q.y === next.y)));
        });
        changed = true;
        break;
      }
    }
  }
}

/** Applies a layout's positions (and group sizes) to the graph, e.g. when switching to manual layout. */
export function applyLayout(graph: FlowGraph, layout: LayoutResult): FlowGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((n) => {
      const p = layout.nodes.get(n.id);
      if (!p) return n;
      const out: FlowNode = { ...n, position: { x: p.x, y: p.y } };
      if (n.type === 'group' && !n.group?.collapsed) out.size = { w: p.w, h: p.h };
      return out;
    }),
  };
}

export async function autoLayout(graph: FlowGraph): Promise<FlowGraph> {
  return applyLayout(graph, await computeLayout(graph));
}

export const isAutoLayout = (graph: Pick<FlowGraph, 'layout'>) => graph.layout?.mode !== 'manual';

/** Changes only when something that affects the auto-layout changes (not titles or content). */
export function layoutKey(graph: FlowGraph): string {
  // Leaf heights depend on titles, so a title edit that changes the line count re-runs the layout.
  const n = graph.nodes
    .map((x) => `${x.id}:${x.type}:${x.parentId ?? ''}:${x.group?.collapsed ? 1 : 0}:${x.type === 'group' ? '' : leafSize(x).h}`)
    .join('|');
  const e = graph.edges.map((x) => `${x.id}:${x.source}>${x.target}:${edgeLabel(x) ?? ''}`).join('|');
  return `${n}#${e}`;
}
