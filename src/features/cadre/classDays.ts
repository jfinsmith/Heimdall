/**
 * Class Calendar — one entry per class per day: what the class is doing and how
 * many instructors are signed up against how many it needs. Pure and read-only.
 */
import type { AcademyDoc, RoleSlot, SessionDoc, SlotRole } from '../../types';
import type { WithId } from '../../lib/firestore';

/**
 *  unpublished — the class (or this block) is still a draft
 *  closed      — published, but sign-ups aren't open for it yet
 *  none        — nothing to staff (formation, coordinator-run blocks…)
 */
export type BlockState = 'unpublished' | 'cancelled' | 'none' | 'full' | 'closed' | 'short';

export interface ClassDayBlock {
  session: WithId<SessionDoc>;
  state: BlockState;
  signedUp: number;
  needed: number;
  roles: { role: SlotRole; signedUp: number; needed: number }[];
}

export interface ClassDay {
  /** `${academyId}|yyyy-mm-dd` */
  id: string;
  day: string;
  academy: WithId<AcademyDoc>;
  unpublished: boolean;
  blocks: ClassDayBlock[];
}

export const localDayKey = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Instructor counts by role. Coordinator slots are assigned, not signed up for,
 *  so they don't count. Written-in instructors fill their role's openings. */
export function instructorCounts(s: Pick<SessionDoc, 'roleSlots' | 'writeInInstructors'>): ClassDayBlock['roles'] {
  const byRole = new Map<SlotRole, { signedUp: number; needed: number }>();
  for (const slot of (s.roleSlots ?? []) as RoleSlot[]) {
    if (slot.role === 'coordinator') continue;
    const cur = byRole.get(slot.role) ?? { signedUp: 0, needed: 0 };
    cur.needed += slot.count;
    cur.signedUp += Math.min(slot.count, (slot.filledBy ?? []).length);
    byRole.set(slot.role, cur);
  }
  for (const w of s.writeInInstructors ?? []) {
    const cur = byRole.get(w.role);
    if (cur && cur.signedUp < cur.needed) cur.signedUp += 1;
  }
  return [...byRole].filter(([, c]) => c.needed > 0).map(([role, c]) => ({ role, ...c }));
}

export function toBlock(session: WithId<SessionDoc>, academy: Pick<AcademyDoc, 'status'>): ClassDayBlock {
  const roles = instructorCounts(session);
  const needed = roles.reduce((n, r) => n + r.needed, 0);
  const signedUp = roles.reduce((n, r) => n + r.signedUp, 0);
  const state: BlockState =
    session.status === 'cancelled' ? 'cancelled'
    : academy.status === 'draft' || session.status === 'draft' ? 'unpublished'
    : needed === 0 ? 'none'
    : signedUp >= needed ? 'full'
    : session.status === 'scheduled' ? 'closed'
    : 'short';
  return { session, state, signedUp, needed, roles };
}

/** Groups sessions into class-days. Templates, archived classes and lunch
 *  placeholders are left out; blocks are in time order, days by class name. */
export function buildClassDays(academies: WithId<AcademyDoc>[], sessions: WithId<SessionDoc>[]): ClassDay[] {
  const shown = new Map(academies.filter((a) => !a.isTemplate && a.status !== 'archived').map((a) => [a.id, a]));
  const days = new Map<string, ClassDay>();
  for (const s of sessions) {
    const academy = shown.get(s.academyId);
    if (!academy || !s.start || s.kind === 'lunch') continue;
    const day = localDayKey(s.start.toDate());
    const id = `${academy.id}|${day}`;
    const entry = days.get(id) ?? { id, day, academy, unpublished: false, blocks: [] };
    entry.blocks.push(toBlock(s, academy));
    days.set(id, entry);
  }
  for (const d of days.values()) {
    d.blocks.sort((a, b) => a.session.start.toMillis() - b.session.start.toMillis());
    const live = d.blocks.filter((b) => b.state !== 'cancelled');
    d.unpublished = d.academy.status === 'draft' || (live.length > 0 && live.every((b) => b.state === 'unpublished'));
  }
  return [...days.values()].sort(
    (a, b) => a.day.localeCompare(b.day) ||
      (a.academy.shortName || a.academy.name).localeCompare(b.academy.shortName || b.academy.name, undefined, { numeric: true })
  );
}
