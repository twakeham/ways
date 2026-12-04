import { describe, expect, it } from 'vitest';
import type { FlowEdge, FlowGraph, FlowNode } from '@ways/schema';
import { computeLayout, layoutKey, SOCKET_RADIUS, uncrossConverging, type EdgeRoute, type LayoutResult } from './layout';
import { MIN_HEIGHT, nodeSize } from './nodeSize';
import { toRFEdges, withRoutes } from './convert';

const node = (id: string, type: FlowNode['type'] = 'step', extra: Partial<FlowNode> = {}): FlowNode => ({ id, type, title: id, position: { x: 0, y: 0 }, ...extra });
const edge = (source: string, target: string, label?: string): FlowEdge => ({ id: `${source}-${target}`, source, target, ...(label ? { label } : {}) });
const graph = (nodes: FlowNode[], edges: FlowEdge[]): FlowGraph => ({ schemaVersion: 1, nodes, edges });

/** Absolute box of a node (layout positions are relative to the parent group). */
function abs(g: FlowGraph, l: LayoutResult, id: string) {
  let { x, y } = l.nodes.get(id)!;
  const { w, h } = l.nodes.get(id)!;
  let p = g.nodes.find((n) => n.id === id)?.parentId;
  while (p) {
    x += l.nodes.get(p)!.x;
    y += l.nodes.get(p)!.y;
    p = g.nodes.find((n) => n.id === p)?.parentId;
  }
  return { x, y, w, h, cx: x + w / 2 };
}

describe('computeLayout', () => {
  it('stacks a linear chain directly beneath each other, centred', async () => {
    const g = graph([node('s', 'start'), node('a'), node('b', 'input'), node('e', 'end')], [edge('s', 'a'), edge('a', 'b'), edge('b', 'e')]);
    const l = await computeLayout(g);
    const boxes = ['s', 'a', 'b', 'e'].map((id) => abs(g, l, id));
    expect(new Set(boxes.map((b) => b.cx)).size).toBe(1);
    for (let i = 1; i < boxes.length; i++) expect(boxes[i].y).toBeGreaterThan(boxes[i - 1].y + boxes[i - 1].h);
    // Edges are straight vertical lines.
    for (const r of l.edges.values()) expect(new Set(r.points.map((p) => p.x)).size).toBe(1);
  });

  it('spaces decision branches evenly, centred under the decision, in option order', async () => {
    const g = graph(
      [node('s', 'start'), node('d', 'decision'), node('x'), node('y'), node('z'), node('e', 'end')],
      [edge('s', 'd'), edge('d', 'x', 'One'), edge('d', 'y', 'Two'), edge('d', 'z', 'Three'), edge('x', 'e'), edge('y', 'e'), edge('z', 'e')],
    );
    const l = await computeLayout(g);
    const [x, y, z, d] = ['x', 'y', 'z', 'd'].map((id) => abs(g, l, id));
    expect(x.cx).toBeLessThan(y.cx);
    expect(y.cx).toBeLessThan(z.cx);
    expect(Math.abs(y.cx - x.cx - (z.cx - y.cx))).toBeLessThanOrEqual(1);
    expect(Math.abs(d.cx - y.cx)).toBeLessThanOrEqual(1);
    expect(x.y).toBe(y.y);
    expect(l.edges.get('d-x')!.label).toBeDefined();
  });

  it('routes edges in absolute coordinates from bottom-centre to top-centre, including inside groups', async () => {
    const g = graph(
      [node('s', 'start'), node('grp', 'group', { group: { collapsed: false } }), node('a', 'step', { parentId: 'grp' }), node('b', 'decision', { parentId: 'grp' }), node('e', 'end'), node('f', 'end')],
      [edge('s', 'a'), edge('a', 'b'), edge('b', 'e', 'Yes'), edge('b', 'f', 'No')],
    );
    const l = await computeLayout(g);
    for (const [from, to] of [
      ['s', 'a'],
      ['a', 'b'],
      ['b', 'e'],
    ] as const) {
      const pts = l.edges.get(`${from}-${to}`)!.points;
      const f = abs(g, l, from);
      const t = abs(g, l, to);
      expect(pts[0]).toEqual({ x: Math.round(f.cx), y: Math.round(f.y + f.h) });
      // Arrow tip stops at the outer edge of the target's socket.
      expect(pts[pts.length - 1]).toEqual({ x: Math.round(t.cx), y: Math.round(t.y) - SOCKET_RADIUS });
    }
    // Labels sit between the decision and its targets.
    const b = abs(g, l, 'b');
    const label = l.edges.get('b-e')!.label!;
    expect(label.y).toBeGreaterThan(b.y + b.h - 1);
    expect(label.y).toBeLessThan(abs(g, l, 'e').y);
    const grp = abs(g, l, 'grp');
    const a = abs(g, l, 'a');
    expect(a.x).toBeGreaterThan(grp.x);
    expect(a.y + a.h).toBeLessThan(grp.y + grp.h);
  });

  it('keeps Start at the top and option order when the flow loops back', async () => {
    const g = graph(
      [node('grp', 'group', { group: { collapsed: false } }), node('z', 'step', { parentId: 'grp' }), node('s', 'start'), node('a'), node('d', 'decision'), node('x'), node('y'), node('k', 'decision'), node('e', 'end')],
      [edge('s', 'a'), edge('a', 'd'), edge('d', 'x', 'One'), edge('d', 'y', 'Two'), edge('d', 'z', 'Three'), edge('x', 'k'), edge('y', 'k'), edge('z', 'k'), edge('k', 'e', 'Yes'), edge('k', 'a', 'No')],
    );
    const l = await computeLayout(g);
    const ys = ['s', 'a', 'd', 'x', 'k', 'e'].map((id) => abs(g, l, id).y);
    expect([...ys].sort((p, q) => p - q)).toEqual(ys);
    const [x, y, z] = ['x', 'y', 'z'].map((id) => abs(g, l, id).cx);
    expect(x).toBeLessThan(y);
    expect(y).toBeLessThan(z);
  });

  it('attaches edges to a collapsed group and hides edges inside it', async () => {
    const g = graph(
      [node('s', 'start'), node('grp', 'group', { group: { collapsed: true } }), node('a', 'step', { parentId: 'grp' }), node('b', 'step', { parentId: 'grp' }), node('e', 'end')],
      [edge('s', 'a'), edge('a', 'b'), edge('b', 'e')],
    );
    const l = await computeLayout(g);
    expect(l.edges.get('s-a')).toMatchObject({ source: 's', target: 'grp' });
    expect(l.edges.get('b-e')).toMatchObject({ source: 'grp', target: 'e' });
    expect(l.edges.get('a-b')!.hidden).toBe(true);
    expect(l.nodes.has('a')).toBe(false);
  });

  it('grows nodes vertically to fit long titles and keeps the chain from overlapping', async () => {
    const long = 'Escalate to the Senior Team Leader Waste or the Waste Management Coordinator';
    const g = graph(
      [node('s', 'start'), node('a', 'step', { title: 'Short' }), node('b', 'step', { title: long }), node('d', 'decision', { title: long }), node('e', 'end', { title: long, end: { outcome: 'Escalated' } })],
      [edge('s', 'a'), edge('a', 'b'), edge('b', 'd'), edge('d', 'e')],
    );
    const l = await computeLayout(g);
    const [a, b, d, e] = ['a', 'b', 'd', 'e'].map((id) => abs(g, l, id));
    expect(a.h).toBe(MIN_HEIGHT.step);
    expect(b.h).toBeGreaterThan(MIN_HEIGHT.step);
    expect(d.h).toBeGreaterThan(MIN_HEIGHT.decision);
    expect(e.h).toBeGreaterThan(MIN_HEIGHT.end);
    expect(b.h).toBe(nodeSize(g.nodes[2]).h);
    expect(d.y).toBeGreaterThan(b.y + b.h);
    expect(e.y).toBeGreaterThan(d.y + d.h);
  });

  it('re-runs layout when a title change alters a node height', () => {
    const g = graph([node('s', 'start'), node('a')], [edge('s', 'a')]);
    const renamed = { ...g, nodes: [g.nodes[0], { ...g.nodes[1], title: 'b' }] };
    const grown = { ...g, nodes: [g.nodes[0], { ...g.nodes[1], title: 'A much longer title that has to wrap over several lines of the box' }] };
    expect(layoutKey(renamed)).toBe(layoutKey(g));
    expect(layoutKey(grown)).not.toBe(layoutKey(g));
  });

  it('keeps decision options in authored order whether a group is collapsed or expanded', async () => {
    // The first option leads into a large group; expanded, ELK used to move it to the end of the row.
    const build = (collapsed: boolean) =>
      graph(
        [
          node('s', 'start'),
          node('d', 'decision', { decision: { mode: 'manual' } }),
          node('grp', 'group', { group: { collapsed } }),
          node('g1', 'step', { parentId: 'grp' }),
          node('g2', 'decision', { parentId: 'grp', decision: { mode: 'manual' } }),
          node('g3', 'step', { parentId: 'grp' }),
          node('g4', 'step', { parentId: 'grp' }),
          node('x', 'end'),
          node('y', 'end'),
          node('z', 'end'),
          node('after', 'end'),
        ],
        [edge('s', 'd'), edge('d', 'g1', 'First'), edge('d', 'x', 'Second'), edge('d', 'y', 'Third'), edge('d', 'z', 'Fourth'), edge('g1', 'g2'), edge('g2', 'g3', 'A'), edge('g2', 'g4', 'B'), edge('g3', 'after'), edge('g4', 'after')],
      );
    for (const collapsed of [true, false]) {
      const g = build(collapsed);
      const l = await computeLayout(g);
      const xs = [collapsed ? 'grp' : 'g1', 'x', 'y', 'z'].map((id) => abs(g, l, id).cx);
      expect(xs).toEqual([...xs].sort((a, b) => a - b));
    }
  });

  it('never overlaps connection labels or leaves small sideways jogs in lines', async () => {
    // Two check decisions inside a group each send a "Yes" to one step and a "No" to one end.
    const g = graph(
      [
        node('s', 'start'),
        node('grp', 'group', { group: { collapsed: false } }),
        node('route', 'decision', { parentId: 'grp' }),
        node('ca', 'step', { parentId: 'grp' }),
        node('a', 'decision', { parentId: 'grp' }),
        node('cb', 'step', { parentId: 'grp' }),
        node('b', 'decision', { parentId: 'grp' }),
        node('grp2', 'group', { group: { collapsed: false } }),
        node('yes', 'step', { parentId: 'grp2' }),
        node('no', 'end'),
        node('e', 'end'),
      ],
      [
        edge('s', 'route'),
        edge('route', 'yes', 'Residential'),
        edge('route', 'ca', 'Non-residential'),
        edge('route', 'cb', 'Apartment / business'),
        edge('ca', 'a'),
        edge('cb', 'b'),
        edge('a', 'yes', 'Yes'),
        edge('a', 'no', 'No or unclear'),
        edge('b', 'yes', 'Yes'),
        edge('b', 'no', 'No'),
        edge('yes', 'e'),
      ],
    );
    const l = await computeLayout(g);
    const labels = [...l.edges.values()].flatMap((r) => (r.label ? [r.label] : []));
    expect(labels.length).toBe(7);
    for (let i = 0; i < labels.length; i++)
      for (let j = i + 1; j < labels.length; j++) {
        const [p, q] = [labels[i], labels[j]];
        expect(p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h).toBe(false);
      }
    // A short horizontal step between two vertical runs renders as an S-bend.
    for (const r of l.edges.values()) {
      const p = r.points;
      for (let i = 1; i + 2 < p.length; i++) {
        const small = p[i - 1].x === p[i].x && p[i].y === p[i + 1].y && p[i + 1].x === p[i + 2].x && Math.abs(p[i + 1].x - p[i].x) < 16;
        expect(small).toBe(false);
      }
    }
  });
  it('swaps the lanes of converging lines that would otherwise cross', () => {
    // "left" arrives from x=0 but drops down the right lane (x=200); "right" comes from x=300 into the
    // left lane (x=100), so their approaches cross. Both then merge at y=200 into the socket at (150, 230).
    const route = (from: number, lane: number, approachY: number, label: string): EdgeRoute => ({
      source: label,
      target: 't',
      points: [
        { x: from, y: 0 },
        { x: from, y: approachY },
        { x: lane, y: approachY },
        { x: lane, y: 200 },
        { x: 150, y: 200 },
        { x: 150, y: 230 },
      ],
      label: { x: lane - 20, y: 150, w: 40, h: 20 },
    });
    const left = route(0, 200, 120, 'left');
    const right = route(300, 100, 110, 'right');
    uncrossConverging(new Map([['l', left], ['r', right]]), []);
    expect(left.points[3].x).toBe(100);
    expect(right.points[3].x).toBe(200);
    // Labels move with their lanes.
    expect(left.label!.x + left.label!.w / 2).toBe(100);
    expect(right.label!.x + right.label!.w / 2).toBe(200);
  });

  it('leaves converging lanes alone when swapping would run through a node', () => {
    const left: EdgeRoute = { source: 'a', target: 't', points: [{ x: 0, y: 0 }, { x: 0, y: 120 }, { x: 200, y: 120 }, { x: 200, y: 200 }, { x: 150, y: 200 }, { x: 150, y: 230 }] };
    const right: EdgeRoute = { source: 'b', target: 't', points: [{ x: 300, y: 0 }, { x: 300, y: 110 }, { x: 100, y: 110 }, { x: 100, y: 200 }, { x: 150, y: 200 }, { x: 150, y: 230 }] };
    uncrossConverging(new Map([['l', left], ['r', right]]), [{ x: 80, y: 130, w: 40, h: 40 }]);
    expect(left.points[3].x).toBe(200);
    expect(right.points[3].x).toBe(100);
  });
  describe('collapsed group bundling', () => {
    // A decision inside a collapsed group with three options: two lead to x, one to y.
    const bundledGraph = () =>
      graph(
        [
          node('s', 'start'),
          node('grp', 'group', { group: { collapsed: true } }),
          node('d', 'decision', { parentId: 'grp', decision: { mode: 'manual' } }),
          node('x'),
          node('y'),
          node('e', 'end'),
        ],
        [edge('s', 'd'), edge('d', 'x', 'Residential'), edge('d', 'x', 'Yes'), edge('d', 'y', 'No'), edge('x', 'e'), edge('y', 'e')].map((e, i) => ({ ...e, id: `e${i}` })),
      );

    it('draws connections merged onto the same endpoints as one edge', async () => {
      const l = await computeLayout(bundledGraph());
      expect(l.edges.get('e1')).toMatchObject({ source: 'grp', target: 'x', bundle: ['e1', 'e2'] });
      expect(l.edges.get('e1')!.hidden).toBeFalsy();
      expect(l.edges.get('e2')).toMatchObject({ hidden: true, bundledInto: 'e1' });
      // A single connection to another target is not bundled.
      expect(l.edges.get('e3')!.bundle).toBeUndefined();
      expect(l.edges.get('e3')!.hidden).toBeFalsy();
    });

    it('labels a bundle with its count, or with the taken path in the runner', async () => {
      const g = bundledGraph();
      const l = await computeLayout(g);
      const plain = withRoutes(toRFEdges(g), l).find((e) => e.id === 'e1')!;
      expect(plain).toMatchObject({ label: '2 paths', selectable: false, data: { bundleTitle: 'Residential · Yes' } });

      const taken = withRoutes(toRFEdges(g, (e) => (e.id === 'e2' ? { data: { edge: e, emphasis: 'taken' } } : {})), l).find((e) => e.id === 'e1')!;
      expect(taken).toMatchObject({ label: 'Yes +1', data: { emphasis: 'taken' } });
    });
  });
});
