import { describe, it, expect } from 'vitest';
import { Timestamp } from 'firebase/firestore';
import type { WithId } from '../../lib/firestore';
import type { SessionDoc } from '../../types';
import { buildNoShowIndex, buildTeachingIndex, currentRenewalYear, lastFirstKey, lastTaught, listedCredits, renewalStatus, renewedExpiration } from './certRenewal';

const at = (y: number, m: number, d: number, h = 8) => Timestamp.fromDate(new Date(y, m - 1, d, h));
function sess(id: string, day: [number, number, number], slots: SessionDoc['roleSlots'], over: Partial<SessionDoc> = {}): WithId<SessionDoc> {
  return { id, academyId: 'a1', courseName: 'Firearms', start: at(...day, 8), end: at(...day, 16), status: 'open', roleSlots: slots, ...over } as WithId<SessionDoc>;
}
const slot = (role: string, key: string | undefined, uids: string[]) => ({ slotId: role + key, role, count: 2, requiredQualificationKey: key, filledBy: uids }) as never;
const NOW = new Date(2026, 11, 1);
const user = (keys: string[], expYear?: number, unverified: string[] = []) => ({
  qualifications: [...keys, ...unverified].map((key) => ({ key, label: key, verified: keys.includes(key) })),
  verifiedQualKeys: keys,
  ...(expYear ? { instructorCertExpires: Timestamp.fromDate(new Date(expYear, 2, 31, 12)) } : {}),
}) as never;

describe('teaching credits', () => {
  const sessions = [
    sess('s1', [2026, 9, 1], [slot('lead', 'handgun', ['amy']), slot('assistant', 'handgun', ['bo'])]),
    sess('s2', [2026, 9, 1], [slot('lead', 'handgun', ['amy'])]), // same day again: one credit
    sess('s3', [2026, 10, 5], [slot('lead', 'general', ['amy'])], { courseName: 'Ethics' }),
    sess('s4', [2026, 10, 6], [slot('role_player', 'general', ['amy']), slot('coordinator', undefined, ['amy'])]),
    sess('s5', [2026, 10, 7], [slot('lead', 'dt', ['amy'])], { status: 'cancelled' }),
    sess('s6', [2027, 2, 1], [slot('lead', 'dt', ['amy'])]), // not taught yet
    sess('s7', [2026, 10, 8], [slot('lead', undefined, ['amy'])]), // no requirement: credits nothing
  ];
  const index = buildTeachingIndex(sessions, NOW);

  it('credits only past, live lead/assistant/safety slots, by the certification the slot requires', () => {
    expect([...index.get('amy')!.keys()].sort()).toEqual(['general', 'handgun']);
    expect(index.get('amy')!.get('handgun')).toHaveLength(1);
    expect(index.get('amy')!.get('general')).toHaveLength(2); // Ethics + the handgun day
    expect(index.get('bo')!.get('handgun')![0]).toMatchObject({ role: 'assistant', date: '2026-09-01' });
  });

  it('a high-liability class also counts for General Instructor, never the other way round', () => {
    const idx = buildTeachingIndex([
      sess('h', [2026, 9, 2], [slot('lead', 'dt', ['cy'])], { courseName: 'Defensive Tactics' }),
      sess('g', [2026, 9, 3], [slot('lead', 'general', ['di'])], { courseName: 'Ethics' }),
    ], NOW);
    expect(idx.get('cy')!.get('general')![0]).toMatchObject({ courseName: 'Defensive Tactics', viaTopic: 'dt', startTime: '0800', endTime: '1600' });
    expect(renewalStatus(user(['general', 'dt'], 2027), idx, 'cy', NOW).state).toBe('ready');
    expect(renewalStatus(user(['general', 'dt'], 2027), idx, 'di', NOW)).toMatchObject({ state: 'needs_teaching', missing: 1 });
  });

  it('is ready only when every verified certification has a class taught this cycle', () => {
    const amy = renewalStatus(user(['general', 'handgun', 'role_player'], 2027), index, 'amy', NOW);
    expect(amy).toMatchObject({ state: 'ready', expYear: 2027, missing: 0, window: { from: '2023-03-31', to: '2026-12-01' } });
    expect(amy.topics.map((t) => t.key)).toEqual(['general', 'handgun']); // role player is not a certification
    const bo = renewalStatus(user(['general', 'handgun', 'vehicle_ops'], 2027, ['dt']), index, 'bo', NOW);
    expect(bo).toMatchObject({ state: 'needs_teaching', missing: 1, unverified: ['dt'] });
    expect(bo.topics.find((t) => t.key === 'general')!.taught).toBe(true); // via the handgun day
  });

  it('a class taught before the previous expiration does not count', () => {
    // Expires 2031 → the cycle starts 3/31/2027, after these classes.
    expect(renewalStatus(user(['handgun'], 2031), index, 'amy', NOW)).toMatchObject({ state: 'needs_teaching', missing: 1 });
  });

  it('a roster marked on file for THIS cycle counts; one from another cycle does not', () => {
    const onFile = (year: string) => ({ ...(user(['general', 'handgun', 'dt'], 2027) as object), certRecordsOnFile: { [year]: { dt: { by: 'x', byName: 'X', at: at(2026, 11, 1) } } } }) as never;
    const amy = renewalStatus(onFile('2027'), index, 'amy', NOW);
    expect(amy).toMatchObject({ state: 'ready', missing: 0 });
    expect(amy.topics.find((t) => t.key === 'dt')).toMatchObject({ taught: false, done: true });
    expect(renewalStatus(onFile('2023'), index, 'amy', NOW)).toMatchObject({ state: 'needs_teaching', missing: 1 });
  });

  it('handles members with no date or no certifications', () => {
    expect(renewalStatus(user(['general']), index, 'amy', NOW).state).toBe('none');
    expect(renewalStatus(user(['role_player'], 2027), index, 'amy', NOW).state).toBe('no_topics');
  });
});

describe('dates and names', () => {
  it('renews four years out and knows the season', () => {
    expect(renewedExpiration(2027).getFullYear()).toBe(2031);
    expect(currentRenewalYear(new Date(2026, 11, 1))).toBe(2027);
    expect(currentRenewalYear(new Date(2027, 2, 15))).toBe(2027);
    expect(currentRenewalYear(new Date(2027, 3, 1))).toBe(2028);
  });
  it('sorts by last name, then first', () => {
    expect(lastFirstKey({ firstName: 'Ann', lastName: 'Zed', displayName: 'x' })).toBe('Zed, Ann');
    expect(lastFirstKey({ displayName: 'Dep. Bo Able' })).toBe('Able, Dep. Bo');
  });
});

describe('no-shows, last taught, and what General lists', () => {
  const sessions = [
    sess('a', [2026, 9, 2], [slot('lead', 'dt', ['cy'])], { courseName: 'Defensive Tactics', noShows: [{ uid: 'ed', name: 'Ed', role: 'lead' }] as never }),
    sess('b', [2026, 9, 9], [slot('lead', 'general', ['cy'])], { courseName: 'Ethics' }),
  ];
  const idx = buildTeachingIndex(sessions, NOW);
  it('records no-shows per member and gives them no credit', () => {
    expect(buildNoShowIndex(sessions).get('ed')).toEqual([{ date: '2026-09-02', courseName: 'Defensive Tactics', academyId: 'a1' }]);
    expect(idx.get('ed')).toBeUndefined();
  });
  it('knows the most recent class taught', () => {
    expect(lastTaught(idx, 'cy')).toMatchObject({ courseName: 'Ethics', date: '2026-09-09' });
    expect(lastTaught(idx, 'nobody')).toBeNull();
  });
  it('lists only general topics under General Instructor', () => {
    const general = renewalStatus(user(['general', 'dt'], 2027), idx, 'cy', NOW).topics.find((t) => t.key === 'general')!;
    expect(general.credits).toHaveLength(2);
    expect(listedCredits(general).map((c) => c.courseName)).toEqual(['Ethics']);
  });
});
