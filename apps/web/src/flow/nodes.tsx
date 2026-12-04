import { memo, type CSSProperties, type ReactNode } from 'react';
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { FlowNode } from '@ways/schema';
import { cn } from '../lib/utils';
import type { RFNode, WayNodeData } from './convert';
import { boxStyle, DASH, DEFAULT_ICON_COLOR, hasColors, nodeIcon } from './styles';
import { boxPadding, nodeSize, showOutcome } from './nodeSize';

function statusCls(d: WayNodeData) {
  const custom = hasColors(d.node.style);
  switch (d.status) {
    case 'current':
      return 'ring-4 ring-accent/60 border-accent shadow-lg';
    case 'visited':
      // Keep author colours; show "visited" as a ring instead.
      return custom ? 'ring-2 ring-accent/70' : 'border-accent bg-accent/10 dark:bg-accent/20';
    case 'unvisited':
      return 'opacity-55';
    case 'previewing':
      return 'ring-2 ring-dashed ring-offset-2 ring-sky-500 border-sky-500';
    default:
      return '';
  }
}

function diffCls(d: WayNodeData) {
  switch (d.diff) {
    case 'added':
      return '!border-emerald-500 !bg-emerald-50 dark:!bg-emerald-950 border-2';
    case 'removed':
      return '!border-red-500 !bg-red-50 dark:!bg-red-950 border-2 border-dashed line-through opacity-80';
    case 'changed':
      return '!border-amber-500 !bg-amber-50 dark:!bg-amber-950 border-2';
    default:
      return '';
  }
}

/** Author colours, unless review diff colouring takes precedence. */
const customStyle = (d: WayNodeData): CSSProperties | undefined => (d.diff && d.diff !== 'unchanged' ? undefined : boxStyle(d.node.style));

const SHAPE_CLS = { rounded: 'rounded-lg', square: 'rounded-none', pill: 'rounded-full' } as const;

const handleCls = '!h-2.5 !w-2.5 !border-2 !border-white !bg-slate-400 dark:!border-slate-900';

function IssueDot({ level }: { level?: 'error' | 'warning' }) {
  if (!level) return null;
  return <span className={cn('absolute -right-1.5 -top-1.5 h-3 w-3 rounded-full border-2 border-white dark:border-slate-900', level === 'error' ? 'bg-red-500' : 'bg-amber-400')} />;
}

function NodeIcon({ node, className }: { node: FlowNode; className?: string }) {
  const Icon = nodeIcon(node);
  if (!Icon) return null;
  // A custom text colour tints the icon too; otherwise use the type's accent.
  const color = node.style?.text ? '' : DEFAULT_ICON_COLOR[node.type] ?? 'text-slate-400';
  return <Icon className={cn('h-4 w-4 shrink-0', color, className)} aria-hidden />;
}

function Box({
  data,
  selected,
  defaultShape,
  className,
  children,
  handles = 'both',
}: {
  data: WayNodeData;
  selected?: boolean;
  defaultShape: keyof typeof SHAPE_CLS;
  className?: string;
  children?: ReactNode;
  handles?: 'both' | 'in' | 'out';
}) {
  const shape = data.node.style?.shape ?? defaultShape;
  const { h } = nodeSize(data.node);
  const pad = boxPadding(data.node);
  return (
    <div
      className={cn(
        'relative flex w-[200px] items-center gap-2 overflow-visible border border-slate-300 bg-white py-1.5 text-sm shadow-sm transition-shadow dark:border-slate-600 dark:bg-slate-800',
        SHAPE_CLS[shape],
        selected && 'ring-2 ring-accent',
        statusCls(data),
        diffCls(data),
        className,
      )}
      style={{ height: h, paddingLeft: pad.left, paddingRight: pad.right, ...customStyle(data) }}
    >
      {(handles === 'both' || handles === 'in') && <Handle type="target" position={Position.Top} className={handleCls} isConnectable={!!data.editable} />}
      <NodeIcon node={data.node} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className={cn('break-words leading-tight', data.node.style?.bold ? 'font-bold' : 'font-medium')}>
          {data.node.title || <em className="opacity-60">Untitled</em>}
        </span>
        {children}
      </div>
      {(handles === 'both' || handles === 'out') && <Handle type="source" position={Position.Bottom} className={handleCls} isConnectable={!!data.editable} />}
      <IssueDot level={data.issueLevel} />
    </div>
  );
}

const defaultBorder = (d: WayNodeData, cls: string) => (d.node.style?.border ? '' : cls);

export const StartNode = memo(({ data, selected }: NodeProps<RFNode>) => (
  <Box data={data} selected={selected} handles="out" defaultShape="pill" className={defaultBorder(data, 'border-emerald-400 dark:border-emerald-600')} />
));

export const EndNode = memo(({ data, selected }: NodeProps<RFNode>) => (
  <Box data={data} selected={selected} handles="in" defaultShape="pill" className={defaultBorder(data, 'border-rose-400 dark:border-rose-600')}>
    {showOutcome(data.node) && <span className="mt-0.5 truncate text-[10px] leading-tight opacity-70">{data.node.end!.outcome}</span>}
  </Box>
));

export const StepNode = memo(({ data, selected }: NodeProps<RFNode>) => <Box data={data} selected={selected} defaultShape="rounded" />);

export const InputNode = memo(({ data, selected }: NodeProps<RFNode>) => (
  <Box data={data} selected={selected} defaultShape="rounded">
    {/* Accent stripe drawn inside the box (not as a thicker left border) so the sockets stay centred. */}
    <span className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]" aria-hidden>
      <span className={cn('absolute inset-y-0 left-0 w-1', data.node.style?.border ? '' : 'bg-sky-400')} style={data.node.style?.border ? { backgroundColor: data.node.style.border } : undefined} />
    </span>
  </Box>
));

export const SubflowNode = memo(({ data, selected }: NodeProps<RFNode>) => (
  <Box data={data} selected={selected} defaultShape="rounded" className="border-x-4 border-double" />
));

export const DecisionNode = memo(({ data, selected }: NodeProps<RFNode>) => {
  const s = data.diff && data.diff !== 'unchanged' ? undefined : data.node.style;
  const fill =
    data.diff === 'added'
      ? 'fill-emerald-50 stroke-emerald-500 dark:fill-emerald-950'
      : data.diff === 'removed'
        ? 'fill-red-50 stroke-red-500 dark:fill-red-950'
        : data.diff === 'changed'
          ? 'fill-amber-50 stroke-amber-500 dark:fill-amber-950'
          : data.status === 'visited' && !hasColors(s)
            ? 'fill-accent/10 stroke-accent'
            : data.status === 'current'
              ? 'fill-white stroke-accent dark:fill-slate-800'
              : data.status === 'previewing'
                ? 'fill-white stroke-sky-500 dark:fill-slate-800'
                : 'fill-white stroke-slate-300 dark:fill-slate-800 dark:stroke-slate-600';
  const emphasised = data.status === 'current' || data.status === 'visited' || selected;
  const polyStyle: CSSProperties = {
    ...(s?.background ? { fill: s.background } : {}),
    ...(s?.border && !(data.status === 'current' || selected) ? { stroke: s.border } : {}),
    ...(s?.borderPattern && DASH[s.borderPattern] ? { strokeDasharray: DASH[s.borderPattern] } : {}),
  };
  const Icon = nodeIcon(data.node);
  const iconColor = s?.text ? '' : data.node.decision?.mode === 'automatic' && !data.node.style?.icon ? 'text-amber-500' : 'text-slate-400';
  return (
    <div
      className={cn('relative flex w-[200px] items-center justify-center text-sm', data.status === 'unvisited' && 'opacity-55')}
      style={{ height: nodeSize(data.node).h, ...(s?.text ? { color: s.text } : {}) }}
    >
      <svg className="absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 200 100" preserveAspectRatio="none" aria-hidden>
        <polygon
          points="100,1 199,50 100,99 1,50"
          className={cn(fill, selected && '!stroke-accent', data.diff === 'removed' && '[stroke-dasharray:5]')}
          style={polyStyle}
          strokeWidth={emphasised ? 3 : s?.borderWidth ?? 1.5}
        />
      </svg>
      <Handle type="target" position={Position.Top} className={handleCls} isConnectable={!!data.editable} />
      <div className={cn('relative z-10 flex w-[120px] flex-col items-center text-center leading-tight', data.diff === 'removed' && 'line-through')}>
        {Icon && <Icon className={cn('mb-0.5 h-3.5 w-3.5 shrink-0', iconColor)} aria-hidden />}
        <span className={cn('break-words text-xs', s?.bold ? 'font-bold' : 'font-medium')}>{data.node.title || <em className="opacity-60">Decision</em>}</span>
      </div>
      <Handle type="source" position={Position.Bottom} className={handleCls} isConnectable={!!data.editable} />
      <IssueDot level={data.issueLevel} />
    </div>
  );
});

export const NoteNode = memo(({ data, selected }: NodeProps<RFNode>) => {
  const shape = data.node.style?.shape;
  return (
    <div
      className={cn(
        'relative w-[200px] overflow-hidden border border-amber-300 bg-amber-100 p-2 text-xs text-amber-900 shadow dark:border-amber-700 dark:bg-amber-900/60 dark:text-amber-100',
        shape === 'rounded' || shape === 'pill' ? 'rounded-lg' : 'rounded-sm',
        selected && 'ring-2 ring-accent',
        diffCls(data),
      )}
      style={{ height: nodeSize(data.node).h, ...customStyle(data) }}
    >
      <NodeIcon node={data.node} className="mb-1 h-3.5 w-3.5 !text-current opacity-70" />
      <div className={cn('whitespace-pre-wrap break-words', data.node.style?.bold && 'font-bold')}>
        {data.node.title}
      </div>
    </div>
  );
});

export const GroupNode = memo(({ id, data, selected }: NodeProps<RFNode>) => {
  const collapsed = !!data.node.group?.collapsed;
  // Legacy `group.color` still applies when no style colours are set.
  const legacy =
    data.node.group?.color && !hasColors(data.node.style) ? { borderColor: data.node.group.color, backgroundColor: `${data.node.group.color}14` } : undefined;
  const Icon = data.node.style?.icon ? nodeIcon(data.node) : null;
  return (
    <div
      className={cn(
        'h-full w-full rounded-xl border-2 border-dashed border-slate-300 bg-slate-100/40 dark:border-slate-600 dark:bg-slate-800/30',
        collapsed && 'flex items-center',
        selected && '!border-accent',
        diffCls(data),
      )}
      style={{ ...legacy, ...customStyle(data) }}
    >
      {data.editable && !collapsed && !data.autoLayout && <NodeResizer isVisible={!!selected} minWidth={160} minHeight={80} lineClassName="!border-accent" handleClassName="!bg-accent !border-white" />}
      {/* Invisible anchors so connections to hidden children can attach to a collapsed group. */}
      <Handle type="target" position={Position.Top} className="!pointer-events-none !opacity-0" isConnectable={false} />
      <Handle type="source" position={Position.Bottom} className="!pointer-events-none !opacity-0" isConnectable={false} />
      <div className={cn('flex min-w-0 items-center gap-1 px-2 py-1.5 text-xs font-semibold uppercase tracking-wide', collapsed && 'w-full', data.node.style?.text ? '' : 'text-slate-500 dark:text-slate-400')}>
        {data.onToggleCollapse && (
          <button
            className="nodrag rounded p-0.5 hover:bg-slate-200/60 dark:hover:bg-slate-700/60"
            onClick={(e) => {
              e.stopPropagation();
              data.onToggleCollapse!(id);
            }}
            aria-label={collapsed ? 'Expand group' : 'Collapse group'}
          >
            {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        )}
        {Icon && <Icon className="h-3.5 w-3.5" aria-hidden />}
        <span className="truncate">{data.node.title || 'Group'}</span>
      </div>
    </div>
  );
});

export const nodeTypes = {
  start: StartNode,
  end: EndNode,
  step: StepNode,
  input: InputNode,
  decision: DecisionNode,
  subflow: SubflowNode,
  note: NoteNode,
  group: GroupNode,
};
