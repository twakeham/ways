import type { EdgeStyle, FlowEdge, FlowGraph, FlowNode, NodeStyle, NodeType } from '@ways/schema';

// ---------- Export ----------

function mermaidId(id: string, used: Map<string, string>): string {
  if (used.has(id)) return used.get(id)!;
  let base = id.replace(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z_]/.test(base)) base = `n_${base}`;
  if (['end', 'subgraph', 'graph', 'flowchart', 'style', 'class', 'click'].includes(base.toLowerCase())) base = `${base}_`;
  let candidate = base;
  let i = 2;
  const taken = new Set(used.values());
  while (taken.has(candidate)) candidate = `${base}_${i++}`;
  used.set(id, candidate);
  return candidate;
}

const esc = (s: string) => `"${s.replace(/"/g, '#quot;').replace(/\n/g, ' ')}"`;

function shape(n: FlowNode): string {
  const t = esc(n.title || n.id);
  switch (n.type) {
    case 'start':
    case 'end':
      return `([${t}])`;
    case 'decision':
      return `{${t}}`;
    case 'input':
      return `[/${t}/]`;
    case 'subflow':
      return `[[${t}]]`;
    case 'note':
      return `>${t}]`;
    default:
      return `[${t}]`;
  }
}

export function exportMermaid(graph: FlowGraph): string {
  const ids = new Map<string, string>();
  const lines = ['flowchart TD'];
  const children = new Map<string | undefined, FlowNode[]>();
  for (const n of graph.nodes) (children.get(n.parentId) ?? children.set(n.parentId, []).get(n.parentId)!).push(n);

  const emit = (parent: string | undefined, indent: string) => {
    for (const n of children.get(parent) ?? []) {
      if (n.type === 'group') {
        lines.push(`${indent}subgraph ${mermaidId(n.id, ids)}[${esc(n.title || 'Group')}]`);
        emit(n.id, indent + '  ');
        lines.push(`${indent}end`);
      } else {
        lines.push(`${indent}${mermaidId(n.id, ids)}${shape(n)}`);
      }
    }
  };
  emit(undefined, '  ');

  for (const e of graph.edges) {
    const label = e.label?.trim() || (e.isDefault ? 'otherwise' : e.condition?.trim()) || '';
    const arrow = label ? `-->|${esc(label)}|` : '-->';
    lines.push(`  ${mermaidId(e.source, ids)} ${arrow} ${mermaidId(e.target, ids)}`);
  }
  for (const n of graph.nodes) {
    const css = nodeStyleCss(n);
    if (css) lines.push(`  style ${mermaidId(n.id, ids)} ${css}`);
  }
  graph.edges.forEach((e, i) => {
    const parts = [e.style?.color && `stroke:${e.style.color}`, e.style?.pattern && e.style.pattern !== 'solid' && `stroke-dasharray:${DASH[e.style.pattern]}`].filter(Boolean);
    if (parts.length) lines.push(`  linkStyle ${i} ${parts.join(',')}`);
  });
  return lines.join('\n') + '\n';
}

const DASH: Record<string, string> = { dashed: '6 4', dotted: '1 4' };

function nodeStyleCss(n: FlowNode): string {
  const s = n.style;
  if (!s) return '';
  return [
    s.background && `fill:${s.background}`,
    s.border && `stroke:${s.border}`,
    s.text && `color:${s.text}`,
    s.borderWidth && `stroke-width:${s.borderWidth}px`,
    s.borderPattern && s.borderPattern !== 'solid' && `stroke-dasharray:${DASH[s.borderPattern]}`,
    s.bold && 'font-weight:bold',
  ]
    .filter(Boolean)
    .join(',');
}

/** Parses Mermaid `style`/`linkStyle` declarations ("fill:#fff,stroke:#000"). */
function parseCss(decl: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of decl.split(',')) {
    const i = part.indexOf(':');
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
  }
  return out;
}

const hex = (v: string | undefined) => {
  if (!v) return undefined;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v.trim());
  if (!m) return undefined;
  const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  return `#${h.toLowerCase()}`;
};
const pattern = (dash: string | undefined): 'dashed' | 'dotted' | undefined => {
  if (!dash) return undefined;
  const first = Number(dash.trim().split(/[\s,]+/)[0]);
  return first <= 2 ? 'dotted' : 'dashed';
};

// ---------- Import ----------

export interface MermaidImportResult {
  graph: FlowGraph;
  warnings: string[];
}

type Shape = 'rect' | 'round' | 'stadium' | 'subroutine' | 'diamond' | 'hexagon' | 'circle' | 'parallelogram' | 'asym' | 'cylinder';

const SHAPES: { open: string; close: string; shape: Shape }[] = [
  { open: '(((', close: ')))', shape: 'circle' },
  { open: '([', close: '])', shape: 'stadium' },
  { open: '[[', close: ']]', shape: 'subroutine' },
  { open: '[(', close: ')]', shape: 'cylinder' },
  { open: '((', close: '))', shape: 'circle' },
  { open: '{{', close: '}}', shape: 'hexagon' },
  { open: '[/', close: '/]', shape: 'parallelogram' },
  { open: '[\\', close: '\\]', shape: 'parallelogram' },
  { open: '[/', close: '\\]', shape: 'parallelogram' },
  { open: '[\\', close: '/]', shape: 'parallelogram' },
  { open: '[', close: ']', shape: 'rect' },
  { open: '(', close: ')', shape: 'round' },
  { open: '{', close: '}', shape: 'diamond' },
  { open: '>', close: ']', shape: 'asym' },
];

const unquote = (s: string) => {
  let t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) t = t.slice(1, -1);
  return t.replace(/#quot;/g, '"').replace(/<br\s*\/?>/gi, ' ').trim();
};

interface RawNode {
  id: string;
  label?: string;
  shape?: Shape;
  parent?: string;
}

const ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_\-.]*/;
const ARROW_RE = /^(<?)(-{2,}>|-{3,}|={2,}>|={3,}|-\.+->|-\.+-|~~~|--[ox]|-{2,}[ox])/;

class StatementParser {
  pos = 0;
  constructor(private s: string) {}
  ws() {
    while (this.pos < this.s.length && /\s/.test(this.s[this.pos])) this.pos++;
  }
  done() {
    this.ws();
    return this.pos >= this.s.length;
  }
  nodeRef(): RawNode | null {
    this.ws();
    const m = ID_RE.exec(this.s.slice(this.pos));
    if (!m) return null;
    let id = m[0];
    // Trailing dashes/dots belong to a following arrow (e.g. "A-->B").
    while (/[-.]$/.test(id)) id = id.slice(0, -1);
    this.pos += id.length;
    const rest = this.s.slice(this.pos);
    for (const sh of SHAPES) {
      if (rest.startsWith(sh.open)) {
        const start = this.pos + sh.open.length;
        let end = -1;
        if (this.s[start] === '"') {
          const q = this.s.indexOf('"', start + 1);
          if (q >= 0 && this.s.startsWith(sh.close, q + 1)) end = q + 1;
        }
        if (end < 0) end = this.s.indexOf(sh.close, start);
        if (end < 0) continue;
        const label = unquote(this.s.slice(start, end));
        this.pos = end + sh.close.length;
        return { id, label, shape: sh.shape };
      }
    }
    return { id };
  }
  nodeGroup(): RawNode[] | null {
    const first = this.nodeRef();
    if (!first) return null;
    const out = [first];
    for (;;) {
      this.ws();
      if (this.s[this.pos] !== '&') break;
      this.pos++;
      const n = this.nodeRef();
      if (!n) break;
      out.push(n);
    }
    return out;
  }
  link(): { label?: string } | null {
    this.ws();
    const rest = this.s.slice(this.pos);
    // Text form: A -- text --> B / A == text ==> B / A -. text .-> B
    const textForm = /^(--|==|-\.)\s*([^->=|][^>]*?)\s*(-->|==>|\.->)/.exec(rest);
    if (textForm && !ARROW_RE.exec(rest)?.[0].endsWith('>')) {
      this.pos += textForm[0].length;
      return { label: unquote(textForm[2]) };
    }
    const m = ARROW_RE.exec(rest);
    if (!m) return null;
    this.pos += m[0].length;
    this.ws();
    if (this.s[this.pos] === '|') {
      const end = this.s.indexOf('|', this.pos + 1);
      if (end > 0) {
        const label = unquote(this.s.slice(this.pos + 1, end));
        this.pos = end + 1;
        return { label };
      }
    }
    return {};
  }
}

function splitStatements(src: string): string[] {
  const out: string[] = [];
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.replace(/%%.*$/, '');
    let cur = '';
    let quote = false;
    for (const ch of line) {
      if (ch === '"') quote = !quote;
      if (ch === ';' && !quote) {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    out.push(cur);
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

export function importMermaid(src: string): MermaidImportResult {
  const warnings: string[] = [];
  const nodes = new Map<string, RawNode>();
  const groups = new Map<string, { id: string; title: string; parent?: string }>();
  const edges: { source: string; target: string; label?: string; style?: EdgeStyle }[] = [];
  const nodeStyles = new Map<string, NodeStyle>();
  const linkStyles: { indices: number[] | 'default'; style: EdgeStyle }[] = [];
  const stack: string[] = [];
  let header = false;

  const upsert = (n: RawNode) => {
    const parent = stack[stack.length - 1];
    if (groups.has(n.id)) return;
    const ex = nodes.get(n.id);
    if (ex) {
      if (n.label !== undefined) ex.label = n.label;
      if (n.shape) ex.shape = n.shape;
      // Mermaid places a node in the subgraph where it is mentioned, even if declared earlier.
      if (parent) ex.parent = parent;
    } else nodes.set(n.id, { ...n, parent });
  };

  for (const stmt of splitStatements(src)) {
    if (/^(flowchart|graph)\b/i.test(stmt)) {
      header = true;
      continue;
    }
    if (/^subgraph\b/i.test(stmt)) {
      const rest = stmt.replace(/^subgraph\s*/i, '');
      let id: string;
      let title: string;
      const m = /^([A-Za-z0-9_\-.]+)\s*\[(.*)\]\s*$/.exec(rest);
      if (m) {
        id = m[1];
        title = unquote(m[2]);
      } else if (/^[A-Za-z0-9_\-.]+$/.test(rest)) {
        id = rest;
        title = rest;
      } else {
        title = unquote(rest) || 'Group';
        id = `group_${groups.size + 1}`;
      }
      groups.set(id, { id, title, parent: stack[stack.length - 1] });
      stack.push(id);
      continue;
    }
    if (/^end$/i.test(stmt)) {
      if (!stack.length) warnings.push('Unmatched "end" ignored');
      stack.pop();
      continue;
    }
    const styleStmt = /^style\s+(\S+)\s+(.+)$/.exec(stmt);
    if (styleStmt) {
      const css = parseCss(styleStmt[2]);
      const width = parseInt(css['stroke-width'] ?? '', 10);
      const s: NodeStyle = {
        background: hex(css.fill),
        border: hex(css.stroke),
        text: hex(css.color),
        borderWidth: width >= 1 && width <= 4 ? width : undefined,
        borderPattern: pattern(css['stroke-dasharray']),
        bold: css['font-weight'] === 'bold' || undefined,
      };
      const clean = Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) as NodeStyle;
      if (Object.keys(clean).length) nodeStyles.set(styleStmt[1], clean);
      continue;
    }
    const linkStmt = /^linkStyle\s+(default|[\d,\s]+?)\s+([^\d,\s].*)$/.exec(stmt);
    if (linkStmt) {
      const css = parseCss(linkStmt[2]);
      const style = Object.fromEntries(Object.entries({ color: hex(css.stroke), pattern: pattern(css['stroke-dasharray']) }).filter(([, v]) => v !== undefined)) as EdgeStyle;
      if (Object.keys(style).length)
        linkStyles.push({ indices: linkStmt[1] === 'default' ? 'default' : linkStmt[1].split(',').map((x) => Number(x.trim())), style });
      continue;
    }
    if (/^(direction|classDef|class|style|linkStyle|click)\b/.test(stmt)) continue;

    const p = new StatementParser(stmt);
    let left = p.nodeGroup();
    if (!left) {
      warnings.push(`Could not understand: ${stmt}`);
      continue;
    }
    left.forEach(upsert);
    let ok = true;
    while (!p.done()) {
      const l = p.link();
      if (!l) {
        ok = false;
        break;
      }
      const right = p.nodeGroup();
      if (!right) {
        ok = false;
        break;
      }
      right.forEach(upsert);
      for (const a of left) for (const b of right) edges.push({ source: a.id, target: b.id, label: l.label || undefined });
      left = right;
    }
    if (!ok) warnings.push(`Partially understood: ${stmt}`);
  }
  if (!header) warnings.push('Missing "flowchart" header; assumed top-down flowchart');

  for (const ls of linkStyles) {
    const targets = ls.indices === 'default' ? edges : ls.indices.map((i) => edges[i]).filter(Boolean);
    for (const e of targets) e.style = { ...e.style, ...ls.style };
  }

  // Edges into/out of subgraph ids are not supported in Ways.
  const validEdges = edges.filter((e) => {
    if (groups.has(e.source) || groups.has(e.target)) {
      warnings.push(`Connection ${e.source} → ${e.target} links a subgraph directly and was skipped`);
      return false;
    }
    return true;
  });

  const incoming = new Map<string, number>();
  const outgoingCount = new Map<string, number>();
  for (const e of validEdges) {
    incoming.set(e.target, (incoming.get(e.target) ?? 0) + 1);
    outgoingCount.set(e.source, (outgoingCount.get(e.source) ?? 0) + 1);
  }

  const typeFor = (n: RawNode): NodeType => {
    switch (n.shape) {
      case 'diamond':
      case 'hexagon':
        return 'decision';
      case 'parallelogram':
        return 'input';
      case 'subroutine':
        return 'subflow';
      case 'asym':
        return 'note';
      default:
        return 'step';
    }
  };

  const raw = [...nodes.values()];
  const typed = new Map(raw.map((n) => [n.id, typeFor(n)]));
  const connected = (id: string) => (incoming.get(id) ?? 0) + (outgoingCount.get(id) ?? 0) > 0;

  // Start: stadium/circle without incoming, else first node without incoming, else first node.
  const candidates = raw.filter((n) => typed.get(n.id) !== 'note' && !(incoming.get(n.id) ?? 0));
  const start = candidates.find((n) => n.shape === 'stadium' || n.shape === 'circle') ?? candidates[0] ?? raw.find((n) => typed.get(n.id) !== 'note');
  if (start) typed.set(start.id, 'start');
  for (const n of raw) {
    const t = typed.get(n.id)!;
    if (n.id !== start?.id && t !== 'note' && t !== 'decision' && !(outgoingCount.get(n.id) ?? 0) && connected(n.id)) typed.set(n.id, 'end');
    if (n.id !== start?.id && !connected(n.id) && t !== 'note') warnings.push(`"${n.label ?? n.id}" is not connected`);
  }

  const flowNodes: FlowNode[] = [];
  for (const g of groups.values()) {
    const style = nodeStyles.get(g.id);
    flowNodes.push({ id: g.id, type: 'group', title: g.title, position: { x: 0, y: 0 }, parentId: g.parent, group: { collapsed: false }, size: { w: 300, h: 200 }, ...(style ? { style } : {}) });
  }
  for (const n of raw) {
    const type = typed.get(n.id)!;
    const node: FlowNode = { id: n.id, type, title: n.label ?? n.id, position: { x: 0, y: 0 }, parentId: n.parent };
    if (type === 'decision') node.decision = { mode: 'manual' };
    if (type === 'end') node.end = { outcome: n.label ?? 'Completed' };
    const style = nodeStyles.get(n.id);
    if (style) node.style = style;
    flowNodes.push(node);
  }
  const flowEdges: FlowEdge[] = validEdges.map((e, i) => ({
    id: `e${i + 1}_${e.source}_${e.target}`,
    source: e.source,
    target: e.target,
    ...(e.label ? { label: e.label } : {}),
    ...(e.style ? { style: e.style } : {}),
  }));

  // Groups must precede their children (React Flow requirement).
  flowNodes.sort((a, b) => (a.type === 'group' ? 0 : 1) - (b.type === 'group' ? 0 : 1));
  return { graph: { schemaVersion: 1, nodes: flowNodes, edges: flowEdges }, warnings };
}
