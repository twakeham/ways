import { beforeAll, describe, expect, it } from 'vitest';
import { adminClient, Client, createWay, publish, unique, userClient } from './helpers';

describe('folder permissions', () => {
  let admin: Client;
  let author: Client;
  let approver: Client;
  let hrMember: { client: Client; id: string };
  let outsider: Client;
  let hr: string;
  let hrSub: string;
  let hrWay: string;

  beforeAll(async () => {
    admin = await adminClient();
    author = (await userClient(admin, ['author'])).client;
    approver = (await userClient(admin, ['approver'])).client;
    hrMember = await userClient(admin, ['follower'], 'HR person');
    outsider = (await userClient(admin, ['follower'], 'Outsider')).client;

    const group = await admin.post('/groups', { name: unique('HR team'), memberIds: [hrMember.id] });
    hr = (await admin.post('/folders', { name: unique('HR') })).data.id;
    hrSub = (await admin.post('/folders', { name: 'Payroll', parentId: hr })).data.id;
    // Break inheritance: only the HR group can view; the author may edit.
    const authorId = (await author.get('/auth/me')).data.user.id;
    await admin.put(`/folders/${hr}/permissions`, {
      inheritPermissions: false,
      permissions: [
        { principalType: 'group', principalId: group.data.id, level: 'view' },
        { principalType: 'user', principalId: authorId, level: 'edit' },
      ],
    });
    hrWay = await createWay(author, hrSub);
    await publish(author, admin, hrWay);
  });

  it('hides restricted folders and their Ways from other users (UI lists and direct access)', async () => {
    expect((await outsider.get('/folders')).data.some((f: any) => f.id === hr || f.id === hrSub)).toBe(false);
    expect((await outsider.get(`/ways/${hrWay}`)).status).toBe(404);
    expect((await outsider.get('/ways')).data.some((w: any) => w.id === hrWay)).toBe(false);
    expect((await outsider.post(`/ways/${hrWay}/runs`)).status).toBe(404);
  });

  it('grants access through group membership, inherited by subfolders', async () => {
    const folders = (await hrMember.client.get('/folders')).data;
    expect(folders.find((f: any) => f.id === hrSub)).toMatchObject({ level: 'view', parentId: hr });
    expect((await hrMember.client.get(`/ways/${hrWay}`)).status).toBe(200);
    expect((await hrMember.client.post(`/ways/${hrWay}/runs`)).status).toBe(200);
  });

  it('lets a folder grant alone create and edit Ways (no Author role needed)', async () => {
    await admin.put(`/folders/${hrSub}/permissions`, { inheritPermissions: true, permissions: [{ principalType: 'user', principalId: hrMember.id, level: 'edit' }] });
    const f = (await hrMember.client.get('/folders')).data.find((x: any) => x.id === hrSub);
    expect(f.level).toBe('edit');
    expect((await hrMember.client.get('/auth/me')).data.user.canAuthor).toBe(true);
    expect((await hrMember.client.post('/ways', { folderId: hrSub, title: 'Payroll run' })).status).toBe(200);
    // Edit doesn't include managing the folder.
    expect((await hrMember.client.put(`/folders/${hrSub}/permissions`, { inheritPermissions: true, permissions: [] })).status).toBe(403);
  });

  it("lets a folder's owner manage it and its whole subtree, even below an inheritance break", async () => {
    const outsiderId = (await outsider.get('/auth/me')).data.user.id;
    const ops = (await admin.post('/folders', { name: unique('Ops'), ownerId: outsiderId })).data.id;
    const locked = (await admin.post('/folders', { name: 'Locked', parentId: ops })).data.id;
    await admin.put(`/folders/${locked}/permissions`, { inheritPermissions: false, permissions: [] });
    const levels = new Map((await outsider.get('/folders')).data.map((f: any) => [f.id, f.level]));
    expect(levels.get(ops)).toBe('manage');
    expect(levels.get(locked)).toBe('manage');
    expect((await outsider.get('/auth/me')).data.user.canManageFolders).toBe(true);
    expect((await outsider.post('/folders', { name: 'Sub', parentId: locked })).status).toBe(200);
    expect((await outsider.patch(`/folders/${ops}`, { name: 'Operations', description: 'Ops processes' })).status).toBe(200);
    // Owners still can't create top-level folders.
    expect((await outsider.post('/folders', { name: 'Top' })).status).toBe(400);
  });

  it('hides archived folders and their Ways, lets runs in progress finish, and restores them', async () => {
    const f = (await admin.post('/folders', { name: unique('Retired') })).data.id;
    const sub = (await admin.post('/folders', { name: 'Child', parentId: f })).data.id;
    const way = await createWay(author, sub);
    await publish(author, admin, way);
    const run = (await outsider.post(`/ways/${way}/runs`)).data.id;

    expect((await admin.post(`/folders/${f}/archive`)).status).toBe(200);
    // Followers no longer see the folders or the Way, and can't start new runs.
    expect((await outsider.get('/folders')).data.some((x: any) => x.id === f || x.id === sub)).toBe(false);
    expect((await outsider.get('/ways')).data.some((w: any) => w.id === way)).toBe(false);
    expect((await outsider.get(`/ways/${way}`)).status).toBe(404);
    expect((await outsider.post(`/ways/${way}/runs`)).status).toBe(404);
    // ...but the run they had started can still be finished.
    expect((await outsider.post(`/runs/${run}/advance`)).status).toBe(200);
    // Managers see archived folders on request, flagged; nothing new can be created inside.
    const listed = (await admin.get('/folders?includeArchived=1')).data;
    expect(listed.find((x: any) => x.id === sub)).toMatchObject({ archived: true });
    expect((await admin.get('/folders')).data.some((x: any) => x.id === f)).toBe(false);
    expect((await admin.post('/ways', { folderId: sub, title: 'Nope' })).status).toBe(400);

    expect((await admin.post(`/folders/${f}/restore`)).status).toBe(200);
    expect((await outsider.get(`/ways/${way}`)).status).toBe(200);
  });

  it('moves and reorders folders, refusing cycles', async () => {
    const parent = (await admin.post('/folders', { name: unique('Parent') })).data.id;
    const a = (await admin.post('/folders', { name: 'A', parentId: parent })).data.id;
    const b = (await admin.post('/folders', { name: 'B', parentId: parent })).data.id;
    expect((await admin.post('/folders/reorder', { parentId: parent, orderedIds: [b, a] })).status).toBe(200);
    const kids = (await admin.get('/folders')).data.filter((x: any) => x.parentId === parent).map((x: any) => x.id);
    expect(kids).toEqual([b, a]);
    expect((await admin.patch(`/folders/${parent}`, { parentId: a })).status).toBe(400);
    expect((await admin.patch(`/folders/${b}`, { parentId: a })).status).toBe(200);
    expect((await admin.get('/folders')).data.find((x: any) => x.id === b).parentId).toBe(a);
  });

  it('stores a folder icon that any signed-in user can load', async () => {
    const f = (await admin.post('/folders', { name: unique('Iconic') })).data.id;
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    expect((await admin.upload(`/folders/${f}/icon`, 'icon.txt', 'text/plain', Buffer.from('x'))).status).toBe(400);
    const up = await admin.upload(`/folders/${f}/icon`, 'icon.png', 'image/png', png);
    expect(up.status).toBe(200);
    expect((await outsider.get('/folders')).data.find((x: any) => x.id === f).iconUrl).toBe(up.data.iconUrl);
    expect((await outsider.get(up.data.iconUrl.replace('/api/v1', ''))).status).toBe(200);
  });

  it('lets approvers see unpublished Ways only in folders they can view', async () => {
    const draftOnly = await createWay(author, hrSub);
    // The approver is not in HR, so cannot see it at all.
    expect((await approver.get(`/ways/${draftOnly}`)).status).toBe(404);
    const general = (await admin.post('/folders', { name: unique('Open') })).data.id;
    const openDraft = await createWay(author, general);
    expect((await approver.get(`/ways/${openDraft}`)).status).toBe(200);
  });

  it('only lets managers change permissions or delete folders', async () => {
    expect((await author.put(`/folders/${hr}/permissions`, { inheritPermissions: true, permissions: [] })).status).toBe(403);
    expect((await admin.del(`/folders/${hr}`)).status).toBe(400); // not empty
  });
});
