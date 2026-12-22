/**
 * Gjallarhorn notify() — the single abstraction every alert flows through.
 *
 * Writes an in-app `notifications` doc and (if the recipient's prefs and the
 * org's email toggles allow) a `mailQueue` doc that sendQueuedEmail (mailer.ts)
 * delivers through Resend. Future channels (SMS via Twilio, push) plug in here
 * without touching any trigger code — that's the extension point promised in §14.
 */
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { renderEmail, detailRows, escapeHtml, EmailContent, MAIL_FROM, MAIL_QUEUE } from './templates';
import { emailAllowed, ADMIN_ROLES, PRIORITY_EMAIL_TYPES, GlobalSettings, Role, SessionDoc, UserDoc } from '../types';

const db = () => getFirestore();

export interface NotifyOptions {
  uid?: string;             // recipient uid (resolves email + prefs from users/{uid})
  email?: string;           // direct email (for escalationRecipients given as emails)
  /** Tenant whose settings (email toggles + org name) govern this email. For uid
   *  recipients it's resolved from the user doc; pass it for raw-email recipients.
   *  When BOTH are known and differ, the uid recipient is skipped entirely — an
   *  account the owner moved to another org can linger in academy.coordinatorIds
   *  / escalationRecipients and must not keep receiving the old org's alerts. */
  orgId?: string;
  type: string;
  title: string;
  body: string;
  link?: string;
  /** Button text for the default email (default "Open in HEIMDALL"). */
  ctaLabel?: string;
  emailContent?: EmailContent;       // pre-rendered email; default renders from title/body
  attachments?: { filename: string; content: string }[];
  /**
   * Skip the RECIPIENT's opt-out (critical escalations always email) — does
   * NOT bypass the admin email-automation toggles or the master switch.
   */
  force?: boolean;
  /**
   * When set, the in-app notification and the mail doc are written with
   * deterministic ids derived from this key, so a Cloud Function retry (triggers
   * are at-least-once) re-uses the same docs instead of double-sending. Callers
   * derive it from the stable CloudEvent id + recipient.
   */
  dedupeKey?: string;
  /**
   * BASE curriculum key this notification broadcasts for (e.g. 'le_brt'). When
   * set and the recipient muted that discipline (notificationPrefs.mutedCurricula),
   * the notification is skipped ENTIRELY — no bell doc, no email. Only stamp this
   * on discipline-wide broadcasts (course-open announcements); never on personal
   * notifications (own assignment, own waitlist promotion, account notices).
   */
  curriculumKey?: string;
}

/** Create a doc idempotently — a retry with the same id is a no-op, not a duplicate. */
async function idempotentCreate(
  ref: FirebaseFirestore.DocumentReference,
  data: FirebaseFirestore.DocumentData
): Promise<void> {
  try {
    await ref.create(data);
  } catch (e) {
    if ((e as { code?: number }).code === 6) return; // ALREADY_EXISTS — already delivered on a prior attempt
    throw e;
  }
}

export async function getSettings(orgId?: string): Promise<GlobalSettings | null> {
  // Per-org settings (doc id == orgId); 'global' fallback pre-backfill (dormant).
  const snap = await db().doc(`settings/${orgId || 'global'}`).get();
  return snap.exists ? (snap.data() as GlobalSettings) : null;
}

/**
 * Template academies are sandboxes and ARCHIVED academies are abandoned
 * schedules — their sessions keep whatever status they had ('open', …), so the
 * session status alone can't tell. Nothing about either is ever announced
 * (same exemption the room calendar applies: roomExemptAcademy).
 */
export const isSilentAcademy = (a?: FirebaseFirestore.DocumentData | null): boolean =>
  !!a && (a.isTemplate === true || a.status === 'archived');

export async function academyIsSilent(academyId: string | undefined): Promise<boolean> {
  if (!academyId) return false;
  const snap = await db().doc(`academies/${academyId}`).get();
  return isSilentAcademy(snap.data());
}

/**
 * Run a large per-recipient fan-out in bounded chunks. One recipient's failure
 * is logged and counted but never aborts the rest — a bare Promise.all rejects
 * on the first error, the function returns, and every notify() still in flight
 * (plus whatever the caller meant to do next) is silently dropped. Returns the
 * number of failures so the caller can decide what that means.
 */
export async function fanOut<T>(label: string, items: T[], fn: (item: T) => Promise<unknown>, chunk = 40): Promise<number> {
  let failed = 0;
  for (let i = 0; i < items.length; i += chunk) {
    const results = await Promise.allSettled(items.slice(i, i + chunk).map(fn));
    for (const r of results) {
      if (r.status === 'rejected') {
        failed++;
        logger.error(`${label}: a recipient failed`, r.reason);
      }
    }
  }
  return failed;
}

/** The only email types a suspended / deactivated member still receives. */
const LOCKED_OUT_EMAIL_TYPES: ReadonlySet<string> = new Set(['account_suspended', 'account_reinstated']);

export async function notify(opts: NotifyOptions): Promise<void> {
  let email = opts.email ?? null;
  let prefsAllowEmail = true;
  let recipientRole: Role | undefined;
  // Whose org settings (email toggles + org name) govern this email: the
  // recipient's (from their user doc) or, for raw-email recipients, opts.orgId.
  let recipientOrgId: string | undefined = opts.orgId;

  if (opts.uid) {
    // Recipient doc FIRST: a curriculum-muted broadcast must be skipped entirely
    // (no bell doc, no email) — checked before anything is written.
    const userSnap = await db().doc(`users/${opts.uid}`).get();
    const user = userSnap.exists ? (userSnap.data() as UserDoc) : null;
    if (opts.orgId && user?.orgId && user.orgId !== opts.orgId) return; // cross-tenant: stale recipient list
    // A read-only Viewer account never receives notifications — no bell, no
    // email — whatever list it ended up on (coordinatorIds, an "everyone
    // eligible" announcement, an escalation list), even with `force`.
    if (user?.role === 'viewer') return;
    if (
      !opts.force &&
      opts.curriculumKey &&
      user?.notificationPrefs?.mutedCurricula?.includes(opts.curriculumKey)
    ) {
      return; // the recipient unsubscribed from this discipline's broadcasts
    }
    // In-app notification (bell) — deduped on retry when a dedupeKey is given.
    const notifData = {
      uid: opts.uid,
      type: opts.type,
      title: opts.title,
      body: opts.body,
      link: opts.link ?? '',
      read: false,
      createdAt: FieldValue.serverTimestamp(),
    };
    if (opts.dedupeKey) await idempotentCreate(db().collection('notifications').doc(`n_${opts.dedupeKey}`), notifData);
    else await db().collection('notifications').add(notifData);
    if (user) {
      // Single destination: the verified notification email replaces the sign-in
      // email for ALL notify() mail (never both). Unverified/pending = sign-in.
      email = email ?? ((user.notificationEmail && user.notificationEmailVerified) ? user.notificationEmail : user.email);
      recipientRole = user.role;
      recipientOrgId = user.orgId ?? opts.orgId;
      // A suspended / deactivated member is locked out of the app; operational
      // mail (staffing alerts naming other people, schedule changes, digests)
      // must stop with it — a stale coordinatorIds / escalationRecipients entry
      // would otherwise keep emailing them indefinitely. Not even `force`
      // overrides this; only the account notices themselves get through. The
      // bell above is kept, so nothing is lost if they are reinstated.
      if ((user.status === 'suspended' || user.status === 'inactive') && !LOCKED_OUT_EMAIL_TYPES.has(opts.type)) return;
      // Personal opt-outs: reminder/digest keep their legacy booleans; every
      // other automation honors the mutedTypes checklist EXCEPT priority types,
      // which can never be personally muted (admin org toggles still apply below).
      if (opts.type === 'reminder') prefsAllowEmail = user.notificationPrefs?.email !== false;
      else if (opts.type === 'digest') prefsAllowEmail = user.notificationPrefs?.digest !== false;
      else if (PRIORITY_EMAIL_TYPES.has(opts.type)) prefsAllowEmail = true;
      else prefsAllowEmail = !(user.notificationPrefs?.mutedTypes ?? []).includes(opts.type);
    }
  }

  if (!email) return;
  if (!prefsAllowEmail && !opts.force) return;
  // Load the recipient's ORG settings now that we know their org (email toggles
  // + org-name branding must come from the right tenant).
  const settings = await getSettings(recipientOrgId);
  // Admin-level controls: master switch + per-automation toggle + per-automation
  // recipient-role filter (Admin → Gjallarhorn & Email). The in-app bell above
  // already fired regardless.
  if (!emailAllowed(settings, opts.type, recipientRole)) return;

  const content =
    opts.emailContent ??
    renderEmail({
      subject: `[HEIMDALL] ${opts.title}`,
      heading: opts.title,
      // Escape before turning newlines into <br/> — bodies carry user-supplied
      // names / bulk-message text that must not inject HTML into the email.
      bodyHtml: escapeHtml(opts.body).replace(/\n/g, '<br/>'),
      bodyText: opts.body,
      // Every email gets a button back into the app — recipients shouldn't
      // have to type a URL to act on a notification.
      ctaLabel: opts.link ? opts.ctaLabel ?? 'Open in HEIMDALL' : undefined,
      ctaUrl: opts.link ? `https://heimdallscheduling.com${opts.link}` : undefined,
      orgName: settings?.orgName,
      logoUrl: settings?.logoUrl,
    });

  // Queue docs are server-written only; sendQueuedEmail (mailer.ts) sends them.
  // Stamp the recipient's tenant so the same-tenant admin read rule can scope it.
  const mailData = {
    to: [email],
    from: MAIL_FROM,
    message: {
      subject: content.subject,
      html: content.html,
      text: content.text,
      ...(opts.attachments ? { attachments: opts.attachments } : {}),
    },
    ...(recipientOrgId ? { orgId: recipientOrgId } : {}),
    createdAt: FieldValue.serverTimestamp(),
  };
  if (opts.dedupeKey) await idempotentCreate(db().collection(MAIL_QUEUE).doc(`m_${opts.dedupeKey}`), mailData);
  else await db().collection(MAIL_QUEUE).add(mailData);
}

/** Notify every coordinator of an academy (plus optional extra uids). */
export async function notifyCoordinators(
  academyId: string,
  payload: Omit<NotifyOptions, 'uid' | 'email'>,
  extraUids: string[] = [],
  // The person whose own action caused the event (self-withdrawal, filling the
  // last slot themselves, their own edit) — never notified about it.
  excludeUids: string[] = []
): Promise<void> {
  const academy = await db().doc(`academies/${academyId}`).get();
  const coordinatorIds: string[] = academy.exists ? (academy.data()!.coordinatorIds ?? []) : [];
  // The academy's tenant scopes every recipient (see NotifyOptions.orgId).
  const orgId: string | undefined = payload.orgId ?? (academy.exists ? academy.data()!.orgId : undefined);
  const skip = new Set(excludeUids.filter(Boolean));
  const targets = [...new Set([...coordinatorIds, ...extraUids])].filter((uid) => !skip.has(uid));
  await Promise.all(
    targets.map((uid) => notify({ ...payload, ...(orgId ? { orgId } : {}), uid, dedupeKey: keyFor(payload.dedupeKey, uid) }))
  );
}

/** Per-recipient dedupe id from a fan-out base key (undefined base = no dedupe).
 *  The recipient may be a raw escalation EMAIL — the key becomes a document id,
 *  where a '/' would be read as a path separator and throw. */
const keyFor = (base: string | undefined, uid: string) => (base ? `${base}_${uid.replace(/\//g, '_')}` : undefined);

/**
 * Notify every command-level admin (active directors + lieutenants). When an
 * orgId is given, only that tenant's admins are notified — pass it for any
 * org-specific event so command in OTHER orgs never receives it (or its PII).
 * Omit it (or pass undefined) for the single-tenant case (pre-backfill).
 */
export async function notifyAdmins(payload: Omit<NotifyOptions, 'uid' | 'email'>, orgId?: string): Promise<void> {
  let q: FirebaseFirestore.Query = db()
    .collection('users')
    .where('role', 'in', ADMIN_ROLES)
    .where('status', '==', 'active');
  if (orgId) q = q.where('orgId', '==', orgId);
  const admins = await q.get();
  await Promise.all(admins.docs.map((d) => notify({ ...payload, uid: d.id, dedupeKey: keyFor(payload.dedupeKey, d.id) })));
}

/** Escalate to the configured command recipients (uids or raw emails). */
export async function escalateToCommand(
  payload: Omit<NotifyOptions, 'uid' | 'email'>,
  orgId?: string,
  // Actor exclusion (uid recipients only — raw emails can't be matched): a
  // command member who withdrew THEMSELVES doesn't need their own escalation.
  excludeUids: string[] = []
): Promise<void> {
  const settings = await getSettings(orgId);
  const skip = new Set(excludeUids.filter(Boolean));
  const recipients = (settings?.escalationRecipients ?? []).filter((r) => !skip.has(r));
  await Promise.all(
    recipients.map((r) =>
      r.includes('@')
        ? notify({ ...payload, email: r, orgId, force: true, dedupeKey: keyFor(payload.dedupeKey, r) })
        : notify({ ...payload, uid: r, ...(orgId ? { orgId } : {}), force: true, dedupeKey: keyFor(payload.dedupeKey, r) })
    )
  );
}

/** Shared session-details block for emails. */
export function sessionDetails(session: SessionDoc): { html: string; text: string } {
  const fmt = (ts: FirebaseFirestore.Timestamp) =>
    ts.toDate().toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'full', timeStyle: 'short' });
  return detailRows([
    ['Course', session.title || session.courseName],
    ['Starts', fmt(session.start)],
    ['Ends', fmt(session.end)],
    ['Location', `${session.location}${session.room ? ` — ${session.room}` : ''}`],
    ['Hours', String(session.hours)],
    ...(session.highLiability ? ([['Note', 'HIGH-LIABILITY COURSE']] as [string, string][]) : []),
  ]);
}

/** Minimal .ics VEVENT for sign-up confirmations. */
export function sessionIcs(sessionId: string, session: SessionDoc): string {
  const icsDate = (ts: FirebaseFirestore.Timestamp) =>
    ts.toDate().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//HEIMDALL//Gjallarhorn//EN',
    'BEGIN:VEVENT',
    `UID:${sessionId}@heimdall`,
    `DTSTAMP:${icsDate(session.start)}`,
    `DTSTART:${icsDate(session.start)}`,
    `DTEND:${icsDate(session.end)}`,
    // Line breaks stripped too — a stray newline would start a new (forged) ICS line.
    `SUMMARY:${(session.title || session.courseName || '').replace(/[,;\r\n]+/g, ' ')}`,
    `LOCATION:${`${session.location ?? ''} ${session.room ?? ''}`.trim().replace(/[,;\r\n]+/g, ' ')}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}
