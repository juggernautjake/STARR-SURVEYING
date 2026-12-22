// The post-payment orchestrator (lib/payments/post-payment-run.ts) and its wiring into both payment
// paths. Runtime tests drive onInvoicePaid against a fake Supabase client with the job-update + email
// helpers mocked, so the branches (release / office tasks / held / idempotent) are exercised for real.
// Source-lock tests confirm the Stripe webhook and the office clear route both call it on "paid", and
// that seed 685 defines the schema.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// vi.mock is hoisted above everything, so its factories can't close over ordinary top-level consts.
// vi.hoisted gives us spies that are created in the same hoisted phase.
const { portalLinkFor, jobReadyText, loadJob, sendEmailViaResend } = vi.hoisted(() => ({
  portalLinkFor: vi.fn(async () => 'https://starr-surveying.com/portal/tok'),
  jobReadyText: vi.fn(async () => [] as unknown[]),
  loadJob: vi.fn(async (_c: unknown, id: string) => ({
    id, name: 'Test', address: '1 A St', city: 'Belton', stage: 'delivery',
    client_name: null, client_phone: null, customer_id: null, origin_lead_id: null, org_id: 'org-1',
  })),
  sendEmailViaResend: vi.fn(async () => ({ id: 'email-1' })),
}));
vi.mock('@/lib/sms/job-updates', () => ({ portalLinkFor, jobReadyText, loadJob }));
vi.mock('@/lib/saas/notifications/email', () => ({ sendEmailViaResend }));
vi.mock('@/lib/saas/tenant-profile', () => ({ getTenantProfile: async () => ({ contactEmail: 'office@starr-surveying.com' }) }));

import { onInvoicePaid } from '@/lib/payments/post-payment-run';

// ── A small fake Supabase client ─────────────────────────────────────────────────────────────────
interface Fixture {
  invoice: Record<string, unknown> | null;
  job: Record<string, unknown> | null;
  deliverables: Array<{ state: string | null }>;
  priorPostPayment: { job_id: string; released_at: string | null } | null;
  openTasks: Array<{ type: string }>;
}
function makeClient(fx: Fixture) {
  const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
  const upserts: Array<{ table: string; row: Record<string, unknown> }> = [];
  const singleFor = (table: string): unknown => {
    if (table === 'customer_invoices') return fx.invoice;
    if (table === 'jobs') return fx.job;
    if (table === 'job_post_payment') return fx.priorPostPayment;
    return null;
  };
  const listFor = (table: string): unknown[] => {
    if (table === 'deliverables') return fx.deliverables;
    if (table === 'post_payment_tasks') return fx.openTasks;
    return [];
  };
  const from = (table: string) => {
    const q: Record<string, unknown> = {};
    const chain = () => q;
    q.select = chain; q.eq = chain; q.is = chain; q.order = chain; q.limit = chain;
    q.maybeSingle = () => Promise.resolve({ data: singleFor(table), error: null });
    q.insert = (row: Record<string, unknown>) => { inserts.push({ table, row }); return Promise.resolve({ error: null }); };
    q.upsert = (row: Record<string, unknown>) => { upserts.push({ table, row }); return Promise.resolve({ error: null }); };
    // Awaited directly (list queries) — make the builder thenable.
    q.then = (resolve: (v: { data: unknown[]; error: null }) => unknown) => resolve({ data: listFor(table), error: null });
    return q;
  };
  return { client: { from } as never, inserts, upserts };
}

const baseInvoice = { id: 'inv-1', job_id: 'job-1', invoice_number: 'INV-1001', customer_name: 'Jane', org_id: 'org-1', status: 'paid' };
const jobOf = (survey_type: string | null, delivery_mode: string | null = null) =>
  ({ id: 'job-1', name: 'Test', address: '1 A St', city: 'Belton', survey_type, stage: 'delivery', delivery_mode, org_id: 'org-1' });
const sealed = [{ state: 'draft' }, { state: 'final' }];
const unsealed = [{ state: 'draft' }];

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PAYMENTS_ALERT_EMAIL = 'office@starr-surveying.com';
});

describe('onInvoicePaid — release path', () => {
  it('boundary + sealed → releases files, texts the customer, opens no office task, records it', async () => {
    const { client, inserts, upserts } = makeClient({
      invoice: baseInvoice, job: jobOf('Boundary'), deliverables: sealed, priorPostPayment: null, openTasks: [],
    });
    const r = await onInvoicePaid(client, 'inv-1');
    expect(r.ran).toBe(true);
    expect(r.released).toBe(true);
    expect(portalLinkFor).toHaveBeenCalled();
    expect(jobReadyText).toHaveBeenCalledWith(client, 'job-1');
    expect(inserts.filter((i) => i.table === 'post_payment_tasks')).toHaveLength(0);
    expect(sendEmailViaResend).not.toHaveBeenCalled();
    const audit = upserts.find((u) => u.table === 'job_post_payment');
    expect(audit?.row.mode).toBe('release');
    expect(audit?.row.released_at).toBeTruthy();
  });
});

describe('onInvoicePaid — both path (plat)', () => {
  it('final plat + sealed → releases AND opens county/mail tasks AND emails the office', async () => {
    const { client, inserts, upserts } = makeClient({
      invoice: baseInvoice, job: jobOf('Final Plat'), deliverables: sealed, priorPostPayment: null, openTasks: [],
    });
    const r = await onInvoicePaid(client, 'inv-1');
    expect(r.released).toBe(true);
    const taskTypes = inserts.filter((i) => i.table === 'post_payment_tasks').map((i) => i.row.type);
    expect(taskTypes).toEqual(['file_with_county', 'mail_hard_copies']);
    expect(sendEmailViaResend).toHaveBeenCalledTimes(1);
    expect(upserts.find((u) => u.table === 'job_post_payment')?.row.mode).toBe('both');
  });

  it('does not re-open a task that is already open', async () => {
    const { client, inserts } = makeClient({
      invoice: baseInvoice, job: jobOf('Final Plat'), deliverables: sealed, priorPostPayment: null,
      openTasks: [{ type: 'file_with_county' }],
    });
    await onInvoicePaid(client, 'inv-1');
    const taskTypes = inserts.filter((i) => i.table === 'post_payment_tasks').map((i) => i.row.type);
    expect(taskTypes).toEqual(['mail_hard_copies']); // county one skipped
  });
});

describe('onInvoicePaid — held (nothing sealed yet)', () => {
  it('never releases an unsealed file; tells the office; records released_at null', async () => {
    const { client, upserts } = makeClient({
      invoice: baseInvoice, job: jobOf('Boundary'), deliverables: unsealed, priorPostPayment: null, openTasks: [],
    });
    const r = await onInvoicePaid(client, 'inv-1');
    expect(r.released).toBe(false);
    expect(jobReadyText).not.toHaveBeenCalled();
    expect(sendEmailViaResend).toHaveBeenCalledTimes(1); // held-reason alert
    expect(upserts.find((u) => u.table === 'job_post_payment')?.row.released_at).toBeNull();
  });
});

describe('onInvoicePaid — idempotency & guards', () => {
  it('already released → no re-release, no re-text, no email', async () => {
    const { client } = makeClient({
      invoice: baseInvoice, job: jobOf('Boundary'), deliverables: sealed,
      priorPostPayment: { job_id: 'job-1', released_at: '2026-12-20T00:00:00Z' }, openTasks: [],
    });
    const r = await onInvoicePaid(client, 'inv-1');
    expect(r.released).toBe(false);
    expect(jobReadyText).not.toHaveBeenCalled();
    expect(sendEmailViaResend).not.toHaveBeenCalled();
  });

  it('invoice not paid → does nothing', async () => {
    const { client } = makeClient({
      invoice: { ...baseInvoice, status: 'partial' }, job: jobOf('Boundary'), deliverables: sealed, priorPostPayment: null, openTasks: [],
    });
    const r = await onInvoicePaid(client, 'inv-1');
    expect(r.ran).toBe(false);
    expect(portalLinkFor).not.toHaveBeenCalled();
  });

  it('invoice has no job → does nothing', async () => {
    const { client } = makeClient({
      invoice: { ...baseInvoice, job_id: null }, job: null, deliverables: [], priorPostPayment: null, openTasks: [],
    });
    const r = await onInvoicePaid(client, 'inv-1');
    expect(r.ran).toBe(false);
  });
});

// ── Source-lock: the wiring ───────────────────────────────────────────────────────────────────────
const repoRoot = path.join(__dirname, '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

describe('wiring — both payment paths call onInvoicePaid on paid', () => {
  it('the Stripe webhook fires it when the invoice is paid', () => {
    const SRC = read('app/api/webhooks/stripe/route.ts');
    expect(SRC).toMatch(/from '@\/lib\/payments\/post-payment-run'/);
    expect(SRC).toMatch(/inv\.status === 'paid'[\s\S]*onInvoicePaid\(supabaseAdmin, invoiceId\)/);
  });

  it('the office clear route fires it when the cleared payment tips to paid', () => {
    const SRC = read('app/api/admin/payment-attempts/[id]/clear/route.ts');
    expect(SRC).toMatch(/from '@\/lib\/payments\/post-payment-run'/);
    expect(SRC).toMatch(/nextStatus === 'paid'[\s\S]*onInvoicePaid\(supabaseAdmin, invoice\.id\)/);
  });
});

describe('seed 685 — schema', () => {
  const SEED = read('seeds/685_post_payment_delivery.sql');
  it('adds the per-job delivery_mode with a CHECK', () => {
    expect(SEED).toMatch(/ADD COLUMN IF NOT EXISTS delivery_mode TEXT/);
    expect(SEED).toMatch(/delivery_mode IN \('release', 'office_action', 'both'\)/);
  });
  it('creates the office task table and the idempotency table', () => {
    expect(SEED).toMatch(/CREATE TABLE IF NOT EXISTS public\.post_payment_tasks/);
    expect(SEED).toMatch(/CREATE TABLE IF NOT EXISTS public\.job_post_payment/);
    expect(SEED).toMatch(/uq_post_payment_task_open_type/);
  });
});
