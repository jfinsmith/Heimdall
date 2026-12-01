/**
 * Instructor certification RENEWAL tracking (Admin → Roster & Certifications).
 *
 * To renew, a member needs a roster from a class they TAUGHT for every topic
 * they are certified in, taught within the current cycle: after their previous
 * expiration (current expiration minus four years) and no later than today.
 *
 * A topic counts as taught when the member filled a lead, assistant or
 * safety-officer slot that REQUIRES that certification, on a class day that has
 * already happened and was not cancelled. The slot's requirement is what ties a
 * class to a certification, so a Handgun range day credits Handgun and a
 * classroom course credits General Instructor. A class in a HIGH-LIABILITY
 * topic (Handgun, Carbine, DT, Vehicle Ops, First Aid) also counts toward
 * General Instructor; a General class never counts toward a high-liability one.
 */
import type { WithId } from '../../lib/firestore';
import type { CertRecordOnFile, QualificationKey, SessionDoc, SlotRole, UserDoc } from '../../types';
import { isInstructorQual, trustedQualifications } from '../../types';
import { march31 } from '../../lib/time';
import { localDateStr } from '../cadre/roster/attendanceRoster';

/** Slots that count as teaching (role players and coordinators don't). */
export const TEACHING_ROLES: SlotRole[] = ['lead', 'assistant', 'safety_officer'];
/** FDLE instructor certificates renew every four years, on 3/31. */
export const CERT_CYCLE_YEARS = 4;

export interface TeachingCredit {
  sessionId: string;
  academyId: string;
  /** Local yyyy-mm-dd of the class day. */
  date: string;
  courseName: string;
  role: SlotRole;
  /** Clock times, e.g. "0800" / "1700" — to find the paper roster. */
  startTime: string;
  endTime: string;
  /** Set on a General Instructor credit earned through a high-liability class. */
  viaTopic?: QualificationKey;
}

/** High-liability certifications: teaching one also counts for General Instructor. */
export const HIGH_LIABILITY_QUALS: QualificationKey[] = ['handgun', 'carbine', 'dt', 'vehicle_ops', 'first_aid'];
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;

/** Every past, live teaching slot per member, by the certification it required. */
export type TeachingIndex = Map<string, Map<QualificationKey, TeachingCredit[]>>;

export function buildTeachingIndex(sessions: WithId<SessionDoc>[], now: Date = new Date()): TeachingIndex {
  const index: TeachingIndex = new Map();
  for (const s of sessions) {
    if (s.kind === 'lunch' || s.status === 'cancelled' || !s.end || s.end.toDate() > now) continue;
    const date = localDateStr(s.start.toDate());
    const startTime = hhmm(s.start.toDate());
    const endTime = hhmm(s.end.toDate());
    for (const slot of s.roleSlots ?? []) {
      const key = slot.requiredQualificationKey;
      if (!key || !TEACHING_ROLES.includes(slot.role)) continue;
      const keys: [QualificationKey, QualificationKey | undefined][] = [[key, undefined]];
      if (HIGH_LIABILITY_QUALS.includes(key)) keys.push(['general', key]);
      for (const uid of slot.filledBy ?? []) {
        let byKey = index.get(uid);
        if (!byKey) index.set(uid, (byKey = new Map()));
        for (const [k, via] of keys) {
          const list = byKey.get(k) ?? [];
          // One credit per class day per course, however many blocks that day;
          // the day's span widens to cover them all.
          const same = list.find((c) => c.date === date && c.academyId === s.academyId && c.courseName === s.courseName);
          if (same) {
            if (startTime < same.startTime) same.startTime = startTime;
            if (endTime > same.endTime) same.endTime = endTime;
            if (!via) same.viaTopic = undefined;
            continue;
          }
          list.push({ sessionId: s.id, academyId: s.academyId, date, courseName: s.courseName, role: slot.role, startTime, endTime, ...(via ? { viaTopic: via } : {}) });
          byKey.set(k, list);
        }
      }
    }
  }
  for (const byKey of index.values()) for (const list of byKey.values()) list.sort((a, b) => b.date.localeCompare(a.date));
  return index;
}

export interface TopicStatus {
  key: QualificationKey;
  /** Taught in this cycle, newest first. */
  credits: TeachingCredit[];
  taught: boolean;
  /** Marked by staff: the roster is on file outside Heimdall. */
  onFile: CertRecordOnFile | null;
  /** Taught in Heimdall, or on file — counts toward renewal. */
  done: boolean;
}
export interface RenewalStatus {
  /** 'none' = no expiration on file; nothing can be measured. */
  state: 'none' | 'ready' | 'needs_teaching' | 'no_topics';
  expYear: number | null;
  /** The cycle being measured, yyyy-mm-dd (from is exclusive, to inclusive). */
  window: { from: string; to: string } | null;
  topics: TopicStatus[];
  /** Verified certification topics with neither a class taught nor a roster on file. */
  missing: number;
  /** Claimed certifications not yet verified — not required, shown greyed. */
  unverified: QualificationKey[];
}

export interface NoShowRecord { date: string; courseName: string; academyId: string }
/** NO SHOW records per member, newest first. */
export function buildNoShowIndex(sessions: WithId<SessionDoc>[]): Map<string, NoShowRecord[]> {
  const out = new Map<string, NoShowRecord[]>();
  for (const s of sessions) {
    for (const n of s.noShows ?? []) {
      const list = out.get(n.uid) ?? [];
      list.push({ date: localDateStr(s.start.toDate()), courseName: s.courseName, academyId: s.academyId });
      out.set(n.uid, list);
    }
  }
  for (const list of out.values()) list.sort((a, b) => b.date.localeCompare(a.date));
  return out;
}

/** The most recent class a member taught (any certification), or null. */
export function lastTaught(index: TeachingIndex, uid: string): TeachingCredit | null {
  let best: TeachingCredit | null = null;
  for (const list of index.get(uid)?.values() ?? []) if (list[0] && (!best || list[0].date > best.date)) best = list[0];
  return best;
}

/** General Instructor classes to LIST: general topics only. High-liability
 *  classes still satisfy General, but are listed under their own topic. */
export const listedCredits = (t: Pick<TopicStatus, 'key' | 'credits'>): TeachingCredit[] =>
  t.key === 'general' ? t.credits.filter((c) => !c.viaTopic) : t.credits;

export function renewalStatus(user: Pick<UserDoc, 'qualifications' | 'verifiedQualKeys' | 'instructorCertExpires' | 'certRecordsOnFile'>, index: TeachingIndex, uid: string, now: Date = new Date()): RenewalStatus {
  const quals = trustedQualifications(user).filter((q) => isInstructorQual(q.key));
  const verified = quals.filter((q) => q.verified).map((q) => q.key);
  const unverified = quals.filter((q) => !q.verified).map((q) => q.key);
  const exp = user.instructorCertExpires?.toDate();
  if (!exp) {
    const topics = verified.map((key) => ({ key, credits: [], taught: false, onFile: null, done: false }));
    return { state: 'none', expYear: null, window: null, topics, missing: verified.length, unverified };
  }
  const expYear = exp.getFullYear();
  const from = localDateStr(march31(expYear - CERT_CYCLE_YEARS));
  const to = localDateStr(exp < now ? exp : now);
  const mine = index.get(uid);
  const onFileThisCycle = user.certRecordsOnFile?.[String(expYear)] ?? {};
  const topics = verified.map((key) => {
    const credits = (mine?.get(key) ?? []).filter((c) => c.date > from && c.date <= to);
    const onFile = onFileThisCycle[key] ?? null;
    return { key, credits, taught: credits.length > 0, onFile, done: credits.length > 0 || !!onFile };
  });
  const missing = topics.filter((t) => !t.done).length;
  return {
    state: topics.length === 0 ? 'no_topics' : missing === 0 ? 'ready' : 'needs_teaching',
    expYear, window: { from, to }, topics, missing, unverified,
  };
}

/** The 3/31 a renewal moves an expiration to. */
export const renewedExpiration = (expYear: number): Date => march31(expYear + CERT_CYCLE_YEARS);

/** The renewal season in progress: the next 3/31 on or after today. */
export function currentRenewalYear(now: Date = new Date()): number {
  return now <= march31(now.getFullYear()) ? now.getFullYear() : now.getFullYear() + 1;
}

/** "Lastname, Firstname" sort key — uses the split name fields when present. */
export function lastFirstKey(u: Pick<UserDoc, 'firstName' | 'lastName' | 'displayName'>): string {
  if (u.lastName?.trim()) return `${u.lastName.trim()}, ${u.firstName?.trim() ?? ''}`.trim();
  const parts = (u.displayName ?? '').trim().split(/\s+/);
  return parts.length < 2 ? u.displayName ?? '' : `${parts[parts.length - 1]}, ${parts.slice(0, -1).join(' ')}`;
}
