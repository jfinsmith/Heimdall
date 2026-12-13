import { describe, expect, it } from 'vitest';
import { planDefaultsPush } from './pushDefaults';

const ts = (d: Date) => ({ toMillis: () => d.getTime(), toDate: () => d });
const now = new Date(2027, 0, 10, 12);
const s = (id: string, over: Record<string, unknown> = {}) =>
  ({
    id, courseName: 'Legal', status: 'scheduled', room: 'Old', location: 'East Campus',
    start: ts(new Date(2027, 1, 1, 7)), end: ts(new Date(2027, 1, 1, 16)), roleSlots: [], ...over,
  }) as never;
const base = { defaultRoom: { room: 'E-120', roomId: 'r1' }, courseRooms: { 'Defensive Tactics': { room: 'Gym', roomId: 'r2' } }, primary: 'pri', now, locationOf: (id: string) => (id === 'r2' ? 'Gym Complex' : undefined) };

describe('planDefaultsPush', () => {
  it('uses the per-course room, else the academy default, and overwrites hand-set rooms', () => {
    const out = planDefaultsPush({ ...base, sessions: [s('a'), s('b', { courseName: 'Defensive Tactics', room: 'SIM, E-120', roomId: 'x', roomIds: ['x', 'r1'] })] });
    expect(out.map((p) => p.room)).toEqual([
      { room: 'E-120', roomId: 'r1', location: 'East Campus' },
      { room: 'Gym', roomId: 'r2', location: 'Gym Complex' },
    ]);
  });
  it('skips sessions already matching, past, cancelled and lunch blocks', () => {
    const out = planDefaultsPush({
      ...base,
      sessions: [
        s('same', { room: 'E-120', roomId: 'r1', roomIds: ['r1'] }),
        s('past', { end: ts(new Date(2027, 0, 5, 16)) }),
        s('cx', { status: 'cancelled' }),
        s('lunch', { kind: 'lunch' }),
      ],
    });
    expect(out).toEqual([]);
  });
  it('leaves TEST blocks in their room (box ticked, or the word in the name/notes) but still sets their coordinator', () => {
    const slots = [{ slotId: 'c', role: 'coordinator', count: 1, filledBy: [] }];
    const out = planDefaultsPush({
      ...base,
      sessions: [s('box', { includesTest: true, roleSlots: slots }), s('note', { notes: 'End of course TEST' }), s('name', { title: 'Legal Test' }), s('no', { courseName: 'Courtroom Testimony' })],
    });
    expect(out.map((p) => [p.session.id, !!p.room, !!p.staffing])).toEqual([['box', false, true], ['no', true, false]]);
  });
  it('pushes only what is asked for', () => {
    const slots = [{ slotId: 'c', role: 'coordinator', count: 1, filledBy: [] }];
    const [c] = planDefaultsPush({ ...base, what: { rooms: false, coordinator: true }, sessions: [s('a', { roleSlots: slots })] });
    expect([!!c.room, !!c.staffing]).toEqual([false, true]);
    const [r] = planDefaultsPush({ ...base, what: { rooms: true, coordinator: false }, sessions: [s('a', { roleSlots: slots })] });
    expect([!!r.room, !!r.staffing]).toEqual([true, false]);
  });
  it('makes no room change when there is no default for the course', () => {
    expect(planDefaultsPush({ ...base, defaultRoom: null, sessions: [s('a')] })).toEqual([]);
  });
  it('puts the primary coordinator on coordinator slots and reports who changes', () => {
    const slots = [{ slotId: 'c', role: 'coordinator', count: 1, filledBy: ['old'] }, { slotId: 'l', role: 'lead', count: 1, filledBy: ['lee'] }];
    const [p] = planDefaultsPush({ ...base, defaultRoom: null, courseRooms: {}, sessions: [s('a', { roleSlots: slots, status: 'fully_staffed' })] });
    expect(p.staffing).toMatchObject({ add: ['pri'], remove: ['old'] });
    expect(p.staffing!.roleSlots[0].filledBy).toEqual(['pri']);
    expect(p.staffing!.status).toBeUndefined(); // still fully staffed
  });
  it('fills an empty coordinator slot (open → fully staffed) and leaves non-coordinator slots alone', () => {
    const slots = [{ slotId: 'c', role: 'coordinator', count: 1, filledBy: [] }];
    const [p] = planDefaultsPush({ ...base, defaultRoom: null, courseRooms: {}, sessions: [s('a', { roleSlots: slots, status: 'open' })] });
    expect(p.staffing).toMatchObject({ add: ['pri'], remove: [], status: 'fully_staffed' });
  });
  it('does nothing to staffing without a primary, or when the primary already holds another slot', () => {
    const slots = [{ slotId: 'c', role: 'coordinator', count: 1, filledBy: ['old'] }, { slotId: 'l', role: 'lead', count: 1, filledBy: ['pri'] }];
    const plain = { ...base, defaultRoom: null, courseRooms: {} };
    expect(planDefaultsPush({ ...plain, sessions: [s('a', { roleSlots: slots })] })).toEqual([]);
    expect(planDefaultsPush({ ...plain, primary: '', sessions: [s('a', { roleSlots: [slots[0]] })] })).toEqual([]);
  });
});
