// lib/payments/post-payment-run.ts — the orchestrator around the pure decision in post-payment.ts.
//
// Plan: docs/planning/in-progress/POST_PAYMENT_DELIVERY_2026-12-20.md (slice 3).
//
// Called the moment an invoice is observed `paid`, from BOTH payment paths (the Stripe webhook's
// rederive and the office "Mark cleared" route). It loads the job, asks post-payment.ts what to do,
// and does it: release the sealed files to the customer's portal + text them, open the office tasks
// (file with county / mail / deliver), and tell the office. One row in `job_post_payment` makes it
// idempotent — the webhook retries, and a re-derive after a partial refund re-clears, so this runs
// more than once per job and must do nothing the second time.
//
// It NEVER throws. The payment is already recorded and the invoice already marked paid by the caller;
// a failure to release a file or open a task must not 500 the webhook (Stripe would retry the whole
// money event) or fail the office's click. Everything is wrapped and logged.

import type { SupabaseClient } from '@supabase/supabase-js';
import { sendEmailViaResend } from '@/lib/saas/notifications/email';
import { getTenantProfile } from '@/lib/saas/tenant-profile';
import { loadJob, portalLinkFor, jobReadyText } from '@/lib/sms/job-updates';
import {
  planPostPayment,
  officeActionLines,
  TASK_LABEL,
  type DeliveryMode,
  type PostPaymentTaskType,
} from '@/lib/payments/post-payment';
import {
  buildPaymentContext,
  isGateSatisfied,
  sealedDeliverablesForStage,
  type StageLike,
} from '@/lib/payments/delivery-stages';

type Client = Pick<SupabaseClient, 'from'>;

interface InvoiceRow {
  id: string;
  job_id: string | null;
  invoice_number: string;
  customer_name: string | null;
  org_id: string | null;
  status: string;
}

interface JobRow {
  id: string;
  name: string | null;
  address: string | null;
  city: string | null;
  survey_type: string | null;
  stage: string | null;
  delivery_mode: DeliveryMode | null;
  org_id: string | null;
}

interface StageRow extends StageLike {
  name: string;
  tasks: PostPaymentTaskType[] | null;
  notify_customer: boolean | null;
}

/** A short human label for a job in an office alert. */
function jobLabel(job: JobRow): string {
  return [job.name, job.address, job.city].map((s) => s?.trim()).filter(Boolean).join(' · ') || job.id;
}

/**
 * Run the post-payment workflow for an invoice that is now paid. Safe to call repeatedly; safe to
 * call for an invoice with no job (does nothing). Returns a small summary for the caller's log.
 */
export async function onInvoicePaid(
  client: Client,
  invoiceId: string,
): Promise<{ ran: boolean; released: boolean; tasks: PostPaymentTaskType[]; reason?: string }> {
  try {
    const { data: invoice } = await client
      .from('customer_invoices')
      .select('id, job_id, invoice_number, customer_name, org_id, status')
      .eq('id', invoiceId)
      .maybeSingle();
    const inv = invoice as InvoiceRow | null;
    if (!inv) return { ran: false, released: false, tasks: [], reason: 'invoice not found' };
    if (!inv.job_id) return { ran: false, released: false, tasks: [], reason: 'invoice has no job' };

    const { data: jobData } = await client
      .from('jobs')
      .select('id, name, address, city, survey_type, stage, delivery_mode, org_id')
      .eq('id', inv.job_id)
      .maybeSingle();
    const job = jobData as JobRow | null;
    if (!job) return { ran: false, released: false, tasks: [], reason: 'job not found' };

    // Staged delivery (seed 686): if the job has delivery stages, release is decided per stage by each
    // stage's own gate — a deposit invoice, a % of the job, paid-in-full, immediate, or manual. This
    // runs on ANY payment (a partial can satisfy an amount/% gate), so it does not require inv.status.
    const { data: stageData } = await client
      .from('delivery_stages')
      .select('id, name, gate_type, gate_invoice_id, gate_amount_cents, gate_percent, tasks, notify_customer, released_at')
      .eq('job_id', job.id)
      .order('position');
    const stages = (stageData as StageRow[] | null) ?? [];
    if (stages.length > 0) {
      return await runStagedRelease(client, inv, job, stages);
    }

    // ── Legacy whole-job path (seed 685): one "paid in full" event releases everything. ──
    if (inv.status !== 'paid') return { ran: false, released: false, tasks: [], reason: `invoice is ${inv.status}` };

    const { data: deliverables } = await client
      .from('deliverables')
      .select('state')
      .eq('job_id', job.id);

    // Idempotency: has this job already been through post-payment?
    const { data: priorData } = await client
      .from('job_post_payment')
      .select('job_id, released_at')
      .eq('job_id', job.id)
      .maybeSingle();
    const prior = priorData as { job_id: string; released_at: string | null } | null;
    const alreadyReleased = Boolean(prior?.released_at);

    const plan = planPostPayment({
      surveyType: job.survey_type,
      deliveryModeOverride: job.delivery_mode,
      deliverables: (deliverables as Array<{ state: string | null }> | null) ?? [],
      alreadyReleased,
    });

    let releasedAt: string | null = prior?.released_at ?? null;

    // 1. Release the sealed files to the customer + tell them (SMS, consent-gated).
    if (plan.releaseFiles) {
      const jobForText = await loadJob(client, job.id);
      if (jobForText) {
        await portalLinkFor(client, jobForText); // ensure a live portal token exists
        await jobReadyText(client, job.id);      // "your survey is ready" + the link, if they opted in
      }
      releasedAt = new Date().toISOString();
    }

    // 2. Open the office tasks that aren't already open (the unique partial index also guards).
    const openedTasks: PostPaymentTaskType[] = [];
    if (plan.tasks.length) {
      const { data: existing } = await client
        .from('post_payment_tasks')
        .select('type')
        .eq('job_id', job.id)
        .eq('status', 'open');
      const have = new Set(((existing as Array<{ type: string }> | null) ?? []).map((r) => r.type));
      const toOpen = plan.tasks.filter((t) => !have.has(t));
      for (const type of toOpen) {
        const { error } = await client.from('post_payment_tasks').insert({
          org_id: job.org_id, job_id: job.id, type, status: 'open', created_by: 'post-payment',
        });
        if (!error) openedTasks.push(type);
      }
    }

    // 3. Tell the office — tasks to do, or a release held on a missing seal.
    if (plan.notifyOffice) {
      const lines = officeActionLines(plan, {
        invoiceNumber: inv.invoice_number,
        customerName: inv.customer_name,
        jobLabel: jobLabel(job),
      });
      if (lines.length) {
        await alertOffice(job.org_id, `Paid — action needed on ${jobLabel(job)}`, lines);
      }
    }

    // 4. Idempotency/audit row (upsert; never clears an earlier released_at).
    await client.from('job_post_payment').upsert(
      {
        job_id: job.id,
        org_id: job.org_id,
        paid_invoice_id: inv.id,
        mode: plan.mode,
        released_at: releasedAt,
        plan: plan as unknown as Record<string, unknown>,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'job_id' },
    );

    return { ran: true, released: plan.releaseFiles, tasks: openedTasks, reason: plan.heldReason };
  } catch (err) {
    console.error('[post-payment] onInvoicePaid failed:', err);
    return { ran: false, released: false, tasks: [], reason: 'error' };
  }
}

// ── Staged release (seed 686) ──────────────────────────────────────────────────────────────────────
//
// Evaluate every unreleased stage against the job's current payment state. Release the sealed files of
// each stage whose gate is now satisfied, open that stage's office tasks, and text the customer once.
// A stage whose gate is satisfied but whose files are not sealed yet "holds" — nothing is stamped, and
// the portal still shows the file the moment it is sealed (it computes unlock live). Idempotent:
// released_at on the stage row is the key, so a webhook retry re-releases nothing.
async function runStagedRelease(
  client: Client,
  inv: InvoiceRow,
  job: JobRow,
  stages: StageRow[],
): Promise<{ ran: boolean; released: boolean; tasks: PostPaymentTaskType[]; reason?: string }> {
  // Money facts for the whole job, from its invoices + their cleared payments.
  const { data: jobInvoices } = await client
    .from('customer_invoices').select('id, total_cents, status').eq('job_id', job.id);
  const invRows = (jobInvoices as Array<{ id: string; total_cents: number | null; status: string | null }> | null) ?? [];
  const invoiceIds = invRows.map((i) => i.id);
  const { data: jobPayments } = invoiceIds.length
    ? await client.from('payments').select('invoice_id, amount_cents, refunded_cents, status').in('invoice_id', invoiceIds)
    : { data: [] as unknown[] };
  const ctx = buildPaymentContext(invRows, (jobPayments as Array<{ invoice_id: string | null; amount_cents: number | null; refunded_cents: number | null; status: string | null }> | null) ?? []);

  const { data: deliverableData } = await client
    .from('deliverables').select('id, state, stage_id').eq('job_id', job.id);
  const deliverables = (deliverableData as Array<{ id: string; state: string | null; stage_id: string | null }> | null) ?? [];

  // Office tasks already open on this job, so we never pile up duplicates.
  const { data: existingTasks } = await client
    .from('post_payment_tasks').select('type').eq('job_id', job.id).eq('status', 'open');
  const openTypes = new Set(((existingTasks as Array<{ type: string }> | null) ?? []).map((r) => r.type));

  const openedTasks: PostPaymentTaskType[] = [];
  const releasedStageNames: string[] = [];
  const heldStageNames: string[] = [];
  let releasedAny = false;

  for (const stage of stages) {
    if (stage.released_at) continue;
    if (!isGateSatisfied(stage, ctx)) continue;

    // Open this stage's office tasks (dedup against what is already open and what we opened this run).
    for (const type of stage.tasks ?? []) {
      if (openTypes.has(type)) continue;
      const { error } = await client.from('post_payment_tasks').insert({
        org_id: job.org_id, job_id: job.id, type, status: 'open', created_by: 'post-payment:stage',
      });
      if (!error) { openedTasks.push(type); openTypes.add(type); }
    }

    const sealed = sealedDeliverablesForStage(stage.id, deliverables);
    if (sealed.length > 0) {
      // Real release: stamp the stage (idempotency + record) and, if it notifies, text the customer.
      await client.from('delivery_stages').update({
        released_at: new Date().toISOString(),
        released_by: `auto:${stage.gate_type}`,
        updated_at: new Date().toISOString(),
      }).eq('id', stage.id);
      releasedStageNames.push(stage.name);
      if (stage.notify_customer !== false) releasedAny = true;
    } else {
      // Held: the gate is satisfied but nothing is sealed. The file releases (and shows in the portal)
      // the moment it is sealed; we leave released_at null so this re-evaluates on the next event.
      heldStageNames.push(stage.name);
    }
  }

  // Text the customer once, if any notifying stage actually released files.
  let released = false;
  if (releasedAny) {
    const jobForText = await loadJob(client, job.id);
    if (jobForText) {
      await portalLinkFor(client, jobForText);
      await jobReadyText(client, job.id);
      released = true;
    }
  }

  // Tell the office about new work or held stages.
  if (openedTasks.length || heldStageNames.length) {
    const lines = [`Invoice ${inv.invoice_number}${inv.customer_name ? ` (${inv.customer_name})` : ''} — payment received on ${jobLabel(job)}.`];
    if (releasedStageNames.length) lines.push(`Released to the customer: ${releasedStageNames.join(', ')}.`);
    if (openedTasks.length) {
      lines.push('Now that this stage is paid, the job needs:');
      for (const t of openedTasks) lines.push(`  • ${TASK_LABEL[t]}`);
    }
    for (const name of heldStageNames) {
      lines.push(`"${name}" is paid for but has no sealed document yet — seal it and it goes to the customer automatically.`);
    }
    await alertOffice(job.org_id, `Payment received — action on ${jobLabel(job)}`, lines);
  }

  return {
    ran: true,
    released,
    tasks: openedTasks,
    reason: heldStageNames.length ? `held: ${heldStageNames.join(', ')}` : undefined,
  };
}

/**
 * Release a stage by hand, right now, whatever its gate says ("Release now" in the office, and the way
 * a `manual` stage is ever released). Stamps the stage, releases its sealed files, opens its office
 * tasks, and texts the customer. Safe to call twice (released_at guards). Returns what happened.
 */
export async function releaseStageNow(
  client: Client,
  stageId: string,
  releasedBy: string,
  note?: string,
): Promise<{ released: boolean; notified: boolean; tasks: PostPaymentTaskType[]; reason?: string }> {
  try {
    const { data: stageRow } = await client
      .from('delivery_stages')
      .select('id, job_id, org_id, name, tasks, notify_customer, released_at')
      .eq('id', stageId)
      .maybeSingle();
    const stage = stageRow as (StageRow & { job_id: string; org_id: string | null }) | null;
    if (!stage) return { released: false, notified: false, tasks: [], reason: 'stage not found' };
    if (stage.released_at) return { released: false, notified: false, tasks: [], reason: 'already released' };

    const { data: deliverableData } = await client
      .from('deliverables').select('id, state, stage_id').eq('job_id', stage.job_id);
    const deliverables = (deliverableData as Array<{ id: string; state: string | null; stage_id: string | null }> | null) ?? [];
    const sealed = sealedDeliverablesForStage(stage.id, deliverables);

    await client.from('delivery_stages').update({
      released_at: new Date().toISOString(),
      released_by: releasedBy,
      release_note: note ?? null,
      updated_at: new Date().toISOString(),
    }).eq('id', stage.id);

    // Open the stage's office tasks (dedup against open ones).
    const { data: existingTasks } = await client
      .from('post_payment_tasks').select('type').eq('job_id', stage.job_id).eq('status', 'open');
    const openTypes = new Set(((existingTasks as Array<{ type: string }> | null) ?? []).map((r) => r.type));
    const openedTasks: PostPaymentTaskType[] = [];
    for (const type of stage.tasks ?? []) {
      if (openTypes.has(type)) continue;
      const { error } = await client.from('post_payment_tasks').insert({
        org_id: stage.org_id, job_id: stage.job_id, type, status: 'open', created_by: `manual:${releasedBy}`,
      });
      if (!error) { openedTasks.push(type); openTypes.add(type); }
    }

    let notified = false;
    if (sealed.length > 0 && stage.notify_customer !== false) {
      const jobForText = await loadJob(client, stage.job_id);
      if (jobForText) {
        await portalLinkFor(client, jobForText);
        await jobReadyText(client, stage.job_id);
        notified = true;
      }
    }
    return {
      released: true,
      notified,
      tasks: openedTasks,
      reason: sealed.length === 0 ? 'no sealed file yet — releases when sealed' : undefined,
    };
  } catch (err) {
    console.error('[post-payment] releaseStageNow failed:', err);
    return { released: false, notified: false, tasks: [], reason: 'error' };
  }
}

/** An email to the office about a paid job that needs a person. Mirrors the webhook's tellOffice:
 *  PAYMENTS_ALERT_EMAIL if set, else the firm's own contact email. Never throws. */
async function alertOffice(orgId: string | null, subject: string, lines: string[]): Promise<void> {
  let to = process.env.PAYMENTS_ALERT_EMAIL || '';
  if (!to) {
    try { to = (await getTenantProfile(orgId)).contactEmail; } catch { /* below */ }
  }
  if (!to) {
    console.error('[post-payment] office alert NOT SENT — no PAYMENTS_ALERT_EMAIL and no firm contact email', subject);
    return;
  }
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
  try {
    await sendEmailViaResend({
      to,
      subject,
      html: lines.map((l) => `<p style="font-family:system-ui,sans-serif;font-size:15px">${esc(l)}</p>`).join(''),
      text: lines.join('\n\n'),
      tags: { kind: 'post_payment' },
    });
  } catch (err) {
    console.error('[post-payment] office alert failed', subject, err);
  }
}
