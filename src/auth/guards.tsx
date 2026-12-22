/**
 * Route guards. RequireAuth gates sign-in + account status; RequireStaff and
 * RequireAdmin layer the RBAC matrix on top (UI-level only — firestore.rules
 * is the real enforcement).
 */
import React, { useEffect } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import type { User as FirebaseUser } from 'firebase/auth';
import { useAuth } from './AuthContext';
import { useOrg } from '../lib/useOrg';
import { can } from '../lib/rbac';
import { Spinner } from '../components/ui';
import { rememberReturnTo } from './returnTo';

/**
 * Email verification applies to the SELF-SIGNUP funnel only: password accounts
 * still outside any org. It proves deliverability before an organization
 * relies on the address. Never applied once an org holds the account
 * (admin-created members were provisioned deliberately) and never to OAuth
 * sign-ins. Shared with AwaitingOrgPage, which lives outside RequireAuth and
 * must not let an unverified account apply a join code.
 */
export function needsEmailVerification(firebaseUser: FirebaseUser, profile: { orgId?: string | null }): boolean {
  const passwordOnly =
    firebaseUser.providerData.length === 1 && firebaseUser.providerData[0]?.providerId === 'password';
  return !profile.orgId && passwordOnly && !firebaseUser.emailVerified;
}

/** Redirect to a one-time step, remembering the page (and email-link query) it interrupted. */
function ToStep({ path }: { path: string }) {
  const location = useLocation();
  useEffect(() => rememberReturnTo(location), [location]);
  return <Navigate to={path} replace />;
}

export function RequireAuth() {
  const { firebaseUser, profile, loading, platformOwner } = useAuth();
  const { data: org } = useOrg();
  const location = useLocation();

  if (loading) return <FullPageSpinner />;
  if (!firebaseUser) return <Navigate to="/signin" state={{ from: location }} replace />;
  if (profile && (profile.status === 'inactive' || profile.status === 'suspended')) return <Navigate to="/signin" replace />;
  // Org-level suspension locks out every member (the platform owner is exempt so
  // they can still operate the Owner Console to lift it). The live useOrg
  // subscription drives this in real time; while the org doc is still loading
  // (org == null) we don't bounce prematurely.
  if (profile?.orgId && org?.status === 'suspended' && !platformOwner) {
    return <Navigate to="/org-suspended" replace />;
  }
  if (!profile) return <Outlet />;
  // A read-only Viewer account lives on ONE page. It skips the onboarding gates
  // below on purpose — no date of birth, rank or password change is ever asked
  // of it (it may not write anything, its own profile included) — and every
  // other route sends it there. The rules + callables enforce read-only; this
  // only keeps the UI honest.
  if (profile.role === 'viewer') return location.pathname === '/viewer' ? <Outlet /> : <Navigate to="/viewer" replace />;
  // Onboarding gates, in priority order. Each gate HOLDS the user on its own
  // page (renders the Outlet there) and never lets a later gate fire — so two
  // outstanding gates can't bounce between each other (e.g. an admin-created
  // account with no DOB + a temp password used to loop /complete-dob ↔
  // /change-password forever, and an unverified self-signup was skipped past
  // /verify-email straight to /awaiting-org by the org gate below).
  const gate = (path: string) => (location.pathname === path ? <Outlet /> : <ToStep path={path} />);
  // Email verification — self-signup funnel only (see needsEmailVerification).
  if (needsEmailVerification(firebaseUser, profile)) return gate('/verify-email');
  // ATMS-verification gate: every account needs a date of birth on file.
  // New registrations collect it up front; accounts that predate the
  // requirement (admin-created and OAuth sign-ups, which never asked)
  // complete it ONCE here on their next sign-in.
  if (!profile.dob) return gate('/complete-dob');
  // No tenant yet (self-registered, domain didn't match an org). A graceful
  // holding screen — not a hard lockout — that auto-resolves once an org is
  // assigned. Checked before 'pending' so an orgless account sees "setting up"
  // rather than "awaiting role approval" (there's no org to approve within yet).
  // (/awaiting-org and /pending live OUTSIDE this guard.)
  if (!profile.orgId) return <Navigate to="/awaiting-org" replace />;
  if (profile.status === 'pending') return <Navigate to="/pending" replace />;
  // Force a password change for admin-created accounts on first sign-in.
  if (profile.mustChangePassword) return gate('/change-password');
  // Force first-time profile completion: rank and a phone number are required
  // (members missing a phone are asked once, on their next sign-in).
  if (!profile.rank || !profile.phone?.trim()) return gate('/welcome');
  return <Outlet />;
}

export function RequireStaff() {
  const { role, loading } = useAuth();
  if (loading) return <FullPageSpinner />;
  if (!can.buildSchedules(role)) return <Navigate to="/" replace />;
  return <Outlet />;
}

export function RequireAdmin() {
  const { role, loading } = useAuth();
  if (loading) return <FullPageSpinner />;
  if (!can.manageOrg(role)) return <Navigate to="/" replace />;
  return <Outlet />;
}

/** The read-only Staffing page: Viewer accounts, plus the platform owner (preview). */
export function RequireViewerPage() {
  const { role, platformOwner, loading } = useAuth();
  if (loading) return <FullPageSpinner />;
  if (!can.viewViewerPage(role, platformOwner)) return <Navigate to="/" replace />;
  return <Outlet />;
}

/** Platform owner only (HEIMDALL operator) — cross-org owner console. */
export function RequirePlatformOwner() {
  const { platformOwner, loading } = useAuth();
  if (loading) return <FullPageSpinner />;
  if (!platformOwner) return <Navigate to="/" replace />;
  return <Outlet />;
}

/** Also used by the holding pages outside RequireAuth while auth resolves. */
export function FullPageSpinner() {
  return (
    <div className="flex h-screen items-center justify-center bg-watch-950">
      <Spinner className="text-bifrost-400" />
    </div>
  );
}
