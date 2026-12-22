/**
 * Browse Open Sessions deep links (/open-sessions?academy=…&course=…&start=…),
 * written by functions/src/gjallarhorn/links.ts into the "sign-ups open" email
 * and bell notification.
 */
export interface OpenSessionsFocus {
  academyId: string;
  /** Course label as announced (session title, else course name). */
  course: string;
  /** Local noon of the announced first day, when the link carries a valid one. */
  start: Date | null;
}

export function parseOpenSessionsFocus(search: string): OpenSessionsFocus | null {
  const p = new URLSearchParams(search);
  const academyId = p.get('academy')?.trim();
  if (!academyId) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(p.get('start') ?? '');
  const start = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12) : null;
  return { academyId, course: p.get('course')?.trim() ?? '', start: start && !Number.isNaN(start.getTime()) ? start : null };
}

/**
 * The month the calendar opens on: the first highlighted session; else the
 * announced date, when that month has something to show; else the earliest
 * session listed — never an empty month while sessions exist elsewhere.
 * Both lists are in start order.
 */
export function calendarOpensOn(listed: Date[], highlighted: Date[], announced: Date | null): Date | undefined {
  if (highlighted.length) return highlighted[0];
  if (announced && listed.some((d) => d.getFullYear() === announced.getFullYear() && d.getMonth() === announced.getMonth())) return announced;
  return listed[0] ?? announced ?? undefined;
}
