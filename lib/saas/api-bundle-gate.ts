// lib/saas/api-bundle-gate.ts — bundle enforcement for the API, not just the menu (§3c.1, item 8f).
//
// Owner objective 2026-08-01: *"package the different parts of the app and have a subscription
// service so that surveying firms can use our product."*
//
// ── WHAT WAS ACTUALLY WRONG ────────────────────────────────────────────────────────────────────
//
// The audit recorded this as "1 of 131 routes carries a requiredBundle", which reads as "packaging is
// undeclared". Measured, it is not: `bundleForRoute()` already resolves a bundle for *every* admin
// page, via workspace defaults plus a small override map, and `middleware.ts` already redirects a
// firm that lacks it.
//
// The hole is one line — the middleware matcher:
//
//     export const config = { matcher: ['/admin/:path*', '/dnd/:path*'] }
//
// `/api/...` does not start with `/admin`, so **not one of the 351 admin API handlers has ever been
// bundle-gated**. A firm without Recon cannot open `/admin/research` in a browser, and could read
// every byte of it from `/api/admin/research/*` with a fetch. Auth is checked there (every admin API
// route does that, and §7 of the audit is right to call it solid) — but auth answers *"are you a
// user"*, and packaging asks *"did you buy this"*. Nothing was asking the second question.
//
// So this is the audit's "a bundle gate that only hides a menu item is decoration" in its literal
// form. The page gate is real; it just guards the door to a room with no wall behind it.
//
// ── WHY THE MAPPING IS DERIVED AND NOT LISTED ──────────────────────────────────────────────────
//
// The obvious fix is a second table: 351 API paths → bundles. This repo has already paid for that
// shape twice — §1.3's two navigation lists drifted 32 routes apart, and §1.1b's three queries
// pointed at tables that never existed. A second list here would drift the same way, and its drift
// would be invisible: a route silently losing its gate looks exactly like a route that works.
//
// `/api/admin/X` mirrors `/admin/X` almost everywhere, so the bundle is DERIVED from the page
// registry that already answers this question. Only the 18 API groups with no page at all are listed
// below, each with the reason it is classified the way it is.

import type { BundleId } from './bundles';
import { hasBundle } from './bundles';
import { bundleForRoute } from './bundle-gate';
// Statically imported: this module runs inside `middleware.ts` on the Edge runtime, where `require`
// does not exist. `bundle-gate` already depends on the registry, so this adds no new surface.
import { workspaceOf, ADMIN_ROUTES } from '@/lib/admin/route-registry';

/** What the gate decided about a request path. */
export type ApiGateDecision =
  /** Requires this bundle (or one that implies it). */
  | { kind: 'bundle'; bundle: BundleId }
  /** Deliberately ungated, with the reason recorded so "why is this open" is answerable. */
  | { kind: 'open'; reason: string }
  /** Nobody has classified this route. Refused rather than guessed — see `apiGateFor`. */
  | { kind: 'unclassified' };

/**
 * API groups with no `/admin` page to derive from. Prefix-matched, longest first.
 *
 * A `null` bundle means deliberately always-available. The reason is not decoration: an ungated route
 * in a product that sells access is a revenue hole, and one nobody wrote a reason for is
 * indistinguishable from one somebody forgot.
 */
export const API_GROUP_GATES: Record<string, { bundle: BundleId | null; reason: string }> = {
  // ── Always available, whatever the firm bought ───────────────────────────────────────────────
  // An error reporter that requires a subscription cannot report a broken subscription. This one is
  // load-bearing precisely when everything else is failing.
  'errors': { bundle: null, reason: 'Error reporting must work when nothing else does.' },
  // The user's own record. Personal surfaces follow the person, not the firm's plan (§1.2 classified
  // the same tables "per-user" for the same reason).
  'profile': { bundle: null, reason: 'A person\'s own profile is not a product feature.' },
  'me': { bundle: null, reason: 'The Hub is always available; its tabs gate their own content.' },
  // Account and money surfaces must stay reachable for a firm whose subscription has lapsed —
  // otherwise the one page that could fix the lapse is behind the lapse.
  'billing': { bundle: null, reason: 'Account and payment surfaces must survive a lapsed plan.' },
  'payment-attempts': { bundle: null, reason: 'Account and payment surfaces must survive a lapsed plan.' },
  'org-settings': { bundle: null, reason: 'Account and payment surfaces must survive a lapsed plan.' },
  'org-notifications': { bundle: null, reason: 'Account and payment surfaces must survive a lapsed plan.' },
  'orgs': { bundle: null, reason: 'Account and payment surfaces must survive a lapsed plan.' },
  'invites': { bundle: null, reason: 'Seat management is part of the account, not a bundle.' },
  'support': { bundle: null, reason: 'A firm that cannot reach support cannot report being wrongly gated.' },
  'notifications': { bundle: null, reason: 'Alerts span every bundle a firm holds.' },
  'hub': { bundle: null, reason: 'The Hub is always available, and its badge feed aggregates alerts that span every bundle — the widgets behind them gate their own content.' },
  // Registering a DEVICE to receive those alerts sits in the same class as the alerts themselves —
  // gating it behind a bundle would mean a firm's crew silently stops getting push when a plan
  // changes, with the delivery channel, not the content, as the thing that broke.
  'push': { bundle: null, reason: 'Device registration follows the alerts, which span every bundle.' },
  'search': { bundle: null, reason: 'Search spans corpora and filters each by its own permissions (§3b).' },
  'nav-events': { bundle: null, reason: 'Navigation telemetry for the palette — UI plumbing, not a feature.' },
  // Counts on a workspace landing, one per workspace the firm can already open. Each count is taken
  // from a table the firm reaches anyway, and the route returns integers, not rows — so gating it
  // would refuse a number about data the caller can read in full on the next click.
  'workspace-summary': { bundle: null, reason: 'At-a-glance counts for workspaces the caller can already reach.' },
  'install': { bundle: null, reason: 'App install/PWA metadata.' },
  'users': { bundle: null, reason: 'Identity and roles are account-level, not bundle-level.' },
  'roles': { bundle: null, reason: 'Identity and roles are account-level, not bundle-level.' },
  'audit': { bundle: null, reason: 'An audit trail a firm cannot read is not an audit trail.' },
  'settings': { bundle: null, reason: 'Account-level configuration.' },
  // The phone receptionist's test bench (/admin/dev/receptionist): place private test calls, chat with
  // the agent, and choose which receptionist answers the firm's live line (2026-09-15). Every route is
  // admin-only and operates the firm's OWN phone line; the page is `internalOnly` with no bundle, so the
  // routes carry the same answer rather than being left unclassified.
  'receptionist-test': { bundle: null, reason: 'Operator-only test bench and live-line switch for the firm\'s own phone receptionist.' },
  // The caller-ID memory behind that same phone system (/admin/calls/registry): who a number
  // belongs to, whether the name was verified or merely overheard, and whether to assume anything
  // at all. Admin-only, and about the firm's OWN callers rather than a customer's data, so it takes
  // the same answer as the bench it serves.
  'caller-registry': { bundle: null, reason: 'Operator-only caller-ID memory for the firm\'s own phone line.' },
  // ── C3 MADE THIS EXPLICIT, AND THE RATCHET IS WHY ───────────────────────────────────────────
  //
  // These were classified by MIRRORING `/admin/vehicles` in the page registry. C3 turned that page
  // into a tab of the Equipment portal and took its nav row out, so the mirror stopped resolving and
  // three routes became unclassified — which this file fails closed on, correctly.
  //
  // The answer is unchanged, not invented: `/admin/vehicles` was `internalOnly` with no
  // `requiredBundle`, so it already resolved to "always-available or operator-only". Written out
  // here it no longer depends on a nav row that a later consolidation can remove.
  'vehicles': { bundle: null, reason: 'Operator-only fleet roster; the page is a tab of the Equipment portal since C3.' },
  // Same mechanism as `vehicles` above, one slice later: C4 made `/admin/time-off` and
  // `/admin/availability` tabs of the Hours portal and took their nav rows out, so the mirror these
  // were classified through stopped resolving.
  //
  // Both answers are carried across, not invented. `time-off` was ungated because every employee may
  // ask for leave; `availability` was `internalOnly` with no bundle. Writing them out is also the
  // point: this is the second consolidation to break a mirror, so the next one will not be a
  // surprise.
  'time-off': { bundle: null, reason: 'Every employee may request leave; the approval side is role-gated in its handler.' },
  'availability': { bundle: null, reason: 'Operator-only dispatch view; the page is a tab of the Hours portal since C4.' },
  // Third consolidation in a row to break a page mirror (C3 vehicles, C4 time-off + availability,
  // now this). The pattern is worth naming: a group classified BY MIRRORING a nav row loses its
  // classification the moment that row is merged away, and this file fails closed — correctly, and
  // noisily, every single time. Every remaining portal in §8 will do it again.
  //
  // `/admin/mileage` was `internalOnly` with no `requiredBundle`, so the answer is carried across
  // rather than invented.
  'mileage': { bundle: null, reason: 'Reimbursable trips; the page is a tab of the Receipts portal since C5.' },
  // ── C6, AND THE FOURTH TIME A MIRROR BROKE ────────────────────────────────────────────
  //
  // These carried `office` — not `null` — and that is the difference from the three above. They were
  // classified by mirroring `/admin/payroll` and `/admin/rewards`, both in the `money` workspace,
  // whose default bundle is `office`. C6 absorbed both pages, the mirror stopped resolving, and
  // twelve routes fell to unclassified.
  //
  // **Unclassified fails CLOSED, so nothing leaked** — a firm without the office bundle would have
  // been refused rather than let in, and the ratchet caught it before it shipped either way. But
  // that is luck about which direction this file errs, not a reason to leave it. Written out at the
  // value they had: a firm that could reach payroll yesterday must still reach it today.
  'payroll': { bundle: 'office', reason: 'The pay surfaces; mirrored /admin/payroll (money workspace) until C6 made it a tab.' },
  'rewards': { bundle: 'office', reason: 'The XP store; mirrored /admin/rewards (money workspace) until C6 made it a tab.' },
  // C7, the fifth. `/admin/field-data` was in the `work` workspace, whose default is `office`, and
  // it is a tab of the Jobs portal now. Same value, written out.
  //
  // Five slices, five breaks. The mechanism is not going to stop being true, so the remaining
  // portals should expect it rather than rediscover it.
  'field-data': { bundle: 'office', reason: 'Crew uploads; mirrored /admin/field-data (work workspace) until C7 made it a tab.' },
  'timeline': { bundle: 'office', reason: 'The activity feed; mirrored /admin/timeline (work workspace) until C7 made it a tab.' },
  // C8, the sixth. `/api/admin/payments/*` mirrored `/admin/payments/inbox`, now the Customer Money
  // portal's `incoming` tab. `money` workspace → `office`, carried across.
  'payments': { bundle: 'office', reason: 'Incoming customer payments; mirrored /admin/payments/inbox (money workspace) until C8 made it a tab.' },
  // C9, the seventh. `/admin/role-requests` was UNGATED and in the `hub` workspace, whose default is
  // null — asking for a role cannot require a bundle any more than it can require the role. Carried
  // across at null, which is the answer it had.
  'role-requests': { bundle: null, reason: 'Anyone may ask for a role; the approve/deny API is admin-gated server-side.' },
  // C13a, the eighth in eight slices. `/api/admin/compliance` mirrored `/admin/compliance`, now the
  // Jobs portal's `compliance` tab. `work` workspace → `office`, carried across unchanged.
  //
  // Eight for eight is not eight mistakes, it is a missing mechanism: the API gate classifies by
  // MIRRORING the page registry, so deleting a page row silently unclassifies its endpoints, and
  // the only thing that catches it is this test. Worth a note for whoever writes C14's sweep.
  'compliance': { bundle: 'office', reason: 'Licences, insurance and calibration; mirrored /admin/compliance (work workspace) until C13a made it a tab.' },
  // C13b, the ninth in nine. Its page row is back (a thread is a record), but the API group is
  // resolved by NAME rather than by walking to the page, so it needs saying here too.
  'discussions': { bundle: 'office', reason: 'Firm-wide threads; mirrored /admin/discussions (office workspace) until C13b made it a tab.' },
  // Which pages this firm has switched off (§11 of PAGE_CONSOLIDATION). Ungated for the same
  // reason `settings` is, and one more: EVERY signed-in user reads this on every admin page to draw
  // their own navigation. A bundle gate here would empty the sidebar of anyone on a lapsed plan —
  // and it would do it silently, because an unreadable toggle map correctly means "everything is
  // on" and a REFUSED one is indistinguishable from a firm that has switched nothing off.
  'feature-toggles': { bundle: null, reason: 'Which pages a firm uses is account-level, and the nav reads it on every page.' },
  // The firm's own name, phone and address (audit item 8h). Every screen renders it, including the
  // ones that stay reachable on a lapsed plan — gating it would leave a firm looking at an app with
  // no name on it while trying to fix their subscription.
  'tenant': { bundle: null, reason: 'A firm\'s own identity is not a product feature.' },
  // Getting field data OUT of a collector and into the app (audit §3d). Gated to `field`: this is
  // the crew-facing product, and a firm that bought only Office has no crews to collect it. Named
  // explicitly rather than derived, because the page it mirrors lives under Work Mode while the
  // capability being sold is Field.
  'field-ingest': { bundle: 'field', reason: 'Collector ingestion is the field product.' },
  // The reader's side of the same capability (§3d item 8p): one feed merging phone captures and
  // collector arrivals. Same bundle as the ingestion it reads — a firm that cannot ingest has
  // nothing for this to show, and gating them differently would sell a window onto an empty room.
  'field-live': { bundle: 'field', reason: 'The live field feed reads what field ingestion writes.' },
  // The money spine (audit Phase 2 #9/#11). All `office`: proposals, deliverables, change orders and
  // receivables are the back-office product, and a firm that bought only Recon or Draft has no
  // customers of its own to invoice through this. Named rather than derived — proposals hang off a
  // lead and deliverables off a job, so the workspace default would scatter them across two bundles
  // for what is one workflow.
  'proposals': { bundle: 'office', reason: 'Proposals are the office product.' },
  'deliverables': { bundle: 'office', reason: 'Document control is the office product.' },
  // Staged, payment-gated delivery (seed 686): when each part of a job releases to the customer. Same
  // bundle as deliverables and the payment spine — it is the office product, and named rather than
  // derived because it hangs off a job but is one invoicing workflow.
  'delivery-stages': { bundle: 'office', reason: 'Staged payment-gated delivery is the office product.' },
  // The "Paid — needs action" office queue (seed 685): file with the county, record, mail, deliver,
  // once a job is paid. Office product, same as the deliverables and payments it closes out.
  'post-payment-tasks': { bundle: 'office', reason: 'The post-payment office queue is the office product.' },
  'change-orders': { bundle: 'office', reason: 'Change orders are the office product.' },
  'ar-aging': { bundle: 'office', reason: 'Receivables are the office product.' },
  // F1b / F2b, classified 2026-08-04 — the guard caught both the day after they shipped, which is
  // its job: an unclassified API route is one nobody has decided the commercial answer for, and the
  // default would be to leak or to over-refuse depending on which way the resolver falls.
  //
  // Bookkeeping, so `office` — the same bundle as receipts and receivables. Both read what a job
  // really cost and what the customer was really charged, which is the bookkeeping product rather
  // than an account-level surface like billing.
  'payment-cards': { bundle: 'office', reason: 'Card bookkeeping is the office product.' },
  'cost-recoveries': { bundle: 'office', reason: 'Pass-through recovery is bookkeeping — the office product.' },
  'portal-access': { bundle: 'office', reason: 'The customer portal is the office product.' },
  // Setting the firm up. Gating this would be the sharpest possible own goal: a firm whose plan is
  // not yet resolved could not reach the checklist that tells it how to finish signing up.
  'onboarding': { bundle: null, reason: 'The first-run checklist must work before anything is bought.' },
  // The AI layer (audit §5). All open: the assistant, its generated page help and its proactive
  // alerts span every workspace, so gating them to one bundle would make the help drawer stop
  // working on exactly the pages a firm did not buy — which is where somebody most needs help.
  'assistant': { bundle: null, reason: 'The assistant spans every workspace; it gates its own tools by role.' },
  // C0g (2026-08-15) — the surveying field assistant, previously reached at
  // `/api/admin/work-mode/assistant` and classified under the retired shell's segment. Open for the
  // same reason as `assistant`: it answers bearings and angle questions for whoever is holding the
  // phone, and gating trigonometry to a bundle sells nothing.
  'field-assistant': { bundle: null, reason: 'Answers surveying maths for anyone on the job; gating trigonometry to a tier sells nothing.' },
  'help': { bundle: null, reason: 'A help drawer that stops working on unbought pages is where help is most needed.' },
  'alerts': { bundle: null, reason: 'Alerts span every bundle a firm holds, like notifications.' },
  // Ephemeral almanac/utility lookups. Gating a sunrise time sells nothing and breaks scheduling for
  // a firm that bought the wrong half.
  'sun': { bundle: null, reason: 'An almanac lookup is not a product tier.' },
  'weather': { bundle: null, reason: 'An almanac lookup is not a product tier.' },
  'calculator-state': { bundle: null, reason: 'Scratch state for a calculator — no data of value behind it.' },

  // ── Office: how a firm runs itself ───────────────────────────────────────────────────────────
  'clock-session': { bundle: 'office', reason: 'Time capture — the "clock in → get paid" spine (D3).' },
  'time-logs': { bundle: 'office', reason: 'Time capture — the "clock in → get paid" spine (D3).' },
  'pto': { bundle: 'office', reason: 'Leave management is people operations.' },
  'pay-config': { bundle: 'office', reason: 'Pay rules are people operations.' },
  'badges': { bundle: 'office', reason: 'Rewards/XP sit in the Office workspace with pay progression.' },
  'xp': { bundle: 'office', reason: 'Rewards/XP sit in the Office workspace with pay progression.' },
  'reply-templates': { bundle: 'office', reason: 'Lead handling is Office (lead → job → invoice).' },
  'google-calendar': { bundle: 'office', reason: 'Scheduling integration.' },
  'activity-tags': { bundle: 'office', reason: 'Taxonomy for the activity log and timeline.' },
  'maintenance': { bundle: 'office', reason: 'Equipment upkeep — the Equipment workspace defaults to Office.' },
  'media': { bundle: 'office', reason: 'The shared media library is general business content.' },
};

/** Turn an API pathname into the page path whose bundle it inherits.
 *  `/api/admin/research/abc/full-extract` → `/admin/research/abc/full-extract`. */
export function pagePathForApi(pathname: string): string | null {
  if (!pathname.startsWith('/api/admin')) return null;
  return '/admin' + pathname.slice('/api/admin'.length);
}

const groupOf = (pathname: string): string | null => {
  const rest = pathname.slice('/api/admin/'.length);
  const seg = rest.split(/[/?]/)[0];
  return seg || null;
};

/**
 * Decide the bundle gate for an API pathname.
 *
 * **Unclassified is refused, not allowed.** The cost of being wrong runs one way, and the deciding
 * factor is how fast the mistake is found: a route wrongly *blocked* produces a support call within
 * minutes from a paying customer, and a route wrongly *open* produces a paid feature given away
 * silently, forever, discovered by nobody. §1.2 made the same call for the same reason.
 *
 * This is safe to fail closed on because it cannot fire for Starr — the gate only applies to a
 * session carrying org memberships, and the ratchet test means a route reaches production classified
 * or does not reach it at all.
 */
export function apiGateFor(pathname: string): ApiGateDecision {
  if (!pathname.startsWith('/api/admin/')) {
    return { kind: 'open', reason: 'Not an admin API route; gated by its own handler.' };
  }

  const group = groupOf(pathname);
  if (group && group in API_GROUP_GATES) {
    const g = API_GROUP_GATES[group];
    return g.bundle ? { kind: 'bundle', bundle: g.bundle } : { kind: 'open', reason: g.reason };
  }

  // Derived from the page registry — the single source of truth for what a route belongs to.
  const page = pagePathForApi(pathname);
  if (page) {
    const bundle = bundleForRoute(page);
    if (bundle) return { kind: 'bundle', bundle };
    // `bundleForRoute` returning null is a real answer for a KNOWN route (always-available or
    // operator-only). It is not an answer for a path it has never heard of, and the two are
    // indistinguishable from here — which is exactly what `unclassified` exists to catch.
    if (knownToRegistry(page)) {
      return { kind: 'open', reason: 'The page this mirrors is always-available or operator-only.' };
    }

    // Some page trees are registered only at their LEAVES. `/admin/email/new` and `/admin/email/sent`
    // exist; `/admin/email` does not — so `/api/admin/email/log` mirrors a path the registry cannot
    // resolve, despite the feature plainly being registered. Found by the ratchet below, which is
    // what it is for.
    //
    // The workspace is therefore taken from the group's registered descendants. This stays a
    // derivation rather than becoming a list, and it refuses when the descendants DISAGREE — a group
    // spanning two bundles is a real product question (which half did the firm buy?) and guessing it
    // would silently pick one.
    const sibling = bundleFromSiblings(page);
    if (sibling !== undefined) {
      return sibling === null
        ? { kind: 'open', reason: 'Every registered page in this group is always-available.' }
        : { kind: 'bundle', bundle: sibling };
    }
  }

  return { kind: 'unclassified' };
}

/** The bundle every registered page under `/admin/<group>` agrees on.
 *  `undefined` = no registered descendants, or they disagree. */
function bundleFromSiblings(pagePath: string): BundleId | null | undefined {
  const group = '/admin/' + pagePath.slice('/admin/'.length).split('/')[0];
  if (group === '/admin/') return undefined;

  const found = new Set<BundleId | null>();
  for (const r of ADMIN_ROUTES) {
    if (r.href === group || r.href.startsWith(group + '/')) found.add(bundleForRoute(r.href));
  }
  return found.size === 1 ? [...found][0] : undefined;
}

/** Whether the page registry resolves this path to a workspace at all. Kept separate so the "null
 *  means always-available" and "null means never heard of it" cases stay distinguishable. */
function knownToRegistry(pagePath: string): boolean {
  // Prefix-based: returns a workspace for anything under a registered tree.
  return workspaceOf(pagePath) != null;
}

/** Whether a caller holding `bundles` may reach `pathname`. */
export function canAccessApi(pathname: string, bundles: BundleId[]): boolean {
  const decision = apiGateFor(pathname);
  if (decision.kind === 'open') return true;
  if (decision.kind === 'unclassified') return false;
  return hasBundle(bundles, decision.bundle);
}
