/** The bi-weekly pay-period table — academy builder and the read-only Viewer
 *  page render the same numbers (lib/payPeriods academyPayPeriods). */
import React, { useState } from 'react';
import { Badge, Button } from '../../components/ui';
import { q, type PayPeriod } from '../../lib/payPeriods';

export function PayPeriodPanel({
  payPeriods,
  target,
  onView,
  holidayPayHours,
  title,
  defaultOpen = false,
}: {
  payPeriods: PayPeriod[];
  target: number;
  /** Jump the builder calendar to a period (omitted on read-only pages). */
  onView?: (start: Date) => void;
  holidayPayHours: number;
  /** Heading override, e.g. the class name on the Viewer page. */
  title?: string;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const fmtRange = (start: Date, end: Date) => {
    const last = new Date(end);
    last.setDate(last.getDate() - 1);
    const o: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
    return `${start.toLocaleDateString(undefined, o)} – ${last.toLocaleDateString(undefined, o)}`;
  };

  return (
    <section className="mb-4 rounded-lg border border-watch-100 bg-white shadow-sm">
      <button
        className="flex w-full items-center justify-between px-5 py-3 text-left"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <h2 className="text-sm font-semibold uppercase tracking-wider text-watch-600">
          {title ? `${title} — pay periods` : 'Pay periods'} — {target}-hr bi-weekly target
        </h2>
        <span className="text-xs text-slate-400">{open ? 'Hide' : 'Show'} ▾</span>
      </button>
      {open && (
        <div className="overflow-x-auto px-2 pb-3">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wider text-watch-500">
              <tr>
                <th className="px-3 py-2">Pay period</th>
                <th className="px-3 py-2 text-right">Wk 1</th>
                <th className="px-3 py-2 text-right">Wk 2</th>
                <th className="px-3 py-2 text-right">Holiday</th>
                <th className="px-3 py-2 text-right">Total</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-watch-50">
              {payPeriods.map((pp) => {
                const total = q(pp.totalHours);
                const delta = q(total - target);
                const tone = delta === 0 ? 'green' : delta < 0 ? 'amber' : 'red';
                const label =
                  delta === 0
                    ? 'On target'
                    : delta < 0
                      ? `${-delta} hr short — add PSO`
                      : `${delta} hr overtime`;
                return (
                  <tr key={pp.key} className="hover:bg-watch-50/50">
                    <td className="px-3 py-2 font-medium text-watch-900">{fmtRange(pp.start, pp.end)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{q(pp.week1Hours)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{q(pp.week2Hours)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-500">{pp.holidayHours ? q(pp.holidayHours) : '—'}</td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">{total}</td>
                    <td className="px-3 py-2">
                      <Badge tone={tone}>{label}</Badge>
                    </td>
                    <td className="px-3 py-2 text-right">
                      {onView && (
                        <Button variant="ghost" onClick={() => onView(pp.start)}>
                          View 2 wks
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="px-3 pt-2 text-xs text-slate-500">
            Counts all paid time (courses, PT, formation, agency time) plus {holidayPayHours} hrs for each
            PSO-observed holiday (the Holiday column). Lunch is excluded unless a block counts its lunch toward hours (a working lunch). Sworn members owe {target} hours per pay period; short
            periods are typically topped up with a Friday PSO assignment.
          </p>
        </div>
      )}
    </section>
  );
}
