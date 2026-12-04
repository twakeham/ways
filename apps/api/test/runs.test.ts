import { beforeAll, describe, expect, it } from 'vitest';
import { runMaintenance } from '../src/jobs';
import { adminClient, Client, createWay, prisma, publish, sampleGraph, unique, userClient } from './helpers';

describe('runs', () => {
  let admin: Client;
  let author: Client;
  let follower: Client;
  let other: Client;
  let wayId: string;

  beforeAll(async () => {
    admin = await adminClient();
    author = (await userClient(admin, ['author'])).client;
    follower = (await userClient(admin, ['follower'], 'Follower')).client;
    other = (await userClient(admin, ['follower'], 'Other')).client;
    const folderId = (await admin.post('/folders', { name: unique('Runs') })).data.id;
    wayId = await createWay(author, folderId);
    await publish(author, admin, wayId);
  });

  async function start(client = follower) {
    const r = await client.post(`/ways/${wayId}/runs`);
    expect(r.status).toBe(200);
    return r.data.id as string;
  }

  it("applies the Way's layout mode to published versions and runs immediately (not versioned)", async () => {
    const id = await start();
    expect((await follower.get(`/runs/${id}`)).data.graph.layout.mode).toBe('auto');
    expect((await follower.patch(`/ways/${wayId}`, { layoutMode: 'manual' })).status).toBe(403);
    await author.patch(`/ways/${wayId}`, { layoutMode: 'manual' });
    expect((await follower.get(`/runs/${id}`)).data.graph.layout.mode).toBe('manual');
    expect((await follower.get(`/ways/${wayId}/versions/1`)).data.graph.layout.mode).toBe('manual');
    expect((await follower.get(`/ways/${wayId}`)).data).toMatchObject({ layoutMode: 'manual', latestVersion: 1 });
    await author.patch(`/ways/${wayId}`, { layoutMode: 'auto' });
  });

  it('enforces required inputs and checklists, and routes automatic decisions', async () => {
    const id = await start();
    expect((await follower.post(`/runs/${id}/advance`)).data.state.path).toEqual(['start', 'ask']);
    const blocked = await follower.post(`/runs/${id}/advance`);
    expect(blocked.status).toBe(400);
    expect(blocked.data.details.code).toBe('requirements');

    await follower.patch(`/runs/${id}/state`, { variables: { os: 'Windows' } });
    const r = await follower.post(`/runs/${id}/advance`);
    expect(r.data.state.path).toEqual(['start', 'ask', 'route', 'win']);
    expect(r.data.transitions.map((t: any) => t.type)).toEqual(['enter', 'auto_decision']);

    expect((await follower.post(`/runs/${id}/advance`)).data.error).toMatch(/Rebooted/);
    await follower.patch(`/runs/${id}/state`, { checklist: { c1: true } });
    const done = await follower.post(`/runs/${id}/advance`);
    expect(done.data.status).toBe('completed');

    const run = await follower.get(`/runs/${id}`);
    expect(run.data).toMatchObject({ status: 'completed', outcome: 'Resolved', version: 1 });
    expect(run.data.events.map((e: any) => e.type)).toEqual(['enter', 'enter', 'enter', 'auto_decision', 'enter', 'complete']);
    // Completed runs are read-only.
    expect((await follower.post(`/runs/${id}/back`, { nodeId: 'ask' })).status).toBe(409);
  });

  it('keeps answers when going back and re-evaluates rules going forward', async () => {
    const id = await start();
    await follower.post(`/runs/${id}/advance`);
    await follower.patch(`/runs/${id}/state`, { variables: { os: 'Windows' } });
    await follower.post(`/runs/${id}/advance`);
    expect((await follower.post(`/runs/${id}/back`, { nodeId: 'route' })).status).toBe(400); // automatic decisions can't be revisited
    const back = await follower.post(`/runs/${id}/back`, { nodeId: 'ask' });
    expect(back.data.state).toMatchObject({ path: ['start', 'ask'], variables: { os: 'Windows' } });
    await follower.patch(`/runs/${id}/state`, { variables: { os: 'Mac' } });
    expect((await follower.post(`/runs/${id}/advance`)).data.state.path.at(-1)).toBe('mac');
  });

  it('prefills inputs from variables given when starting (deep links), coercing and filtering them', async () => {
    const r = await follower.post(`/ways/${wayId}/runs`, { variables: { os: 'mac', unknown: 'x' } });
    expect(r.status).toBe(200);
    const run = (await follower.get(`/runs/${r.data.id}`)).data;
    expect(run.state.variables).toEqual({ os: 'Mac' });
    // The prefilled answer satisfies the required input and drives the automatic decision.
    await follower.post(`/runs/${r.data.id}/advance`);
    expect((await follower.post(`/runs/${r.data.id}/advance`)).data.state.path.at(-1)).toBe('mac');
    // Values that don't match the field are dropped.
    const bad = await follower.post(`/ways/${wayId}/runs`, { variables: { os: 'Linux' } });
    expect((await follower.get(`/runs/${bad.data.id}`)).data.state.variables).toEqual({});
  });

  it('ignores unknown variables and checklist items', async () => {
    const id = await start();
    const r = await follower.patch(`/runs/${id}/state`, { variables: { os: 'Mac', injected: 'x' }, checklist: { c1: true, bogus: true } });
    expect(r.data.state.variables).toEqual({ os: 'Mac' });
    expect(r.data.state.checklist).toEqual({ c1: true });
  });

  it("protects runs from other users; authors with edit access can view but not change them", async () => {
    const id = await start();
    expect((await other.get(`/runs/${id}`)).status).toBe(404);
    expect((await other.post(`/runs/${id}/advance`)).status).toBe(403);
    expect((await author.get(`/runs/${id}`)).data.isOwner).toBe(false);
    expect((await author.post(`/runs/${id}/advance`)).status).toBe(403);
    const history = await author.get(`/ways/${wayId}/runs`);
    expect(history.data.some((r: any) => r.id === id)).toBe(true);
  });

  it('keeps in-progress runs on their version and starts new runs on the latest, with optional prefill', async () => {
    const id = await start();
    await follower.post(`/runs/${id}/advance`);
    await follower.patch(`/runs/${id}/state`, { variables: { os: 'Mac' } });

    await author.post(`/ways/${wayId}/draft/lock`);
    const g = sampleGraph();
    g.nodes[0].title = 'Begin';
    await author.put(`/ways/${wayId}/draft`, { graph: g });
    expect(await publish(author, admin, wayId)).toBe(2);

    await follower.post(`/runs/${id}/advance`);
    const finished = await follower.post(`/runs/${id}/advance`);
    expect(finished.data.status).toBe('completed');
    expect((await follower.get(`/runs/${id}`)).data.version).toBe(1);

    const again = await follower.post(`/ways/${wayId}/runs`, { prefillFromRunId: id });
    const run2 = await follower.get(`/runs/${again.data.id}`);
    expect(run2.data).toMatchObject({ version: 2, state: { variables: { os: 'Mac' } } });
    // Can't prefill from someone else's run.
    expect((await other.post(`/ways/${wayId}/runs`, { prefillFromRunId: id })).status).toBe(404);
  });

  it('lists my runs with their current step', async () => {
    const id = await start();
    const mine = await follower.get('/runs?status=in_progress');
    expect(mine.data.find((r: any) => r.id === id)).toMatchObject({ currentStepTitle: expect.any(String), status: 'in_progress' });
    await follower.post(`/runs/${id}/abandon`);
    expect((await follower.get(`/runs/${id}`)).data.status).toBe('abandoned');
    // Someone else can't abandon my run.
    const mine2 = await start();
    expect((await other.post(`/runs/${mine2}/abandon`)).status).toBe(403);
  });

  it('marks runs inactive for over a week as abandoned', async () => {
    const [stale, fresh] = [await start(), await start()];
    const DAY = 86_400_000;
    await prisma.run.update({ where: { id: stale }, data: { updatedAt: new Date(Date.now() - 8 * DAY) } });
    await prisma.run.update({ where: { id: fresh }, data: { updatedAt: new Date(Date.now() - 6 * DAY) } });
    await runMaintenance(() => {});
    expect((await follower.get(`/runs/${stale}`)).data.status).toBe('abandoned');
    expect((await follower.get(`/runs/${fresh}`)).data.status).toBe('in_progress');
  });

  it('lets editors turn "Continue where you left off" on for a Way (off by default)', async () => {
    expect((await follower.get(`/ways/${wayId}`)).data.allowResume).toBe(false);
    expect((await follower.patch(`/ways/${wayId}`, { allowResume: true })).status).toBe(403);
    await author.patch(`/ways/${wayId}`, { allowResume: true });
    expect((await follower.get(`/ways/${wayId}`)).data.allowResume).toBe(true);
  });
});
