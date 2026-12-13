/**
 * "Save changes and push" (Edit academy): work out what applying the academy's
 * defaults to its EXISTING sessions would change — the room (per-course default,
 * else the academy default) and who holds each coordinator slot (the primary
 * coordinator). Pure planning only; the modal performs the writes.
 *
 * Overwrites hand-set rooms and coordinator picks by design (owner decision).
 * Left alone: cancelled sessions, lunch/break blocks, and anything that has
 * already ended — a past day is a finalized record of what happened. TEST
 * blocks (the "includes test" box, or the word in the name/notes — the red
 * border) keep their room: tests sit in a computer lab, never the course room.
 */
import type { RoleSlot, SessionDoc } from '../../types';
import type { WithId } from '../../lib/firestore';
import { sessionFlag } from './sessionEvents';

export interface RoomDefault {
  room: string;
  roomId?: string;
}

export interface PushDefaultsInput {
  sessions: WithId<SessionDoc>[];
  defaultRoom: RoomDefault | null;
  courseRooms: Record<string, RoomDefault>;
  /** Primary coordinator uid ('' = leave coordinator slots alone). */
  primary: string;
  /** What to push (both when omitted). */
  what?: { rooms: boolean; coordinator: boolean };
  now: Date;
  /** Location a managed room implies (its category name), if any. */
  locationOf: (roomId: string) => string | undefined;
}

export interface SessionPush {
  session: WithId<SessionDoc>;
  /** New room, when it changes. roomId absent = custom text (clears roomId/roomIds). */
  room?: { room: string; roomId?: string; location: string };
  /** New slots + who gains / loses the block, when the coordinator changes. */
  staffing?: { roleSlots: RoleSlot[]; add: string[]; remove: string[]; status?: 'open' | 'fully_staffed' };
}

export function planDefaultsPush(input: PushDefaultsInput): SessionPush[] {
  const { sessions, defaultRoom, courseRooms, primary, now, locationOf } = input;
  const what = input.what ?? { rooms: true, coordinator: true };
  const out: SessionPush[] = [];
  for (const s of sessions) {
    if (s.status === 'cancelled' || s.kind === 'lunch' || !s.start || !s.end) continue;
    if (s.end.toMillis() < now.getTime()) continue;
    const push: SessionPush = { session: s };

    // ── Room ────────────────────────────────────────────────────────────────
    const target = courseRooms[s.courseName] ?? (defaultRoom?.room ? defaultRoom : null);
    const isTest = !!s.includesTest || sessionFlag(s) === 'test';
    if (what.rooms && !isTest && target?.room) {
      const curIds = s.roomIds?.length ? s.roomIds : s.roomId ? [s.roomId] : [];
      const wantIds = target.roomId ? [target.roomId] : [];
      const same =
        s.room === target.room &&
        (s.roomId ?? '') === (target.roomId ?? '') &&
        curIds.length === wantIds.length &&
        curIds.every((id, i) => id === wantIds[i]);
      if (!same) {
        const location = (target.roomId && locationOf(target.roomId)) || s.location;
        push.room = { room: target.room, ...(target.roomId ? { roomId: target.roomId } : {}), location };
      }
    }

    // ── Coordinator slots ───────────────────────────────────────────────────
    const slots = s.roleSlots ?? [];
    // Already on this session in another role (e.g. as lead): one sign-up per
    // person per session, so leave this block's staffing as it is.
    const elsewhere = slots.some((sl) => sl.role !== 'coordinator' && sl.filledBy.includes(primary));
    if (what.coordinator && primary && !elsewhere && slots.some((sl) => sl.role === 'coordinator')) {
      let changed = false;
      const next = slots.map((sl) => {
        if (sl.role !== 'coordinator') return sl;
        // Primary first; a 2-person coordinator slot keeps its other holder.
        const filledBy = [primary, ...sl.filledBy.filter((u) => u !== primary)].slice(0, Math.max(1, sl.count));
        if (filledBy.length === sl.filledBy.length && filledBy.every((u, i) => u === sl.filledBy[i])) return sl;
        changed = true;
        return { ...sl, filledBy };
      });
      if (changed) {
        const before = new Set(slots.flatMap((sl) => sl.filledBy));
        const after = new Set(next.flatMap((sl) => sl.filledBy));
        const liveStatus =
          s.status === 'open' || s.status === 'fully_staffed'
            ? next.every((sl) => sl.filledBy.length >= sl.count) ? 'fully_staffed' : 'open'
            : undefined;
        push.staffing = {
          roleSlots: next,
          add: [...after].filter((u) => !before.has(u)),
          remove: [...before].filter((u) => !after.has(u)),
          ...(liveStatus && liveStatus !== s.status ? { status: liveStatus } : {}),
        };
      }
    }

    if (push.room || push.staffing) out.push(push);
  }
  return out;
}
