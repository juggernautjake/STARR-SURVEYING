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
  type DeliveryMode,
  type PostPaymentTaskType,
} from '@/lib/payments/post-payment';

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
    if (inv.status !== 'paid') return { ran: false, released: false, tasks: [], reason: `invoice is ${inv.status}` };
    if (!inv.job_id) return { ran: false, released: false, tasks: [], reason: 'invoice has no job' };

    const { data: jobData } = await client
      .from('jobs')
      .select('id, name, address, city, survey_type, stage, delivery_mode, org_id')
      .eq('id', inv.job_id)
      .maybeSingle();
    const job = jobData as JobRow | null;
    if (!job) return { ran: false, released: false, tasks: [], reason: 'job not found' };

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
