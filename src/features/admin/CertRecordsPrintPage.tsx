/**
 * Instructor certification RENEWAL RECORD for one member (Admin → Roster &
 * Certifications → Records → Print renewal packet). One official sheet: the
 * member, the cycle, each certification with every class taught that satisfies
 * it (date, time, course, class, course sequence # — enough to pull the signed
 * paper roster from the class files), rosters marked on file, the student-roster
 * check, and a signature block for the Director. Rosters themselves are the
 * signed paper copies kept on site, so none are reprinted here.
 */
import React, { useMemo, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { Timestamp } from 'firebase/firestore';
import { where } from 'firebase/firestore';
import { useCollection, useDoc } from '../../lib/firestore';
import { useGlobalSettings } from '../../app/providers';
import type { AcademyDoc, SessionDoc, UserDoc } from '../../types';
import { QUALIFICATION_LABELS } from '../../types';
import { march31 } from '../../lib/time';
import { Button, Spinner } from '../../components/ui';
import { DocumentHeader } from '../cadre/reports/DocumentHeader';
import { useDirectorName } from '../cadre/reports/AcademyReports';
import { buildNoShowIndex, buildTeachingIndex, CERT_CYCLE_YEARS, lastFirstKey, listedCredits, renewalStatus, renewedExpiration } from './certRenewal';

const usDate = (d: string) => { const [y, m, day] = d.split('-').map(Number); return `${m}/${day}/${y}`; };
const ROLE_WORD: Record<string, string> = { lead: 'Lead', assistant: 'Assistant', safety_officer: 'Safety officer' };

export function CertRecordsPrintPage() {
  const { uid = '' } = useParams();
  const [now] = useState(() => new Date());
  const settings = useGlobalSettings();
  const directorName = useDirectorName();
  const { data: member, loading } = useDoc<UserDoc>(uid ? `users/${uid}` : null);
  const expYear = member?.instructorCertExpires?.toDate().getFullYear() ?? null;
  const from = useMemo(() => (expYear ? Timestamp.fromDate(march31(expYear - CERT_CYCLE_YEARS)) : null), [expYear]);
  const { data: sessions, loading: sLoading } = useCollection<SessionDoc>(
    from ? 'sessions' : null,
    from ? [where('start', '>=', from), where('start', '<=', Timestamp.fromDate(now))] : [],
    [expYear]
  );
  const { data: academies } = useCollection<AcademyDoc>('academies');
  const status = useMemo(() => (member ? renewalStatus(member, buildTeachingIndex(sessions, now), uid, now) : null), [member, sessions, uid, now]);

  const noShows = buildNoShowIndex(sessions).get(uid) ?? [];
  if (loading || sLoading) return <div className="flex h-screen items-center justify-center"><Spinner className="text-bifrost-400" /></div>;
  if (!member || !status) return <p className="p-8 text-sm text-slate-500">Member not found.</p>;

  const cell = 'border border-black px-1.5 py-1 align-top';
  const lbl = 'text-[8px] font-bold uppercase text-black/70';
  const allDone = status.topics.length > 0 && status.missing === 0;

  return (
    <div>
      <div className="no-print sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-watch-100 bg-white px-4 py-2 text-sm">
        <Link to="/admin/roster" className="text-bifrost-700 hover:underline">← Roster & Certifications</Link>
        <span className="font-semibold">{member.displayName} — renewal record</span>
        <Button variant="primary" onClick={() => window.print()}>Print</Button>
      </div>
      <div className="p-4 print:p-0">
        <style>{'@page { margin: 0.4in; }'}</style>
        <div className="mx-auto max-w-[7.7in] bg-white text-black">
          <DocumentHeader settings={settings} documentTitle="Instructor Certification Renewal Record" />

          <table className="mt-3 w-full table-fixed border-collapse text-xs">
            <tbody>
              <tr>
                <td className={cell}><div className={lbl}>Instructor</div>{lastFirstKey(member)}</td>
                <td className={cell}><div className={lbl}>Agency / rank · Affiliation</div>{[member.agency, member.rank].filter(Boolean).join(' · ') || '—'}{member.affiliation ? ` · ${member.affiliation}` : ''}</td>
              </tr>
              <tr>
                <td className={cell}><div className={lbl}>Certification expires</div>{expYear ? `3/31/${expYear}` : 'Not on file'}</td>
                <td className={cell}><div className={lbl}>Classes counted (since previous expiration)</div>{status.window ? `${usDate(status.window.from)} – ${usDate(status.window.to)}` : '—'}</td>
              </tr>
            </tbody>
          </table>

          <div className="mt-3 text-[10px] font-bold uppercase">Classes taught, by certification</div>
          <p className="text-[9px] text-black/70">
            Signed attendance rosters are kept in the class files; find each one by class, date, and course. High-liability classes are listed under their own certification; they also satisfy General Instructor.
          </p>
          <table className="mt-1 w-full table-fixed border-collapse text-[10px]">
            <colgroup><col className="w-[12%]" /><col className="w-[11%]" /><col className="w-[31%]" /><col className="w-[11%]" /><col className="w-[17%]" /><col className="w-[18%]" /></colgroup>
            <thead>
              <tr className="bg-slate-100">
                {['Date', 'Time', 'Course', 'Class', 'Course seq. #', 'Taught as'].map((h) => <th key={h} className={`${cell} text-left`}>{h}</th>)}
              </tr>
            </thead>
            {status.topics.map((t) => (
              <tbody key={t.key}>
                <tr>
                  <td colSpan={6} className={`${cell} bg-slate-50 font-bold`}>
                    {QUALIFICATION_LABELS[t.key]} — {t.taught ? 'Met' : t.onFile ? 'Met (roster on file)' : 'NOT MET'}
                  </td>
                </tr>
                {listedCredits(t).map((c) => {
                  const a = academies.find((x) => x.id === c.academyId);
                  return (
                    <tr key={`${c.date}-${c.academyId}-${c.courseName}`}>
                      <td className={`${cell} tabular-nums`}>{usDate(c.date)}</td>
                      <td className={`${cell} tabular-nums`}>{c.startTime}–{c.endTime}</td>
                      <td className={cell}>{c.courseName}</td>
                      <td className={cell}>{a?.shortName || a?.name || '—'}</td>
                      <td className={`${cell} tabular-nums`}>{a?.sequenceNo || '—'}</td>
                      <td className={cell}>{ROLE_WORD[c.role] ?? c.role}</td>
                    </tr>
                  );
                })}
                {listedCredits(t).length === 0 && (
                  <tr>
                    <td colSpan={6} className={`${cell} italic`}>
                      {t.key === 'general' && t.taught ? 'No General Instructor rosters available — met through the high-liability classes listed.'
                        : t.onFile ? `Roster on file outside Heimdall${t.onFile.note ? `: ${t.onFile.note}` : ''} (marked by ${t.onFile.byName})`
                        : t.key === 'general' ? 'No General Instructor rosters available.' : 'No class taught in Heimdall this cycle.'}
                    </td>
                  </tr>
                )}
              </tbody>
            ))}
            {status.topics.length === 0 && (
              <tbody><tr><td colSpan={6} className={`${cell} italic`}>No verified instructor certifications.</td></tr></tbody>
            )}
          </table>

          {noShows.length > 0 && (
            <p className="mt-2 text-[10px]"><span className="font-bold">No-shows recorded this cycle:</span>{' '}
              {noShows.map((n) => `${usDate(n.date)} ${n.courseName}`).join('; ')}</p>
          )}
          <div className="mt-4 space-y-1.5 text-xs">
            <p>☐ Teaching roster on file for each certification above.</p>
            <p>☐ Roster from a class attended as a student is on file.</p>
            <p>☐ Records verified in the state training records system.</p>
          </div>

          <div className="mt-5 rounded border border-black p-3 text-xs">
            <div className="font-bold uppercase">Director approval</div>
            <p className="mt-1">
              {allDone
                ? 'I have reviewed the records above and approve renewal of this instructor certification'
                : 'I have reviewed the records above and the supporting records on file, and approve renewal of this instructor certification'}
              {expYear ? ` through 3/31/${renewedExpiration(expYear).getFullYear()}.` : '.'}
            </p>
            <div className="mt-8 grid grid-cols-[2fr_2fr_1fr] gap-6">
              <div className="border-t border-black pt-1">Signature</div>
              <div className="border-t border-black pt-1">{directorName ? `${directorName}, Director` : 'Printed name, Director'}</div>
              <div className="border-t border-black pt-1">Date</div>
            </div>
          </div>
          <p className="mt-2 text-right text-[8px] text-black/60">Prepared {now.toLocaleDateString()} from HEIMDALL teaching records.</p>
        </div>
      </div>
    </div>
  );
}
