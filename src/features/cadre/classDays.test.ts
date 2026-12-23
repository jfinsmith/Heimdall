import { describe, expect, it } from 'vitest';
import type { AcademyDoc, SessionDoc } from '../../types';
import type { WithId } from '../../lib/firestore';
import { buildClassDays, instructorCounts, toBlock } from './classDays';

const ts = (iso: string) => ({ toDate: () => new Date(iso), toMillis: () => new Date(iso).getTime() });
const slot = (role: string, count: number, filled = 0) => ({
  slotId: role, role, count, filledBy: Array.from({ length: filled }, (_, i) => `u${i}`),
});
const session = (over: object = {}) =>
  ({ id: 's', academyId: 'a', courseName: 'Legal', status: 'open', roleSlots: [slot('lead', 1)],
    start: ts('2027-02-22T08:00:00'), end: ts('2027-02-22T12:00:00'), ...over }) as unknown as WithId<SessionDoc>;
const academy = (over: object = {}) =>
  ({ id: 'a', shortName: 'LE 134', name: 'LE 134', status: 'published', ...over }) as unknown as WithId<AcademyDoc>;

describe('instructorCounts', () => {
  it('ignores coordinator slots and credits write-ins only up to the need', () => {
    const roles = instructorCounts(session({
      roleSlots: [slot('coordinator', 1, 1), slot('lead', 1), slot('assistant', 4, 2)],
      writeInInstructors: [{ name: 'A', role: 'lead' }, { name: 'B', role: 'lead' }],
    }));
    expect(roles).toEqual([
      { role: 'lead', signedUp: 1, needed: 1 },
      { role: 'assistant', signedUp: 2, needed: 4 },
    ]);
  });
});

describe('toBlock', () => {
  const state = (s: object, a: object = {}) => toBlock(session(s), academy(a)).state;
  it('labels each situation', () => {
    expect(state({})).toBe('short');
    expect(state({ roleSlots: [slot('lead', 1, 1)] })).toBe('full');
    expect(state({ status: 'scheduled' })).toBe('closed');
    expect(state({ status: 'draft' })).toBe('unpublished');
    expect(state({}, { status: 'draft' })).toBe('unpublished');
    expect(state({ status: 'cancelled' })).toBe('cancelled');
    expect(state({ roleSlots: [slot('coordinator', 1, 1)] })).toBe('none');
  });
});

describe('buildClassDays', () => {
  it('makes one entry per class per day, in time order, without lunches', () => {
    const days = buildClassDays([academy(), academy({ id: 'b', shortName: 'CO 69', status: 'draft' })], [
      session({ id: 'pm', start: ts('2027-02-22T13:00:00') }),
      session({ id: 'am' }),
      session({ id: 'lunch', kind: 'lunch' }),
      session({ id: 'next', start: ts('2027-02-23T08:00:00') }),
      session({ id: 'co', academyId: 'b', status: 'draft' }),
    ]);
    expect(days.map((d) => [d.id, d.blocks.map((b) => b.session.id), d.unpublished])).toEqual([
      ['b|2027-02-22', ['co'], true],
      ['a|2027-02-22', ['am', 'pm'], false],
      ['a|2027-02-23', ['next'], false],
    ]);
  });
  it('leaves out archived classes, templates and orphaned sessions', () => {
    const list = [academy({ status: 'archived' }), academy({ id: 't', isTemplate: true })];
    expect(buildClassDays(list, [session(), session({ academyId: 't' }), session({ academyId: 'gone' })])).toEqual([]);
  });
});
