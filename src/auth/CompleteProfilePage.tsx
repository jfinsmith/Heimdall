/**
 * First-time profile completion: name, rank, agency, phone, and requested
 * qualifications (which start unverified — a supervisor must verify before
 * they unlock restricted slots).
 */
import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { useOrg } from '../lib/useOrg';
import { useAuth } from './AuthContext';
import { WordmarkHorizontal } from '../brand/Logo';
import type { Qualification, QualificationKey } from '../types';
import { QUALIFICATION_LABELS, isInstructorQual } from '../types';
import { march31, tsFromDate } from '../lib/time';
import { formatPhone, splitDisplayName } from '../lib/format';
import { Button, Field, Input } from '../components/ui';
import { friendlyError } from '../lib/callableError';

export function CompleteProfilePage() {
  const { firebaseUser, profile, signOut } = useAuth();
  const navigate = useNavigate();
  // Split name (ATMS verification fields); legacy docs seed from a heuristic
  // split of the display name. Saving recomposes displayName so it never drifts.
  const nameSeed = splitDisplayName(profile?.displayName ?? '');
  const [firstName, setFirstName] = useState(profile?.firstName ?? nameSeed.firstName);
  const [lastName, setLastName] = useState(profile?.lastName ?? nameSeed.lastName);
  const [rank, setRank] = useState(profile?.rank ?? '');
  const [agency, setAgency] = useState(profile?.agency ?? '');
  const [phone, setPhone] = useState(profile?.phone ?? '');
  // Default the agency to the user's organization (overridable — an instructor
  // from a different employing agency can change it). Only fills an empty field.
  const { data: org } = useOrg();
  useEffect(() => {
    if (org?.legalName && !profile?.agency) setAgency((a) => a || org.legalName);
  }, [org?.legalName, profile?.agency]);
  const [claimed, setClaimed] = useState<Record<string, boolean>>(
    () => Object.fromEntries((profile?.qualifications ?? []).map((q) => [q.key, true]))
  );
  const [certYear, setCertYear] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!firebaseUser) return null;

  function toggle(key: QualificationKey) {
    setClaimed((c) => ({ ...c, [key]: !c[key] }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    // `required` accepts a field of only spaces — and a blank rank would save,
    // then bounce straight back here through the RequireAuth gate with no message.
    if (!firstName.trim() || !lastName.trim() || !rank.trim() || !agency.trim() || phone.replace(/\D/g, '').length < 10) {
      return setError('First name, last name, rank, agency, and a 10-digit phone number are required.');
    }
    setBusy(true);
    try {
      // Keep an existing entry as-is (a legacy member re-doing onboarding must
      // not have staff-verified quals knocked back to "pending"); new claims
      // start unverified.
      const existing = profile?.qualifications ?? [];
      const qualifications: Qualification[] = (Object.keys(QUALIFICATION_LABELS) as QualificationKey[])
        .filter((k) => claimed[k])
        .map((k) => existing.find((q) => q.key === k) ?? { key: k, label: QUALIFICATION_LABELS[k], verified: false });
      const y = parseInt(certYear, 10);
      const certExpires = y >= 2000 && y <= 2100 ? { instructorCertExpires: tsFromDate(march31(y)) } : {};
      await updateDoc(doc(db, 'users', firebaseUser!.uid), {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        displayName: `${firstName.trim()} ${lastName.trim()}`,
        rank: rank.trim(),
        agency: agency.trim(),
        phone: formatPhone(phone),
        qualifications,
        ...certExpires,
        updatedAt: serverTimestamp(),
      });
      navigate('/');
    } catch (err) {
      setError(friendlyError(err, 'Could not save your profile. Try again.'));
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl px-4 py-10">
      <WordmarkHorizontal size={32} className="mb-8 text-watch-900 [&>svg]:text-bifrost-500" />
      <h1 className="text-xl font-bold text-watch-900">Complete your profile</h1>
      <p className="mb-6 text-sm text-slate-500">
        Requested qualifications must be verified by a coordinator before you can fill restricted slots.
      </p>
      {error && <div className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</div>}
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="First name">
            <Input value={firstName} onChange={(e) => setFirstName(e.target.value)} required autoComplete="given-name" />
          </Field>
          <Field label="Last name">
            <Input value={lastName} onChange={(e) => setLastName(e.target.value)} required autoComplete="family-name" />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Rank" hint='e.g. "Deputy", "Sergeant"'>
            <Input value={rank} onChange={(e) => setRank(e.target.value)} required />
          </Field>
          <Field label="Phone">
            <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} onBlur={() => setPhone(formatPhone(phone))} required pattern="(?:\D*\d){10,}\D*" title="A 10-digit phone number" />
          </Field>
        </div>
        <Field label="Agency" hint="Defaults to your organization — change it if your employing agency differs">
          <Input value={agency} onChange={(e) => setAgency(e.target.value)} required />
        </Field>

        <div className="rounded-md border border-watch-100 bg-watch-50 px-3 py-3">
          <div className="text-sm font-medium text-watch-800">Your qualifications</div>
          <p className="mt-0.5 mb-2 text-xs text-slate-500">
            Check the instructor qualifications you hold — a coordinator will verify them before they unlock
            restricted slots. <strong>Role Player</strong> needs no date, but is also verified before you’re
            added to role-player call-outs. You can change these any time on your Profile.
          </p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {/* First Aid / CPR is claimed from the Profile page instead — its
                claim flow requires the CPR card date + photo, which this quick
                onboarding checklist can't collect. */}
            {(Object.keys(QUALIFICATION_LABELS) as QualificationKey[]).filter((k) => k !== 'first_aid').map((key) => (
              <label key={key} className="flex items-center gap-2 text-sm text-watch-800">
                <input type="checkbox" checked={!!claimed[key]} onChange={() => toggle(key)} />
                {QUALIFICATION_LABELS[key]}
                {!isInstructorQual(key) && <span className="text-xs text-slate-400">(no date)</span>}
              </label>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-slate-500">
            Hold <strong>First Aid / CPR Instructor</strong>? Claim it from your Profile afterward — it asks for your
            CPR card&apos;s expiration date and a photo of the card.
          </p>
          <label className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
            FDLE instructor cert expiration year (3/31 of that year) — optional
            <Input
              type="number"
              min={2000}
              max={2100}
              placeholder="2027"
              value={certYear}
              onChange={(e) => setCertYear(e.target.value)}
              style={{ width: '6rem' }}
            />
          </label>
        </div>

        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save profile'}
        </Button>
      </form>
      <div className="mt-6 text-xs text-watch-600">
        <button type="button" className="hover:underline" onClick={() => signOut()}>Sign out</button>
      </div>
    </div>
  );
}
