// lib/payments/post-payment.ts — "the customer paid; now what?"
//
// Plan: docs/planning/in-progress/POST_PAYMENT_DELIVERY_2026-12-20.md (slice 1).
//
// Owner, via Jacob, 2026-12-20: "Once the customer pays, then they can access their files and stuff,
// OR we are prompted to submit them to the county or mail/deliver whatever is needed." Decided with
// Jacob: the choice is made PER SERVICE TYPE, with defaults Hank confirms.
//
// ── WHY THIS IS A PURE MODULE ───────────────────────────────────────────────────────────────────
//
// The decision — release the files, prompt the office, or both, and whether a file is even allowed
// out yet — is small, it is where the real rules live, and it must be identical on both payment
// paths (the Stripe webhook and the office "Mark cleared" button). A rule that lives in one route
// gets a different answer on the other. So the rule lives here, as functions with no I/O, and both
// routes call it. The orchestrator in slice 3 does the database work around this decision.
//
// ── THE ONE HARD RULE ───────────────────────────────────────────────────────────────────────────
//
// A document reaches a customer ONLY when it is sealed and final. `deliverables.state === 'final'`
// means a licensed surveyor signed and sealed it (the route refuses "final" without a name and a
// registration number — seed 304 / the deliverables route). Paying does not make a draft final. So
// payment on a job with nothing sealed yet does NOT release anything: it holds, tells the office, and
// the file goes out automatically once it is sealed. Releasing an unsealed plat is the worst outcome
// here, so it is impossible by construction, not by remembering to check.

export type DeliveryMode =
  /** The deliverable is the customer's to download once it is sealed. Most jobs. */
  | 'release'
  /** We have to DO something after payment — file with the county, record, mail, hand-deliver. */
  | 'office_action'
  /** Both: release the customer's sealed copy AND file/record/mail. Plats, ALTA. */
  | 'both';

export type PostPaymentTaskType =
  | 'file_with_county'
  | 'record_document'
  | 'mail_hard_copies'
  | 'deliver_in_person'
  | 'release_files';

/** Human label for a task, used in the office prompt and the queue. */
export const TASK_LABEL: Record<PostPaymentTaskType, string> = {
  file_with_county: 'File the plat with the county',
  record_document: 'Record the document',
  mail_hard_copies: 'Mail the hard copies',
  deliver_in_person: 'Deliver in person',
  release_files: 'Release the sealed files to the customer',
};

/** Only the field the release guard cares about. The real row has many more. */
export interface DeliverableLike {
  state?: string | null;
}

/** Lowercased, trimmed, null-safe — survey_type is free-ish text and can be multi-type
 *  ("Legal description; Boundary; Topographic"), so every classifier matches on keywords. */
function norm(surveyType: string | null | undefined): string {
  return (surveyType ?? '').toLowerCase();
}

/** Does the service type involve filing a plat / recording with a county authority? */
function isPlatType(s: string): boolean {
  return /plat|subdivision|replat|short form|final plat|preliminary plat/.test(s);
}

/** ALTA/NSPS land-title surveys — delivered to the customer AND to the title company by mail. */
function isAltaType(s: string): boolean {
  return /alta|nsps|title survey/.test(s);
}

/**
 * The default behaviour for a service type, before any per-job override.
 *
 * Plats and ALTA deliver to the customer AND need us to file / mail, so they are `both`. Everything
 * else — boundary, elevation certificate, legal description, topo, staking — is the customer's
 * document to download, so it is `release`. Hank confirms this map (plan, "Open for Hank").
 */
export function defaultDeliveryMode(surveyType: string | null | undefined): DeliveryMode {
  const s = norm(surveyType);
  if (isPlatType(s) || isAltaType(s)) return 'both';
  return 'release';
}

/**
 * The office actions a service type requires after payment, by default. Conservative on purpose:
 * only the actions that are near-certain for the type. Anything else (recording an easement,
 * hand-delivery) is added per-job, not assumed here.
 */
export function requiredPostPaymentTasks(surveyType: string | null | undefined): PostPaymentTaskType[] {
  const s = norm(surveyType);
  if (isPlatType(s)) return ['file_with_county', 'mail_hard_copies'];
  if (isAltaType(s)) return ['mail_hard_copies'];
  return [];
}

/** True once at least one deliverable is sealed and final — the only thing that may reach a customer. */
export function canReleaseFiles(deliverables: ReadonlyArray<DeliverableLike> | null | undefined): boolean {
  return (deliverables ?? []).some((d) => (d?.state ?? '').toLowerCase() === 'final');
}

export interface PlanInput {
  surveyType: string | null | undefined;
  /** Per-job override of the mode; NULL falls back to `defaultDeliveryMode(surveyType)`. */
  deliveryModeOverride?: DeliveryMode | null;
  deliverables: ReadonlyArray<DeliverableLike> | null | undefined;
  /** Files were already released on an earlier run (idempotency) — don't release or text again. */
  alreadyReleased?: boolean;
}

export interface PostPaymentPlan {
  mode: DeliveryMode;
  /** Release sealed files to the customer's portal now. */
  releaseFiles: boolean;
  /** Set when a release is wanted but no sealed file exists yet — why it's held, for the office. */
  heldReason?: string;
  /** Office actions to open (none for a plain `release` job). */
  tasks: PostPaymentTaskType[];
  /** Text/email the customer that their files are ready. Only true when files actually release. */
  notifyCustomer: boolean;
  /** Tell the office — because there are tasks to do, or a release is held on a missing seal. */
  notifyOffice: boolean;
}

const HELD_REASON =
  'Paid, but there is no sealed final document to release yet. Seal and issue it and it goes to the ' +
  'customer automatically.';

/**
 * The whole decision, in one pure function. Both payment paths call this with the same inputs and get
 * the same plan. Idempotent in spirit: pass `alreadyReleased` and a second run won't re-release.
 */
export function planPostPayment(input: PlanInput): PostPaymentPlan {
  const mode = input.deliveryModeOverride ?? defaultDeliveryMode(input.surveyType);
  const wantRelease = mode === 'release' || mode === 'both';
  const wantOffice = mode === 'office_action' || mode === 'both';
  const sealed = canReleaseFiles(input.deliverables);
  const already = Boolean(input.alreadyReleased);

  const releaseFiles = wantRelease && sealed && !already;
  // Held only when we WANT to release, nothing is sealed, and we haven't already released. A release
  // that already happened is not "held".
  const heldReason = wantRelease && !sealed && !already ? HELD_REASON : undefined;

  const tasks = wantOffice ? requiredPostPaymentTasks(input.surveyType) : [];

  return {
    mode,
    releaseFiles,
    heldReason,
    tasks,
    notifyCustomer: releaseFiles,
    notifyOffice: tasks.length > 0 || Boolean(heldReason),
  };
}

export interface OfficePromptContext {
  invoiceNumber: string;
  customerName?: string | null;
  jobLabel?: string | null;
}

/**
 * The lines for the office alert (fed to the webhook's `tellOffice`). Returns an empty array when
 * there is nothing for a person to do, so the caller can skip sending.
 */
export function officeActionLines(plan: PostPaymentPlan, ctx: OfficePromptContext): string[] {
  if (!plan.notifyOffice) return [];
  const who = ctx.customerName ? ` (${ctx.customerName})` : '';
  const job = ctx.jobLabel ? ` — ${ctx.jobLabel}` : '';
  const lines = [`Invoice ${ctx.invoiceNumber}${who} is paid in full${job}.`];
  if (plan.tasks.length) {
    lines.push('Now that it is paid, this job needs:');
    for (const t of plan.tasks) lines.push(`  • ${TASK_LABEL[t]}`);
  }
  if (plan.heldReason) lines.push(plan.heldReason);
  return lines;
}
