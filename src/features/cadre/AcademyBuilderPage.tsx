/**
 * CADRE — Schedule Builder (the centerpiece).
 * Per-academy: drag/drop calendar, add sessions from the discipline's
 * curriculum, recurring generator, per-course hours vs the curriculum
 * minimums, holiday / room / lunch / weekend banners (each with a "show on
 * calendar" jump), pay periods, two-stage publishing (academy publish →
 * sessions visible; per-course "open sign-ups" → instructors can register),
 * academy editing.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import listPlugin from '@fullcalendar/list';
import interactionPlugin from '@fullcalendar/interaction';
import type { EventDropArg } from '@fullcalendar/core';
import type { EventResizeDoneArg } from '@fullcalendar/interaction';
import { addDoc, collection, deleteDoc, deleteField, doc, serverTimestamp, Timestamp, updateDoc, where, writeBatch } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../../lib/firebase';
import { useCollection, useDoc, type WithId } from '../../lib/firestore';
import { useCurriculum, useAllCurricula } from '../../lib/curricula';
import { useAuth } from '../../auth/AuthContext';
import { can } from '../../lib/rbac';
import { hoursBetween, tsFromDate, toTimeInputValue, toDateInputValue, fmtDate, isValidDuration, isSameLocalDay } from '../../lib/time';
import { holidaysForYear, holidayBackgroundEvents, observedHolidayDatesInRange, HOLIDAY_PAY_HOURS } from '../../lib/holidays';
import type { AcademyDoc, CoursePublishTarget, QualificationKey, RoomCategoryDoc, RoomDoc, RosterMemberDoc, SessionDoc, UserDoc, ScheduleChangeQueueDoc } from '../../types';
import { QUALIFICATION_LABELS, ADMIN_ROLES } from '../../types';
import { Badge, Button, Field, Input, PageHeader, Select } from '../../components/ui';
import { Modal } from '../../components/Modal';
import { SessionFormModal } from './SessionFormModal';
import { PastSessionModal } from './PastSessionModal';
import { PastEditGate } from './PastEditGate';
import { PublicLinkSection } from './PublicLinkSection';
import { LunchBlockModal } from './LunchBlockModal';
import { RecurringGeneratorModal } from './RecurringGeneratorModal';
import { nextSessionDate } from './roster/attendanceRoster';
import { CloneAcademyModal } from './AcademiesPage';
import { RoomSelect } from './rooms/RoomSelect';
import { findRoomConflict, roomExemptAcademy, draftHolderAcademy, academyHolderLabel, loadRoomBookings, loadRoomReservations, overlaps } from './rooms/roomBooking';
import { SessionDetailModal } from '../sessions/SessionDetailModal';
import { sessionToEvent, renderEventContent } from './sessionEvents';
import { ACADEMY_COLORS } from '../../lib/academyColors';
import { academyPayPeriods, payPeriodStart, DEFAULT_PAY_PERIOD_TARGET, q } from '../../lib/payPeriods';
import { PayPeriodPanel } from './PayPeriodPanel';
import { planDefaultsPush } from './pushDefaults';
import { useGlobalSettings } from '../../app/providers';
import { logAudit } from '../sessions/audit';
import { friendlyError } from '../../lib/callableError';

const academyApproval = httpsCallable<
  { academyId: string; action: 'submit' | 'approve' | 'request_changes' | 'force'; sergeantId?: string; note?: string },
  { ok: boolean; state: string }
>(functions, 'academyApproval');

/**
 * Route shell: remounts the builder per academy. The router reuses ONE element
 * for /cadre/academies/:academyId, so going builder → builder (an approval
 * notification's link from the bell, then Back) kept the previous academy's
 * calendar position, search and any open dialog — an open editor could then
 * save the old class's form onto the new one.
 */
export function AcademyBuilderPage() {
  const { academyId } = useParams<{ academyId: string }>();
  return <AcademyBuilder key={academyId} academyId={academyId} />;
}

function AcademyBuilder({ academyId }: { academyId: string | undefined }) {
  const { firebaseUser, orgId, role } = useAuth();
  const { data: academy, loading: academyLoading } = useDoc<AcademyDoc>(academyId ? `academies/${academyId}` : null);
  const { data: curriculum } = useCurriculum(academy?.discipline);
  const { data: sessions } = useCollection<SessionDoc>(
    academyId ? 'sessions' : null,
    [where('academyId', '==', academyId ?? '')],
    [academyId]
  );
  // All org academies — for room-conflict template exclusion + holder labels.
  const { data: allAcademies } = useCollection<AcademyDoc>('academies');
  // Roster headcount (real academies only) — active cadets, withdrawals removed.
  const { data: rosterMembers } = useCollection<RosterMemberDoc>(
    academy && !academy.isTemplate ? `academies/${academyId}/roster` : null,
    [],
    [academyId, academy?.isTemplate]
  );
  // Same headcount the day roster / attendance use — dismissed cadets are gone too.
  const classSize = rosterMembers.filter((m) => m.status !== 'withdrawn' && m.status !== 'dismissed' && !m.blockTaker).length;

  const settings = useGlobalSettings();
  const disabledHolidays = useMemo(() => new Set(settings?.disabledHolidays ?? []), [settings]);
  const observedHolidays = useMemo(() => new Set(settings?.observedHolidays ?? []), [settings]);
  const payTarget = settings?.payPeriodTargetHours ?? DEFAULT_PAY_PERIOD_TARGET;
  const calRef = useRef<FullCalendar>(null);
  // Timer for the "show on calendar" red day-pulse (see goToSessionOnCalendar).
  const flashTimerRef = useRef<number | null>(null);

  const [cloneOpen, setCloneOpen] = useState(false);
  const [formSession, setFormSession] = useState<WithId<SessionDoc> | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  // A past session opens the as-taught corrections modal, never the editor.
  const [pastSession, setPastSession] = useState<WithId<SessionDoc> | null>(null);
  // Past session awaiting the PastEditGate acknowledgment before full editing.
  const [pastGateSession, setPastGateSession] = useState<WithId<SessionDoc> | null>(null);
  const [formDate, setFormDate] = useState<string | undefined>(undefined);
  const [recurringOpen, setRecurringOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [showWeekends, setShowWeekends] = useState(false);
  // Day documents: pick a date, print that day's attendance rosters (+ exam
  // forms on a test day). Defaults to today.
  const [rosterDate, setRosterDate] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const [search, setSearch] = useState('');
  const [detailSession, setDetailSession] = useState<WithId<SessionDoc> | null>(null);
  const [lunchOpen, setLunchOpen] = useState(false);
  const [lunchSession, setLunchSession] = useState<WithId<SessionDoc> | null>(null);
  // Shared prefill for the add-block dialogs (date + time from a calendar click),
  // preserved when switching between the Session and Lunch forms.
  const [addTime, setAddTime] = useState<string | undefined>(undefined);
  const [weekendDismissed, setWeekendDismissed] = useState(false);
  // Publish / unpublish in flight — a second click mid-write could flip it back.
  const [publishing, setPublishing] = useState(false);
  const [signupModal, setSignupModal] = useState<{
    label: string;
    mode: 'open' | 'announce';
    group: { open: number; scheduled: number; upcomingScheduled: number; total: number };
  } | null>(null);

  // Malformed docs (a missing timestamp) are dropped here too — every tally and
  // banner below dereferences start/end, so one bad session would otherwise
  // blank the whole page (the calendar mapper already guards the same way).
  const liveSessions = useMemo(() => sessions.filter((s) => s.status !== 'cancelled' && !!s.start && !!s.end), [sessions]);
  // Schedule-change notices waiting out the org's quiet period (server-owned
  // queue; one entry per edited session). Shown so a coordinator knows the
  // email is coming — and that another adjustment simply restarts the clock.
  const { data: pendingNotices } = useCollection<ScheduleChangeQueueDoc>(
    academyId ? 'scheduleChangeQueue' : null,
    academyId ? [where('academyId', '==', academyId)] : [],
    [academyId]
  );
  const quietMinutes = settings?.scheduleChangeQuietMinutes ?? 5;
  // Anything (session OR lunch block) landing on a Saturday/Sunday — surfaced as
  // a dismissable heads-up (often a clone/recurring artifact), like the holiday alert.
  const weekendItems = useMemo(
    () => liveSessions.filter((s) => { const d = s.start.toDate().getDay(); return d === 0 || d === 6; }),
    [liveSessions]
  );

  // Observed holidays add the org's holiday-pay hours each. Scanned over WHOLE
  // pay periods the academy touches, not the academy's exact date window — a
  // class that starts Tuesday because Monday is MLK still gets that Monday's
  // pay credit in its first period. (The calendar toolbar's per-period readout
  // scans the visible two-week range, so clamping to academy dates here made
  // the panel disagree with the calendar by exactly one holiday credit.)
  const holidayPayHours = settings?.holidayPayHours ?? HOLIDAY_PAY_HOURS;
  // Pay periods: ALL paid time (FDLE + agency + observed-holiday pay), grouped
  // bi-weekly vs the target. Shared with the read-only Viewer page.
  const payPeriods = useMemo(
    () => (academy ? academyPayPeriods(liveSessions, academy.startDate.toDate(), academy.endDate.toDate(), observedHolidays, holidayPayHours) : []),
    [academy, liveSessions, observedHolidays, holidayPayHours]
  );

  // Live hours readout in the calendar toolbar for whatever range is visible.
  const [viewRange, setViewRange] = useState<{ start: Date; end: Date; type: string } | null>(null);
  const hoursInfo = useMemo(() => {
    if (!viewRange) return null;
    // FullCalendar trims HIDDEN days off the range end: with "Show weekends"
    // off (the default) a 2-week view ends on the second Saturday, so a block
    // on the period's last weekend dropped out of this readout while the Pay
    // periods panel still counted it. Sum the full 14 / 7 days from the start.
    const spanDays = viewRange.type === 'twoWeek' ? 14 : viewRange.type === 'timeGridWeek' ? 7 : 0;
    let rangeEnd = viewRange.end;
    if (spanDays) {
      rangeEnd = new Date(viewRange.start);
      rangeEnd.setDate(rangeEnd.getDate() + spanDays);
    }
    const sessionHours = liveSessions
      .filter((s) => {
        const t = s.start.toMillis();
        return t >= viewRange.start.getTime() && t < rangeEnd.getTime();
      })
      .reduce((a, s) => a + (s.hours || 0), 0);
    // Add observed-holiday pay for any observed holidays in the range.
    const holidayHours = observedHolidayDatesInRange(viewRange.start, rangeEnd, observedHolidays).length * holidayPayHours;
    const total = q(sessionHours + holidayHours);
    if (viewRange.type === 'twoWeek') {
      const onTarget = Math.abs(total - payTarget) < 0.01;
      return { text: `Pay period: ${total} / ${payTarget} hrs`, color: onTarget ? '#15803d' : '#b91c1c', bold: true };
    }
    if (viewRange.type === 'timeGridWeek') {
      return { text: `Week: ${total} hrs`, color: '#16203a', bold: true };
    }
    return { text: `${total} hrs in view`, color: '#64748b', bold: false };
  }, [viewRange, liveSessions, payTarget, observedHolidays, holidayPayHours]);

  // Paint the custom toolbar label imperatively (reliable across FC re-renders).
  React.useEffect(() => {
    const id = requestAnimationFrame(() => {
      const el = document.querySelector('#builder-calendar .fc-hoursLabel-button') as HTMLElement | null;
      if (el) {
        el.textContent = hoursInfo?.text ?? '';
        el.style.color = hoursInfo?.color ?? 'inherit';
        el.style.fontWeight = hoursInfo?.bold ? '700' : '500';
      }
    });
    return () => cancelAnimationFrame(id);
  }, [hoursInfo]);

  // In the 2-week view, draw a bold black divider on the Monday that starts the
  // second week (separating the two weeks of the pay period).
  React.useEffect(() => {
    const id = requestAnimationFrame(() => {
      const root = document.getElementById('builder-calendar');
      if (!root) return;
      root.querySelectorAll('.hd-week-split').forEach((e) => e.classList.remove('hd-week-split'));
      if (viewRange?.type !== 'twoWeek') return;
      const mid = new Date(viewRange.start);
      mid.setDate(mid.getDate() + 7);
      const pad = (n: number) => String(n).padStart(2, '0');
      const ds = `${mid.getFullYear()}-${pad(mid.getMonth() + 1)}-${pad(mid.getDate())}`;
      root.querySelectorAll(`[data-date="${ds}"]`).forEach((e) => e.classList.add('hd-week-split'));
    });
    return () => cancelAnimationFrame(id);
  }, [viewRange, showWeekends]);

  /** Jump the calendar to a pay period's two weeks in the 2-week time-grid view. */
  function viewPayPeriod(start: Date) {
    calRef.current?.getApi().changeView('twoWeek', start);
    document.getElementById('builder-calendar')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  /** Only FDLE-countable sessions feed the program-hours tally — agency-only
   *  blocks (PSO assignments, resiliency days, formation…) are excluded. */
  const fdleSessions = useMemo(() => liveSessions.filter((s) => s.countsTowardFdle !== false), [liveSessions]);
  // Round to the quarter-hour so float accumulation never shows e.g. 769.99999.
  const scheduledHours = useMemo(() => q(fdleSessions.reduce((sum, s) => sum + (s.hours || 0), 0)), [fdleSessions]);

  // Shade holidays across the academy's own span (start→end year), so a class
  // running into a future year still shows its holidays — not a fixed window.
  const holidayRange = useMemo(() => {
    if (!academy) return undefined;
    return { fromYear: academy.startDate.toDate().getFullYear(), toYear: academy.endDate.toDate().getFullYear() };
  }, [academy]);

  // Free-text search to locate a course (e.g. "defensive tactics") anywhere on
  // the calendar. Matching sessions stay; the rest drop off until cleared.
  const matchedSessions = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return sessions;
    return sessions.filter((s) =>
      [s.courseName, s.title, s.room, s.notes].filter(Boolean).join(' ').toLowerCase().includes(term)
    );
  }, [sessions, search]);

  // Cumulative curriculum coverage per session: walking the FDLE blocks in time
  // order, each curriculum course accrues hours, so a block shows "6/12" then the
  // next block of the same course shows "12/12". Non-curriculum/custom blocks omit it.
  const coverageBySession = useMemo(() => {
    const out = new Map<string, string>();
    if (!curriculum) return out;
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const minByCourse = new Map(curriculum.courses.map((c) => [norm(c.name), c.minHours]));
    const running = new Map<string, number>();
    for (const s of [...fdleSessions].sort((a, b) => a.start.toMillis() - b.start.toMillis())) {
      const key = norm(s.courseName);
      const min = minByCourse.get(key);
      if (min == null) continue;
      const now = (running.get(key) ?? 0) + (s.hours || 0);
      running.set(key, now);
      out.set(s.id, `${q(now)}/${min}`);
    }
    return out;
  }, [curriculum, fdleSessions]);

  const events = useMemo(
    () => [...matchedSessions.map((s) => sessionToEvent(s, { editable: true, coverage: coverageBySession.get(s.id) })), ...holidayBackgroundEvents(disabledHolidays, observedHolidays, holidayRange, { labelInBody: true })],
    [matchedSessions, coverageBySession, disabledHolidays, observedHolidays, holidayRange]
  );

  // Jump to the earliest match so a hit far out on the calendar is found, not
  // just filtered — ONCE per search term. matchedSessions gets a new identity
  // on every Firestore snapshot, so keying the jump on it alone yanked the
  // calendar back to the first match after every drag or save made while a
  // search was active.
  const jumpedForSearch = useRef('');
  React.useEffect(() => {
    const term = search.trim().toLowerCase();
    if (!term) {
      jumpedForSearch.current = '';
      return;
    }
    if (jumpedForSearch.current === term || matchedSessions.length === 0) return;
    const dated = matchedSessions.filter((s) => !!s.start);
    if (dated.length === 0) return;
    jumpedForSearch.current = term;
    const earliest = dated.reduce((a, b) => (a.start.toMillis() <= b.start.toMillis() ? a : b));
    calRef.current?.getApi().gotoDate(earliest.start.toDate());
  }, [search, matchedSessions]);

  /**
   * Per-curriculum-course progress. Each session is assigned to exactly ONE
   * course (exact name match, since catalog course names == curriculum names)
   * so a session never counts toward two rows — e.g. "DUI Traffic Stops" no
   * longer also inflates "Traffic Stops".
   */
  const courseProgress = useMemo(() => {
    if (!curriculum) return [];
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const hoursByCourse = new Map<string, number>();
    for (const s of fdleSessions) {
      hoursByCourse.set(norm(s.courseName), (hoursByCourse.get(norm(s.courseName)) ?? 0) + (s.hours || 0));
    }
    // Per-course TEST tracking: the includesTest checkbox is authoritative, and
    // the legacy convention of writing "Test" in Notes still counts so existing
    // schedules track without re-editing every session. Scans ALL live sessions
    // — not just FDLE-counting ones — because a test block with "counts toward
    // FDLE hours" unchecked is still the topic's test.
    const testByCourse = new Set<string>();
    for (const s of liveSessions) {
      if (s.kind === 'lunch') continue;
      if (s.includesTest === true || /\btest\b/i.test(s.notes ?? '')) testByCourse.add(norm(s.courseName));
    }
    // High-liability flag comes from the discipline's own curriculum block.
    return curriculum.courses.map((c) => {
      const scheduled = q(hoursByCourse.get(norm(c.name)) ?? 0);
      return {
        ...c,
        scheduled,
        delta: q(scheduled - c.minHours),
        highLiability: !!c.highLiability,
        testScheduled: testByCourse.has(norm(c.name)),
      };
    });
  }, [curriculum, fdleSessions, liveSessions]);

  // Lunch integrity sweep: a lunch window OUTSIDE its class time silently
  // under-counts hours (the CO 70 bug), and an 8+ hour day with NO lunch
  // shouldn't happen — both surface here with a jump to the session.
  const lunchIssues = useMemo(() => {
    const out: { session: WithId<SessionDoc>; issue: string }[] = [];
    for (const s of liveSessions) {
      if (s.kind === 'lunch' || !s.start || !s.end) continue;
      const start = s.start.toDate();
      const end = s.end.toDate();
      if (s.lunchMinutes && s.lunchStart) {
        const [h, m] = s.lunchStart.split(':').map(Number);
        const ls = new Date(start);
        ls.setHours(h, m || 0, 0, 0);
        const le = new Date(ls.getTime() + s.lunchMinutes * 60e3);
        if (ls < start || le > end) {
          out.push({
            session: s,
            issue: `${s.lunchMinutes}-min lunch at ${s.lunchStart} is OUTSIDE the ${toTimeInputValue(start)}–${toTimeInputValue(end)} class — hours are under-counted`,
          });
          continue;
        }
      }
      if (!s.lunchMinutes && hoursBetween(start, end) > 8) {
        out.push({ session: s, issue: `${q(hoursBetween(start, end))} hrs scheduled with NO lunch` });
      }
    }
    return out.sort((a, b) => a.session.start.toMillis() - b.session.start.toMillis());
  }, [liveSessions]);

  /** Sessions landing on school holidays (the post-clone trap). */
  const holidayConflicts = useMemo(() => {
    // Templates get this sweep too: in practice templates carry REAL upcoming
    // dates (the next quarter's calendar), so a session sitting on Veterans
    // Day needs flagging while AUTHORING, not only after cloning. (Briefly
    // gated off for templates in Sept 2026 on a wrong-year theory — reverted.)
    const holidayDates = new Map<string, string>();
    // Cover the academy's own span (clamped to a sane minimum) so a session in
    // any year — including future ones — is still checked against holidays.
    const now = new Date().getFullYear();
    const fromYear = Math.min(academy?.startDate.toDate().getFullYear() ?? now, now) - 1;
    const toYear = Math.max(academy?.endDate.toDate().getFullYear() ?? now, now) + 1;
    for (let y = fromYear; y <= toYear; y++) {
      for (const h of holidaysForYear(y, disabledHolidays)) holidayDates.set(h.date.toDateString(), h.name);
    }
    return liveSessions
      // Agency/custom blocks (PSO assignments, etc.) on a holiday are intentional
      // — only FDLE academy sessions on a closed day are a real conflict.
      .filter((s) => s.countsTowardFdle !== false)
      .map((s) => ({ session: s, holiday: holidayDates.get(s.start.toDate().toDateString()) }))
      .filter((x): x is { session: WithId<SessionDoc>; holiday: string } => !!x.holiday);
  }, [liveSessions, disabledHolidays, academy]);

  // Room double-bookings — the running ledger of first-publish-wins. Conflicts
  // enter via "Use template" (bulk copy, no per-day gate) or a deliberate
  // "schedule anyway" past a soft warning (draft classes hold rooms softly;
  // published classes and reservations hold them hard). BOTH academies see the
  // overlap here until one of them moves — the room belongs to whichever class
  // publishes first. Advisory async sweep: for each managed room this academy's
  // live sessions hold, load the other holders + reservations once and flag
  // overlaps. Templates skip it — their sessions aren't real bookings.
  const [roomConflicts, setRoomConflicts] = useState<{ session: WithId<SessionDoc>; label: string }[]>([]);
  useEffect(() => {
    if (!academy?.orgId || roomExemptAcademy(academy)) { setRoomConflicts([]); return; }
    const holders = liveSessions
      .map((s) => ({ s, rooms: s.roomIds?.length ? s.roomIds : s.roomId ? [s.roomId] : [] }))
      .filter((x) => x.rooms.length);
    const roomIds = [...new Set(holders.flatMap((x) => x.rooms))];
    if (!roomIds.length) { setRoomConflicts([]); return; }
    const orgId = academy.orgId;
    let stale = false;
    (async () => {
      try {
        const acadById = new Map(allAcademies.map((a) => [a.id, a]));
        const found = new Map<string, { session: WithId<SessionDoc>; label: string }>();
        for (const rid of roomIds) {
          const [bookings, holds] = await Promise.all([loadRoomBookings(orgId, rid), loadRoomReservations(orgId, rid)]);
          const others = bookings.filter(
            (b) =>
              b.academyId !== academyId &&
              b.status !== 'cancelled' &&
              // A malformed booking holds no interval — skip it rather than
              // throw and (via the catch below) hide every real conflict.
              !!b.start &&
              !!b.end &&
              !roomExemptAcademy(acadById.get(b.academyId))
          );
          for (const { s, rooms } of holders) {
            if (found.has(s.id) || !rooms.includes(rid)) continue;
            const st = s.start.toDate();
            const en = s.end.toDate();
            const hit = others.find((b) => overlaps(st, en, b.start.toDate(), b.end.toDate()));
            const resHit = hit ? null : holds.find((r) => overlaps(st, en, r.start.toDate(), r.end.toDate()));
            if (hit) {
              found.set(s.id, { session: s, label: `${academyHolderLabel(acadById.get(hit.academyId))} — ${hit.title || hit.courseName}` });
            } else if (resHit) {
              found.set(s.id, { session: s, label: `🔒 reservation “${resHit.title || 'Reservation'}”` });
            }
          }
        }
        if (!stale) {
          setRoomConflicts([...found.values()].sort((a, b) => a.session.start.toMillis() - b.session.start.toMillis()));
        }
      } catch {
        // Advisory only — a failed sweep (index building, offline) shows nothing
        // rather than blocking the builder.
      }
    })();
    return () => { stale = true; };
  }, [liveSessions, academy, academyId, allAcademies]);

  /**
   * Courses grouped for the open-sign-ups control. Only FDLE courses that
   * actually need instructors signing up appear here — custom/agency blocks
   * (coordinator-run, only a coordinator slot) are excluded, so this list
   * mirrors curriculum coverage.
   */
  const courseGroups = useMemo(() => {
    const now = Date.now();
    const map = new Map<string, { scheduled: number; upcomingScheduled: number; open: number; total: number; firstStart: number; lastEnd: number }>();
    for (const s of liveSessions) {
      if (s.status === 'completed') continue;
      // Skip blocks that only have pre-assigned coordinator slots.
      const needsSignup = s.roleSlots.some((slot) => slot.role !== 'coordinator');
      if (!needsSignup) continue;
      // Same label setCourseSignups / the announce modal match on.
      const key = s.title || s.courseName;
      const g = map.get(key) ?? { scheduled: 0, upcomingScheduled: 0, open: 0, total: 0, firstStart: Infinity, lastEnd: 0 };
      g.total++;
      g.firstStart = Math.min(g.firstStart, s.start.toMillis());
      g.lastEnd = Math.max(g.lastEnd, s.end.toMillis());
      if (s.status === 'scheduled') {
        g.scheduled++;
        // Only sessions that haven't happened yet can be opened — past days are
        // finalized (setCourseSignups skips them), so don't offer an Open button
        // that would flip nothing.
        if (s.end.toMillis() >= now) g.upcomingScheduled++;
      }
      if (s.status === 'open' || s.status === 'fully_staffed') g.open++;
      map.set(key, g);
    }
    // Order by when each course is first taught, not alphabetically.
    return [...map.entries()].sort((a, b) => a[1].firstStart - b[1].firstStart);
  }, [liveSessions]);

  if (!academy) {
    // Still loading → nothing (no flash). Loaded-but-missing — a deleted class,
    // a stale notification link, another org's id — used to stay blank forever.
    if (academyLoading) return null;
    return (
      <div>
        <PageHeader back kicker="CADRE — Schedule Builder" title="Academy not found" />
        <p className="text-sm text-slate-600">
          This academy no longer exists or isn&apos;t available to your account.{' '}
          <Link to="/cadre/academies" className="text-bifrost-700 hover:underline">
            Back to Academies
          </Link>
        </p>
      </div>
    );
  }

  const hoursGap = q(academy.targetTotalHours - scheduledHours);
  const published = academy.status !== 'draft' && academy.status !== 'archived';
  // Course sign-ups master switch (absent = on). Primary coordinator
  // (coordinatorIds[0]) or sergeant+ may flip it — see the card's toggle.
  const signupsOn = academy.signupsEnabled !== false;
  const canToggleSignups =
    (!!role && (ADMIN_ROLES as readonly string[]).includes(role)) ||
    firebaseUser?.uid === (academy.coordinatorIds?.[0] ?? '');
  async function toggleSignupsEnabled() {
    const next = !signupsOn;
    try {
      await updateDoc(doc(db, 'academies', academyId!), { signupsEnabled: next, updatedAt: serverTimestamp() });
    } catch (err) {
      window.alert(`Could not change the sign-ups switch: ${friendlyError(err, 'unknown error')}`);
      return;
    }
    await logAudit(
      firebaseUser!.uid,
      'academy.signups_toggle',
      'academy',
      academyId!,
      `${next ? 'Enabled' : 'Disabled'} course sign-ups for ${academy!.shortName || academy!.name}`
    );
  }
  // Real classes can only be published after the captain's approval; templates skip it.
  const approvalState = academy.approval?.state ?? 'not_submitted';
  const canPublishNow = academy.isTemplate || approvalState === 'approved';

  async function onEventChange(arg: EventDropArg | EventResizeDoneArg) {
    const s = arg.event.extendedProps.session as WithId<SessionDoc> | undefined;
    if (!s) return;
    // FINALIZED: once a session's day has passed, its details are locked — the
    // record must reflect what happened (ATMS). Corrections go through the
    // "Record who taught" modal, not reschedules.
    if (s.end.toMillis() < Date.now()) {
      arg.revert();
      window.alert(
        'This day has passed — the class details are finalized. Open the session to record who actually taught, ' +
        'or use "Correct class details" there for a warned, audit-logged correction (FDLE records must reflect what actually happened).'
      );
      return;
    }
    const start = arg.event.start!;
    const end = arg.event.end ?? new Date(start.getTime() + (s.end.toMillis() - s.start.toMillis()));
    // A resize/drag that inverts the times (end <= start) would persist a
    // zero/negative-duration session — revert it instead of writing bad data.
    if (!isValidDuration(start, end)) {
      arg.revert();
      window.alert('A session must end after it starts. Move blocked — pick a valid time span.');
      return;
    }
    // Month-view RESIZE can stretch the end across days. A cross-day session
    // silently blocks its room for the whole span — months of phantom
    // "already booked" conflicts on every date in between. Sessions live on
    // one calendar day; block the write.
    if (!isSameLocalDay(start, end)) {
      arg.revert();
      window.alert('A session must start and end on the same day. To move it to another date, drag the whole block; to change its times, use the week or day view.');
      return;
    }
    // Block a drag/resize that double-books a managed room (the other save paths
    // already guard; this is the most common scheduler action). TEMPLATE (and
    // archived) academies skip it both ways: their sessions aren't real bookings,
    // so real bookings must not block moving them either.
    const acadOrgId = academy?.orgId;
    // Every managed room the session holds (multi-room scenario days included).
    const dragRoomIds = s.roomIds?.length ? s.roomIds : s.roomId ? [s.roomId] : [];
    if (dragRoomIds.length && acadOrgId && s.kind !== 'lunch' && !roomExemptAcademy(academy)) {
      const acadById = new Map(allAcademies.map((a) => [a.id, a]));
      // First-publish-wins: a DRAFT academy's drags soft-warn on every
      // conflict; a published one is hard-blocked by published classes and
      // reservations but only warned about draft holders.
      const savingDraft = academy?.status === 'draft';
      for (const rid of dragRoomIds) {
        let conflict: Awaited<ReturnType<typeof findRoomConflict>>;
        try {
          conflict = await findRoomConflict({
            orgId: acadOrgId,
            roomId: rid,
            start,
            end,
            excludeSessionId: s.id,
            ignoreAcademy: (id) => roomExemptAcademy(acadById.get(id)),
            softSession: (x) => savingDraft || draftHolderAcademy(acadById.get(x.academyId)),
            softReservations: savingDraft,
            labelFor: (x) => `${academyHolderLabel(acadById.get(x.academyId))} — ${x.title || x.courseName}`,
          });
        } catch {
          // A failed lookup (offline, index still building) used to abort here
          // with the block left drawn at its NEW spot and nothing saved.
          arg.revert();
          window.alert('Couldn’t verify room availability right now — the move was not saved. Please try again in a moment.');
          return;
        }
        if (conflict && conflict.soft) {
          if (
            !window.confirm(
              `${s.room || 'That room'} is already booked ${toTimeInputValue(conflict.start)}–${toTimeInputValue(conflict.end)} by ${conflict.label}.\n\nMove it anyway? The room belongs to whichever class is published first — the conflict stays flagged at the top of the builder until one of you moves.`
            )
          ) {
            arg.revert();
            return;
          }
        } else if (conflict) {
          arg.revert();
          window.alert(`${s.room || 'That room'} is already booked ${toTimeInputValue(conflict.start)}–${toTimeInputValue(conflict.end)} by ${conflict.label}. Move blocked — pick another time or room.`);
          return;
        }
      }
    }
    // The lunch window stays at its CONFIGURED clock time through a drag (an
    // academy's lunch hour is a fixed 12:00–13:00 regardless of where the
    // class block moves). If the kept lunch would land OUTSIDE the new span —
    // the under-count trap — warn and let the coordinator decide.
    if (s.kind !== 'lunch' && s.lunchMinutes && s.lunchStart) {
      const [lh, lm] = s.lunchStart.split(':').map(Number);
      const ls = new Date(start);
      ls.setHours(lh, lm || 0, 0, 0);
      const le = new Date(ls.getTime() + s.lunchMinutes * 60e3);
      if (ls < start || le > end) {
        if (
          !window.confirm(
            `Heads up: this session's ${s.lunchMinutes}-min lunch stays at ${s.lunchStart}, which falls OUTSIDE the new ${toTimeInputValue(start)}–${toTimeInputValue(end)} time — hours will under-count and the lunch-issues card will flag it.\n\nMove it anyway? (Cancel to put the session back, then adjust the lunch first.)`
          )
        ) {
          arg.revert();
          return;
        }
      }
    }
    try {
      await updateDoc(doc(db, 'sessions', s.id), {
        start: tsFromDate(start),
        end: tsFromDate(end),
        // Gjallarhorn skips notifying the dragger about their own reschedule.
        ...(firebaseUser ? { updatedBy: firebaseUser.uid } : {}),
        // Lunch placeholders never carry hours; sessions recompute from the new span
        // (preserving their lunch carve-out, unless lunch counts).
        hours:
          s.kind === 'lunch'
            ? 0
            : Math.max(0, hoursBetween(start, end) - (s.lunchCountsTowardHours ? 0 : (s.lunchMinutes ?? 0) / 60)),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      // FullCalendar already drew the block at its new spot — put it back so
      // the calendar never shows a move that didn't save.
      arg.revert();
      window.alert(`The move was not saved: ${friendlyError(err, 'unknown error')}`);
      return;
    }
    if (firebaseUser) {
      await logAudit(firebaseUser.uid, 'session.reschedule', 'session', s.id, `Moved ${s.courseName} to ${start.toLocaleString()}`);
    }
  }

  /** Academy publish: drafts become visible ('scheduled'); unpublish reverses. */
  async function togglePublish() {
    if (!firebaseUser || !academyId || publishing) return;
    const next = published ? 'draft' : 'published';
    // Unpublishing is a one-click bulk action that is slow to undo: every
    // session drops back to draft, and publishing again returns them as
    // 'scheduled' — each course's sign-ups must be re-opened by hand.
    if (
      next === 'draft' &&
      !window.confirm(
        `Unpublish "${academy!.shortName || academy!.name}"?\n\n` +
          'Every session is hidden from instructors and all open sign-ups close. Publishing again does NOT re-open them — each course has to be opened for sign-up again. Instructors who already signed up are not notified.'
      )
    ) {
      return;
    }
    // A full academy (courses + daily formation + lunch blocks) can exceed
    // Firestore's 500-write batch limit, which would fail the whole publish —
    // chunk the session flips, then flip the academy last so a mid-way failure
    // leaves it in its old state (re-clicking resumes the rest).
    const updates = sessions.flatMap((s): { id: string; status: 'scheduled' | 'draft' }[] => {
      if (next === 'published' && s.status === 'draft') return [{ id: s.id, status: 'scheduled' }];
      // Unpublish hides EVERY visible session, fully-staffed ones included.
      if (next === 'draft' && (s.status === 'scheduled' || s.status === 'open' || s.status === 'fully_staffed')) {
        return [{ id: s.id, status: 'draft' }];
      }
      return [];
    });
    setPublishing(true);
    try {
      for (let i = 0; i < updates.length; i += 450) {
        const batch = writeBatch(db);
        for (const u of updates.slice(i, i + 450)) batch.update(doc(db, 'sessions', u.id), { status: u.status, updatedAt: serverTimestamp() });
        await batch.commit();
      }
      await updateDoc(doc(db, 'academies', academyId), { status: next, updatedAt: serverTimestamp() });
      await logAudit(firebaseUser.uid, `academy.${next === 'published' ? 'publish' : 'unpublish'}`, 'academy', academyId, academy!.name);
    } catch (err) {
      window.alert(
        `Could not ${next === 'published' ? 'publish' : 'unpublish'} the academy: ${friendlyError(err, 'unknown error')}\n\nSome sessions may already have changed — click the button again to finish.`
      );
    } finally {
      setPublishing(false);
    }
  }

  /** Open (or close) sign-ups for every session of a course. Returns the count changed. */
  async function setCourseSignups(courseLabel: string, open: boolean): Promise<number> {
    if (!firebaseUser) return 0;
    const batch = writeBatch(db);
    let n = 0;
    for (const s of liveSessions) {
      const label = s.title || s.courseName;
      if (label !== courseLabel) continue;
      // Never open sign-ups for a day that already happened — those sessions are
      // finalized; staffing corrections go through the past-session modal.
      if (open && s.status === 'scheduled' && s.end.toMillis() >= Date.now()) {
        batch.update(doc(db, 'sessions', s.id), { status: 'open', updatedAt: serverTimestamp() });
        n++;
      }
      if (!open && (s.status === 'open' || s.status === 'fully_staffed')) {
        batch.update(doc(db, 'sessions', s.id), { status: 'scheduled', updatedAt: serverTimestamp() });
        n++;
      }
    }
    await batch.commit();
    await logAudit(
      firebaseUser.uid,
      open ? 'course.open_signups' : 'course.close_signups',
      'academy',
      academyId!,
      `${open ? 'Opened' : 'Closed'} sign-ups for ${n} "${courseLabel}" sessions`
    );
    return n;
  }

  /** The course card's Close button — surfaces a failed write instead of dropping it. */
  async function closeCourseSignups(courseLabel: string) {
    try {
      await setCourseSignups(courseLabel, false);
    } catch (err) {
      window.alert(`Could not close sign-ups for "${courseLabel}": ${friendlyError(err, 'unknown error')}`);
    }
  }

  /**
   * Queue the "sign-ups open" announcement for a course. Gjallarhorn emails the
   * chosen target (everyone eligible / a qualification / specific people). The
   * course is visible to all eligible instructors regardless — this only drives
   * the email blast, so a coordinator can soft-launch then notify the rest later.
   */
  async function announceCourse(courseLabel: string, target: CoursePublishTarget, sessionCount: number) {
    if (!firebaseUser || sessionCount <= 0) return;
    await addDoc(collection(db, 'coursePublishEvents'), {
      orgId: academy?.orgId ?? orgId,
      academyId: academyId!,
      courseLabel,
      sessionCount,
      target,
      requestedBy: firebaseUser.uid,
      createdAt: serverTimestamp(),
    });
    await logAudit(firebaseUser.uid, 'course.announce', 'academy', academyId!, `Announced "${courseLabel}" sign-ups (${target.mode})`);
  }

  /** Confirm handler for the Open-sign-ups modal. */
  async function confirmCourseSignups(emailTarget: CoursePublishTarget | null) {
    if (!signupModal) return;
    const { label, group, mode } = signupModal;
    if (mode === 'open') {
      const opened = await setCourseSignups(label, true);
      // Belt-and-braces: past days are skipped, so a fully-passed course opens
      // nothing — say so instead of silently doing nothing.
      if (opened === 0) {
        window.alert('Nothing to open — every remaining session of this course has already passed. Past days are finalized; record who taught from the calendar instead.');
        setSignupModal(null);
        return;
      }
      // The publish event ALWAYS fires on open — even "Don't send an email"
      // ({mode:'none'}) — because it's also what releases the HELD reservation
      // offers (people reserved in the builder pre-open get their one batched
      // "are you available?" email at this moment).
      await announceCourse(label, emailTarget ?? { mode: 'none' }, group.open + opened);
    } else if (emailTarget) {
      await announceCourse(label, emailTarget, group.open);
    }
    setSignupModal(null);
  }

  /** Jump the calendar to where a conflicted session sits so it can be moved in
   *  place — replaces the old auto "shift to next school day" (which moved
   *  sessions blindly, often onto an unintended day). */
  function goToSessionOnCalendar(s: WithId<SessionDoc>) {
    const api = calRef.current?.getApi();
    if (!api) return;
    // Stay in the builder's two-week view (jumping used to collapse to a
    // single week, losing the working context) — just navigate to the date.
    api.changeView('twoWeek', s.start.toDate());
    document.getElementById('builder-calendar')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    // Pulse the target day red for ~4s so the eye lands on it. Done at the DOM
    // level: FullCalendar owns these cells (React state would be wiped by its
    // re-renders anyway), and the class is cosmetic + self-removing. data-date
    // matches both the header cell and the time-grid column for that day.
    const dateAttr = toDateInputValue(s.start.toDate());
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    document.querySelectorAll('#builder-calendar .hd-flash-day').forEach((el) => el.classList.remove('hd-flash-day'));
    window.setTimeout(() => {
      const cells = document.querySelectorAll(`#builder-calendar [data-date="${dateAttr}"]`);
      cells.forEach((el) => el.classList.add('hd-flash-day'));
      flashTimerRef.current = window.setTimeout(() => {
        cells.forEach((el) => el.classList.remove('hd-flash-day'));
        flashTimerRef.current = null;
      }, 4200);
    }, 60); // let changeView finish painting the new range first
  }

  return (
    <div>
      <PageHeader
        back
        kicker="CADRE — Schedule Builder"
        title={academy.shortName ? `${academy.shortName} — ${academy.name}` : academy.name}
        actions={
          <>
            {!academy.isTemplate && (
              <Link
                to={`/cadre/academies/${academy.id}/roster`}
                className="inline-flex items-center justify-center gap-2 rounded-md bg-green-600 px-3.5 py-2 text-sm font-semibold text-white transition-colors hover:bg-green-500"
              >
                Roster{classSize > 0 ? ` (${classSize})` : ''}
              </Link>
            )}
            <Button onClick={() => setEditOpen(true)}>Edit academy</Button>
            <Button onClick={() => setCloneOpen(true)} title="Copy this schedule as a new academy or as a reusable template">
              Clone
            </Button>
            <Button onClick={() => setRecurringOpen(true)}>Recurring blocks</Button>
            <Button
              onClick={() => {
                setLunchSession(null);
                setFormDate(undefined);
                setAddTime(undefined);
                setLunchOpen(true);
              }}
            >
              Add lunch
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setFormSession(null);
                setFormDate(undefined);
                setAddTime(undefined);
                setFormOpen(true);
              }}
            >
              Add session
            </Button>
          </>
        }
      />

      {/* Hours tally vs target */}
      <div className="mb-4 flex flex-wrap items-center gap-4 rounded-lg border border-watch-100 bg-white px-5 py-4 shadow-sm">
        <div>
          <div className="text-xs uppercase tracking-wider text-watch-500">Program hours scheduled</div>
          <div className="text-2xl font-bold text-watch-900">
            {scheduledHours}
            <span className="text-base font-normal text-slate-400"> / {academy.targetTotalHours}</span>
          </div>
        </div>
        {!academy.isTemplate && (
          <Link to={`/cadre/academies/${academy.id}/roster`} className="rounded-md px-2 py-1 hover:bg-watch-50" title="View roster">
            <div className="text-xs uppercase tracking-wider text-watch-500">Class size</div>
            <div className="text-2xl font-bold text-watch-900">{classSize}</div>
          </Link>
        )}
        <div className="h-2 min-w-40 flex-1 overflow-hidden rounded-full bg-watch-100" role="progressbar"
          aria-valuenow={scheduledHours} aria-valuemax={academy.targetTotalHours} aria-label="Scheduled hours progress">
          <div
            className={`h-full ${hoursGap > 0 ? 'bg-bifrost-500' : 'bg-status-staffed'}`}
            style={{ width: `${Math.min(100, (scheduledHours / academy.targetTotalHours) * 100)}%` }}
          />
        </div>
        {hoursGap > 0 ? (
          <Badge tone="amber">{hoursGap} hrs remaining</Badge>
        ) : hoursGap < 0 ? (
          <Badge tone="navy">{-hoursGap} hrs over target</Badge>
        ) : (
          <Badge tone="green">Target met exactly</Badge>
        )}
        <div className="ml-auto flex items-center gap-2">
          {academy.isTemplate ? (
            // Templates never publish to a calendar — they're only used to create academies.
            <Badge tone="navy">Template</Badge>
          ) : (
            <>
              <Badge tone={published ? 'green' : 'slate'}>{academy.status.replace('_', ' ')}</Badge>
              <Button
                onClick={togglePublish}
                disabled={publishing || (!published && !canPublishNow)}
                title={!published && !canPublishNow ? 'Captain approval is required before publishing' : undefined}
              >
                {publishing ? 'Working…' : published ? 'Unpublish' : 'Publish to calendar'}
              </Button>
            </>
          )}
          <Link to={`/reports/print/${academy.id}`} target="_blank" rel="noopener" className="text-sm text-bifrost-700 hover:underline">
            Print view ↗
          </Link>
        </div>
      </div>

      {/* Chain-of-command approval before publishing (real classes only) */}
      {!academy.isTemplate && <ApprovalPanel academy={academy} />}

      {/* Pay periods — bi-weekly 85-hr targets (manage overtime) */}
      {payPeriods.length > 0 && <PayPeriodPanel payPeriods={payPeriods} target={payTarget} onView={viewPayPeriod} holidayPayHours={holidayPayHours} />}

      {/* Holiday conflicts — the post-clone trap */}
      {holidayConflicts.length > 0 && (
        <section className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4">
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-red-800">
            {holidayConflicts.length} session(s) scheduled on school holidays
          </h2>
          <ul className="space-y-1.5">
            {holidayConflicts.map(({ session: s, holiday }) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 text-sm text-red-900">
                <span>
                  <button className="font-medium hover:underline" onClick={() => setDetailSession(s)}>
                    {s.title || s.courseName}
                  </button>{' '}
                  — {fmtDate(s.start)} is <strong>{holiday}</strong>
                </span>
                <Button onClick={() => goToSessionOnCalendar(s)}>Show on calendar</Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Room double-bookings — copied rooms from "Use template" that landed on
          days another class or a reservation already holds. */}
      {roomConflicts.length > 0 && (
        <section className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4">
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-red-800">
            {roomConflicts.length} session(s) in a room that&apos;s already booked
          </h2>
          <ul className="space-y-1.5">
            {roomConflicts.map(({ session: s, label }) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 text-sm text-red-900">
                <span>
                  <button className="font-medium hover:underline" onClick={() => setDetailSession(s)}>
                    {s.title || s.courseName}
                  </button>{' '}
                  — {fmtDate(s.start)} {toTimeInputValue(s.start.toDate())}–{toTimeInputValue(s.end.toDate())}{' '}
                  {s.room ? `in ${s.room} ` : ''}overlaps <strong>{label}</strong>
                </span>
                <Button onClick={() => goToSessionOnCalendar(s)}>Show on calendar</Button>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-red-800">
            Rooms belong to whichever class is <span className="font-semibold">published first</span> — a draft
            holds its rooms softly until then. Open each session and pick a different room or time, or publish
            first to claim them.
          </p>
        </section>
      )}

      {/* Lunch integrity — outside-the-class lunches (hours under-count) and
          8+ hour days without one. Fix each by opening the session. */}
      {lunchIssues.length > 0 && (
        <section className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4">
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-amber-900">
            {lunchIssues.length} lunch issue{lunchIssues.length === 1 ? '' : 's'} — hours may be wrong
          </h2>
          <ul className="space-y-1.5">
            {lunchIssues.map(({ session: s, issue }) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 text-sm text-amber-900">
                <span>
                  <button className="font-medium hover:underline" onClick={() => setDetailSession(s)}>
                    {s.title || s.courseName}
                  </button>{' '}
                  — {fmtDate(s.start)}: {issue}
                </span>
                <Button onClick={() => goToSessionOnCalendar(s)}>Show on calendar</Button>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-amber-800">
            Open the session and fix the times or lunch — saving recomputes the hours automatically.
          </p>
        </section>
      )}

      {/* Pending schedule-change notices — the quiet period in action. */}
      {pendingNotices.length > 0 && (
        <section className="mb-4 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          <span className="font-semibold">
            {pendingNotices.length} schedule-change notice{pendingNotices.length === 1 ? '' : 's'} queued
          </span>{' '}
          — signed-up instructors get ONE email per changed session once it has sat untouched for {quietMinutes} minute
          {quietMinutes === 1 ? '' : 's'}, describing the net change. Adjust again now and the clock restarts; move it
          back and nothing is sent.
        </section>
      )}
      {/* Weekend scheduling — dismissable heads-up (a class/lunch on Sat/Sun is
          often an unintended clone/recurring artifact). */}
      {weekendItems.length > 0 && !weekendDismissed && (
        <section className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold uppercase tracking-wider text-amber-800">
              {weekendItems.length} item(s) scheduled on a weekend
            </h2>
            <button
              onClick={() => setWeekendDismissed(true)}
              aria-label="Dismiss weekend alert"
              className="rounded p-1 text-amber-500 hover:bg-amber-100 hover:text-amber-700"
            >
              ✕
            </button>
          </div>
          <ul className="space-y-1.5">
            {weekendItems.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 text-sm text-amber-900">
                <span>
                  <button
                    className="font-medium hover:underline"
                    onClick={() => {
                      if (s.kind === 'lunch') { setLunchSession(s); setLunchOpen(true); }
                      else setDetailSession(s);
                    }}
                  >
                    {s.title || s.courseName}
                  </button>{' '}
                  — {fmtDate(s.start)} ({s.start.toDate().toLocaleDateString('en-US', { weekday: 'long' })})
                </span>
                <Button onClick={() => goToSessionOnCalendar(s)}>Show on calendar</Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* One row on wide screens: coverage needs the most width (CJK + hours +
          badge), sign-ups a bit less, the public link the least. */}
      <div className="mb-4 grid gap-4 lg:grid-cols-2 xl:grid-cols-[1.25fr_1.1fr_0.85fr]">
        {/* Per-course hours vs curriculum minimums */}
        <section className="min-w-0 rounded-lg border border-watch-100 bg-white p-4 shadow-sm">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wider text-watch-600">
            Curriculum coverage{curriculum ? ` — ${curriculum.label}` : ''}
          </h2>
          {courseProgress.length === 0 ? (
            <p className="text-sm text-slate-500">
              No curriculum found for this discipline — set one up under Admin → Curriculum &amp; Hours.
            </p>
          ) : (
            <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
              {/* High-liability courses first, then a bold black divider, then the rest. */}
              {courseProgress.filter((c) => c.highLiability).map((c) => (
                <CourseCoverageRow key={c.name} c={c} />
              ))}
              {courseProgress.some((c) => c.highLiability) && courseProgress.some((c) => !c.highLiability) && (
                <li className="my-2 h-[3px] rounded bg-black" aria-hidden />
              )}
              {courseProgress.filter((c) => !c.highLiability).map((c) => (
                <CourseCoverageRow key={c.name} c={c} />
              ))}
            </ul>
          )}
        </section>

        {/* Per-course sign-up publishing */}
        <section className="min-w-0 rounded-lg border border-watch-100 bg-white p-4 shadow-sm">
          <h2 className="mb-1 text-sm font-semibold uppercase tracking-wider text-watch-600">Course sign-ups</h2>
          <p className="mb-2 text-xs text-slate-500">
            Publishing the academy puts sessions on the calendar; instructors can only register once you
            open each course here (Gjallarhorn notifies eligible instructors).
          </p>
          {!academy.isTemplate && (
            // Sign-ups master switch: OFF hides every Open button so an
            // agency-funded program is never accidentally published to college
            // adjuncts. UI guard only — scheduling and manual assignment are
            // unaffected. Primary coordinator or sergeant+ may flip it.
            <div className={`mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 ${signupsOn ? 'border-watch-100 bg-watch-50' : 'border-amber-300 bg-amber-50'}`}>
              <span className={`text-xs font-medium ${signupsOn ? 'text-watch-700' : 'text-amber-900'}`}>
                {signupsOn ? 'Course sign-ups: enabled' : 'Course sign-ups: OFF — Open buttons hidden (scheduling unaffected)'}
              </span>
              {canToggleSignups && (
                <label className="flex items-center gap-1.5 text-xs text-watch-700">
                  <input type="checkbox" checked={signupsOn} onChange={toggleSignupsEnabled} />
                  Enabled
                </label>
              )}
            </div>
          )}
          {academy.isTemplate ? (
            <p className="text-sm text-slate-500">
              This is a <strong>template</strong> — it never publishes or opens sign-ups. Use it to create an
              academy (Academies → Use template), then publish and open sign-ups there.
            </p>
          ) : !published ? (
            <p className="text-sm text-slate-500">Publish the academy first.</p>
          ) : (
            <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
              {courseGroups.map(([label, g]) => (
                <li key={label} className="flex items-center justify-between gap-2 text-sm">
                  <span className="truncate text-watch-800">{label}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="text-xs text-slate-400">
                      {g.open}/{g.total} open
                    </span>
                    {signupsOn && g.upcomingScheduled > 0 && (
                      <Button onClick={() => setSignupModal({ label, mode: 'open', group: g })}>Open sign-ups</Button>
                    )}
                    {g.upcomingScheduled === 0 && g.lastEnd < Date.now() && g.open === 0 && (
                      <Badge tone="slate">Concluded</Badge>
                    )}
                    {g.open > 0 && (
                      // Close stays available even with sign-ups toggled OFF —
                      // courses opened before the toggle must remain retractable.
                      <>
                        {signupsOn && (
                          <Button variant="ghost" onClick={() => setSignupModal({ label, mode: 'announce', group: g })}>
                            Notify…
                          </Button>
                        )}
                        <Button variant="ghost" onClick={() => void closeCourseSignups(label)}>
                          Close
                        </Button>
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <PublicLinkSection academy={academy} className="lg:col-span-2 xl:col-span-1" />
      </div>

      <div id="builder-calendar" className="rounded-lg border border-watch-100 bg-white p-4 shadow-sm">
        <div className="mb-3 flex items-center gap-2">
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search this academy’s sessions — e.g. “defensive tactics”…"
            aria-label="Search sessions"
            className="flex-1"
          />
          {search.trim() && (
            <span className="shrink-0 text-xs text-slate-500">
              {matchedSessions.length} match{matchedSessions.length === 1 ? '' : 'es'}
            </span>
          )}
          {!academy.isTemplate && (
            <div className="flex shrink-0 items-center gap-2">
              <label htmlFor="day-roster-date" className="text-xs font-medium text-watch-700">Day documents</label>
              <Input
                id="day-roster-date"
                type="date"
                value={rosterDate}
                onChange={(e) => setRosterDate(e.target.value)}
                aria-label="Roster date"
                className="w-auto"
              />
              {/* Both buttons open the day-documents page — the same logic as
                  Roster → Attendance → "From schedule": one roster per course
                  run, plus the exam forms when a block that day is a test. */}
              <div className="flex flex-col items-stretch gap-1">
                <Button
                  className="whitespace-nowrap !px-3 !py-1 text-xs"
                  onClick={() => rosterDate && window.open(`/roster/day/print/${academyId}/${rosterDate}`, '_blank', 'noopener')}
                  disabled={!rosterDate}
                  title="Print this day's attendance rosters (one per course) — plus the exam rules and instructor evaluation when a block is a test"
                >
                  Print this day
                </Button>
                <Button
                  variant="secondary"
                  className="whitespace-nowrap !px-3 !py-1 text-xs"
                  disabled={!rosterDate}
                  title="Same documents for the next day this class has anything scheduled (skips weekends and gaps)"
                  onClick={() => {
                    const next = nextSessionDate(sessions, rosterDate);
                    if (!next) {
                      window.alert('Nothing is scheduled after that date.');
                      return;
                    }
                    window.open(`/roster/day/print/${academyId}/${next}`, '_blank', 'noopener');
                  }}
                >
                Print next day
                </Button>
              </div>
            </div>
          )}
        </div>
        <FullCalendar
          ref={calRef}
          plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
          initialView="twoWeek"
          // Aligned to the PAY-PERIOD Monday up front: the datesSet snap below
          // can't fix the first render (the calendar ref isn't assigned yet, so
          // its gotoDate no-ops) — which left the initial 2-week view straddling
          // two pay periods until a view button was clicked.
          // Today when the class is running; otherwise its first day — a
          // concluded class (or a template with past placeholder dates) used to
          // open on today's empty fortnight, months of "next" clicks away.
          initialDate={payPeriodStart(
            academy.startDate.toDate() > new Date() || academy.endDate.toDate() < new Date() ? academy.startDate.toDate() : new Date()
          )}
          firstDay={1}
          weekends={showWeekends}
          views={{ twoWeek: { type: 'timeGrid', duration: { weeks: 2 }, buttonText: '2 weeks' } }}
          customButtons={{ hoursLabel: { text: ' ', click: () => {} } }}
          datesSet={(arg) => {
            // The 2-week view represents one pay period (bi-weekly, anchored to
            // Jan 5 2026). FullCalendar only aligns a multi-week view to *a*
            // Monday, so "today" / switching views can start it on a week-2
            // Monday — flipping the fortnight (even week left, odd week right)
            // and making the "Pay period: x / 85" label sum the wrong 14 days.
            // Snap back to the pay-period boundary so week 1 is always on the left.
            if (arg.view.type === 'twoWeek') {
              const aligned = payPeriodStart(arg.start);
              if (aligned.getTime() !== arg.start.getTime()) {
                calRef.current?.getApi().gotoDate(aligned);
                return; // the re-navigation fires datesSet again, now aligned
              }
            }
            setViewRange({ start: arg.start, end: arg.end, type: arg.view.type });
          }}
          headerToolbar={{ left: 'prev,next today', center: 'hoursLabel title', right: 'dayGridMonth,timeGridWeek,twoWeek,timeGridDay,listMonth' }}
          events={events}
          eventContent={renderEventContent}
          editable
          eventDrop={onEventChange}
          eventResize={onEventChange}
          eventClick={(arg) => {
            const s = arg.event.extendedProps.session as WithId<SessionDoc> | undefined;
            if (!s) return;
            // Lunch placeholders open their own lightweight editor, not the
            // session detail (which is all staffing/sign-up UI).
            if (s.kind === 'lunch') {
              setLunchSession(s);
              setLunchOpen(true);
            } else {
              setDetailSession(s);
            }
          }}
          // Click an empty day/slot to add a block prefilled to that date — and,
          // in a time-grid view, the clicked time too (e.g. 09:00 on 7/19).
          dateClick={(arg) => {
            setFormSession(null);
            setFormDate(arg.dateStr.slice(0, 10));
            setAddTime(
              arg.allDay
                ? undefined
                : `${String(arg.date.getHours()).padStart(2, '0')}:${String(arg.date.getMinutes()).padStart(2, '0')}`
            );
            setFormOpen(true);
          }}
          height="auto"
          // We never use all-day events; the daily sign-in roster (print control
          // above) replaces that lane, freeing vertical space.
          allDaySlot={false}
          slotMinTime="05:00:00"
          slotMaxTime="23:00:00"
          snapDuration="00:15:00"
          slotEventOverlap={false}
          expandRows
          listDayFormat={{ weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' }}
          listDaySideFormat={false}
          nowIndicator
        />
        <div className="mt-2 flex items-center justify-between">
          <p className="text-xs text-slate-400">
            Click any empty day or time slot to add a session there. Drag to move, drag edges to resize. ▲ marks high-liability.
          </p>
          <label className="flex items-center gap-2 text-xs text-watch-700">
            <input type="checkbox" checked={showWeekends} onChange={(e) => setShowWeekends(e.target.checked)} />
            Show weekends
          </label>
        </div>
      </div>

      {formOpen && (
        <SessionFormModal
          academy={academy}
          session={formSession}
          defaultDate={formDate}
          defaultTime={addTime}
          // Switch the create dialog to the lunch form, keeping date + time.
          onSwitchToLunch={() => {
            setFormOpen(false);
            setLunchSession(null);
            setLunchOpen(true);
          }}
          finalizedEdit={!!formSession && formSession.end.toMillis() < Date.now()}
          onClose={() => setFormOpen(false)}
        />
      )}
      {recurringOpen && <RecurringGeneratorModal academy={academy} onClose={() => setRecurringOpen(false)} />}
      {cloneOpen && <CloneAcademyModal source={academy} onClose={() => setCloneOpen(false)} actorUid={firebaseUser?.uid ?? ''} />}
      {lunchOpen && (
        <LunchBlockModal
          academy={academy}
          lunch={lunchSession}
          defaultDate={formDate}
          defaultTime={addTime}
          // Switch back to the session form, keeping date + time.
          onSwitchToSession={() => {
            setLunchOpen(false);
            setFormSession(null);
            setFormOpen(true);
          }}
          onClose={() => {
            setLunchOpen(false);
            setLunchSession(null);
          }}
        />
      )}
      {editOpen && <EditAcademyModal academy={academy} sessions={sessions} allAcademies={allAcademies} onClose={() => setEditOpen(false)} />}
      {detailSession && (
        <SessionDetailModal
          sessionId={detailSession.id}
          onClose={() => setDetailSession(null)}
          onEdit={(s) => {
            setDetailSession(null);
            // Past day → corrections only (record who taught); future → editor.
            if (s.end.toMillis() < Date.now()) {
              setPastSession(s);
            } else {
              setFormSession(s);
              setFormOpen(true);
            }
          }}
        />
      )}
      {pastSession && (
        <PastSessionModal
          session={pastSession}
          onClose={() => setPastSession(null)}
          // `live` = the session AFTER any as-taught corrections just made in
          // this modal (pastSession is the pre-correction snapshot).
          onEditDetails={(live) => {
            setPastGateSession(live);
            setPastSession(null);
          }}
        />
      )}
      {pastGateSession && (
        <PastEditGate
          session={pastGateSession}
          onClose={() => setPastGateSession(null)}
          onConfirm={() => {
            setFormSession(pastGateSession);
            setFormOpen(true);
            setPastGateSession(null);
          }}
        />
      )}
      {signupModal && (
        <OpenSignupsModal
          courseLabel={signupModal.label}
          mode={signupModal.mode}
          // Only sessions that haven't happened yet actually open (past days are
          // finalized) — say that number, not the scheduled total.
          sessionCount={signupModal.mode === 'open' ? signupModal.group.upcomingScheduled : signupModal.group.open}
          courseSessions={liveSessions.filter((s) => s.kind !== 'lunch' && (s.title || s.courseName) === signupModal.label)}
          onConfirm={confirmCourseSignups}
          onClose={() => setSignupModal(null)}
        />
      )}
    </div>
  );
}

/**
 * Confirmation for opening (or re-announcing) a course's sign-ups, with control
 * over who gets the email. The course becomes visible to every eligible
 * instructor either way — the target only decides who gets pushed an email, so
 * a coordinator can soft-launch to a few people, then notify the rest later.
 */
function OpenSignupsModal({
  courseLabel,
  mode,
  sessionCount,
  courseSessions,
  onConfirm,
  onClose,
}: {
  courseLabel: string;
  mode: 'open' | 'announce';
  sessionCount: number;
  /** This course's sessions — drives the "who will get the email" preview. */
  courseSessions: WithId<SessionDoc>[];
  onConfirm: (target: CoursePublishTarget | null) => Promise<void>;
  onClose: () => void;
}) {
  const { data: users } = useCollection<UserDoc>('users', [where('status', '==', 'active')]);
  const { firebaseUser } = useAuth();
  type Choice = 'all' | 'qualification' | 'users' | 'none';
  const [choice, setChoice] = useState<Choice>('all');
  const [qualKey, setQualKey] = useState<QualificationKey>('handgun');
  const [selectedUids, setSelectedUids] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const instructors = users
    .filter((u) => u.role === 'instructor' || u.qualifications.length > 0)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  const valid = choice !== 'users' || selectedUids.length > 0;

  // Preview of who "everyone eligible" actually emails — MIRRORS the server's
  // onCoursePublished rule: active same-org NON-GUEST users holding a verified
  // qual that matches an UNFILLED slot of a not-yet-concluded session of this
  // course (or anyone, if such a slot is unrestricted). For mode 'open' the
  // sessions aren't open yet, so upcoming scheduled ones count as about-to-open.
  const eligibleNames = useMemo(() => {
    const slotQuals = new Set<string>();
    let anyUnrestricted = false;
    for (const s of courseSessions) {
      const relevant =
        mode === 'announce'
          ? // Days already taught stay 'open' forever — the server skips them.
            (s.status === 'open' || s.status === 'fully_staffed') && s.end.toMillis() > Date.now()
          : s.end.toMillis() >= Date.now() &&
            (s.status === 'scheduled' || s.status === 'open' || s.status === 'fully_staffed');
      if (!relevant) continue;
      for (const slot of s.roleSlots) {
        if (slot.filledBy.length >= slot.count) continue;
        if (slot.requiredQualificationKey) slotQuals.add(slot.requiredQualificationKey);
        else anyUnrestricted = true;
      }
    }
    return users
      // Guests and Viewers are read-only (they can't sign up) — the server never mails them.
      .filter((u) => u.role !== 'guest' && u.role !== 'viewer')
      .filter((u) => anyUnrestricted || (u.verifiedQualKeys ?? []).some((k) => slotQuals.has(k)))
      // Mirrors the server rule: the person opening sign-ups never emails
      // themselves about their own announcement.
      .filter((u) => u.id !== firebaseUser?.uid)
      .map((u) => (u.firstName && u.lastName ? `${u.firstName} ${u.lastName}` : u.displayName))
      .sort((a, b) => a.localeCompare(b));
  }, [users, courseSessions, mode, firebaseUser?.uid]);

  async function submit() {
    setBusy(true);
    let target: CoursePublishTarget | null = null;
    if (choice === 'all') target = { mode: 'all' };
    else if (choice === 'qualification') target = { mode: 'qualification', qualificationKey: qualKey };
    else if (choice === 'users') target = { mode: 'users', uids: selectedUids };
    // 'none' → leave target null (open without emailing)
    try {
      await onConfirm(target);
    } catch (err) {
      window.alert(
        `${mode === 'open' ? 'Could not open sign-ups' : 'Could not send the announcement'}: ${friendlyError(err, 'unknown error')}`
      );
    } finally {
      setBusy(false);
    }
  }

  const toggleUid = (uid: string) =>
    setSelectedUids((prev) => (prev.includes(uid) ? prev.filter((u) => u !== uid) : [...prev, uid]));

  const Radio = ({ value, label, hint }: { value: Choice; label: string; hint?: string }) => (
    <label className="flex cursor-pointer items-start gap-2 rounded-md border border-watch-100 px-3 py-2 hover:bg-watch-50">
      <input type="radio" className="mt-1" checked={choice === value} onChange={() => setChoice(value)} />
      <span>
        <span className="block text-sm font-medium text-watch-900">{label}</span>
        {hint && <span className="block text-xs text-slate-500">{hint}</span>}
      </span>
    </label>
  );

  return (
    <Modal open onClose={onClose} title={mode === 'open' ? `Open sign-ups — ${courseLabel}` : `Notify instructors — ${courseLabel}`}>
      <div className="space-y-3 text-sm">
        <p className="text-slate-600">
          {mode === 'open'
            ? `This opens ${sessionCount} ${courseLabel} session${sessionCount === 1 ? '' : 's'} for instructor sign-up.`
            : `Send another sign-up announcement for ${courseLabel}. Sessions stay open.`}{' '}
          Choose who gets an email:
        </p>

        <div className="space-y-2">
          <Radio value="all" label="Everyone eligible for this course" hint="All active instructors who qualify for an open slot." />
          {choice === 'all' && (
            <div className="ml-7 rounded-md border border-watch-100 bg-watch-50 px-3 py-2">
              <div className="mb-1 text-xs font-semibold text-watch-600">
                {eligibleNames.length} member{eligibleNames.length === 1 ? '' : 's'} will receive the email:
              </div>
              <p className="max-h-28 overflow-y-auto text-xs leading-relaxed text-slate-600">
                {eligibleNames.length > 0
                  ? eligibleNames.join(', ')
                  : 'No one currently qualifies for an unfilled slot of this course.'}
              </p>
            </div>
          )}
          <Radio value="qualification" label="Only a specific qualification" hint="e.g. open Firearms to Handgun instructors only." />
          {choice === 'qualification' && (
            <div className="pl-7">
              <Select value={qualKey} onChange={(e) => setQualKey(e.target.value as QualificationKey)}>
                {(Object.keys(QUALIFICATION_LABELS) as QualificationKey[]).sort((a, b) => QUALIFICATION_LABELS[a].localeCompare(QUALIFICATION_LABELS[b])).map((k) => (
                  <option key={k} value={k}>
                    {QUALIFICATION_LABELS[k]}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <Radio value="users" label="Only specific people" hint="Soft-launch to a hand-picked few; notify the rest later." />
          {choice === 'users' && (
            <div className="ml-7 max-h-48 space-y-1 overflow-y-auto rounded-md border border-watch-100 p-2">
              {instructors.length === 0 && <p className="px-1 text-xs text-slate-400">No instructors yet.</p>}
              {instructors.map((u) => (
                <label key={u.id} className="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-watch-50">
                  <input type="checkbox" checked={selectedUids.includes(u.id)} onChange={() => toggleUid(u.id)} />
                  <span className="text-watch-800">{u.displayName}</span>
                  <span className="text-xs text-slate-400">
                    {u.verifiedQualKeys?.length ? u.verifiedQualKeys.join(', ') : 'no verified quals'}
                  </span>
                </label>
              ))}
            </div>
          )}
          {mode === 'open' && <Radio value="none" label="Open without emailing anyone" hint="Sessions become open; send announcements later." />}
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !valid} onClick={submit}>
            {busy ? 'Working…' : mode === 'open' ? 'Open sign-ups' : 'Send announcement'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** One row of the curriculum-coverage list. */
function CourseCoverageRow({
  c,
}: {
  c: { cjk?: string; name: string; minHours: number; scheduled: number; delta: number; highLiability?: boolean; optional?: boolean; tested?: boolean; testScheduled?: boolean; instructorRatio?: number };
}) {
  return (
    <li className="flex items-center justify-between gap-2 text-sm">
      <span className="truncate text-watch-800">
        {c.highLiability && <span className="mr-1 text-status-critical" title="High-liability">▲</span>}
        {c.cjk && <span className="mr-1 font-mono text-xs text-slate-400">{c.cjk}</span>}
        {c.name}
        {c.optional && (
          <span className="ml-1 rounded bg-watch-100 px-1 text-[10px] font-semibold uppercase tracking-wide text-watch-500" title="Optional item — schedulable but not required">
            optional
          </span>
        )}
        {c.instructorRatio ? (
          <span className="ml-1 text-xs text-slate-400" title="FDLE ratio: students per instructor">· 1:{c.instructorRatio}</span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <span className="tabular-nums text-slate-500">
          {c.scheduled}/{c.minHours} hrs
        </span>
        {c.delta < 0 ? (
          // Optional items never ring the shortfall alarm — muted note instead.
          c.optional ? (
            <span className="text-xs text-slate-400">{-c.delta} unscheduled</span>
          ) : (
            <Badge tone="amber">{-c.delta} left</Badge>
          )
        ) : c.delta > 0 ? (
          <Badge tone="navy">+{c.delta} over</Badge>
        ) : (
          <Badge tone="green">met</Badge>
        )}
        {c.tested &&
          // FL BRTP: every tested topic must END with its written exam — track
          // that a session carries the TEST flag (or the legacy "Test" note).
          (c.testScheduled ? (
            <Badge tone="green">✎ test</Badge>
          ) : (
            <Badge tone="amber">no test</Badge>
          ))}
      </span>
    </li>
  );
}

/**
 * Pay-period panel: bi-weekly time-on-the-clock vs the 85-hr target. Members
 * must hit the target each pay period; under = short (top up with a PSO
 * assignment), over = overtime (usually avoided).
 */

/** Edit the academy itself (designation, name, discipline, color, room, hours, coordinators). */
function EditAcademyModal({
  academy,
  sessions,
  allAcademies,
  onClose,
}: {
  academy: WithId<AcademyDoc>;
  /** The academy's sessions (live) — what "Save changes and push" updates. */
  sessions: WithId<SessionDoc>[];
  allAcademies: WithId<AcademyDoc>[];
  onClose: () => void;
}) {
  const { firebaseUser, orgId } = useAuth();
  const formRef = useRef<HTMLFormElement>(null);
  // What "Save changes and push" applies — untick Rooms to push only the coordinator.
  const [pushRooms, setPushRooms] = useState(true);
  const [pushCoordinator, setPushCoordinator] = useState(true);
  const { data: allRooms } = useCollection<RoomDoc>('rooms');
  const { data: roomCats } = useCollection<RoomCategoryDoc>('roomCategories');
  const { data: coordinators } = useCollection<UserDoc>('users', [where('role', '==', 'coordinator')]);
  const { all: allCurr } = useAllCurricula();
  const curricula = allCurr.filter((c) => c.active !== false);
  const [name, setName] = useState(academy.name);
  const [shortName, setShortName] = useState(academy.shortName ?? '');
  const [discipline, setDiscipline] = useState(academy.discipline ?? '');
  const [color, setColor] = useState(academy.color ?? ACADEMY_COLORS[0].value);
  const [defaultRoom, setDefaultRoom] = useState(academy.defaultRoom ?? '');
  const [defaultRoomId, setDefaultRoomId] = useState<string | undefined>(academy.defaultRoomId);
  const [sequenceNo, setSequenceNo] = useState(academy.sequenceNo ?? '');
  const [targetHours, setTargetHours] = useState(academy.targetTotalHours);
  const [startDate, setStartDate] = useState(toDateInputValue(academy.startDate.toDate()));
  const [endDate, setEndDate] = useState(toDateInputValue(academy.endDate.toDate()));
  const [courseRooms, setCourseRooms] = useState<Record<string, { room: string; roomId?: string }>>(
    academy.courseRoomDefaults ?? {}
  );
  const [primary, setPrimary] = useState(academy.coordinatorIds[0] ?? '');
  const [secondary, setSecondary] = useState(academy.coordinatorIds[1] ?? '');
  const [busy, setBusy] = useState(false);

  // If the discipline isn't among the active curricula (e.g. an older value),
  // still offer it so the field is never blank/unrecoverable.
  const disciplineOptions = useMemo(() => {
    const opts = [...curricula].sort((a, b) => a.label.localeCompare(b.label)).map((c) => ({ id: c.id, label: c.label }));
    if (discipline && !opts.some((o) => o.id === discipline)) opts.unshift({ id: discipline, label: discipline });
    return opts;
  }, [curricula, discipline]);

  /**
   * "Save changes and push": what applying these defaults to the existing
   * sessions would change. A managed room that a PUBLISHED class or a
   * reservation already holds is not taken (first-publish-wins — the same hard
   * block the session editor applies); those sessions keep their room and are
   * listed. Draft-vs-draft overlaps go through and stay flagged in the builder's
   * room-conflict banner, exactly like "schedule anyway".
   */
  async function buildPush() {
    const plan = planDefaultsPush({
      sessions,
      defaultRoom: defaultRoom ? { room: defaultRoom, ...(defaultRoomId ? { roomId: defaultRoomId } : {}) } : null,
      courseRooms,
      primary,
      what: { rooms: pushRooms, coordinator: pushCoordinator },
      now: new Date(),
      locationOf: (rid) => {
        const r = allRooms.find((x) => x.id === rid);
        return r ? roomCats.find((k) => k.id === r.categoryId)?.name : undefined;
      },
    });
    const kept: string[] = [];
    if (academy.orgId && !roomExemptAcademy(academy)) {
      const savingDraft = academy.status === 'draft';
      const acadById = new Map(allAcademies.map((a) => [a.id, a]));
      const roomIds = [...new Set(plan.flatMap((p) => (p.room?.roomId ? [p.room.roomId] : [])))];
      for (const rid of roomIds) {
        const [bookings, holds] = await Promise.all([loadRoomBookings(academy.orgId, rid), loadRoomReservations(academy.orgId, rid)]);
        const hard = bookings.filter(
          (b) =>
            b.academyId !== academy.id && b.status !== 'cancelled' && !!b.start && !!b.end &&
            !roomExemptAcademy(acadById.get(b.academyId)) && !savingDraft && !draftHolderAcademy(acadById.get(b.academyId))
        );
        for (const p of plan) {
          if (p.room?.roomId !== rid) continue;
          const st = p.session.start.toDate();
          const en = p.session.end.toDate();
          const hit = hard.find((b) => overlaps(st, en, b.start.toDate(), b.end.toDate()));
          const resHit = hit || savingDraft ? null : holds.find((r) => overlaps(st, en, r.start.toDate(), r.end.toDate()));
          if (!hit && !resHit) continue;
          kept.push(
            `${st.toLocaleDateString()} ${p.session.title || p.session.courseName} — ${p.room.room} is booked by ${
              hit ? `${academyHolderLabel(acadById.get(hit.academyId))} (${hit.title || hit.courseName})` : `reservation “${resHit!.title || 'Reservation'}”`
            }`
          );
          delete p.room;
        }
      }
    }
    return { plan: plan.filter((p) => p.room || p.staffing), kept };
  }

  async function applyPush(plan: Awaited<ReturnType<typeof buildPush>>['plan']) {
    const uid = firebaseUser!.uid;
    const tenant = academy.orgId ?? orgId;
    const nameOfUser = (u: string) => coordinators.find((c) => c.id === u)?.displayName ?? u;
    const now = Timestamp.now();
    // ≤ 5 writes per session → 80 sessions stays under the 500-write batch cap.
    for (let i = 0; i < plan.length; i += 80) {
      const batch = writeBatch(db);
      for (const p of plan.slice(i, i + 80)) {
        const s = p.session;
        const room = p.room?.room ?? s.room;
        const location = p.room?.location ?? s.location;
        batch.update(doc(db, 'sessions', s.id), {
          ...(p.room
            ? {
                room: p.room.room,
                location: p.room.location,
                roomId: p.room.roomId ?? deleteField(),
                roomIds: p.room.roomId ? [p.room.roomId] : deleteField(),
              }
            : {}),
          ...(p.staffing ? { roleSlots: p.staffing.roleSlots, ...(p.staffing.status ? { status: p.staffing.status } : {}) } : {}),
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
        // Mirror the new coordinator into sign-ups + My Schedule — quiet, like
        // every coordinator-slot placement. Never for a template (phantom
        // schedule entries); the room change reaches existing mirrors through
        // onSessionUpdated.
        if (!p.staffing || academy.isTemplate) continue;
        for (const add of p.staffing.add) {
          const slot = p.staffing.roleSlots.find((sl) => sl.filledBy.includes(add))!;
          batch.set(doc(db, 'sessions', s.id, 'signups', add), {
            uid: add,
            ...(tenant ? { orgId: tenant } : {}),
            displayName: nameOfUser(add),
            role: slot.role,
            slotId: slot.slotId,
            status: 'confirmed',
            signedUpAt: now,
            quiet: true,
          });
          batch.set(doc(db, 'assignments', `${s.id}_${add}`), {
            uid: add,
            ...(tenant ? { orgId: tenant } : {}),
            sessionId: s.id,
            academyId: academy.id,
            role: slot.role,
            courseName: s.courseName,
            location,
            room,
            start: s.start,
            end: s.end,
            status: 'confirmed',
            reminderSent: false,
            createdAt: now,
            quiet: true,
          });
        }
      }
      await batch.commit();
      // Outside the batch: a mirror that never existed must not fail the lot.
      for (const p of plan.slice(i, i + 80)) {
        if (!p.staffing || academy.isTemplate) continue;
        for (const gone of p.staffing.remove) {
          await deleteDoc(doc(db, 'assignments', `${p.session.id}_${gone}`)).catch(() => {});
          await deleteDoc(doc(db, 'sessions', p.session.id, 'signups', gone)).catch(() => {});
        }
      }
    }
  }

  async function save(push: boolean) {
    // Same guard as creation: an inverted window breaks every span-based view.
    if (new Date(`${endDate}T00:00:00`) < new Date(`${startDate}T00:00:00`)) {
      window.alert('The end date is before the start date — fix the dates before saving.');
      return;
    }
    setBusy(true);
    const curriculum = curricula.find((c) => c.id === discipline);
    let pushed: Awaited<ReturnType<typeof buildPush>> | null = null;
    try {
      if (push) {
        try {
          pushed = await buildPush();
        } catch {
          window.alert('Couldn’t check room availability right now — nothing was saved. Please try again in a moment.');
          return;
        }
        const rooms = pushed.plan.filter((p) => p.room).length;
        const staff = pushed.plan.filter((p) => p.staffing).length;
        const primaryName = coordinators.find((c) => c.id === primary)?.displayName ?? 'the primary coordinator';
        const lines = [
          rooms ? `• Set the room on ${rooms} upcoming session${rooms === 1 ? '' : 's'} (per-course room, else the default room)` : '',
          staff ? `• Assign ${primaryName} to the coordinator slot on ${staff} upcoming session${staff === 1 ? '' : 's'}` : '',
        ].filter(Boolean);
        const keptNote = pushed.kept.length
          ? `\n\n${pushed.kept.length} session${pushed.kept.length === 1 ? ' keeps its' : 's keep their'} current room — the default room is already booked then:\n${pushed.kept.slice(0, 8).join('\n')}${pushed.kept.length > 8 ? `\n…and ${pushed.kept.length - 8} more` : ''}`
          : '';
        if (!lines.length) {
          window.alert(`Your changes will be saved. Nothing to push — every upcoming session already matches these defaults.${keptNote}`);
        } else if (
          !window.confirm(
            `Save and push to the calendar?\n\n${lines.join('\n')}\n\nThis OVERWRITES rooms and coordinator picks set by hand on those sessions (extra rooms on a multi-room day are removed). Past, cancelled and lunch blocks are not touched${pushRooms ? ', and TEST blocks keep their room' : ''}.${
              academy.status !== 'draft' && !academy.isTemplate && rooms ? ' Signed-up instructors get one schedule-change email for a room change.' : ''
            }${keptNote}`
          )
        ) {
          return;
        }
      }
      await updateDoc(doc(db, 'academies', academy.id), {
        name,
        shortName,
        discipline,
        startDate: tsFromDate(new Date(`${startDate}T00:00:00`)),
        endDate: tsFromDate(new Date(`${endDate}T23:59:59`)),
        courseRoomDefaults: courseRooms,
        color,
        // Same fallback chain as Create, so switching to a discipline with no
        // program line doesn't leave the PREVIOUS program printed on the
        // schedule cover / public portal (and never writes undefined). An
        // inactive legacy discipline (not in `curricula`) keeps what's stored.
        fdleProgram: curriculum?.fdleProgram || curriculum?.label || academy.fdleProgram || discipline,
        defaultRoom,
        defaultRoomId: defaultRoomId ?? deleteField(),
        sequenceNo: sequenceNo.trim(),
        targetTotalHours: targetHours,
        // [0] = primary, [1] = secondary; drop empties and de-dup.
        coordinatorIds: [...new Set([primary, secondary].filter(Boolean))],
        updatedAt: serverTimestamp(),
      });
      await logAudit(firebaseUser!.uid, 'academy.update', 'academy', academy.id, `Edited ${name}`);
      if (pushed?.plan.length) {
        try {
          await applyPush(pushed.plan);
          await logAudit(
            firebaseUser!.uid, 'academy.push_defaults', 'academy', academy.id,
            `Pushed defaults to ${pushed.plan.length} sessions (${pushed.plan.filter((p) => p.room).length} rooms, ${pushed.plan.filter((p) => p.staffing).length} coordinator slots)`
          );
        } catch (err) {
          window.alert(
            `The academy was saved, but the push stopped part-way: ${friendlyError(err, 'unknown error')}\n\nSome sessions were updated. Click “Save changes and push” again to finish the rest.`
          );
          return;
        }
      }
      onClose();
    } catch (err) {
      window.alert(`Could not save the academy: ${friendlyError(err, 'unknown error')}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title="Edit academy" wide>
      <form ref={formRef} onSubmit={(e) => { e.preventDefault(); void save(false); }} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_2fr]">
          <Field label="Class designation">
            <Input value={shortName} onChange={(e) => setShortName(e.target.value)} required />
          </Field>
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} required />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Start date">
            <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
          </Field>
          <Field label="End date" hint="Changing dates never moves scheduled sessions — only the academy's window">
            <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} required />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Discipline" hint="Drives curriculum coverage & default hours">
            <Select
              value={discipline}
              onChange={(e) => {
                setDiscipline(e.target.value);
                const c = curricula.find((x) => x.id === e.target.value);
                if (c) setTargetHours(c.totalHours);
              }}
            >
              <option value="">Select…</option>
              {disciplineOptions.map((o) => (
                <option key={o.id} value={o.id}>{o.label}</option>
              ))}
            </Select>
          </Field>
          <Field label="Calendar color">
            <div className="flex items-center gap-2">
              <Select value={color} onChange={(e) => setColor(e.target.value)} className="flex-1">
                {ACADEMY_COLORS.map((c) => (
                  <option key={c.value} value={c.value}>{c.name}</option>
                ))}
              </Select>
              <span className="h-7 w-7 shrink-0 rounded-md ring-1 ring-watch-200" style={{ backgroundColor: color }} />
            </div>
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Default room" hint="Prefilled on new sessions — “Save changes and push” applies it to existing ones">
            <RoomSelect value={defaultRoom} roomId={defaultRoomId} onChange={(name, id) => { setDefaultRoom(name); setDefaultRoomId(id); }} />
          </Field>
          <Field label="Target total hours">
            <Input type="number" min={1} step="any" value={targetHours} onChange={(e) => setTargetHours(Number(e.target.value))} />
          </Field>
        </div>
        <details className="rounded-md border border-watch-100 p-3" open={Object.keys(courseRooms).length > 0}>
          <summary className="cursor-pointer text-sm font-medium text-watch-800">
            Per-course default rooms
            {Object.keys(courseRooms).length > 0 && (
              <span className="ml-1 text-xs font-normal text-slate-400">({Object.keys(courseRooms).length} set)</span>
            )}
          </summary>
          <p className="mb-2 mt-1 text-xs text-slate-500">
            New sessions of a course prefill ITS room (Defensive Tactics → the gym, Firearms → the range) instead of
            the academy default. Set these on <strong>templates</strong> and they roll into every academy created
            from them. Leave a course blank to keep the academy default.
          </p>
          <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
            {(curricula.find((c) => c.id === discipline)?.courses ?? []).map((course) => (
              <div key={course.name} className="grid grid-cols-[1fr_minmax(12rem,20rem)] items-center gap-2 text-sm">
                <span className="truncate text-watch-800" title={course.name}>{course.name}</span>
                <RoomSelect
                  value={courseRooms[course.name]?.room ?? ''}
                  roomId={courseRooms[course.name]?.roomId}
                  onChange={(name, id) =>
                    setCourseRooms((prev) => {
                      const next = { ...prev };
                      if (!name) delete next[course.name];
                      else next[course.name] = { room: name, ...(id ? { roomId: id } : {}) };
                      return next;
                    })
                  }
                />
              </div>
            ))}
          </div>
        </details>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Sequence No." hint="FDLE class/course sequence — flows to the attendance roster">
            <Input value={sequenceNo} onChange={(e) => setSequenceNo(e.target.value)} placeholder="65-2026-2010-2" />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Primary coordinator" hint="Default owner for assigned blocks">
            <Select value={primary} onChange={(e) => setPrimary(e.target.value)}>
              <option value="">— none —</option>
              {[...coordinators].sort((a, b) => a.displayName.localeCompare(b.displayName)).map((u) => (
                <option key={u.id} value={u.id}>{u.displayName}</option>
              ))}
            </Select>
          </Field>
          <Field label="Secondary coordinator">
            <Select value={secondary} onChange={(e) => setSecondary(e.target.value)}>
              <option value="">— none —</option>
              {coordinators.filter((u) => u.id !== primary).sort((a, b) => a.displayName.localeCompare(b.displayName)).map((u) => (
                <option key={u.id} value={u.id}>{u.displayName}</option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant={sessions.length ? 'secondary' : 'primary'} disabled={busy}>
            Save changes
          </Button>
          {sessions.length > 0 && (
            <Button
              type="button"
              variant="primary"
              disabled={busy || (!pushRooms && !pushCoordinator)}
              title="Save, then apply the default room, per-course rooms and primary coordinator to every upcoming session"
              onClick={() => { if (formRef.current?.reportValidity()) void save(true); }}
            >
              Save changes and push
            </Button>
          )}
        </div>
        {sessions.length > 0 && (
          <div className="space-y-1 text-right text-xs text-slate-500">
            <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
              <span className="font-medium text-watch-700">Push:</span>
              <label className="inline-flex items-center gap-1.5">
                <input type="checkbox" checked={pushRooms} onChange={(e) => setPushRooms(e.target.checked)} />
                Rooms
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input type="checkbox" checked={pushCoordinator} onChange={(e) => setPushCoordinator(e.target.checked)} />
                Primary coordinator
              </label>
            </div>
            <p>
              <strong>Save changes</strong> affects new sessions only. <strong>Save changes and push</strong> also applies the
              ticked items to every upcoming session already on the calendar. Test blocks always keep their room.
            </p>
          </div>
        )}
      </form>
    </Modal>
  );
}

/**
 * Chain-of-command sign-off before a class can be published:
 * Coordinator submits → Sergeant → Lieutenant → Captain → approved. Any approver
 * can send it back with "Request changes." Actions run through the academyApproval
 * callable, which enforces who can act at each step.
 */
const APPROVAL_STEPS: { state: string; label: string }[] = [
  { state: 'pending_sergeant', label: 'Sergeant' },
  { state: 'pending_lieutenant', label: 'Lieutenant' },
  { state: 'pending_captain', label: 'Captain' },
];

function ApprovalPanel({ academy }: { academy: WithId<AcademyDoc> }) {
  const { firebaseUser, role } = useAuth();
  const uid = firebaseUser?.uid;
  const ap = academy.approval;
  const state = ap?.state ?? 'not_submitted';
  const { data: sergeants } = useCollection<UserDoc>('users', [where('role', '==', 'sergeant'), where('status', '==', 'active')]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');

  const canSubmit = can.buildSchedules(role) && (state === 'not_submitted' || state === 'changes_requested');
  // MUST mirror the academyApproval callable exactly: each stage has ONE
  // authorized role — the lieutenant clears the lieutenant step, and final
  // approval is CAPTAIN-ONLY. (An either-admin shortcut here showed lieutenants
  // an Approve button the server then rejected.)
  const isActiveApprover =
    (state === 'pending_sergeant' && uid === ap?.sergeantId) ||
    (state === 'pending_lieutenant' && role === 'lieutenant') ||
    (state === 'pending_captain' && role === 'director');
  // Fast-track: command can push the workflow up to the rank above them, skipping
  // the sergeant step, to speed things up. A lieutenant jumps to the captain; a
  // (non-assigned) sergeant pushes their step to the lieutenant.
  const canFastTrack =
    (role === 'lieutenant' && (state === 'pending_sergeant' || state === 'changes_requested')) ||
    (role === 'sergeant' && (state === 'changes_requested' || (state === 'pending_sergeant' && uid !== ap?.sergeantId)));
  const fastTrackTarget = role === 'lieutenant' ? 'captain' : 'lieutenant';

  const order = APPROVAL_STEPS.map((s) => s.state);
  const curIdx = state === 'approved' ? order.length : order.indexOf(state);
  const sergeantName = sergeants.find((s) => s.id === ap?.sergeantId)?.displayName ?? 'sergeant';

  async function run(action: 'submit' | 'approve' | 'request_changes' | 'force', extra?: { sergeantId?: string; note?: string }) {
    setBusy(true);
    setErr(null);
    try {
      await academyApproval({ academyId: academy.id, action, ...extra });
      setNoteOpen(false);
      setNote('');
      setSubmitOpen(false);
    } catch (e) {
      setErr(friendlyError(e, 'Action failed.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-4 rounded-lg border border-watch-100 bg-white p-4 shadow-sm">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-watch-600">Publishing approval</h2>
        {state === 'approved' && <Badge tone="green">Approved — ready to publish</Badge>}
        {state === 'not_submitted' && <Badge tone="slate">Not submitted</Badge>}
        {state === 'changes_requested' && <Badge tone="amber">Changes requested</Badge>}
        {state.startsWith('pending') && <Badge tone="navy">In review</Badge>}
      </div>

      {/* Chain progress */}
      <div className="mb-3 flex items-center gap-1 text-xs">
        {APPROVAL_STEPS.map((s, i) => {
          const done = curIdx > i;
          const active = curIdx === i;
          return (
            <React.Fragment key={s.state}>
              <span
                className={`rounded-full px-2.5 py-1 font-medium ring-1 ${
                  done
                    ? 'bg-green-50 text-green-700 ring-green-200'
                    : active
                      ? 'bg-bifrost-50 text-bifrost-700 ring-bifrost-300'
                      : 'bg-watch-50 text-slate-400 ring-watch-100'
                }`}
              >
                {done ? '✓ ' : ''}
                {s.label}
                {s.state === 'pending_sergeant' && ap?.sergeantId ? ` (${sergeantName})` : ''}
              </span>
              {i < APPROVAL_STEPS.length - 1 && <span className="text-slate-300">→</span>}
            </React.Fragment>
          );
        })}
        <span className={`ml-1 rounded-full px-2.5 py-1 font-medium ring-1 ${state === 'approved' ? 'bg-green-50 text-green-700 ring-green-200' : 'bg-watch-50 text-slate-400 ring-watch-100'}`}>
          {state === 'approved' ? '✓ ' : ''}Publish
        </span>
      </div>

      {state === 'changes_requested' && ap?.changesNote && (
        <p className="mb-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <strong>Changes requested:</strong> {ap.changesNote}
        </p>
      )}
      {state === 'not_submitted' && (
        <p className="mb-3 text-sm text-slate-500">Finish the schedule, then submit it up the chain of command for sign-off before publishing.</p>
      )}

      {err && <div className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{err}</div>}

      <div className="flex flex-wrap items-center gap-2">
        {canSubmit && (
          <Button variant="primary" disabled={busy} onClick={() => setSubmitOpen(true)}>
            {state === 'changes_requested' ? 'Resubmit for approval' : 'Submit for approval'}
          </Button>
        )}
        {isActiveApprover && !noteOpen && (
          <>
            <Button variant="primary" disabled={busy} onClick={() => run('approve')}>
              Approve
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setNoteOpen(true)}>
              Request changes
            </Button>
          </>
        )}
        {/* Make the hand-off unmistakable for the admins who AREN'T the current
            approver — final sign-off is captain-only, by design. */}
        {!isActiveApprover && state === 'pending_captain' && (
          <p className="text-sm text-slate-500">
            Waiting on the <strong className="text-watch-800">Captain</strong> — final approval is captain-only.
          </p>
        )}
        {!isActiveApprover && state === 'pending_lieutenant' && role !== 'lieutenant' && (
          <p className="text-sm text-slate-500">
            Waiting on the <strong className="text-watch-800">Lieutenant</strong> for this step.
          </p>
        )}
        {canFastTrack && !noteOpen && (
          <Button
            variant="secondary"
            disabled={busy}
            title={`Skip the sergeant step and send straight to the ${fastTrackTarget}`}
            onClick={() => { if (window.confirm(`Fast-track "${academy.shortName || academy.name}" past the sergeant step, straight to the ${fastTrackTarget}?`)) run('force'); }}
          >
            Fast-track to {fastTrackTarget}
          </Button>
        )}
        {isActiveApprover && noteOpen && (
          <div className="flex w-full flex-wrap items-center gap-2">
            <textarea
              className="min-w-[16rem] flex-1 rounded-md border border-watch-200 px-2 py-1 text-sm"
              rows={2}
              placeholder="What needs to change?"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <Button variant="danger" disabled={busy || !note.trim()} onClick={() => run('request_changes', { note: note.trim() })}>
              Send back
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => { setNoteOpen(false); setNote(''); }}>
              Cancel
            </Button>
          </div>
        )}
      </div>

      {submitOpen && (
        <Modal open onClose={() => setSubmitOpen(false)} title="Submit for approval">
          <SubmitForApproval sergeants={sergeants} busy={busy} onSubmit={(sid) => run('submit', { sergeantId: sid })} onCancel={() => setSubmitOpen(false)} />
        </Modal>
      )}
    </section>
  );
}

function SubmitForApproval({
  sergeants,
  busy,
  onSubmit,
  onCancel,
}: {
  sergeants: WithId<UserDoc>[];
  busy: boolean;
  onSubmit: (sergeantId: string) => void;
  onCancel: () => void;
}) {
  const [sid, setSid] = useState(sergeants[0]?.id ?? '');
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">
        This routes the class up the chain of command — <strong>Sergeant → Lieutenant → Captain</strong>. The lieutenant
        and captain are set automatically; choose which sergeant to send it to first.
      </p>
      {sergeants.length === 0 ? (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">No active sergeants exist yet — add one before submitting.</p>
      ) : (
        <Field label="Send to sergeant">
          <Select value={sid} onChange={(e) => setSid(e.target.value)}>
            {[...sergeants].sort((a, b) => a.displayName.localeCompare(b.displayName)).map((s) => (
              <option key={s.id} value={s.id}>
                {s.displayName}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" disabled={busy || !sid} onClick={() => onSubmit(sid)}>
          Submit
        </Button>
      </div>
    </div>
  );
}
