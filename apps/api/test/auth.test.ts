import { beforeAll, describe, expect, it } from 'vitest';
import { adminClient, Client, getApp, PASSWORD, unique, userClient } from './helpers';

describe('auth & sessions', () => {
  let admin: Client;
  beforeAll(async () => {
    admin = await adminClient();
  });

  it('only allows first-run setup once', async () => {
    const anon = new Client(await getApp());
    expect((await anon.get('/setup/status')).data.needsSetup).toBe(false);
    const r = await anon.post('/setup', { name: 'X', email: 'x@test.local', password: PASSWORD });
    expect(r.status).toBe(409);
  });

  it('rejects wrong passwords and disabled users', async () => {
    const { email, id } = await userClient(admin, ['follower']);
    const anon = new Client(await getApp());
    expect((await anon.post('/auth/login', { email, password: 'wrong-password' })).status).toBe(401);
    await admin.patch(`/users/${id}`, { disabled: true });
    expect((await anon.post('/auth/login', { email, password: PASSWORD })).status).toBe(401);
  });

  it('requires a CSRF token on mutating requests', async () => {
    const { client } = await userClient(admin, ['follower']);
    expect((await client.patch('/auth/me', { name: 'Renamed' })).status).toBe(200);
    expect((await client.request('PATCH', '/auth/me', { name: 'Nope' }, { csrf: false })).status).toBe(403);
  });

  it('ends the session on logout', async () => {
    const { client } = await userClient(admin, ['follower']);
    expect((await client.get('/auth/me')).data.user).not.toBeNull();
    await client.post('/auth/logout');
    expect((await client.get('/auth/me')).data.user).toBeNull();
  });

  it('lets an invited user set a password from the invite link and signs them in', async () => {
    const email = `${unique('invitee')}@test.local`;
    const r = await admin.post('/users', { email, name: 'Invitee', roles: ['follower'] });
    expect(r.data.inviteUrl).toMatch(/reset-password\?token=/);
    const token = new URL(r.data.inviteUrl).searchParams.get('token');
    const anon = new Client(await getApp());
    expect((await anon.post('/auth/password-reset/confirm', { token, password: 'short' })).status).toBe(400);
    expect((await anon.post('/auth/password-reset/confirm', { token, password: 'a-new-password' })).status).toBe(200);
    expect((await anon.get('/auth/me')).data.user.email).toBe(email);
    // Tokens are single-use.
    expect((await new Client(await getApp()).post('/auth/password-reset/confirm', { token, password: 'another-password' })).status).toBe(400);
  });

  it('restricts administration to admins and keeps at least one admin', async () => {
    const { client } = await userClient(admin, ['author', 'approver']);
    expect((await client.get('/users')).status).toBe(403);
    expect((await client.get('/settings')).status).toBe(403);
    const me = (await admin.get('/auth/me')).data.user;
    const r = await admin.patch(`/users/${me.id}`, { roles: ['author'] });
    // Other admins may exist from other tests only if created; this suite creates none.
    expect(r.status).toBe(400);
  });
});
