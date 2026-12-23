/**
 * CADRE — Class Calendar. Every class, every day: what it is doing and how many
 * instructors are signed up versus needed, or that it isn't published yet.
 *
 * VIEW ONLY by design. It replaced an editable calendar that staff used to change
 * classes instead of the builder, so nothing here writes:
 * no drag, and its own detail popup rather than SessionDetailModal (which can
 * edit, delete and open sign-ups).
 */
import React, { useMemo, useRef, useState } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import listPlugin from '@fullcalendar/list';
import type { EventInput } from '@fullcalendar/core';
import { orderBy, Timestamp, where } from 'firebase/firestore';
import { useCollection } from '../../lib/firestore';
import { useGlobalSettings } from '../../app/providers';
import { academyColorFor } from '../../lib/academyColors';
import { holidayBackgroundEvents } from '../../lib/holidays';
import { fmtTime } from '../../lib/time';
import type { AcademyDoc, SessionDoc } from '../../types';
import { SLOT_ROLE_LABELS } from '../../types';
import { EmptyState, PageHeader, Spinner } from '../../components/ui';
import { Modal } from '../../components/Modal';
import { renderEventContent } from './sessionEvents';
import { buildClassDays, type BlockState, type ClassDay, type ClassDayBlock } from './classDays';

const STATE_STYLE: Record<BlockState, string> = {
  short: 'bg-amber-100 text-amber-900',
  full: 'bg-green-100 text-green-900',
  closed: 'bg-watch-100 text-watch-800',
  unpublished: 'bg-slate-200 text-slate-700',
  none: 'bg-slate-50 text-slate-500',
  cancelled: 'bg-red-100 text-red-800',
};

function staffingText(b: ClassDayBlock): string {
  if (b.state === 'cancelled') return 'Cancelled';
  if (b.state === 'unpublished') return 'Not published';
  if (b.state === 'none') return 'No instructors needed';
  return `${b.signedUp} of ${b.needed} instructors`;
}

const VIEW_KEY = 'hd-class-calendar-view';
const VIEWS = ['twoWeek', 'dayGridMonth', 'twoWeekList'];

/** The view this person last chose here; first visit = two weeks (a list on
 *  phones, where seven columns are too narrow to read). */
function startingView(): string {
  try {
    const saved = localStorage.getItem(VIEW_KEY);
    if (saved && VIEWS.includes(saved)) return saved;
  } catch { /* private mode */ }
  return window.innerWidth < 768 ? 'twoWeekList' : 'twoWeek';
}

const blockName = (b: ClassDayBlock) => b.session.title || b.session.courseName;

export function ClassCalendarPage() {
  const settings = useGlobalSettings();
  const [openId, setOpenId] = useState<string | null>(null);
  const [initialView] = useState(startingView);
  const currentView = useRef(initialView);

  const { data: academies, loading: academiesLoading, error: academiesError } = useCollection<AcademyDoc>('academies');
  // Rolling year back plus everything ahead; computed once so the query is stable.
  const since = useMemo(() => Timestamp.fromMillis(Date.now() - 365 * 864e5), []);
  const { data: sessions, loading: sessionsLoading, error: sessionsError } = useCollection<SessionDoc>(
    'sessions',
    [where('start', '>=', since), orderBy('start')],
    [since]
  );

  const days = useMemo(() => buildClassDays(academies, sessions), [academies, sessions]);
  const events = useMemo<EventInput[]>(() => {
    const years = days.map((d) => Number(d.day.slice(0, 4)));
    return [
      ...days.map((d, i) => ({
        id: d.id,
        title: d.academy.shortName || d.academy.name,
        start: d.day,
        allDay: true,
        classNames: ['hd-classday'],
        backgroundColor: '#ffffff',
        borderColor: academyColorFor(d.academy),
        extendedProps: { classDay: d, rank: i },
      })),
      ...holidayBackgroundEvents(
        new Set(settings?.disabledHolidays ?? []),
        new Set(settings?.observedHolidays ?? []),
        years.length ? { fromYear: Math.min(...years), toYear: Math.max(...years) } : undefined
      ),
    ];
  }, [days, settings]);

  // Looked up live, so an open popup follows sign-ups as they come in.
  const open = openId ? days.find((d) => d.id === openId) : undefined;
  const loading = academiesLoading || sessionsLoading;

  return (
    <div>
      <PageHeader kicker="CADRE — Coordinated Academy Duty & Roster Engine" title="Class Calendar" />
      <p className="mb-3 text-sm text-slate-600">
        What every class is doing each day, and how many instructors are signed up out of how many are needed.
        This page is view only. To change a class, open it from Academies.
      </p>
      <div className="mb-4 flex flex-wrap gap-2 text-xs font-semibold">
        <span className={`rounded px-2 py-1 ${STATE_STYLE.short}`}>Needs instructors</span>
        <span className={`rounded px-2 py-1 ${STATE_STYLE.full}`}>Fully staffed</span>
        <span className={`rounded px-2 py-1 ${STATE_STYLE.closed}`}>Sign-ups not open yet</span>
        <span className={`rounded px-2 py-1 ${STATE_STYLE.unpublished}`}>Not published yet</span>
      </div>

      {academiesError || sessionsError ? (
        <EmptyState title="The calendar could not load" body="Reload the page to try again." />
      ) : loading ? (
        <Spinner />
      ) : (
        <div className="hd-class-calendar rounded-lg border border-watch-100 bg-white p-2 shadow-sm sm:p-4">
          <FullCalendar
            plugins={[dayGridPlugin, listPlugin]}
            initialView={initialView}
            views={{
              twoWeek: { type: 'dayGrid', duration: { weeks: 2 }, buttonText: '2 Weeks' },
              twoWeekList: { type: 'list', duration: { weeks: 2 }, buttonText: 'List' },
            }}
            datesSet={(arg) => {
              // Remember only a real switch, not the first render or paging.
              if (arg.view.type === currentView.current) return;
              currentView.current = arg.view.type;
              try { localStorage.setItem(VIEW_KEY, arg.view.type); } catch { /* private mode */ }
            }}
            firstDay={1}
            headerToolbar={{ left: 'prev,next today', center: 'title', right: 'twoWeek,dayGridMonth,twoWeekList' }}
            buttonText={{ today: 'Today', month: 'Month' }}
            listDayFormat={{ weekday: 'long', month: 'long', day: 'numeric' }}
            listDaySideFormat={false}
            noEventsText="No classes in these two weeks"
            events={events}
            editable={false}
            eventInteractive
            eventOrder="rank"
            eventClick={(arg) => {
              if (arg.event.extendedProps.classDay) setOpenId(arg.event.id);
            }}
            eventContent={(arg) => {
              const d = arg.event.extendedProps.classDay as ClassDay | undefined;
              return d ? <ClassDayCard day={d} compact={arg.view.type === 'dayGridMonth'} list={arg.view.type === 'twoWeekList'} /> : renderEventContent(arg);
            }}
            height="auto"
          />
        </div>
      )}

      {open && <ClassDayModal day={open} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function ClassDayCard({ day, compact, list }: { day: ClassDay; compact: boolean; list: boolean }) {
  return (
    <div className="hd-classday-card">
      <div
        className="flex flex-wrap items-center justify-between gap-x-2 px-1.5 py-0.5 text-xs font-bold text-white"
        style={{ backgroundColor: academyColorFor(day.academy) }}
      >
        <span>{day.academy.shortName || day.academy.name}</span>
        {day.unpublished && <span className="rounded bg-white/90 px-1 text-[10px] text-slate-700">Not published yet</span>}
      </div>
      <ul className="divide-y divide-watch-50">
        {day.blocks.map((b) => {
          const cancelled = b.state === 'cancelled';
          // The header already says the whole day is unpublished.
          const showStaffing = !(day.unpublished && b.state === 'unpublished') && !(compact && b.state === 'none');
          return (
            <li key={b.session.id} className={`text-watch-900 ${list ? 'px-2 py-1.5 text-sm sm:flex sm:items-center sm:gap-x-3' : 'px-1.5 py-1 text-xs leading-snug'}`}>
              {!compact && <div className={list ? 'text-xs text-slate-500 sm:w-24 sm:shrink-0' : 'text-[11px] text-slate-500'}>{fmtTime(b.session.start)}–{fmtTime(b.session.end)}</div>}
              <div className={`${compact ? 'truncate' : 'font-semibold'} ${list ? 'sm:min-w-0 sm:flex-1' : ''} ${cancelled ? 'line-through' : ''}`} title={blockName(b)}>
                {blockName(b)}
              </div>
              {showStaffing && (
                <span className={`inline-block rounded font-semibold ${list ? 'px-2 py-0.5 text-xs' : 'mt-0.5 px-1 text-[11px]'} ${STATE_STYLE[b.state]}`}>
                  {compact && b.needed > 0 && !cancelled && b.state !== 'unpublished' ? `${b.signedUp} of ${b.needed}` : staffingText(b)}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ClassDayModal({ day, onClose }: { day: ClassDay; onClose: () => void }) {
  const date = new Date(`${day.day}T12:00:00`).toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  });
  return (
    <Modal open onClose={onClose} title={`${day.academy.shortName || day.academy.name} — ${date}`}>
      {day.unpublished && (
        <p className="mb-3 rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-700">
          Not published yet. Instructors can&apos;t see this day or sign up for it.
        </p>
      )}
      <ul className="divide-y divide-watch-100">
        {day.blocks.map((b) => (
          <li key={b.session.id} className="py-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className={`font-semibold text-watch-900 ${b.state === 'cancelled' ? 'line-through' : ''}`}>{blockName(b)}</div>
              <span className={`rounded px-2 py-0.5 text-xs font-semibold ${STATE_STYLE[b.state]}`}>
                {staffingText(b)}{b.state === 'closed' ? ' · sign-ups not open yet' : ''}
              </span>
            </div>
            <div className="text-sm text-slate-600">
              {fmtTime(b.session.start)}–{fmtTime(b.session.end)}{b.session.room ? ` · ${b.session.room}` : ''}
            </div>
            {b.state !== 'cancelled' && b.roles.length > 0 && (
              <div className="mt-1 text-sm text-slate-600">
                {b.roles.map((r) => `${SLOT_ROLE_LABELS[r.role]}: ${r.signedUp} of ${r.needed}`).join(' · ')}
              </div>
            )}
            {b.session.notes && <p className="mt-1 whitespace-pre-wrap text-sm text-slate-600">{b.session.notes}</p>}
          </li>
        ))}
      </ul>
    </Modal>
  );
}
