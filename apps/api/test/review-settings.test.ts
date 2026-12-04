import { beforeAll, describe, expect, it } from 'vitest';
import { adminClient, Client, createWay, prisma, publish, unique, userClient } from './helpers';

/** Way details and periodic-review settings (SPEC §7.1, §9.1). */
describe('way details and review settings', () => {
  let admin: Client;
  let author: Client;
  let approver: Client;
  let other: { client: Client; id: string };
  let parent: string;
  let child: string;

  beforeAll(async () => {
    admin = await adminClient();
    author = (await userClient(admin, ['author'], 'Author')).client;
    approver = (await userClient(admin, ['approver'], 'Approver')).client;
    other = await userClient(admin, ['author'], 'Other');
    // Parent folder sets a 12-month default; the child inherits it.
    parent = (await admin.post('/folders', { name: unique('Policies'), reviewIntervalMonths: 12 })).data.id;
    child = (await admin.post('/folders', { name: 'HR', parentId: parent })).data.id;
  });

  it('changes the owner immediately', async () => {
    const way = await createWay(author, child);
    expect((await author.patch(`/ways/${way}`, { ownerId: other.id })).status).toBe(200);
    expect((await author.get(`/ways/${way}`)).data.ownerId).toBe(other.id);
    expect((await author.patch(`/ways/${way}`, { ownerId: 'nobody' })).status).toBe(400);
  });

  it('inherits the review interval from the folder tree and counts the due date from the last approval', async () => {
    const way = await createWay(author, child);
    let r = (await author.get(`/ways/${way}`)).data.review;
    expect(r).toMatchObject({ intervalMonths: null, effectiveMonths: 12, source: 'folder', inheritedFrom: { folderId: parent }, state: 'not_published', responsibleType: 'owner' });

    await publish(author, approver, way);
    r = (await author.get(`/ways/${way}`)).data.review;
    expect(r.state).toBe('ok');
    const approved = new Date(r.lastApprovedAt);
    const due = new Date(r.dueAt);
    expect(due.getUTCFullYear() - approved.getUTCFullYear()).toBe(1);
    expect(due.getUTCMonth()).toBe(approved.getUTCMonth());

    // Wind the clock back: 11 months 20 days ago → due soon; 13 months ago → overdue.
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
    await prisma.way.update({ where: { id: way }, data: { lastApprovedAt: ago(355) } });
    expect((await author.get(`/ways/${way}`)).data.review.state).toBe('due_soon');
    await prisma.way.update({ where: { id: way }, data: { lastApprovedAt: ago(400) } });
    expect((await author.get(`/ways/${way}`)).data.review.state).toBe('overdue');
  });

  it('only applies review-settings changes once another approver approves them', async () => {
    const way = await createWay(author, child);
    await publish(author, approver, way);
    const group = (await admin.post('/groups', { name: unique('Policy team'), memberIds: [other.id] })).data.id;

    // No-op changes and missing principals are refused.
    expect((await author.post(`/ways/${way}/review-settings`, { reviewIntervalMonths: null, reviewResponsibleType: 'owner' })).status).toBe(400);
    expect((await author.post(`/ways/${way}/review-settings`, { reviewIntervalMonths: 6, reviewResponsibleType: 'group', reviewResponsibleId: 'nope' })).status).toBe(400);

    const sub = await author.post(`/ways/${way}/review-settings`, { reviewIntervalMonths: 6, reviewResponsibleType: 'group', reviewResponsibleId: group, note: 'Tighter cycle' });
    expect(sub.status).toBe(200);
    // Not applied yet; only one pending change at a time; the draft is not locked by it.
    let detail = (await author.get(`/ways/${way}`)).data;
    expect(detail.review.intervalMonths).toBeNull();
    expect(detail.pendingSettingsReview).toMatchObject({ id: sub.data.id, settings: { reviewIntervalMonths: 6 } });
    expect(detail.pendingReview).toBeNull();
    expect(detail.draft.state).toBe('editing');
    expect((await author.post(`/ways/${way}/review-settings`, { reviewIntervalMonths: 3, reviewResponsibleType: 'owner' })).status).toBe(409);

    // The review shows current vs proposed; the submitter can't approve it.
    const review = (await approver.get(`/reviews/${sub.data.id}`)).data;
    expect(review).toMatchObject({ kind: 'settings', canDecide: true });
    expect(review.settingsChange.current).toMatchObject({ reviewIntervalMonths: null, effectiveMonths: 12, reviewResponsibleType: 'owner' });
    expect(review.settingsChange.proposed).toMatchObject({ reviewIntervalMonths: 6, effectiveMonths: 6, reviewResponsibleType: 'group' });
    expect(review.settingsChange.proposed.responsibleName).toMatch(/Policy team/);

    const versionsBefore = (await author.get(`/ways/${way}`)).data.versions.length;
    expect((await approver.post(`/reviews/${sub.data.id}/approve`, {})).status).toBe(200);
    detail = (await author.get(`/ways/${way}`)).data;
    expect(detail.review).toMatchObject({ intervalMonths: 6, effectiveMonths: 6, source: 'way', responsibleType: 'group', responsibleId: group });
    expect(detail.review.responsibleName).toMatch(/Policy team/);
    expect(detail.versions.length).toBe(versionsBefore); // no new version
    expect(detail.pendingSettingsReview).toBeNull();
    // The decided review still shows what changed.
    const decided = (await approver.get(`/reviews/${sub.data.id}`)).data.settingsChange;
    expect(decided.current).toMatchObject({ reviewIntervalMonths: null, reviewResponsibleType: 'owner' });
    expect(decided.proposed).toMatchObject({ reviewIntervalMonths: 6, reviewResponsibleType: 'group' });
  });

  it('keeps the settings when a change is rejected, and lets the submitter withdraw one', async () => {
    const way = await createWay(author, child);
    const a = await author.post(`/ways/${way}/review-settings`, { reviewIntervalMonths: 0, reviewResponsibleType: 'owner' });
    expect((await author.post(`/reviews/${a.data.id}/approve`, {})).status).toBe(403);
    expect((await approver.post(`/reviews/${a.data.id}/reject`, { comment: 'Policies must be reviewed' })).status).toBe(200);
    expect((await author.get(`/ways/${way}`)).data.review.intervalMonths).toBeNull();

    const b = await author.post(`/ways/${way}/review-settings`, { reviewIntervalMonths: 24, reviewResponsibleType: 'owner' });
    expect((await author.post(`/reviews/${b.data.id}/withdraw`)).status).toBe(200);
    const d = (await author.get(`/ways/${way}`)).data;
    expect(d.review.intervalMonths).toBeNull();
    expect(d.draft.state).toBe('editing');
  });
});
