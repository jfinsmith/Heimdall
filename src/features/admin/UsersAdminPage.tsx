/**
 * Admin — Users & Roles: approve pending users, set roles (calls the
 * `setUserRole` callable, which writes the custom claim), verify
 * qualifications.
 */
import React, { useCallback, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { deleteField, doc, serverTimestamp, updateDoc, orderBy, limit } from 'firebase/firestore';
import { db, functions } from '../../lib/firebase';
import { useCollection, type WithId } from '../../lib/firestore';
import { useAuth } from '../../auth/AuthContext';
import { RANK_ORDER_ASC, mayActOn, mayAssignRole } from '../../lib/rbac';
import { useRoleLabels, useGlobalSettings } from '../../app/providers';
import type { Qualification, QualificationKey, Role, UserDoc } from '../../types';
import { QUALIFICATION_LABELS, isInstructorQual, CERT_PORTALS, trustedQualifications } from '../../types';
import { certYearOf, march31, tsFromDate, toDateInputValue, combineDateTime } from '../../lib/time';
import { Badge, Button, Field, Input, PageHeader, Select, TextArea } from '../../components/ui';
import { Modal } from '../../components/Modal';
import { logAudit } from '../sessions/audit';
import { formatPhone, splitDisplayName } from '../../lib/format';
import { BulkImportModal, type ImportColumn } from '../../components/BulkImportModal';
import { friendlyError } from '../../lib/callableError';

const setUserRole = httpsCallable<{ uid: string; role: Role }, { ok: boolean }>(functions, 'setUserRole');
const createUserAccount = httpsCallable<
  { email: string; displayName: string; role: Role; rank?: string; agency?: string; phone?: string; password?: string },
  { ok: boolean; uid: string; tempPassword?: string }
>(functions, 'createUserAccount');
const sendActivationEmail = httpsCallable<{ uid: string; password: string }, { ok: boolean }>(functions, 'sendActivationEmail');
const setUserSuspension = httpsCallable<{ uid: string; suspended: boolean; reason?: string }, { ok: boolean }>(functions, 'setUserSuspension');
const setUserActive = httpsCallable<{ uid: string; active: boolean }, { ok: boolean }>(functions, 'setUserActive');
const denyUser = httpsCallable<{ uid: string }, { ok: boolean }>(functions, 'denyUser');
const adminUpdateUser = httpsCallable<
  { uid: string; firstName?: string; lastName?: string; dob?: string; email?: string; rank?: string; agency?: string; phone?: string; newPassword?: string },
  { ok: boolean; changed: string[] }
>(functions, 'adminUpdateUser');

// Memorable temp passwords in the style "Forest-Tango-Beacon-656": three distinct
// words plus a 3-digit number, dash-separated — easy to read aloud or type.
const PASSWORD_WORDS = [
  'Anchor', 'Bake', 'Beacon', 'Bravo', 'Cedar', 'Cobalt', 'Compass', 'Delta', 'Echo', 'Ember',
  'Falcon', 'Forest', 'Frost', 'Glacier', 'Granite', 'Harbor', 'Indigo', 'Juniper', 'Kestrel',
  'Lagoon', 'Lumen', 'Maple', 'Meadow', 'Nimbus', 'Orchid', 'Pioneer', 'Quartz', 'Quill', 'Ranger',
  'River', 'Sierra', 'Summit', 'Tango', 'Timber', 'Umber', 'Valley', 'Vector', 'Willow', 'Yonder', 'Zephyr',
];
/** Uniform random integer in [0, n) from the browser's crypto source — a
 *  temporary password guards a live, pre-approved account until first sign-in. */
function randomInt(n: number): number {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / n) * n; // reject the biased tail
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % n;
}
/** Memorable one-time password, e.g. "Cedar-Quartz-Harbor-4821". */
function randomPassword(): string {
  const words = new Set<string>();
  while (words.size < 3) words.add(PASSWORD_WORDS[randomInt(PASSWORD_WORDS.length)]);
  return [...words, 1000 + randomInt(9000)].join('-');
}

const STAFF_IMPORT_COLUMNS: ImportColumn[] = [
  { key: 'displayName', label: 'Name', required: true, aliases: ['full name', 'instructor', 'staff'] },
  { key: 'email', label: 'Email', required: true, aliases: ['e-mail'] },
  { key: 'role', label: 'Role', required: true, aliases: ['rank', 'position'] },
  { key: 'phone', label: 'Phone', aliases: ['phone number', 'cell'] },
];
const ROLE_KEYS: Role[] = ['director', 'lieutenant', 'sergeant', 'coordinator', 'instructor', 'guest'];
const normalizeRole = (s: string): Role | undefined => ROLE_KEYS.find((k) => k === s.trim().toLowerCase());

function validateStaffRow(r: Record<string, string>): string[] {
  const errs: string[] = [];
  if (!r.displayName?.trim()) errs.push('Name required');
  if (!r.email?.trim()) errs.push('Email required');
  else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.email)) errs.push('Bad email');
  if (!r.role?.trim()) errs.push('Role required');
  else if (!normalizeRole(r.role)) errs.push('Role must be director/lieutenant/sergeant/coordinator/instructor/guest');
  return errs;
}

/** Create one ACTIVE account (must-change-password) and email it the sign-in
 *  instructions with its temp password (mirrors the single Add-user flow). */
async function importStaffRow(r: Record<string, string>): Promise<void> {
  const password = randomPassword();
  const res = await createUserAccount({
    email: r.email.trim().toLowerCase(),
    displayName: r.displayName.trim(),
    role: normalizeRole(r.role)!,
    ...(r.phone ? { phone: formatPhone(r.phone) } : {}),
    password,
  });
  await sendActivationEmail({ uid: res.data.uid, password });
}

export function UsersAdminPage() {
  const { firebaseUser, role: myRole, platformOwner } = useAuth();
  const roleLabels = useRoleLabels();
  // Mirror the server's rank ladder (assertMayActOn): a non-top admin manages
  // only members STRICTLY below their own rank and assigns only lower ranks;
  // nobody manages their own account from this page. Offering an action the
  // callables reject just produced "permission-denied" errors here. A platform
  // owner's account (it shows up here while the owner is switched into this org)
  // is refused by every one of those callables unless the caller is the owner.
  const canAct = (u: WithId<UserDoc>) =>
    u.id !== firebaseUser?.uid && (platformOwner || (u.platformOwner !== true && mayActOn(myRole, u.role)));
  // The ranks only — the read-only Viewer is never offered in a role picker
  // (scripts/create-viewer.ts creates it; the server refuses it everywhere else).
  const allRoles = [...RANK_ORDER_ASC].sort((a, b) => roleLabels[a].localeCompare(roleLabels[b]));
  const assignableRoles = allRoles.filter((r) => platformOwner || mayAssignRole(myRole, r));
  // Naturally bounded by org headcount; the cap is a defensive ceiling far above
  // any realistic agency size (add search/pagination only if it's ever exceeded).
  const { data: users, loading, error: loadError } = useCollection<UserDoc>('users', [orderBy('displayName'), limit(2000)]);

  // Bulk import: catch a rank the server will refuse (createUserAccount applies
  // the same ladder) at validation time, not as a per-row failure mid-import.
  // Stable identity — BulkImportModal re-parses whenever validateRow changes.
  const validateImportRow = useCallback(
    (r: Record<string, string>) => {
      const errs = validateStaffRow(r);
      const rowRole = r.role ? normalizeRole(r.role) : undefined;
      if (rowRole && !(platformOwner || mayAssignRole(myRole, rowRole))) {
        errs.push(`Role "${rowRole}" is at or above your own rank — you can only add lower ranks`);
      }
      return errs;
    },
    [myRole, platformOwner]
  );

  /** "Dep. Sofia Vargas" → "Vargas, Dep. Sofia"; sort key is the last name. */
  const lastFirst = (name: string) => {
    const parts = (name ?? '').trim().split(/\s+/);
    if (parts.length < 2) return name;
    const last = parts.pop()!;
    return `${last}, ${parts.join(' ')}`;
  };
  const lastNameKey = (name: string) => (name ?? '').trim().split(/\s+/).pop()?.toLowerCase() ?? '';

  // Lowest rank (guest) at top, most-permissive (captain) at the bottom — derived
  // from the single RANKS registry so it never drifts from the rest of the app.
  // Viewer accounts (read-only, outside the ladder) list first.
  const GROUP_ORDER: Role[] = ['viewer', ...RANK_ORDER_ASC];
  const [qualUser, setQualUser] = useState<WithId<UserDoc> | null>(null);
  const [profileUid, setProfileUid] = useState<string | null>(null);
  const [editTarget, setEditTarget] = useState<WithId<UserDoc> | null>(null);
  const [suspendTarget, setSuspendTarget] = useState<WithId<UserDoc> | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [emailsCopied, setEmailsCopied] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<WithId<UserDoc> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pending = users.filter((u) => u.status === 'pending');
  const active = users.filter((u) => u.status !== 'pending');

  // Role chosen for each pending user at approval time (defaults to instructor).
  const [pendingRoles, setPendingRoles] = useState<Record<string, Role>>({});

  async function approve(u: WithId<UserDoc>, role: Role) {
    setBusy(u.id);
    setError(null);
    try {
      // Set the role + custom claim first, then flip to active — until then the
      // user is held on the "pending verification" page and sees nothing else.
      await setUserRole({ uid: u.id, role });
      await updateDoc(doc(db, 'users', u.id), { status: 'active', updatedAt: serverTimestamp() });
      await logAudit(firebaseUser!.uid, 'user.approve', 'user', u.id, `Approved ${u.displayName} as ${role}`);
    } catch (err) {
      setError(`Approving ${u.displayName} failed: ${friendlyError(err)}`);
    } finally {
      setBusy(null);
    }
  }

  async function deny(u: WithId<UserDoc>) {
    if (
      !window.confirm(
        `Deny ${u.displayName}? Their account is removed from this organization and returned to the platform owner's queue (they are not deleted).`
      )
    )
      return;
    setBusy(u.id);
    setError(null);
    try {
      await denyUser({ uid: u.id });
    } catch (err) {
      setError(`Denying ${u.displayName} failed: ${friendlyError(err)}`);
    } finally {
      setBusy(null);
    }
  }

  async function changeRole(u: WithId<UserDoc>, role: Role) {
    setBusy(u.id);
    setError(null);
    try {
      await setUserRole({ uid: u.id, role }); // callable updates doc + claim atomically
      await logAudit(firebaseUser!.uid, 'user.set_role', 'user', u.id, `Set ${u.displayName} to ${role}`);
    } catch (err) {
      setError(`Changing ${u.displayName}'s role failed: ${friendlyError(err)}`);
    } finally {
      setBusy(null);
    }
  }

  async function deactivate(u: WithId<UserDoc>) {
    if (!window.confirm(`Deactivate ${u.displayName}? They will lose access immediately (their session is revoked).`)) return;
    setBusy(u.id);
    setError(null);
    try {
      // Server callable strips the role claim + revokes tokens — a client status
      // write alone would leave their live token with full authority.
      await setUserActive({ uid: u.id, active: false });
      await logAudit(firebaseUser!.uid, 'user.deactivate', 'user', u.id, `Deactivated ${u.displayName}`);
    } catch (err) {
      setError(`Deactivating ${u.displayName} failed: ${friendlyError(err)}`);
    } finally {
      setBusy(null);
    }
  }

  async function reactivate(u: WithId<UserDoc>) {
    if (!window.confirm(`Reactivate ${u.displayName}? They regain access, with the role shown, the next time they sign in.`)) return;
    setBusy(u.id);
    setError(null);
    try {
      // Server callable re-mints the role claim (and writes the audit entry).
      await setUserActive({ uid: u.id, active: true });
    } catch (err) {
      setError(`Reactivating ${u.displayName} failed: ${friendlyError(err)}`);
    } finally {
      setBusy(null);
    }
  }

  async function liftSuspension(u: WithId<UserDoc>) {
    if (!window.confirm(`Lift the suspension on ${u.displayName}? They regain full access and are emailed.`)) return;
    setBusy(u.id);
    setError(null);
    try {
      await setUserSuspension({ uid: u.id, suspended: false });
    } catch (err) {
      setError(`Lifting ${u.displayName}'s suspension failed: ${friendlyError(err)}`);
    } finally {
      setBusy(null);
    }
  }

  // Where a member actually READS mail: the verified notification email wins
  // over the sign-in address (mirrors the server's notify() routing).
  const bestEmail = (u: UserDoc) => (u.notificationEmail && u.notificationEmailVerified ? u.notificationEmail : u.email);

  function copyEmails() {
    // Active members only — a mass email shouldn't hit suspended/pending accounts.
    const emails = [...new Set(users.filter((u) => u.status === 'active').map(bestEmail).filter(Boolean))];
    void navigator.clipboard?.writeText(emails.join(', '));
    setEmailsCopied(emails.length);
    setTimeout(() => setEmailsCopied(0), 3000);
  }

  function exportCsv() {
    // Leading =+-@ would execute as a formula when the CSV is opened in Excel /
    // Sheets — and these are member-typed fields (name, agency). Neutralize with
    // a leading apostrophe (the standard "treat as text" marker).
    const esc = (v: string | undefined) => {
      const s = v ?? '';
      return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
    };
    const rows = [
      ['Name', 'Best email', 'Sign-in email', 'Notification email', 'Role', 'Status', 'Rank', 'Agency', 'Phone'],
      ...users.map((u) => [
        u.displayName, bestEmail(u), u.email,
        u.notificationEmailVerified ? u.notificationEmail ?? '' : '',
        roleLabels[u.role], u.status, u.rank ?? '', u.agency ?? '', u.phone ?? '',
      ]),
    ];
    const csv = rows.map((r) => r.map(esc).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `members-${toDateInputValue(new Date())}.csv`; // local date — toISOString is UTC (tomorrow after ~7pm ET)
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <PageHeader kicker="Admin" title="Users & Roles" />
      <div className="-mt-2 mb-4 flex flex-wrap items-center justify-end gap-2">
        {emailsCopied > 0 && <span className="text-sm text-green-700">{emailsCopied} addresses copied — paste into BCC.</span>}
        <Button variant="ghost" onClick={copyEmails} title="Copy every ACTIVE member's best email address (verified notification email when set), comma-separated for BCC">
          Copy emails
        </Button>
        <Button variant="ghost" onClick={exportCsv} title="Download every member's info as CSV (for an external mail tool)">
          Export CSV
        </Button>
        <Button variant="ghost" onClick={() => setBulkOpen(true)}>Bulk import</Button>
        <Button variant="primary" onClick={() => setAddOpen(true)}>
          + Add user
        </Button>
      </div>
      {error && <div className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</div>}
      {loadError && (
        <div className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          Couldn’t load the member list: {friendlyError(loadError, 'unknown error')} Reload the page to try again.
        </div>
      )}

      {pending.length > 0 && (
        <section className="mb-6 rounded-lg border border-amber-200 bg-amber-50 p-4">
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wider text-amber-800">
            Pending approval ({pending.length})
          </h2>
          <p className="mb-2 text-xs text-amber-700">
            These users self-registered and currently see only a “waiting for verification” page. Assigning a
            role activates the account and unlocks the app for them.
          </p>
          <ul className="space-y-2">
            {pending.map((u) => {
              const chosen = pendingRoles[u.id] ?? 'instructor';
              return (
                <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span>
                    <span className="font-medium text-watch-900">{u.displayName}</span>{' '}
                    <span className="text-slate-500">
                      {u.email} · {u.rank || 'no rank'} · {u.agency || 'no agency'}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <Select
                      value={chosen}
                      aria-label={`Role for ${u.displayName}`}
                      onChange={(e) => setPendingRoles((p) => ({ ...p, [u.id]: e.target.value as Role }))}
                    >
                      {assignableRoles.map((r) => (
                        <option key={r} value={r}>{roleLabels[r]}</option>
                      ))}
                    </Select>
                    <Button variant="primary" disabled={busy === u.id || !canAct(u)} onClick={() => approve(u, chosen)}>
                      Approve as {roleLabels[chosen]}
                    </Button>
                    <Button
                      variant="ghost"
                      className="text-red-600 hover:bg-red-50"
                      disabled={busy === u.id}
                      onClick={() => deny(u)}
                    >
                      Deny
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <div className="overflow-x-auto rounded-lg border border-watch-100 bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-watch-50 text-xs uppercase tracking-wider text-watch-600">
            <tr>
              <th className="px-4 py-3">Name</th>
              <th className="px-4 py-3">Role</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Qualifications</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          {loading && users.length === 0 && (
            <tbody>
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-slate-400">Loading members…</td>
              </tr>
            </tbody>
          )}
          {GROUP_ORDER.map((groupRole) => {
            const group = active
              .filter((u) => u.role === groupRole)
              .sort((a, b) => lastNameKey(a.displayName).localeCompare(lastNameKey(b.displayName)));
            if (group.length === 0) return null;
            return (
              <tbody key={groupRole} className="divide-y divide-watch-50">
                <tr className="bg-watch-100/60">
                  <td colSpan={5} className="px-4 py-1.5 text-xs font-bold uppercase tracking-wider text-watch-600">
                    {roleLabels[groupRole]}s ({group.length})
                  </td>
                </tr>
                {group.map((u) => {
                  // Every qual (including Role Player) now requires verification.
                  const claimed = u.qualifications.length;
                  const verified = trustedQualifications(u).filter((q) => q.verified).length;
                  // Green = everything claimed is verified; orange = pending claims.
                  const qualTone =
                    claimed === 0 ? '' : verified === claimed ? 'bg-green-50' : 'bg-amber-50';
                  return (
                    <tr key={u.id}>
                      <td className="px-4 py-3">
                        <button type="button" className="text-left font-medium text-watch-900 hover:underline" onClick={() => setProfileUid(u.id)}>
                          {lastFirst(u.displayName)}
                        </button>
                        <div className="text-xs text-slate-500">{u.email}</div>
                        {u.status === 'suspended' && u.suspensionReason && (
                          // max-w so a long reason WRAPS inside the Name column
                          // instead of stretching it (which shifted every other
                          // column right for the whole table).
                          <div className="mt-0.5 max-w-xs text-xs text-red-700">Suspended: {u.suspensionReason}</div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {u.role === 'viewer' ? (
                          // A Viewer's role is the platform owner's to change (server-enforced).
                          <span className="text-sm text-slate-600" title="Read-only account. Managed by the platform owner.">
                            {roleLabels.viewer} (read-only)
                          </span>
                        ) : (
                          <Select
                            value={u.role}
                            disabled={busy === u.id || !canAct(u)}
                            onChange={(e) => changeRole(u, e.target.value as Role)}
                            aria-label={`Role for ${u.displayName}`}
                          >
                            {/* A locked select still lists every rank so the current one renders. */}
                            {(canAct(u) ? assignableRoles : allRoles).map((r) => (
                              <option key={r} value={r}>
                                {roleLabels[r]}
                              </option>
                            ))}
                          </Select>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <Badge tone={u.status === 'active' ? 'green' : u.status === 'suspended' ? 'red' : 'slate'}>
                          {u.status}
                        </Badge>
                      </td>
                      <td className={`px-4 py-3 ${qualTone}`}>
                        {u.role === 'viewer' ? (
                          <span className="text-slate-400">—</span>
                        ) : (
                          <button className="text-bifrost-700 hover:underline" onClick={() => setQualUser(u)}>
                            {verified} verified / {claimed} claimed
                          </button>
                        )}
                        {u.role !== 'viewer' && claimed > verified && (
                          // Loud on purpose — a pending claim means an admin has
                          // review work to do before this member can take
                          // restricted slots. The whole pill opens the same modal.
                          <button
                            className="mt-1 flex w-fit items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900 hover:bg-amber-200"
                            onClick={() => setQualUser(u)}
                          >
                            ⚠ {claimed - verified} need{claimed - verified === 1 ? 's' : ''} verification
                          </button>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        {canAct(u) && (
                          <>
                            {/* Edit is status-independent — a suspended member's
                                email or name may be exactly what needs fixing.
                                A Viewer is edited by the platform owner only. */}
                            {(u.role !== 'viewer' || platformOwner) && (
                              <Button variant="ghost" disabled={busy === u.id} onClick={() => setEditTarget(u)}>
                                Edit
                              </Button>
                            )}
                            {u.status === 'suspended' ? (
                              <Button variant="ghost" disabled={busy === u.id} onClick={() => liftSuspension(u)}>
                                Lift suspension
                              </Button>
                            ) : u.status === 'active' ? (
                              <>
                                <Button variant="ghost" className="text-amber-700" disabled={busy === u.id} onClick={() => setSuspendTarget(u)}>
                                  Suspend
                                </Button>
                                <Button variant="ghost" disabled={busy === u.id} onClick={() => deactivate(u)}>
                                  Deactivate
                                </Button>
                              </>
                            ) : (
                              // Deactivation is documented as reversible (and the
                              // server supports it) — without this an inactive
                              // account could only be edited or deleted.
                              u.status === 'inactive' && (
                                <Button variant="ghost" disabled={busy === u.id} onClick={() => reactivate(u)}>
                                  Reactivate
                                </Button>
                              )
                            )}
                            {u.platformOwner !== true && (u.role !== 'viewer' || platformOwner) && (
                              // adminDeleteAccount refuses a platform-owner target for every caller.
                              <Button
                                variant="ghost"
                                className="text-red-700 hover:bg-red-50"
                                disabled={busy === u.id}
                                onClick={() => setDeleteTarget(u)}
                              >
                                Delete…
                              </Button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            );
          })}
        </table>
      </div>

      {profileUid && users.find((x) => x.id === profileUid) && (
        <ProfileCard user={users.find((x) => x.id === profileUid)!} roleLabel={roleLabels[users.find((x) => x.id === profileUid)!.role]} onClose={() => setProfileUid(null)} />
      )}
      {qualUser && (
        // Pass the LIVE doc: the modal reads user.instructorCertExpires etc. for its
        // "Current:" lines, which stayed stale after Save with the click-time copy.
        <QualificationsModal user={users.find((x) => x.id === qualUser.id) ?? qualUser} onClose={() => setQualUser(null)} />
      )}
      {deleteTarget && <DeleteAccountModal user={deleteTarget} onClose={() => setDeleteTarget(null)} />}
      {editTarget && <EditUserModal user={editTarget} onClose={() => setEditTarget(null)} />}
      {addOpen && <AddUserModal onClose={() => setAddOpen(false)} />}
      {bulkOpen && (
        <BulkImportModal
          title="Bulk import staff"
          columns={STAFF_IMPORT_COLUMNS}
          exampleRow="Dep. Jane Smith,jane@pso.gov,instructor,727-555-0100"
          rowLabel={(r) => r.displayName || r.email || '—'}
          validateRow={validateImportRow}
          importRow={importStaffRow}
          confirmNote="Each row becomes an active account with the role shown and is emailed sign-in instructions with a temporary password (they must set their own at first sign-in). Roles can be changed afterward."
          onClose={() => setBulkOpen(false)}
        />
      )}
      {suspendTarget && <SuspendUserModal user={suspendTarget} onClose={() => setSuspendTarget(null)} />}
    </div>
  );
}

/**
 * Suspend a member with a reason. The member is blocked at sign-in with an
 * "Account suspended" notice telling them to contact Academy Leadership, and
 * is emailed the reason. Reinstating (from the table) clears it.
 */
function SuspendUserModal({ user, onClose }: { user: WithId<UserDoc>; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await setUserSuspension({ uid: user.id, suspended: true, reason: reason.trim() });
      onClose();
    } catch (err) {
      setError(friendlyError(err, 'Could not suspend the account.'));
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={busy ? () => {} : onClose} title={`Suspend ${user.displayName}`}>
      <form onSubmit={submit} className="space-y-4 text-sm">
        <div className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
          They’ll be blocked from the app at sign-in with a notice telling them to contact Academy
          Leadership. They’re emailed the reason below, and can be reinstated any time.
        </div>
        {error && <div className="rounded-md bg-red-50 px-3 py-2 text-red-800">{error}</div>}
        <Field label="Reason for suspension" hint="Shown to the member (on-site and by email) and to leadership.">
          <TextArea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} autoFocus required />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" disabled={busy || !reason.trim()}>
            {busy ? 'Suspending…' : 'Suspend account'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Edit a member's profile and credentials (admin only). Deliberately gated:
 * Save first shows a review screen listing exactly what will change (old → new)
 * and needs a second confirmation, so an admin can't wreck an account with a
 * stray keystroke. Everything lands through the adminUpdateUser callable —
 * email and password live on the Firebase Auth record (the login identity), so
 * a plain profile-doc write could never change them and would only cause drift.
 * An admin-set password is temporary: the member must pick their own at next
 * sign-in, and their existing sessions are signed out.
 */
function EditUserModal({ user, onClose }: { user: WithId<UserDoc>; onClose: () => void }) {
  const { firebaseUser } = useAuth();
  // Seed the split name from the stored fields, falling back to a heuristic
  // split of the legacy displayName (baseline uses the same seed so opening
  // the modal on a legacy doc doesn't show a phantom name diff).
  const seed = splitDisplayName(user.displayName ?? '');
  const baseFirst = user.firstName ?? seed.firstName;
  const baseLast = user.lastName ?? seed.lastName;
  const [firstName, setFirstName] = useState(baseFirst);
  const [lastName, setLastName] = useState(baseLast);
  const [dob, setDob] = useState(user.dob ?? '');
  const [email, setEmail] = useState(user.email ?? '');
  const [rank, setRank] = useState(user.rank ?? '');
  const [agency, setAgency] = useState(user.agency ?? '');
  const [phone, setPhone] = useState(user.phone ?? '');
  const [resetPw, setResetPw] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedPw, setSavedPw] = useState<string | null>(null);

  // Normalized diff against the current doc — only what changed is sent, and
  // the review screen is rendered from this same list so it can't disagree
  // with the request.
  const next = {
    firstName: firstName.trim(),
    lastName: lastName.trim(),
    dob,
    email: email.trim().toLowerCase(),
    rank: rank.trim(),
    agency: agency.trim(),
    phone: formatPhone(phone.trim()),
  };
  const changes: { field: string; label: string; from: string; to: string }[] = [];
  if (
    next.firstName && next.lastName &&
    (next.firstName !== baseFirst || next.lastName !== baseLast || !user.firstName)
  ) {
    // !user.firstName: a legacy doc gets its split fields written even when the
    // rendered name is unchanged, so one Edit-save migrates it.
    if (next.firstName !== baseFirst || next.lastName !== baseLast) {
      changes.push({ field: 'name', label: 'Name', from: user.displayName ?? '—', to: `${next.firstName} ${next.lastName}` });
    } else if (!user.firstName) {
      changes.push({ field: 'name', label: 'Name (split on file)', from: user.displayName ?? '—', to: `${next.firstName} · ${next.lastName}` });
    }
  }
  // A cleared date is never sent — the callable rejects an empty DOB (required once set).
  if (next.dob && next.dob !== (user.dob ?? '')) changes.push({ field: 'dob', label: 'Date of birth', from: user.dob || '—', to: next.dob });
  if (next.email && next.email !== (user.email ?? '').toLowerCase()) changes.push({ field: 'email', label: 'Sign-in email', from: user.email ?? '—', to: next.email });
  if (next.rank !== (user.rank ?? '')) changes.push({ field: 'rank', label: 'Rank', from: user.rank || '—', to: next.rank || '—' });
  if (next.agency !== (user.agency ?? '')) changes.push({ field: 'agency', label: 'Agency', from: user.agency || '—', to: next.agency || '—' });
  // Compare like-for-like: a stored phone that predates formatPhone would
  // otherwise show a phantom "(727)555-0100 → (727) 555-0100" diff every open.
  if (next.phone !== formatPhone((user.phone ?? '').trim())) changes.push({ field: 'phone', label: 'Phone', from: user.phone || '—', to: next.phone || '—' });
  // Trimmed everywhere it is sent or shown — a pasted trailing space is invisible
  // on the hand-off screen and would lock the member out of the temp password.
  const pw = newPassword.trim();
  const pwChange = resetPw && pw.length > 0;
  const pwTooShort = pwChange && pw.length < 8;
  const hasChanges = changes.length > 0 || pwChange;

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const payload: { uid: string } & Record<string, string> = { uid: user.id };
      for (const c of changes) {
        if (c.field === 'name') {
          payload.firstName = next.firstName;
          payload.lastName = next.lastName;
        } else {
          payload[c.field] = next[c.field as keyof typeof next];
        }
      }
      if (pwChange) payload.newPassword = pw;
      await adminUpdateUser(payload);
      const summary = [...changes.map((c) => `${c.label.toLowerCase()} → ${c.to}`), ...(pwChange ? ['password reset'] : [])].join(', ');
      await logAudit(firebaseUser!.uid, 'user.edit', 'user', user.id, `Edited ${user.displayName}: ${summary}`);
      if (pwChange) {
        // Keep the modal up so the admin can hand the credentials over.
        setSavedPw(pw);
      } else {
        onClose();
      }
    } catch (err) {
      setError(friendlyError(err, 'Could not save the changes.'));
      setReviewing(false);
    } finally {
      setBusy(false);
    }
  }

  if (savedPw) {
    return (
      <Modal open onClose={onClose} title={`Edit — ${user.displayName}`}>
        <div className="space-y-4 text-sm">
          <div className="rounded-md bg-green-50 px-3 py-2 text-green-800">Saved. Share the new sign-in details:</div>
          <dl className="rounded-md border border-watch-100 bg-watch-50 px-3 py-2">
            <div className="flex justify-between py-0.5">
              <dt className="text-slate-500">Email</dt>
              <dd className="font-medium text-watch-900">{next.email || user.email}</dd>
            </div>
            <div className="flex justify-between py-0.5">
              <dt className="text-slate-500">Temporary password</dt>
              <dd className="font-mono font-medium text-watch-900">{savedPw}</dd>
            </div>
          </dl>
          <p className="text-xs text-slate-500">
            They were signed out everywhere and must set their own password at next sign-in.
          </p>
          <div className="flex justify-end">
            <Button variant="primary" onClick={onClose}>Done</Button>
          </div>
        </div>
      </Modal>
    );
  }

  if (reviewing) {
    return (
      <Modal open onClose={busy ? () => {} : onClose} title={`Confirm changes — ${user.displayName}`}>
        <div className="space-y-4 text-sm">
          {error && <div className="rounded-md bg-red-50 px-3 py-2 text-red-800">{error}</div>}
          <div className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
            Review carefully — these changes apply to <strong>{user.displayName}</strong>'s account immediately.
          </div>
          <ul className="divide-y divide-watch-50 rounded-md border border-watch-100">
            {changes.map((c) => (
              <li key={c.field} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
                <span className="text-slate-500">{c.label}</span>
                <span className="text-watch-900">
                  <span className="text-slate-400 line-through">{c.from}</span>
                  <span className="mx-2 text-slate-400">→</span>
                  <strong>{c.to}</strong>
                </span>
              </li>
            ))}
            {pwChange && (
              <li className="px-3 py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-slate-500">New temporary password</span>
                  <strong className="font-mono text-watch-900">{pw}</strong>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  Their current sessions are signed out, and they must set their own password at next sign-in.
                </p>
              </li>
            )}
          </ul>
          {changes.some((c) => c.field === 'email') && (
            <p className="text-xs text-amber-700">
              The old email stops working for sign-in the moment you confirm — make sure they know the new one.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setReviewing(false)} disabled={busy}>
              Back
            </Button>
            <Button type="button" variant="primary" onClick={confirm} disabled={busy}>
              {busy ? 'Saving…' : 'Confirm and save'}
            </Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open onClose={onClose} title={`Edit — ${user.displayName}`}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (pwTooShort) {
            setError('The new password must be at least 8 characters.');
            return;
          }
          setError(null);
          setReviewing(true);
        }}
        className="space-y-4"
      >
        {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</div>}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="First name">
            <Input value={firstName} onChange={(e) => setFirstName(e.target.value)} required />
          </Field>
          <Field label="Last name">
            <Input value={lastName} onChange={(e) => setLastName(e.target.value)} required />
          </Field>
        </div>
        <Field label="Date of birth" hint="Used to verify credentials against ATMS">
          <Input type="date" value={dob} onChange={(e) => setDob(e.target.value)} max={toDateInputValue(new Date())} style={{ width: '12rem' }} />
        </Field>
        <Field label="Sign-in email" hint="Changing this changes how they log in.">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Rank" hint='e.g. "Deputy"'>
            <Input value={rank} onChange={(e) => setRank(e.target.value)} />
          </Field>
          <Field label="Agency">
            <Input value={agency} onChange={(e) => setAgency(e.target.value)} />
          </Field>
        </div>
        <Field label="Phone">
          <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} onBlur={() => setPhone(formatPhone(phone))} />
        </Field>

        <div className="rounded-md border border-watch-100 bg-watch-50 px-3 py-3">
          <label className="flex items-center gap-2 text-sm font-medium text-watch-800">
            <input type="checkbox" checked={resetPw} onChange={(e) => { setResetPw(e.target.checked); if (!e.target.checked) setNewPassword(''); }} />
            Reset their password
          </label>
          {resetPw && (
            <div className="mt-2">
              <div className="flex gap-2">
                <Input value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="New temporary password" className="flex-1" />
                <Button type="button" variant="secondary" onClick={() => setNewPassword(randomPassword())}>
                  Generate
                </Button>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                At least 8 characters. They're signed out everywhere and must choose their own at next sign-in.
              </p>
            </div>
          )}
        </div>

        <p className="text-xs text-slate-500">
          Role is changed from the table's Role column; qualifications are verified from the Qualifications column.
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!hasChanges}>
            Review changes
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Create a new account (admin only). Runs the createUserAccount callable, which
 * makes the Firebase Auth user + profile server-side, so the admin stays signed
 * in. New users get a temporary password and are forced to change it on first
 * sign-in. On success we surface the credentials so the admin can hand them off.
 */
function AddUserModal({ onClose }: { onClose: () => void }) {
  const { role: myRole, platformOwner } = useAuth();
  const roleLabels = useRoleLabels();
  // createUserAccount applies the rank ladder to the role being created.
  const assignableRoles = [...RANK_ORDER_ASC]
    .filter((r) => platformOwner || mayAssignRole(myRole, r))
    .sort((a, b) => roleLabels[a].localeCompare(roleLabels[b]));
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('instructor');
  const [rank, setRank] = useState('');
  const [agency, setAgency] = useState('');
  const [phone, setPhone] = useState('');
  // Every new account gets its own generated temporary password. (The old
  // shared default, "123456", let anyone who knew a new member's email sign in
  // first — the account is active with its rank the moment it is created.)
  const [password, setPassword] = useState(() => randomPassword());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ uid: string; email: string; password: string; displayName: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [sendErr, setSendErr] = useState<string | null>(null);

  function reset() {
    setDisplayName('');
    setEmail('');
    setRole('instructor');
    setRank('');
    setAgency('');
    setPhone('');
    setPassword(randomPassword());
    setError(null);
    setCreated(null);
    setSending(false);
    setSentTo(null);
    setSendErr(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await createUserAccount({ email, displayName, role, rank, agency, phone: formatPhone(phone), password });
      // The server reports the password it actually set (it generates one if none was sent).
      setCreated({ uid: res.data.uid, email: email.trim().toLowerCase(), password: res.data.tempPassword ?? password.trim(), displayName: displayName.trim() });
    } catch (err) {
      setError(friendlyError(err, 'Could not create the account.'));
    } finally {
      setBusy(false);
    }
  }

  async function sendActivation() {
    if (!created) return;
    setSending(true);
    setSendErr(null);
    try {
      await sendActivationEmail({ uid: created.uid, password: created.password });
      setSentTo(created.email);
    } catch (err) {
      setSendErr(friendlyError(err, 'Could not send the activation email.'));
    } finally {
      setSending(false);
    }
  }

  return (
    <Modal open onClose={onClose} title="Add user">
      {created ? (
        <div className="space-y-4 text-sm">
          <div className="rounded-md bg-green-50 px-3 py-2 text-green-800">
            <strong>{created.displayName}</strong> was created. Share these sign-in details:
          </div>
          <dl className="rounded-md border border-watch-100 bg-watch-50 px-3 py-2">
            <div className="flex justify-between py-0.5">
              <dt className="text-slate-500">Email</dt>
              <dd className="font-medium text-watch-900">{created.email}</dd>
            </div>
            <div className="flex justify-between py-0.5">
              <dt className="text-slate-500">Temporary password</dt>
              <dd className="font-mono font-medium text-watch-900">{created.password}</dd>
            </div>
          </dl>
          <p className="text-xs text-slate-500">
            They’ll be prompted to set their own password the first time they sign in.
          </p>

          {/* Activation email (sendActivationEmail) — sign-in address + this temp password */}
          <div className="rounded-md border border-watch-100 bg-watch-50 px-3 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm text-watch-800">
                Email <strong>{created.email}</strong> an activation message with these credentials.
              </div>
              <Button variant="primary" onClick={sendActivation} disabled={sending || !!sentTo}>
                {sentTo ? 'Sent ✓' : sending ? 'Sending…' : 'Send activation email'}
              </Button>
            </div>
            <p className="mt-1.5 text-xs text-slate-500">
              Sends their sign-in email and this temporary password, and tells them to set their own password at first sign-in.
            </p>
            {sentTo && <p className="mt-1 text-xs text-green-700">Activation email sent to {sentTo}.</p>}
            {sendErr && <p className="mt-1 text-xs text-red-700">{sendErr}</p>}
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={reset}>Add another</Button>
            <Button variant="primary" onClick={onClose}>Done</Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</div>}
          <Field label="Full name">
            <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
          </Field>
          <Field label="Email">
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Role">
              <Select value={role} onChange={(e) => setRole(e.target.value as Role)}>
                {assignableRoles.map((r) => (
                  <option key={r} value={r}>
                    {roleLabels[r]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Rank" hint='e.g. "Deputy"'>
              <Input value={rank} onChange={(e) => setRank(e.target.value)} />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Agency">
              <Input value={agency} onChange={(e) => setAgency(e.target.value)} />
            </Field>
            <Field label="Phone">
              <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} onBlur={() => setPhone(formatPhone(phone))} />
            </Field>
          </div>
          <Field label="Temporary password" hint="Generated for this account — they’ll change it on first sign-in. Generate makes another; you can type your own (at least 8 characters).">
            <div className="flex gap-2">
              <Input value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} className="flex-1 font-mono" />
              <Button type="button" variant="secondary" onClick={() => setPassword(randomPassword())}>
                Generate
              </Button>
            </div>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? 'Creating…' : 'Create user'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

const adminDeleteAccount = httpsCallable<{ uid: string }, { ok: boolean }>(functions, 'adminDeleteAccount');

/**
 * PERMANENT account deletion — deliberately hard to do by accident: the admin
 * must read the consequences, check an acknowledgment, AND type DELETE before
 * the button arms. The server (adminDeleteAccount) enforces the real guards:
 * admin-only, never self, never a platform owner, same-tenant, rank ladder.
 * Training/schedule records under the person's name are intentionally kept.
 */
function DeleteAccountModal({ user, onClose }: { user: WithId<UserDoc>; onClose: () => void }) {
  const [typed, setTyped] = useState('');
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const armed = typed === 'DELETE' && ack;

  async function doDelete() {
    setBusy(true);
    setError(null);
    try {
      await adminDeleteAccount({ uid: user.id });
      onClose();
    } catch (err) {
      setError(friendlyError(err, 'The account could not be deleted.'));
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={`Permanently delete — ${user.displayName}`}>
      <div className="space-y-4">
        {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</div>}
        <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2.5 text-sm text-red-900">
          <div className="font-semibold">⚠ This permanently deletes {user.displayName}&apos;s account ({user.email}).</div>
          <ul className="ml-4 mt-1 list-disc space-y-0.5">
            <li>Their sign-in is removed <strong>immediately</strong> and cannot be restored.</li>
            <li>This cannot be undone — a new account would start from scratch.</li>
            <li>Training and schedule records under their name remain on file (official records survive the account).</li>
          </ul>
          <p className="mt-1.5">
            If they may return, <strong>Deactivate</strong> or <strong>Suspend</strong> instead — both are reversible.
          </p>
        </div>
        <label className="flex items-start gap-2 text-sm text-watch-900">
          <input type="checkbox" className="mt-0.5" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          <span>I understand this is permanent and cannot be undone.</span>
        </label>
        <Field label={`Type DELETE to confirm`}>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="DELETE" style={{ width: '10rem' }} />
        </Field>
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={!armed || busy} onClick={doDelete}>
            {busy ? 'Deleting…' : 'Permanently delete account'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Manage a member's qualifications. Admins can verify/add or remove ANY
 * qualification regardless of whether the member claimed it. All instructor
 * certs share one FDLE expiration (3/31 of the cert year) — verifying an
 * instructor cert requires that year to be set. Role Player is dateless and
 * needs no verification (just present/absent).
 */
function QualificationsModal({ user, onClose }: { user: WithId<UserDoc>; onClose: () => void }) {
  const { firebaseUser } = useAuth();
  const settings = useGlobalSettings();
  const certPortal = settings?.jurisdiction ? CERT_PORTALS[settings.jurisdiction] : undefined;
  // Seeded through trustedQualifications(): `persist` below rebuilds
  // verifiedQualKeys from these flags, so a flag the member set on their own
  // (member-writable array) must never ride along into the staff-only list.
  const [quals, setQuals] = useState<Qualification[]>(() => trustedQualifications(user));
  const [certYear, setCertYear] = useState<string>(
    user.instructorCertExpires ? String(certYearOf(user.instructorCertExpires)) : ''
  );
  // CPR instructor card date (yyyy-mm-dd) — the extra gate for First Aid / CPR.
  const [cprDate, setCprDate] = useState<string>(
    user.cprInstructorExpires ? toDateInputValue(user.cprInstructorExpires.toDate()) : ''
  );
  const [error, setError] = useState<string | null>(null);
  const [savedCert, setSavedCert] = useState(false);
  const [savedCpr, setSavedCpr] = useState(false);
  // Reveals the CPR strip on an UNCLAIMED First Aid row — an admin adding the
  // qual directly still has to record the CPR expiration before verifying.
  const [cprOpen, setCprOpen] = useState(false);

  const yearNum = parseInt(certYear, 10);
  const certValid = yearNum >= 2000 && yearNum <= 2100;
  const cprAsDate = /^\d{4}-\d{2}-\d{2}$/.test(cprDate) ? combineDateTime(cprDate, '00:00') : null;
  const cprValid = cprAsDate !== null && !Number.isNaN(cprAsDate.getTime());
  // The users rule blocks ADDING to your own verifiedQualKeys (no self-verification;
  // removal is fine) — say so instead of letting the write be denied.
  const isSelf = user.id === firebaseUser?.uid;
  const SELF_VERIFY_MSG = 'You can’t verify your own qualifications — another staff member has to do it.';

  async function persist(rawNext: Qualification[], alsoSetCert: boolean, alsoSetCpr = false) {
    // Drop any orphaned keys from old model versions so they don't linger.
    const next = rawNext.filter((q) => q.key in QUALIFICATION_LABELS);
    const verifiedQualKeys = next.filter((q) => q.verified).map((q) => q.key);
    const patch: Record<string, unknown> = { qualifications: next, verifiedQualKeys, updatedAt: serverTimestamp() };
    if (alsoSetCert && certValid) patch.instructorCertExpires = tsFromDate(march31(yearNum));
    if (alsoSetCpr && cprValid) patch.cprInstructorExpires = tsFromDate(cprAsDate!);
    await updateDoc(doc(db, 'users', user.id), patch);
    setQuals(next);
  }

  async function saveCert() {
    if (!certValid) {
      setError('Enter a valid 4-digit cert year (expiration is 3/31 of that year).');
      return;
    }
    setError(null);
    try {
      await updateDoc(doc(db, 'users', user.id), {
        instructorCertExpires: tsFromDate(march31(yearNum)),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      setError(`Could not save the cert year: ${friendlyError(err, 'unknown error')}`);
      return;
    }
    await logAudit(firebaseUser!.uid, 'qualification.set_expiration', 'user', user.id, `Cert expiration 3/31/${yearNum} for ${user.displayName}`);
    setSavedCert(true);
    setTimeout(() => setSavedCert(false), 2000);
  }

  async function saveCpr() {
    if (!cprValid) {
      setError('Enter a valid CPR instructor expiration date.');
      return;
    }
    setError(null);
    try {
      await updateDoc(doc(db, 'users', user.id), {
        cprInstructorExpires: tsFromDate(cprAsDate!),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      setError(`Could not save the CPR date: ${friendlyError(err, 'unknown error')}`);
      return;
    }
    await logAudit(firebaseUser!.uid, 'qualification.set_cpr_expiration', 'user', user.id, `CPR instructor expiration ${cprDate} for ${user.displayName}`);
    setSavedCpr(true);
    setTimeout(() => setSavedCpr(false), 2000);
  }

  async function setQual(key: QualificationKey, on: boolean) {
    const instructor = isInstructorQual(key);
    if (on && isSelf) {
      setError(SELF_VERIFY_MSG);
      return;
    }
    if (on && instructor && !certValid) {
      setError('Set the certification expiration year first — instructor certs need it.');
      return;
    }
    // First Aid / CPR has a SECOND gate: the verifier must confirm the member
    // is a current CPR instructor by recording that card's expiration date.
    // On an unclaimed row the field is hidden — reveal it instead of dead-ending.
    if (on && key === 'first_aid' && !cprValid) {
      setCprOpen(true);
      setError('Enter their CPR instructor expiration date below, then Verify — First Aid / CPR requires confirming a current CPR instructor cert.');
      return;
    }
    setError(null);
    const existing = quals.find((q) => q.key === key);
    const next: Qualification[] = on
      ? existing
        ? quals.map((q) => (q.key === key ? { ...q, verified: true, verifiedBy: firebaseUser!.uid } : q))
        : [...quals, { key, label: QUALIFICATION_LABELS[key], verified: true, verifiedBy: firebaseUser!.uid }]
      : quals.filter((q) => q.key !== key);
    try {
      await persist(next, on && instructor, on && key === 'first_aid');
    } catch (err) {
      // Was an unhandled rejection: the row just sat there, apparently ignored.
      setError(`Could not ${on ? 'verify' : 'remove'} ${QUALIFICATION_LABELS[key]}: ${friendlyError(err, 'unknown error')}`);
      return;
    }
    await logAudit(
      firebaseUser!.uid,
      on ? 'qualification.verify' : 'qualification.remove',
      'user',
      user.id,
      `${on ? 'Verified' : 'Removed'} ${QUALIFICATION_LABELS[key]} for ${user.displayName}`
    );
  }

  return (
    <Modal open onClose={onClose} title={`Qualifications — ${user.displayName}`}>
      <div className="space-y-4">
        {/* DOB right under the name — the verifier matches it against ATMS. */}
        <div className="-mt-2 text-sm text-slate-500">
          Date of birth:{' '}
          {user.dob ? (
            <strong className="text-watch-900">
              {(() => { const [y, m, d] = user.dob.split('-').map(Number); return `${m}/${d}/${y}`; })()}
            </strong>
          ) : (
            <span className="font-medium text-amber-700">not on file — they&apos;ll be asked at next sign-in</span>
          )}
        </div>
        {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</div>}
        {isSelf && <div className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">{SELF_VERIFY_MSG} You can still remove one.</div>}

        {/* Single FDLE instructor-cert expiration (governs every instructor cert below) */}
        <div className="rounded-md border border-watch-100 bg-watch-50 px-3 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-medium text-watch-800">FDLE instructor certification expiration</div>
            {certPortal && (
              // Jurisdiction-specific records portal (CERT_PORTALS) — FL gets
              // ATMS; other states plug in their own entry, 'neutral' shows none.
              <a
                href={certPortal.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-medium text-bifrost-700 hover:underline"
              >
                {certPortal.label} ↗
              </a>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Always 3/31 of the cert year, renewed every four years. Required to verify any instructor cert.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-slate-600">
              Current:{' '}
              <strong className="text-watch-900">
                {user.instructorCertExpires ? `3/31/${certYearOf(user.instructorCertExpires)}` : 'not set'}
              </strong>
            </span>
            <label className="flex items-center gap-1.5 text-xs text-slate-500">
              Cert year
              <Input type="number" min={2000} max={2100} placeholder="2027" value={certYear} onChange={(e) => setCertYear(e.target.value)} style={{ width: '6rem' }} />
            </label>
            <Button variant="secondary" disabled={!certYear} onClick={saveCert}>
              Save
            </Button>
            {savedCert && <span className="text-xs text-green-700">Saved.</span>}
          </div>
        </div>

        {/* One panel, three aligned columns (name | status | actions) — fixed
            column widths keep every badge and button vertically ranked instead
            of wrapping raggedly under long qualification names. Only pending
            claims get the loud primary Verify; adding an UNCLAIMED qual is the
            rare admin path and stays quiet. */}
        <ul className="divide-y divide-watch-100 overflow-hidden rounded-lg border border-watch-100">
          {(Object.keys(QUALIFICATION_LABELS) as QualificationKey[]).map((key) => {
            const q = quals.find((x) => x.key === key);
            const instructor = isInstructorQual(key);
            return (
              <li
                key={key}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-3 py-2.5 text-sm sm:grid-cols-[minmax(0,1fr)_9.5rem_10.5rem]"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium text-watch-800">{QUALIFICATION_LABELS[key]}</span>
                  {!instructor && <span className="block text-xs text-slate-400">No expiration date</span>}
                  {instructor && q?.verified && user.instructorCertExpires && (
                    <span className="block text-xs text-slate-500">Expires 3/31/{certYearOf(user.instructorCertExpires)}</span>
                  )}
                </span>
                <span className="justify-self-start sm:justify-self-end">
                  {q ? (
                    q.verified ? (
                      <Badge tone="green">Verified</Badge>
                    ) : (
                      <Badge tone="amber">Claimed — pending</Badge>
                    )
                  ) : (
                    <Badge tone="slate">Not on file</Badge>
                  )}
                </span>
                <span className="col-span-2 flex items-center justify-end gap-1.5 sm:col-span-1">
                  {q && !q.verified && (
                    <Button variant="primary" className="!px-2.5 !py-1 text-xs" disabled={isSelf} title={isSelf ? SELF_VERIFY_MSG : undefined} onClick={() => setQual(key, true)}>
                      Verify
                    </Button>
                  )}
                  {!q && (
                    <Button variant="secondary" className="!px-2.5 !py-1 text-xs" disabled={isSelf} title={isSelf ? SELF_VERIFY_MSG : undefined} onClick={() => setQual(key, true)}>
                      Add &amp; verify
                    </Button>
                  )}
                  {q && (
                    <Button variant="ghost" className="!px-2.5 !py-1 text-xs" onClick={() => setQual(key, false)}>
                      Remove
                    </Button>
                  )}
                </span>
                {key === 'first_aid' && (q || cprOpen) && (
                  // CPR gate lives right on the row it gates — shown only once
                  // the member has First Aid / CPR on file; the Verify above
                  // refuses until this date is set (current CPR instructor first).
                  <div className="col-span-2 flex flex-wrap items-center gap-2 border-t border-watch-100 pt-2 text-xs sm:col-span-3">
                    <span className={cprValid ? 'text-slate-500' : 'font-medium text-amber-700'}>
                      CPR instructor cert expires
                    </span>
                    <Input type="date" value={cprDate} onChange={(e) => setCprDate(e.target.value)} style={{ width: '10rem' }} />
                    <Button variant="secondary" className="!px-2.5 !py-1 text-xs" disabled={!cprDate} onClick={saveCpr}>
                      Save
                    </Button>
                    {savedCpr && <span className="text-green-700">Saved.</span>}
                    {/* Host check: this field is member-writable, so only render it as a
                        clickable link when it's genuinely our Storage bucket — never a
                        javascript:/phishing URL an admin would click on trust. */}
                    {user.cprCardUrl?.startsWith('https://firebasestorage.googleapis.com/') && (
                      <a
                        href={user.cprCardUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-bifrost-700 hover:underline"
                      >
                        View CPR card ↗
                      </a>
                    )}
                    {!user.cprCardUrl && user.cprCardWaiver && (
                      <span className="w-full font-medium text-amber-700">
                        No card uploaded — the member asks staff to confirm from college records. DENY the claim if no
                        card is on record.
                      </span>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}

/** At-a-glance profile (click a name). Sergeant+ set the Affiliation here —
 *  members see it on their profile but can't change it. */
function ProfileCard({ user, roleLabel, onClose }: { user: WithId<UserDoc>; roleLabel: string; onClose: () => void }) {
  const { firebaseUser } = useAuth();
  const settings = useGlobalSettings();
  const options = [...new Set([...(settings?.affiliations ?? []), ...(user.affiliation ? [user.affiliation] : [])])];
  const [affiliation, setAffiliation] = useState(user.affiliation ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const quals = trustedQualifications(user);
  const row = (label: string, value: React.ReactNode) => (
    <div className="grid grid-cols-[9rem_1fr] gap-2 py-1">
      <dt className="text-slate-500">{label}</dt>
      <dd className="min-w-0 break-words text-watch-900">{value || <span className="text-slate-400">—</span>}</dd>
    </div>
  );

  async function saveAffiliation() {
    setBusy(true);
    setMsg(null);
    try {
      await updateDoc(doc(db, 'users', user.id), {
        affiliation: affiliation ? affiliation : deleteField(),
        updatedAt: serverTimestamp(),
      });
      await logAudit(firebaseUser!.uid, 'user.affiliation', 'user', user.id, `Affiliation for ${user.displayName}: ${affiliation || 'cleared'}`);
      setMsg('Saved.');
    } catch (err) {
      setMsg(friendlyError(err, 'Could not save.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={busy ? () => {} : onClose} title={user.lastName ? `${user.lastName}, ${user.firstName ?? ''}` : user.displayName}>
      <dl className="divide-y divide-watch-50 text-sm">
        {row('Rank', user.rank)}
        {row('Agency', user.agency)}
        {row('Role', roleLabel)}
        {row('Account', <Badge tone={user.status === 'active' ? 'green' : user.status === 'suspended' ? 'red' : 'slate'}>{user.status}</Badge>)}
        {row('Sign-in email', <a className="text-bifrost-700 hover:underline" href={`mailto:${user.email}`}>{user.email}</a>)}
        {user.notificationEmail && row('Notification email', <>{user.notificationEmail}{user.notificationEmailVerified ? '' : ' (not verified)'}</>)}
        {row('Phone', user.phone ? <a className="text-bifrost-700 hover:underline" href={`tel:${user.phone.replace(/[^\d+]/g, '')}`}>{formatPhone(user.phone)}</a> : null)}
        {row('Cert expires', user.instructorCertExpires ? `3/31/${certYearOf(user.instructorCertExpires)}` : null)}
        {row('Qualifications', quals.length ? (
          <div className="flex flex-wrap gap-1">
            {quals.map((q) => <Badge key={q.key} tone={q.verified ? 'green' : 'amber'}>{QUALIFICATION_LABELS[q.key]}{q.verified ? '' : ' ⏳'}</Badge>)}
          </div>
        ) : null)}
        {row('Member since', (user.createdAt as { toDate?: () => Date } | undefined)?.toDate?.().toLocaleDateString())}
      </dl>
      <div className="mt-4 rounded-md border border-watch-100 bg-watch-50 p-3">
        <Field label="Affiliation" hint={options.length ? 'Organization holding their General Instructor certificate.' : 'Add the list under Admin → Org Settings → Affiliations.'}>
          <div className="flex gap-2">
            <Select value={affiliation} onChange={(e) => { setAffiliation(e.target.value); setMsg(null); }} disabled={busy}>
              <option value="">— not set —</option>
              {options.map((o) => <option key={o} value={o}>{o}</option>)}
            </Select>
            <Button variant="secondary" disabled={busy || affiliation === (user.affiliation ?? '')} onClick={saveAffiliation}>Save</Button>
          </div>
        </Field>
        {msg && <p className="mt-1 text-xs text-slate-600">{msg}</p>}
      </div>
      <div className="mt-4 flex justify-end"><Button variant="primary" onClick={onClose}>Close</Button></div>
    </Modal>
  );
}
