import { describe, expect, it } from 'vitest';
import type { FlowGraph, RunState } from '@ways/schema';
import {
  advance,
  checkExpression,
  coercePrefill,
  diffGraphs,
  diffText,
  evaluateExpression,
  exportMermaid,
  goBack,
  importMermaid,
  initialState,
  pathVariables,
  renderTemplate,
  RunError,
  validateGraph,
  runAdvance,
  runBack,
  runPreviousStep,
  isRunComplete,
  BACK_TO_CALLER,
  MAX_SUBFLOW_DEPTH,
} from './index';

const doc = (...content: any[]) => ({ type: 'doc', content });
const input = (key: string, extra: Record<string, unknown> = {}) => ({ type: 'inputField', attrs: { key, label: key, type: 'text', ...extra } });

/** Start -> Input(os) -> auto decision -> Windows step | Other step -> End(Resolved) */
function sample(): FlowGraph {
  return {
    schemaVersion: 1,
    nodes: [
      { id: 'start', type: 'start', title: 'Start', position: { x: 0, y: 0 } },
      {
        id: 'ask',
        type: 'input',
        title: 'Which OS?',
        position: { x: 0, y: 0 },
        content: doc(input('os', { type: 'select', options: ['Windows', 'Mac'], required: true })),
      },
      { id: 'route', type: 'decision', title: 'Route', decision: { mode: 'automatic' }, position: { x: 0, y: 0 } },
      {
        id: 'win',
        type: 'step',
        title: 'Windows',
        position: { x: 0, y: 0 },
        content: doc({ type: 'checklist', attrs: { items: [{ id: 'c1', text: 'Rebooted', required: true }] } }),
      },
      { id: 'mac', type: 'step', title: 'Mac', position: { x: 0, y: 0 } },
      { id: 'done', type: 'end', title: 'Done', end: { outcome: 'Resolved' }, position: { x: 0, y: 0 } },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'ask' },
      { id: 'e2', source: 'ask', target: 'route' },
      { id: 'e3', source: 'route', target: 'win', condition: 'os == "Windows"' },
      { id: 'e4', source: 'route', target: 'mac', isDefault: true },
      { id: 'e5', source: 'win', target: 'done' },
      { id: 'e6', source: 'mac', target: 'done' },
    ],
  };
}

describe('expressions', () => {
  it('evaluates comparisons, logic and membership', () => {
    const v = { os: 'Windows', version: '11', cost: 1500, urgent: false, issues: ['vpn', 'mail'], user: { name: 'Tim' } };
    expect(evaluateExpression('os == "Windows" && version >= 11', v)).toBe(true);
    expect(evaluateExpression('cost > 1000 || urgent', v)).toBe(true);
    expect(evaluateExpression('!urgent and not (cost < 10)', v)).toBe(true);
    expect(evaluateExpression('"vpn" in issues', v)).toBe(true);
    expect(evaluateExpression('os in ["Mac", "Linux"]', v)).toBe(false);
    expect(evaluateExpression('user.name == "Tim"', v)).toBe(true);
    expect(evaluateExpression('missing > -5', v)).toBe(false);
    expect(evaluateExpression('cost == "1500"', v)).toBe(true);
  });

  it('reports syntax errors instead of evaluating code', () => {
    expect(checkExpression('os = "x"')).toMatch(/==/);
    expect(checkExpression('(a && b')).toMatch(/Expected "\)"/);
    expect(checkExpression('constructor.constructor("x")()')).toBeTruthy();
    expect(checkExpression('a == 1')).toBeNull();
  });
});

describe('templating', () => {
  it('substitutes variables and formats values', () => {
    expect(renderTemplate('Hi {{ user.name }}, OS {{os}}; tags {{tags}}; ok {{ok}}; x{{nope}}', { user: { name: 'Tim' }, os: 'Mac', tags: ['a', 'b'], ok: true })).toBe(
      'Hi Tim, OS Mac; tags a, b; ok Yes; x',
    );
  });
});

describe('validation', () => {
  it('accepts a valid graph', () => {
    expect(validateGraph(sample()).filter((i) => i.level === 'error')).toEqual([]);
  });

  it('flags missing default, unknown variables, dead ends and unreachable nodes', () => {
    const g = sample();
    g.edges = g.edges.filter((e) => e.id !== 'e4' && e.id !== 'e6');
    g.edges.push({ id: 'e7', source: 'route', target: 'mac', condition: 'platform == "Mac"' });
    g.nodes.push({ id: 'orphan', type: 'step', title: 'Orphan', position: { x: 0, y: 0 } });
    const codes = validateGraph(g).map((i) => i.code);
    expect(codes).toContain('decision-default');
    expect(codes).toContain('unknown-variable');
    expect(codes).toContain('dead-end');
    expect(codes).toContain('unreachable');
  });

  it('warns when a variable may be unset on some path', () => {
    const g = sample();
    // Bypass the input step.
    g.edges.push({ id: 'skip', source: 'start', target: 'route' });
    g.nodes.push({ id: 'd0', type: 'decision', title: 'Know OS?', decision: { mode: 'manual' }, position: { x: 0, y: 0 } });
    g.edges = g.edges.filter((e) => e.source !== 'start');
    g.edges.push({ id: 's1', source: 'start', target: 'd0' }, { id: 'y', source: 'd0', target: 'ask', label: 'No' }, { id: 'n', source: 'd0', target: 'route', label: 'Yes' });
    const issues = validateGraph(g);
    expect(issues.find((i) => i.code === 'variable-maybe-unset')?.nodeId).toBe('route');
    expect(issues.filter((i) => i.level === 'error')).toEqual([]);
  });

  it('requires labelled, unique options for manual decisions', () => {
    const g = sample();
    g.nodes.find((n) => n.id === 'route')!.decision = { mode: 'manual' };
    g.edges.find((e) => e.id === 'e3')!.label = 'Go';
    g.edges.find((e) => e.id === 'e4')!.label = 'go';
    expect(validateGraph(g).map((i) => i.code)).toContain('decision-duplicate-label');
  });
});

describe('run engine', () => {
  it('walks the flow, enforces requirements and resolves automatic decisions', () => {
    const g = sample();
    let s = initialState(g);
    s = advance(g, s, undefined).state;
    expect(s.path).toEqual(['start', 'ask']);
    expect(() => advance(g, s, undefined)).toThrow(RunError);

    s = { ...s, variables: { os: 'Windows' } };
    const r = advance(g, s, undefined);
    expect(r.state.path).toEqual(['start', 'ask', 'route', 'win']);
    expect(r.transitions.map((t) => t.type)).toEqual(['enter', 'auto_decision']);
    s = r.state;

    expect(() => advance(g, s, undefined)).toThrow(/Rebooted/);
    s = { ...s, checklist: { c1: true } };
    const fin = advance(g, s, undefined);
    expect(fin.transitions.at(-1)).toMatchObject({ type: 'complete', data: { outcome: 'Resolved' } });
  });

  it('keeps values on back navigation and re-evaluates rules going forward', () => {
    const g = sample();
    let s: RunState = { ...initialState(g), variables: { os: 'Windows' } };
    s = advance(g, advance(g, s, undefined).state, undefined).state;
    expect(() => goBack(g, s, 'route')).toThrow(/Automatic/);
    s = goBack(g, s, 'ask');
    expect(s.path).toEqual(['start', 'ask']);
    expect(s.variables.os).toBe('Windows');
    s = { ...s, variables: { os: 'Mac' } };
    s = advance(g, s, undefined).state;
    expect(s.path.at(-1)).toBe('mac');
    expect(pathVariables(g, s)).toEqual({ os: 'Mac' });
  });

  it('rejects options that are not available from the current step', () => {
    const g = sample();
    expect(() => advance(g, initialState(g), 'e5')).toThrow(/not available/);
  });
});

describe('mermaid', () => {
  it('imports shapes, labels, chains and subgraphs', () => {
    const { graph, warnings } = importMermaid(`
flowchart TD
  A([Begin]) --> B{Is it plugged in?}
  B -->|Yes| C[Restart it]
  B -- No --> D[Plug it in]
  subgraph fix["Fix it"]
    C --> E((Done))
  end
  D --> E
  style A fill:#f9f
`);
    expect(warnings).toEqual([]);
    const byId = Object.fromEntries(graph.nodes.map((n) => [n.id, n]));
    expect(byId.A.type).toBe('start');
    expect(byId.B.type).toBe('decision');
    expect(byId.E.type).toBe('end');
    expect(byId.fix.type).toBe('group');
    expect(byId.C.parentId).toBe('fix');
    expect(graph.edges.map((e) => e.label ?? '')).toEqual(['', 'Yes', 'No', '', '']);
    expect(validateGraph(graph).filter((i) => i.level === 'error')).toEqual([]);
  });

  it('round-trips node and connector styles', () => {
    const g = sample();
    g.nodes.find((n) => n.id === 'win')!.style = { background: '#dcfce7', border: '#16a34a', text: '#14532d', borderWidth: 2, borderPattern: 'dashed', bold: true };
    g.edges.find((e) => e.id === 'e3')!.style = { color: '#dc2626', pattern: 'dotted' };
    const text = exportMermaid(g);
    expect(text).toContain('style win fill:#dcfce7,stroke:#16a34a,color:#14532d,stroke-width:2px,stroke-dasharray:6 4,font-weight:bold');
    const back = importMermaid(text).graph;
    expect(back.nodes.find((n) => n.id === 'win')!.style).toEqual(g.nodes.find((n) => n.id === 'win')!.style);
    expect(back.edges.find((e) => e.source === 'route' && e.target === 'win')!.style).toEqual({ color: '#dc2626', pattern: 'dotted' });
    expect(importMermaid('flowchart TD\n A --> B\n style A fill:#FFF').graph.nodes.find((n) => n.id === 'A')!.style).toEqual({ background: '#ffffff' });
  });

  it('round-trips through export and import', () => {
    const g = sample();
    g.nodes.push({ id: 'grp', type: 'group', title: 'Diagnosis', position: { x: 0, y: 0 }, group: { collapsed: false } });
    g.nodes.find((n) => n.id === 'win')!.parentId = 'grp';
    const text = exportMermaid(g);
    expect(text).toContain('subgraph grp["Diagnosis"]');
    const back = importMermaid(text).graph;
    expect(back.nodes.map((n) => n.id).sort()).toEqual(g.nodes.map((n) => n.id).sort());
    expect(back.edges.map((e) => `${e.source}>${e.target}`).sort()).toEqual(g.edges.map((e) => `${e.source}>${e.target}`).sort());
    expect(back.nodes.find((n) => n.id === 'win')!.parentId).toBe('grp');
    expect(back.nodes.find((n) => n.id === 'ask')!.type).toBe('input');
  });
});

describe('diff', () => {
  it('detects added, removed and changed nodes while ignoring pure moves', () => {
    const a = sample();
    const b = sample();
    b.nodes.find((n) => n.id === 'mac')!.title = 'macOS';
    b.nodes.find((n) => n.id === 'win')!.position = { x: 50, y: 50 };
    b.nodes.find((n) => n.id === 'ask')!.style = { background: '#fef3c7' };
    b.nodes = b.nodes.filter((n) => n.id !== 'done');
    b.nodes.push({ id: 'new', type: 'end', title: 'New', position: { x: 0, y: 0 } });
    const d = diffGraphs(a, b);
    const kind = (id: string) => d.nodes.find((n) => n.id === id)?.kind;
    expect(kind('mac')).toBe('changed');
    expect(kind('win')).toBe('unchanged');
    expect(d.nodes.find((n) => n.id === 'ask')).toMatchObject({ kind: 'changed', fields: ['style'] });
    expect(kind('done')).toBe('removed');
    expect(kind('new')).toBe('added');
  });

  it('diffs text by word', () => {
    expect(diffText('restart the router', 'restart the modem')).toEqual([
      { kind: 'same', text: 'restart the ' },
      { kind: 'removed', text: 'router' },
      { kind: 'added', text: 'modem' },
    ]);
  });
});

describe('coercePrefill', () => {
  const graph: FlowGraph = {
    schemaVersion: 1,
    nodes: [
      { id: 's', type: 'start', title: 'Start', position: { x: 0, y: 0 } },
      {
        id: 'i',
        type: 'input',
        title: 'Details',
        position: { x: 0, y: 0 },
        content: doc(
          input('name'),
          input('count', { type: 'number', min: 0, max: 2 }),
          input('urgent', { type: 'boolean' }),
          input('os', { type: 'select', options: ['Windows', 'Mac'] }),
          input('apps', { type: 'multiselect', options: ['Word', 'Excel', 'Teams'] }),
          input('when', { type: 'date' }),
        ) as any,
      },
      { id: 'e', type: 'end', title: 'End', position: { x: 0, y: 0 } },
    ],
    edges: [],
  };

  it('types values for their input fields and ignores unknown keys', () => {
    expect(coercePrefill(graph, { name: ' Jo ', count: '2', urgent: 'yes', os: 'mac', apps: ['word', 'Teams,excel'], when: '2026-12-14', other: 'x' })).toEqual({
      name: 'Jo',
      count: 2,
      urgent: true,
      os: 'Mac',
      apps: ['Word', 'Teams', 'Excel'],
      when: '2026-12-14',
    });
  });

  it('drops values that do not fit the field', () => {
    expect(coercePrefill(graph, { name: '', count: '3', urgent: 'maybe', os: 'Linux', apps: 'Notepad', when: '14/12/2026' })).toEqual({});
    expect(coercePrefill(graph, { count: 'abc' })).toEqual({});
    expect(coercePrefill(graph, { urgent: '0' })).toEqual({ urgent: false });
  });
});
describe('sub-flows', () => {
  const at = { x: 0, y: 0 };
  /** Child: Start -> Check (device, note) -> auto route -> Fixed | Escalate */
  const child = (): FlowGraph => ({
    schemaVersion: 1,
    nodes: [
      { id: 'cs', type: 'start', title: 'Start', position: at },
      { id: 'check', type: 'input', title: 'Check', position: at, content: doc(input('device', { type: 'select', options: ['Mac', 'Windows'], required: true }), input('note')) },
      { id: 'route', type: 'decision', title: 'Route', decision: { mode: 'automatic' }, position: at },
      { id: 'fixed', type: 'end', title: 'Fixed', end: { outcome: 'Fixed' }, position: at },
      { id: 'esc', type: 'end', title: 'Escalate', end: { outcome: 'Escalate' }, position: at },
    ],
    edges: [
      { id: 'c1', source: 'cs', target: 'check' },
      { id: 'c2', source: 'check', target: 'route' },
      { id: 'c3', source: 'route', target: 'fixed', condition: 'device == "Mac"' },
      { id: 'c4', source: 'route', target: 'esc', isDefault: true },
    ],
  });
  /** Parent: Start -> Ask(os) -> Call child (device <- os; result <- outcome, note <- note) -> Fixed: done | Escalate: escalate */
  const parent = (): FlowGraph => ({
    schemaVersion: 1,
    nodes: [
      { id: 'start', type: 'start', title: 'Start', position: at },
      { id: 'ask', type: 'input', title: 'Which OS?', position: at, content: doc(input('os', { type: 'select', options: ['Mac', 'Windows'], required: true })) },
      {
        id: 'call',
        type: 'subflow',
        title: 'Troubleshoot',
        position: at,
        subflow: { wayId: 'child', inputs: [{ key: 'device', source: 'variable', value: 'os' }], outputs: [{ from: 'outcome', to: 'result' }, { from: 'note', to: 'note' }] },
      },
      { id: 'done', type: 'end', title: 'Done', end: { outcome: 'Resolved' }, position: at },
      { id: 'escalate', type: 'end', title: 'Escalated', end: { outcome: 'Escalated' }, position: at },
    ],
    edges: [
      { id: 'p1', source: 'start', target: 'ask' },
      { id: 'p2', source: 'ask', target: 'call' },
      { id: 'p3', source: 'call', target: 'done', label: 'Fixed' },
      { id: 'p4', source: 'call', target: 'escalate', label: 'Escalate' },
    ],
  });
  const way = { wayId: 'child', version: 3, title: 'Troubleshoot device' };
  const src = (g = child()) => ({ graphOf: (w?: { wayId: string }) => (w ? g : parent()), latest: async () => ({ way, graph: g }) });
  const ask = async (os: string) => {
    let s: RunState = initialState(parent());
    s = (await runAdvance(src(), s, undefined)).state;
    return { ...s, variables: { ...s.variables, os } };
  };

  it('enters the sub-flow with locked parameters and returns values, following the matching exit', async () => {
    const s = await ask('Mac');
    const entered = await runAdvance(src(), s, undefined);
    expect(entered.state).toMatchObject({ way, path: ['cs'], variables: { device: 'Mac' }, locked: ['device'] });
    expect(entered.state.stack).toHaveLength(1);
    expect(entered.transitions.map((t) => t.type)).toEqual(['enter', 'enter_subflow']);

    let r = await runAdvance(src(), entered.state, undefined);
    r = await runAdvance(src(), { ...r.state, variables: { ...r.state.variables, note: 'Rebooted' } }, undefined);
    expect(r.state.way).toBeUndefined();
    expect(r.state.stack).toEqual([]);
    expect(r.state.path).toEqual(['start', 'ask', 'call', 'done']);
    expect(r.state.variables).toMatchObject({ os: 'Mac', result: 'Fixed', note: 'Rebooted' });
    expect(r.transitions.map((t) => t.type)).toEqual(['enter', 'auto_decision', 'return_subflow', 'enter', 'complete']);
    expect(r.transitions[0].data).toMatchObject({ depth: 1, wayTitle: 'Troubleshoot device' });
    expect(isRunComplete(parent(), r.state)).toBe(true);
  });

  it('lets the follower choose when no exit matches the outcome', async () => {
    const g = child();
    g.nodes.find((n) => n.id === 'esc')!.end = { outcome: 'Something else' };
    let r = await runAdvance(src(g), await ask('Windows'), undefined);
    r = await runAdvance(src(g), r.state, undefined);
    r = await runAdvance(src(g), r.state, undefined);
    expect(r.state.path.at(-1)).toBe('call');
    await expect(runAdvance(src(g), r.state, undefined)).rejects.toThrow(/Choose/);
    expect((await runAdvance(src(g), r.state, 'p4')).state.path.at(-1)).toBe('escalate');
  });

  it('goes back across the boundary: out of the sub-flow, and back into a finished one', async () => {
    const entered = (await runAdvance(src(), await ask('Mac'), undefined)).state;
    expect(await runPreviousStep(src(), entered)).toBe(BACK_TO_CALLER);
    const out = await runBack(src(), entered, BACK_TO_CALLER);
    expect(out).toMatchObject({ path: ['start', 'ask'], stack: [] });
    expect(out.way).toBeUndefined();

    let r = await runAdvance(src(), (await runAdvance(src(), entered, undefined)).state, undefined);
    expect(r.state.path.at(-1)).toBe('done');
    expect(await runPreviousStep(src(), r.state)).toBe('call');
    const back = await runBack(src(), r.state, 'call');
    expect(back).toMatchObject({ way, path: ['cs', 'check'], variables: { device: 'Mac' } });
    expect(back.stack![0].path).toEqual(['start', 'ask', 'call']);
    // Finishing again returns as before.
    r = await runAdvance(src(), back, undefined);
    expect(r.state.path).toEqual(['start', 'ask', 'call', 'done']);
  });

  it('limits nesting depth', async () => {
    const loop = parent();
    const deep = { graphOf: () => loop, latest: async () => ({ way: { ...way, wayId: 'self' }, graph: loop }) };
    let s: RunState = { ...(await ask('Mac')), stack: Array.from({ length: MAX_SUBFLOW_DEPTH }, () => ({ path: ['start'], edgePath: [], variables: {}, checklist: {} })) };
    await expect(runAdvance(deep, s, undefined)).rejects.toThrow(/nested/);
  });

  it('validates sub-flow nodes against the called Way', () => {
    const info = { title: 'Troubleshoot device', inputs: [{ key: 'device', label: 'Device', type: 'select' as const, options: ['Mac', 'Windows'] }, { key: 'note', label: 'Note', type: 'text' as const }], outcomes: ['Fixed', 'Escalate'], calls: [] };
    const codes = (g: FlowGraph, opts = {}) => validateGraph(g, opts).map((i) => i.code);
    expect(codes(parent(), { wayId: 'parent', subflows: { child: info } })).toEqual([]);
    expect(codes(parent(), { wayId: 'parent', subflows: { child: null } })).toContain('subflow-unpublished');
    expect(codes(parent(), { wayId: 'parent', subflows: { child: { ...info, calls: ['parent'] } } })).toContain('subflow-cycle');
    const g = parent();
    const node = g.nodes.find((n) => n.id === 'call')!;
    node.subflow = { wayId: 'child', inputs: [{ key: 'device', source: 'value', value: 'Linux' }, { key: 'gone', source: 'value', value: 'x' }], outputs: [{ from: 'missing', to: 'x' }] };
    g.edges.find((e) => e.id === 'p4')!.label = 'Nope';
    expect(codes(g, { subflows: { child: info } })).toEqual(expect.arrayContaining(['subflow-input-value', 'subflow-input-unknown', 'subflow-output-unknown', 'subflow-exit-unknown']));
    node.subflow = { wayId: '', inputs: [], outputs: [] };
    expect(codes(g)).toContain('subflow-no-way');
    // Return values define parent variables for later conditions/templates.
    const h = parent();
    h.nodes.find((n) => n.id === 'done')!.content = doc({ type: 'paragraph', content: [{ type: 'text', text: 'Result: {{result}}' }] });
    expect(codes(h)).not.toContain('unknown-variable');
  });
});