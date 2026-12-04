import { beforeAll, describe, expect, it } from 'vitest';
import { slugify } from '../src/lib/paths';
import { adminClient, Client, createWay, publish, unique, userClient } from './helpers';

/** Readable links: /ways/{folder path}/{way} (SPEC §7). */
describe('readable paths', () => {
  let admin: Client;
  let author: Client;
  let approver: Client;
  let follower: Client;
  let root: { id: string; path: string };
  let waste: string;
  let wayId: string;

  beforeAll(async () => {
    admin = await adminClient();
    author = (await userClient(admin, ['author'], 'Author')).client;
    approver = (await userClient(admin, ['approver'], 'Approver')).client;
    follower = (await userClient(admin, ['follower'], 'Follower')).client;
    const name = unique('Council');
    root = { id: (await admin.post('/folders', { name })).data.id, path: slugify(name) };
    waste = (await admin.post('/folders', { name: 'Waste Services', parentId: root.id })).data.id;
    wayId = await createWay(author, waste, undefined, 'Book a Hard-Waste Collection!');
    await publish(author, approver, wayId);
  });

  const resolve = (c: Client, path: string) => c.get(`/resolve?path=${encodeURIComponent(path)}`);

  it('turns names into lowercase dashed slugs', () => {
    expect(slugify('Book a Hard-Waste Collection!')).toBe('book-a-hard-waste-collection');
    expect(slugify('  Café — Crème  ')).toBe('cafe-creme');
    expect(slugify('!!!')).toBe('');
  });

  it('gives folders and Ways paths, and resolves them (plus a trailing action) case-insensitively', async () => {
    const wayPath = `${root.path}/waste-services/book-a-hard-waste-collection`;
    expect((await follower.get(`/ways/${wayId}`)).data.path).toBe(wayPath);
    expect((await follower.get('/folders')).data.find((f: any) => f.id === waste).path).toBe(`${root.path}/waste-services`);
    expect((await follower.get(`/ways?folderId=${waste}`)).data[0].path).toBe(wayPath);

    expect((await resolve(follower, `${root.path}/waste-services`)).data).toMatchObject({ kind: 'folder', id: waste });
    expect((await resolve(follower, wayPath.toUpperCase())).data).toEqual({ kind: 'way', id: wayId, path: wayPath, rest: [] });
    expect((await resolve(follower, `${wayPath}/run`)).data.rest).toEqual(['run']);
    expect((await resolve(follower, `${root.path}/nope`)).status).toBe(404);
  });

  it('rejects names that would clash with a sibling folder or Way, or have no letters or numbers', async () => {
    expect((await author.post('/ways', { folderId: waste, title: 'book a hard waste collection' })).status).toBe(409);
    expect((await admin.post('/folders', { name: 'Book a hard waste collection', parentId: waste })).status).toBe(409);
    expect((await admin.post('/folders', { name: 'waste  services', parentId: root.id })).status).toBe(409);
    expect((await author.post('/ways', { folderId: waste, title: '!!!' })).status).toBe(400);
    const other = await createWay(author, waste);
    expect((await author.patch(`/ways/${other}`, { title: 'Book a hard-waste collection' })).status).toBe(409);
    // Renaming to the same slug (e.g. changing case) is not a clash with itself.
    expect((await author.patch(`/ways/${wayId}`, { title: 'Book a hard-waste collection!' })).status).toBe(200);
  });

  it('redirects old paths after renames and moves, while live names take precedence', async () => {
    const oldWay = `${root.path}/waste-services/book-a-hard-waste-collection`;
    await author.patch(`/ways/${wayId}`, { title: 'Book a Collection' });
    expect((await resolve(follower, oldWay)).data).toMatchObject({ id: wayId, path: `${root.path}/waste-services/book-a-collection` });

    // Renaming the folder redirects everything beneath it, including actions.
    await admin.patch(`/folders/${waste}`, { name: 'Waste' });
    expect((await resolve(follower, `${oldWay}/run`)).data).toEqual({ kind: 'way', id: wayId, path: `${root.path}/waste/book-a-collection`, rest: ['run'] });
    expect((await resolve(follower, `${root.path}/waste-services`)).data).toMatchObject({ kind: 'folder', id: waste, path: `${root.path}/waste` });

    // A new Way can take the old name; its live path wins over the redirect.
    const newer = await createWay(author, waste, undefined, 'Book a Hard-Waste Collection');
    expect((await resolve(author, `${root.path}/waste/book-a-hard-waste-collection`)).data.id).toBe(newer);
  });

  it("hides paths to things the user can't see", async () => {
    await createWay(author, waste, undefined, 'Unpublished draft');
    expect((await resolve(author, `${root.path}/waste/unpublished-draft`)).status).toBe(200);
    expect((await resolve(follower, `${root.path}/waste/unpublished-draft`)).status).toBe(404);
  });
});
