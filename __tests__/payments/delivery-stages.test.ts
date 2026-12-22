// The pure staged-release logic (lib/payments/delivery-stages.ts): the gate decision, the money
// context it reads, and the live "which files are unlocked" computation. Plus a source-lock on the
// seed 686 schema.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildPaymentContext,
  isGateSatisfied,
  isStageReleasable,
  sealedDeliverablesForStage,
  unlockedDeliverableIds,
  type StageLike,
  type PaymentContext,
} from '@/lib/payments/delivery-stages';

const ctx = (over: Partial<PaymentContext> = {}): PaymentContext => ({
  invoicedCents: 0,
  paidCents: 0,
  paidInvoiceIds: new Set<string>(),
  fullyPaid: false,
  ...over,
});
const stage = (over: Partial<StageLike>): StageLike => ({ id: 's1', gate_type: 'full_payment', ...over });

describe('buildPaymentContext', () => {
  it('sums invoiced and paid, ignores voided, tracks paid invoice ids and full payment', () => {
    const invoices = [
      { id: 'a', total_cents: 50000, status: 'paid' },
      { id: 'b', total_cents: 50000, status: 'partial' },
      { id: 'c', total_cents: 99999, status: 'voided' }, // ignored
    ];
    const payments = [
      { invoice_id: 'a', amount_cents: 50000, status: 'succeeded' },
      { invoice_id: 'b', amount_cents: 20000, status: 'succeeded' },
      { invoice_id: 'b', amount_cents: 10000, status: 'pending' }, // not cleared
    ];
    const c = buildPaymentContext(invoices, payments);
    expect(c.invoicedCents).toBe(100000);
    expect(c.paidCents).toBe(70000);
    expect(c.paidInvoiceIds.has('a')).toBe(true);
    expect(c.paidInvoiceIds.has('b')).toBe(false);
    expect(c.fullyPaid).toBe(false);
  });

  it('nets refunds out of paid, and fullyPaid needs at least one invoice', () => {
    expect(buildPaymentContext([], []).fullyPaid).toBe(false);
    const c = buildPaymentContext(
      [{ id: 'a', total_cents: 10000, status: 'paid' }],
      [{ invoice_id: 'a', amount_cents: 10000, refunded_cents: 4000, status: 'succeeded' }],
    );
    expect(c.paidCents).toBe(6000);
    expect(c.fullyPaid).toBe(true);
  });
});

describe('isGateSatisfied', () => {
  it('immediate is always satisfied; manual never (from the gate alone)', () => {
    expect(isGateSatisfied(stage({ gate_type: 'immediate' }), ctx())).toBe(true);
    expect(isGateSatisfied(stage({ gate_type: 'manual' }), ctx({ fullyPaid: true }))).toBe(false);
  });

  it('invoice_paid needs that exact invoice paid', () => {
    const s = stage({ gate_type: 'invoice_paid', gate_invoice_id: 'dep' });
    expect(isGateSatisfied(s, ctx({ paidInvoiceIds: new Set(['other']) }))).toBe(false);
    expect(isGateSatisfied(s, ctx({ paidInvoiceIds: new Set(['dep']) }))).toBe(true);
  });

  it('amount_paid trips at the threshold', () => {
    const s = stage({ gate_type: 'amount_paid', gate_amount_cents: 30000 });
    expect(isGateSatisfied(s, ctx({ paidCents: 29999 }))).toBe(false);
    expect(isGateSatisfied(s, ctx({ paidCents: 30000 }))).toBe(true);
  });

  it('percent_paid uses paid/invoiced, guarded against divide-by-zero', () => {
    const s = stage({ gate_type: 'percent_paid', gate_percent: 50 });
    expect(isGateSatisfied(s, ctx({ invoicedCents: 0, paidCents: 0 }))).toBe(false);
    expect(isGateSatisfied(s, ctx({ invoicedCents: 100000, paidCents: 49999 }))).toBe(false);
    expect(isGateSatisfied(s, ctx({ invoicedCents: 100000, paidCents: 50000 }))).toBe(true);
  });

  it('full_payment follows fullyPaid', () => {
    expect(isGateSatisfied(stage({ gate_type: 'full_payment' }), ctx({ fullyPaid: false }))).toBe(false);
    expect(isGateSatisfied(stage({ gate_type: 'full_payment' }), ctx({ fullyPaid: true }))).toBe(true);
  });
});

describe('isStageReleasable', () => {
  it('false once released, even if the gate still reads satisfied', () => {
    const s = stage({ gate_type: 'immediate', released_at: '2026-12-21T00:00:00Z' });
    expect(isGateSatisfied(s, ctx())).toBe(true);
    expect(isStageReleasable(s, ctx())).toBe(false);
  });
  it('true when unreleased and the gate is satisfied', () => {
    expect(isStageReleasable(stage({ gate_type: 'immediate' }), ctx())).toBe(true);
  });
});

describe('sealedDeliverablesForStage', () => {
  it('returns only this stage\'s sealed (final) files', () => {
    const d = [
      { id: 'd1', state: 'final', stage_id: 's1' },
      { id: 'd2', state: 'draft', stage_id: 's1' },
      { id: 'd3', state: 'final', stage_id: 's2' },
    ];
    expect(sealedDeliverablesForStage('s1', d).map((x) => x.id)).toEqual(['d1']);
  });
});

describe('unlockedDeliverableIds', () => {
  const deliverables = [
    { id: 'd1', state: 'final', stage_id: 'dep' },   // deposit stage
    { id: 'd2', state: 'final', stage_id: 'fin' },   // final stage
    { id: 'd3', state: 'final', stage_id: null },    // unassigned
  ];
  const stages: StageLike[] = [
    { id: 'dep', gate_type: 'invoice_paid', gate_invoice_id: 'depInv' },
    { id: 'fin', gate_type: 'full_payment' },
  ];

  it('deposit paid → deposit files unlock, final + unassigned stay locked', () => {
    const c = ctx({ paidInvoiceIds: new Set(['depInv']), fullyPaid: false });
    const u = unlockedDeliverableIds(deliverables, stages, c);
    expect(u.has('d1')).toBe(true);
    expect(u.has('d2')).toBe(false);
    expect(u.has('d3')).toBe(false);
  });

  it('fully paid → everything unlocks (final gate + unassigned default)', () => {
    const c = ctx({ paidInvoiceIds: new Set(['depInv']), fullyPaid: true });
    const u = unlockedDeliverableIds(deliverables, stages, c);
    expect([...u].sort()).toEqual(['d1', 'd2', 'd3']);
  });

  it('a released stage unlocks its files even if the gate would now read unsatisfied', () => {
    const released: StageLike[] = [{ id: 'dep', gate_type: 'manual', released_at: '2026-12-21T00:00:00Z' }];
    const u = unlockedDeliverableIds([{ id: 'd1', state: 'final', stage_id: 'dep' }], released, ctx());
    expect(u.has('d1')).toBe(true);
  });

  it('an orphaned stage_id falls back to the full-payment default', () => {
    const u0 = unlockedDeliverableIds([{ id: 'd9', state: 'final', stage_id: 'gone' }], [], ctx({ fullyPaid: false }));
    expect(u0.has('d9')).toBe(false);
    const u1 = unlockedDeliverableIds([{ id: 'd9', state: 'final', stage_id: 'gone' }], [], ctx({ fullyPaid: true }));
    expect(u1.has('d9')).toBe(true);
  });
});

// ── Source-lock: the seed 686 schema ────────────────────────────────────────────────────────────────
const repoRoot = path.join(__dirname, '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

describe('seed 686 — schema', () => {
  const SEED = read('seeds/686_delivery_stages.sql');
  it('creates delivery_stages with the gate_type CHECK covering every gate', () => {
    expect(SEED).toMatch(/CREATE TABLE IF NOT EXISTS public\.delivery_stages/);
    for (const g of ['immediate', 'invoice_paid', 'amount_paid', 'percent_paid', 'full_payment', 'manual']) {
      expect(SEED).toContain(`'${g}'`);
    }
  });
  it('enforces that a gate carries its own field', () => {
    expect(SEED).toMatch(/delivery_stages_gate_fields CHECK/);
  });
  it('adds deliverables.stage_id', () => {
    expect(SEED).toMatch(/ALTER TABLE public\.deliverables\s*\n?\s*ADD COLUMN IF NOT EXISTS stage_id uuid/);
  });
});
