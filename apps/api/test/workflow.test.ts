import { beforeAll, describe, expect, it } from 'vitest';
import { adminClient, Client, createWay, publish, sampleGraph, unique, userClient } from './helpers';

/** Phase 1 acceptance scenarios (SPEC §15) for authoring, review and publishing. */
describe('authoring workflow', () => {
  let admin: Client;
  let author: Client;
  let author2: Client;
  let approver: Client;
  let follower: Client;
  let folderId: string;

  beforeAll(async () => {
    admin = await adminClient();
    author = (await userClient(admin, ['author'], 'Author')).client;
    author2 = (await userClient(admin, ['author'], 'Second Author')).client;
    approver = (await userClient(admin, ['approver'], 'Approver')).client;
    follower = (await userClient(admin, ['follower'], 'Follower')).client;
    folderId = (await admin.post('/folders', { name: unique('IT') })).data.id;
  });

  it('blocks submission while the draft has validation errors', async () => {
    const g = sampleGraph();
    delete g.edges.find((e) => e.id === 'e4')!.isDefault;
    const wayId = await createWay(author, folderId, g);
    const r = await author.post(`/ways/${wayId}/reviews`, {});
    expect(r.status).toBe(400);
    expect(r.data.details.map((i: any) => i.code)).toContain('decision-default');
  });

  it('locks the draft to one editor at a time', async () => {
    const wayId = await createWay(author, folderId);
    const r = await author2.post(`/ways/${wayId}/draft/lock`);
    expect(r.status).toBe(409);
    expect(r.data.details).toMatchObject({ code: 'locked', userName: 'Author' });
    expect((await author2.put(`/ways/${wayId}/draft`, { graph: sampleGraph() })).status).toBe(409);
    // Releasing lets the other author in.
    await author.del(`/ways/${wayId}/draft/lock`);
    expect((await author2.post(`/ways/${wayId}/draft/lock`)).status).toBe(200);
  });

  it('runs draft → review → reject → resubmit → approve, with no self-approval', async () => {
    const wayId = await createWay(author, folderId);
    const sub = await author.post(`/ways/${wayId}/reviews`, { note: 'first' });
    expect(sub.status).toBe(200);

    // Draft is locked for editing while in review.
    expect((await author.put(`/ways/${wayId}/draft`, { graph: sampleGraph() })).status).toBe(409);
    expect((await author.post(`/ways/${wayId}/draft/lock`)).status).toBe(409);

    // Followers can't see the unpublished Way; authors can't approve.
    expect((await follower.get(`/ways/${wayId}`)).status).toBe(404);
    expect((await author.post(`/reviews/${sub.data.id}/approve`, {})).status).toBe(403);

    const pending = await approver.get('/reviews?status=pending');
    expect(pending.data.some((r: any) => r.id === sub.data.id)).toBe(true);
    expect((await approver.post(`/reviews/${sub.data.id}/reject`, { comment: '' })).status).toBe(400);
    expect((await approver.post(`/reviews/${sub.data.id}/reject`, { comment: 'Add detail' })).status).toBe(200);

    const way = await author.get(`/ways/${wayId}`);
    expect(way.data.lastDecision).toMatchObject({ status: 'rejected', comment: 'Add detail' });

    await author.post(`/ways/${wayId}/draft/lock`);
    const g = sampleGraph();
    g.nodes.find((n) => n.id === 'mac')!.title = 'macOS steps';
    await author.put(`/ways/${wayId}/draft`, { graph: g });
    const sub2 = await author.post(`/ways/${wayId}/reviews`, {});
    const detail = await approver.get(`/reviews/${sub2.data.id}`);
    expect(detail.data).toMatchObject({ canDecide: true, baseGraph: null });
    const ok = await approver.post(`/reviews/${sub2.data.id}/approve`, {});
    expect(ok.data.version).toBe(1);

    const after = await follower.get(`/ways/${wayId}`);
    expect(after.data).toMatchObject({ latestVersion: 1, canEdit: false });

    const notes = await author.get('/notifications');
    expect(notes.data.items.map((n: any) => n.type)).toEqual(expect.arrayContaining(['review_rejected', 'review_approved']));
  });

  it('rejects a submission with no changes since the published version', async () => {
    const wayId = await createWay(author, folderId);
    await publish(author, approver, wayId);
    const r = await author.post(`/ways/${wayId}/reviews`, {});
    expect(r.status).toBe(400);
    expect(r.data.error).toMatch(/no changes/i);
  });

  it('lets the submitter withdraw a pending review', async () => {
    const wayId = await createWay(author, folderId);
    const sub = await author.post(`/ways/${wayId}/reviews`, {});
    expect((await author.post(`/reviews/${sub.data.id}/withdraw`)).status).toBe(200);
    expect((await author.post(`/ways/${wayId}/draft/lock`)).status).toBe(200);
  });

  it('restores an earlier version into the draft', async () => {
    const wayId = await createWay(author, folderId);
    await publish(author, approver, wayId);
    await author.post(`/ways/${wayId}/draft/lock`);
    const g = sampleGraph();
    g.nodes[0].title = 'Changed';
    await author.put(`/ways/${wayId}/draft`, { graph: g });
    const r = await author.post(`/ways/${wayId}/draft/restore/1`);
    expect(r.status).toBe(200);
    expect((await author.get(`/ways/${wayId}/draft`)).data.graph.nodes[0].title).toBe('Start');
  });

  it('finds published Ways by step content via search', async () => {
    const g = sampleGraph();
    g.nodes.find((n) => n.id === 'mac')!.content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Reconfigure the zebrafish gateway' }] }] };
    const wayId = await createWay(author, folderId, g);
    expect((await follower.get('/search?q=zebrafish')).data).toEqual([]);
    await publish(author, approver, wayId);
    const r = await follower.get('/search?q=zebrafish');
    expect(r.data.map((w: any) => w.id)).toEqual([wayId]);
    expect(r.data[0].snippet).toContain('<<zebrafish>>');
  });

  it('round-trips the flow through Mermaid export and import', async () => {
    const wayId = await createWay(author, folderId);
    await publish(author, approver, wayId);
    const mmd = await author.get(`/ways/${wayId}/export/mermaid?source=latest`);
    expect(mmd.data).toContain('flowchart TD');
    const imp = await author.post(`/ways/${wayId}/draft/import/mermaid`, { text: mmd.data });
    expect(imp.data.graph.nodes.map((n: any) => n.id).sort()).toEqual(sampleGraph().nodes.map((n) => n.id).sort());
    expect(imp.data.graph.edges).toHaveLength(6);
  });

  it('archives a Way so followers no longer see it', async () => {
    const wayId = await createWay(author, folderId);
    await publish(author, approver, wayId);
    expect((await follower.get(`/ways?folderId=${folderId}`)).data.some((w: any) => w.id === wayId)).toBe(true);
    await author.post(`/ways/${wayId}/archive`, { archived: true });
    expect((await follower.get(`/ways?folderId=${folderId}`)).data.some((w: any) => w.id === wayId)).toBe(false);
    expect((await follower.post(`/ways/${wayId}/runs`)).status).toBe(404);
  });
});
