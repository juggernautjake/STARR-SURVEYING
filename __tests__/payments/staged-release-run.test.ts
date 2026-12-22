// The staged-release orchestrator paths in lib/payments/post-payment-run.ts: runStagedRelease (via
// onInvoicePaid when a job has delivery stages) and releaseStageNow (the office "Release now" / the
// way a manual stage is released). Driven against a fake Supabase client with the job-update + email
// helpers mocked, so the real branches run: a deposit stage releases on its invoice, a stage holds
// when nothing is sealed, a released stage is idempotent, and a manual release stamps + texts.

import { describe, it, expect, vi, beforeEach } from 'vitest';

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

import { onInvoicePaid, releaseStageNow } from '@/lib/payments/post-payment-run';

interface Fixture {
  invoice: Record<string, unknown> | null;
  job: Record<string, unknown> | null;
  stages: Array<Record<string, unknown>>;
  jobInvoices: Array<Record<string, unknown>>;
  payments: Array<Record<string, unknown>>;
  deliverables: Array<Record<string, unknown>>;
  openTasks: Array<{ type: string }>;
}
function makeClient(fx: Fixture) {
  const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
  const updates: Array<{ table: string; row: Record<string, unknown>; match: Record<string, unknown> }> = [];
  const singleFor = (table: string, match: Record<string, unknown>): unknown => {
    if (table === 'customer_invoices') return fx.invoice;
    if (table === 'jobs') return fx.job;
    if (table === 'delivery_stages') return fx.stages.find((s) => s.id === match.id) ?? null;
    return null;
  };
  const listFor = (table: string): unknown[] => {
    if (table === 'delivery_stages') return fx.stages;
    if (table === 'customer_invoices') return fx.jobInvoices;
    if (table === 'payments') return fx.payments;
    if (table === 'deliverables') return fx.deliverables;
    if (table === 'post_payment_tasks') return fx.openTasks;
    return [];
  };
  const from = (table: string) => {
    const match: Record<string, unknown> = {};
    const q: Record<string, unknown> = {};
    const chain = () => q;
    q.select = chain; q.order = chain; q.in = chain; q.is = chain; q.limit = chain;
    q.eq = (col: string, val: unknown) => { match[col] = val; return q; };
    q.maybeSingle = () => Promise.resolve({ data: singleFor(table, match), error: null });
    q.insert = (row: Record<string, unknown>) => { inserts.push({ table, row }); return Promise.resolve({ error: null }); };
    q.update = (row: Record<string, unknown>) => {
      const u = { table, row, match: { ...match } };
      updates.push(u);
      return { eq: (c: string, v: unknown) => { u.match[c] = v; return Promise.resolve({ error: null }); } };
    };
    q.then = (resolve: (v: { data: unknown[]; error: null }) => unknown) => resolve({ data: listFor(table), error: null });
    return q;
  };
  return { client: { from } as never, inserts, updates };
}

const job = { id: 'job-1', name: 'Test', address: '1 A St', city: 'Belton', survey_type: 'Boundary', stage: 'delivery', delivery_mode: null, org_id: 'org-1' };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PAYMENTS_ALERT_EMAIL = 'office@starr-surveying.com';
});

describe('runStagedRelease — deposit invoice unlocks the deposit stage', () => {
  it('releases the deposit stage files, texts the customer, leaves the final stage locked', async () => {
    const fx: Fixture = {
      invoice: { id: 'depInv', job_id: 'job-1', invoice_number: 'INV-1', customer_name: 'Jane', org_id: 'org-1', status: 'paid' },
      job,
      stages: [
        { id: 'dep', name: 'Deposit set', gate_type: 'invoice_paid', gate_invoice_id: 'depInv', gate_amount_cents: null, gate_percent: null, tasks: [], notify_customer: true, released_at: null },
        { id: 'fin', name: 'Final set', gate_type: 'full_payment', gate_invoice_id: null, gate_amount_cents: null, gate_percent: null, tasks: [], notify_customer: true, released_at: null },
      ],
      jobInvoices: [{ id: 'depInv', total_cents: 40000, status: 'paid' }, { id: 'finInv', total_cents: 60000, status: 'issued' }],
      payments: [{ invoice_id: 'depInv', amount_cents: 40000, refunded_cents: 0, status: 'succeeded' }],
      deliverables: [{ id: 'd1', state: 'final', stage_id: 'dep' }, { id: 'd2', state: 'final', stage_id: 'fin' }],
      openTasks: [],
    };
    const { client, updates } = makeClient(fx);
    const r = await onInvoicePaid(client, 'depInv');
    expect(r.ran).toBe(true);
    expect(r.released).toBe(true);
    expect(jobReadyText).toHaveBeenCalledWith(client, 'job-1');
    const stageUpdates = updates.filter((u) => u.table === 'delivery_stages');
    expect(stageUpdates).toHaveLength(1);
    expect(stageUpdates[0].match.id).toBe('dep');
    expect(stageUpdates[0].row.released_at).toBeTruthy();
    expect(stageUpdates[0].row.released_by).toBe('auto:invoice_paid');
  });
});

describe('runStagedRelease — a percent gate trips on a partial payment, with an office task', () => {
  it('opens the stage task and releases when 50% is in', async () => {
    const fx: Fixture = {
      invoice: { id: 'inv', job_id: 'job-1', invoice_number: 'INV-9', customer_name: 'Jane', org_id: 'org-1', status: 'partial' },
      job,
      stages: [
        { id: 'half', name: 'Half set', gate_type: 'percent_paid', gate_invoice_id: null, gate_amount_cents: null, gate_percent: 50, tasks: ['mail_hard_copies'], notify_customer: true, released_at: null },
      ],
      jobInvoices: [{ id: 'inv', total_cents: 100000, status: 'partial' }],
      payments: [{ invoice_id: 'inv', amount_cents: 50000, refunded_cents: 0, status: 'succeeded' }],
      deliverables: [{ id: 'd1', state: 'final', stage_id: 'half' }],
      openTasks: [],
    };
    const { client, inserts, updates } = makeClient(fx);
    const r = await onInvoicePaid(client, 'inv');
    expect(r.released).toBe(true);
    expect(r.tasks).toEqual(['mail_hard_copies']);
    expect(inserts.filter((i) => i.table === 'post_payment_tasks').map((i) => i.row.type)).toEqual(['mail_hard_copies']);
    expect(updates.filter((u) => u.table === 'delivery_stages')[0].match.id).toBe('half');
    expect(sendEmailViaResend).toHaveBeenCalledTimes(1); // office alert (task + release)
  });
});

describe('runStagedRelease — held: gate satisfied but nothing sealed', () => {
  it('does not stamp released_at or text; tells the office it is held', async () => {
    const fx: Fixture = {
      invoice: { id: 'inv', job_id: 'job-1', invoice_number: 'INV-2', customer_name: 'Jane', org_id: 'org-1', status: 'paid' },
      job,
      stages: [
        { id: 's', name: 'Final set', gate_type: 'full_payment', gate_invoice_id: null, gate_amount_cents: null, gate_percent: null, tasks: [], notify_customer: true, released_at: null },
      ],
      jobInvoices: [{ id: 'inv', total_cents: 50000, status: 'paid' }],
      payments: [{ invoice_id: 'inv', amount_cents: 50000, refunded_cents: 0, status: 'succeeded' }],
      deliverables: [{ id: 'd1', state: 'draft', stage_id: 's' }], // not sealed
      openTasks: [],
    };
    const { client, updates } = makeClient(fx);
    const r = await onInvoicePaid(client, 'inv');
    expect(r.released).toBe(false);
    expect(jobReadyText).not.toHaveBeenCalled();
    expect(updates.filter((u) => u.table === 'delivery_stages')).toHaveLength(0);
    expect(sendEmailViaResend).toHaveBeenCalledTimes(1); // held notice to the office
    expect(r.reason).toMatch(/held/);
  });
});

describe('runStagedRelease — idempotency', () => {
  it('an already-released stage is not released or texted again', async () => {
    const fx: Fixture = {
      invoice: { id: 'inv', job_id: 'job-1', invoice_number: 'INV-3', customer_name: 'Jane', org_id: 'org-1', status: 'paid' },
      job,
      stages: [
        { id: 's', name: 'Final set', gate_type: 'full_payment', gate_invoice_id: null, gate_amount_cents: null, gate_percent: null, tasks: [], notify_customer: true, released_at: '2026-12-21T00:00:00Z' },
      ],
      jobInvoices: [{ id: 'inv', total_cents: 50000, status: 'paid' }],
      payments: [{ invoice_id: 'inv', amount_cents: 50000, refunded_cents: 0, status: 'succeeded' }],
      deliverables: [{ id: 'd1', state: 'final', stage_id: 's' }],
      openTasks: [],
    };
    const { client, updates } = makeClient(fx);
    const r = await onInvoicePaid(client, 'inv');
    expect(r.released).toBe(false);
    expect(jobReadyText).not.toHaveBeenCalled();
    expect(updates.filter((u) => u.table === 'delivery_stages')).toHaveLength(0);
  });
});

describe('releaseStageNow — manual / Release now', () => {
  it('stamps the stage, opens its tasks, and texts the customer', async () => {
    const fx: Fixture = {
      invoice: null,
      job,
      stages: [{ id: 's', job_id: 'job-1', org_id: 'org-1', name: 'Special', tasks: ['deliver_in_person'], notify_customer: true, released_at: null }],
      jobInvoices: [],
      payments: [],
      deliverables: [{ id: 'd1', state: 'final', stage_id: 's' }],
      openTasks: [],
    };
    const { client, inserts, updates } = makeClient(fx);
    const r = await releaseStageNow(client, 's', 'admin-42', 'goodwill');
    expect(r.released).toBe(true);
    expect(r.notified).toBe(true);
    expect(jobReadyText).toHaveBeenCalledWith(client, 'job-1');
    const u = updates.filter((x) => x.table === 'delivery_stages')[0];
    expect(u.row.released_by).toBe('admin-42');
    expect(u.row.release_note).toBe('goodwill');
    expect(inserts.filter((i) => i.table === 'post_payment_tasks').map((i) => i.row.type)).toEqual(['deliver_in_person']);
  });

  it('refuses to release a stage that is already released', async () => {
    const fx: Fixture = {
      invoice: null, job,
      stages: [{ id: 's', job_id: 'job-1', org_id: 'org-1', name: 'Special', tasks: [], notify_customer: true, released_at: '2026-12-20T00:00:00Z' }],
      jobInvoices: [], payments: [], deliverables: [], openTasks: [],
    };
    const { client } = makeClient(fx);
    const r = await releaseStageNow(client, 's', 'admin-42');
    expect(r.released).toBe(false);
    expect(r.reason).toBe('already released');
  });
});
