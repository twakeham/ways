import { z } from 'zod';

export const NODE_TYPES = ['start', 'end', 'step', 'decision', 'input', 'subflow', 'group', 'note'] as const;
export type NodeType = (typeof NODE_TYPES)[number];

/** Node types a follower can be positioned on. */
export const VISITABLE_TYPES: readonly NodeType[] = ['start', 'end', 'step', 'decision', 'input', 'subflow'];

export const INPUT_FIELD_TYPES = ['text', 'textarea', 'number', 'select', 'multiselect', 'boolean', 'date', 'email'] as const;
export type InputFieldType = (typeof INPUT_FIELD_TYPES)[number];

export const CALLOUT_VARIANTS = ['info', 'tip', 'warning', 'danger'] as const;
export type CalloutVariant = (typeof CALLOUT_VARIANTS)[number];

/** ProseMirror / TipTap JSON node. */
export interface PMNode {
  type: string;
  attrs?: Record<string, any>;
  content?: PMNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, any> }[];
}

export const pmNodeSchema: z.ZodType<PMNode> = z.lazy(() =>
  z.object({
    type: z.string(),
    attrs: z.record(z.any()).optional(),
    content: z.array(pmNodeSchema).optional(),
    text: z.string().optional(),
    marks: z.array(z.object({ type: z.string(), attrs: z.record(z.any()).optional() })).optional(),
  }),
);

export interface InputFieldAttrs {
  key: string;
  label: string;
  type: InputFieldType;
  required?: boolean;
  help?: string;
  options?: string[];
  min?: number | null;
  max?: number | null;
  pattern?: string;
  defaultValue?: unknown;
}

export interface ChecklistItem {
  id: string;
  text: string;
  required?: boolean;
}

const colorSchema = z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/, 'Use a hex colour');
export const LINE_PATTERNS = ['solid', 'dashed', 'dotted'] as const;
export type LinePattern = (typeof LINE_PATTERNS)[number];
export const NODE_SHAPES = ['rounded', 'square', 'pill'] as const;
export type NodeShape = (typeof NODE_SHAPES)[number];

/** Optional per-node appearance overrides. Unset properties use the node type's defaults. */
export const nodeStyleSchema = z.object({
  /** Icon name from the curated icon set; 'none' hides the icon. */
  icon: z.string().max(40).optional(),
  border: colorSchema.optional(),
  background: colorSchema.optional(),
  text: colorSchema.optional(),
  borderPattern: z.enum(LINE_PATTERNS).optional(),
  borderWidth: z.number().int().min(1).max(4).optional(),
  shape: z.enum(NODE_SHAPES).optional(),
  bold: z.boolean().optional(),
});
export type NodeStyle = z.infer<typeof nodeStyleSchema>;

export const edgeStyleSchema = z.object({
  color: colorSchema.optional(),
  pattern: z.enum(LINE_PATTERNS).optional(),
});
export type EdgeStyle = z.infer<typeof edgeStyleSchema>;

export const flowNodeSchema = z.object({
  id: z.string().min(1),
  type: z.enum(NODE_TYPES),
  title: z.string(),
  position: z.object({ x: z.number(), y: z.number() }),
  parentId: z.string().optional(),
  size: z.object({ w: z.number(), h: z.number() }).optional(),
  content: pmNodeSchema.optional(),
  decision: z.object({ mode: z.enum(['manual', 'automatic']) }).optional(),
  end: z.object({ outcome: z.string() }).optional(),
  subflow: z
    .object({
      /** The called Way ('' until chosen). Its latest published version is used when a follower enters. */
      wayId: z.string().default(''),
      /** Parameters: a called-Way input variable supplied with a fixed value or a parent variable's value. */
      inputs: z.array(z.object({ key: z.string(), source: z.enum(['value', 'variable']), value: z.unknown() })).default([]),
      /** Return values: a sub-flow variable (or "outcome") assigned to a parent variable. */
      outputs: z.array(z.object({ from: z.string(), to: z.string() })).default([]),
    })
    .optional(),
  group: z.object({ collapsed: z.boolean(), color: z.string().optional() }).optional(),
  style: nodeStyleSchema.optional(),
});
export type FlowNode = z.infer<typeof flowNodeSchema>;

export const flowEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string(),
  target: z.string(),
  label: z.string().optional(),
  condition: z.string().optional(),
  isDefault: z.boolean().optional(),
  style: edgeStyleSchema.optional(),
});
export type FlowEdge = z.infer<typeof flowEdgeSchema>;

export const LAYOUT_MODES = ['auto', 'manual'] as const;
export type LayoutMode = (typeof LAYOUT_MODES)[number];

export const flowGraphSchema = z.object({
  schemaVersion: z.literal(1),
  /** Auto (default): positions are computed. Manual: stored positions are used. */
  layout: z.object({ mode: z.enum(LAYOUT_MODES) }).optional(),
  nodes: z.array(flowNodeSchema),
  edges: z.array(flowEdgeSchema),
});
export type FlowGraph = z.infer<typeof flowGraphSchema>;

export function emptyGraph(): FlowGraph {
  return {
    schemaVersion: 1,
    nodes: [
      {
        id: 'start',
        type: 'start',
        title: 'Start',
        position: { x: 0, y: 0 },
        content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Welcome. Click Next to begin.' }] }] },
      },
      { id: 'end', type: 'end', title: 'Done', position: { x: 0, y: 200 }, end: { outcome: 'Completed' } },
    ],
    edges: [{ id: 'e-start-end', source: 'start', target: 'end' }],
  };
}

export const ROLES = ['admin', 'author', 'approver', 'follower'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSION_LEVELS = ['view', 'edit', 'manage'] as const;
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];

export type ValidationLevel = 'error' | 'warning';
export interface ValidationIssue {
  level: ValidationLevel;
  code: string;
  message: string;
  nodeId?: string;
  edgeId?: string;
}

export type RunStatus = 'in_progress' | 'completed' | 'abandoned';

/** Identifies the Way version a sub-flow frame runs (absent for the run's own Way). */
export interface FrameWay {
  wayId: string;
  version: number;
  title: string;
}

/** One level of a run: position, answers and ticks within one Way's graph. */
export interface RunFrame {
  /** Node ids from Start to the current node (current = last). */
  path: string[];
  /** Edge ids taken between consecutive path nodes (length = path.length - 1). */
  edgePath: string[];
  variables: Record<string, unknown>;
  /** checklist item id -> ticked */
  checklist: Record<string, boolean>;
  /** Present when this frame is a sub-flow. */
  way?: FrameWay;
  /** Variables supplied by the calling Way (read-only for the follower). */
  locked?: string[];
  /** Finished sub-flows, keyed by the path index of their Sub-flow node (kept so Back can re-enter them). */
  returned?: Record<string, RunFrame>;
}

/** Persisted per-run state that the engine operates on: the current frame plus its callers. */
export interface RunState extends RunFrame {
  /** Calling frames, outermost first (empty/absent when not inside a sub-flow). */
  stack?: RunFrame[];
}
