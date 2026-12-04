import { beforeAll, describe, expect, it } from 'vitest';
import { adminClient, Client, createWay, prisma, publish, unique, userClient } from './helpers';

/** Admins publish, sign off and change review settings without review (SPEC §9). */
describe('admin changes without review', () => {
  let admin: Client;
  let author: { client: Client; id: string };
  let approver: Client;
  let folder: string;

  beforeAll(async () => {
    admin = await adminClient();
    author = await userClient(admin, ['author'], 'Author');
    approver = (await userClient(admin, ['approver'], 'Approver')).client;
    folder = (await admin.post('/folders', { name: unique('Direct'), reviewIntervalMonths: 12 })).data.id;
  });

  async function authorsWay() {
    const way = await createWay(author.client, folder);
    await author.client.del(`/ways/${way}/draft/lock`);
    return way;
  }

  it('publishes a new version straight away, recorded as published directly, and tells the owner', async () => {
    const way = await authorsWay();
    const r = await admin.post(`/ways/${way}/reviews`, { note: 'Fixed typo', direct: true });
    expect(r.status).toBe(200);
    expect(r.data.version).toBe(1);

    const detail = (await admin.get(`/ways/${way}`)).data;
    expect(detail).toMatchObject({ latestVersion: 1, draft: { state: 'editing' }, pendingReview: null });
    expect(detail.versions[0].direct).toBe(true);
    expect(detail.review.lastApprovedAt).not.toBeNull();
    const review = await prisma.review.findUniqueOrThrow({ where: { id: r.data.id } });
    expect(review).toMatchObject({ status: 'approved', comment: 'Published directly (admin)', note: 'Fixed typo' });
    expect(review.reviewerId).toBe(review.submittedById);

    const notes = await prisma.notification.findMany({ where: { userId: author.id, type: 'review_approved' } });
    expect(notes.some((n) => (n.payload as any).wayId === way && (n.payload as any).direct && (n.payload as any).version === 1)).toBe(true);
  });

  it('can still be submitted for review by an admin', async () => {
    const way = await authorsWay();
    const r = await admin.post(`/ways/${way}/reviews`, {});
    expect(r.data.version).toBeUndefined();
    expect((await admin.get(`/ways/${way}`)).data.draft.state).toBe('in_review');
    await approver.post(`/reviews/${r.data.id}/approve`, {});
    expect((await admin.get(`/ways/${way}`)).data.versions[0].direct).toBe(false);
  });

  it("doesn't let non-admins skip review", async () => {
    const way = await createWay(author.client, folder);
    expect((await author.client.post(`/ways/${way}/reviews`, { direct: true })).status).toBe(403);
    expect((await author.client.get(`/ways/${way}`)).data).toMatchObject({ latestVersion: null, draft: { state: 'editing' } });
    expect((await author.client.post(`/ways/${way}/review-settings`, { reviewIntervalMonths: 6, reviewResponsibleType: 'owner', direct: true })).status).toBe(403);
  });

  it('signs off an unchanged periodic review straight away', async () => {
    const way = await createWay(author.client, folder);
    await publish(author.client, approver, way);
    await author.client.del(`/ways/${way}/draft/lock`);
    const old = new Date(Date.now() - 300 * 86_400_000);
    await prisma.way.update({ where: { id: way }, data: { lastApprovedAt: old } });
    const r = await admin.post(`/ways/${way}/reviews`, { periodic: true, direct: true });
    expect(r.data).toMatchObject({ version: null, signedOff: true });
    const detail = (await admin.get(`/ways/${way}`)).data;
    expect(detail.latestVersion).toBe(1);
    expect(new Date(detail.review.lastApprovedAt).getTime()).toBeGreaterThan(old.getTime());
  });

  it('applies review settings straight away', async () => {
    const way = await authorsWay();
    const r = await admin.post(`/ways/${way}/review-settings`, { reviewIntervalMonths: 6, reviewResponsibleType: 'owner', direct: true });
    expect(r.data.settingsApplied).toBe(true);
    const detail = (await admin.get(`/ways/${way}`)).data;
    expect(detail.review.intervalMonths).toBe(6);
    expect(detail.pendingSettingsReview).toBeNull();
  });
});
