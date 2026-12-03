import type { FlowEdge, FlowGraph, FlowNode } from '@ways/schema';
import { docToText } from './content';

export type ChangeKind = 'added' | 'removed' | 'changed' | 'unchanged';

export interface NodeDiff {
  id: string;
  kind: ChangeKind;
  before?: FlowNode;
  after?: FlowNode;
  /** Names of changed fields: title, type, content, decision, end, group, parent, position */
  fields: string[];
  textBefore?: string;
  textAfter?: string;
}

export interface EdgeDiff {
  id: string;
  kind: ChangeKind;
  before?: FlowEdge;
  after?: FlowEdge;
  fields: string[];
}

export interface GraphDiff {
  nodes: NodeDiff[];
  edges: EdgeDiff[];
  summary: { added: number; removed: number; changed: number };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function nodeFields(a: FlowNode, b: FlowNode): string[] {
  const f: string[] = [];
  if (a.title !== b.title) f.push('title');
  if (a.type !== b.type) f.push('type');
  if (!same(a.content, b.content)) f.push('content');
  if (!same(a.decision, b.decision)) f.push('decision');
  if (!same(a.end, b.end)) f.push('end');
  if (!same(a.group, b.group) || !same(a.size, b.size)) f.push('group');
  if ((a.parentId ?? null) !== (b.parentId ?? null)) f.push('parent');
  if (!same(a.position, b.position)) f.push('position');
  if (!same(a.style, b.style)) f.push('style');
  return f;
}

/** Fields that represent a meaningful change for reviewers (layout-only moves are not). */
const SIGNIFICANT = new Set(['title', 'type', 'content', 'decision', 'end', 'parent', 'style']);

export function diffGraphs(before: FlowGraph | null, after: FlowGraph): GraphDiff {
  const bNodes = new Map((before?.nodes ?? []).map((n) => [n.id, n]));
  const aNodes = new Map(after.nodes.map((n) => [n.id, n]));
  const nodes: NodeDiff[] = [];
  for (const n of after.nodes) {
    const b = bNodes.get(n.id);
    if (!b) nodes.push({ id: n.id, kind: 'added', after: n, fields: [], textAfter: docToText(n.content) });
    else {
      const fields = nodeFields(b, n);
      const kind: ChangeKind = fields.some((f) => SIGNIFICANT.has(f)) ? 'changed' : 'unchanged';
      nodes.push({ id: n.id, kind, before: b, after: n, fields, textBefore: docToText(b.content), textAfter: docToText(n.content) });
    }
  }
  for (const b of before?.nodes ?? []) if (!aNodes.has(b.id)) nodes.push({ id: b.id, kind: 'removed', before: b, fields: [], textBefore: docToText(b.content) });

  const bEdges = new Map((before?.edges ?? []).map((e) => [e.id, e]));
  const aEdges = new Map(after.edges.map((e) => [e.id, e]));
  const edges: EdgeDiff[] = [];
  for (const e of after.edges) {
    const b = bEdges.get(e.id);
    if (!b) edges.push({ id: e.id, kind: 'added', after: e, fields: [] });
    else {
      const fields = (['source', 'target', 'label', 'condition', 'isDefault'] as const).filter((k) => (b[k] ?? null) !== (e[k] ?? null)) as string[];
      if (!same(b.style, e.style)) fields.push('style');
      edges.push({ id: e.id, kind: fields.length ? 'changed' : 'unchanged', before: b, after: e, fields });
    }
  }
  for (const b of before?.edges ?? []) if (!aEdges.has(b.id)) edges.push({ id: b.id, kind: 'removed', before: b, fields: [] });

  const count = (k: ChangeKind) => nodes.filter((n) => n.kind === k).length + edges.filter((e) => e.kind === k).length;
  return { nodes, edges, summary: { added: count('added'), removed: count('removed'), changed: count('changed') } };
}

export interface TextDiffPart {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

/** Word-level LCS diff, adequate for step content of typical size. */
export function diffText(a: string, b: string): TextDiffPart[] {
  const A = a.split(/(\s+)/).filter((x) => x !== '');
  const B = b.split(/(\s+)/).filter((x) => x !== '');
  if (A.length * B.length > 4_000_000) {
    return [
      ...(a ? [{ kind: 'removed' as const, text: a }] : []),
      ...(b ? [{ kind: 'added' as const, text: b }] : []),
    ];
  }
  const dp: number[][] = Array.from({ length: A.length + 1 }, () => new Array(B.length + 1).fill(0));
  for (let i = A.length - 1; i >= 0; i--)
    for (let j = B.length - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: TextDiffPart[] = [];
  const push = (kind: TextDiffPart['kind'], text: string) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) {
      push('same', A[i]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) push('removed', A[i++]);
    else push('added', B[j++]);
  }
  while (i < A.length) push('removed', A[i++]);
  while (j < B.length) push('added', B[j++]);
  return out;
}
