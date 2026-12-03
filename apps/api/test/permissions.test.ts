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

  it('caps non-authors at view even when granted edit', async () => {
    const id = hrMember.id;
    await admin.put(`/folders/${hrSub}/permissions`, { inheritPermissions: true, permissions: [{ principalType: 'user', principalId: id, level: 'manage' }] });
    const f = (await hrMember.client.get('/folders')).data.find((x: any) => x.id === hrSub);
    expect(f.level).toBe('view');
    expect((await hrMember.client.post('/ways', { folderId: hrSub, title: 'Nope' })).status).toBe(403);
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
