import { VISITABLE_TYPES, type FlowEdge, type FlowGraph, type FlowNode, type InputFieldAttrs, type ValidationIssue } from '@ways/schema';
import { checkExpression, referencedVariables } from './expression';
import { getChecklistItems, getInputFields, walkDoc } from './content';
import { isBuiltinVariable, templateKeys } from './template';

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const isVisitable = (n: FlowNode) => VISITABLE_TYPES.includes(n.type);
export const isAutoDecision = (n: FlowNode) => n.type === 'decision' && n.decision?.mode === 'automatic';

export function outgoing(graph: FlowGraph, nodeId: string): FlowEdge[] {
  return graph.edges.filter((e) => e.source === nodeId);
}

/** Returns variable keys defined (via input fields, or a sub-flow's return values) per node id. */
export function variablesByNode(graph: FlowGraph): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const n of graph.nodes) {
    const keys = getInputFields(n.content).map((f) => f.key);
    if (n.type === 'subflow') keys.push(...(n.subflow?.outputs ?? []).map((o) => o.to).filter(Boolean));
    m.set(n.id, keys);
  }
  return m;
}

/** What validation needs to know about a called Way (its latest published version). */
export interface SubflowInfo {
  title: string;
  inputs: InputFieldAttrs[];
  outcomes: string[];
  /** Ways it calls, directly or through its own sub-flows (for cycle checks). */
  calls: string[];
}

export interface ValidateOptions {
  /** The Way being validated (for sub-flow cycle checks). */
  wayId?: string;
  /** Called Ways by id; null = missing or not published. When omitted, sub-flow targets aren't checked. */
  subflows?: Record<string, SubflowInfo | null>;
}

/** BFS from `from` over edges, not entering nodes in `blocked`. */
function reachable(graph: FlowGraph, from: string, blocked: Set<string> = new Set()): Set<string> {
  const seen = new Set<string>([from]);
  const queue = [from];
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of outgoing(graph, id)) {
      if (!seen.has(e.target) && !blocked.has(e.target)) {
        seen.add(e.target);
        queue.push(e.target);
      }
    }
  }
  return seen;
}

export function validateGraph(graph: FlowGraph, opts: ValidateOptions = {}): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const err = (code: string, message: string, ids: { nodeId?: string; edgeId?: string } = {}) =>
    issues.push({ level: 'error', code, message, ...ids });
  const warn = (code: string, message: string, ids: { nodeId?: string; edgeId?: string } = {}) =>
    issues.push({ level: 'warning', code, message, ...ids });

  const byId = new Map<string, FlowNode>();
  for (const n of graph.nodes) {
    if (byId.has(n.id)) err('duplicate-node-id', `Duplicate node id "${n.id}"`, { nodeId: n.id });
    byId.set(n.id, n);
  }
  const name = (n: FlowNode) => `"${n.title || n.id}"`;

  // Edges
  const edgeIds = new Set<string>();
  for (const e of graph.edges) {
    if (edgeIds.has(e.id)) err('duplicate-edge-id', `Duplicate edge id "${e.id}"`, { edgeId: e.id });
    edgeIds.add(e.id);
    const s = byId.get(e.source);
    const t = byId.get(e.target);
    if (!s || !t) {
      err('dangling-edge', 'Connection points to a missing step', { edgeId: e.id });
      continue;
    }
    if (!isVisitable(s) || !isVisitable(t)) err('edge-non-visitable', 'Groups and notes cannot be connected', { edgeId: e.id });
  }

  // Start / End
  const starts = graph.nodes.filter((n) => n.type === 'start');
  if (starts.length === 0) err('no-start', 'The flow needs a Start node');
  if (starts.length > 1) starts.slice(1).forEach((n) => err('multiple-start', 'Only one Start node is allowed', { nodeId: n.id }));
  if (!graph.nodes.some((n) => n.type === 'end')) err('no-end', 'The flow needs at least one End node');

  // Groups
  for (const n of graph.nodes) {
    if (n.parentId) {
      const p = byId.get(n.parentId);
      if (!p || p.type !== 'group') err('bad-parent', `${name(n)} is inside a missing group`, { nodeId: n.id });
    }
  }

  // Reachability
  if (starts.length >= 1) {
    const seen = reachable(graph, starts[0].id);
    for (const n of graph.nodes) {
      if (isVisitable(n) && !seen.has(n.id)) err('unreachable', `${name(n)} cannot be reached from Start`, { nodeId: n.id });
    }
  }

  // Per-node rules
  const allKeys = new Map<string, string>(); // key -> nodeId
  const checklistIds = new Set<string>();
  for (const n of graph.nodes) {
    if (!isVisitable(n)) continue;
    const out = outgoing(graph, n.id);
    if (!n.title.trim()) warn('no-title', 'Step has no title', { nodeId: n.id });

    switch (n.type) {
      case 'end':
        if (out.length) err('end-has-outgoing', `End node ${name(n)} cannot have outgoing connections`, { nodeId: n.id });
        if (!n.end?.outcome?.trim()) warn('end-no-outcome', `End node ${name(n)} has no outcome label`, { nodeId: n.id });
        break;
      case 'start':
      case 'step':
      case 'input':
        if (out.length === 0) err('dead-end', `${name(n)} has no outgoing connection`, { nodeId: n.id });
        if (out.length > 1) err('too-many-outgoing', `${name(n)} must have exactly one outgoing connection — use a Decision to branch`, { nodeId: n.id });
        break;
      case 'subflow':
        validateSubflow(n, out, graph, opts, err, warn, name(n));
        break;
      case 'decision': {
        const mode = n.decision?.mode ?? 'manual';
        if (mode === 'manual') {
          if (out.length < 2) err('decision-few-options', `Decision ${name(n)} needs at least two options`, { nodeId: n.id });
          const labels = new Set<string>();
          for (const e of out) {
            const l = e.label?.trim();
            if (!l) err('decision-unlabelled', `Each option of ${name(n)} needs a label`, { nodeId: n.id, edgeId: e.id });
            else if (labels.has(l.toLowerCase())) err('decision-duplicate-label', `Option "${l}" appears twice on ${name(n)}`, { nodeId: n.id, edgeId: e.id });
            else labels.add(l.toLowerCase());
          }
        } else {
          const defaults = out.filter((e) => e.isDefault);
          if (defaults.length !== 1) err('decision-default', `Automatic decision ${name(n)} needs exactly one default connection`, { nodeId: n.id });
          if (out.length < 2) err('decision-few-options', `Decision ${name(n)} needs at least two connections`, { nodeId: n.id });
          for (const e of out) {
            if (e.isDefault) continue;
            if (!e.condition?.trim()) {
              err('condition-missing', `A connection from ${name(n)} has no condition`, { nodeId: n.id, edgeId: e.id });
              continue;
            }
            const problem = checkExpression(e.condition);
            if (problem) err('condition-invalid', `Invalid condition "${e.condition}": ${problem}`, { nodeId: n.id, edgeId: e.id });
          }
        }
        break;
      }
    }

    // Content
    for (const f of getInputFields(n.content)) {
      if (!f.key || !KEY_RE.test(f.key)) {
        err('input-bad-key', `Input "${f.label || '(unnamed)'}" on ${name(n)} needs a variable name (letters, digits, _)`, { nodeId: n.id });
        continue;
      }
      if (allKeys.has(f.key)) err('input-duplicate-key', `Variable "${f.key}" is defined more than once`, { nodeId: n.id });
      allKeys.set(f.key, n.id);
      if ((f.type === 'select' || f.type === 'multiselect') && !(f.options ?? []).filter(Boolean).length)
        err('input-no-options', `Input "${f.label}" on ${name(n)} needs options`, { nodeId: n.id });
      if (f.pattern) {
        try {
          new RegExp(f.pattern);
        } catch {
          err('input-bad-pattern', `Input "${f.label}" has an invalid pattern`, { nodeId: n.id });
        }
      }
    }
    for (const item of getChecklistItems(n.content)) {
      if (checklistIds.has(item.id)) err('checklist-duplicate-id', `Duplicate checklist item on ${name(n)}`, { nodeId: n.id });
      checklistIds.add(item.id);
      if (!item.text?.trim()) warn('checklist-empty', `Empty checklist item on ${name(n)}`, { nodeId: n.id });
    }
    walkDoc(n.content, (c) => {
      if (c.type === 'image' && !c.attrs?.alt?.trim()) warn('image-no-alt', `An image on ${name(n)} has no alt text`, { nodeId: n.id });
    });
  }

  // Variable references (conditions + templates)
  const defining = new Map<string, Set<string>>(); // key -> node ids
  for (const [nodeId, keys] of variablesByNode(graph)) for (const k of keys) (defining.get(k) ?? defining.set(k, new Set()).get(k)!).add(nodeId);

  for (const n of graph.nodes) {
    if (!isVisitable(n)) continue;
    const refs = new Set<string>();
    if (isAutoDecision(n)) {
      for (const e of outgoing(graph, n.id)) {
        if (e.isDefault || !e.condition || checkExpression(e.condition)) continue;
        referencedVariables(e.condition).forEach((v) => refs.add(v));
      }
    }
    walkDoc(n.content, (c) => c.text && templateKeys(c.text).forEach((k) => refs.add(k)));
    if (n.type === 'subflow') for (const m of n.subflow?.inputs ?? []) if (m.source === 'variable' && m.value) refs.add(String(m.value));
    for (const v of refs) {
      if (isBuiltinVariable(v)) continue;
      const root = v.split('.')[0];
      const defs = defining.get(root);
      if (!defs) {
        err('unknown-variable', `${name(n)} uses unknown variable "${v}"`, { nodeId: n.id });
        continue;
      }
      if (starts.length && !defs.has(n.id)) {
        const blocked = new Set(defs);
        if (reachable(graph, starts[0].id, blocked).has(n.id))
          warn('variable-maybe-unset', `"${v}" may not be set when reaching ${name(n)} on every path`, { nodeId: n.id });
      }
    }
  }

  return issues;
}

export const hasErrors = (issues: ValidationIssue[]) => issues.some((i) => i.level === 'error');

type Report = (code: string, message: string, ids?: { nodeId?: string; edgeId?: string }) => void;

function validateSubflow(n: FlowNode, out: FlowEdge[], graph: FlowGraph, opts: ValidateOptions, err: Report, warn: Report, name: string) {
  const sf = n.subflow;
  const at = { nodeId: n.id };
  if (out.length === 0) err('dead-end', `${name} has no outgoing connection`, at);
  if (out.length > 1) {
    const labels = new Set<string>();
    for (const e of out) {
      const l = e.label?.trim();
      if (!l) err('subflow-exit-unlabelled', `Each exit of sub-flow ${name} needs a label matching an outcome`, { nodeId: n.id, edgeId: e.id });
      else if (labels.has(l.toLowerCase())) err('decision-duplicate-label', `Exit "${l}" appears twice on ${name}`, { nodeId: n.id, edgeId: e.id });
      else labels.add(l.toLowerCase());
    }
  }
  if (!sf?.wayId) {
    err('subflow-no-way', `Sub-flow ${name} needs a Way to call`, at);
    return;
  }
  const seen = new Set<string>();
  for (const m of sf.inputs) {
    if (seen.has(m.key)) err('subflow-input-duplicate', `Sub-flow ${name} supplies "${m.key}" twice`, at);
    seen.add(m.key);
  }
  for (const o of sf.outputs) {
    if (!o.to || !KEY_RE.test(o.to)) err('subflow-output-bad-key', `A return value of ${name} needs a variable name (letters, digits, _)`, at);
  }
  if (!opts.subflows) return;
  const info = opts.subflows[sf.wayId];
  if (!info) {
    err('subflow-unpublished', `Sub-flow ${name} calls a Way that isn't published (or no longer exists)`, at);
    return;
  }
  if (opts.wayId && (sf.wayId === opts.wayId || info.calls.includes(opts.wayId))) err('subflow-cycle', `Sub-flow ${name} would call this Way again (a cycle)`, at);

  const childFields = new Map(info.inputs.map((f) => [f.key, f]));
  const parentFields = new Map(graph.nodes.flatMap((x) => getInputFields(x.content)).map((f) => [f.key, f]));
  for (const m of sf.inputs) {
    const field = childFields.get(m.key);
    if (!field) {
      warn('subflow-input-unknown', `Sub-flow ${name}: "${info.title}" no longer has the input "${m.key}"`, at);
      continue;
    }
    if (m.source === 'value') {
      const problem = m.value === undefined || m.value === '' ? `"${field.label}" has no value` : fixedValueProblem(field, m.value);
      if (problem) warn('subflow-input-value', `Sub-flow ${name}: ${problem}`, at);
    } else {
      const from = parentFields.get(String(m.value ?? ''));
      if (!m.value) warn('subflow-input-value', `Sub-flow ${name}: choose a variable for "${field.label}"`, at);
      else if (from && !compatible(from.type, field.type)) warn('subflow-input-type', `Sub-flow ${name}: "${from.key}" (${from.type}) may not suit "${field.key}" (${field.type})`, at);
    }
  }
  const childVars = new Set(info.inputs.map((f) => f.key));
  for (const o of sf.outputs) {
    if (o.from !== 'outcome' && !childVars.has(o.from)) warn('subflow-output-unknown', `Sub-flow ${name}: "${info.title}" no longer has the variable "${o.from}"`, at);
  }
  if (out.length > 1) {
    const outcomes = new Set(info.outcomes.map((o) => o.trim().toLowerCase()));
    for (const e of out) {
      const l = e.label?.trim();
      if (l && !outcomes.has(l.toLowerCase())) warn('subflow-exit-unknown', `Exit "${l}" of ${name} doesn't match any outcome of "${info.title}"`, { nodeId: n.id, edgeId: e.id });
    }
  }
}

/** Whether a parent field's value can sensibly feed a sub-flow field (mismatches are warnings only). */
function compatible(from: string, to: string) {
  if (from === to) return true;
  if (to === 'text' || to === 'textarea') return from !== 'multiselect' && from !== 'boolean';
  if (to === 'select' || to === 'date' || to === 'email') return from === 'text' || from === 'select';
  return false;
}

function fixedValueProblem(f: InputFieldAttrs, v: unknown): string | null {
  switch (f.type) {
    case 'number':
      return Number.isFinite(Number(v)) ? null : `"${f.label}" needs a number`;
    case 'boolean':
      return typeof v === 'boolean' ? null : `"${f.label}" needs yes or no`;
    case 'select':
      return (f.options ?? []).includes(String(v)) ? null : `"${String(v)}" isn't an option of "${f.label}"`;
    case 'multiselect':
      return Array.isArray(v) && v.every((x) => (f.options ?? []).includes(String(x))) ? null : `"${f.label}" has an invalid choice`;
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? null : `"${f.label}" needs a date (YYYY-MM-DD)`;
    default:
      return null;
  }
}
