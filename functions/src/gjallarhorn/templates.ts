/**
 * Gjallarhorn email templates — HEIMDALL-branded HTML + plaintext.
 * A small string-template helper, deliberately not a templating dependency.
 * Header carries the Gjallarhorn horn mark; footer signs every message
 * "Sounded by Gjallarhorn · HEIMDALL".
 */

const BRAND_NAVY = '#16203a';
const BRAND_AMBER = '#d99320';

/**
 * Brand mark for email headers — hosted PNG (Gmail and many clients strip
 * inline SVG; a hosted image renders reliably and degrades to alt text).
 */
const MARK_IMG = `<img src="https://heimdallscheduling.com/brand/heimdall-mark.png" width="42" height="30" alt="" style="display:block;border:0;" />`;

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Branded sender for every outbound email (mailer.ts falls back to it when a
 * queue doc carries no `from`) — the domain is verified in Resend (SPF/DKIM via
 * Cloudflare), so this sends cleanly.
 */
export const MAIL_FROM = 'HEIMDALL Scheduling <no-reply@heimdallscheduling.com>';
/** Outgoing-email queue consumed by sendQueuedEmail (mailer.ts). The legacy
 *  `mail` collection belonged to the retired Trigger Email extension — never
 *  write there again or the mail silently goes nowhere once it's uninstalled. */
export const MAIL_QUEUE = 'mailQueue';

/**
 * Wrap body content in the HEIMDALL chrome. `bodyHtml` is inserted AS MARKUP —
 * the caller must escapeHtml() every user-controlled value in it (names,
 * titles, notes); `heading`, `ctaLabel` and `orgName` are escaped here.
 * `bodyText` is the plaintext alternative.
 */
export function renderEmail(opts: {
  subject: string;
  heading: string;
  bodyHtml: string;
  bodyText: string;
  ctaLabel?: string;
  ctaUrl?: string;
  orgName?: string;
  /** Per-org logo (settings.logoUrl). Shown in the header when present; the
   *  footer keeps the Heimdall attribution either way. */
  logoUrl?: string;
}): EmailContent {
  const { subject, heading, bodyHtml, bodyText, ctaLabel, ctaUrl, orgName, logoUrl } = opts;
  // Only embed a clean https URL, with quotes neutralized, to prevent any
  // attribute breakout from a pasted logo URL.
  const safeLogo = logoUrl && /^https:\/\/\S+$/.test(logoUrl) ? logoUrl.replace(/"/g, '%22') : '';
  // Header: the org's own logo (prominent) when set, else the Heimdall mark.
  const header = safeLogo
    ? `<table role="presentation" cellpadding="0" cellspacing="0"><tr>
            <td style="vertical-align:middle;padding-right:12px;"><img src="${safeLogo}" alt="" style="display:block;border:0;max-height:38px;width:auto;" /></td>
            <td style="vertical-align:middle;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;color:#f4f6fb;">${escapeHtml(orgName ?? '')}</td>
          </tr></table>`
    : `<table role="presentation" cellpadding="0" cellspacing="0"><tr>
            <td style="vertical-align:middle;padding-right:10px;">${MARK_IMG}</td>
            <td style="vertical-align:middle;font-family:Arial,sans-serif;font-size:18px;letter-spacing:4px;font-weight:bold;color:#f4f6fb;">HEIMDALL</td>
          </tr></table>`;
  // Links can carry a query (…&course=…): escape it for the attribute.
  const safeCta = ctaUrl ? escapeHtml(ctaUrl).replace(/"/g, '%22') : '';
  const cta =
    ctaLabel && ctaUrl
      ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0;"><tr><td style="background:${BRAND_AMBER};border-radius:6px;">
           <a href="${safeCta}" style="display:inline-block;padding:10px 22px;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;color:${BRAND_NAVY};text-decoration:none;">${escapeHtml(ctaLabel)}</a>
         </td></tr></table>`
      : '';

  const html = `<!doctype html>
<html>
<body style="margin:0;padding:0;background:#f4f6fb;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6fb;padding:24px 0;">
    <tr><td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden;">
        <!-- Org / HEIMDALL header -->
        <tr><td style="background:${BRAND_NAVY};padding:18px 28px;">
          ${header}
        </td></tr>
        <!-- Body -->
        <tr><td style="padding:28px;font-family:Arial,sans-serif;color:#1f2a45;">
          <h1 style="margin:0 0 14px;font-size:18px;color:${BRAND_NAVY};">${escapeHtml(heading)}</h1>
          <div style="font-size:14px;line-height:1.6;">${bodyHtml}</div>
          ${cta}
        </td></tr>
        <!-- Footer -->
        <tr><td style="background:#f4f6fb;padding:16px 28px;font-family:Arial,sans-serif;font-size:11px;color:#6f86b5;">
          ${escapeHtml(orgName ?? 'Training Academy')} — automated notification.<br/>
          Sounded by Gjallarhorn · HEIMDALL
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  const text = `${heading}

${bodyText}
${ctaUrl ? `\n${ctaLabel ?? 'Open'}: ${ctaUrl}\n` : ''}
--
${orgName ?? 'Training Academy'}
Sounded by Gjallarhorn · HEIMDALL`;

  return { subject, html, text };
}

/** Render a definition-list style detail block for session emails. */
export function detailRows(rows: [string, string][]): { html: string; text: string } {
  const html = `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:12px 0;border-left:3px solid ${BRAND_AMBER};">
    ${rows
      .map(
        ([k, v]) =>
          `<tr><td style="padding:3px 12px;font-size:13px;color:#6f86b5;white-space:nowrap;">${escapeHtml(k)}</td>
           <td style="padding:3px 0;font-size:13px;color:#1f2a45;">${escapeHtml(v)}</td></tr>`
      )
      .join('')}
  </table>`;
  const text = rows.map(([k, v]) => `  ${k}: ${v}`).join('\n');
  return { html, text };
}
