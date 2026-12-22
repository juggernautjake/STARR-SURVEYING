// lib/payments/delivery-stages.ts — "release this part of the job when THIS happens."
//
// Plan: docs/planning/in-progress/POST_PAYMENT_DELIVERY_2026-12-20.md (staged-release extension).
//
// Owner, via Jacob, 2026-12-21: a job can be delivered in stages, each gated on a different payment
// condition — an up-front deposit unlocks the first set of files, a final payment unlocks the rest —
// or delivered regardless of payment when we choose. "Set it up any way we want or need."
//
// ── WHY THIS IS A PURE MODULE (same reason as post-payment.ts) ────────────────────────────────────
// The decision "is this stage's gate satisfied, and which files are unlocked" must be identical in
// three places: the Stripe webhook, the office "Mark cleared" route, and the customer portal (which
// computes unlocked files on every read, so it is right even before the webhook runs). A rule that
// lives in one of them answers differently in the others. So the rule lives here, with no I/O.
//
// ── THE GATE TYPES ────────────────────────────────────────────────────────────────────────────────
//   immediate     — released as soon as the files are sealed, regardless of payment.
//   invoice_paid  — a specific invoice is paid in full (deposit / final / milestone invoices).
//   amount_paid   — cumulative cleared payment across the job reaches a dollar threshold.
//   percent_paid  — cumulative cleared payment across the job reaches a % of what is invoiced.
//   full_payment  — every non-voided invoice on the job is paid (seed-685's whole-job default).
//   manual        — nothing automatic; the office releases it by hand (sets released_at).
//
// A stage with `released_at` set is already released — the gate is moot and the engine never re-fires
// it. `manual` is the only gate that is never satisfied by this function: it is released only by the
// office action that stamps released_at.

export type GateType =
  | 'immediate'
  | 'invoice_paid'
  | 'amount_paid'
  | 'percent_paid'
  | 'full_payment'
  | 'manual';

export const GATE_LABEL: Record<GateType, string> = {
  immediate: 'Release immediately (no payment required)',
  invoice_paid: 'When a specific invoice is paid',
  amount_paid: 'When a dollar amount is paid',
  percent_paid: 'When a percentage is paid',
  full_payment: 'When the job is paid in full',
  manual: 'Manual — release by hand',
};

/** A delivery stage, with only the fields the decision needs. The DB row has more (name, position…). */
export interface StageLike {
  id: string;
  gate_type: GateType;
  gate_invoice_id?: string | null;
  gate_amount_cents?: number | null;
  gate_percent?: number | null;
  released_at?: string | null;
}

/** A deliverable, with only the fields the gate cares about. */
export interface StagedDeliverable {
  id: string;
  state?: string | null;
  stage_id?: string | null;
}

/** The money facts for a whole job, derived once from its invoices + payments. */
export interface PaymentContext {
  /** Sum of total_cents over non-voided invoices. */
  invoicedCents: number;
  /** Sum of cleared (succeeded, net of refunds) payment across the job. */
  paidCents: number;
  /** Ids of invoices that are fully paid. */
  paidInvoiceIds: ReadonlySet<string>;
  /** Every non-voided invoice is paid AND there is at least one. */
  fullyPaid: boolean;
}

/** Raw rows, as the orchestrator / portal load them, for buildPaymentContext. */
export interface InvoiceRowLike {
  id: string;
  total_cents?: number | null;
  status?: string | null;
}
export interface PaymentRowLike {
  invoice_id?: string | null;
  amount_cents?: number | null;
  refunded_cents?: number | null;
  status?: string | null;
}

/**
 * Turn a job's invoices + payments into the money facts the gates read. Pure, so the webhook, the
 * clear route and the portal all compute the same context from the same rows.
 */
export function buildPaymentContext(
  invoices: ReadonlyArray<InvoiceRowLike> | null | undefined,
  payments: ReadonlyArray<PaymentRowLike> | null | undefined,
): PaymentContext {
  const live = (invoices ?? []).filter((i) => (i.status ?? '').toLowerCase() !== 'voided');
  const invoicedCents = live.reduce((sum, i) => sum + (i.total_cents ?? 0), 0);
  const paidCents = (payments ?? [])
    .filter((p) => (p.status ?? '').toLowerCase() === 'succeeded')
    .reduce((sum, p) => sum + Math.max(0, (p.amount_cents ?? 0) - (p.refunded_cents ?? 0)), 0);
  const paidInvoiceIds = new Set(
    live.filter((i) => (i.status ?? '').toLowerCase() === 'paid').map((i) => i.id),
  );
  const fullyPaid = live.length > 0 && live.every((i) => (i.status ?? '').toLowerCase() === 'paid');
  return { invoicedCents, paidCents, paidInvoiceIds, fullyPaid };
}

/**
 * Is this stage's gate satisfied right now? (Ignores released_at — "already released" is the caller's
 * concern.) `manual` is never satisfied here; it is released only by the office action.
 */
export function isGateSatisfied(stage: StageLike, ctx: PaymentContext): boolean {
  switch (stage.gate_type) {
    case 'immediate':
      return true;
    case 'manual':
      return false;
    case 'invoice_paid':
      return Boolean(stage.gate_invoice_id) && ctx.paidInvoiceIds.has(stage.gate_invoice_id as string);
    case 'amount_paid':
      return typeof stage.gate_amount_cents === 'number' && ctx.paidCents >= stage.gate_amount_cents;
    case 'percent_paid': {
      if (typeof stage.gate_percent !== 'number') return false;
      if (ctx.invoicedCents <= 0) return false;
      // paid / invoiced >= percent / 100, without floating-point division surprises.
      return ctx.paidCents * 100 >= stage.gate_percent * ctx.invoicedCents;
    }
    case 'full_payment':
      return ctx.fullyPaid;
    default:
      return false;
  }
}

/** A stage is "open" for release when its gate is satisfied and it has not been released yet. */
export function isStageReleasable(stage: StageLike, ctx: PaymentContext): boolean {
  return !stage.released_at && isGateSatisfied(stage, ctx);
}

const SEALED = 'final';
function isSealed(d: StagedDeliverable): boolean {
  return (d.state ?? '').toLowerCase() === SEALED;
}

/**
 * Which of a stage's deliverables are sealed and so may actually be released/downloaded. A stage whose
 * gate is satisfied but whose files are not sealed yet releases nothing now — it holds, and the file
 * goes out when it is sealed (same one hard rule as post-payment.ts).
 */
export function sealedDeliverablesForStage(
  stageId: string,
  deliverables: ReadonlyArray<StagedDeliverable> | null | undefined,
): StagedDeliverable[] {
  return (deliverables ?? []).filter((d) => d.stage_id === stageId && isSealed(d));
}

/**
 * The downloadable set, computed live, for a job that HAS stages. A deliverable is unlocked when:
 *   · its stage is released (released_at set), OR
 *   · its stage's gate is currently satisfied, OR
 *   · it is unassigned (stage_id NULL) and the job is paid in full (the safe default).
 * Sealing is enforced elsewhere (the portal only ever exposes sealed/issued files); this is purely the
 * payment gate. Returns the set of unlocked deliverable ids.
 */
export function unlockedDeliverableIds(
  deliverables: ReadonlyArray<StagedDeliverable> | null | undefined,
  stages: ReadonlyArray<StageLike> | null | undefined,
  ctx: PaymentContext,
): Set<string> {
  const byId = new Map((stages ?? []).map((s) => [s.id, s]));
  const unlocked = new Set<string>();
  for (const d of deliverables ?? []) {
    if (!d.stage_id) {
      if (ctx.fullyPaid) unlocked.add(d.id); // unassigned → gated on full payment
      continue;
    }
    const stage = byId.get(d.stage_id);
    if (!stage) {
      // Orphaned reference (stage deleted). Fall back to the safe default.
      if (ctx.fullyPaid) unlocked.add(d.id);
      continue;
    }
    if (stage.released_at || isGateSatisfied(stage, ctx)) unlocked.add(d.id);
  }
  return unlocked;
}
