// lib/payments/portal-gate.ts — "pay, then download."
//
// Plan: docs/planning/in-progress/POST_PAYMENT_DELIVERY_2026-12-20.md (slice 5).
//
// Owner, via Jacob, 2026-12-20: once a customer pays, they can access their files. So the customer
// portal (app/api/public/portal/[token]/route.ts) always SHOWS that a sealed document exists — name,
// status, seal date — but withholds the downloadable `file_url` until the job is paid. The customer
// sees "your plat is ready, it unlocks when the invoice is paid," not a locked door with no label.
//
// Pure, so it is unit-tested and identical wherever it runs. The portal route supplies the two facts:
// whether the post-payment flow already released the files, and the job's invoices.

/** Only the status matters for whether money is still owed. */
export interface GateInvoice {
  status?: string | null;
}

/** An invoice with any of these statuses means the customer still owes money on this job. */
const OWING = new Set(['issued', 'partial', 'overdue']);

export function hasOutstandingBalance(invoices: ReadonlyArray<GateInvoice> | null | undefined): boolean {
  return (invoices ?? []).some((i) => OWING.has((i?.status ?? '').toLowerCase()));
}

/**
 * Are the job's files unlocked for download?
 *
 * Yes if the post-payment flow already released them (`released_at` set — the sealed-and-paid case).
 * Otherwise yes only when nothing is owed: all invoices paid, or there is no invoice at all. A job
 * with an outstanding balance and no release stays locked. This never traps a legacy job that was
 * paid outside the app (no outstanding invoice ⇒ unlocked).
 */
export function filesUnlocked(
  releasedAt: string | null | undefined,
  invoices: ReadonlyArray<GateInvoice> | null | undefined,
): boolean {
  if (releasedAt) return true;
  return !hasOutstandingBalance(invoices);
}

export const LOCKED_REASON =
  'Your documents are ready. They will be available to download here as soon as your invoice is paid.';

/**
 * Apply the gate to the deliverables going to the customer. When unlocked, they pass through with
 * `locked: false`. When locked, the row keeps its name/status/dates but its `file_url` is removed —
 * the customer learns the document exists and is sealed, and that paying unlocks it.
 */
export function gateDeliverableFiles<T extends { file_url?: string | null }>(
  deliverables: ReadonlyArray<T> | null | undefined,
  unlocked: boolean,
): Array<T & { locked: boolean }> {
  return (deliverables ?? []).map((d) =>
    unlocked ? { ...d, locked: false } : { ...d, file_url: null, locked: true },
  );
}

/**
 * The staged version of the gate: each deliverable is unlocked or locked on its own, by whether its
 * id is in `unlockedIds` (computed from the job's delivery stages — see delivery-stages.ts). A locked
 * row keeps its name/status/dates but loses its `file_url`, exactly like the whole-job gate. Used when
 * a job HAS delivery stages; jobs with none keep using `gateDeliverableFiles`.
 */
export function gateDeliverablesByUnlockedIds<T extends { id: string; file_url?: string | null }>(
  deliverables: ReadonlyArray<T> | null | undefined,
  unlockedIds: ReadonlySet<string>,
): Array<T & { locked: boolean }> {
  return (deliverables ?? []).map((d) =>
    unlockedIds.has(d.id) ? { ...d, locked: false } : { ...d, file_url: null, locked: true },
  );
}
