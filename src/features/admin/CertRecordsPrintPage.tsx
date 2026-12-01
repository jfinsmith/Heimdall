/**
 * Renewal packet for ONE member (Admin → Roster & Certifications → Records →
 * Print renewal packet): a cover sheet listing each certification and the
 * classes that satisfy it, then the attendance roster of a class they taught in
 * each topic. Opens in a new tab; org-branded like every printed document.
 */
import React, { useMemo, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { Timestamp, where } from 'firebase/firestore';
import { useCollection, useDoc } from '../../lib/firestore';
import { useCurriculum } from '../../lib/curricula';
import { useGlobalSettings } from '../../app/providers';
import type { AcademyDoc, RosterMemberDoc, SessionDoc, UserDoc } from '../../types';
import { QUALIFICATION_LABELS } from '../../types';
import { march31 } from '../../lib/time';
import { Button, Spinner } from '../../components/ui';
import { DocumentHeader } from '../cadre/reports/DocumentHeader';
import { ScheduleDayDocuments } from '../cadre/roster/AttendanceTab';
import { rosterCompare } from '../cadre/roster/rosterShared';
import { buildTeachingIndex, CERT_CYCLE_YEARS, lastFirstKey, renewalStatus, type TeachingCredit } from './certRenewal';

const usDate = (d: string) => { const [y, m, day] = d.split('-').map(Number); return `${m}/${day}/${y}`; };

export function CertRecordsPrintPage() {
  const { uid = '' } = useParams();
  const [now] = useState(() => new Date());
  const settings = useGlobalSettings();
  const { data: member, loading } = useDoc<UserDoc>(uid ? `users/${uid}` : null);
  const expYear = member?.instructorCertExpires?.toDate().getFullYear() ?? null;
  const from = useMemo(() => (expYear ? Timestamp.fromDate(march31(expYear - CERT_CYCLE_YEARS)) : null), [expYear]);
  const { data: sessions, loading: sLoading } = useCollection<SessionDoc>(
    from ? 'sessions' : null,
    from ? [where('start', '>=', from), where('start', '<=', Timestamp.fromDate(now))] : [],
    [expYear]
  );
  const { data: academies } = useCollection<AcademyDoc>('academies');
  const className = (id: string) => academies.find((a) => a.id === id)?.shortName ?? 'Class';
  const status = useMemo(() => (member ? renewalStatus(member, buildTeachingIndex(sessions, now), uid, now) : null), [member, sessions, uid, now]);
  const [all, setAll] = useState(false);

  if (loading || sLoading) return <div className="flex h-screen items-center justify-center"><Spinner className="text-bifrost-400" /></div>;
  if (!member || !status) return <p className="p-8 text-sm text-slate-500">Member not found.</p>;

  // One roster per topic (the most recent class) unless "every class" is chosen;
  // a class day credited to two topics prints once.
  const picked: TeachingCredit[] = [];
  for (const t of status.topics) for (const c of all ? t.credits : t.credits.slice(0, 1)) {
    if (!picked.some((p) => p.date === c.date && p.academyId === c.academyId && p.courseName === c.courseName)) picked.push(c);
  }

  return (
    <div>
      <div className="no-print sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-watch-100 bg-white px-4 py-2 text-sm">
        <Link to="/admin/roster" className="text-bifrost-700 hover:underline">← Roster & Certifications</Link>
        <span className="font-semibold">{member.displayName} — renewal packet</span>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          Every class taught, not just the latest per topic
        </label>
        <Button variant="primary" onClick={() => window.print()}>Print</Button>
      </div>

      <div className="p-4 print:p-0">
        <style>{'@page { margin: 0.4in; }'}</style>
        <div className="mx-auto max-w-[7.7in] bg-white text-black">
          <DocumentHeader settings={settings} documentTitle="Instructor Certification Renewal Records" />
          <table className="mt-3 w-full border-collapse text-xs">
            <tbody>
              <tr>
                <td className="w-1/2 border border-black px-2 py-1"><div className="text-[8px] font-bold uppercase">Instructor</div>{lastFirstKey(member)}</td>
                <td className="border border-black px-2 py-1"><div className="text-[8px] font-bold uppercase">Certification expires</div>{expYear ? `3/31/${expYear}` : 'not on file'}</td>
              </tr>
              <tr>
                <td className="border border-black px-2 py-1"><div className="text-[8px] font-bold uppercase">Agency / rank</div>{[member.agency, member.rank].filter(Boolean).join(' · ') || '—'}</td>
                <td className="border border-black px-2 py-1"><div className="text-[8px] font-bold uppercase">Classes counted</div>{status.window ? `${usDate(status.window.from)} – ${usDate(status.window.to)}` : '—'}</td>
              </tr>
            </tbody>
          </table>
          <table className="mt-3 w-full border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100">
                <th className="border border-black px-2 py-1 text-left">Certification</th>
                <th className="border border-black px-2 py-1 text-left">Class taught (roster attached)</th>
                <th className="w-20 border border-black px-2 py-1">Met</th>
              </tr>
            </thead>
            <tbody>
              {status.topics.map((t) => (
                <tr key={t.key}>
                  <td className="border border-black px-2 py-1 align-top">{QUALIFICATION_LABELS[t.key]}</td>
                  <td className="border border-black px-2 py-1 align-top">
                    {t.taught
                      ? (all ? t.credits : t.credits.slice(0, 1)).map((c) => <div key={c.date + c.courseName}>{usDate(c.date)} · {c.courseName} · {className(c.academyId)}</div>)
                      : t.onFile ? `On file outside Heimdall${t.onFile.note ? ` — ${t.onFile.note}` : ''}` : 'None on record'}
                  </td>
                  <td className="border border-black px-2 py-1 text-center align-top">{t.done ? 'Yes' : 'No'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-4 space-y-2 text-xs">
            <p>☐ Roster from a class attended as a student is attached.</p>
            <p>☐ Records verified in the state training records system.</p>
          </div>
          <div className="mt-8 flex gap-10 text-xs">
            <div className="flex-1 border-t border-black pt-1">Reviewed by</div>
            <div className="w-32 border-t border-black pt-1">Date</div>
          </div>
        </div>

        {picked.map((c) => (
          <div key={`${c.date}-${c.academyId}-${c.courseName}`} className="mt-8 print:mt-0 print:break-before-page">
            <CreditRoster credit={c} />
          </div>
        ))}
        {picked.length === 0 && <p className="no-print mt-6 text-sm text-slate-500">No classes taught in Heimdall this cycle, so there are no rosters to attach.</p>}
      </div>
    </div>
  );
}

/** The attendance roster of one class day, narrowed to the course taught. */
function CreditRoster({ credit }: { credit: TeachingCredit }) {
  const { data: academy, loading } = useDoc<AcademyDoc>(`academies/${credit.academyId}`);
  const { data: rosterRaw } = useCollection<RosterMemberDoc>(`academies/${credit.academyId}/roster`, [], [credit.academyId]);
  const { data: curriculum } = useCurriculum(academy?.discipline);
  const members = useMemo(() => rosterRaw.filter((m) => !m.sourceSeparated).sort(rosterCompare), [rosterRaw]);
  if (loading) return <p className="text-sm text-slate-500">Loading…</p>;
  if (!academy) return <p className="text-sm text-slate-500">The class for {usDate(credit.date)} no longer exists.</p>;
  return (
    <ScheduleDayDocuments academy={{ ...academy, id: credit.academyId }} members={members} curriculum={curriculum ?? null}
      dateStr={credit.date} onlyCourse={credit.courseName} />
  );
}
