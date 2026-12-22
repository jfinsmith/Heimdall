/**
 * Gjallarhorn — event-driven Firestore triggers (§8).
 *
 *  - sign-up confirmation (email + .ics)
 *  - withdrawal / slot re-opened → coordinators
 *  - session fully staffed → coordinators
 *  - lead withdrawal < N days out → coordinators + command escalation
 *  - schedule change (time/room/cancel with sign-ups) → signed-up instructors
 *  - qualification verification & account approval → affected user
 *  - bulk message fan-out
 */
import {
  onDocumentCreated,
  onDocumentUpdated,
  onDocumentWritten,
} from 'firebase-functions/v2/firestore';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { logger } from 'firebase-functions/v2';
import {
  academyIsSilent,
  escalateToCommand,
  fanOut,
  getSettings,
  notify,
  notifyAdmins,
  notifyCoordinators,
  sessionDetails,
  sessionIcs,
} from './notify';
import { renderEmail, escapeHtml } from './templates';
import { fillConflictReason } from '../sessions/validation';
import { openSessionsLink } from './links';
import { enqueueScheduleChange } from './changeQueue';
import type { AssignmentDoc, SessionDoc, SignupDoc, UserDoc } from '../types';

const db = () => getFirestore();
const LEAD_ESCALATION_DAYS = 7; // lead withdrawal inside this window escalates to command

async function getSession(sessionId: string): Promise<SessionDoc | null> {
  const snap = await db().doc(`sessions/${sessionId}`).get();
  return snap.exists ? (snap.data() as SessionDoc) : null;
}

/**
 * The day already happened. Sessions are never auto-closed, so a past session
 * usually still reads 'open' / 'fully_staffed' — but its staffing is now the
 * as-taught record: coordinator corrections to it (PastSessionModal, past-day
 * edits, clean-up deletes) must not email "confirmed" / "removed" / "slot
 * re-opened" for a date that is over, and must never auto-promote a waitlister
 * into it. Mirrors the client's `concluded` gate and submitSignup's refusal.
 */
const hasConcluded = (s: SessionDoc): boolean => !!s.end && s.end.toMillis() <= Date.now();

/**
 * Stamp a reservation offer as delivered. UPDATE, not merge-set: if the builder
 * un-reserved the person between the event and this write (deleteDoc), a
 * merge-set would resurrect an org-less `{offerNotified:true}` stub signup.
 */
async function markOfferNotified(sessionId: string, uid: string): Promise<void> {
  try {
    await db().doc(`sessions/${sessionId}/signups/${uid}`).update({ offerNotified: true });
  } catch (e) {
    if ((e as { code?: number }).code !== 5) throw e; // NOT_FOUND — signup already removed
  }
}

/**
 * Promote the oldest waitlisted candidate into a freed slot. Runs on the Admin
 * SDK, which bypasses the client rules that (deliberately) forbid a user from
 * writing another user's signup/assignment — so promotion works no matter who
 * withdrew. Re-validates session status, slot capacity, and the candidate
 * inside the transaction. Returns true if someone was promoted; setting their
 * signup to 'confirmed' re-fires onSignupWritten, which emails them.
 */
async function promoteFromWaitlist(sessionId: string, slotId: string): Promise<boolean> {
  return db().runTransaction(async (tx) => {
    const sessionRef = db().doc(`sessions/${sessionId}`);
    const sessionSnap = await tx.get(sessionRef);
    if (!sessionSnap.exists) return false;
    const session = sessionSnap.data() as SessionDoc;
    if (session.status !== 'open' && session.status !== 'fully_staffed') return false; // closed session
    if (hasConcluded(session)) return false; // never credit someone with a day that is over
    const slot = session.roleSlots.find((s) => s.slotId === slotId);
    if (!slot || slot.filledBy.length >= slot.count) return false; // no room

    // Oldest waitlisted sign-up for this slot (Admin transactions may query).
    const waitlistSnap = await tx.get(
      db().collection(`sessions/${sessionId}/signups`).where('status', '==', 'waitlist').orderBy('signedUpAt')
    );
    // Promote the oldest waitlister who STILL passes the same gates as self-signup
    // (qualification, current FDLE instructor cert, no double-booking elsewhere) —
    // skip anyone who no longer qualifies; they remain on the waitlist. All reads
    // happen here, before any write below (transaction ordering).
    const waiters = waitlistSnap.docs
      .map((d) => d.data() as SignupDoc)
      .filter((w) => w.slotId === slotId && !slot.filledBy.includes(w.uid));
    let candidate: SignupDoc | null = null;
    for (const w of waiters) {
      const uSnap = await tx.get(db().doc(`users/${w.uid}`));
      if (!uSnap.exists) continue;
      const u = uSnap.data() as UserDoc;
      if (u.status !== 'active') continue;
      const reason = await fillConflictReason(tx, { uid: w.uid, user: u, slot, session, sessionId, orgId: session.orgId ?? '' });
      if (!reason) { candidate = w; break; }
    }
    if (!candidate) return false;

    const newSlots = session.roleSlots.map((s) =>
      s.slotId === slotId ? { ...s, filledBy: [...s.filledBy, candidate.uid] } : s
    );
    const full = newSlots.every((s) => s.filledBy.length >= s.count);

    tx.update(db().doc(`sessions/${sessionId}/signups/${candidate.uid}`), { status: 'confirmed' });
    tx.set(db().doc(`assignments/${sessionId}_${candidate.uid}`), {
      uid: candidate.uid,
      sessionId,
      // Stamp the tenant (Admin SDK bypasses the rule that would block an org-less
      // assignment) — otherwise the auto-promoted instructor's assignment is
      // org-less and silently filtered out of every schedule view. Guard every
      // optional (getFirestore runs WITHOUT ignoreUndefinedProperties): a single
      // undefined would crash the transaction and silently kill the promotion
      // AND the slot-reopened/lead-withdrawal alerts downstream.
      ...(session.orgId ? { orgId: session.orgId } : {}),
      academyId: session.academyId ?? '',
      role: candidate.role,
      courseName: session.courseName ?? '',
      location: session.location ?? '',
      room: session.room ?? '',
      start: session.start,
      end: session.end,
      status: 'confirmed',
      reminderSent: false,
      createdAt: FieldValue.serverTimestamp(),
    });
    tx.update(sessionRef, {
      roleSlots: newSlots,
      status: full ? 'fully_staffed' : 'open',
      updatedAt: FieldValue.serverTimestamp(),
      // This change belongs to the promoted instructor, not whoever edited the
      // session last — keeps the fully-staffed actor-exclusion accurate.
      updatedBy: candidate.uid,
    });
    return true;
  });
}

// ── Sign-up lifecycle ───────────────────────────────────────────────────────
export const onSignupWritten = onDocumentWritten('sessions/{sessionId}/signups/{uid}', async (event) => {
  const before = event.data?.before.exists ? (event.data.before.data() as SignupDoc) : null;
  const after = event.data?.after.exists ? (event.data.after.data() as SignupDoc) : null;
  const { sessionId, uid } = event.params;
  if (!after) {
    // DELETE = the builder un-reserved / removed this person. Tell them only
    // if they'd actually been told they were on it: a delivered reservation
    // offer or a real (non-quiet) confirmed assignment. Quiet placements and
    // never-sent offers stay silent; a session deleted outright (cascade) has
    // no doc to describe and is skipped — cancellation already covers
    // announced sessions.
    const told =
      !!before &&
      before.status === 'confirmed' &&
      before.quiet !== true &&
      (before.reservationState !== 'pending' || before.offerNotified === true);
    if (!told) return;
    const gone = await getSession(sessionId);
    if (!gone || gone.status === 'cancelled' || hasConcluded(gone)) return;
    if (await academyIsSilent(gone.academyId)) return; // template / archived — never announced
    const goneSettings = await getSettings(gone.orgId);
    const when = gone.start.toDate().toLocaleDateString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium' });
    const roleLabel = before!.role.replace('_', ' ');
    await notify({
      uid,
      dedupeKey: `${event.id}_removed`,
      type: 'assignment_removed',
      title: `Removed: ${gone.title || gone.courseName}`,
      body: `A coordinator removed you from the ${roleLabel} slot on ${when}. You're released from this assignment.`,
      link: '/my-schedule',
      emailContent: renderEmail({
        subject: `[HEIMDALL] Removed — ${gone.title || gone.courseName} (${when})`,
        heading: 'You were removed from a session',
        bodyHtml: `<p>${escapeHtml(before!.displayName)}, a coordinator removed you from the <strong>${escapeHtml(roleLabel)}</strong> slot on <strong>${escapeHtml(when)}</strong>. You're released from this assignment — no action needed.</p>${sessionDetails(gone).html}`,
        bodyText: `${before!.displayName}, a coordinator removed you from the ${roleLabel} slot on ${when}. You're released from this assignment — no action needed.\n\n${sessionDetails(gone).text}`,
        ctaLabel: 'View My Schedule',
        ctaUrl: 'https://heimdallscheduling.com/my-schedule',
        orgName: goneSettings?.orgName,
        logoUrl: goneSettings?.logoUrl,
      }),
    });
    return;
  }
  const session = await getSession(sessionId);
  if (!session) return;
  // Template + archived academies never notify anyone (and an abandoned
  // schedule's waitlist is not promoted either).
  if (await academyIsSilent(session.academyId)) return;
  const settings = await getSettings(session.orgId);

  const becameConfirmed = after.status === 'confirmed' && before?.status !== 'confirmed';
  // Only a CONFIRMED holder leaving vacates a slot. A waitlister leaving the
  // waitlist (the detail modal offers them the same Withdraw button) frees
  // nothing — alerting "slot re-opened" / escalating a "lead withdrawal" for
  // it would be false alarms.
  const becameWithdrawn = after.status === 'withdrawn' && before?.status === 'confirmed';

  // NOTHING about a sign-up is announced before the course is live: a session
  // still 'draft' (unpublished academy) or 'scheduled' (published, sign-ups not
  // yet opened) is invisible to instructors — an email now would link them to a
  // class they can't see. Reservation offers made in the builder pre-open are
  // HELD and sent as one batched email per person when the course opens
  // (onCoursePublished); everything else (My Schedule mirror once open,
  // reminders) is unaffected.
  // A CONCLUDED session is not live either (see hasConcluded): as-taught
  // corrections are silent and never trigger waitlist promotion.
  const sessionLive = (session.status === 'open' || session.status === 'fully_staffed') && !hasConcluded(session);

  // A coordinator RESERVATION is an offer, not a confirmation — the instructor
  // still has to accept it on My Schedule. Sending "Assignment confirmed" here
  // would contradict the pending-offer UI they're about to see.
  if (becameConfirmed && after.reservationState === 'pending') {
    if (!sessionLive) return; // held — the course-open batch sends this offer
    const details = sessionDetails(session);
    await notify({
      uid,
      dedupeKey: `${event.id}_reserved`,
      type: 'reservation_offer',
      title: `Reserved for you: ${session.title || session.courseName}`,
      body: `A coordinator reserved you as ${after.role.replace('_', ' ')} — confirm whether you're available on My Schedule.`,
      link: `/my-schedule`,
      emailContent: renderEmail({
        subject: `[HEIMDALL] Are you available? ${session.title || session.courseName}`,
        heading: 'A coordinator reserved you for a session',
        bodyHtml: `<p>${escapeHtml(after.displayName)}, you've been reserved as <strong>${escapeHtml(after.role.replace('_', ' '))}</strong>. Please open <strong>My Schedule</strong> and confirm whether you're available — "Not available" frees the slot.</p>${details.html}`,
        bodyText: `${after.displayName}, you've been reserved as ${after.role.replace('_', ' ')}. Open My Schedule and confirm whether you're available — "Not available" frees the slot.\n\n${details.text}`,
        ctaLabel: "I'm available / Not available",
        ctaUrl: 'https://heimdallscheduling.com/my-schedule',
        orgName: settings?.orgName,
        logoUrl: settings?.logoUrl,
      }),
      attachments: [{ filename: 'session.ics', content: sessionIcs(sessionId, session) }],
    });
    // Mark the offer as delivered so the course-open batch and the
    // schedule-change filter know this person has actually been told.
    await markOfferNotified(sessionId, uid);
  } else if (becameConfirmed && after.quiet !== true) {
    if (!sessionLive) return; // defensive: confirmations only make sense on a live course
    // 1) Confirmation to the instructor, with session details + .ics. QUIET
    // sign-ups (builder sync: coordinator-slot placements and self-reserves)
    // skip it — no one needs a confirmation of an assignment they made or
    // inherently already know about; My Schedule + reminders still work.
    const details = sessionDetails(session);
    await notify({
      uid,
      dedupeKey: `${event.id}_confirm`,
      type: 'signup_confirmed',
      title: `Confirmed: ${session.title || session.courseName}`,
      body: `You are confirmed as ${after.role.replace('_', ' ')}.`,
      link: `/my-schedule`,
      emailContent: renderEmail({
        subject: `[HEIMDALL] Confirmed — ${session.title || session.courseName}`,
        heading: 'Assignment confirmed',
        bodyHtml: `<p>${escapeHtml(after.displayName)}, you are confirmed as <strong>${escapeHtml(after.role.replace('_', ' '))}</strong>.</p>${details.html}`,
        bodyText: `${after.displayName}, you are confirmed as ${after.role.replace('_', ' ')}.\n\n${details.text}`,
        ctaLabel: 'View My Schedule',
        ctaUrl: 'https://heimdallscheduling.com/my-schedule',
        orgName: settings?.orgName,
        logoUrl: settings?.logoUrl,
      }),
      attachments: [{ filename: 'session.ics', content: sessionIcs(sessionId, session) }],
    });
  }

  if (becameWithdrawn && sessionLive) {
    // Auto-promote the next waitlisted candidate for the vacated slot (Admin
    // SDK — the client can't, by design). If the slot gets re-filled it isn't
    // really "re-opened", so skip the coordinator alert and lead escalation.
    const promoted = await promoteFromWaitlist(sessionId, after.slotId);
    if (!promoted) {
      // 2) Withdrawal / slot re-opened → coordinators
      // The withdrawn person is excluded — a coordinator who withdrew
      // themselves doesn't need to hear about their own withdrawal. A declined
      // reservation already tells the reserving coordinator directly
      // (withdrawSignup → reservation_declined); don't send them this too.
      const declinedOfferFrom = after.reservationState === 'pending' ? after.reservedBy : undefined;
      await notifyCoordinators(session.academyId, {
        dedupeKey: `${event.id}_reopen`,
        type: 'slot_reopened',
        title: `Slot re-opened: ${session.title || session.courseName}`,
        body: `${after.displayName} withdrew from the ${after.role.replace('_', ' ')} slot on ${session.start
          .toDate()
          .toLocaleDateString('en-US', { timeZone: 'America/New_York' })}.`,
        link: `/cadre/staffing`,
      }, [], [uid, ...(declinedOfferFrom ? [declinedOfferFrom] : [])]);

      // 3) Lead withdrawal close to the session date → escalate up the chain
      const daysOut = (session.start.toMillis() - Date.now()) / 864e5;
      const escWindow = settings?.escalationWindowDays ?? LEAD_ESCALATION_DAYS;
      if (after.role === 'lead' && daysOut <= escWindow && daysOut > 0) {
        const nDays = Math.ceil(daysOut);
        await escalateToCommand({
          dedupeKey: `${event.id}_leadesc`,
          type: 'lead_withdrawal_escalation',
          title: `ESCALATION — lead withdrew ${nDays} day${nDays === 1 ? '' : 's'} out`,
          body: `${after.displayName} withdrew as LEAD for "${session.title || session.courseName}" on ${session.start
            .toDate()
            .toLocaleString('en-US', { timeZone: 'America/New_York' })}. Verify the lead slot is still covered.`,
          link: `/cadre/staffing`,
        }, session.orgId, [uid]);
      }
    }
  }
});

// ── Session changes ─────────────────────────────────────────────────────────
export const onSessionUpdated = onDocumentUpdated('sessions/{sessionId}', async (event) => {
  const before = event.data?.before.data() as SessionDoc | undefined;
  const after = event.data?.after.data() as SessionDoc | undefined;
  if (!before || !after) return;
  const sessionId = event.params.sessionId;

  // 4) Fully staffed → coordinators
  if (before.status !== 'fully_staffed' && after.status === 'fully_staffed') {
    // updatedBy = whoever made this change (the coordinator whose builder save
    // or self-assign filled the last slot, or the instructor whose sign-up
    // did) — they know; only the OTHER coordinators hear about it.
    await notifyCoordinators(after.academyId, {
      dedupeKey: `${event.id}_staffed`,
      type: 'session_fully_staffed',
      title: `Fully staffed: ${after.title || after.courseName}`,
      body: `All role slots filled for ${after.start
        .toDate()
        .toLocaleDateString('en-US', { timeZone: 'America/New_York' })}.`,
      link: `/cadre/staffing`,
    }, [], after.updatedBy ? [after.updatedBy] : []);
  }

  // 5) Schedule change (time/room/cancel) with sign-ups → all signed-up
  // instructors. A session that was still DRAFT was never announced to anyone
  // — editing or cancelling it is SILENT (the builder's quiet placements know,
  // and held reservation offers were never sent) — but the assignment mirrors
  // below must still sync so a cancelled draft doesn't leave live-looking
  // assignments behind.
  const unannounced = before.status === 'draft';
  const timeChanged =
    before.start.toMillis() !== after.start.toMillis() || before.end.toMillis() !== after.end.toMillis();
  const roomChanged = before.room !== after.room || before.location !== after.location;
  const cancelled = before.status !== 'cancelled' && after.status === 'cancelled';
  // A course swap in the same time + room is not a "schedule change" notice,
  // but the mirrors carry courseName — without this My Schedule, the calendar
  // feed and the reminder kept naming the OLD course.
  const courseChanged = (before.courseName ?? '') !== (after.courseName ?? '');
  if (!timeChanged && !roomChanged && !cancelled && !courseChanged) return;

  const signups = await db()
    .collection(`sessions/${sessionId}/signups`)
    .where('status', '==', 'confirmed')
    .get();
  if (signups.empty) return;

  // The NOTICE is deferred: queued per session and sent by
  // gjallarhornChangeFlush once the session has sat untouched for the org's
  // quiet period, as ONE email describing the net change (editor + never-told
  // reservees excluded there). Mirrors below still sync immediately.
  // Not for a record that was ALREADY cancelled: its people were told it is
  // off, and dragging / editing the dead block (the builder still shows it)
  // would announce it as "rescheduled".
  const stillCancelled = before.status === 'cancelled' && after.status === 'cancelled';
  if (!unannounced && !stillCancelled && (timeChanged || roomChanged || cancelled)) {
    await enqueueScheduleChange(sessionId, before, after);
  }

  await Promise.all(
    signups.docs.map(async (d) => {
      const su = d.data() as SignupDoc;
      // Keep the assignment mirror in sync for reminders/My Schedule. Stamp
      // uid/orgId on BOTH paths — a merge-set on a MISSING mirror would
      // otherwise create an org-less stub (invisible garbage per the
      // org-stamping rule). Optional display fields are guarded: getFirestore()
      // runs without ignoreUndefinedProperties, so one legacy session missing
      // `room` would reject every mirror write and abort the whole fan-out.
      const stamp = { uid: su.uid, sessionId, ...(after.orgId ? { orgId: after.orgId } : {}) };
      await db()
        .doc(`assignments/${sessionId}_${su.uid}`)
        .set(
          cancelled
            ? { ...stamp, status: 'withdrawn' }
            : {
                ...stamp,
                start: after.start,
                end: after.end,
                room: after.room ?? '',
                location: after.location ?? '',
                courseName: after.courseName ?? '',
                // Only re-arm the reminder when the TIME moved — a room-only
                // edit shouldn't re-send reminders that already went out.
                ...(timeChanged ? { reminderSent: false } : {}),
              },
          { merge: true }
        );
    })
  );
});

/**
 * Find the tenant that claims an email's domain via its per-org
 * allowedEmailDomains (settings/{orgId}). Returns the orgId only on an
 * UNAMBIGUOUS single match — 0 matches (or 2+, a misconfiguration) leave the
 * user unassigned (→ the awaiting-org screen). A blank domain list means the
 * org opts out of domain auto-join (admin-add only), preserving prior behavior.
 */
async function findOrgIdByEmailDomain(email: string): Promise<string | null> {
  const domain = (email.split('@')[1] ?? '').toLowerCase().trim();
  if (!domain) return null;
  const snap = await db().collection('settings').get();
  const matches = snap.docs.filter((d) => {
    if (d.id === 'global') return false; // legacy singleton, not a tenant
    const domains = d.data().allowedEmailDomains;
    return Array.isArray(domains) && domains.map((x: string) => String(x).toLowerCase().trim()).includes(domain);
  });
  return matches.length === 1 ? matches[0].id : null;
}

// ── New self-registered account → auto-assign tenant by domain, notify command ─
export const onUserCreated = onDocumentCreated('users/{uid}', async (event) => {
  const data = event.data?.data() as UserDoc | undefined;
  // Admin-created accounts come in as 'active' (and email their own credentials);
  // only self-registrations land as 'pending' and need command's attention.
  if (!data || data.status !== 'pending') return;
  const uid = event.params.uid;

  // Phase 6 — multi-tenant sign-in: route the new account to its org by email
  // domain. A match stamps the orgId claim + doc (no role yet — admin approval
  // sets that); the AuthContext force-refresh then moves them off the
  // awaiting-org screen into their org's pending queue.
  //
  // Auto-join is gated on a VERIFIED email: Google SSO is always verified, but
  // email/password sign-ups are NOT — so a spoofed someone@tenant.edu can't drop
  // a forged identity into a real org's approval queue. Unverified addresses fall
  // through to the owner-notify path (manual assignment). Wrapped so an assign
  // failure can never swallow the notification below.
  let orgId = data.orgId;
  if (!orgId && data.email) {
    try {
      const userRecord = await getAuth().getUser(uid).catch(() => null);
      // Match on the Auth record's VERIFIED address, never the doc field (the
      // rules now pin them equal, but a forged doc email must never route an
      // account into a tenant's queue).
      if (userRecord?.emailVerified && userRecord.email) {
        const matched = await findOrgIdByEmailDomain(userRecord.email);
        if (matched) {
          // `status: 'pending'` rides with the tenant claim: rules' activeStatus()
          // refuses it, so an auto-joined account reads nothing in the org until
          // an admin approves it (setUserRole rebuilds the claims without it).
          await getAuth().setCustomUserClaims(uid, { ...(userRecord.customClaims ?? {}), orgId: matched, status: 'pending' });
          await db().doc(`users/${uid}`).set({ orgId: matched, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
          orgId = matched;
        }
      }
    } catch (e) {
      console.error('onUserCreated: domain auto-assign failed; falling back to owner notify', e);
    }
  }

  if (orgId) {
    // Matched a tenant → its command reviews the pending account.
    await notifyAdmins({
      dedupeKey: `${event.id}_newacct`,
      type: 'new_account_pending',
      title: 'New account request',
      body: `${data.displayName || data.email} requested a HEIMDALL account and is awaiting approval.`,
      link: '/admin/users',
    }, orgId);
  } else {
    // No tenant matched — alert the PLATFORM OWNER(s) only (not every org's
    // command), who can assign the account to an org.
    const owners = await db().collection('users').where('platformOwner', '==', true).get();
    await Promise.all(
      owners.docs.map((o) =>
        notify({
          uid: o.id,
          dedupeKey: `${event.id}_unassigned_${o.id}`,
          type: 'new_account_pending',
          title: 'Unassigned account request',
          body: `${data.displayName || data.email} (${data.email}) registered but matched no organization. Assign them to a tenant to continue.`,
          link: '/owner',
        })
      )
    );
  }
});

// ── User account / qualification approvals ─────────────────────────────────
export const onUserUpdated = onDocumentUpdated('users/{uid}', async (event) => {
  const before = event.data?.before.data() as UserDoc | undefined;
  const after = event.data?.after.data() as UserDoc | undefined;
  if (!before || !after) return;
  const uid = event.params.uid;

  // 6a) Account approved
  if (before.status === 'pending' && after.status === 'active') {
    // Safety net for the 'pending' status claim (minted at join so rules keep an
    // unapproved account out of the org). The approval flow clears it by calling
    // setUserRole first; if any other path ever flips the doc to 'active', a
    // lingering claim would lock an APPROVED member out of every read — so strip
    // it here too. The client re-mints its token when it sees the mismatch.
    try {
      const rec = await getAuth().getUser(uid);
      const claims = { ...(rec.customClaims ?? {}) } as Record<string, unknown>;
      if (claims.status === 'pending') {
        delete claims.status;
        await getAuth().setCustomUserClaims(uid, claims);
      }
    } catch (e) {
      console.error('onUserUpdated: could not clear the pending claim', e);
    }
    await notify({
      uid,
      dedupeKey: `${event.id}_approved`,
      type: 'account_approved',
      title: 'Your HEIMDALL account is active',
      body: 'An administrator approved your account. You can now sign up for sessions you qualify for.',
      link: '/open-sessions',
    });
  }

  // 6b) Qualification newly verified
  const beforeVerified = new Set((before.qualifications ?? []).filter((q) => q.verified).map((q) => q.key));
  // verifiedQualKeys is the staff-only authoritative list (what actually gates
  // slots); the `verified` flag inside `qualifications` is self-editable
  // display metadata, so on its own it must not produce "you can now fill…".
  const authoritative = new Set<string>(after.verifiedQualKeys ?? []);
  const newlyVerified = (after.qualifications ?? []).filter(
    (q) => q.verified && !beforeVerified.has(q.key) && authoritative.has(q.key)
  );
  for (const q of newlyVerified) {
    await notify({
      uid,
      dedupeKey: `${event.id}_qual_${q.key}`,
      type: 'qualification_approved',
      title: `Qualification verified: ${q.label}`,
      body: 'You can now fill slots that require this qualification.',
      link: '/open-sessions',
    });
  }
});

// ── Course opened for sign-up (aggregated — one email per instructor, not
//    one per session). The builder writes a single coursePublishEvents doc
//    when a course's sign-ups open. ──────────────────────────────────────────
export const onCoursePublished = onDocumentCreated('coursePublishEvents/{id}', async (event) => {
  const data = event.data?.data();
  if (!data) return;
  const { academyId, courseLabel, sessionCount } = data as { academyId: string; courseLabel: string; sessionCount: number };
  // The coordinator chose who to notify when they opened sign-ups (Open sign-ups
  // modal). Default to everyone eligible for back-compat with older events.
  const target = (data.target ?? { mode: 'all' }) as
    | { mode: 'all' }
    | { mode: 'none' }
    | { mode: 'qualification'; qualificationKey: string }
    | { mode: 'users'; uids: string[] };

  // Scan the course's open sessions for the earliest start (email copy) and,
  // for the 'all' target, the union of qualifications on unfilled slots.
  const sessions = await db().collection('sessions').where('academyId', '==', academyId).get();
  const slotQuals = new Set<string>();
  let anyUnrestricted = false;
  let earliest: FirebaseFirestore.Timestamp | null = null;
  for (const d of sessions.docs) {
    const s = d.data() as SessionDoc;
    if ((s.title || s.courseName) !== courseLabel) continue;
    if (s.status !== 'open' && s.status !== 'fully_staffed') continue;
    // Days already taught stay 'open' forever — they must not set "starting
    // <date>" or pull in people who only qualify for slots that are over.
    if (hasConcluded(s)) continue;
    if (!earliest || s.start.toMillis() < earliest.toMillis()) earliest = s.start;
    for (const slot of s.roleSlots) {
      // Coordinator slots are assigned, never signed up for — an empty one
      // must not turn this into an email to every instructor in the org.
      if (slot.role === 'coordinator') continue;
      if (slot.filledBy.length >= slot.count) continue;
      if (slot.requiredQualificationKey) slotQuals.add(slot.requiredQualificationKey);
      else anyUnrestricted = true;
    }
  }

  const academy = await db().doc(`academies/${academyId}`).get();
  const academyLabel = academy.exists ? (academy.data()!.shortName || academy.data()!.name) : '';
  const academyOrgId = academy.exists ? (academy.data()!.orgId as string | undefined) : undefined;
  // Cross-tenant guard: the event doc's org (rules-validated to its creator)
  // must match the academy it points at — otherwise org-A staff could aim an
  // event at org B's academy and blast org B's roster. An org-less academy
  // would make the 'all' query unscoped, so it never sends either.
  const eventOrgId = (data as { orgId?: string }).orgId;
  if (!academy.exists || !academyOrgId || (eventOrgId && eventOrgId !== academyOrgId)) return;
  // Templates never publish or open sign-ups (UI-enforced) — server backstop so
  // an event aimed at one can't blast the roster about placeholder sessions.
  // Archived = abandoned schedule; same rule.
  if (academy.data()!.isTemplate === true || academy.data()!.status === 'archived') return;
  // Base curriculum key (org-namespaced ids are '{orgId}__{key}') — recipients who
  // muted this discipline in their profile are skipped by notify().
  const disciplineId = academy.exists ? ((academy.data()!.discipline as string | undefined) ?? '') : '';
  const curriculumKey = disciplineId.includes('__') ? disciplineId.slice(disciplineId.indexOf('__') + 2) : disciplineId;

  // Resolve recipients for the email blast (the course is visible to all eligible
  // instructors regardless — this only controls who gets pushed an email).
  let recipientIds: string[];
  if (target.mode === 'none') {
    // "Don't send an email" — the event still fires so HELD reservation
    // offers (below) go out; only the eligible-instructor blast is skipped.
    recipientIds = [];
  } else if (target.mode === 'users') {
    // Cross-tenant guard: hand-picked uids are client-supplied — only members
    // of the ACADEMY's own org may be emailed, whatever the event doc claims.
    const picked = target.uids ?? [];
    const checks = await Promise.all(picked.map((u) => db().doc(`users/${u}`).get()));
    recipientIds = checks
      .filter((d) => d.exists && d.data()!.status === 'active' && (!academyOrgId || d.data()!.orgId === academyOrgId))
      .map((d) => d.id);
  } else {
    // Scope to the academy's own tenant so a pooled DB doesn't notify other orgs' instructors.
    let uq: FirebaseFirestore.Query = db().collection('users').where('status', '==', 'active');
    if (academyOrgId) uq = uq.where('orgId', '==', academyOrgId);
    const users = await uq.get();
    recipientIds = users.docs
      .filter((d) => {
        const u = d.data() as UserDoc;
        // Read-only ranks — submitSignup rejects both (notify() also skips Viewers).
        if (u.role === 'guest' || u.role === 'viewer') return false;
        if (target.mode === 'qualification') {
          return (u.verifiedQualKeys ?? []).includes(target.qualificationKey);
        }
        return anyUnrestricted || (u.verifiedQualKeys ?? []).some((k) => slotQuals.has(k));
      })
      .map((d) => d.id);
  }

  // The coordinator who opened sign-ups is never a recipient of their own
  // announcement (they may themselves hold matching quals).
  const requestedBy = (data as { requestedBy?: string }).requestedBy;
  if (requestedBy) recipientIds = recipientIds.filter((uid) => uid !== requestedBy);

  const firstDay = earliest
    ? earliest.toDate().toLocaleDateString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium' })
    : '';
  // Chunked + failure-tolerant: one recipient's error must not drop the rest
  // of the roster — or the HELD reservation offers below, which nothing else
  // would ever send.
  await fanOut(`onCoursePublished ${event.params.id} blast`, recipientIds, (uid) =>
    notify({
      uid,
      dedupeKey: `${event.id}_${uid}`,
      ...(curriculumKey ? { curriculumKey } : {}),
      type: 'course_published',
      title: `Sign-ups open: ${academyLabel} ${courseLabel}`,
      body: `${courseLabel} (${sessionCount} session${sessionCount === 1 ? '' : 's'}${firstDay ? `, starting ${firstDay}` : ''}) is now open for instructor sign-up in ${academyLabel}.`,
      // Lands on this class + month with the course highlighted.
      link: openSessionsLink(academyId, courseLabel, earliest?.toDate()),
      ctaLabel: 'See these sessions & sign up',
    })
  );

  // HELD reservation offers: reservations made in the builder BEFORE the
  // course opened were deliberately silent (the class wasn't visible yet, so
  // the email would have linked to nothing). Now that sign-ups are open, tell
  // each reserved person ONCE — a single email listing every session they're
  // reserved for — and mark those offers delivered.
  const liveCourse = sessions.docs
    .map((d) => ({ id: d.id, s: d.data() as SessionDoc }))
    .filter(
      (x) =>
        (x.s.title || x.s.courseName) === courseLabel &&
        (x.s.status === 'open' || x.s.status === 'fully_staffed') &&
        !hasConcluded(x.s)
    );
  const held = new Map<string, { displayName: string; role: string; sessionId: string; s: SessionDoc }[]>();
  for (const { id, s } of liveCourse) {
    const pend = await db().collection(`sessions/${id}/signups`).where('reservationState', '==', 'pending').get();
    for (const d of pend.docs) {
      const su = d.data() as SignupDoc;
      if (su.status !== 'confirmed' || su.offerNotified === true) continue;
      if (!held.has(su.uid)) held.set(su.uid, []);
      held.get(su.uid)!.push({ displayName: su.displayName, role: su.role, sessionId: id, s });
    }
  }
  if (held.size) {
    const settings = await getSettings(academyOrgId);
    const fmtDT = (t: FirebaseFirestore.Timestamp) =>
      t.toDate().toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' });
    await fanOut(
      `onCoursePublished ${event.params.id} held offers`,
      [...held.entries()],
      async ([uid, items]) => {
        items.sort((a, b) => a.s.start.toMillis() - b.s.start.toMillis());
        const n = items.length;
        const plural = n === 1 ? '' : 's';
        const rowsHtml = items
          .map((i) => `<li>${escapeHtml(fmtDT(i.s.start))} — <strong>${escapeHtml(i.role.replace('_', ' '))}</strong></li>`)
          .join('');
        const rowsText = items.map((i) => `- ${fmtDT(i.s.start)} — ${i.role.replace('_', ' ')}`).join('\n');
        // No curriculumKey here: this is a PERSONAL offer, not a broadcast. A
        // discipline mute would make notify() skip it silently while the
        // offerNotified stamp below told everything downstream it was sent.
        await notify({
          uid,
          dedupeKey: `${event.id}_resv_${uid}`,
          type: 'reservation_offer',
          title: `Reserved for you: ${n} session${plural} of ${courseLabel}`,
          body: `A coordinator reserved you for ${n} ${courseLabel} session${plural} — confirm whether you're available on My Schedule.`,
          link: '/my-schedule',
          emailContent: renderEmail({
            subject: `[HEIMDALL] Are you available? ${n} session${plural} of ${courseLabel}`,
            heading: `You're reserved for ${n} session${plural} of ${courseLabel}`,
            bodyHtml: `<p>${escapeHtml(items[0].displayName)}, a coordinator reserved you for the following${academyLabel ? ` ${escapeHtml(academyLabel)}` : ''} session${plural}, now open for sign-up:</p><ul>${rowsHtml}</ul><p>Please open <strong>My Schedule</strong> and confirm each one — "Not available" frees that slot for someone else.</p>`,
            bodyText: `${items[0].displayName}, a coordinator reserved you for the following session${plural}, now open for sign-up:\n\n${rowsText}\n\nOpen My Schedule and confirm each one — "Not available" frees that slot for someone else.`,
            ctaLabel: "I'm available / Not available",
            ctaUrl: 'https://heimdallscheduling.com/my-schedule',
            orgName: settings?.orgName,
            logoUrl: settings?.logoUrl,
          }),
        });
        await Promise.all(items.map((i) => markOfferNotified(i.sessionId, uid)));
      }
    );
  }
});

// ── Bug / feature report filed → notify command for triage ────────────────
export const onFeedbackCreated = onDocumentCreated('feedbackReports/{id}', async (event) => {
  const data = event.data?.data();
  if (!data) return;
  const kind = data.kind === 'feature' ? 'Feature request' : 'Bug report';
  const who = data.submittedByName || 'A member';
  const sev = data.severity ? ` · ${data.severity}` : '';
  // Bug/feature triage is platform-owner-only now → notify the owner(s), not org
  // admins. An owner filing their own report isn't told about it.
  const owners = await db().collection('users').where('platformOwner', '==', true).get();
  await Promise.all(
    owners.docs.filter((o) => o.id !== data.submittedByUid).map((o) =>
      notify({
        uid: o.id,
        dedupeKey: `${event.id}_${o.id}`,
        type: 'feedback_submitted',
        title: `${kind}: ${data.title ?? ''}`.trim(),
        body: `${who} submitted a ${kind.toLowerCase()}${sev}${data.area ? ` in ${data.area}` : ''}.\n\n${data.description ?? ''}`,
        link: '/owner/feedback',
      })
    )
  );
});

// ── Bulk message fan-out (from the Staffing Board) ─────────────────────────
export const onBulkMessageCreated = onDocumentCreated('bulkMessages/{id}', async (event) => {
  const data = event.data?.data();
  if (!data || data.status !== 'pending') return;
  // Tenant scope is mandatory (the create rule pins it): without an orgId the
  // audience query below would be EVERY org's instructors.
  if (typeof data.orgId !== 'string' || !data.orgId) {
    logger.error(`bulkMessages/${event.params.id}: no orgId — refusing an unscoped broadcast`);
    return;
  }

  // Claim the message transactionally so an at-least-once retry can't re-fan-out
  // or duplicate the audit entry (the event snapshot stays 'pending' on retry).
  const claimed = await db().runTransaction(async (tx) => {
    const fresh = await tx.get(event.data!.ref);
    if (!fresh.exists || fresh.data()!.status !== 'pending') return false;
    tx.update(event.data!.ref, { status: 'sending' });
    return true;
  });
  if (!claimed) return;

  // Audience: instructors with upcoming confirmed assignments (optionally per
  // academy). Scoped to the sender's org so an "all academies" blast never
  // reaches another tenant's instructors. An unanswered reservation isn't a
  // confirmed assignment (same rule as the reminder sweep), and the sender
  // never receives their own message.
  let q = db().collection('assignments').where('status', '==', 'confirmed').where('orgId', '==', data.orgId) as FirebaseFirestore.Query;
  if (data.academyId) q = q.where('academyId', '==', data.academyId);
  const snap = await q.get();
  const uids = [
    ...new Set(
      snap.docs
        .map((d) => d.data() as AssignmentDoc)
        .filter((a) => (a.end?.toMillis?.() ?? 0) > Date.now() && a.reservationState !== 'pending')
        .map((a) => a.uid)
        .filter((u) => !!u && u !== data.requestedBy)
    ),
  ];

  // Failure-tolerant: the message is already claimed ('sending') and this
  // trigger does not retry, so one recipient's error must not strand everyone
  // after them — or leave the doc in 'sending' forever.
  const failed = await fanOut(`bulkMessages/${event.params.id}`, uids, (uid) =>
    notify({
      uid,
      dedupeKey: `${event.id}_${uid}`,
      type: 'message',
      title: data.subject as string,
      body: data.body as string,
      link: '/my-schedule',
    })
  );

  await event.data!.ref.update({ status: 'sent', recipientCount: uids.length - failed, sentAt: FieldValue.serverTimestamp() });

  await db().collection('auditLog').add({
    actorUid: data.requestedBy ?? 'system',
    action: 'gjallarhorn.bulk_message',
    targetType: 'bulkMessage',
    targetId: event.params.id,
    // Tenant stamp — org-less audit rows fail inOrg and hide from org admins.
    ...(data.orgId ? { orgId: data.orgId } : {}),
    summary: `Bulk message "${data.subject}" sent to ${uids.length - failed} instructors`,
    createdAt: FieldValue.serverTimestamp(),
  });
});
