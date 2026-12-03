import { VISITABLE_TYPES, type FlowEdge, type FlowGraph, type FlowNode, type ValidationIssue } from '@ways/schema';
import { checkExpression, referencedVariables } from './expression';
import { getChecklistItems, getInputFields, walkDoc } from './content';
import { isBuiltinVariable, templateKeys } from './template';

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const isVisitable = (n: FlowNode) => VISITABLE_TYPES.includes(n.type);
export const isAutoDecision = (n: FlowNode) => n.type === 'decision' && n.decision?.mode === 'automatic';

export function outgoing(graph: FlowGraph, nodeId: string): FlowEdge[] {
  return graph.edges.filter((e) => e.source === nodeId);
}

/** Returns variable keys defined (via input fields) per node id. */
export function variablesByNode(graph: FlowGraph): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const n of graph.nodes) m.set(n.id, getInputFields(n.content).map((f) => f.key));
  return m;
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

export function validateGraph(graph: FlowGraph): ValidationIssue[] {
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
        err('subflow-unsupported', `Sub-flow ${name(n)}: sub-flows are not available yet`, { nodeId: n.id });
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
