/**
 * Admin — Roster & Certifications: the instructor certification RENEWAL desk.
 *
 * FDLE instructor certs share one expiration (3/31, every four years). To renew,
 * a member needs a roster from a class they taught for EACH topic they are
 * certified in, taught since their previous expiration (plus a roster from a
 * class they attended as a student, which Heimdall can't see). Each
 * certification shows as a pill: green when Heimdall shows them teaching it this
 * cycle (or staff marked a roster on file), red when not. The rosters print from
 * here, renewal moves the expiration four years out (with an override for
 * records kept outside Heimdall), and members can be suspended from here.
 * Logic: ./certRenewal.ts.
 */
import React, { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { deleteField, doc, FieldPath, limit, serverTimestamp, Timestamp, updateDoc, where, writeBatch } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../../lib/firebase';
import { useCollection, type WithId } from '../../lib/firestore';
import { useAuth } from '../../auth/AuthContext';
import { useRoleLabels } from '../../app/providers';
import { mayActOn } from '../../lib/rbac';
import type { AcademyDoc, QualificationKey, SessionDoc, UserDoc } from '../../types';
import { QUALIFICATION_LABELS } from '../../types';
import { march31, tsFromDate } from '../../lib/time';
import { Badge, Button, Field, Input, PageHeader, TextArea } from '../../components/ui';
import { Modal } from '../../components/Modal';
import { logAudit } from '../sessions/audit';
import { formatPhone } from '../../lib/format';
import { friendlyError } from '../../lib/callableError';
import {
  buildTeachingIndex, CERT_CYCLE_YEARS, currentRenewalYear, lastFirstKey, renewalStatus, renewedExpiration,
  type RenewalStatus, type TopicStatus,
} from './certRenewal';

const setUserSuspension = httpsCallable<{ uid: string; suspended: boolean; reason?: string }, { ok: boolean }>(
  functions,
  'setUserSuspension'
);

const shortQual = (key: QualificationKey) => QUALIFICATION_LABELS[key].replace(/ Instructor$/, '').replace(' / CMS', '');
/** yyyy-mm-dd → 3/31/2023 */
const usDate = (d: string) => { const [y, m, day] = d.split('-').map(Number); return `${m}/${day}/${y}`; };
const ROLE_WORD: Record<string, string> = { lead: 'Lead', assistant: 'Assistant', safety_officer: 'Safety officer' };

type View = 'season' | 'ready' | 'needs' | 'expired' | 'none' | 'all';
type Row = WithId<UserDoc> & { status_: RenewalStatus; sortKey: string };

export function RosterPage() {
  const { firebaseUser, profile, role: myRole, platformOwner } = useAuth();
  const roleLabels = useRoleLabels();
  const [now] = useState(() => new Date());
  const season = currentRenewalYear(now);
  const { data: users, loading: usersLoading } = useCollection<UserDoc>('users', [limit(2000)]);

  // Teaching history: every class day from the earliest open cycle up to today.
  const earliestYear = useMemo(() => {
    const years = users.map((u) => u.instructorCertExpires?.toDate().getFullYear()).filter((y): y is number => !!y);
    return (years.length ? Math.min(...years) : season) - CERT_CYCLE_YEARS;
  }, [users, season]);
  const historyFrom = useMemo(() => Timestamp.fromDate(march31(earliestYear)), [earliestYear]);
  const historyTo = useMemo(() => Timestamp.fromDate(now), [now]);
  const { data: sessions, loading: sLoading, error: sError } = useCollection<SessionDoc>(
    'sessions',
    [where('start', '>=', historyFrom), where('start', '<=', historyTo)],
    [earliestYear]
  );
  const { data: academies } = useCollection<AcademyDoc>('academies');
  const classNames = useMemo(() => new Map(academies.map((a) => [a.id, a] as const)), [academies]);
  const historyStart = useMemo(
    () => sessions.reduce<Date | null>((min, s) => (!min || s.start.toDate() < min ? s.start.toDate() : min), null),
    [sessions]
  );
  const index = useMemo(() => buildTeachingIndex(sessions, now), [sessions, now]);

  const rows: Row[] = useMemo(
    () =>
      users
        // Read-only Viewer accounts hold no certifications — Users & Roles lists them.
        .filter((u) => u.role !== 'viewer')
        .map((u) => ({ ...u, status_: renewalStatus(u, index, u.id, now), sortKey: lastFirstKey(u) }))
        .sort((a, b) => a.sortKey.localeCompare(b.sortKey, undefined, { sensitivity: 'base' })),
    [users, index, now]
  );
  const instructors = rows.filter((r) => r.status_.topics.length > 0 || r.instructorCertExpires);
  const inSeason = (r: Row) => r.status_.expYear === season;
  const counts = {
    season: instructors.filter(inSeason).length,
    ready: instructors.filter((r) => inSeason(r) && r.status_.state === 'ready').length,
    needs: instructors.filter((r) => inSeason(r) && r.status_.state === 'needs_teaching').length,
    expired: instructors.filter((r) => r.instructorCertExpires && r.instructorCertExpires.toDate() < now).length,
    none: instructors.filter((r) => r.status_.state === 'none').length,
    all: rows.length,
  };

  const [view, setView] = useState<View>('season');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [renewTarget, setRenewTarget] = useState<Row | null>(null);
  const [onFileTarget, setOnFileTarget] = useState<{ row: Row; topic: TopicStatus } | null>(null);
  const [suspendTargets, setSuspendTargets] = useState<WithId<UserDoc>[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (needle && !`${r.displayName} ${r.email} ${r.agency ?? ''} ${r.rank ?? ''}`.toLowerCase().includes(needle)) return false;
      switch (view) {
        case 'season': return inSeason(r);
        case 'ready': return inSeason(r) && r.status_.state === 'ready';
        case 'needs': return inSeason(r) && r.status_.state === 'needs_teaching';
        case 'expired': return !!r.instructorCertExpires && r.instructorCertExpires.toDate() < now;
        case 'none': return r.status_.state === 'none' && r.status_.topics.length > 0;
        default: return true;
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, view, search, season, now]);

  /** Suspend/lift: the server's rank ladder, mirrored. */
  const canSuspend = (u: WithId<UserDoc>) =>
    u.id !== firebaseUser?.uid && (platformOwner || (u.platformOwner !== true && mayActOn(myRole, u.role)));

  async function liftSuspension(u: WithId<UserDoc>) {
    if (!window.confirm(`Lift the suspension on ${u.displayName}? They can sign in again right away and are emailed that they were reinstated.`)) return;
    setBusy(true);
    try {
      await setUserSuspension({ uid: u.id, suspended: false });
      setNotice(`${u.displayName} is reinstated.`);
    } catch (err) {
      setNotice(`Could not lift the suspension: ${friendlyError(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function clearOnFile(row: Row, key: QualificationKey) {
    if (!row.status_.expYear || !window.confirm(`Remove the "roster on file" mark for ${shortQual(key)}?`)) return;
    try {
      await updateDoc(doc(db, 'users', row.id), new FieldPath('certRecordsOnFile', String(row.status_.expYear), key), deleteField(), 'updatedAt', serverTimestamp());
      await logAudit(firebaseUser!.uid, 'qualification.records_on_file_removed', 'user', row.id, `${row.displayName}: ${shortQual(key)} roster no longer marked on file`);
    } catch (err) {
      setNotice(`Could not update: ${friendlyError(err)}`);
    }
  }

  /** Bulk renewal renews only members whose records are complete. */
  async function renewSelectedReady() {
    const picked = rows.filter((r) => selected.has(r.id));
    const ready = picked.filter((r) => r.status_.state === 'ready' && r.status_.expYear);
    const skipped = picked.length - ready.length;
    if (ready.length === 0) {
      setNotice('None of the selected members have complete teaching records. Renew them one at a time to use the override.');
      return;
    }
    const msg = `Renew ${ready.length} member${ready.length === 1 ? '' : 's'} with complete teaching records, four years out?` +
      (skipped ? `\n\n${skipped} selected member${skipped === 1 ? ' is' : 's are'} not complete and will be skipped.` : '') +
      '\n\nOnly continue if you also have a roster from a class each of them attended as a student.';
    if (!window.confirm(msg)) return;
    setBusy(true);
    try {
      const batch = writeBatch(db);
      for (const r of ready) batch.update(doc(db, 'users', r.id), { instructorCertExpires: tsFromDate(renewedExpiration(r.status_.expYear!)), updatedAt: serverTimestamp() });
      await batch.commit();
      await logAudit(firebaseUser!.uid, 'qualification.renew_bulk', 'user', 'multiple',
        `Renewed ${ready.length} instructor certification(s) +${CERT_CYCLE_YEARS} yrs (records complete): ${ready.map((r) => r.displayName).join(', ')}`);
      setNotice(`Renewed ${ready.length} member${ready.length === 1 ? '' : 's'}.${skipped ? ` ${skipped} skipped: records not complete.` : ''}`);
      setSelected(new Set());
    } catch (err) {
      setNotice(`Renewal failed: ${friendlyError(err)} Nothing was changed.`);
    } finally {
      setBusy(false);
    }
  }

  const tile = (v: View, label: string, n: number, tone: string) => (
    <button
      type="button"
      onClick={() => { setView(v); setSelected(new Set()); }}
      aria-pressed={view === v}
      className={`rounded-lg border px-4 py-3 text-left transition ${view === v ? 'border-bifrost-400 bg-bifrost-50 ring-2 ring-bifrost-200' : 'border-watch-100 bg-white hover:border-watch-300'}`}
    >
      <div className={`text-2xl font-bold ${tone}`}>{n}</div>
      <div className="text-xs font-medium text-slate-600">{label}</div>
    </button>
  );
  const allShownSelected = shown.length > 0 && shown.every((r) => selected.has(r.id));

  return (
    <div>
      <PageHeader kicker="Admin" title="Roster & Certifications" />
      <div className="-mt-2 mb-4 max-w-4xl space-y-1 text-sm text-slate-600">
        <p>
          FDLE instructor certifications expire together on 3/31, every {CERT_CYCLE_YEARS} years. To renew, a member needs a roster
          from a class they <strong>taught</strong> for each topic they are certified in, plus a roster from a class they
          <strong> attended as a student</strong>.
        </p>
        <p className="flex flex-wrap items-center gap-2 text-xs">
          <Pill tone="green">Taught</Pill> taught in Heimdall since their last renewal
          <Pill tone="green" onFile>On file</Pill> roster kept outside Heimdall
          <Pill tone="red">Needed</Pill> no class taught yet this cycle
          <Pill tone="slate">Pending</Pill> claimed, not verified (not required)
        </p>
      </div>

      {sError && <div className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">Couldn’t load teaching history — pills may show red incorrectly. Reload the page.</div>}
      {historyStart && (
        <p className="mb-4 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
          Heimdall&apos;s teaching history starts {historyStart.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}.
          For classes taught before that, mark the roster <strong>on file</strong> from the member&apos;s records, or use <strong>Renew anyway</strong>.
        </p>
      )}
      {notice && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md bg-bifrost-50 px-3 py-2 text-sm text-bifrost-900" role="status">
          <span>{notice}</span>
          <button className="text-bifrost-700 hover:underline" onClick={() => setNotice(null)}>Dismiss</button>
        </div>
      )}

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {tile('season', `Expire 3/31/${season}`, counts.season, 'text-watch-900')}
        {tile('ready', 'Ready to renew', counts.ready, 'text-green-700')}
        {tile('needs', 'Still need rosters', counts.needs, 'text-red-700')}
        {tile('expired', 'Already expired', counts.expired, 'text-red-700')}
        {tile('none', 'No expiration on file', counts.none, 'text-amber-700')}
        {tile('all', 'All members', counts.all, 'text-slate-600')}
      </div>

      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Field label="Search" className="w-72">
          <Input placeholder="Name, email, agency…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </Field>
        <span className="pb-2 text-sm text-slate-400">{shown.length} shown · sorted by last name</span>
      </div>

      {selected.size > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-bifrost-200 bg-bifrost-50 px-3 py-2 text-sm">
          <span className="font-medium text-watch-800">{selected.size} selected</span>
          <Button variant="secondary" disabled={busy} onClick={renewSelectedReady}>Renew those ready</Button>
          <Button variant="ghost" className="text-amber-700" disabled={busy}
            onClick={() => setSuspendTargets(rows.filter((r) => selected.has(r.id) && r.status === 'active' && canSuspend(r)))}>
            Suspend selected…
          </Button>
          <button className="text-slate-500 hover:underline" onClick={() => setSelected(new Set())}>Clear</button>
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-watch-100 bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-watch-50 text-xs uppercase tracking-wider text-watch-600">
            <tr>
              <th className="px-3 py-3">
                <input type="checkbox" checked={allShownSelected} aria-label="Select all shown"
                  onChange={() => setSelected(allShownSelected ? new Set() : new Set(shown.map((r) => r.id)))} />
              </th>
              <th className="px-3 py-3">Member</th>
              <th className="px-3 py-3">Expires</th>
              <th className="px-3 py-3">Certifications</th>
              <th className="px-3 py-3">Renewal</th>
              <th className="px-3 py-3">CPR card</th>
              <th className="px-3 py-3">Account</th>
              <th className="px-3 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-watch-50">
            {(usersLoading || sLoading) && shown.length === 0 && (
              <tr><td colSpan={8} className="px-3 py-10 text-center text-slate-400">Loading members and teaching history…</td></tr>
            )}
            {shown.map((r) => {
              const st = r.status_;
              const expired = !!r.instructorCertExpires && r.instructorCertExpires.toDate() < now;
              const isOpen = open === r.id;
              return (
                <Fragment key={r.id}>
                  <tr className={selected.has(r.id) ? 'bg-bifrost-50/40' : isOpen ? 'bg-watch-50/60' : 'hover:bg-watch-50/50'}>
                    <td className="px-3 py-3 align-top">
                      <input type="checkbox" checked={selected.has(r.id)} aria-label={`Select ${r.displayName}`}
                        onChange={() => setSelected((p) => { const n = new Set(p); n.has(r.id) ? n.delete(r.id) : n.add(r.id); return n; })} />
                    </td>
                    <td className="px-3 py-3 align-top">
                      <button type="button" className="text-left" onClick={() => setOpen(isOpen ? null : r.id)} aria-expanded={isOpen}>
                        <div className="font-medium text-watch-900 hover:underline">{r.sortKey}</div>
                        <div className="text-xs text-slate-500">{[r.rank, r.agency, roleLabels[r.role]].filter(Boolean).join(' · ')}</div>
                      </button>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 align-top">
                      {st.expYear ? (
                        <span className={expired ? 'font-semibold text-red-700' : st.expYear === season ? 'font-semibold text-amber-700' : 'text-slate-600'}>
                          3/31/{st.expYear}{expired ? ' · expired' : ''}
                        </span>
                      ) : <span className="text-amber-700">not on file</span>}
                    </td>
                    <td className="px-3 py-3 align-top">
                      <div className="flex flex-wrap gap-1">
                        {st.topics.map((t) => (
                          <Pill key={t.key} tone={t.done ? 'green' : 'red'} onFile={!t.taught && !!t.onFile}
                            title={t.taught ? `Last taught ${usDate(t.credits[0].date)}: ${t.credits[0].courseName}` : t.onFile ? `Roster on file (marked by ${t.onFile.byName})` : 'No class taught this cycle'}>
                            {shortQual(t.key)}
                          </Pill>
                        ))}
                        {st.unverified.map((k) => <Pill key={k} tone="slate" title="Claimed, not verified">{shortQual(k)}</Pill>)}
                        {st.topics.length + st.unverified.length === 0 && <span className="text-xs text-slate-400">none</span>}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 align-top">
                      {st.state === 'ready' ? <Badge tone="green">✓ Ready</Badge>
                        : st.state === 'needs_teaching' ? <span className="text-sm text-red-700">{st.topics.length - st.missing} of {st.topics.length} done</span>
                        : st.state === 'none' ? <span className="text-xs text-amber-700">add an expiration</span>
                        : <span className="text-xs text-slate-400">—</span>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 align-top text-xs"><CprCell u={r} now={now} /></td>
                    <td className="px-3 py-3 align-top">
                      <Badge tone={r.status === 'active' ? 'green' : r.status === 'suspended' ? 'red' : 'slate'}>{r.status}</Badge>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right align-top">
                      <Button variant="ghost" onClick={() => setOpen(isOpen ? null : r.id)}>{isOpen ? 'Hide' : 'Records'}</Button>
                      {st.expYear && (
                        <Button variant={st.state === 'ready' ? 'secondary' : 'ghost'} disabled={busy} onClick={() => setRenewTarget(r)}>Renew…</Button>
                      )}
                      {r.status === 'suspended' && canSuspend(r) ? (
                        <Button variant="ghost" disabled={busy} onClick={() => liftSuspension(r)}>Lift suspension</Button>
                      ) : r.status === 'active' && canSuspend(r) ? (
                        <Button variant="ghost" className="text-amber-700" disabled={busy} onClick={() => setSuspendTargets([r])}>Suspend…</Button>
                      ) : null}
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="bg-watch-50/60">
                      <td />
                      <td colSpan={7} className="px-3 pb-4 pt-1">
                        <RecordsPanel row={r} classNames={classNames}
                          onMarkOnFile={(topic) => setOnFileTarget({ row: r, topic })}
                          onClearOnFile={(key) => clearOnFile(r, key)} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {!usersLoading && shown.length === 0 && (
              <tr><td colSpan={8} className="px-3 py-10 text-center text-slate-400">No members here.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {renewTarget && (
        <RenewModal row={renewTarget} actorUid={firebaseUser!.uid}
          onClose={() => setRenewTarget(null)}
          onDone={(msg) => { setRenewTarget(null); setNotice(msg); }} />
      )}
      {onFileTarget && (
        <OnFileModal target={onFileTarget} actorUid={firebaseUser!.uid} actorName={profile?.displayName ?? ''}
          onClose={() => setOnFileTarget(null)} />
      )}
      {suspendTargets && (
        <SuspendModal users={suspendTargets}
          onClose={() => setSuspendTargets(null)}
          onDone={(n) => { setSuspendTargets(null); setSelected(new Set()); setNotice(`Suspended ${n} member${n === 1 ? '' : 's'}.`); }} />
      )}
    </div>
  );
}

function Pill({ tone, onFile, title, children }: { tone: 'green' | 'red' | 'slate'; onFile?: boolean; title?: string; children: React.ReactNode }) {
  const tones = {
    green: onFile ? 'border-green-500 bg-white text-green-800' : 'border-green-600 bg-green-600 text-white',
    red: 'border-red-600 bg-red-600 text-white',
    slate: 'border-slate-300 bg-slate-100 text-slate-500',
  };
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${tones[tone]}`}>
      {tone === 'green' ? (onFile ? '📎' : '✓') : tone === 'red' ? '✗' : '⏳'} {children}
    </span>
  );
}

function CprCell({ u, now }: { u: WithId<UserDoc>; now: Date }) {
  if (!u.qualifications.some((q) => q.key === 'first_aid')) return <span className="text-slate-400">—</span>;
  if (!u.cprInstructorExpires) return <span className="font-medium text-amber-700">not set</span>;
  const d = u.cprInstructorExpires.toDate();
  const soon = d.getTime() - now.getTime() < 90 * 864e5;
  return <span className={d < now ? 'font-medium text-red-700' : soon ? 'font-medium text-amber-700' : 'text-slate-600'}>{d.toLocaleDateString()}{d < now ? ' · expired' : soon ? ' · soon' : ''}</span>;
}

/** The expanded row: every topic and the classes that satisfy it, with what
 *  staff need to pull the signed paper roster from the files. */
function RecordsPanel({
  row, classNames, onMarkOnFile, onClearOnFile,
}: {
  row: Row;
  classNames: Map<string, WithId<AcademyDoc>>;
  onMarkOnFile: (t: TopicStatus) => void;
  onClearOnFile: (k: QualificationKey) => void;
}) {
  const st = row.status_;
  const th = 'px-2 py-1.5 text-left font-semibold';
  return (
    <div className="space-y-3 rounded-lg border border-watch-100 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3 text-xs text-slate-600">
        <div>
          {row.email}{row.phone ? ` · ${formatPhone(row.phone)}` : ''}
          {st.window && <div className="mt-0.5">Counting classes taught after <strong>{usDate(st.window.from)}</strong> (their previous expiration). Pull the signed roster for each class below from the class files.</div>}
        </div>
        {st.expYear && (
          <Link to={`/admin/cert-records/${row.id}`} target="_blank" rel="noopener" className="rounded-md border border-bifrost-300 px-3 py-1.5 text-sm font-medium text-bifrost-800 hover:bg-bifrost-50">
            Print renewal packet
          </Link>
        )}
      </div>
      {st.topics.length === 0 ? (
        <p className="text-sm text-slate-500">No verified instructor certifications.</p>
      ) : (
        <table className="w-full table-fixed text-xs">
          <colgroup>
            <col className="w-[13%]" /><col className="w-[11%]" /><col className="w-[30%]" /><col className="w-[12%]" /><col className="w-[16%]" /><col className="w-[18%]" />
          </colgroup>
          <thead className="border-b border-watch-100 text-[11px] uppercase tracking-wider text-watch-600">
            <tr><th className={th}>Date</th><th className={th}>Time</th><th className={th}>Course</th><th className={th}>Class</th><th className={th}>Course seq. #</th><th className={th}>Taught as</th></tr>
          </thead>
          {st.topics.map((t) => (
            <tbody key={t.key} className="border-b border-watch-50">
              <tr className="bg-watch-50/70">
                <td colSpan={6} className="px-2 py-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Pill tone={t.done ? 'green' : 'red'} onFile={!t.taught && !!t.onFile}>{QUALIFICATION_LABELS[t.key]}</Pill>
                      <span className="text-slate-500">
                        {t.taught ? `${t.credits.length} class day${t.credits.length === 1 ? '' : 's'} this cycle` : t.onFile ? 'Roster on file outside Heimdall' : 'No class taught this cycle'}
                      </span>
                    </div>
                    {st.expYear && (t.onFile
                      ? <button type="button" className="text-slate-500 hover:underline" onClick={() => onClearOnFile(t.key)}>Remove “on file”</button>
                      : !t.taught && <Button variant="ghost" onClick={() => onMarkOnFile(t)}>Mark roster on file…</Button>)}
                  </div>
                  {t.onFile && (
                    <div className="mt-1 text-slate-600">
                      📎 Marked by {t.onFile.byName}{t.onFile.at ? ` on ${t.onFile.at.toDate().toLocaleDateString()}` : ''}{t.onFile.note ? ` — ${t.onFile.note}` : ''}
                    </div>
                  )}
                </td>
              </tr>
              {t.credits.map((c) => {
                const a = classNames.get(c.academyId);
                return (
                  <tr key={`${c.date}-${c.academyId}-${c.courseName}`} className="align-top">
                    <td className="px-2 py-1 tabular-nums">{usDate(c.date)}</td>
                    <td className="px-2 py-1 tabular-nums">{c.startTime}–{c.endTime}</td>
                    <td className="truncate px-2 py-1" title={c.courseName}>{c.courseName}</td>
                    <td className="px-2 py-1">{a?.shortName || a?.name || '—'}</td>
                    <td className="truncate px-2 py-1 tabular-nums" title={a?.sequenceNo}>{a?.sequenceNo || '—'}</td>
                    <td className="px-2 py-1">
                      {ROLE_WORD[c.role] ?? c.role}
                      {c.viaTopic && <span className="text-slate-500"> · {shortQual(c.viaTopic)} class</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      )}
    </div>
  );
}

/** Move the expiration four years out. Not locked to complete records: an
 *  override with a reason covers rosters kept outside Heimdall. */
function RenewModal({ row, actorUid, onClose, onDone }: { row: Row; actorUid: string; onClose: () => void; onDone: (msg: string) => void }) {
  const st = row.status_;
  const complete = st.state === 'ready';
  const [studentRoster, setStudentRoster] = useState(false);
  const [override, setOverride] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextYear = renewedExpiration(st.expYear!).getFullYear();
  const canSubmit = studentRoster && (complete || (override && reason.trim().length > 0));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      await updateDoc(doc(db, 'users', row.id), { instructorCertExpires: tsFromDate(renewedExpiration(st.expYear!)), updatedAt: serverTimestamp() });
      const missing = st.topics.filter((t) => !t.done).map((t) => shortQual(t.key));
      await logAudit(actorUid, complete ? 'qualification.renew' : 'qualification.renew_override', 'user', row.id,
        `Renewed ${row.displayName}: 3/31/${st.expYear} → 3/31/${nextYear}` +
          (complete ? ' (teaching records complete)' : ` — OVERRIDE, missing ${missing.join(', ')}: ${reason.trim()}`));
      onDone(`${row.displayName} renewed through 3/31/${nextYear}.`);
    } catch (err) {
      setError(friendlyError(err, 'Could not renew.'));
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={busy ? () => {} : onClose} title={`Renew ${row.displayName}`}>
      <form onSubmit={submit} className="space-y-4 text-sm">
        {error && <div className="rounded-md bg-red-50 px-3 py-2 text-red-800" role="alert">{error}</div>}
        <p>Moves the expiration from <strong>3/31/{st.expYear}</strong> to <strong>3/31/{nextYear}</strong>.</p>
        <div>
          <div className="mb-1 font-medium text-watch-800">Taught a class in each topic</div>
          <ul className="space-y-1">
            {st.topics.map((t) => (
              <li key={t.key} className="flex items-center gap-2">
                <Pill tone={t.done ? 'green' : 'red'} onFile={!t.taught && !!t.onFile}>{shortQual(t.key)}</Pill>
                <span className="text-xs text-slate-500">
                  {t.taught ? `last taught ${usDate(t.credits[0].date)}` : t.onFile ? 'roster on file' : 'nothing on record'}
                </span>
              </li>
            ))}
          </ul>
        </div>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5" checked={studentRoster} onChange={(e) => setStudentRoster(e.target.checked)} />
          <span>I have a roster from a class they <strong>attended as a student</strong> this cycle.</span>
        </label>
        {!complete && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3">
            <p className="text-amber-900">
              {st.missing} topic{st.missing === 1 ? ' has' : 's have'} no class taught in Heimdall and no roster marked on file.
            </p>
            <label className="mt-2 flex items-start gap-2">
              <input type="checkbox" className="mt-0.5" checked={override} onChange={(e) => setOverride(e.target.checked)} />
              <span>Renew anyway — I have verified their records another way.</span>
            </label>
            {override && (
              <Field label="Reason (saved in the audit log)" className="mt-2">
                <TextArea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Paper rosters on file from LE 128 (2025)" autoFocus />
              </Field>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !canSubmit}>
            {busy ? 'Renewing…' : complete ? `Renew to 3/31/${nextYear}` : `Renew anyway to 3/31/${nextYear}`}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Record that a topic's teaching roster exists outside Heimdall, for this cycle. */
function OnFileModal({ target, actorUid, actorName, onClose }: { target: { row: Row; topic: TopicStatus }; actorUid: string; actorName: string; onClose: () => void }) {
  const { row, topic } = target;
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const value = { by: actorUid, byName: actorName, at: serverTimestamp(), ...(note.trim() ? { note: note.trim() } : {}) };
      await updateDoc(doc(db, 'users', row.id), new FieldPath('certRecordsOnFile', String(row.status_.expYear), topic.key), value, 'updatedAt', serverTimestamp());
      await logAudit(actorUid, 'qualification.records_on_file', 'user', row.id,
        `${row.displayName}: ${QUALIFICATION_LABELS[topic.key]} teaching roster marked on file${note.trim() ? ` — ${note.trim()}` : ''}`);
      onClose();
    } catch (err) {
      setError(friendlyError(err, 'Could not save.'));
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={busy ? () => {} : onClose} title={`${QUALIFICATION_LABELS[topic.key]} — roster on file`}>
      <form onSubmit={submit} className="space-y-4 text-sm">
        {error && <div className="rounded-md bg-red-50 px-3 py-2 text-red-800" role="alert">{error}</div>}
        <p>
          Use this when you have a roster showing <strong>{row.displayName}</strong> taught this topic this cycle, but the
          class isn&apos;t in Heimdall (a paper roster, or a class before Heimdall). The pill turns green with a 📎 until their next renewal.
        </p>
        <Field label="Note (optional)" hint="Where the roster is, or which class it was.">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Paper roster, LE 128 Firearms, May 2025" maxLength={200} autoFocus />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>{busy ? 'Saving…' : 'Mark on file'}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Suspend one or more members with a shared reason (each is emailed). */
function SuspendModal({ users, onClose, onDone }: { users: WithId<UserDoc>[]; onClose: () => void; onDone: (count: number) => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!reason.trim() || users.length === 0) return;
    setBusy(true);
    setError(null);
    let done = 0;
    try {
      for (const u of users) {
        await setUserSuspension({ uid: u.id, suspended: true, reason: reason.trim() });
        done++;
      }
      onDone(users.length);
    } catch (err) {
      setError(`${friendlyError(err, 'Could not suspend.')}${done ? ` ${done} of ${users.length} were suspended before this.` : ''}`);
      setBusy(false);
    }
  }

  const one = users.length === 1;
  return (
    <Modal open onClose={busy ? () => {} : onClose} title={one ? `Suspend ${users[0].displayName}` : `Suspend ${users.length} members`}>
      <form onSubmit={submit} className="space-y-4 text-sm">
        {users.length === 0 ? (
          <p className="text-slate-500">
            No one in the selection can be suspended (only active accounts, never yourself, and only ranks below your own).
          </p>
        ) : (
          <>
            <div className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
              {one ? 'They are' : 'Each is'} emailed the reason and blocked from signing in, including signing up to teach,
              until reinstated.{!one && <> Applies to: <strong>{users.map((u) => u.displayName).join(', ')}</strong>.</>}
            </div>
            {error && <div className="rounded-md bg-red-50 px-3 py-2 text-red-800" role="alert">{error}</div>}
            <Field label="Reason" hint="Shown to the member at sign-in and in the email.">
              <TextArea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} autoFocus required
                placeholder="e.g. Instructor certification expired 3/31 — renew to teach again." />
            </Field>
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          {users.length > 0 && (
            <Button type="submit" variant="danger" disabled={busy || !reason.trim()}>{busy ? 'Suspending…' : one ? 'Suspend' : `Suspend ${users.length}`}</Button>
          )}
        </div>
      </form>
    </Modal>
  );
}
