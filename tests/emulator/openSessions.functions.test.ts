/**
 * "Sign-ups open" email → Browse link, and who it reaches. Calls the real
 * handlers in functions/src against the emulators, never production. Skips
 * itself when the emulators are not running.
 */
import { createRequire } from 'module';
import { resolve } from 'path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

const hasEmulators = !!process.env.FIRESTORE_EMULATOR_HOST && !!process.env.FIREBASE_AUTH_EMULATOR_HOST;
const PROJECT = 'demo-heimdall-opensessions'; // demo- can only ever reach the emulators
const ORG = 'phsc';
const COURSE = 'Law Enforcement Vehicle Operations';

type Runnable = { run: (r: unknown) => Promise<unknown> };
let fs: typeof import('firebase-admin/firestore');
let db: import('firebase-admin/firestore').Firestore;
let published: Runnable;
let submit: Runnable;

describe.skipIf(!hasEmulators)('open sessions', () => {
  beforeAll(async () => {
    process.env.GCLOUD_PROJECT = PROJECT;
    process.env.GOOGLE_CLOUD_PROJECT = PROJECT;
    process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: PROJECT });
    await import('../../functions/src/index');
    published = (await import('../../functions/src/gjallarhorn/triggers')).onCoursePublished as never;
    submit = (await import('../../functions/src/sessions/signup')).submitSignup as never;
    fs = createRequire(resolve('functions/package.json'))('firebase-admin/firestore');
    db = fs.getFirestore();
  }, 60_000);

  // Feb 22 of a future year, 07:00 Eastern.
  const year = new Date().getFullYear() + 1;
  const at = (day: number, hourUtc: number) => fs.Timestamp.fromDate(new Date(Date.UTC(year, 1, day, hourUtc)));

  beforeEach(async () => {
    await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
    const w = db.batch();
    const user = (id: string, quals: string[]) =>
      w.set(db.doc(`users/${id}`), {
        role: 'instructor', status: 'active', orgId: ORG, displayName: id, email: `${id}@example.com`, verifiedQualKeys: quals,
        instructorCertExpires: at(28, 12),
      });
    user('driver', ['vehicle_ops']);
    user('other', ['firearms']);
    w.set(db.doc('academies/le134'), { orgId: ORG, shortName: 'LE 134', name: 'LE 134', status: 'published' });
    const session = (id: string, day: number) =>
      w.set(db.doc(`sessions/${id}`), {
        orgId: ORG, academyId: 'le134', courseName: COURSE, status: 'open', start: at(day, 12), end: at(day, 22),
        roleSlots: [
          { slotId: 'lead', role: 'lead', count: 1, filledBy: [], requiredQualificationKey: 'vehicle_ops' },
          { slotId: 'coord', role: 'coordinator', count: 1, filledBy: [] },
        ],
      });
    session('b', 23);
    session('a', 22);
    await w.commit();
  }, 30_000);

  it('links to the class, course and first day, and emails only people who can fill a slot', async () => {
    const data = { orgId: ORG, academyId: 'le134', courseLabel: COURSE, sessionCount: 2, requestedBy: 'carol' };
    await published.run({ id: 'evt1', params: { id: 'p1' }, data: { data: () => data } });
    const notes = (await db.collection('notifications').get()).docs.map((d) => d.data());
    // 'other' holds no matching qualification: the empty coordinator slot must not pull them in.
    expect(notes.map((n) => n.uid)).toEqual(['driver']);
    const q = new URL(notes[0].link, 'https://x.test');
    expect([q.pathname, q.searchParams.get('academy'), q.searchParams.get('course'), q.searchParams.get('start')]).toEqual([
      '/open-sessions', 'le134', COURSE, `${year}-02-22`,
    ]);
    const mail = (await db.doc('mailQueue/m_evt1_driver').get()).data() ?? (await db.collectionGroup('mailQueue').get()).docs[0]?.data();
    const html = mail?.message.html as string;
    expect(html).toContain(`https://heimdallscheduling.com${notes[0].link.replace(/&/g, '&amp;')}"`);
    expect(html).toContain('See these sessions &amp; sign up');
  });

  it('refuses a self sign-up for a coordinator slot', async () => {
    const call = submit.run({ auth: { uid: 'other', token: { role: 'instructor', orgId: ORG } }, data: { sessionId: 'a', slotId: 'coord' } });
    await expect(call).rejects.toMatchObject({ code: 'failed-precondition', message: expect.stringContaining('assigned by staff') });
    expect((await db.doc('sessions/a').get()).data()!.roleSlots[1].filledBy).toEqual([]);
  });
});
