/**
 * Pay-period math for the Pasco Sheriff's Office cadence.
 *
 * Pay periods are bi-weekly and fixed to the calendar, NOT to the academy
 * start: continuous 14-day blocks, Monday to Sunday twice, counted from a known
 * pay-period Monday (see PP_ANCHOR below).
 *
 * Sworn members must put 85 hours on each bi-weekly check; everything over is
 * overtime. ALL scheduled time-on-the-clock counts toward the 85 (FDLE
 * courses, PT, formation, PSO assignments) — lunch is already excluded from
 * each session's `hours`. PSO assignments are typically used to top a short
 * pay period up to 85.
 */
import { observedHolidayDatesInRange } from './holidays';

/** What pay-period math needs from a session (a SessionDoc, or the Viewer's
 *  date-only copy of one). */
export interface PaySession {
  start: { toDate(): Date };
  hours?: number;
  status: string;
}

export const DEFAULT_PAY_PERIOD_TARGET = 85;

/**
 * Pay periods are continuous 14-day blocks anchored to a known pay-period start.
 * The anchor is Monday of ISO week 2, 2026 (Jan 5) — "weeks 2–3 are the first
 * pay period of the year." Using a fixed anchor + 14-day arithmetic (instead of
 * ISO even/odd weeks) keeps periods exactly 14 days apart and never misaligns
 * across a 53-week ISO year (which previously created an overlapping period at
 * the year boundary).
 */
const PP_ANCHOR = new Date(2026, 0, 5); // Mon, Jan 5 2026
/** UTC midnight day-number — DST-safe integer day count. */
function dayNum(d: Date): number {
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
}
const ANCHOR_DAY = dayNum(PP_ANCHOR);

/** Monday that begins the 14-day pay period containing `d`. */
export function payPeriodStart(d: Date): Date {
  const idx = Math.floor((dayNum(d) - ANCHOR_DAY) / 14);
  const start = new Date(PP_ANCHOR);
  start.setDate(start.getDate() + idx * 14);
  start.setHours(0, 0, 0, 0);
  return start;
}

export interface PayPeriod {
  /** yyyy-mm-dd of the pay period's first Monday — stable key. */
  key: string;
  start: Date;
  /** Exclusive end (start + 14 days). */
  end: Date;
  week1Hours: number;
  week2Hours: number;
  totalHours: number;
  /** Observed-holiday pay included in totalHours. */
  holidayHours: number;
  sessionCount: number;
}

/**
 * Group sessions into pay periods, summing every session's instructional hours
 * (all non-cancelled sessions — paid time, FDLE or agency alike). `extraBlocks`
 * adds hours on specific dates that aren't sessions — e.g. PSO-observed-holiday
 * pay (8.5 hrs) on a paid day off.
 */
export function groupPayPeriods(
  sessions: PaySession[],
  extraBlocks: { date: Date; hours: number }[] = []
): PayPeriod[] {
  const map = new Map<string, PayPeriod>();
  const ensure = (d: Date) => {
    const ppStart = payPeriodStart(d);
    const key = `${ppStart.getFullYear()}-${String(ppStart.getMonth() + 1).padStart(2, '0')}-${String(ppStart.getDate()).padStart(2, '0')}`;
    let pp = map.get(key);
    if (!pp) {
      const end = new Date(ppStart);
      end.setDate(end.getDate() + 14);
      pp = { key, start: ppStart, end, week1Hours: 0, week2Hours: 0, totalHours: 0, holidayHours: 0, sessionCount: 0 };
      map.set(key, pp);
    }
    return pp;
  };
  const addToWeek = (pp: PayPeriod, d: Date, hrs: number) => {
    const midpoint = new Date(pp.start);
    midpoint.setDate(midpoint.getDate() + 7);
    if (d < midpoint) pp.week1Hours += hrs;
    else pp.week2Hours += hrs;
    pp.totalHours += hrs;
  };

  for (const s of sessions) {
    if (s.status === 'cancelled') continue;
    const start = s.start.toDate();
    const pp = ensure(start);
    addToWeek(pp, start, s.hours || 0);
    pp.sessionCount += 1;
  }
  for (const b of extraBlocks) {
    const pp = ensure(b.date);
    addToWeek(pp, b.date, b.hours);
    pp.holidayHours += b.hours;
  }
  return [...map.values()].sort((a, b) => a.start.getTime() - b.start.getTime());
}

/**
 * An academy's pay periods exactly as the builder shows them: every
 * non-cancelled session plus `holidayPayHours` for each observed holiday in the
 * WHOLE pay periods the academy (or any of its sessions) touches (a class starting the day after a
 * Monday holiday still gets that Monday's credit). The single source for both
 * the academy builder and the read-only Viewer page.
 */
export function academyPayPeriods(
  sessions: PaySession[],
  academyStart: Date,
  academyEnd: Date,
  observedHolidays: Set<string>,
  holidayPayHours: number
): PayPeriod[] {
  let holidays: { date: Date; hours: number }[] = [];
  if (observedHolidays.size > 0) {
    // Span = the academy's dates OR any session outside them, whichever is
    // wider: a block scheduled past a stale end date still gets a pay period,
    // and that period must carry its holidays (LE 136 ran into Thanksgiving
    // week with an end date of the Saturday before → 68 hrs, no holiday pay).
    let first = academyStart;
    let last = academyEnd;
    for (const s of sessions) {
      if (s.status === 'cancelled') continue;
      const d = s.start.toDate();
      if (d < first) first = d;
      if (d > last) last = d;
    }
    const spanStart = payPeriodStart(first);
    const spanEnd = payPeriodStart(last);
    spanEnd.setDate(spanEnd.getDate() + 14); // exclusive end of the last period
    holidays = observedHolidayDatesInRange(spanStart, spanEnd, observedHolidays).map((date) => ({ date, hours: holidayPayHours }));
  }
  return groupPayPeriods(sessions, holidays);
}

/** Round to the nearest quarter hour for clean display. */
export function q(n: number): number {
  return Math.round(n * 4) / 4;
}
