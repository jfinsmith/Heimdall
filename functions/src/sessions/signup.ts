/**
 * Server-owned sign-up / withdrawal (audit hardening). Moving these off the
 * client closes the integrity gap where a non-staff client could bypass the app
 * and hand-edit `session.roleSlots` directly (over-fill a slot, insert other
 * uids, fill a slot they're unqualified for) — rules can't constrain array
 * contents. With these callables as the only non-staff writer, the security
 * rules forbid client roleSlots writes entirely.
 *
 * The caller signs up ONLY themselves (uid = request.auth.uid). All validation
 * (publish state, qualification, instructor-cert currency, capacity, one-slot,
 * double-booking) runs inside an Admin-SDK transaction — which, unlike the web
 * SDK, may run the double-booking QUERY inside the transaction.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import type { AssignmentDoc, SessionDoc, SignupDoc, UserDoc } from '../types';
import { STAFF_ROLES } from '../types';
import { overlaps, qualifies, certBlocks, recomputeStatus } from './validation';
import { isSilentAcademy, notify } from '../gjallarhorn/notify';
import { refuseViewer } from '../viewer/guard';

export const submitSignup = onCall<{ sessionId: string; slotId: string; allowWaitlist?: boolean }>(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in required.');
  refuseViewer(request.auth?.token);
  const db = getFirestore();
  const sessionId = (request.data.sessionId ?? '').trim();
  const slotId = (request.data.slotId ?? '').trim();
  const allowWaitlist = !!request.data.allowWaitlist;
  if (!sessionId || !slotId) throw new HttpsError('invalid-argument', 'Missing session or slot.');

  // Captured inside the transaction so the audit entry can carry the tenant —
  // an org-less audit row fails the inOrg read rule and never shows to org admins.
  let auditOrgId: string | null = null;
  const status = await db.runTransaction(async (tx) => {
    const sessionRef = db.doc(`sessions/${sessionId}`);
    const sessionSnap = await tx.get(sessionRef);
    if (!sessionSnap.exists) throw new HttpsError('not-found', 'Session no longer exists.');
    const session = sessionSnap.data() as SessionDoc;
    const sOrg = session.orgId ?? null;
    if (!sOrg) throw new HttpsError('failed-precondition', 'This session is missing its organization.');
    auditOrgId = sOrg;
    if (session.status === 'cancelled') throw new HttpsError('failed-precondition', 'This session has been cancelled.');
    if (session.status === 'draft') throw new HttpsError('failed-precondition', 'This session is not yet published.');
    if (session.status === 'scheduled') throw new HttpsError('failed-precondition', 'Sign-ups for this course have not been opened yet.');
    // Sign-ups are never auto-closed when a day passes — the UI hides the button
    // ("Session concluded"), so the server must refuse too; past-day staffing is
    // a coordinator correction, not a self-sign-up.
    if (session.status === 'completed' || session.end.toMillis() <= Date.now()) {
      throw new HttpsError('failed-precondition', 'This session has already concluded.');
    }
    // An ARCHIVED academy is an abandoned schedule whose sessions keep their old
    // 'open' status (and still surface in Browse); a template is a sandbox.
    // Neither takes real sign-ups. A plain read on purpose — archiving is rare
    // and this keeps the academy doc out of every sign-up's transaction locks.
    if (session.academyId) {
      const academySnap = await db.doc(`academies/${session.academyId}`).get();
      if (isSilentAcademy(academySnap.data())) {
        throw new HttpsError('failed-precondition', 'This class is no longer active — sign-ups are closed.');
      }
    }

    const userSnap = await tx.get(db.doc(`users/${uid}`));
    if (!userSnap.exists) throw new HttpsError('not-found', 'User profile not found.');
    const user = userSnap.data() as UserDoc & { instructorCertExpires?: Timestamp };
    if (user.status !== 'active') throw new HttpsError('permission-denied', 'Your account is not active.');
    if (user.role === 'guest') throw new HttpsError('permission-denied', 'Guests cannot sign up for sessions.');
    refuseViewer(null, user);
    if ((user.orgId ?? null) !== sOrg) throw new HttpsError('permission-denied', 'This session belongs to another organization.');

    const slot = session.roleSlots.find((s) => s.slotId === slotId);
    if (!slot) throw new HttpsError('failed-precondition', 'That role slot no longer exists.');
    // Coordinator slots are assigned in the builder, never self-service.
    if (slot.role === 'coordinator') throw new HttpsError('failed-precondition', 'Coordinator slots are assigned by staff — they are not open for sign-up.');
    if (slot.filledBy.includes(uid)) throw new HttpsError('failed-precondition', 'You are already signed up for this slot.');
    if (session.roleSlots.some((s) => s.filledBy.includes(uid))) {
      throw new HttpsError('failed-precondition', 'You are already signed up for another slot in this session.');
    }
    if (!qualifies(user, slot.requiredQualificationKey)) {
      throw new HttpsError('failed-precondition', `This slot requires a verified "${slot.requiredQualificationKey}" qualification.`);
    }
    if (certBlocks(user, slot.requiredQualificationKey)) {
      throw new HttpsError('failed-precondition', 'Your FDLE instructor certification has expired or is not on file.');
    }

    // Double-booking — query inside the transaction (Admin SDK supports this).
    const start = session.start.toDate();
    const end = session.end.toDate();
    const existing = await tx.get(
      db.collection('assignments').where('uid', '==', uid).where('status', '==', 'confirmed').where('orgId', '==', sOrg)
    );
    for (const a of existing.docs) {
      const ad = a.data() as AssignmentDoc;
      if (ad.sessionId !== sessionId && overlaps(start, end, ad.start.toDate(), ad.end.toDate())) {
        throw new HttpsError('failed-precondition', `You are already assigned to "${ad.courseName}" during that time.`);
      }
    }

    const now = Timestamp.now();
    const signupRef = db.doc(`sessions/${sessionId}/signups/${uid}`);
    const base = { uid, orgId: sOrg, displayName: user.displayName ?? '', role: slot.role, slotId, signedUpAt: now };

    if (slot.filledBy.length >= slot.count) {
      if (!allowWaitlist) throw new HttpsError('failed-precondition', 'FULL');
      tx.set(signupRef, { ...base, status: 'waitlist' } satisfies SignupDoc);
      return 'waitlist' as const;
    }

    const newSlots = session.roleSlots.map((s) => (s.slotId === slotId ? { ...s, filledBy: [...s.filledBy, uid] } : s));
    tx.update(sessionRef, { roleSlots: newSlots, status: recomputeStatus(session.status, newSlots), updatedAt: now, updatedBy: uid });
    tx.set(signupRef, { ...base, status: 'confirmed' } satisfies SignupDoc);
    tx.set(db.doc(`assignments/${sessionId}_${uid}`), {
      uid, orgId: sOrg, sessionId, academyId: session.academyId, role: slot.role,
      courseName: session.courseName ?? '', location: session.location ?? '', room: session.room ?? '',
      start: session.start, end: session.end, status: 'confirmed', reminderSent: false, createdAt: now,
    } satisfies AssignmentDoc);
    return 'confirmed' as const;
  });

  await db.collection('auditLog').add({
    actorUid: uid, action: 'signup.create', targetType: 'session', targetId: sessionId,
    ...(auditOrgId ? { orgId: auditOrgId } : {}),
    summary: `Signed up (${status}) for slot ${slotId}`, createdAt: FieldValue.serverTimestamp(),
  });
  return { status };
});

export const withdrawSignup = onCall<{ sessionId: string }>(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in required.');
  refuseViewer(request.auth?.token);
  const db = getFirestore();
  const sessionId = (request.data.sessionId ?? '').trim();
  if (!sessionId) throw new HttpsError('invalid-argument', 'Missing session.');

  let auditOrgId: string | null = null;
  let declined: { reservedBy: string; displayName: string; courseLabel: string; whenMs: number; offerMs: number } | null = null;
  await db.runTransaction(async (tx) => {
    const sessionRef = db.doc(`sessions/${sessionId}`);
    const sessionSnap = await tx.get(sessionRef);
    if (!sessionSnap.exists) throw new HttpsError('not-found', 'Session no longer exists.');
    const session = sessionSnap.data() as SessionDoc;
    auditOrgId = session.orgId ?? null;

    const signupRef = db.doc(`sessions/${sessionId}/signups/${uid}`);
    const signupSnap = await tx.get(signupRef);
    if (!signupSnap.exists) throw new HttpsError('failed-precondition', 'No sign-up found to withdraw.');
    const signup = signupSnap.data() as SignupDoc;
    // A concluded session is FINALIZED — its staffing is the as-taught record,
    // and removing someone from it is a coordinator correction. The UI hides
    // Withdraw once the day has passed; the server must refuse too (mirrors
    // submitSignup). Only a CONFIRMED holder is on that record.
    if (signup.status === 'confirmed' && session.status !== 'cancelled' && session.end.toMillis() <= Date.now()) {
      throw new HttpsError('failed-precondition', 'This session has already concluded — ask your coordinator to correct the record.');
    }
    // Withdrawing a PENDING reservation = declining the coordinator's offer —
    // tell the person who made it (the generic slot-reopened alert is skipped
    // whenever a waitlisted member auto-promotes, so it can't be relied on).
    // Only a CONFIRMED (never-yet-withdrawn) offer counts: withdrawSignup is
    // idempotent, so a repeat call must not re-announce the same decline.
    // A self-reserve has nobody else to tell.
    if (signup.status === 'confirmed' && signup.reservationState === 'pending' && signup.reservedBy && signup.reservedBy !== uid) {
      declined = {
        reservedBy: signup.reservedBy,
        displayName: signup.displayName,
        courseLabel: session.title || session.courseName,
        whenMs: session.start.toMillis(),
        offerMs: signup.signedUpAt?.toMillis?.() ?? 0,
      };
    }
    const assignmentRef = db.doc(`assignments/${sessionId}_${uid}`);
    const assignmentSnap = await tx.get(assignmentRef);
    const now = Timestamp.now();

    const newSlots = session.roleSlots.map((s) =>
      s.slotId === signup.slotId ? { ...s, filledBy: s.filledBy.filter((u) => u !== uid) } : s
    );
    tx.update(signupRef, { status: 'withdrawn' });
    if (assignmentSnap.exists) tx.update(assignmentRef, { status: 'withdrawn' });
    tx.update(sessionRef, { roleSlots: newSlots, status: recomputeStatus(session.status, newSlots), updatedAt: now, updatedBy: uid });
  });

  await db.collection('auditLog').add({
    actorUid: uid, action: 'signup.withdraw', targetType: 'session', targetId: sessionId,
    ...(auditOrgId ? { orgId: auditOrgId } : {}),
    summary: 'Withdrew from session', createdAt: FieldValue.serverTimestamp(),
  });
  if (declined) {
    const d = declined as { reservedBy: string; displayName: string; courseLabel: string; whenMs: number; offerMs: number };
    const when = new Date(d.whenMs).toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' });
    // Best-effort: the withdrawal is already committed, so a notification
    // failure must not surface to the member as "could not withdraw".
    await notify({
      uid: d.reservedBy,
      type: 'reservation_declined',
      title: `${d.displayName} is NOT available`,
      body: `${d.displayName} declined the reservation for ${d.courseLabel} on ${when} — the slot is open again.`,
      link: '/cadre/staffing',
      // Keyed on the OFFER (signedUpAt): a later re-reservation of the same
      // person is a new offer whose decline must not be deduped away.
      dedupeKey: `resdecl_${sessionId}_${uid}_${d.offerMs}`,
    }).catch((err) => logger.error(`withdrawSignup ${sessionId}/${uid}: decline notice failed`, err));
  }
  return { ok: true };
});

/**
 * Read-only: does instructor `uid` already have a CONFIRMED assignment overlapping
 * [startMs, endMs] in another session? Clients can't query other users'
 * assignments, so the coordinator reserve picker calls this to block a
 * double-booking — the same cross-session gate self-sign-up enforces. Staff-only.
 */
export const checkInstructorConflict = onCall<{ uid: string; startMs: number; endMs: number; excludeSessionId?: string }>(async (request) => {
  const callerUid = request.auth?.uid;
  if (!callerUid) throw new HttpsError('unauthenticated', 'Sign in required.');
  refuseViewer(request.auth?.token);
  const db = getFirestore();
  const callerSnap = await db.doc(`users/${callerUid}`).get();
  const caller = callerSnap.data() as UserDoc | undefined;
  if (!caller || !STAFF_ROLES.includes(caller.role) || caller.status !== 'active') {
    throw new HttpsError('permission-denied', 'Schedule-building staff only.');
  }
  const orgId = caller.orgId;
  if (!orgId) throw new HttpsError('failed-precondition', 'Your account has no organization.');

  const targetUid = (request.data.uid ?? '').trim();
  const { startMs, endMs, excludeSessionId } = request.data;
  if (!targetUid || typeof startMs !== 'number' || typeof endMs !== 'number') {
    throw new HttpsError('invalid-argument', 'Missing arguments.');
  }
  const start = new Date(startMs);
  const end = new Date(endMs);
  const snap = await db
    .collection('assignments')
    .where('uid', '==', targetUid)
    .where('status', '==', 'confirmed')
    .where('orgId', '==', orgId)
    .get();
  for (const a of snap.docs) {
    const ad = a.data() as AssignmentDoc;
    if (ad.sessionId !== excludeSessionId && overlaps(start, end, ad.start.toDate(), ad.end.toDate())) {
      return { conflict: true, courseName: ad.courseName ?? '' };
    }
  }
  return { conflict: false };
});

/**
 * confirmReservation — an instructor accepts a slot a coordinator RESERVED for
 * them (SessionFormModal stamps those signups/assignments with
 * reservationState:'pending'). Declining is just withdrawSignup — it frees the
 * slot, notifies command, and promotes the waitlist like any withdrawal.
 */
export const confirmReservation = onCall<{ sessionId: string }>(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in required.');
  refuseViewer(request.auth?.token);
  const db = getFirestore();
  const sessionId = (request.data.sessionId ?? '').trim();
  if (!sessionId) throw new HttpsError('invalid-argument', 'Missing session.');

  // Suspended/inactive members can't accept work assignments.
  const callerSnap = await db.doc(`users/${uid}`).get();
  const callerStatus = callerSnap.exists ? (callerSnap.data() as UserDoc).status : null;
  if (callerStatus !== 'active') throw new HttpsError('permission-denied', 'Your account is not active.');
  refuseViewer(null, callerSnap.data());

  // One transaction: the check and both writes must see the same signup. The
  // old read-then-merge-set raced the builder's un-reserve (deleteDoc) and a
  // double-click decline — it could resurrect an org-less `{reservationState}`
  // stub signup, or mark a just-withdrawn signup "accepted".
  const signupRef = db.doc(`sessions/${sessionId}/signups/${uid}`);
  const assignRef = db.doc(`assignments/${sessionId}_${uid}`);
  const { signup, session } = await db.runTransaction(async (tx) => {
    const signupSnap = await tx.get(signupRef);
    if (!signupSnap.exists) throw new HttpsError('not-found', 'You are not signed up for this session.');
    const su = signupSnap.data() as SignupDoc;
    if (su.reservationState !== 'pending') {
      throw new HttpsError('failed-precondition', 'This assignment has no pending reservation to confirm.');
    }
    // A declined offer keeps reservationState:'pending' on its withdrawn signup —
    // "confirming" it would flip a dead signup to accepted and falsely tell the
    // coordinator the person is available.
    if (su.status !== 'confirmed') {
      throw new HttpsError('failed-precondition', 'You already declined this reservation.');
    }
    const sessionSnap = await tx.get(db.doc(`sessions/${sessionId}`));
    const se = sessionSnap.exists ? (sessionSnap.data() as SessionDoc) : null;
    // A cancelled session keeps its signups 'confirmed' — accepting one would
    // tell the coordinator the person is available for a class that is off.
    if (se?.status === 'cancelled') throw new HttpsError('failed-precondition', 'This session has been cancelled.');
    const assignSnap = await tx.get(assignRef);

    tx.update(signupRef, { reservationState: 'accepted' });
    // Update-only on the mirror: a merge-set would CREATE an orphan assignment
    // (no uid/start/orgId) if the mirror was ever deleted.
    if (assignSnap.exists) tx.update(assignRef, { reservationState: 'accepted' });
    return { signup: su, session: se };
  });

  // Tell the coordinator who reserved them — closing the loop they started
  // (never the acceptor themselves, for a self-reserve). Best-effort: the
  // acceptance is already committed.
  if (signup.reservedBy && signup.reservedBy !== uid) {
    const when = session ? session.start.toDate().toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' }) : '';
    await notify({
      uid: signup.reservedBy,
      type: 'reservation_confirmed',
      title: `${signup.displayName} confirmed availability`,
      body: `${signup.displayName} confirmed they are available for ${session?.title || session?.courseName || 'the session'}${when ? ` on ${when}` : ''}.`,
      link: '/cadre/staffing',
      // Keyed on the OFFER (signedUpAt) so accepting a later re-reservation
      // isn't deduped against the first acceptance.
      dedupeKey: `resconf_${sessionId}_${uid}_${signup.signedUpAt?.toMillis?.() ?? 0}`,
    }).catch((err) => logger.error(`confirmReservation ${sessionId}/${uid}: confirm notice failed`, err));
  }
  return { ok: true };
});
