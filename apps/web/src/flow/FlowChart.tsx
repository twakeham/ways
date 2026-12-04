import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Background, Controls, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow, useStore } from '@xyflow/react';
import type { FlowEdge, FlowGraph, FlowNode } from '@ways/schema';
import { toRFEdges, toRFNodes, withLayout, withRoutes, type RFEdge, type RFNode, type WayNodeData } from './convert';
import { nodeTypes } from './nodes';
import { edgeTypes } from './edges';
import { isAutoLayout } from './layout';
import { useAutoLayout } from './useAutoLayout';
import { useKeepInView } from './useKeepInView';
import { PageLoading } from '../components/ui';

/** Zoom used when centring the focused (current/previewed) node. */
export const FOCUS_ZOOM = 1.25;
const FOCUS_DURATION = 400;

interface Props {
  graph: FlowGraph;
  nodeExtra?: (n: FlowNode) => Partial<WayNodeData>;
  edgeExtra?: (e: FlowEdge) => Partial<RFEdge>;
  onNodeClick?: (node: FlowNode) => void;
  focusNodeId?: string | null;
  showNotes?: boolean;
  minimap?: boolean;
  className?: string;
}

function Chart({ graph, nodeExtra, edgeExtra, onNodeClick, focusNodeId, showNotes = true, minimap }: Props) {
  const rf = useReactFlow();
  // Centring needs only the zoom controller and the focused node's measured size (not every node).
  const focusReady = useStore((s) => {
    if (!s.panZoom || !focusNodeId) return false;
    let n = s.nodeLookup.get(focusNodeId);
    while (n?.hidden && n.parentId) n = s.nodeLookup.get(n.parentId);
    return !!n?.measured.width;
  });
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const userMoved = useRef(false);
  const keepInView = useKeepInView();

  // Expand the group(s) containing the focused step so it is visible; other groups keep their state.
  useEffect(() => {
    if (!focusNodeId) return;
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const open: Record<string, boolean> = {};
    let p = byId.get(focusNodeId)?.parentId;
    for (let guard = 0; p && guard < 50; guard++) {
      open[p] = false;
      p = byId.get(p)?.parentId;
    }
    setCollapsed((c) => {
      const isCollapsed = (id: string) => c[id] ?? byId.get(id)?.group?.collapsed ?? false;
      return Object.keys(open).some(isCollapsed) ? { ...c, ...open } : c;
    });
  }, [focusNodeId, graph]);

  const view = useMemo<FlowGraph>(
    () => ({
      ...graph,
      nodes: graph.nodes
        .filter((n) => showNotes || n.type !== 'note')
        .map((n) => (n.type === 'group' && collapsed[n.id] !== undefined ? { ...n, group: { ...(n.group ?? { collapsed: false }), collapsed: collapsed[n.id] } } : n)),
    }),
    [graph, showNotes, collapsed],
  );
  const auto = isAutoLayout(graph);
  const { layout } = useAutoLayout(view, auto);

  const nodes = useMemo(() => {
    const rfNodes = toRFNodes(view, (n) => ({
      ...(nodeExtra?.(n) ?? {}),
      autoLayout: auto,
      onToggleCollapse: (id: string) => {
        // Treat a toggle as the user taking control of the view: keep the group in place, don't re-centre.
        userMoved.current = true;
        keepInView.capture(id);
        setCollapsed((c) => ({ ...c, [id]: !(c[id] ?? graph.nodes.find((x) => x.id === id)?.group?.collapsed ?? false) }));
      },
    })).map((n) => ({ ...n, draggable: false, connectable: false, selectable: !!onNodeClick }));
    return layout ? withLayout(rfNodes, layout) : rfNodes;
  }, [view, graph, nodeExtra, onNodeClick, layout, auto, keepInView]);
  const edges = useMemo(() => {
    const rfEdges = toRFEdges(view, edgeExtra);
    return layout ? withRoutes(rfEdges, layout) : rfEdges;
  }, [view, edgeExtra, layout]);

  // After a group toggle re-lays out the chart, put the group back where it was on screen.
  useEffect(() => {
    if (layout) keepInView.restore();
  }, [layout, keepInView]);

  // Follow the focused node: centre it at a fixed zoom whenever it changes. If the user pans/zooms the
  // chart themselves, leave their view alone until the focus moves to another node.
  const containerRef = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<string | null>(null);
  const centreOnFocus = useCallback(
    (duration: number) => {
      if (!focusNodeId) return;
      // A node inside a collapsed group is drawn as that group.
      let id: string | undefined = focusNodeId;
      let internal = rf.getInternalNode(id);
      while (internal?.hidden && internal.parentId) {
        id = internal.parentId;
        internal = rf.getInternalNode(id);
      }
      if (!internal || internal.hidden) return;
      const pos = internal.internals.positionAbsolute;
      const w = internal.measured.width ?? internal.width ?? 200;
      const h = internal.measured.height ?? internal.height ?? 60;
      void rf.setCenter(pos.x + w / 2, pos.y + h / 2, { zoom: FOCUS_ZOOM, duration });
    },
    [focusNodeId, rf],
  );

  useEffect(() => {
    if (!focusReady || !focusNodeId) return;
    const first = lastFocus.current === null;
    const changed = lastFocus.current !== focusNodeId;
    lastFocus.current = focusNodeId;
    if (changed) userMoved.current = false;
    else if (userMoved.current) return; // only the layout changed (e.g. a group toggled)
    centreOnFocus(first ? 0 : FOCUS_DURATION);
  }, [focusNodeId, focusReady, layout, centreOnFocus]);

  const ready = !(auto && !layout);
  // Keep the node centred when the chart pane is resized (e.g. dragging the divider).
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !focusNodeId) return;
    const ro = new ResizeObserver(() => {
      if (!userMoved.current && lastFocus.current) centreOnFocus(0);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [focusNodeId, centreOnFocus, ready]);

  const markUserMoved = () => {
    userMoved.current = true;
  };

  if (!ready) return <PageLoading />;

  return (
    <div ref={containerRef} className="h-full w-full">
      <ReactFlow<RFNode, RFEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView={!focusNodeId}
        fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
        minZoom={0.2}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={!!onNodeClick}
        onNodeClick={(_, n) => onNodeClick?.(n.data.node)}
        // Programmatic moves have no source event; wheel/drag/pinch do. (onMove, not onMoveStart: a plain click starts a move without moving.)
        onMove={(event) => {
          if (event) markUserMoved();
        }}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={20} size={1} className="!bg-slate-50 dark:!bg-slate-950" />
        <Controls showInteractive={false} onZoomIn={markUserMoved} onZoomOut={markUserMoved} onFitView={markUserMoved} />
        {minimap && <MiniMap pannable zoomable className="hidden md:block" />}
      </ReactFlow>
    </div>
  );
}

export function FlowChart(props: Props) {
  return (
    <div className={props.className ?? 'h-full w-full'}>
      <ReactFlowProvider>
        <Chart {...props} />
      </ReactFlowProvider>
    </div>
  );
}
