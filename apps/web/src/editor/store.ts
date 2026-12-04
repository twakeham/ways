import { create } from 'zustand';
import { applyEdgeChanges, applyNodeChanges, type Connection, type EdgeChange, type NodeChange } from '@xyflow/react';
import type { FlowEdge, FlowGraph, FlowNode, LayoutMode, NodeType } from '@ways/schema';
import { COLLAPSED_GROUP, DEFAULT_SIZES, edgeLabel, fromRF, sortParentsFirst, toRFEdge, toRFNodes, withLayout, type RFEdge, type RFNode } from '../flow/convert';
import type { LayoutResult } from '../flow/layout';
import { uid } from '../lib/utils';

interface Snapshot {
  nodes: RFNode[];
  edges: RFEdge[];
  layoutMode: LayoutMode;
}

interface EditorState {
  nodes: RFNode[];
  edges: RFEdge[];
  layoutMode: LayoutMode;
  past: Snapshot[];
  future: Snapshot[];
  /** Increments on every graph mutation; drives autosave and validation. */
  rev: number;
  savedRev: number;
  lastCheckpoint: { key: string; at: number } | null;
  load: (graph: FlowGraph) => void;
  graph: () => FlowGraph;
  checkpoint: (coalesceKey?: string) => void;
  onNodesChange: (changes: NodeChange<RFNode>[]) => void;
  onEdgesChange: (changes: EdgeChange<RFEdge>[]) => void;
  onConnect: (c: Connection) => string | null;
  addNode: (type: NodeType, position: { x: number; y: number }) => string;
  updateNode: (id: string, patch: Partial<FlowNode>, coalesceKey?: string) => void;
  updateEdge: (id: string, patch: Partial<FlowEdge>, coalesceKey?: string) => void;
  deleteNodes: (ids: string[]) => void;
  deleteEdges: (ids: string[]) => void;
  setGraph: (graph: FlowGraph) => void;
  setNodes: (nodes: RFNode[]) => void;
  setLayoutMode: (mode: LayoutMode) => void;
  /** Positions nodes from a computed auto-layout. Not an edit: no undo entry, no save. */
  applyLayout: (layout: LayoutResult) => void;
  paste: (nodes: FlowNode[], edges: FlowEdge[]) => void;
  select: (nodeId: string | null, edgeId?: string | null) => void;
  undo: () => void;
  redo: () => void;
  markSaved: (rev: number) => void;
}

const MAX_HISTORY = 100;

const strip = (s: Snapshot): Snapshot => ({
  nodes: s.nodes.map((n) => ({ ...n, selected: false })),
  edges: s.edges.map((e) => ({ ...e, selected: false })),
  layoutMode: s.layoutMode,
});

function newNode(type: NodeType, position: { x: number; y: number }): FlowNode {
  const id = uid(`${type}_`);
  const base: FlowNode = { id, type, title: '', position };
  switch (type) {
    case 'start':
      return { ...base, title: 'Start', content: { type: 'doc', content: [{ type: 'paragraph' }] } };
    case 'end':
      return { ...base, title: 'Done', end: { outcome: 'Completed' } };
    case 'step':
      return { ...base, title: 'New step', content: { type: 'doc', content: [{ type: 'paragraph' }] } };
    case 'input':
      return {
        ...base,
        title: 'Enter details',
        content: { type: 'doc', content: [{ type: 'inputField', attrs: { key: '', label: '', type: 'text', required: true, options: [] } }] },
      };
    case 'decision':
      return { ...base, title: 'Decision?', decision: { mode: 'manual' } };
    case 'group':
      return { ...base, title: 'Group', group: { collapsed: false }, size: DEFAULT_SIZES.group };
    case 'note':
      return { ...base, title: 'Note' };
    default:
      return { ...base, title: 'Sub-flow', subflow: { wayId: '', inputs: [], outputs: [] } };
  }
}

/** Absolute position of a node (sum of parent offsets). */
function absolute(nodes: RFNode[], id: string): { x: number; y: number } {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let n = byId.get(id);
  let x = 0;
  let y = 0;
  let guard = 0;
  while (n && guard++ < 50) {
    x += n.position.x;
    y += n.position.y;
    n = n.parentId ? byId.get(n.parentId) : undefined;
  }
  return { x, y };
}

export const useEditor = create<EditorState>((set, get) => ({
  nodes: [],
  edges: [],
  layoutMode: 'auto',
  past: [],
  future: [],
  rev: 0,
  savedRev: 0,
  lastCheckpoint: null,

  load: (graph) =>
    set({
      nodes: toRFNodes(graph),
      edges: graph.edges.map((e) => toRFEdge(e)),
      layoutMode: graph.layout?.mode ?? 'auto',
      past: [],
      future: [],
      rev: 0,
      savedRev: 0,
      lastCheckpoint: null,
    }),

  graph: () => fromRF(get().nodes, get().edges, get().layoutMode),

  checkpoint: (key) => {
    const { lastCheckpoint, nodes, edges, layoutMode, past } = get();
    const now = Date.now();
    if (key && lastCheckpoint?.key === key && now - lastCheckpoint.at < 1500) {
      set({ lastCheckpoint: { key, at: now } });
      return;
    }
    set({ past: [...past.slice(-MAX_HISTORY + 1), strip({ nodes, edges, layoutMode })], future: [], lastCheckpoint: key ? { key, at: now } : null });
  },

  onNodesChange: (changes) => {
    const removals = changes.filter((c) => c.type === 'remove').map((c) => (c as { id: string }).id);
    const rest = changes.filter((c) => c.type !== 'remove');
    if (removals.length) get().deleteNodes(removals);
    if (!rest.length) return;
    // Only real moves/resizes count as edits; clicks also emit (no-op) drag events.
    // In auto layout, dragging is only used to drop nodes into groups, so moves are not edits.
    const manual = get().layoutMode === 'manual';
    const current = new Map(get().nodes.map((n) => [n.id, n]));
    const moved =
      manual &&
      rest.some((c) => {
        if (c.type !== 'position' || !c.position) return false;
        const p = current.get(c.id)?.position;
        return !p || Math.abs(p.x - c.position.x) > 0.5 || Math.abs(p.y - c.position.y) > 0.5;
      });
    const resized = manual && rest.some((c) => c.type === 'dimensions' && c.resizing !== undefined);
    const meaningful = moved || resized || rest.some((c) => c.type === 'add' || c.type === 'replace');
    if (moved) get().checkpoint('drag');
    if (resized) get().checkpoint('resize');
    set((s) => ({ nodes: applyNodeChanges(rest, s.nodes), rev: meaningful ? s.rev + 1 : s.rev }));
  },

  onEdgesChange: (changes) => {
    const removals = changes.filter((c) => c.type === 'remove').map((c) => (c as { id: string }).id);
    const rest = changes.filter((c) => c.type !== 'remove');
    if (removals.length) get().deleteEdges(removals);
    if (rest.length) set((s) => ({ edges: applyEdgeChanges(rest, s.edges) }));
  },

  onConnect: (c) => {
    if (!c.source || !c.target) return null;
    const { nodes, edges } = get();
    if (edges.some((e) => e.source === c.source && e.target === c.target)) return null;
    const src = nodes.find((n) => n.id === c.source)?.data.node;
    if (!src) return null;
    get().checkpoint();
    const out = edges.filter((e) => e.source === c.source);
    const edge: FlowEdge = { id: uid('e_'), source: c.source, target: c.target };
    if (src.type === 'decision') {
      if (src.decision?.mode === 'automatic') {
        if (!out.some((e) => e.data?.edge.isDefault)) edge.isDefault = true;
        else edge.condition = '';
      } else {
        edge.label = out.length === 0 ? 'Yes' : out.length === 1 ? 'No' : `Option ${out.length + 1}`;
      }
    }
    set((s) => ({
      edges: [...s.edges.map((e) => ({ ...e, selected: false })), { ...toRFEdge(edge), selected: true }],
      nodes: s.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)),
      rev: s.rev + 1,
    }));
    return edge.id;
  },

  addNode: (type, position) => {
    get().checkpoint();
    const node = newNode(type, position);
    const byId = new Map(get().nodes.map((n) => [n.id, n.data.node]));
    const [rf] = toRFNodes({ schemaVersion: 1, nodes: [...byId.values(), node], edges: [] }).filter((n) => n.id === node.id);
    set((s) => ({
      nodes: sortParentsFirst([...s.nodes.map((n) => ({ ...n, selected: false })), { ...rf, selected: true }]),
      edges: s.edges.map((e) => ({ ...e, selected: false })),
      rev: s.rev + 1,
    }));
    return node.id;
  },

  updateNode: (id, patch, key) => {
    const existing = get().nodes.find((n) => n.id === id)?.data.node as Record<string, unknown> | undefined;
    if (!existing || Object.entries(patch).every(([k, v]) => JSON.stringify(existing[k]) === JSON.stringify(v))) return;
    get().checkpoint(key ? `${key}:${id}` : undefined);
    set((s) => ({
      nodes: s.nodes.map((n) => {
        if (n.id !== id) return n;
        const node = { ...n.data.node, ...patch };
        const next: RFNode = { ...n, data: { ...n.data, node } };
        if (node.type === 'group') {
          const size = node.group?.collapsed ? COLLAPSED_GROUP : node.size ?? DEFAULT_SIZES.group;
          Object.assign(next, { width: size.w, height: size.h, style: { ...n.style, width: size.w, height: size.h } });
        }
        return next;
      }),
      rev: s.rev + 1,
    }));
    // Collapsing a group hides its descendants.
    if (patch.group) {
      const nodes = get().nodes;
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const hidden = (n: RFNode): boolean => {
        let p = n.parentId ? byId.get(n.parentId) : undefined;
        while (p) {
          if (p.data.node.group?.collapsed) return true;
          p = p.parentId ? byId.get(p.parentId) : undefined;
        }
        return false;
      };
      set({ nodes: nodes.map((n) => ({ ...n, hidden: hidden(n) })) });
    }
  },

  updateEdge: (id, patch, key) => {
    const existing = get().edges.find((e) => e.id === id)?.data?.edge as Record<string, unknown> | undefined;
    if (!existing || Object.entries(patch).every(([k, v]) => JSON.stringify(existing[k]) === JSON.stringify(v))) return;
    get().checkpoint(key ? `${key}:${id}` : undefined);
    set((s) => ({
      edges: s.edges.map((e) => {
        if (e.id !== id) return e;
        const edge = { ...e.data!.edge, ...patch };
        for (const k of Object.keys(edge) as (keyof FlowEdge)[]) if (edge[k] === undefined) delete edge[k];
        const fresh = toRFEdge(edge);
        return { ...e, label: fresh.label, style: fresh.style, data: { edge } };
      }),
      rev: s.rev + 1,
    }));
  },

  deleteNodes: (ids) => {
    if (!ids.length) return;
    get().checkpoint();
    const remove = new Set(ids);
    set((s) => {
      // Children of deleted groups move up to the group's parent, keeping their on-screen position.
      const nodes = s.nodes
        .filter((n) => !remove.has(n.id))
        .map((n) => {
          if (!n.parentId || !remove.has(n.parentId)) return n;
          let parentId: string | undefined = n.parentId;
          while (parentId && remove.has(parentId)) parentId = s.nodes.find((x) => x.id === parentId)?.parentId;
          const abs = absolute(s.nodes, n.id);
          const pAbs = parentId ? absolute(s.nodes, parentId) : { x: 0, y: 0 };
          const node = { ...n.data.node, parentId };
          return { ...n, parentId, hidden: false, position: { x: abs.x - pAbs.x, y: abs.y - pAbs.y }, data: { ...n.data, node } };
        });
      return { nodes: sortParentsFirst(nodes), edges: s.edges.filter((e) => !remove.has(e.source) && !remove.has(e.target)), rev: s.rev + 1 };
    });
  },

  deleteEdges: (ids) => {
    if (!ids.length) return;
    get().checkpoint();
    const remove = new Set(ids);
    set((s) => ({ edges: s.edges.filter((e) => !remove.has(e.id)), rev: s.rev + 1 }));
  },

  setGraph: (graph) => {
    get().checkpoint();
    set((s) => ({ nodes: toRFNodes(graph), edges: graph.edges.map((e) => toRFEdge(e)), rev: s.rev + 1 }));
  },

  setNodes: (nodes) => set((s) => ({ nodes: sortParentsFirst(nodes), rev: s.rev + 1 })),

  paste: (nodes, edges) => {
    get().checkpoint();
    const idMap = new Map(nodes.map((n) => [n.id, uid(`${n.type}_`)]));
    const existing = new Set(get().nodes.map((n) => n.id));
    const clones: FlowNode[] = nodes.map((n) => {
      const parentId = n.parentId && (idMap.has(n.parentId) || existing.has(n.parentId)) ? idMap.get(n.parentId) ?? n.parentId : undefined;
      // Re-key checklist items so ids stay unique within the graph.
      const content = n.content ? JSON.parse(JSON.stringify(n.content).replace(/"id":"(c_[a-z0-9]+)"/g, () => `"id":"${uid('c_')}"`)) : undefined;
      return {
        ...n,
        id: idMap.get(n.id)!,
        parentId,
        content,
        position: parentId && idMap.has(n.parentId!) ? n.position : { x: n.position.x + 40, y: n.position.y + 40 },
      };
    });
    const newEdges: FlowEdge[] = edges.filter((e) => idMap.has(e.source) && idMap.has(e.target)).map((e) => ({ ...e, id: uid('e_'), source: idMap.get(e.source)!, target: idMap.get(e.target)! }));
    const all = [...get().nodes.map((n) => n.data.node), ...clones];
    const newIds = new Set(idMap.values());
    const rf = toRFNodes({ schemaVersion: 1, nodes: all, edges: [] }).filter((n) => newIds.has(n.id));
    set((s) => ({
      nodes: sortParentsFirst([...s.nodes.map((n) => ({ ...n, selected: false })), ...rf.map((n) => ({ ...n, selected: true }))]),
      edges: [...s.edges, ...newEdges.map((e) => toRFEdge(e))],
      rev: s.rev + 1,
    }));
  },

  select: (nodeId, edgeId = null) =>
    set((s) => ({
      nodes: s.nodes.map((n) => (n.selected !== (n.id === nodeId) ? { ...n, selected: n.id === nodeId } : n)),
      edges: s.edges.map((e) => (e.selected !== (e.id === edgeId) ? { ...e, selected: e.id === edgeId } : e)),
    })),

  undo: () => {
    const { past, nodes, edges, layoutMode, future } = get();
    const prev = past[past.length - 1];
    if (!prev) return;
    set((s) => ({
      past: past.slice(0, -1),
      future: [strip({ nodes, edges, layoutMode }), ...future],
      nodes: prev.nodes,
      edges: prev.edges,
      layoutMode: prev.layoutMode,
      rev: s.rev + 1,
      lastCheckpoint: null,
    }));
  },

  redo: () => {
    const { past, nodes, edges, layoutMode, future } = get();
    const next = future[0];
    if (!next) return;
    set((s) => ({
      future: future.slice(1),
      past: [...past, strip({ nodes, edges, layoutMode })],
      nodes: next.nodes,
      edges: next.edges,
      layoutMode: next.layoutMode,
      rev: s.rev + 1,
      lastCheckpoint: null,
    }));
  },

  setLayoutMode: (mode) => {
    if (get().layoutMode === mode) return;
    get().checkpoint();
    set((s) => ({ layoutMode: mode, rev: s.rev + 1 }));
  },

  applyLayout: (layout) => set((s) => ({ nodes: withLayout(s.nodes, layout) })),

  markSaved: (rev) => set({ savedRev: rev }),
}));

export { absolute };
