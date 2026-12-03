import { useEffect, useMemo, useState } from 'react';
import { Background, Controls, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow, useNodesInitialized } from '@xyflow/react';
import type { FlowEdge, FlowGraph, FlowNode } from '@ways/schema';
import { toRFEdges, toRFNodes, withLayout, withRoutes, type RFEdge, type RFNode, type WayNodeData } from './convert';
import { nodeTypes } from './nodes';
import { edgeTypes } from './edges';
import { isAutoLayout } from './layout';
import { useAutoLayout } from './useAutoLayout';
import { PageLoading } from '../components/ui';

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
  const initialized = useNodesInitialized();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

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
      onToggleCollapse: (id: string) => setCollapsed((c) => ({ ...c, [id]: !(c[id] ?? graph.nodes.find((x) => x.id === id)?.group?.collapsed ?? false) })),
    })).map((n) => ({ ...n, draggable: false, connectable: false, selectable: !!onNodeClick }));
    return layout ? withLayout(rfNodes, layout) : rfNodes;
  }, [view, graph, nodeExtra, onNodeClick, layout, auto]);
  const edges = useMemo(() => {
    const rfEdges = toRFEdges(view, edgeExtra);
    return layout ? withRoutes(rfEdges, layout) : rfEdges;
  }, [view, edgeExtra, layout]);

  useEffect(() => {
    if (!initialized || !focusNodeId) return;
    const internal = rf.getInternalNode(focusNodeId);
    if (!internal || internal.hidden) return;
    const pos = internal.internals.positionAbsolute;
    const w = internal.measured.width ?? 200;
    const h = internal.measured.height ?? 60;
    rf.setCenter(pos.x + w / 2, pos.y + h / 2, { zoom: Math.max(rf.getZoom(), 0.9), duration: 400 });
  }, [focusNodeId, initialized, rf, layout]);

  if (auto && !layout) return <PageLoading />;

  return (
    <ReactFlow<RFNode, RFEdge>
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      fitView
      fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
      minZoom={0.2}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={!!onNodeClick}
      onNodeClick={(_, n) => onNodeClick?.(n.data.node)}
      proOptions={{ hideAttribution: true }}
    >
      <Background gap={20} size={1} className="!bg-slate-50 dark:!bg-slate-950" />
      <Controls showInteractive={false} />
      {minimap && <MiniMap pannable zoomable className="hidden md:block" />}
    </ReactFlow>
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
