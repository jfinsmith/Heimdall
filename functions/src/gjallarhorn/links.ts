/**
 * In-app links carried by notifications (bell + email). Pure — no Firebase
 * imports — so the client's parser can be unit-tested against it
 * (src/features/instructor/openSessionsLink.test.ts).
 */

/**
 * Browse Open Sessions, opened on ONE course: the page filters to the class,
 * jumps the calendar to the month of `start` and highlights the course. The
 * param names are read by parseOpenSessionsFocus (openSessionsLink.ts) — and
 * sit in emails people already have, so never rename them.
 */
export function openSessionsLink(academyId: string, courseLabel: string, start?: Date | null): string {
  const p = new URLSearchParams({ academy: academyId, course: courseLabel });
  // yyyy-mm-dd in the academy's timezone (functions run in UTC).
  if (start) p.set('start', new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(start));
  return `/open-sessions?${p.toString()}`;
}
