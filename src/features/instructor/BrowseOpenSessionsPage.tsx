/**
 * Browse Open Sessions — upcoming published sessions with unfilled slots the
 * signed-in instructor qualifies for, with one-click sign-up. Two views the
 * user can flip between (remembered): a day-grouped LIST and a month CALENDAR
 * colored by academy — clicking a calendar event opens the detail modal, which
 * carries the same sign-up/waitlist actions.
 *
 * The "sign-ups open" email links here with a focus (openSessionsLink.ts): the
 * page then filters to that class, opens the calendar on the course's first
 * month and highlights the course in gold.
 */
import React, { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import { orderBy, Timestamp, where } from 'firebase/firestore';
import { useCollection } from '../../lib/firestore';
import { useAuth } from '../../auth/AuthContext';
import { can } from '../../lib/rbac';
import type { AcademyDoc, SessionDoc } from '../../types';
import { SLOT_ROLE_LABELS, QUALIFICATION_LABELS, activeVerifiedQualKeys, instructorCertActive, isInstructorQual } from '../../types';
import { Badge, Button, EmptyState, HighLiabilityBadge, PageHeader, Spinner } from '../../components/ui';
import { SessionDetailModal } from '../sessions/SessionDetailModal';
import { academyColorFor } from '../../lib/academyColors';
import { signUpForSlot, SignupError } from '../sessions/useSignup';
import { calendarOpensOn, parseOpenSessionsFocus, type OpenSessionsFocus } from './openSessionsLink';

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtTime = (t: Timestamp) =>
  t.toDate().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });

/** "Today — Monday, July 13" / "Tomorrow — …" / "Monday, July 13". */
function dayHeading(k: string): string {
  const label = new Date(`${k}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  if (k === dayKey(today)) return `Today — ${label}`;
  if (k === dayKey(tomorrow)) return `Tomorrow — ${label}`;
  return label;
}

/** v2 (Dec 2026): everyone starts on the calendar again, whatever was stored before. */
const VIEW_KEY = 'hd-browse-view-v2';

export function BrowseOpenSessionsPage() {
  const location = useLocation();
  const focus = useMemo(() => parseOpenSessionsFocus(location.search), [location.search]);
  // Keyed by navigation: following another notification while already on this
  // page starts over with that notification's class, month and course.
  return <BrowseOpenSessions key={location.key} focus={focus} />;
}

function BrowseOpenSessions({ focus }: { focus: OpenSessionsFocus | null }) {
  const { firebaseUser, profile, role } = useAuth();
  const [detailId, setDetailId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busySlot, setBusySlot] = useState<string | null>(null);
  // A failed quick sign-up is shown ON the card that was tapped — far down a
  // phone's list, the banner at the top of the page is off-screen and the
  // button simply appeared to do nothing.
  const [slotError, setSlotError] = useState<{ sessionId: string; text: string } | null>(null);

  const { data: sessions, loading: sessionsLoading, error: sessionsError } = useCollection<SessionDoc>(
    'sessions',
    [where('status', '==', 'open'), where('start', '>=', Timestamp.now()), orderBy('start')],
    []
  );
  // Non-staff may only read academies in these statuses, and the list-rule
  // analyzer must SEE the constraint in the query — an unconstrained list is
  // permission-denied outright for instructors/guests (empty academy dropdown).
  const { data: academies, loading: academiesLoading, error: academiesError } = useCollection<AcademyDoc>('academies', [
    where('status', 'in', ['published', 'in_progress', 'completed']),
  ]);
  const [pickedAcademy, setAcademyFilter] = useState(focus?.academyId ?? 'all');
  const [showUnavailable, setShowUnavailable] = useState(false);
  // Calendar first, on every screen size; a List choice is remembered for
  // ordinary visits. A link from an email always opens the calendar.
  const [view, setView] = useState<'list' | 'calendar'>(() => {
    if (focus) return 'calendar';
    try {
      if (localStorage.getItem(VIEW_KEY) === 'list') return 'list';
    } catch { /* private mode */ }
    return 'calendar';
  });
  const pickView = (v: 'list' | 'calendar') => {
    setView(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ }
  };
  // Days the user marked unavailable (Profile → Unavailable days) — hidden unless toggled.
  const blackout = useMemo(() => new Set(profile?.unavailableDates ?? []), [profile]);
  const academyMeta = useMemo(() => {
    const m = new Map<string, { label: string; color?: string }>();
    // academyColorFor: assigned color, else a stable per-academy palette pick —
    // matches the master calendar so a cohort is the SAME color everywhere.
    // Templates never take sign-ups (the query's status filter already drops
    // drafts and archived classes).
    for (const a of academies) if (!a.isTemplate) m.set(a.id, { label: a.shortName || a.name, color: academyColorFor(a) });
    return m;
  }, [academies]);

  // Verified quals that currently count — expired instructor certs drop out
  // (Role Player never expires).
  const myQuals = useMemo(() => new Set(profile ? activeVerifiedQualKeys(profile) : []), [profile]);

  /**
   * Sessions with at least one open slot this user can fill — before the
   * page's own filters (academy / unavailable days), so the empty state can
   * tell "nothing for you" apart from "your filters hid it".
   */
  const eligible = useMemo(
    () =>
      sessions
        // Only sessions of a class this member can actually see. Archiving a
        // class changes the ACADEMY's status but leaves its sessions 'open', so
        // without this an archived class's sessions stayed listed here (labelled
        // just "Academy") and could still be signed up for.
        .filter((s) => academyMeta.has(s.academyId))
        // Already holding ANY slot in a session removes it from Browse — the
        // server enforces one-slot-per-session, so offering its other slots
        // would just be a Sign up button that always errors.
        .filter((s) => !s.roleSlots.some((slot) => slot.filledBy.includes(firebaseUser?.uid ?? '')))
        .map((s) => ({
          session: s,
          openSlots: s.roleSlots.filter(
            (slot) =>
              // Coordinator slots are assigned by staff, never signed up for.
              slot.role !== 'coordinator' &&
              slot.filledBy.length < slot.count &&
              (!slot.requiredQualificationKey || myQuals.has(slot.requiredQualificationKey))
          ),
        }))
        .filter((m) => m.openSlots.length > 0),
    [sessions, academyMeta, myQuals, firebaseUser?.uid]
  );
  // A class that was archived or unpublished since the email went out can't be
  // filtered to — show everything rather than an empty page.
  const academyFilter = pickedAcademy === 'all' || academyMeta.has(pickedAcademy) ? pickedAcademy : 'all';
  const onBlackout = (s: SessionDoc) => blackout.has(dayKey(s.start.toDate()));
  /** Eligible minus the member's unavailable days — what the class buttons count. */
  const available = useMemo(
    () => (showUnavailable ? eligible : eligible.filter(({ session: s }) => !blackout.has(dayKey(s.start.toDate())))),
    [eligible, blackout, showUnavailable]
  );
  const matches = useMemo(
    () => (academyFilter === 'all' ? available : available.filter(({ session: s }) => s.academyId === academyFilter)),
    [available, academyFilter]
  );

  // The course the member was notified about.
  const isFocus = (s: SessionDoc) =>
    !!focus?.course && s.academyId === focus.academyId && (s.title || s.courseName) === focus.course;
  const focusEligible = eligible.filter((m) => isFocus(m.session));
  const focusShown = available.filter((m) => isFocus(m.session));
  const focusHidden = focusEligible.length - focusShown.length;

  // One button per class with something to sign up for (plus the chosen one).
  const classOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { session } of available) counts.set(session.academyId, (counts.get(session.academyId) ?? 0) + 1);
    return [...academyMeta.entries()]
      .filter(([id]) => counts.has(id) || id === academyFilter)
      .map(([id, meta]) => ({ id, ...meta, count: counts.get(id) ?? 0 }))
      .sort((x, y) => x.label.localeCompare(y.label, undefined, { numeric: true }));
  }, [available, academyMeta, academyFilter]);
  const unavailableCount = eligible.filter(({ session: s }) => onBlackout(s)).length;

  // Verified instructor quals that don't currently count because the single
  // FDLE instructor-cert date is missing or past. Those slots are hidden above
  // (the server would refuse them) — say why, since the member can fix it.
  const certLapsed =
    !!profile &&
    !instructorCertActive(profile) &&
    (profile.qualifications ?? []).some((q) => q.verified && isInstructorQual(q.key));

  // List view: group by day so days are visually distinct (matches are already
  // in start order, so groups come out chronological).
  const dayGroups = useMemo(() => {
    const map = new Map<string, typeof matches>();
    for (const m of matches) {
      const k = dayKey(m.session.start.toDate());
      (map.get(k) ?? map.set(k, []).get(k)!).push(m);
    }
    return [...map.entries()];
  }, [matches]);

  // Calendar view: one event per signable session, colored by its academy.
  // extendedProps carry everything the custom card renders: military time
  // range, class label, instructor-slot fill, and the room.
  const anyFocusListed = matches.some((m) => isFocus(m.session));
  const calEvents = useMemo(
    () =>
      matches.map(({ session }) => {
        const focused = isFocus(session);
        const color = focused ? '#fbbf24' : academyMeta.get(session.academyId)?.color || '#374b78';
        const mil = (d: Date) => `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
        // "Instructor slots" = teaching roles; if a session staffs only other
        // roles (e.g. role players), count those so the tally is never 0/0.
        const teaching = session.roleSlots.filter((sl) => sl.role === 'lead' || sl.role === 'assistant' || sl.role === 'safety_officer');
        const counted = teaching.length > 0 ? teaching : session.roleSlots;
        return {
          id: session.id,
          title: `${session.highLiability ? '▲ ' : ''}${session.title || session.courseName}`,
          start: session.start.toDate(),
          end: session.end.toDate(),
          backgroundColor: color,
          borderColor: color,
          display: 'block',
          classNames: focused ? ['hd-browse-focus'] : anyFocusListed ? ['hd-browse-dim'] : [],
          extendedProps: {
            focused,
            // Sorts first in its day, so it never folds into "+2 more".
            focusRank: focused ? 0 : 1,
            hl: !!session.highLiability,
            name: session.title || session.courseName,
            startMil: mil(session.start.toDate()),
            range: `${mil(session.start.toDate())}–${mil(session.end.toDate())} hrs`,
            academy: academyMeta.get(session.academyId)?.label ?? 'Academy',
            slots: `${counted.reduce((n, sl) => n + sl.filledBy.length, 0)}/${counted.reduce((n, sl) => n + sl.count, 0)}`,
            room: session.room || '',
          },
        };
      }),
    // isFocus only reads `focus`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [matches, academyMeta, focus, anyFocusListed]
  );

  async function quickSignup(sessionId: string, slotId: string) {
    if (!firebaseUser) return;
    setMessage(null);
    setSlotError(null);
    setBusySlot(`${sessionId}:${slotId}`);
    try {
      await signUpForSlot(firebaseUser.uid, sessionId, slotId);
      setMessage('Signed up — confirmation will arrive from Gjallarhorn.');
    } catch (err) {
      // 'FULL' is the server's sentinel (someone took the last seat first).
      // Open the detail modal, which offers the waitlist — the card itself
      // drops off this list the moment the session has no open slot left, so
      // "open the session" would otherwise have nothing to click.
      if (err instanceof SignupError && err.message === 'FULL') {
        setMessage('That slot just filled. You can join its waitlist from the session details.');
        setDetailId(sessionId);
      } else {
        setSlotError({ sessionId, text: err instanceof SignupError ? err.message : 'Sign-up failed.' });
      }
    } finally {
      setBusySlot(null);
    }
  }

  return (
    <div>
      <PageHeader
        kicker="Instructor"
        title="Browse Open Sessions"
      />
      {!sessionsLoading && !academiesLoading && !sessionsError && !academiesError && (
        <>
          {focus?.course && (
            <FocusBanner
              course={focus.course}
              classLabel={academyMeta.get(focus.academyId)?.label}
              sessions={focusShown.map((m) => m.session)}
              hiddenCount={focusHidden}
              onShowHidden={() => setShowUnavailable(true)}
              onOpen={setDetailId}
            />
          )}
          {eligible.length > 0 && (
            <section aria-label="Filter sessions" className="mb-4 rounded-lg border-2 border-watch-200 bg-white p-4 shadow-sm">
              <div className="mb-4 flex flex-col items-center gap-3 text-center sm:flex-row sm:justify-between sm:text-left">
                <div>
                  <h2 className="text-base font-semibold text-watch-900">Which class do you want to see?</h2>
                  <p className="text-sm text-slate-500">Tap a class to show only its sessions.</p>
                </div>
                <div role="group" aria-label="Show as" className="grid w-full shrink-0 grid-cols-2 rounded-md border border-watch-300 p-0.5 text-sm sm:w-52">
                  {(['calendar', 'list'] as const).map((v) => (
                    <button
                      key={v}
                      type="button"
                      aria-pressed={view === v}
                      className={`rounded px-3 py-1.5 ${view === v ? 'bg-watch-800 font-medium text-white' : 'text-watch-700 hover:bg-watch-50'}`}
                      onClick={() => pickView(v)}
                    >
                      {v === 'calendar' ? 'Calendar' : 'List'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]">
                <ClassButton label="All classes" count={available.length} active={academyFilter === 'all'} onClick={() => setAcademyFilter('all')} />
                {classOptions.map((c) => (
                  <ClassButton key={c.id} label={c.label} color={c.color} count={c.count} active={academyFilter === c.id} onClick={() => setAcademyFilter(c.id)} />
                ))}
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-x-8 gap-y-2 border-t border-watch-100 pt-3 text-center text-sm text-watch-800">
                <p role="status">
                  Showing <strong>{matches.length}</strong> of {eligible.length} open session{eligible.length === 1 ? '' : 's'}
                  {academyFilter !== 'all' && (
                    <>
                      {' '}— <strong>{academyMeta.get(academyFilter)?.label} only</strong>
                      <button type="button" className="ml-2 font-medium text-bifrost-700 underline" onClick={() => setAcademyFilter('all')}>
                        Show all classes
                      </button>
                    </>
                  )}
                </p>
                {unavailableCount > 0 && (
                  <label className="flex items-center gap-2">
                    <input type="checkbox" className="h-4 w-4" checked={showUnavailable} onChange={(e) => setShowUnavailable(e.target.checked)} />
                    Include days I marked unavailable ({unavailableCount})
                  </label>
                )}
              </div>
            </section>
          )}
        </>
      )}
      {message && <div role="status" className="mb-4 rounded-md bg-watch-100 px-3 py-2 text-sm text-watch-800">{message}</div>}
      {certLapsed && (
        <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Your FDLE instructor certification is expired or not on file, so slots that require an instructor
          qualification are hidden. Update your certification year under{' '}
          <Link to="/profile" className="font-medium underline">Profile &amp; Qualifications</Link> → Qualifications.
        </div>
      )}

      {sessionsLoading || academiesLoading ? (
        <div className="flex justify-center py-16"><Spinner className="text-bifrost-400" /></div>
      ) : sessionsError || academiesError ? (
        <EmptyState
          title="Couldn't load open sessions"
          body="Check your connection and reload the page. If it keeps happening, use Report a Problem."
        />
      ) : matches.length === 0 && eligible.length > 0 ? (
        <EmptyState
          title={academyFilter === 'all' ? 'Every open session is on a day you marked unavailable' : `Nothing open for you in ${academyMeta.get(academyFilter)?.label ?? 'this class'} right now`}
          body={`${eligible.length} open session${eligible.length === 1 ? ' is' : 's are'} hidden — ${academyFilter === 'all' ? 'tick “Include days I marked unavailable” above to see them.' : 'tap “All classes” above, or include the days you marked unavailable.'}`}
        />
      ) : matches.length === 0 ? (
        <EmptyState
          title="No open sessions match your qualifications"
          body="Either everything is staffed, or you need a coordinator to verify additional qualifications on your profile."
        />
      ) : view === 'calendar' ? (
        <div className="rounded-lg border border-watch-100 bg-white p-4 shadow-sm">
          <p className="mb-3 text-xs text-slate-500">
            Only sessions with a slot you can fill are shown, colored by class (▲ = high-liability). Tap one to
            see the details and sign up.
            {anyFocusListed && (
              <span className="ml-1 whitespace-nowrap font-medium text-watch-900">
                <span aria-hidden className="mr-1 inline-block h-3 w-3 rounded-sm bg-amber-400 align-[-1px] ring-2 ring-watch-900" />
                ★ Gold = the course you were notified about.
              </span>
            )}
          </p>
          <FullCalendar
            // Re-opened per class: switching to one that starts in June used to
            // leave the calendar sitting on an empty February.
            key={academyFilter}
            plugins={[dayGridPlugin]}
            initialView="dayGridMonth"
            // The notified course's month, else the earliest signable session —
            // never an empty month that reads as "nothing available".
            initialDate={calendarOpensOn(
              matches.map((m) => m.session.start.toDate()),
              matches.filter((m) => isFocus(m.session)).map((m) => m.session.start.toDate()),
              focus && academyFilter === focus.academyId ? focus.start : null
            )}
            eventOrder="focusRank,start,title"
            eventInteractive
            events={calEvents}
            dayMaxEvents
            eventClick={(arg) => setDetailId(arg.event.id)}
            eventContent={(arg) => {
              const p = arg.event.extendedProps as {
                focused: boolean; hl: boolean; name: string; startMil: string; range: string; academy: string; slots: string; room: string;
              };
              return (
                <div className="hd-browse-event" title={`${p.range} · ${p.academy} · ${p.slots} instructors${p.room ? ` · ${p.room}` : ''}`}>
                  {/* Class designation leads — instructors scan for the academy
                      they want to teach (LE 132, CO 69) before anything else. */}
                  <div className="hd-browse-event-academy">{p.focused ? '★ ' : ''}{p.academy}</div>
                  <div className="hd-browse-event-title">{p.startMil} {p.hl ? '▲ ' : ''}{p.name}</div>
                  <div className="hd-browse-event-sub">{p.range} · {p.slots} instructors{p.room ? ` · ${p.room}` : ''}</div>
                </div>
              );
            }}
            height="auto"
          />
        </div>
      ) : (
        <div className="space-y-6">
          {dayGroups.map(([k, items]) => (
            <section key={k}>
              <h2 className="mb-2 flex items-baseline gap-2 border-b border-watch-100 pb-1 text-sm font-bold uppercase tracking-wider text-watch-600">
                {dayHeading(k)}
                <span className="font-normal normal-case tracking-normal text-slate-400">
                  {items.length} session{items.length === 1 ? '' : 's'}
                </span>
              </h2>
              <ul className="space-y-3">
                {items.map(({ session, openSlots }) => (
                  <li
                    key={session.id}
                    className={`rounded-lg border p-4 shadow-sm ${isFocus(session) ? 'border-amber-400 bg-amber-50 ring-2 ring-amber-400' : 'border-watch-100 bg-white'}`}
                  >
                    {isFocus(session) && (
                      <p className="mb-1 text-xs font-bold uppercase tracking-wide text-amber-900">★ The course you were notified about</p>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <button
                          className="text-left font-semibold text-watch-900 hover:underline"
                          onClick={() => setDetailId(session.id)}
                        >
                          <span className="mr-2 rounded bg-watch-100 px-1.5 py-0.5 text-xs font-bold text-watch-800">
                            {academyMeta.get(session.academyId)?.label ?? 'Academy'}
                          </span>
                          {session.title || session.courseName}
                        </button>
                        <div className="text-sm text-slate-500">
                          <span className="font-medium tabular-nums text-watch-700">{fmtTime(session.start)}–{fmtTime(session.end)}</span>
                          {' · '}{session.location}
                          {session.room ? ` — ${session.room}` : ''}
                        </div>
                      </div>
                      {session.highLiability && <HighLiabilityBadge />}
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {openSlots.map((slot) => (
                        <span key={slot.slotId} className="inline-flex max-w-full flex-wrap items-center gap-2 rounded-md border border-watch-100 px-2 py-1.5">
                          <span className="text-sm text-watch-800">
                            {SLOT_ROLE_LABELS[slot.role]}
                            <span className="text-slate-400"> ({slot.count - slot.filledBy.length} open)</span>
                          </span>
                          {slot.requiredQualificationKey && (
                            <Badge tone="navy">{QUALIFICATION_LABELS[slot.requiredQualificationKey]}</Badge>
                          )}
                          {can.signUp(role) && (
                            <Button
                              variant="primary"
                              // One sign-up at a time: a second tap (another slot of the
                              // same session) would only earn an "already signed up" error.
                              disabled={busySlot !== null}
                              onClick={() => quickSignup(session.id, slot.slotId)}
                            >
                              {busySlot === `${session.id}:${slot.slotId}` ? 'Signing up…' : 'Sign up'}
                            </Button>
                          )}
                        </span>
                      ))}
                    </div>
                    {slotError?.sessionId === session.id && (
                      <p role="alert" className="mt-2 rounded-md bg-amber-50 px-3 py-1.5 text-sm text-amber-900">{slotError.text}</p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {detailId && <SessionDetailModal sessionId={detailId} variant="member" onClose={() => setDetailId(null)} />}
    </div>
  );
}

function ClassButton({ label, color, count, active, onClick }: {
  label: string;
  color?: string;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex min-h-[3rem] w-full items-center justify-center gap-2 rounded-md border-2 px-3 py-2 text-sm font-semibold ${
        active ? 'border-watch-900 bg-watch-800 text-white' : 'border-watch-200 bg-white text-watch-800 hover:border-watch-400 hover:bg-watch-50'
      }`}
    >
      {active && <span aria-hidden>✓</span>}
      {/* The check replaces the dot when chosen — a navy class color vanished on the navy button. */}
      {color && !active && <span aria-hidden className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: color }} />}
      {label}
      <span className={`font-normal ${active ? 'text-watch-100' : 'text-slate-500'}`}>({count})</span>
    </button>
  );
}

/** Top-of-page answer to "I clicked the email — now what?": the course, and a button per date. */
function FocusBanner({ course, classLabel, sessions, hiddenCount, onShowHidden, onOpen }: {
  course: string;
  /** Undefined when the class is no longer published. */
  classLabel?: string;
  sessions: (SessionDoc & { id: string })[];
  hiddenCount: number;
  onShowHidden: () => void;
  onOpen: (sessionId: string) => void;
}) {
  const n = sessions.length;
  return (
    <section aria-label="The course you were notified about" className="mb-4 rounded-lg border-2 border-amber-400 bg-amber-50 p-4 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-amber-900">The course you were notified about</p>
      <h2 className="text-base font-bold text-watch-900">
        <span aria-hidden>★ </span>{course}{classLabel ? ` — ${classLabel}` : ''}
      </h2>
      {n > 0 ? (
        <>
          <p className="mb-3 mt-0.5 text-sm text-watch-800">
            {n === 1 ? 'There is 1 session' : `There are ${n} sessions`} you can teach. Tap a date to see the details and sign up.
          </p>
          <div className="flex flex-wrap gap-2">
            {sessions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => onOpen(s.id)}
                className="min-h-[2.75rem] rounded-md border border-amber-500 bg-white px-3 py-1.5 text-left text-sm text-watch-900 hover:bg-amber-100"
              >
                <span className="block font-semibold">
                  {s.start.toDate().toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}
                </span>
                <span className="block text-xs tabular-nums">{fmtTime(s.start)}–{fmtTime(s.end)}</span>
              </button>
            ))}
          </div>
        </>
      ) : hiddenCount === 0 ? (
        <p className="mt-0.5 text-sm text-watch-800">
          {classLabel
            ? 'There are no open sessions of this course left for you. They may be full, need a qualification you don’t have on file, or you may already be signed up — check '
            : 'This class is not taking sign-ups right now. Anything you already signed up for is on '}
          <Link to="/my-schedule" className="font-medium underline">My Schedule</Link>.
        </p>
      ) : null}
      {hiddenCount > 0 && (
        <p className="mt-2 text-sm text-watch-800">
          {hiddenCount} {n > 0 ? 'more ' : ''}session{hiddenCount === 1 ? ' is' : 's are'} on days you marked unavailable.{' '}
          <button type="button" className="font-medium underline" onClick={onShowHidden}>Show {hiddenCount === 1 ? 'it' : 'them'} anyway</button>
        </p>
      )}
    </section>
  );
}
