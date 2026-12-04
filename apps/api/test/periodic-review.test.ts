import { beforeAll, describe, expect, it } from 'vitest';
import { sendReviewReminders } from '../src/jobs';
import { adminClient, Client, createWay, prisma, publish, sampleGraph, unique, userClient } from './helpers';

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

/** Periodic review: sign-off, reminders, schedule (SPEC §9.1). */
describe('periodic review', () => {
  let admin: Client;
  let author: Client;
  let approver: Client;
  let reviewer: { client: Client; id: string };
  let follower: Client;
  let folder: string;

  beforeAll(async () => {
    admin = await adminClient();
    author = (await userClient(admin, ['author'], 'Author')).client;
    approver = (await userClient(admin, ['approver'], 'Approver')).client;
    reviewer = await userClient(admin, ['author'], 'Reviewer');
    follower = (await userClient(admin, ['follower'], 'Follower')).client;
    folder = (await admin.post('/folders', { name: unique('Procedures'), reviewIntervalMonths: 12 })).data.id;
  });

  /** A published Way last approved `daysAgo` days ago (12-month interval from the folder). */
  async function publishedWay(daysAgo: number) {
    const way = await createWay(author, folder);
    await publish(author, approver, way);
    await prisma.way.update({ where: { id: way }, data: { lastApprovedAt: ago(daysAgo) } });
    return way;
  }

  it('signs off an unchanged periodic review without a new version and restarts the cycle', async () => {
    const way = await publishedWay(400);
    let d = (await author.get(`/ways/${way}`)).data;
    expect(d.review).toMatchObject({ state: 'overdue', canStart: true, isResponsible: true, draftHasChanges: false });
    // An ordinary submission needs changes; a periodic review doesn't.
    expect((await author.post(`/ways/${way}/reviews`, {})).status).toBe(400);
    const sub = await author.post(`/ways/${way}/reviews`, { periodic: true, note: 'Reviewed — still accurate' });
    expect(sub.status).toBe(200);
    d = (await author.get(`/ways/${way}`)).data;
    expect(d.review.canStart).toBe(false);
    expect(d.draft.state).toBe('in_review');

    const review = (await approver.get(`/reviews/${sub.data.id}`)).data;
    expect(review).toMatchObject({ kind: 'periodic', noChanges: true, canDecide: true });
    expect((await author.post(`/reviews/${sub.data.id}/approve`, {})).status).toBe(403);
    const ok = await approver.post(`/reviews/${sub.data.id}/approve`, {});
    expect(ok.data).toMatchObject({ version: null, signedOff: true });

    d = (await author.get(`/ways/${way}`)).data;
    expect(d.versions).toHaveLength(1);
    expect(d.review.state).toBe('ok');
    expect(Date.now() - new Date(d.review.lastApprovedAt).getTime()).toBeLessThan(60_000);
    expect(d.draft.state).toBe('editing');
  });

  it('publishes a new version when the periodic review includes edits', async () => {
    const way = await publishedWay(355);
    const g = sampleGraph();
    g.nodes.find((n) => n.id === 'mac')!.title = 'Mac steps (Sonoma)';
    await author.post(`/ways/${way}/draft/lock`);
    expect((await author.put(`/ways/${way}/draft`, { graph: g })).status).toBe(200);
    expect((await author.get(`/ways/${way}`)).data.review).toMatchObject({ state: 'due_soon', draftHasChanges: true });
    const sub = await author.post(`/ways/${way}/reviews`, { periodic: true });
    expect((await approver.get(`/reviews/${sub.data.id}`)).data.noChanges).toBe(false);
    expect((await approver.post(`/reviews/${sub.data.id}/approve`, {})).data.version).toBe(2);
    expect((await author.get(`/ways/${way}`)).data.review.state).toBe('ok');
  });

  it('leaves the Way overdue when a periodic review is rejected', async () => {
    const way = await publishedWay(400);
    const sub = await author.post(`/ways/${way}/reviews`, { periodic: true });
    expect((await approver.post(`/reviews/${sub.data.id}/reject`, { comment: 'Step 3 is out of date' })).status).toBe(200);
    const d = (await author.get(`/ways/${way}`)).data;
    expect(d.review).toMatchObject({ state: 'overdue', canStart: true });
  });

  it('reminds the responsible party when due soon, on the due date and weekly while overdue — once each', async () => {
    const way = await publishedWay(350); // due in ~15 days: within the 30-day lead
    const group = (await admin.post('/groups', { name: unique('Reviewers'), memberIds: [reviewer.id] })).data.id;
    await prisma.way.update({ where: { id: way }, data: { reviewResponsibleType: 'group', reviewResponsibleId: group } });
    const reminders = () =>
      prisma.notification.findMany({ where: { userId: reviewer.id, type: 'review_due' }, orderBy: { createdAt: 'asc' } }).then((n) => n.filter((x) => (x.payload as any).wayId === way));

    await sendReviewReminders();
    expect(await reminders()).toHaveLength(1);
    await sendReviewReminders();
    expect(await reminders()).toHaveLength(1); // not repeated

    await prisma.way.update({ where: { id: way }, data: { lastApprovedAt: ago(367) } }); // just overdue
    await sendReviewReminders();
    await prisma.way.update({ where: { id: way }, data: { lastApprovedAt: ago(380) } }); // ~2 weeks overdue
    await sendReviewReminders();
    const all = await reminders();
    expect(all).toHaveLength(3);
    expect(all.map((n) => (n.payload as any).overdue)).toEqual([false, true, true]);

    // No reminders while a review is in progress.
    await author.post(`/ways/${way}/reviews`, { periodic: true });
    await prisma.way.update({ where: { id: way }, data: { lastApprovedAt: ago(400) } });
    await sendReviewReminders();
    expect(await reminders()).toHaveLength(3);
  });

  it('lists the review schedule for admins, most urgent first', async () => {
    const overdue = await publishedWay(500);
    const fine = await publishedWay(10);
    expect((await approver.get('/review-schedule')).status).toBe(403);
    const rows = (await admin.get('/review-schedule')).data as any[];
    const iOver = rows.findIndex((r) => r.id === overdue);
    const iFine = rows.findIndex((r) => r.id === fine);
    expect(rows[iOver]).toMatchObject({ state: 'overdue', effectiveMonths: 12, source: 'folder', responsibleName: expect.any(String) });
    expect(iOver).toBeLessThan(iFine);
  });

  it('shows review state in the Library to editors but not to followers', async () => {
    const way = await publishedWay(400);
    expect((await author.get(`/ways?folderId=${folder}`)).data.find((w: any) => w.id === way).review).toMatchObject({ state: 'overdue' });
    expect((await follower.get(`/ways?folderId=${folder}`)).data.find((w: any) => w.id === way).review).toBeUndefined();
  });
});
