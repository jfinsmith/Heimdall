/**
 * How To — the in-app user guide. One comprehensive page, organized by role and
 * workflow, with an anchor-linked table of contents. Content documents the REAL
 * product flows (kept in sync as features ship) — when a feature changes, update
 * its section here in the same change.
 */
import React from 'react';
import { PageHeader } from '../components/ui';

/** Grouped table of contents — ids must match the Section ids below. */
const TOC: { group: string; items: { id: string; title: string }[] }[] = [
  {
    group: 'Getting started',
    items: [
      { id: 'account', title: 'Your account & first sign-in' },
      { id: 'profile', title: 'Profile, qualifications & availability' },
    ],
  },
  {
    group: 'For instructors',
    items: [
      { id: 'signups', title: 'Finding & signing up for sessions' },
      { id: 'my-schedule', title: 'My Schedule, reminders & calendar feed' },
    ],
  },
  {
    group: 'Building & staffing a class',
    items: [
      { id: 'academies', title: 'Creating academies (templates & clones)' },
      { id: 'approval', title: 'The approval & publishing workflow' },
      { id: 'builder', title: 'Building the schedule (calendar)' },
      { id: 'staffing', title: 'Staffing: slots, reserves & sign-ups' },
      { id: 'class-calendar', title: 'Class Calendar' },
      { id: 'rooms', title: 'Room reservations' },
    ],
  },
  {
    group: 'Cadet records',
    items: [
      { id: 'roster', title: 'Roster: intake, import & lifecycle' },
      { id: 'attendance', title: 'Attendance rosters & the attendance log' },
      { id: 'gradebook', title: 'Gradebook & FDLE exam rules' },
      { id: 'discipline', title: 'Discipline tracker' },
      { id: 'remediation', title: 'Remediation & Returns (returning cadets)' },
      { id: 'documents', title: 'Documents, letters & reports' },
      { id: 'printing', title: 'Printing guide' },
      { id: 'exports', title: 'Exports (CSV & hours summary)' },
    ],
  },
  {
    group: 'Administration',
    items: [
      { id: 'users', title: 'Users, roles & suspension' },
      { id: 'curriculum', title: 'Curriculum & Hours (per-discipline setup)' },
      { id: 'org-settings', title: 'Org settings, branding & emails' },
      { id: 'billing', title: 'Billing & subscription' },
      { id: 'compliance', title: 'Compliance & data (DPA, FERPA export)' },
    ],
  },
  {
    group: 'Help',
    items: [{ id: 'troubleshooting', title: 'Troubleshooting & support' }],
  },
];

const ROLE_TONES: Record<string, string> = {
  Everyone: 'bg-green-50 text-green-800',
  Instructors: 'bg-sky-50 text-sky-700',
  Staff: 'bg-amber-50 text-amber-800',
  Admins: 'bg-red-50 text-red-700',
};

function Section({ id, title, role, children }: { id: string; title: string; role: keyof typeof ROLE_TONES; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 border-t border-watch-100 pt-6">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold text-watch-900">{title}</h2>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${ROLE_TONES[role]}`}>{role}</span>
        <a href="#contents" className="ml-auto text-xs text-bifrost-700 hover:underline">↑ Contents</a>
      </div>
      <div className="space-y-3 text-sm leading-relaxed text-slate-700">{children}</div>
    </section>
  );
}

function Sub({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="mb-1 mt-4 text-sm font-semibold text-watch-800">{title}</h3>
      <div className="space-y-2">{children}</div>
    </div>
  );
}

const Steps = ({ items }: { items: React.ReactNode[] }) => (
  <ol className="list-decimal space-y-1 pl-5">{items.map((s, i) => <li key={i}>{s}</li>)}</ol>
);
const Tips = ({ items }: { items: React.ReactNode[] }) => (
  <ul className="list-disc space-y-1 pl-5">{items.map((s, i) => <li key={i}>{s}</li>)}</ul>
);
const B = ({ children }: { children: React.ReactNode }) => <strong className="font-semibold text-watch-900">{children}</strong>;

export function HowToPage() {
  return (
    <div className="max-w-3xl">
      <PageHeader kicker="Guide" title="How To — HEIMDALL User Guide" />
      <p className="mb-4 text-sm text-slate-600">
        Everything in one place, organized by role. Use the contents below to jump to a topic — each section links back here.
        Role tags show who each section applies to; admins can do everything staff can, and staff can do everything instructors can.
      </p>

      {/* ── Table of contents ─────────────────────────────────────────────── */}
      <nav id="contents" aria-label="Table of contents" className="scroll-mt-24 rounded-lg border border-watch-100 bg-watch-50/60 p-4">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-watch-600">Contents</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {TOC.map((g) => (
            <div key={g.group}>
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{g.group}</div>
              <ul className="space-y-1">
                {g.items.map((i) => (
                  <li key={i.id}>
                    <a href={`#${i.id}`} className="text-sm text-bifrost-700 hover:underline">{i.title}</a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </nav>

      <div className="mt-6 space-y-8">
        {/* ── Getting started ─────────────────────────────────────────────── */}
        {/* NOTE: self-signup flow = register → verify email → join code (or
            invite link /join/{code}) → org pending queue. */}
        <Section id="account" title="Your account & first sign-in" role="Everyone">
          <Steps items={[
            <>Two ways in: an administrator creates your account (you get an <B>activation email</B> with a temporary password), or you <B>register yourself</B> — with email &amp; password (you&apos;ll <B>verify your email</B> first) or Continue with Google / Microsoft.</>,
            <>Registration asks for your <B>legal first and last name</B> and <B>date of birth</B> — required so the academy can verify your training credentials against state records (ATMS). Accounts created before this requirement (and Google/Microsoft sign-ups) are asked ONCE at sign-in to confirm these details.</>,
            <>Self-registered? Enter your academy&apos;s <B>join code</B> (from your welcome email — or just tap the invite link, which fills it in for you; email &amp; password sign-ups verify their email first and the code is then applied automatically). Signing up with Google or Microsoft on a work email your academy registered skips the code entirely. Until an administrator approves you, you&apos;ll see a waiting screen — if the request isn&apos;t approved you&apos;re returned to the join-code screen with a note. Accounts never linked to an organization are removed after 30 days.</>,
            <>Complete the <B>welcome profile</B> (name, rank, phone) and claim any instructor qualifications you hold (an admin verifies them before they count).</>,
          ]} />
          <Tips items={[
            <>Forgot your password? Use <B>Forgot password?</B> on the sign-in page — a reset email is sent to your account address. Never register a second account: a failed sign-in offers a one-click <B>Email me a password reset link</B> button right under the error.</>,
            <>If your account was created but you never got the email, ask an admin to re-send the activation from <B>Admin → Users &amp; Roles</B>.</>,
          ]} />
        </Section>

        <Section id="profile" title="Profile, qualifications & availability" role="Everyone">
          <Sub title="Qualifications & instructor certification">
            <p>
              Profile has three tabs — <B>Profile</B> (contact info, notification email, password, unavailable days), <B>Notifications</B>, and <B>Qualifications</B>, which carries a red <B>!</B> until you&apos;ve claimed at least one qualification. Open the <B>Qualifications</B> tab to claim what you hold (General Instructor, Handgun, Defensive Tactics, Vehicle Ops, First Aid, Role Player…).
              Claims start unverified — an admin verifies them under <B>Admin → Users &amp; Roles</B>. Claiming
              <B> First Aid / CPR</B> asks for your CPR card&apos;s expiration date and a photo of the card (name and
              date visible); if you can&apos;t upload one, you can ask staff to confirm from college records — but the
              request is denied if no card is on file. All FDLE instructor certs share one
              <B> certification expiration date</B> on your profile; when it lapses, you can&apos;t be reserved or sign up for qualified slots until it&apos;s renewed.
              Removing a qualification takes effect immediately — a verified one asks you to confirm first, because a coordinator has to re-verify it to get it back.
            </p>
          </Sub>
          <Sub title="Unavailable days">
            <p>
              Mark days you can&apos;t teach under <B>Profile → Unavailable days</B>. Browse Open Sessions hides sessions on those days by default
              (a toggle shows them again). This is advisory — it never blocks staff from reserving you, so tell your coordinator too.
            </p>
          </Sub>
          <Sub title="Notification email">
            <p>
              All schedule notifications go to <B>one</B> address — your sign-in email by default. If your agency inbox
              filters outside mail, add a personal address under <B>Profile → Notification email</B>: we email a 6-digit
              code to the new address, you enter it, and from then on notifications deliver there instead. Sign-in and
              password emails always use your sign-in address.
            </p>
          </Sub>
          <Sub title="Email preferences">
            <p>
              On the <B>Profile → Notifications</B> tab, un-check any email category you don&apos;t want (sign-up
              confirmations, course announcements, weekly digest…). Muting stops the email only — the in-app bell still
              shows everything. Time-critical emails (schedule changes, reservation requests, account notices) are
              always on, and the list only shows categories your rank can receive.
            </p>
          </Sub>
          <Sub title="Curriculum notifications">
            <p>
              You&apos;re subscribed to every discipline&apos;s course-opening call-outs by default. On the <B>Profile → Notifications</B> tab,
              un-check any discipline (e.g. Corrections, if you only teach Law Enforcement) to silence its announcements across bell and email.
              Your own assignments, reminders, and account notices always come through regardless.
            </p>
          </Sub>
        </Section>

        {/* ── Instructors ────────────────────────────────────────────────── */}
        <Section id="signups" title="Finding & signing up for sessions" role="Instructors">
          <Steps items={[
            <>Open <B>Browse Open Sessions</B>. The <B>Calendar</B> view opens first — each block shows its start time, hours (e.g. 0700–1230), class, instructor-slot fill, and room, colored by academy. Under <B>Which class do you want to see?</B>, tap a class button to show only that class, or <B>All classes</B> for everything; the number is how many sessions you can fill. Flip to <B>List</B> for a day-grouped list (Today/Tomorrow called out) — your choice is remembered.</>,
            <>Coming from a <B>“Sign-ups open” email</B>? Its button opens the calendar on the right month, showing only that class, with the course from the email in <B>gold</B>. The gold box at the top lists each date — tap one to see the details and sign up.</>,
            <>Pick a session and <B>Sign up</B> for an open slot. Slots that require a qualification you don&apos;t hold (verified + unexpired) are blocked.</>,
            <>If the slot is full, you can <B>join the waitlist</B> — when someone withdraws you&apos;re promoted automatically (re-checked for conflicts and certification at that moment) and notified. If a slot fills at the moment you tap Sign up, the session details open so the waitlist button is right there.</>,
            <>Withdraw from a session from the session detail or <B>My Schedule</B> — both ask you to confirm (on a waitlist the button reads <B>Leave waitlist</B>). Lead-instructor withdrawals alert command. You can&apos;t withdraw from a session that has already been taught.</>,
            <>If a coordinator <B>reserves</B> you into a slot, it appears in My Schedule highlighted amber with two buttons: <B>I&apos;m available ✓</B> (confirms — the coordinator is notified) or <B>Not available</B> (removes you from the slot and notifies them). No hunting for the course to sign yourself up.</>,
          ]} />
          <Tips items={[
            <>Sign-ups only open when the coordinator opens the course — <B>Scheduled</B> means visible but not yet open.</>,
            <>Double-booking is blocked: you can&apos;t sign up for a session that overlaps one you already hold.</>,
            <>If your FDLE instructor certification year is missing or has passed, Browse shows a notice and hides instructor-qualified slots until you update it under <B>Profile → Qualifications</B>.</>,
          ]} />
        </Section>

        <Section id="my-schedule" title="My Schedule, reminders & calendar feed" role="Instructors">
          <p>
            <B>My Schedule</B> lists your upcoming assignments and your past ones (most recent first). Email reminders arrive before each assignment — set your preferred
            lead time in <B>Profile → Notifications</B> (your org sets the default). Reminders go out once each morning, so the lead time is 24 to 168 hours. The <B>calendar feed (ICS)</B> link on My Schedule
            subscribes your phone/Outlook/Google calendar to your assignments so they stay in sync automatically — treat that link like a password
            (if your phone won&apos;t copy it automatically, a box appears with the link to copy by hand). A reservation you haven&apos;t answered yet shows amber
            on the calendar view and appears in the feed as <B>PENDING</B> until you confirm.
          </p>
          <p>
            The <B>Gjallarhorn bell</B> (top right) shows your latest notifications with category colors and timestamps — clicking View
            marks one read and takes you to the source. <B>View all notifications</B> opens the full feed, grouped by day and filterable
            by category or unread state, with one-click mark-all-read.
          </p>
        </Section>

        {/* ── Building & staffing ────────────────────────────────────────── */}
        <Section id="academies" title="Creating academies (templates & clones)" role="Staff">
          <Sub title="From a quarterly template">
            <Steps items={[
              <>Go to <B>CADRE → Academies</B> and expand <B>Schedule templates</B> at the bottom (collapsed by default). Templates are grouped by discipline (Jan/Apr/Jul/Oct starts).</>,
              <>Pick a template → <B>Use template</B> → set the class name, short name (e.g. &quot;LE 133&quot;), start date, and a <B>calendar color</B> for the new cohort (defaults to the next unused color — the template&apos;s color is not inherited, so cohorts stay distinguishable). Every session shifts to the new dates automatically.</>,
              <>The template&apos;s <B>default room, per-course rooms, coordinators, and settings all carry over</B>. The clone lands as a <B>draft</B> — staffing does not copy, the FDLE sequence number is intentionally blank (it&apos;s per-cohort), and approval resets.</>,
              <>If any copied session lands in a <B>room another class or reservation already holds</B>, or on a <B>holiday</B>, the builder shows a red alert at the top listing each one with a &quot;show on calendar&quot; jump that pulses the day red so it&apos;s easy to spot — fix those days first.</>,
            ]} />
          </Sub>
          <Sub title="Cloning a past class">
            <p>Cloning an existing academy works the same way — from the Academies list or the <B>Clone</B> button in the builder header. The clone dialog also offers <B>Schedule template</B>: instead of a new class, the copy lands under Schedule templates as a reusable base for future “Use template” starts. Sign-ups, as-taught write-in instructors, and any public-link settings are <B>not</B> copied (create a fresh public link on the clone). After the copy, HEIMDALL flags any cloned session whose <B>room is already booked</B> by another class, and any that landed on holidays — fix those days in the builder. Class dates can be corrected any time under <B>Edit academy</B> — changing them adjusts the academy&apos;s window (and printed program dates) but never moves scheduled sessions.</p>
          </Sub>
          <Tips items={[
            <>Templates are <B>sandboxes</B>: their sessions never appear on the master or rooms calendars, never book or conflict with real rooms, and you can&apos;t reserve instructors into them — the slot pattern (roles, counts, qualifications) is what carries into each new academy.</>,
            <>When creating a new academy or template, the <B>end date auto-fills</B> from the curriculum&apos;s hours (~40/week, ending on a Friday) — type your own date to override it.</>,
            <><B>Delete</B> appears only for a <B>sergeant or above</B>, and for the coordinator who <B>created</B> that class or template — everyone else archives instead. Deleting requires typing <B>DELETE</B> — it permanently removes the class, its sessions, the cadet roster (grades, discipline, attendance log), filed reports, the Limbo plan, and the public class link. <B>Archive</B> instead to keep the record; <B>Unarchive</B> restores the class to the status it had when archived (a draft comes back as a draft). An archived class is <B>shelved</B>: it leaves Browse Open Sessions and the Staffing Board, instructors can no longer sign up for it, and it sends no reminders, staffing alerts, or digest lines.</>,
            <>The Academies list is grouped by <B>curriculum</B> (chronological within each group); the ↑/↓ arrows on a group header reorder the groups — saved as YOUR personal order.</>,
          ]} />
          <Sub title="Public class link">
            <p>
              In the builder, the <B>Public class link</B> panel creates a view-only link for cadets and other
              interested parties. The link opens behind a simple access code — the digits of the class (LE 132 → <B>132</B>) —
              and shows the printable training schedule. Optionally set an <B>academic password</B> to enable an
              &quot;Academic information&quot; section with the read-only gradebook and discipline (only cadets with actual
              entries are listed). Everything is read-only, the link can be regenerated or disabled anytime, and no
              contact info, IDs, or dates of birth are ever exposed.
            </p>
          </Sub>
        </Section>

        <Section id="approval" title="The approval & publishing workflow" role="Staff">
          <Steps items={[
            <>Build the schedule as a <B>draft</B> — drafts are invisible to instructors.</>,
            <>From the builder, <B>Submit for approval</B> and pick the reviewing sergeant.</>,
            <>Each stage has ONE approver: the assigned <B>sergeant</B>, then the <B>lieutenant</B>, then the <B>captain — who alone gives final approval</B>. Each approver gets a notification and an entry in their <B>Overview → Pending your approval</B> queue; the lieutenant can fast-track past the sergeant step. Any current approver can instead <B>Request changes</B> with a note — the submitter is notified, fixes the schedule, and resubmits.</>,
            <>Once approved, <B>Publish</B> makes the calendar visible. Publishing is hard-gated: an unapproved academy cannot be published, and course sign-ups stay closed until you open each course (see Staffing). <B>Unpublish</B> asks you to confirm, then hides every visible session again (fully-staffed ones included) and closes all sign-ups — publishing again does <B>not</B> re-open them, so open each course for sign-up again. Opening a course&apos;s sign-ups covers only its <B>upcoming</B> days (the confirmation states the exact count) and is never offered on a day that has already passed.</>,
          ]} />
        </Section>

        <Section id="builder" title="Building the schedule (calendar)" role="Staff">
          <Sub title="Creating sessions">
            <Steps items={[
              <>Open the academy → the calendar. Click/drag a time range to create a session; drag or resize existing blocks to move them (conflicts with a published class&apos;s room block the move; conflicts with a draft&apos;s room warn and let you proceed). Moving a session that has sign-ups doesn&apos;t email anyone immediately: the notice waits for a <B>quiet period</B> (5 minutes by default, Admin → Gjallarhorn) and then sends ONE email describing the net change — so a drag-and-correct never sends two contradictory emails, and a drag-and-undo sends nothing. The builder shows a &quot;notice queued&quot; card while it waits. If someone signs up or withdraws while you have a session open in the editor, Save is refused so their change isn&apos;t overwritten — close and reopen the session, then make your edit.</>,
              <>Picking a <B>course from the curriculum</B> auto-fills hours, default role slots, and the lead-qualification requirement. A <B>custom block</B> (PSO assignment, formation, study hall…) never counts toward program hours. Leave <B>Counts toward program hours</B> CHECKED on curriculum courses — unchecking it removes the session from curriculum coverage and the hours tally (it applies to every discipline, FDLE or agency). A session whose course was later <B>renamed or removed</B> in Curriculum &amp; Hours shows as &quot;(not in the current curriculum)&quot; in the picker and still saves as-is.</>,
              <>Set the <B>lunch break</B> (minutes + start). Lunch is carved out of instructional hours unless you explicitly check <B>lunch counts toward hours</B> — that&apos;s rare/case-by-case and shows a warning, and the calendar and printouts label it <B>Working Lunch</B> so the paid break is unmistakable. The <B>Hours / Start / End / Lunch boxes stay in sync</B>: type 4 hours and the end time moves; change the end and the hours recompute; add lunch and the hours shrink while the end stays. A lunch set <B>outside the class time</B> is blocked (it silently under-counts hours), 8+ hour days without a lunch warn, and the builder flags any existing offenders in an amber &quot;lunch issues&quot; card. <B>Lunch starts at</B> is required whenever a lunch is set.</>,
              <>Check <B>End-of-course TEST in this block</B> on the session that carries a topic&apos;s written exam (usually end-of-day or next morning). Tested topics show <B>✎ test</B> / <B>no test</B> on the coverage card so no exam gets forgotten, the calendar and printouts mark the block with ✎, and the old &quot;Test&quot;-in-Notes convention still counts.</>,
              <>Under <B>Edit academy → Per-course default rooms</B>, map courses to their rooms (DT → gym, Firearms → range) — new sessions of that course prefill it, and setting them on a <B>template</B> rolls into every academy created from it.</>,
              <>Changed the default room, per-course rooms or primary coordinator <B>after</B> the schedule exists? <B>Edit academy → Save changes and push</B> applies them to every upcoming session at once: each session gets its course&apos;s room (or the default room), and every coordinator slot goes to the primary coordinator. It <B>overwrites</B> rooms and coordinator picks set by hand, and shows a count to confirm first. Tick <B>Rooms</B> and/or <B>Primary coordinator</B> beside the button to choose what is pushed — untick Rooms to change only the coordinator. Past, cancelled and lunch blocks are never touched, <B>test blocks keep their room</B> (the “includes test” box, or the word TEST in the name or notes), and a room already booked by a published class or a reservation is not taken — those sessions keep their room and are listed. Plain <B>Save changes</B> still affects new sessions only.</>,
              <>The <B>Pay periods</B> panel above the calendar totals each bi-weekly period against your org&apos;s target hours — short periods flag amber (typically topped up with a Friday PSO assignment), overtime flags red, and <B>observed holidays credit their pay hours</B> automatically — a holiday falling on a <B>weekend</B> is observed on the adjacent weekday (Saturday → Friday, Sunday → Monday; e.g. July 4 2027 → Monday July 5), credits that weekday&apos;s pay period, and the calendar labels it &quot;(observed)&quot;.</>,
              <>Besides the per-session lunch carve-out, <B>Add lunch</B> draws a standalone lunch/break placeholder block — never staffed, zero hours, purely visual on the calendar and printouts (it must end on the same day it starts).</>,
              <>The builder also flags anything scheduled on a <B>Saturday or Sunday</B> (usually a clone artifact) in a dismissible card, alongside the holiday and lunch-issue alerts.</>,
              <>Pick a <B>room</B> — the location auto-fills from the room&apos;s location and locks (choose Custom room to type a free-text room/location). Use <B>+ Add room</B> for scenario days needing several rooms — managed rooms only, since extras drive conflict-checking; a <B>custom/free-text room</B> goes in the main Room box.</>,
            ]} />
          </Sub>
          <Sub title="Recurring blocks & coverage">
            <Tips items={[
              <>The <B>recurring generator</B> lays down a repeating block across a date range and hard-blocks days whose room is already booked. One run creates at most 400 sessions, and coordinator-run blocks it generates appear on that coordinator&apos;s My Schedule.</>,
              <>The <B>Curriculum coverage</B> panel tracks scheduled hours vs each course&apos;s FDLE minimum; each calendar block also shows a running tally (e.g. <B>6/12 hrs</B>) as you schedule a course across multiple days.</>,
              <>Blocks named/noted <B>Test</B>, <B>Scenario</B>, or <B>PT</B> highlight red/green/yellow on calendars and printouts.</>,
              <>Holidays your org observes shade the calendar; a dismissible warning lists sessions that land on them.</>,
            ]} />
          </Sub>
        </Section>

        <Section id="staffing" title="Staffing: slots, reserves & sign-ups" role="Staff">
          <Sub title="Role slots & reserving instructors">
            <p>
              Each session carries role slots (lead, assistant, role player, coordinator) with counts and optional qualification requirements.
              You can <B>reserve</B> specific instructors into slots from the session editor — the picker excludes expired certifications and
              warns on double-bookings. A reservation asks the instructor to <B>confirm availability</B> from My Schedule.
              Reservations made <B>before the course is open for sign-up are silent</B> — the instructor gets one email listing
              all their reserved sessions the moment you open the course (reserving into an already-open course notifies immediately).
              Coordinator slots are pre-assigned (no open registration). An advisory badge shows when a
              high-liability day is below its FDLE instructor ratio.
            </p>
            <p className="mt-2">
              The Staffing Board&apos;s <B>Hardest to staff</B> panel ranks courses by how well they attracted sign-ups over the past
              year — the courses that consistently ran short are where to focus instructor recruitment and certification pushes. Need to
              reach everyone at once? <B>Bulk message</B> on the Staffing Board emails (and bell-notifies) either all
              instructors with upcoming assignments or just one class&apos;s signed-up instructors.
            </p>
          </Sub>
          <Sub title="After the day has passed — record who taught">
            <p>
              Once a session&apos;s day is over it is <B>finalized</B>: times, course, and rooms lock, and sign-ups close.
              Clicking the session now opens <B>Record who taught</B> — remove a no-show, add the instructor who stepped
              in, or add a <B>write-in</B> for someone without an account. Corrections update the instructor&apos;s own
              records, print on the attendance and sign-in rosters, and are audit-logged — so the record matches what
              actually happened (ATMS). A past session with <B>no lead recorded</B> shows a red dashed ring on the
              calendar until someone records who taught it. Corrections to a day that has already happened never email anyone and never promote the waitlist. Sergeant and above can mark an instructor <B>NO SHOW</B> in that dialog: they come off the day&apos;s roster and get no teaching credit for it, and the no-show is recorded (shown on Roster &amp; Certifications).
            </p>
            <p>
              If the schedule that actually ran was different — an end time changed on the day, a lunch became a
              working lunch — use <B>Correct class details</B> inside that dialog. It opens the full editor behind an
              explicit warning: FDLE requires the record to reflect what <B>actually</B> happened, corrections update
              printouts, exports, and instructor hour totals, and every past-day save is audit-logged under your name.
            </p>
          </Sub>
          <Sub title="Opening sign-ups">
            <Steps items={[
              <>After publishing, open each course for sign-ups from the builder&apos;s course panel — choose which instructor groups get the announcement email. Picking <B>Everyone eligible</B> previews the exact members who will receive it before you send.</>,
              <>The Course sign-ups card has a master <B>sign-ups switch</B> (primary coordinator or sergeant+ only). Toggled OFF, every Open button is hidden so agency-funded programs are never accidentally published to college adjuncts — scheduling and manually assigning instructors are unaffected, and it defaults per discipline (FDLE programs on; admin-added disciplines off, changeable in Curriculum &amp; Hours).</>,
              <>Track fill status on the <B>Staffing Board</B>; understaffed sessions inside your alert window trigger daily coordinator alerts and command escalation.</>,
              <>A weekly staffing digest email goes to staff each Monday (configurable under Admin → Gjallarhorn).</>,
            ]} />
          </Sub>
        </Section>

        <Section id="class-calendar" title="Class Calendar" role="Staff">
          <Tips items={[
            <><B>CADRE → Class Calendar</B> shows every class on one calendar: what each one is doing that day, and how many instructors are signed up out of how many are needed (e.g. <B>3 of 6 instructors</B>). Switch between <B>2 Weeks</B>, <B>Month</B> and <B>List</B> at the top right; the page opens on whichever you used last on that device.</>,
            <>Amber still needs instructors, green is fully staffed, and blue means the class is published but sign-ups aren&apos;t open yet. A class still in draft reads <B>Not published yet</B>. Coordinator slots aren&apos;t counted; archived classes and templates don&apos;t appear.</>,
            <>Click a class to see its times, rooms, notes and the count for each instructor role. The page is <B>view only</B> — make changes from <B>Academies</B>.</>,
          ]} />
        </Section>

        <Section id="rooms" title="Room reservations" role="Staff">
          <Tips items={[
            <><B>CADRE → Room Reservations</B> is a <B>week grid</B> — rooms down the side, days across the top (like the old spreadsheet, but live). Colored blocks are classes, filled in <B>automatically</B> from their schedules; a faded block marked <B>(draft)</B> is an unpublished class holding the room softly; 🔒 blocks are manual holds. Empty cell = free room.</>,
            <>Click any <B>empty cell</B> to hold that room on that day (renovations, outside groups, an event…) — or use <B>+ Reservation</B>. Click a class block to open its academy, a 🔒 to edit or delete the hold.</>,
            <>Navigate with ← Today → or the date picker; filter by location. The legend below shows this week&apos;s classes in their colors. Today&apos;s column is highlighted.</>,
            <>Rooms follow <B>first-publish-wins</B>. A <B>published</B> class&apos;s rooms and ad-hoc holds are hard-blocked everywhere (create/edit/drag/duplicate/recurring, multi-room) — they physically can&apos;t be double-booked. A <B>draft</B> class holds its rooms only <B>softly</B>: booking over a draft (or booking anything while your own class is a draft) warns and offers <B>schedule anyway</B>, and every unresolved overlap is listed in a red alert at the top of BOTH builders — with the date, time, topic, and the other academy — until one of you moves or publishes first to claim the room. <B>Archived</B> classes release their rooms.</>,
            <>Manage locations (College, Range…) and rooms (notes, floor-plan image) under <B>Locations &amp; rooms</B> at the top. Tick <B>Allow double booking</B> on a shared space several classes use at once (e.g. the driving pad for PT) — it is never blocked or flagged as a room conflict, and the list marks it “shared”.</>,
          ]} />
        </Section>

        {/* ── Cadet records ──────────────────────────────────────────────── */}
        <Section id="roster" title="Roster: intake, import & lifecycle" role="Staff">
          <Sub title="Adding cadets">
            <Steps items={[
              <>Open the academy → <B>Roster</B>. Use <B>+ Add member</B> for the guided intake (name, agency, CJIS, student ID, date of birth, contacts, emergency contact) — roster numbers assign automatically.</>,
              <>Use <B>Bulk import</B> to paste or upload a CSV (Name, Agency, CJIS, Student ID, DOB, Email, Phone — header order-tolerant). Rows are validated and previewed first; invalid rows are skipped with reasons.</>,
              <>Use <B>Import from another class</B> to bring cadets forward (an LE class into the NMT class that follows it). Choose the class, then pick cadets by <B>agency</B>, by name, or both. Withdrawn and dismissed cadets aren&apos;t offered, and anyone already on this roster is <B>linked</B> instead of duplicated. Names and contact details copy; grades, discipline, and attendance don&apos;t. Linked cadets stay tied: if one is later <B>withdrawn or dismissed</B> from the original class they come off this roster automatically, and reinstating them there brings them back. Cadets taken off this way are listed at the bottom of Members, with <B>Put back on this roster</B>. Run the import again any time to pick up new cadets.</>,
              <>Names display <B>Last, First</B> and every roster list sorts alphabetically by last name — a new cadet slots straight into place, and withdrawn/dismissed cadets fall to the bottom.</>,
              <>For people taking only specific blocks, type their names into <B>Additional course takers</B> on the attendance sheet — they print in that separate section, not the main roster.</>,
            ]} />
          </Sub>
          <Sub title="Cadet lifecycle">
            <Tips items={[
              <><B>Withdraw</B> keeps the record (struck through, grades to the withdrawal point); <B>Reinstate</B> restores it and clears the previous withdrawal marker, so a later withdrawal starts clean. <B>Remove</B> deletes entirely — prefer withdrawing.</>,
              <><B>Graduate</B> marks completion and unlocks the org-branded <B>Certificate of Completion</B>; it warns about unresolved course failures but never blocks — the record is yours.</>,
              <><B>Dismiss</B> works exactly like Withdraw, with one extra question — the <B>grounds</B>: <B>Academic</B> (failed exams) or <B>Conduct</B> (rule violations). The dialog shows the cadet&apos;s course failures and discipline points to help you choose, takes optional details, and asks which course they were dismissed after: grades through that course are kept and every later one reads <B>DISM</B>. The cadet drops to the bottom of the Gradebook and Discipline lists with a line through their name, is excluded from future sign-in sheets, and the dialog names the notice to issue from the Reports tab. Hover the red <B>dismissed</B> badge to see the grounds; <B>Reinstate</B> undoes it.</>,
              <>The <B>Certificate</B> link on each row opens the printable certificate (graduated cadets) + course-by-course transcript.</>,
              <><B>⬇ Export records</B> downloads the full class as CSV: identity, outcome, class standing, attended hours, per-course results.</>,
            ]} />
          </Sub>
        </Section>

        <Section id="attendance" title="Attendance rosters & the attendance log" role="Staff">
          <Sub title="Printable attendance rosters (the official paper record)">
            <Tips items={[
              <><B>Manual</B> — pick the course and fill the header fields yourself, then print.</>,
              <><B>From schedule</B> — pick a date and HEIMDALL builds one roster per course block from the calendar: times, hours (lunch handled per the session&apos;s setting), lead + additional instructors from sign-ups. Cancelled sessions are left out. Tweak anything before printing. A 1-hour test followed by 9 hours of another course prints <B>two</B> rosters. On a <B>test day</B> (a session with the TEST box checked) the same print job adds that course&apos;s <B>Examination Rules &amp; Disclosure</B> form — question count and time limit filled from Admin → Curriculum &amp; Hours → Test info — and an <B>Instructor Evaluation</B> for each lead who taught the topic; choose 1 master of each or one per cadet.</>,
              <><B>Blank</B> — prints the class info (header, sequence #, class #, total hours, program dates) and the student list, with course/date/times/instructors left as empty boxes and <B>5 write-in rows</B> for additional course takers.</>,
              <><B>Whole-class packet</B> — for short classes such as New Member Training. Tucked under <B>More options → Whole-class roster packet</B> at the right of the attendance tab: one page per class day listing every topic, its hours and instructors, then the full cadet list. Pick a date range, choose whether to include custom blocks, build, then print. It reflects the schedule and roster at that moment, so reprint any day that changes.</>,
              <>Rosters auto-shrink to fit <B>one page</B> (down to a readable floor). Instructor and Coordinator signature lines print side by side.</>,
            ]} />
          </Sub>
          <Sub title="Digital attendance log (optional)">
            <p>
              The <B>Attendance Log</B> tab records per-day status (present, excused, unexcused, tardy, makeup) and credited hours per cadet. Entries you&apos;re typing are never reset by a colleague saving a different date. Choosing <B>— not recorded —</B> removes that cadet&apos;s entry for the day, hours included. The No. column is the cadet&apos;s place in the A–Z list, matching the printed roster.
              It&apos;s voluntary — paper remains the legal record — but filled in, it powers the attended-hours column in the records export.
            </p>
          </Sub>
        </Section>

        <Section id="gradebook" title="Gradebook & FDLE exam rules" role="Staff">
          <Sub title="Entering grades">
            <Steps items={[
              <>Mark courses as <B>Test</B> in Admin → Curriculum &amp; Hours to make them gradable — they become columns in the Gradebook tab.</>,
              <>Mark a course <B>Opt</B> (optional) in Curriculum &amp; Hours — e.g. Mental Health First Aid — and it stays listed and schedulable with an <B>optional</B> tag, but its hours are excluded from the required total and it never triggers the hours-shortfall warnings.</>,
              <>Click a cell to enter the end-of-course score from 0 to 100 (pass line is <B>80%</B>), or set N/A (injured), CO (carry-over), or XO (crossover-exempt).</>,
            ]} />
          </Sub>
          <Sub title="Failures, re-exams & lifelines (built to Rule 11B-35, F.A.C.)">
            <Tips items={[
              <>A failed non-high-liability exam is <B>pending</B> until resolved: enter the <B>one</B> permitted re-exam (a passing re-exam records as 80), or check <B>not eligible</B> if the cadet already used their program re-exam — the editor flags which course used it.</>,
              <>High-liability courses get <B>one lifeline</B>: a written re-exam <B>or</B> a practical remediation, never both. A lifeline that&apos;s been elected but not yet completed stays pending — it never auto-fails.</>,
              <>A <B>red ring</B> on a cell means the lifeline/re-exam was used — a re-exam pass (capped at 80) is visibly distinct from a clean pass.</>,
              <>The ⚠ beside a cadet summarizes standing (a second failure means dismissal); <B>✉ Letter</B> jumps to the Reports tab with the cadet, failed course, and score pre-filled — you still pick the letter.</>,
            ]} />
          </Sub>
        </Section>

        <Section id="discipline" title="Discipline tracker" role="Staff">
          <p>
            The <B>Discipline</B> tab tallies warnings and demerits per cadet: A=1, B=3, C=6, D=12 points; <B>12 points is automatic
            dismissal</B> (a D alone triggers it). Note violations with type, level, date, and notes; the history shows as chips.
            At the dismissal threshold a <B>✉ Letter</B> shortcut appears for the dismissal paperwork.
          </p>
        </Section>

        <Section id="remediation" title="Remediation & Returns (returning cadets)" role="Staff">
          <Tips items={[
            <><B>Cadre → Remediation</B> tracks cadets who left a class incomplete — a <B>block failure</B>, an <B>injury</B>, a <B>crossover</B> between disciplines, or an <B>incomplete</B> for any other reason — and must attend a later class to finish. Coordinators and above only; instructors cannot see this module at all.</>,
            <><B>Cadre → Limbo</B> covers the OTHER gap: the days, weeks, or months between a class graduating and New Member Training starting, when your agency&apos;s new hires are helping at the range, in validations, studying for the SOCE, or on TDY. Classes are listed oldest first and can be filtered by <B>curriculum</B> (remembered for you). Pick a published class (drafts are skipped), set the <B>NMT start date</B> (the gold column, with a countdown), and choose which <B>agencies&apos;</B> cadets to list. The chart runs from <B>today</B> through the <B>NMT date</B> (60 days when none is set), rolling forward each day; <B>Jump to academy end date</B> above the chart flips the view to start at the class&apos;s end date (and back to today). The <B>Everyone</B> row at the top paints a whole day for every listed cadet in one click. Then pick an activity as the &quot;brush&quot; (<B>Manage activities…</B> under the dropdown edits the org-wide list — any coordinator can add or remove entries and pick each one&apos;s chart color; they list alphabetically) and click any day on the chart — or tick several cadets (the checkbox beside &quot;Cadet&quot; selects everyone), set a date range, and <B>Apply</B> to place all of them at once (weekdays only by default). &quot;Today&quot; shows the headcount per activity. Staff only.</>,
            <>Adding a cadet: pick their original class to load its roster, or type the name for classes that predate HEIMDALL. Blocks still owed are picked <B>from that class&apos;s curriculum</B> (hours ride along from the FDLE minimums; a Custom option covers anything else). Choosing <B>Crossover</B> auto-fills the blocks from the FDLE crossover program for the chosen direction (CO → LE, or the rare LE → CO). Set the <B>return class</B> once they&apos;re placed (the status flips to &quot;Return scheduled&quot; automatically).</>,
            <>Blocks show as <B>pills</B> in the list — red ▲ for high-liability, and <B>clicking a pill checks it off</B> (green ✓) as the cadet completes it. <B>Resolve</B> asks how the case ended — <B>Returned to full duty</B>, <B>Resigned</B>, or <B>Transferred</B> — then archives it with the outcome on the row.</>,
            <>For injuries, record the <B>date injured</B>, the <B>next workers&apos;-comp follow-up</B>, the <B>restrictions</B> given, and the <B>return date</B>. An overdue follow-up flags red in the list — until a return date is set, which clears it.</>,
            <>If the sponsoring agency has them working elsewhere in the meantime, check <B>Currently assigned within the agency</B> and record where, since when, and their immediate supervisor. A free-form notes field covers everything else at a glance.</>,
            <>Done with a case? <B>Resolve</B> archives it — out of the working list (under the <B>Archived</B> filter), no more follow-up flags, restorable any time. <B>Delete</B> (on archived rows, or inside Edit) permanently removes a case that shouldn&apos;t have been tracked. Re-opening a resolved case (setting its status back to Awaiting or Scheduled in Edit) clears its outcome badge.</>,
            <>Limbo bulk <B>Apply</B> accepts a date range of up to a year. With <B>Weekdays only</B> ticked, a range that holds only weekend days paints nothing — un-tick it to paint a weekend. Painting single cells doesn&apos;t wait for each save, so click as fast as you like.</>,
          ]} />
        </Section>

        <Section id="documents" title="Documents, letters & reports" role="Staff">
          <Sub title="The Reports tab">
            <Tips items={[
              <>Each academy&apos;s <B>Reports</B> tab offers the document library: the four FDLE academic-action letters (exam failure, re-exam failure, proficiency failure, dismissal — with verified F.A.C. citations) plus conduct/general documents (counseling, incident, injury/illness, training use-of-force, disciplinary action, conduct dismissal, acknowledgment, crossover transfer memo, general memo, the <B>Examination Rules &amp; Disclosure</B> read-and-sign form — pick the course from the dropdown, set the question count, time limit, and passing score, and print one per examinee — and the anonymous <B>Instructor Evaluation</B> handed to the class at the end of each topic, with a rating grid and a full comments page).</>,
              <>Forms pre-fill what HEIMDALL already knows (cadet, class designation, program dates, failed course/score from the gradebook). Filed reports are saved per academy and reprintable/editable. Line breaks you type in a multi-line field (a memo body, a narrative) print as typed.</>,
              <>The <B>crossover/blackbird memo</B> starts with a class → cadet picker: choose the cadet&apos;s <B>original</B> class and the To line fills with its Sequence No.; choose the cadet and the Re line fills — the From line defaults to the class you&apos;re writing from.</>,
              <>The conduct-dismissal notice requires concrete <B>appeal authority and deadline</B> at issue time.</>,
              <>Printed documents carry your <B>organization&apos;s letterhead</B> (logo, name, address) — configure it under Admin → Settings and per-discipline overrides in Curriculum &amp; Hours.</>,
            ]} />
          </Sub>
        </Section>

        <Section id="printing" title="Printing guide" role="Staff">
          <Tips items={[
            <><B>Cadet & staffing schedules</B> — builder → Print: a branded cover, week-at-a-glance, day-by-day schedule with notes, Test/Scenario/PT highlights, and holidays. Cadet mode hides internal pay blocks; staff mode shows every role slot and open seats.</>,
            <><B>Day documents</B> — builder → pick a date → <B>Print</B>: exactly the Roster → Attendance &quot;From schedule&quot; output for that day (one roster per course, plus the exam forms on a test day). <B>Print next day&apos;s documents</B> does the same for the next day the class has anything scheduled — tomorrow&apos;s stack in one click.</>,
            <><B>Attendance rosters</B> — Roster → Attendance (Manual / From schedule / Blank), one page each.</>,
            <><B>Certificate & transcript</B> — Roster → Members → Certificate link on each cadet.</>,
            <><B>Letters & documents</B> — Reports tab → open a filed report → Print.</>,
            <>App screens stay Heimdall-branded; <B>printed documents carry your org&apos;s branding</B>.</>,
          ]} />
        </Section>

        <Section id="exports" title="Exports (CSV & hours summary)" role="Staff">
          <Tips items={[
            <><B>CADRE → Exports</B> downloads CSVs of the <B>schedule</B>, all <B>sign-ups</B>, and per-instructor <B>confirmed hours</B> — pick one academy or leave the filter blank for everything. Rows are in date order, the last column names the academy, and the files open with correct accents and dashes in Excel.</>,
            <>Selecting an academy also shows its <B>FDLE hours summary</B> (program, dates, scheduled vs target hours with a met/short badge — blocks marked as not counting toward program hours are excluded, matching the builder) and a link straight to the printable schedule. The all-academies CSV exports never include schedule templates.</>,
          ]} />
        </Section>

        {/* ── Administration ─────────────────────────────────────────────── */}
        <Section id="users" title="Users, roles & suspension" role="Admins">
          <Tips items={[
            <><B>Admin → Users &amp; Roles</B>: approve pending self-registrations, create accounts (each gets its own <B>generated</B> temporary password — shown to you once and included in the activation email; the member must change it at first sign-in), or <B>Bulk import</B> staff from CSV (each row becomes an active account with the rank shown — ranks below your own only — and gets an activation email). Until you approve a pending request, the applicant sees only a waiting screen and cannot read any of your organization&apos;s data; <B>Deny</B> returns them to the join-code screen with a note. <B>Copy emails</B> puts every active member&apos;s best address (verified notification email when set) on the clipboard for a BCC mass email; <B>Export CSV</B> downloads the full member list for external mail tools.</>,
            <>A <B>Viewer</B> account, listed first, is a read-only staffing account, for example an assistant that checks staffing for you. It sees one <B>Staffing</B> page (classes, sessions, cadet counts, who is signed up, and open slots) and nothing else: it can&apos;t change anything, can&apos;t see contact details or birth dates, and receives no notifications. Only the platform operator creates or edits a Viewer; any admin can <B>Suspend</B> or <B>Deactivate</B> it to cut its access immediately. Each Viewer sign-in is recorded in the platform audit log.</>,
            <>Ranks: Instructor → Coordinator → Sergeant → Lieutenant → Director. Instructors see the Instructor tools; Coordinator+ is &quot;staff&quot; (CADRE — schedules, rosters, rooms); <B>Sergeant+ unlocks the Admin section</B>; Lieutenant and Director are equal top admins. A sergeant can only manage (re-rank, edit, suspend, delete) members <B>below</B> their own rank and assign ranks below their own — top admins manage everyone except themselves. Rank display names are editable under Admin → Roles &amp; Permissions.</>,
            <><B>Verify qualifications</B> and set each member&apos;s single instructor-cert expiration date from their row. <B>First Aid / CPR</B> has a second gate: record the member&apos;s <B>CPR instructor expiration date</B> (its own card cycle, not the FDLE 3/31 date) before the Verify button will accept it — CPR expirations are then tracked with expiring/expired coloring on <B>Roster &amp; Certifications</B>. The editor also shows the member&apos;s <B>date of birth</B> and (Florida jurisdiction) an <B>Open FDLE ATMS</B> link so you can check their credentials against state records before verifying. You can&apos;t verify your own qualifications — another staff member must (you can still remove one).</>,
            <><B>Edit</B> (on each row) lets admins fix a member&apos;s name, sign-in email, rank, agency, or phone, and reset their password. Saving shows a <B>review screen of exactly what changes</B> before anything is applied. A reset password is temporary — the member is signed out everywhere and must choose their own at next sign-in.</>,
            <><B>Admin → Roster &amp; Certifications</B> is the renewal desk for FDLE instructor certifications (all expire together on 3/31, every four years). It opens on members renewing this season (next 3/31), sorted by last name, with <B>Ready to renew</B> and <B>Still need rosters</B> filters; <B>Show</B> switches to the following year or all instructors, which list just the expiration and the last class taught here. Click <B>Member</B>, <B>Affiliation</B>, or <B>Expires</B> to sort; filter or search by affiliation. Each certification is a pill: <B>green ✓</B> when Heimdall shows them teaching that topic (lead, assistant, or safety officer in a class requiring that certification) since their previous expiration, <B>red ✗</B> when not. A class in a high-liability topic (Handgun, Carbine, DT, Vehicle Ops, First Aid) also counts toward General Instructor, but is listed under its own topic; a General class never counts toward a high-liability one. Click a name or <B>Records</B> to see every class that counts with its date, time, course, class, and course sequence number, so the signed paper roster can be pulled from the class files. <B>Print renewal packet</B> prints one official record of all of it with a signature block for the Director. For rosters kept outside Heimdall (paper, or classes before Heimdall), use <B>Mark roster on file</B>: the pill turns green with a 📎. <B>Renew…</B> moves the expiration four years out once you confirm the student roster; if a topic is still red, <B>Renew anyway</B> with a reason, which is saved in the audit log. <B>Suspend…</B> blocks someone from signing in, and from teaching, until reinstated.</>,
            <>Click a member&apos;s <B>name</B> for an at-a-glance profile: rank, agency, emails, phone, certifications. Sergeant and above set their <B>Affiliation</B> there, from the list under <B>Org Settings → Affiliations</B> (the organization holding their General Instructor certificate); members see it on their profile but can&apos;t change it. A phone number is required: anyone without one is asked for it at their next sign-in.</>,
            <><B>Suspend</B> blocks sign-in immediately (the member sees an &quot;Account suspended&quot; notice with the reason you entered); <B>Deactivate</B> turns the account off but keeps it. Both are reversible — a suspended row shows <B>Lift suspension</B>, a deactivated one <B>Reactivate</B> — and both strip access server-side. On <B>Roster &amp; Certifications</B>, <B>Suspend selected</B> applies to active accounts only; pending, deactivated, and higher-ranked members in the selection are skipped. <B>Delete…</B> permanently removes the account (checkbox + typed DELETE required; never yourself, never a rank at or above your own) — training and schedule records under the person&apos;s name remain on file.</>,
          ]} />
        </Section>

        <Section id="curriculum" title="Curriculum & Hours (per-discipline setup)" role="Admins">
          <Tips items={[
            <>The five FDLE programs (LE 770h, CO, crossovers, EOT) ship as platform curricula — read-only, centrally verified. Your org can add its own disciplines — each needs a unique key that isn&apos;t one of the platform program keys.</>,
            <>Per course: FDLE minimum hours, CJK number, <B>Test</B> flag (gradable), <B>high-liability</B> flag, instructor ratio, lead qualification, default role slots.</>,
            <><B>Test info</B> (on every curriculum card, including the read-only platform programs): your organization&apos;s <B>number of questions</B> and <B>time limit</B> for each course&apos;s written exam. It&apos;s yours alone — other organizations set their own — and it auto-fills the Examination Rules &amp; Disclosure form printed with a test day&apos;s documents.</>,
            <>Per discipline: which roster tabs are enabled (attendance, gradebook, discipline…), the attendance sheet layout (grid vs sign-in), which forms are offered, and <B>printed-document branding overrides</B> (logo/name/tagline/address for that discipline&apos;s paperwork — e.g. a sheriff&apos;s-office program under a college org).</>,
          ]} />
        </Section>

        <Section id="org-settings" title="Org settings, branding & emails" role="Admins">
          <Tips items={[
            <><B>Admin → Settings</B>: org name, logo, letterhead tagline/address, brand colors (printed documents only), allowed email domains for self-registration, pay-period target hours, site code, the <B>Agencies</B> attending your academy (the roster&apos;s Sponsoring-agency picklist and Limbo&apos;s agency filter), and the <B>Document jurisdiction</B> (Florida renders FDLE/F.A.C. wording on academic letters and enables the ATMS lookup link; Generic is state-neutral). With a site code set, an <B>invite link</B> appears below it (heimdallscheduling.com/join/&lt;code&gt;) — share that instead of the code and it&apos;s applied automatically when the recipient registers or signs in.</>,
            <><B>Admin → Holidays</B>: toggle which holidays shade calendars, mark which are <B>observed</B> (paid day off — credits holiday pay hours), set the pay hours.</>,
            <><B>Admin → Gjallarhorn</B>: the email system — master switch, per-automation toggles (sign-up confirmations, reservations, schedule changes, open-course announcements, reminders, understaffing alerts, approvals, account notices, weekly digest…), the reminder / understaffing / escalation windows (reminders go out once each morning, so the reminder lead time is at least 24 hours), and escalation recipients. Each automation can also be limited to specific <B>recipient ranks</B>. Toggles affect email only — the in-app bell always fires. Nothing takes effect until you press <B>Save changes</B>.</>,
            <>Nobody is emailed about <B>their own action</B>: assigning yourself (or the coordinator slot) in the builder, your own edits/cancellations, filling the last slot yourself, your own withdrawal, or opening sign-ups never email the person who did it. The reverse is covered too: an instructor who had confirmed (or been offered) a slot is told when a coordinator <B>removes</B> them from it (&quot;Removed from a session&quot; automation).</>,
          ]} />
        </Section>

        <Section id="billing" title="Billing & subscription" role="Admins">
          <Tips items={[
            <>HEIMDALL is a flat <B>$199/month per organization</B> — unlimited staff and cadets.</>,
            <><B>Admin → Billing</B>: subscribe via Stripe checkout; <B>Manage billing</B> opens the Stripe portal for cards, invoices, and cancellation.</>,
            <>A missed payment starts a short <B>grace window</B> before restrictions; even then, restriction only pauses <B>creating/publishing new academies</B> — your existing records are never locked away.</>,
            <>Complimentary partner orgs are never billed or restricted.</>,
          ]} />
        </Section>

        <Section id="compliance" title="Compliance & data (DPA, FERPA export)" role="Admins">
          <Tips items={[
            <><B>Admin → Compliance &amp; Data</B> shows where your data lives and exactly what PII is (and is <B>not</B> — never SSNs) stored.</>,
            <>An admin can review and <B>accept the Data Processing Agreement</B> there — recorded with version, date, and name. It states where your data lives, who processes it, how long it is kept, and how quickly you are told about a breach; when it is revised you&apos;re asked to accept the new version.</>,
            <><B>Export org records (JSON)</B> downloads everything your organization can read in one file — built for FERPA right-to-access requests. It includes attendance and remediation records; the audit log is not included (ask the platform operator), and the page lists what else is excluded.</>,
            <>Individual deletions: cadet records are removed from the class&apos;s <B>Roster</B>, member accounts under <B>Users &amp; Roles</B>; a full organization purge goes through the platform operator.</>,
          ]} />
        </Section>

        {/* ── Help ───────────────────────────────────────────────────────── */}
        <Section id="troubleshooting" title="Troubleshooting & support" role="Everyone">
          <Tips items={[
            <><B>Something looks stale or a button is missing?</B> Hard-refresh (Cmd/Ctrl+Shift+R) — you&apos;re likely on an older cached version after an update.</>,
            <><B>&quot;Site can&apos;t be reached&quot; on one device</B> while others work: quit and reopen the browser — it&apos;s a local network/browser cache issue, not an outage.</>,
            <><B>A list looks empty that shouldn&apos;t be:</B> check your filters first; then hard-refresh.</>,
            <><B>&quot;Couldn&apos;t reach HEIMDALL&apos;s server&quot; (or a bare &quot;internal&quot;) when signing up or saving</B> — the page loads but actions fail: an agency or college web filter is blocking the server address. Try cellular or home Wi-Fi; to fix it on the network, IT needs to allow <B>*.run.app</B> and <B>*.cloudfunctions.net</B>.</>,
            <><B>Found a bug or want a feature?</B> Use <B>Report a Problem</B> in the sidebar — screenshots attach directly and reports go straight to the developers with your page context. <B>Your reports</B> at the bottom of that page shows each submission&apos;s current status (and any note from the developer); status changes also email you.</>,
            <>Anything else: contact your Academy Director or coordinator; platform issues reach HEIMDALL through the feedback channel.</>,
          ]} />
        </Section>
      </div>
    </div>
  );
}
