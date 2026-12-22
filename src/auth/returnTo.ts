/**
 * Where someone was headed when a one-time sign-in step (phone number, new
 * password, date of birth…) interrupted them. Those steps finish at "/", which
 * dropped the page an email link pointed to. Per-tab; RootGate consumes it.
 */
const KEY = 'hd-return-to';
const STEPS = new Set(['/', '/overview', '/verify-email', '/complete-dob', '/change-password', '/welcome']);

export function rememberReturnTo(loc: { pathname: string; search: string; hash: string }): void {
  if (STEPS.has(loc.pathname)) return;
  try { sessionStorage.setItem(KEY, `${loc.pathname}${loc.search}${loc.hash}`); } catch { /* private mode */ }
}

export function peekReturnTo(): string | null {
  try {
    const v = sessionStorage.getItem(KEY);
    return v && /^\/(?!\/)/.test(v) ? v : null; // in-app paths only
  } catch {
    return null;
  }
}

export function clearReturnTo(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* private mode */ }
}
