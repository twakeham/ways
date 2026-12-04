import type { FlowEdge, FlowGraph, FlowNode, InputFieldAttrs, RunState } from '@ways/schema';
import { evaluateExpression } from './expression';
import { getChecklistItems, getInputFields } from './content';
import { isAutoDecision, outgoing } from './validate';

export class RunError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message);
    this.name = 'RunError';
  }
}

export interface RunTransition {
  type: 'enter' | 'decision' | 'auto_decision' | 'back' | 'complete' | 'enter_subflow' | 'return_subflow';
  nodeId: string;
  edgeId?: string;
  data?: Record<string, unknown>;
}

export function getNode(graph: FlowGraph, id: string): FlowNode {
  const n = graph.nodes.find((x) => x.id === id);
  if (!n) throw new RunError(`Unknown step "${id}"`, 'unknown-node');
  return n;
}

export function startNode(graph: FlowGraph): FlowNode {
  const n = graph.nodes.find((x) => x.type === 'start');
  if (!n) throw new RunError('This flow has no Start node', 'no-start');
  return n;
}

export function currentNodeId(state: RunState): string {
  return state.path[state.path.length - 1];
}

function isEmpty(v: unknown): boolean {
  return v == null || v === '' || (Array.isArray(v) && v.length === 0);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Validates one input value. Returns an error message or null. */
export function validateInputValue(f: InputFieldAttrs, v: unknown): string | null {
  if (f.type === 'boolean') {
    return f.required && v !== true ? `"${f.label}" must be checked` : null;
  }
  if (isEmpty(v)) return f.required ? `"${f.label}" is required` : null;
  switch (f.type) {
    case 'number': {
      const n = Number(v);
      if (typeof v === 'boolean' || isNaN(n)) return `"${f.label}" must be a number`;
      if (f.min != null && n < f.min) return `"${f.label}" must be at least ${f.min}`;
      if (f.max != null && n > f.max) return `"${f.label}" must be at most ${f.max}`;
      return null;
    }
    case 'email':
      return EMAIL_RE.test(String(v)) ? null : `"${f.label}" must be an email address`;
    case 'select':
      return (f.options ?? []).includes(String(v)) ? null : `"${f.label}" has an invalid choice`;
    case 'multiselect':
      return Array.isArray(v) && v.every((x) => (f.options ?? []).includes(String(x))) ? null : `"${f.label}" has an invalid choice`;
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? null : `"${f.label}" must be a date`;
    default: {
      const s = String(v);
      if (f.min != null && s.length < f.min) return `"${f.label}" must be at least ${f.min} characters`;
      if (f.max != null && s.length > f.max) return `"${f.label}" must be at most ${f.max} characters`;
      if (f.pattern) {
        try {
          if (!new RegExp(`^(?:${f.pattern})$`).test(s)) return `"${f.label}" is not in the expected format`;
        } catch {
          /* invalid pattern is reported by graph validation */
        }
      }
      return null;
    }
  }
}

/** Reasons the follower cannot leave the node yet (missing inputs, unticked required checklist items). */
export function unmetRequirements(node: FlowNode, state: RunState): string[] {
  const out: string[] = [];
  for (const f of getInputFields(node.content)) {
    const msg = validateInputValue(f, state.variables[f.key]);
    if (msg) out.push(msg);
  }
  for (const item of getChecklistItems(node.content)) {
    if (item.required && !state.checklist[item.id]) out.push(`Tick "${item.text}"`);
  }
  return out;
}

/** Options the follower can choose from at a node. */
export function nodeOptions(graph: FlowGraph, node: FlowNode): FlowEdge[] {
  if (node.type === 'end') return [];
  return outgoing(graph, node.id);
}

export function initialState(graph: FlowGraph, prefill: Record<string, unknown> = {}): RunState {
  const variables: Record<string, unknown> = {};
  for (const n of graph.nodes) {
    for (const f of getInputFields(n.content)) {
      if (f.key in prefill) variables[f.key] = prefill[f.key];
      else if (f.defaultValue !== undefined && f.defaultValue !== null && f.defaultValue !== '') variables[f.key] = f.defaultValue;
    }
  }
  return { path: [startNode(graph).id], edgePath: [], variables, checklist: {} };
}

/** Chooses the outgoing edge of an automatic decision. */
export function resolveAutomatic(graph: FlowGraph, node: FlowNode, vars: Record<string, unknown>): FlowEdge {
  const out = outgoing(graph, node.id);
  for (const e of out) {
    if (e.isDefault || !e.condition) continue;
    try {
      if (evaluateExpression(e.condition, vars)) return e;
    } catch {
      /* invalid conditions never match */
    }
  }
  const def = out.find((e) => e.isDefault);
  if (!def) throw new RunError(`Decision "${node.title}" has no matching rule and no default`, 'no-default');
  return def;
}

const MAX_AUTO_HOPS = 100;

/**
 * Moves the run forward from the current node along `edgeId` (required for manual decisions),
 * then resolves any chain of automatic decisions. Returns the new state and the transitions made.
 */
export function advance(
  graph: FlowGraph,
  state: RunState,
  edgeId: string | undefined,
  context: Record<string, unknown> = {},
): { state: RunState; transitions: RunTransition[] } {
  const current = getNode(graph, currentNodeId(state));
  if (current.type === 'end') throw new RunError('This run is already complete', 'complete');
  const unmet = unmetRequirements(current, state);
  if (unmet.length) throw new RunError(unmet.join('; '), 'requirements');

  const options = nodeOptions(graph, current);
  let edge: FlowEdge | undefined;
  if (edgeId) {
    edge = options.find((e) => e.id === edgeId);
    if (!edge) throw new RunError('That option is not available from this step', 'bad-edge');
  } else if (options.length === 1) {
    edge = options[0];
  } else if (isAutoDecision(current)) {
    edge = resolveAutomatic(graph, current, { ...context, ...state.variables });
  } else {
    throw new RunError('Choose an option to continue', 'choose');
  }

  const transitions: RunTransition[] = [
    { type: current.type === 'decision' ? 'decision' : 'enter', nodeId: edge.target, edgeId: edge.id, data: { from: current.id } },
  ];
  const next: RunState = { ...state, path: [...state.path, edge.target], edgePath: [...state.edgePath, edge.id] };

  let hops = 0;
  let node = getNode(graph, edge.target);
  while (isAutoDecision(node)) {
    if (++hops > MAX_AUTO_HOPS) throw new RunError('Automatic decisions loop without stopping', 'loop');
    const e = resolveAutomatic(graph, node, { ...context, ...next.variables });
    transitions.push({ type: 'auto_decision', nodeId: e.target, edgeId: e.id, data: { from: node.id, condition: e.isDefault ? null : e.condition } });
    next.path.push(e.target);
    next.edgePath.push(e.id);
    node = getNode(graph, e.target);
  }
  if (node.type === 'end') transitions.push({ type: 'complete', nodeId: node.id, data: { outcome: node.end?.outcome ?? '' } });
  return { state: next, transitions };
}

/** Navigates back to a previously visited (non-automatic) node. Entered values are kept. */
export function goBack(graph: FlowGraph, state: RunState, nodeId: string): RunState {
  const idx = state.path.lastIndexOf(nodeId, state.path.length - 2);
  if (idx < 0) throw new RunError('You can only go back to a step you have visited', 'not-visited');
  if (isAutoDecision(getNode(graph, nodeId))) throw new RunError('Automatic decisions cannot be revisited', 'auto');
  return { ...state, path: state.path.slice(0, idx + 1), edgePath: state.edgePath.slice(0, idx) };
}

/** The previous non-automatic node on the path, for a "Back" button. */
export function previousStep(graph: FlowGraph, state: RunState): string | null {
  for (let i = state.path.length - 2; i >= 0; i--) {
    if (!isAutoDecision(getNode(graph, state.path[i]))) return state.path[i];
  }
  return null;
}

/** Variables captured on nodes along the final path (for summaries/exports). */
export function pathValues(graph: FlowGraph, state: RunState): { nodeId: string; field: InputFieldAttrs; value: unknown }[] {
  const out: { nodeId: string; field: InputFieldAttrs; value: unknown }[] = [];
  const seen = new Set<string>();
  for (const id of state.path) {
    if (seen.has(id)) continue;
    seen.add(id);
    const n = graph.nodes.find((x) => x.id === id);
    for (const f of getInputFields(n?.content)) out.push({ nodeId: id, field: f, value: state.variables[f.key] });
  }
  return out;
}

/** Only variables defined on the final path. */
export function pathVariables(graph: FlowGraph, state: RunState): Record<string, unknown> {
  return Object.fromEntries(pathValues(graph, state).map((v) => [v.field.key, v.value]));
}

const TRUE_WORDS = new Set(['true', '1', 'yes', 'y', 'on']);
const FALSE_WORDS = new Set(['false', '0', 'no', 'n', 'off']);

/**
 * Turns untrusted text values (e.g. a deep link's query parameters) into typed answers for the Way's
 * input fields. Only keys of input fields are used; values that don't fit the field (unknown option,
 * non-numeric or out-of-range number, malformed date…) are dropped.
 */
export function coercePrefill(graph: FlowGraph, raw: Record<string, string | string[] | undefined>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  for (const n of graph.nodes) {
    for (const f of getInputFields(n.content)) {
      const value = raw[f.key];
      if (value === undefined) continue;
      const options = (f.options ?? []).filter(Boolean);
      const option = (s: string) => options.find((o) => o.toLowerCase() === s.trim().toLowerCase());
      const text = first(value)?.trim() ?? '';
      switch (f.type) {
        case 'number': {
          const num = Number(text);
          if (text === '' || !Number.isFinite(num) || (f.min != null && num < f.min) || (f.max != null && num > f.max)) break;
          out[f.key] = num;
          break;
        }
        case 'boolean':
          if (TRUE_WORDS.has(text.toLowerCase())) out[f.key] = true;
          else if (FALSE_WORDS.has(text.toLowerCase())) out[f.key] = false;
          break;
        case 'select': {
          const o = option(text);
          if (o !== undefined) out[f.key] = o;
          break;
        }
        case 'multiselect': {
          // Accept repeated parameters and/or comma-separated values.
          const parts = (Array.isArray(value) ? value : [value]).flatMap((v) => v.split(','));
          const picked = [...new Set(parts.map(option).filter((o): o is string => o !== undefined))];
          if (picked.length) out[f.key] = picked;
          break;
        }
        case 'date':
          if (/^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text))) out[f.key] = text;
          break;
        default:
          if (text) out[f.key] = text.slice(0, 4000);
      }
    }
  }
  return out;
}