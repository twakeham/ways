import { beforeAll, describe, expect, it } from 'vitest';
import { adminClient, Client, createWay, publish, sampleGraph, unique, userClient } from './helpers';

// 1×1 transparent PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe('assets & bundles', () => {
  let admin: Client;
  let author: Client;
  let follower: Client;
  let folderId: string;

  beforeAll(async () => {
    admin = await adminClient();
    author = (await userClient(admin, ['author'])).client;
    follower = (await userClient(admin, ['follower'])).client;
    folderId = (await admin.post('/folders', { name: unique('Assets') })).data.id;
  });

  it('serves uploaded images to followers only once they are part of a published version', async () => {
    const wayId = await createWay(author, folderId);
    const up = await author.upload(`/ways/${wayId}/assets`, 'shot.png', 'image/png', PNG);
    expect(up.status).toBe(200);
    expect(up.data).toMatchObject({ filename: 'shot.png', mimeType: 'image/png', size: PNG.length });

    const a = await author.get(`/assets/${up.data.id}`);
    expect(a.status).toBe(200);
    expect(a.headers['x-content-type-options']).toBe('nosniff');
    expect(a.headers['content-disposition']).toMatch(/^inline/);

    const g = sampleGraph();
    g.nodes.find((n) => n.id === 'mac')!.content = { type: 'doc', content: [{ type: 'image', attrs: { assetId: up.data.id, src: up.data.url, alt: 'Shot' } }] };
    await author.put(`/ways/${wayId}/draft`, { graph: g });
    expect((await follower.get(`/assets/${up.data.id}`)).status).toBe(404); // way not published yet
    await publish(author, admin, wayId);
    expect((await follower.get(`/assets/${up.data.id}`)).status).toBe(200);

    // An asset uploaded later (draft only) stays hidden from followers.
    const later = await author.upload(`/ways/${wayId}/assets`, 'later.png', 'image/png', PNG);
    expect((await follower.get(`/assets/${later.data.id}`)).status).toBe(404);
    expect((await follower.upload(`/ways/${wayId}/assets`, 'x.png', 'image/png', PNG)).status).toBe(403);
  });

  it('forces non-image files to download', async () => {
    const wayId = await createWay(author, folderId);
    const up = await author.upload(`/ways/${wayId}/assets`, 'notes.svg', 'image/svg+xml', Buffer.from('<svg/>'));
    const r = await author.get(`/assets/${up.data.id}`);
    expect(r.headers['content-disposition']).toMatch(/^attachment/);
  });

  it('exports a bundle and imports it as a new Way with remapped assets', async () => {
    const wayId = await createWay(author, folderId);
    const up = await author.upload(`/ways/${wayId}/assets`, 'shot.png', 'image/png', PNG);
    const g = sampleGraph();
    g.nodes.find((n) => n.id === 'mac')!.content = { type: 'doc', content: [{ type: 'image', attrs: { assetId: up.data.id, src: up.data.url, alt: 'Shot' } }] };
    g.nodes.find((n) => n.id === 'win')!.style = { background: '#16a34a', border: '#15803d', text: '#ffffff', icon: 'printer' };
    await author.put(`/ways/${wayId}/draft`, { graph: g });

    const bundle = await author.get(`/ways/${wayId}/export/bundle?source=draft`);
    expect(bundle.data.assets).toHaveLength(1);
    // Same name in the same folder clashes; a new title makes a copy.
    expect((await author.post('/ways/import/bundle', { folderId, bundle: bundle.data })).status).toBe(409);
    const imp = await author.post('/ways/import/bundle', { folderId, title: `${bundle.data.way.title} copy`, bundle: bundle.data });
    expect(imp.status).toBe(200);

    const copy = (await author.get(`/ways/${imp.data.id}/draft`)).data.graph;
    const img = copy.nodes.find((n: any) => n.id === 'mac').content.content[0];
    expect(img.attrs.assetId).not.toBe(up.data.id);
    expect((await author.get(`/assets/${img.attrs.assetId}`)).status).toBe(200);
    expect(copy.nodes.find((n: any) => n.id === 'win').style).toEqual(g.nodes.find((n) => n.id === 'win')!.style);
  });

  it('stores any Unicode text (the database is UTF-8)', async () => {
    const g = sampleGraph();
    g.nodes.find((n) => n.id === 'mac')!.title = 'Admin centre → Users ✅ 日本語';
    const wayId = await createWay(author, folderId, g);
    expect((await author.get(`/ways/${wayId}/draft`)).data.graph.nodes.find((n: any) => n.id === 'mac').title).toBe('Admin centre → Users ✅ 日本語');
  });

  it('rejects invalid node styles', async () => {    const wayId = await createWay(author, folderId);
    const g = sampleGraph();
    g.nodes[0].style = { background: 'red' } as any;
    const r = await author.put(`/ways/${wayId}/draft`, { graph: g });
    expect(r.status).toBe(400);
  });
});
