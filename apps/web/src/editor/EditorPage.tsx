import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  ConnectionLineType,
  type IsValidConnection,
} from '@xyflow/react';
import {
  AlertCircle,
  AlertTriangle,
  ChevronLeft,
  ClipboardList,
  Download,
  FileUp,
  Flag,
  FlaskConical,
  GitBranch,
  LayoutGrid,
  Link,
  Lock,
  Move,
  Wand2,
  Play,
  Redo2,
  Send,
  SquareDashed,
  StickyNote,
  Undo2,
  Workflow,
} from 'lucide-react';
import type { FlowEdge, FlowGraph, FlowNode, NodeType, ValidationIssue } from '@ways/schema';
import { hasErrors, isVisitable, validateGraph } from '@ways/engine';
import { ApiError, del, errorMessage, get, patch, post, put } from '../lib/api';
import { useSession } from '../lib/session';
import { cn } from '../lib/utils';
import { Badge, Button, ErrorBox, Modal, PageLoading, Tabs, Textarea, useToast } from '../components/ui';
import { ThemeToggle } from '../components/Layout';
import { nodeTypes } from '../flow/nodes';
import { edgeTypes } from '../flow/edges';
import { autoLayout } from '../flow/layout';
import { useAutoLayout } from '../flow/useAutoLayout';
import { useKeepInView } from '../flow/useKeepInView';
import { sortParentsFirst, withRoutes, type RFEdge, type RFNode } from '../flow/convert';
import { SEPARATOR_CLASS, useResizablePanel } from '../components/useResizablePanel';
import { absolute, useEditor } from './store';
import { EdgeInspector, NodeInspector } from './Inspector';
import { useSubflowInfos } from './SubflowInspector';
import { EdgeStylePanel, NodeStylePanel } from './StylePanel';

const PALETTE: { type: NodeType; label: string; icon: typeof Workflow; hint: string }[] = [
  { type: 'start', label: 'Start', icon: Play, hint: 'Entry point (one per flow)' },
  { type: 'step', label: 'Step', icon: Workflow, hint: 'Instructions and content' },
  { type: 'input', label: 'Input', icon: ClipboardList, hint: 'Ask the follower for information' },
  { type: 'decision', label: 'Decision', icon: GitBranch, hint: 'Branch manually or by rules' },
  { type: 'subflow', label: 'Sub-flow', icon: Link, hint: 'Run another Way, then continue' },
  { type: 'end', label: 'End', icon: Flag, hint: 'Finish with an outcome' },
  { type: 'group', label: 'Group', icon: SquareDashed, hint: 'Visual container (subgraph)' },
  { type: 'note', label: 'Note', icon: StickyNote, hint: 'Annotation for authors' },
];

type LockState = { mode: 'loading' } | { mode: 'editing' } | { mode: 'readonly'; reason: string; holder?: string; canTakeOver?: boolean };

function isTyping() {
  const el = document.activeElement as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
}

function Editor({ wayId }: { wayId: string }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { isAdmin } = useSession();
  const rf = useReactFlow<RFNode, RFEdge>();
  const way = useQuery({ queryKey: ['way', wayId], queryFn: () => get(`/ways/${wayId}`) });
  const draft = useQuery({ queryKey: ['draft', wayId], queryFn: () => get<{ graph: FlowGraph; state: string; updatedAt: string }>(`/ways/${wayId}/draft`), staleTime: Infinity, gcTime: 0 });

  const { nodes, edges, rev, savedRev, onNodesChange, onEdgesChange, onConnect, load, past, future, undo, redo, select, layoutMode, setLayoutMode } = useEditor();
  const [lock, setLock] = useState<LockState>({ mode: 'loading' });
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [showIssues, setShowIssues] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [mermaidOpen, setMermaidOpen] = useState(false);
  const clipboard = useRef<{ nodes: FlowNode[]; edges: FlowEdge[] } | null>(null);
  const editable = lock.mode === 'editing';
  const loaded = useRef(false);
  const auto = layoutMode === 'auto';
  const inspector = useResizablePanel({ storageKey: 'ways-editor-inspector', initial: 400, min: 300, reserve: 420, side: 'right' });
  const [inspectorTab, setInspectorTab] = useState<'props' | 'style'>('props');

  // Load draft once. Layout mode is a Way setting (applies to the published Way immediately), so it wins over the draft's.
  const serverMode = useRef<string | null>(null);
  useEffect(() => {
    if (draft.data && way.data && !loaded.current) {
      loaded.current = true;
      const mode = way.data.layoutMode ?? draft.data.graph.layout?.mode ?? 'auto';
      serverMode.current = mode;
      load({ ...draft.data.graph, layout: { ...(draft.data.graph.layout ?? {}), mode } });
      if (mode === 'manual') setTimeout(() => rf.fitView({ padding: 0.2, maxZoom: 1 }), 50);
    }
  }, [draft.data, way.data, load, rf]);

  // Save layout-mode changes (toggle, undo/redo) to the Way straight away — no review needed.
  useEffect(() => {
    if (!loaded.current || !editable || serverMode.current === null || layoutMode === serverMode.current) return;
    serverMode.current = layoutMode;
    patch(`/ways/${wayId}`, { layoutMode })
      .then(() => qc.invalidateQueries({ queryKey: ['way', wayId] }))
      .catch((e) => toast(`Couldn't save the layout mode: ${errorMessage(e)}`, 'error'));
  }, [layoutMode, editable, wayId, qc, toast]);

  const acquire = useCallback(
    async (force = false) => {
      try {
        if (force) await del(`/ways/${wayId}/draft/lock?force=1`);
        await post(`/ways/${wayId}/draft/lock`);
        setLock({ mode: 'editing' });
        if (force) {
          // Reload the latest saved draft after taking over.
          const d = await get<{ graph: FlowGraph }>(`/ways/${wayId}/draft`);
          load({ ...d.graph, layout: { ...(d.graph.layout ?? {}), mode: useEditor.getState().layoutMode } });
        }
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          const code = e.details?.code;
          setLock({
            mode: 'readonly',
            reason: code === 'in_review' ? 'This draft is in review and cannot be edited.' : e.message,
            holder: e.details?.userName,
            canTakeOver: code === 'locked' && isAdmin,
          });
        } else setLock({ mode: 'readonly', reason: errorMessage(e) });
      }
    },
    [wayId, isAdmin, load],
  );

  useEffect(() => {
    if (!draft.data) return;
    void acquire();
  }, [draft.data ? 1 : 0]); // eslint-disable-line react-hooks/exhaustive-deps

  // Heartbeat + release on leave
  useEffect(() => {
    if (!editable) return;
    const hb = setInterval(async () => {
      try {
        await post(`/ways/${wayId}/draft/heartbeat`);
      } catch (e) {
        setLock({ mode: 'readonly', reason: `You lost the edit lock: ${errorMessage(e)}` });
        toast('Editing lock lost — the editor is now read-only', 'error');
      }
    }, 30_000);
    const release = () => {
      void fetch(`/api/v1/ways/${wayId}/draft/lock`, {
        method: 'DELETE',
        keepalive: true,
        headers: { 'x-csrf-token': decodeURIComponent(document.cookie.match(/(?:^|;\s*)ways_csrf=([^;]+)/)?.[1] ?? '') },
      });
    };
    window.addEventListener('pagehide', release);
    return () => {
      clearInterval(hb);
      window.removeEventListener('pagehide', release);
      release();
    };
  }, [editable, wayId, toast]);

  // Autosave
  const save = useCallback(async () => {
    const s = useEditor.getState();
    if (s.rev === s.savedRev) return true;
    const target = s.rev;
    setSaveState('saving');
    try {
      await put(`/ways/${wayId}/draft`, { graph: s.graph() });
      useEditor.getState().markSaved(target);
      setSaveState('saved');
      qc.invalidateQueries({ queryKey: ['way', wayId] });
      return true;
    } catch (e) {
      setSaveState('error');
      if (e instanceof ApiError && e.status === 409) setLock({ mode: 'readonly', reason: e.message });
      else toast(`Save failed: ${errorMessage(e)}`, 'error');
      return false;
    }
  }, [wayId, qc, toast]);

  useEffect(() => {
    if (!editable || rev === savedRev) return;
    const t = setTimeout(() => void save(), 1200);
    return () => clearTimeout(t);
  }, [rev, savedRev, editable, save]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      const s = useEditor.getState();
      if (s.rev !== s.savedRev) {
        void save();
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [save]);

  // Pending Mermaid import from the Library import dialog
  useEffect(() => {
    if (!editable) return;
    const key = `ways-import-${wayId}`;
    const text = sessionStorage.getItem(key);
    if (!text) return;
    sessionStorage.removeItem(key);
    void importMermaidText(text);
  }, [editable]); // eslint-disable-line react-hooks/exhaustive-deps

  // Validation (sub-flow targets are checked against what their latest published versions offer)
  const graph = useMemo(() => useEditor.getState().graph(), [rev, nodes.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const subflows = useSubflowInfos(wayId, graph);
  const issues = useMemo(() => validateGraph(graph, { wayId, subflows: subflows.data }), [graph, wayId, subflows.data]);
  const issuesByNode = useMemo(() => {
    const m = new Map<string, ValidationIssue[]>();
    for (const i of issues) if (i.nodeId) (m.get(i.nodeId) ?? m.set(i.nodeId, []).get(i.nodeId)!).push(i);
    return m;
  }, [issues]);
  const errorCount = issues.filter((i) => i.level === 'error').length;
  const warnCount = issues.length - errorCount;

  const keepInView = useKeepInView();
  const toggleCollapse = useCallback(
    (id: string) => {
      const n = useEditor.getState().nodes.find((x) => x.id === id)?.data.node;
      if (!n) return;
      // In auto layout the chart re-flows; keep the toggled group where it was on screen.
      if (useEditor.getState().layoutMode === 'auto') keepInView.capture(id);
      useEditor.getState().updateNode(id, { group: { ...(n.group ?? {}), collapsed: !n.group?.collapsed } });
    },
    [keepInView],
  );

  // Auto layout: recomputed whenever the structure changes, then applied to node positions.
  const { layout } = useAutoLayout(loaded.current ? graph : null, auto);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const fittedOnce = useRef(false);
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!auto || !layout) return;
    useEditor.getState().applyLayout(layout);
    const focus = pendingFocus.current;
    if (!fittedOnce.current) {
      fittedOnce.current = true;
      setTimeout(() => rf.fitView({ padding: 0.2, maxZoom: 1 }), 50);
    } else if (focus && layout.nodes.has(focus)) {
      pendingFocus.current = null;
      setTimeout(() => {
        const n = rf.getInternalNode(focus);
        if (n) rf.setCenter(n.internals.positionAbsolute.x + 100, n.internals.positionAbsolute.y + 40, { zoom: Math.max(rf.getZoom(), 0.8), duration: 300 });
      }, 50);
    } else {
      keepInView.restore();
    }
  }, [layout, auto, rf, keepInView]);

  const renderNodes = useMemo(
    () =>
      nodes.map((n) => {
        const ni = issuesByNode.get(n.id);
        const issueLevel = ni?.some((i) => i.level === 'error') ? 'error' : ni?.length ? 'warning' : undefined;
        return { ...n, draggable: editable, connectable: editable, deletable: editable, data: { ...n.data, issueLevel, editable, autoLayout: auto, onToggleCollapse: toggleCollapse } } as RFNode;
      }),
    [nodes, issuesByNode, editable, auto, toggleCollapse],
  );
  const renderEdges = useMemo(() => (auto && layout ? withRoutes(edges, layout) : edges), [edges, auto, layout]);

  const selectedNode = nodes.find((n) => n.selected);
  const selectedEdge = !selectedNode ? edges.find((e) => e.selected) : undefined;

  const isValidConnection: IsValidConnection<RFEdge> = useCallback((c) => {
    const s = useEditor.getState().nodes.find((n) => n.id === c.source)?.data.node;
    const t = useEditor.getState().nodes.find((n) => n.id === c.target)?.data.node;
    if (!s || !t || !isVisitable(s) || !isVisitable(t)) return false;
    if (s.type === 'end' || t.type === 'start' || s.id === t.id) return false;
    return true;
  }, []);

  const handleConnect = useCallback(
    (c: Connection) => {
      const s = useEditor.getState();
      const src = s.nodes.find((n) => n.id === c.source)?.data.node;
      // Steps have a single "Next" — replace the existing outgoing connection.
      if (src && ['start', 'step', 'input'].includes(src.type)) {
        const existing = s.edges.filter((e) => e.source === c.source).map((e) => e.id);
        if (existing.length) s.deleteEdges(existing);
      }
      onConnect(c);
    },
    [onConnect],
  );

  // Reparent nodes into/out of groups when dropped
  const onNodeDragStop = useCallback(
    (_: unknown, dragged: RFNode) => {
      const s = useEditor.getState();
      const moving = s.nodes.filter((n) => n.selected || n.id === dragged.id);
      const groups = s.nodes.filter((n) => n.type === 'group' && !n.hidden && !n.data.node.group?.collapsed);
      let changed = false;
      const descendants = (id: string): Set<string> => {
        const out = new Set<string>([id]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const n of s.nodes) if (n.parentId && out.has(n.parentId) && !out.has(n.id)) (out.add(n.id), (grew = true));
        }
        return out;
      };
      const next = s.nodes.map((n) => {
        if (!moving.some((m) => m.id === n.id)) return n;
        if (moving.some((m) => m.id === n.parentId)) return n; // moved together with its parent
        const abs = absolute(s.nodes, n.id);
        const w = n.measured?.width ?? 200;
        const h = n.measured?.height ?? 60;
        const cx = abs.x + w / 2;
        const cy = abs.y + h / 2;
        const excluded = descendants(n.id);
        const target = groups
          .filter((g) => !excluded.has(g.id))
          .map((g) => ({ g, a: absolute(s.nodes, g.id), w: g.measured?.width ?? (g.width as number) ?? 300, h: g.measured?.height ?? (g.height as number) ?? 200 }))
          .filter(({ a, w: gw, h: gh }) => cx > a.x && cx < a.x + gw && cy > a.y && cy < a.y + gh)
          .sort((a, b) => a.w * a.h - b.w * b.h)[0];
        const parentId = target?.g.id;
        if (parentId === n.parentId) return n;
        changed = true;
        const pAbs = parentId ? target.a : { x: 0, y: 0 };
        const node = { ...n.data.node, parentId };
        return { ...n, parentId, position: { x: abs.x - pAbs.x, y: abs.y - pAbs.y }, data: { ...n.data, node } };
      });
      if (changed) {
        s.checkpoint();
        s.setNodes(sortParentsFirst(next));
      } else if (s.layoutMode === 'auto' && layoutRef.current) {
        // Not dropped into/out of a group: snap back to the computed layout (after React Flow's final drag update).
        const l = layoutRef.current;
        requestAnimationFrame(() => useEditor.getState().applyLayout(l));
      }
    },
    [],
  );

  const addAt = useCallback(
    (type: NodeType, screen?: { x: number; y: number }) => {
      if (type === 'start' && useEditor.getState().nodes.some((n) => n.data.node.type === 'start')) {
        toast('A flow can only have one Start node');
        return;
      }
      const pane = document.querySelector('.react-flow')?.getBoundingClientRect();
      const pt = screen ?? { x: (pane?.left ?? 0) + (pane?.width ?? 800) / 2, y: (pane?.top ?? 0) + (pane?.height ?? 600) / 2 };
      const pos = rf.screenToFlowPosition(pt);
      pendingFocus.current = useEditor.getState().addNode(type, { x: Math.round(pos.x - 100), y: Math.round(pos.y - 30) });
    },
    [rf, toast],
  );

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const type = e.dataTransfer.getData('application/ways-node') as NodeType;
    if (type) addAt(type, { x: e.clientX, y: e.clientY });
  };

  /** Manual mode: one-off tidy using the auto-layout rules. */
  const tidy = async () => {
    const s = useEditor.getState();
    try {
      s.setGraph(await autoLayout(s.graph()));
      setTimeout(() => rf.fitView({ padding: 0.2, maxZoom: 1, duration: 300 }), 50);
    } catch (e) {
      toast(`Layout failed: ${errorMessage(e)}`, 'error');
    }
  };

  async function importMermaidText(text: string) {
    const r = await post<{ graph: FlowGraph; warnings: string[] }>(`/ways/${wayId}/draft/import/mermaid`, { text });
    const s = useEditor.getState();
    s.setGraph(s.layoutMode === 'auto' ? r.graph : await autoLayout(r.graph));
    fittedOnce.current = false;
    if (s.layoutMode === 'manual') setTimeout(() => rf.fitView({ padding: 0.2, maxZoom: 1 }), 50);
    if (r.warnings.length) toast(`Imported with ${r.warnings.length} warning(s): ${r.warnings.slice(0, 3).join('; ')}`);
    else toast('Mermaid imported', 'success');
  }

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping()) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const s = useEditor.getState();
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey && editable) (e.preventDefault(), s.undo());
      else if (((k === 'z' && e.shiftKey) || k === 'y') && editable) (e.preventDefault(), s.redo());
      else if (k === 's') (e.preventDefault(), void save());
      else if (k === 'c') {
        const sel = s.nodes.filter((n) => n.selected);
        if (!sel.length) return;
        const ids = new Set(sel.map((n) => n.id));
        clipboard.current = { nodes: sel.map((n) => n.data.node), edges: s.edges.filter((ed) => ids.has(ed.source) && ids.has(ed.target)).map((ed) => ed.data!.edge) };
      } else if (k === 'v' && editable && clipboard.current) {
        e.preventDefault();
        const nodesToPaste = clipboard.current.nodes.filter((n) => n.type !== 'start');
        s.paste(nodesToPaste, clipboard.current.edges);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editable, save]);

  if (draft.isLoading || way.isLoading) return <PageLoading />;
  if (draft.error) return <div className="p-6"><ErrorBox error={draft.error} /></div>;

  const exit = async () => {
    if (editable) await save();
    nav(`/w/${wayId}`);
  };

  return (
    <div className="flex h-full flex-col">
      {/* Top bar */}
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-2 dark:border-slate-800 dark:bg-slate-900">
        <Button variant="ghost" size="icon" onClick={exit} aria-label="Back to Way">
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold">{way.data?.title}</div>
          <div className="text-[11px] text-slate-500">
            Draft{way.data?.latestVersion ? ` · based on v${way.data.latestVersion}` : ''} ·{' '}
            {!editable ? 'read-only' : saveState === 'saving' ? 'Saving…' : saveState === 'error' ? <span className="text-red-500">Save failed</span> : rev !== savedRev ? 'Unsaved changes' : 'All changes saved'}
          </div>
        </div>
        <div className="mx-2 h-6 w-px bg-slate-200 dark:bg-slate-700" />
        <Button variant="ghost" size="icon" disabled={!editable || !past.length} onClick={undo} title="Undo (Ctrl+Z)" aria-label="Undo">
          <Undo2 className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" disabled={!editable || !future.length} onClick={redo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
          <Redo2 className="h-4 w-4" />
        </Button>
        <div className="flex items-center rounded-md border border-slate-200 p-0.5 dark:border-slate-700" role="radiogroup" aria-label="Layout">
          {(['auto', 'manual'] as const).map((m) => (
            <button
              key={m}
              role="radio"
              aria-checked={layoutMode === m}
              disabled={!editable}
              onClick={() => setLayoutMode(m)}
              title={m === 'auto' ? 'Arrange the flowchart automatically' : 'Position nodes by hand'}
              className={cn(
                'flex items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-xs font-medium disabled:opacity-50',
                layoutMode === m ? 'bg-accent text-accent-fg' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
              )}
            >
              {m === 'auto' ? <LayoutGrid className="h-3.5 w-3.5" /> : <Move className="h-3.5 w-3.5" />}
              <span className="hidden lg:inline">{m === 'auto' ? 'Auto layout' : 'Manual'}</span>
            </button>
          ))}
        </div>
        {!auto && (
          <Button variant="ghost" size="sm" disabled={!editable} onClick={tidy} title="Arrange once using the auto-layout rules">
            <Wand2 className="h-4 w-4" /> <span className="hidden lg:inline">Tidy up</span>
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => setMermaidOpen(true)} title="Mermaid import/export">
          <FileUp className="h-4 w-4" /> <span className="hidden lg:inline">Mermaid</span>
        </Button>
        <div className="ml-auto flex items-center gap-1.5">
          <button
            onClick={() => setShowIssues((s) => !s)}
            className={cn('flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium', errorCount ? 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300' : warnCount ? 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300' : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300')}
          >
            {errorCount ? <AlertCircle className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
            {errorCount} errors · {warnCount} warnings
          </button>
          <ThemeToggle />
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              if (editable) await save();
              nav(`/w/${wayId}/preview`);
            }}
          >
            <FlaskConical className="h-4 w-4" /> Preview
          </Button>
          <Button size="sm" disabled={!editable} onClick={async () => (await save()) && setSubmitOpen(true)}>
            <Send className="h-4 w-4" /> {isAdmin ? 'Publish' : 'Submit for review'}
          </Button>
        </div>
      </div>

      {lock.mode === 'readonly' && (
        <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
          <Lock className="h-4 w-4" /> {lock.reason} You are viewing read-only.
          {lock.canTakeOver && (
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => confirm(`Take over editing from ${lock.holder}? Their unsaved changes may be lost.`) && acquire(true)}>
              Take over
            </Button>
          )}
          {!lock.canTakeOver && lock.holder && (
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => acquire()}>
              Try again
            </Button>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* Palette */}
        <div className="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-slate-200 bg-white py-2 dark:border-slate-800 dark:bg-slate-900">
          {PALETTE.map((p) => (
            <button
              key={p.type}
              disabled={!editable}
              draggable={editable}
              onDragStart={(e) => {
                e.dataTransfer.setData('application/ways-node', p.type);
                e.dataTransfer.effectAllowed = 'move';
              }}
              onClick={() => addAt(p.type)}
              title={`${p.label} — ${p.hint}`}
              aria-label={`Add ${p.label}`}
              className="flex w-12 flex-col items-center gap-0.5 rounded-md py-1.5 text-[10px] text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <p.icon className="h-5 w-5" />
              {p.label}
            </button>
          ))}
        </div>

        {/* Canvas */}
        <div className="relative min-w-0 flex-1" onDragOver={(e) => (e.preventDefault(), (e.dataTransfer.dropEffect = 'move'))} onDrop={onDrop}>
          <ReactFlow<RFNode, RFEdge>
            nodes={renderNodes}
            edges={renderEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={editable ? onNodesChange : (ch) => onNodesChange(ch.filter((c) => c.type === 'select' || c.type === 'dimensions'))}
            onEdgesChange={editable ? onEdgesChange : (ch) => onEdgesChange(ch.filter((c) => c.type === 'select'))}
            onConnect={handleConnect}
            isValidConnection={isValidConnection}
            onNodeDragStop={onNodeDragStop}
            onPaneClick={() => select(null)}
            nodesDraggable={editable}
            nodesConnectable={editable}
            deleteKeyCode={editable ? ['Delete', 'Backspace'] : null}
            snapToGrid={!auto}
            snapGrid={[10, 10]}
            minZoom={0.15}
            defaultEdgeOptions={{ type: 'routed' }}
            connectionLineType={ConnectionLineType.SmoothStep}
            proOptions={{ hideAttribution: true }}
            multiSelectionKeyCode={['Shift', 'Meta', 'Control']}
          >
            <Background gap={20} size={1} className="!bg-slate-50 dark:!bg-slate-950" />
            <Controls />
            <MiniMap pannable zoomable className="hidden md:block" nodeStrokeWidth={2} />
          </ReactFlow>
          {!nodes.length && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-slate-400">Drag a Start node from the palette to begin</div>}
          {showIssues && (
            <div className="absolute bottom-3 left-3 z-10 max-h-[50%] w-96 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2 shadow-xl dark:border-slate-700 dark:bg-slate-900">
              <div className="mb-1 px-1 text-xs font-semibold uppercase text-slate-500">Validation</div>
              {!issues.length && <p className="p-2 text-sm text-emerald-600">No problems found — ready to submit.</p>}
              {issues.map((i, k) => (
                <button
                  key={k}
                  className="flex w-full gap-2 rounded px-2 py-1 text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-800"
                  onClick={() => {
                    if (i.nodeId) {
                      select(i.nodeId);
                      const n = rf.getInternalNode(i.nodeId);
                      if (n) rf.setCenter(n.internals.positionAbsolute.x + 100, n.internals.positionAbsolute.y + 30, { zoom: 1, duration: 300 });
                    } else if (i.edgeId) select(null, i.edgeId);
                  }}
                >
                  {i.level === 'error' ? <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-500" /> : <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />}
                  {i.message}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Inspector */}
        <div className={SEPARATOR_CLASS} aria-label="Resize properties panel" {...inspector.separatorProps} />
        <aside className="shrink-0 overflow-y-auto bg-white p-4 dark:bg-slate-900" style={{ width: inspector.width }} aria-label="Properties">
          {selectedNode || selectedEdge ? (
            <>
              <div className="sticky -top-4 z-20 -mx-4 -mt-4 mb-4 bg-white px-4 pt-2 dark:bg-slate-900">
                <Tabs
                  value={inspectorTab}
                  onChange={setInspectorTab}
                  tabs={[
                    { value: 'props', label: 'Properties' },
                    { value: 'style', label: 'Style' },
                  ]}
                />
              </div>
              {inspectorTab === 'style' ? (
                selectedNode ? (
                  <NodeStylePanel key={selectedNode.id} node={selectedNode.data.node} editable={editable} />
                ) : (
                  <EdgeStylePanel key={selectedEdge!.id} edge={selectedEdge!.data!.edge} editable={editable} />
                )
              ) : selectedNode ? (
                <NodeInspector key={selectedNode.id} node={selectedNode.data.node} wayId={wayId} editable={editable} issues={issues.filter((i) => i.nodeId === selectedNode.id)} />
              ) : (
                <EdgeInspector key={selectedEdge!.id} edge={selectedEdge!.data!.edge} editable={editable} issues={issues.filter((i) => i.edgeId === selectedEdge!.id)} />
              )}
            </>
          ) : (
            <div className="space-y-3 text-sm text-slate-500">
              <h3 className="font-semibold text-slate-800 dark:text-slate-200">Building a Way</h3>
              <ul className="list-inside list-disc space-y-1">
                <li>Click or drag items from the palette onto the canvas.</li>
                <li>Connect steps by dragging from the bottom handle to another step.</li>
                <li>Select a step to edit its title and content here.</li>
                <li>Decisions branch by follower choice or by rules on earlier inputs.</li>
                <li>Drop steps onto a Group to put them inside it.</li>
                <li>
                  Shortcuts: <kbd>Ctrl+Z</kbd> undo, <kbd>Ctrl+C/V</kbd> copy/paste, <kbd>Del</kbd> delete.
                </li>
              </ul>
            </div>
          )}
        </aside>
      </div>

      <SubmitDialog open={submitOpen} onClose={() => setSubmitOpen(false)} wayId={wayId} issues={issues} />
      <MermaidDialog open={mermaidOpen} onClose={() => setMermaidOpen(false)} wayId={wayId} editable={editable} onImport={importMermaidText} beforeExport={save} />
    </div>
  );
}

function SubmitDialog({ open, onClose, wayId, issues }: { open: boolean; onClose: () => void; wayId: string; issues: ValidationIssue[] }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  // Admins publish straight away; they can still ask for a review.
  const { isAdmin } = useSession();
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<'direct' | 'review' | null>(null);
  const blocked = hasErrors(issues);
  const warnings = issues.filter((i) => i.level === 'warning');
  const submit = async (direct: boolean) => {
    setBusy(direct ? 'direct' : 'review');
    setError(null);
    try {
      const r = await post<{ version?: number | null }>(`/ways/${wayId}/reviews`, { note, direct });
      await qc.invalidateQueries();
      toast(direct ? `Published as v${r.version}` : 'Submitted for review', 'success');
      nav(`/w/${wayId}`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isAdmin ? 'Publish' : 'Submit for review'}
      footer={
        isAdmin ? (
          <>
            <Button variant="ghost" onClick={() => submit(false)} loading={busy === 'review'} disabled={blocked || !!busy}>
              Submit for review instead
            </Button>
            <Button onClick={() => submit(true)} loading={busy === 'direct'} disabled={blocked || !!busy}>
              <Send className="h-4 w-4" /> Publish now
            </Button>
          </>
        ) : (
          <Button onClick={() => submit(false)} loading={!!busy} disabled={blocked}>
            <Send className="h-4 w-4" /> Submit
          </Button>
        )
      }
    >
      {blocked ? (
        <div className="mb-3 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
          Fix {issues.filter((i) => i.level === 'error').length} error(s) before {isAdmin ? 'publishing' : 'submitting'}. Open the validation panel to see them.
        </div>
      ) : isAdmin ? (
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
          As an admin you can publish this draft as a new version straight away — no review needed. New runs use it immediately; runs in progress stay on their version.
        </p>
      ) : (
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
          The draft will be locked while an approver reviews it. Once approved it is published as a new version. <Badge color="blue">Followers keep using the current version until then</Badge>
        </p>
      )}
      {warnings.length > 0 && (
        <details className="mb-3 text-sm">
          <summary className="cursor-pointer text-amber-700 dark:text-amber-400">{warnings.length} warning(s)</summary>
          <ul className="mt-1 list-inside list-disc text-xs text-slate-600 dark:text-slate-300">
            {warnings.map((w, i) => (
              <li key={i}>{w.message}</li>
            ))}
          </ul>
        </details>
      )}
      <Textarea placeholder={isAdmin ? 'What changed? (optional, kept with the version)' : 'What changed? (optional, shown to the reviewer)'} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="mt-2">
        <ErrorBox error={error} />
      </div>
    </Modal>
  );
}

function MermaidDialog({
  open,
  onClose,
  wayId,
  editable,
  onImport,
  beforeExport,
}: {
  open: boolean;
  onClose: () => void;
  wayId: string;
  editable: boolean;
  onImport: (text: string) => Promise<void>;
  beforeExport: () => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [exported, setExported] = useState('');
  useEffect(() => {
    if (!open) return;
    setError(null);
    void (async () => {
      await beforeExport();
      setExported(await get<string>(`/ways/${wayId}/export/mermaid?source=draft`));
    })();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal open={open} onClose={onClose} title="Mermaid" wide>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <h3 className="mb-1 text-sm font-semibold">Export</h3>
          <Textarea readOnly className="h-64 font-mono text-xs" value={exported} />
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(exported)}>
              Copy
            </Button>
            <a href={`/api/v1/ways/${wayId}/export/mermaid?source=draft`}>
              <Button size="sm" variant="outline">
                <Download className="h-4 w-4" /> Download .mmd
              </Button>
            </a>
          </div>
        </div>
        <div>
          <h3 className="mb-1 text-sm font-semibold">Import (replaces the current draft)</h3>
          <Textarea className="h-64 font-mono text-xs" placeholder={'flowchart TD\n  A([Start]) --> B{Plugged in?}\n  B -->|Yes| C[Restart]\n  B -->|No| D[Plug it in]'} value={text} onChange={(e) => setText(e.target.value)} disabled={!editable} />
          <div className="mt-2 flex items-center gap-2">
            <Button
              size="sm"
              disabled={!editable || !text.trim()}
              loading={busy}
              onClick={async () => {
                if (!confirm('Replace the current draft with the imported flowchart? You can undo this.')) return;
                setBusy(true);
                try {
                  await onImport(text);
                  onClose();
                } catch (e) {
                  setError(e);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Import
            </Button>
            <input
              type="file"
              accept=".mmd,.mermaid,.txt,.md"
              className="text-xs"
              disabled={!editable}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) setText(await f.text());
              }}
            />
          </div>
          <ErrorBox error={error} />
        </div>
      </div>
    </Modal>
  );
}

export function EditorPage() {
  const { wayId } = useParams();
  return (
    <ReactFlowProvider>
      <Editor key={wayId} wayId={wayId!} />
    </ReactFlowProvider>
  );
}
