import { beforeAll, describe, expect, it } from 'vitest';
import type { FlowGraph } from '@ways/schema';
import { adminClient, Client, createWay, publish, sampleGraph, unique, userClient } from './helpers';

const at = { x: 0, y: 0 };
const doc = (...content: unknown[]) => ({ type: 'doc', content }) as any;

/** Parent: Start → Ask(platform) → Sub-flow (os ← platform; result ← outcome, picked ← os) → End. */
function parentGraph(childId: string): FlowGraph {
  return {
    schemaVersion: 1,
    nodes: [
      { id: 'start', type: 'start', title: 'Start', position: at },
      { id: 'ask', type: 'input', title: 'Platform', position: at, content: doc({ type: 'inputField', attrs: { key: 'platform', label: 'Platform', type: 'select', options: ['Windows', 'Mac'], required: true } }) },
      {
        id: 'call',
        type: 'subflow',
        title: 'Troubleshoot',
        position: at,
        subflow: { wayId: childId, inputs: [{ key: 'os', source: 'variable', value: 'platform' }], outputs: [{ from: 'outcome', to: 'result' }, { from: 'os', to: 'picked' }] },
      },
      { id: 'done', type: 'end', title: 'Done', end: { outcome: 'All done' }, position: at, content: doc({ type: 'paragraph', content: [{ type: 'text', text: '{{result}}' }] }) },
    ],
    edges: [
      { id: 'p1', source: 'start', target: 'ask' },
      { id: 'p2', source: 'ask', target: 'call' },
      { id: 'p3', source: 'call', target: 'done' },
    ],
  };
}

/** Sub-flows (SPEC §5.7, §10.2). */
describe('sub-flows', () => {
  let admin: Client;
  let author: Client;
  let follower: Client;
  let childId: string;
  let parentId: string;

  beforeAll(async () => {
    admin = await adminClient();
    author = (await userClient(admin, ['author'])).client;
    follower = (await userClient(admin, ['follower'], 'Follower')).client;
    const open = (await admin.post('/folders', { name: unique('Processes') })).data.id;
    // The called Way lives in a folder followers can't see.
    const blocks = (await admin.post('/folders', { name: unique('Building blocks') })).data.id;
    const authorId = (await author.get('/auth/me')).data.user.id;
    await admin.put(`/folders/${blocks}/permissions`, { inheritPermissions: false, permissions: [{ principalType: 'user', principalId: authorId, level: 'edit' }] });
    childId = await createWay(author, blocks, sampleGraph(), 'Troubleshoot OS');
    parentId = await createWay(author, open, parentGraph(childId));
  });

  const start = async () => (await follower.post(`/ways/${parentId}/runs`)).data.id as string;

  it("won't publish a parent whose sub-flow isn't published, and reports what the called Way offers", async () => {
    const issues = (await author.post(`/ways/${parentId}/draft/validate`)).data;
    expect(issues.map((i: any) => i.code)).toContain('subflow-unpublished');
    expect((await author.post(`/ways/${parentId}/reviews`, {})).status).toBe(400);

    await publish(author, admin, childId);
    const info = (await author.get(`/ways/${parentId}/subflow-info?ids=${childId}`)).data[childId];
    expect(info).toMatchObject({ title: 'Troubleshoot OS', outcomes: ['Resolved'], calls: [] });
    expect(info.inputs.map((f: any) => f.key)).toEqual(['os']);
    expect((await author.post(`/ways/${parentId}/draft/validate`)).data).toEqual([]);
    await publish(author, admin, parentId);
  });

  it('runs the sub-flow inside the parent run (even without folder access), with locked parameters and return values', async () => {
    expect((await follower.get(`/ways/${childId}`)).status).toBe(404);
    const id = await start();
    await follower.post(`/runs/${id}/advance`);
    await follower.patch(`/runs/${id}/state`, { variables: { platform: 'Mac' } });
    const entered = (await follower.post(`/runs/${id}/advance`)).data;
    expect(entered.state).toMatchObject({ path: ['start'], variables: { os: 'Mac' }, locked: ['os'], way: { wayId: childId, version: 1 } });
    expect(entered.graph.nodes.some((n: any) => n.id === 'mac')).toBe(true);
    expect(entered.trail).toMatchObject([{ path: ['start', 'ask', 'call'], wayId: null }]);
    expect(entered.previousStep).toBe('..');

    // Supplied parameters can't be changed by the follower.
    await follower.patch(`/runs/${id}/state`, { variables: { os: 'Windows' } });
    const run = (await follower.get(`/runs/${id}`)).data;
    expect(run.state.variables.os).toBe('Mac');
    expect(run.trail).toHaveLength(1);

    let r = (await follower.post(`/runs/${id}/advance`)).data; // → ask (os already answered)
    r = (await follower.post(`/runs/${id}/advance`)).data; // → route (auto) → mac
    expect(r.state.path.at(-1)).toBe('mac');
    r = (await follower.post(`/runs/${id}/advance`)).data; // → ok (End) → returns → done
    expect(r).toMatchObject({ status: 'completed', state: { path: ['start', 'ask', 'call', 'done'], variables: { platform: 'Mac', result: 'Resolved', picked: 'Mac' } } });
    expect(r.trail).toEqual([]);
    const done = (await follower.get(`/runs/${id}`)).data;
    expect(done).toMatchObject({ status: 'completed', outcome: 'All done' });
    expect(done.events.filter((e: any) => e.data?.depth === 1).length).toBeGreaterThan(0);
  });

  it('goes back out of, and back into, a sub-flow', async () => {
    const id = await start();
    await follower.post(`/runs/${id}/advance`);
    await follower.patch(`/runs/${id}/state`, { variables: { platform: 'Windows' } });
    await follower.post(`/runs/${id}/advance`);
    const out = (await follower.post(`/runs/${id}/back`, { nodeId: '..' })).data;
    expect(out.state).toMatchObject({ path: ['start', 'ask'], stack: [] });
    expect(out.trail).toEqual([]);
    await follower.post(`/runs/${id}/advance`);
    await follower.post(`/runs/${id}/advance`);
    await follower.post(`/runs/${id}/advance`);
    await follower.patch(`/runs/${id}/state`, { checklist: { c1: true } });
    const finished = (await follower.post(`/runs/${id}/advance`)).data;
    expect(finished.status).toBe('completed');
  });

  it('uses the latest published version of the sub-flow when the follower enters it', async () => {
    const id = await start();
    const g = sampleGraph();
    g.nodes.find((n) => n.id === 'mac')!.title = 'Mac steps (v2)';
    await author.post(`/ways/${childId}/draft/lock`);
    await author.put(`/ways/${childId}/draft`, { graph: g });
    await publish(author, admin, childId);
    await follower.post(`/runs/${id}/advance`);
    await follower.patch(`/runs/${id}/state`, { variables: { platform: 'Mac' } });
    const entered = (await follower.post(`/runs/${id}/advance`)).data;
    expect(entered.state.way.version).toBe(2);
    expect(entered.graph.nodes.find((n: any) => n.id === 'mac').title).toBe('Mac steps (v2)');
  });

  it('serves called graphs for previews only through the parent, and rejects cycles', async () => {
    expect((await follower.get(`/ways/${parentId}/subflow-graph/${childId}`)).data.way).toMatchObject({ wayId: childId, title: 'Troubleshoot OS' });
    expect((await follower.get(`/ways/${parentId}/subflow-graph/nope`)).status).toBe(404);

    // Make the child call the parent: the child's own validation reports a cycle.
    const cyc = sampleGraph();
    cyc.nodes.push({ id: 'again', type: 'subflow', title: 'Again', position: at, subflow: { wayId: parentId, inputs: [], outputs: [] } });
    cyc.edges = cyc.edges.map((e) => (e.id === 'e6' ? { ...e, target: 'again' } : e));
    cyc.edges.push({ id: 'e7', source: 'again', target: 'ok' });
    await author.post(`/ways/${childId}/draft/lock`);
    await author.put(`/ways/${childId}/draft`, { graph: cyc });
    expect((await author.post(`/ways/${childId}/draft/validate`)).data.map((i: any) => i.code)).toContain('subflow-cycle');
  });
});
