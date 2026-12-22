import { describe, expect, it } from 'vitest';
import { openSessionsLink } from '../../../functions/src/gjallarhorn/links';
import { calendarOpensOn, parseOpenSessionsFocus } from './openSessionsLink';

const parse = (link: string) => parseOpenSessionsFocus(link.slice(link.indexOf('?')));

describe('open-sessions email link', () => {
  it('round-trips the class, course and first day from the server link', () => {
    const f = parse(openSessionsLink('abc123', 'Law Enforcement Vehicle Operations', new Date('2027-02-22T12:00:00Z')))!;
    expect(f).toMatchObject({ academyId: 'abc123', course: 'Law Enforcement Vehicle Operations' });
    expect([f.start!.getFullYear(), f.start!.getMonth(), f.start!.getDate()]).toEqual([2027, 1, 22]);
  });
  it('survives awkward course names', () => {
    const name = `CMS & "Report" Writing + 50% / Bob's <b>`;
    const link = openSessionsLink('a', name);
    expect(link).not.toMatch(/["<>\s]/);
    expect(parse(link)).toEqual({ academyId: 'a', course: name, start: null });
  });
  it('uses the Eastern date: an evening session on Jan 31 stays in January', () => {
    expect(parse(openSessionsLink('a', 'X', new Date('2027-02-01T01:00:00Z')))!.start!.getMonth()).toBe(0);
  });
  it('ignores a plain visit and a malformed date', () => {
    expect(parseOpenSessionsFocus('')).toBeNull();
    expect(parseOpenSessionsFocus('?academy=a&course=X&start=soon')!.start).toBeNull();
  });
});

describe('calendarOpensOn', () => {
  const jan = new Date(2027, 0, 5), feb = new Date(2027, 1, 22), mar = new Date(2027, 2, 3);
  it('prefers the highlighted course over earlier sessions', () => expect(calendarOpensOn([jan, feb], [feb], feb)).toBe(feb));
  it('falls back to the announced month when something is there', () => expect(calendarOpensOn([jan, new Date(2027, 1, 2)], [], feb)).toBe(feb));
  it('never opens an empty month', () => expect(calendarOpensOn([mar], [], feb)).toBe(mar));
});
