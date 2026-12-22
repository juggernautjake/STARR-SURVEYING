// app/api/admin/jobs/[id]/delivery-stages/route.ts — the office's staged-delivery setup for one job.
//
//   GET  /api/admin/jobs/{id}/delivery-stages
//        → { stages: [{ …stage, gateSatisfied, releasable, deliverableIds }],
//            deliverables: [{ id, name, state, stage_id }],
//            invoices:     [{ id, invoice_number, total_cents, status }],
//            payment:      { invoicedCents, paidCents, fullyPaid } }
//   POST /api/admin/jobs/{id}/delivery-stages   application/json
//        body: { name, gate_type, gate_invoice_id?, gate_amount_cents?, gate_percent?, tasks?,
//                notify_customer?, position? }
//        → { stage }
//
// Decides WHEN each part of a job is released — see lib/payments/delivery-stages.ts and seed 686.
// Admin-gated like every admin route.

import { NextRequest, NextResponse } from 'next/server';
import { auth, isAdmin } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { withErrorHandler } from '@/lib/apiErrorHandler';
import {
  buildPaymentContext,
  isGateSatisfied,
  isStageReleasable,
  type GateType,
  type StageLike,
} from '@/lib/payments/delivery-stages';
import type { PostPaymentTaskType } from '@/lib/payments/post-payment';

const GATE_TYPES: GateType[] = ['immediate', 'invoice_paid', 'amount_paid', 'percent_paid', 'full_payment', 'manual'];
const TASK_TYPES: PostPaymentTaskType[] = ['file_with_county', 'record_document', 'mail_hard_copies', 'deliver_in_person', 'release_files'];
const STAGE_COLS = 'id, org_id, job_id, name, position, gate_type, gate_invoice_id, gate_amount_cents, gate_percent, tasks, notify_customer, released_at, released_by, release_note, created_at, updated_at';

function jobIdFromPath(url: string): string {
  const seg = new URL(url).pathname.split('/').filter(Boolean);
  // …/jobs/<id>/delivery-stages — id is the segment before "delivery-stages".
  const i = seg.lastIndexOf('delivery-stages');
  return i > 0 ? seg[i - 1] : '';
}

/** The money facts for a job, for the live gate status. */
async function paymentContextFor(jobId: string) {
  const { data: invoices } = await supabaseAdmin
    .from('customer_invoices').select('id, invoice_number, total_cents, status').eq('job_id', jobId);
  const invRows = (invoices ?? []) as Array<{ id: string; invoice_number: string; total_cents: number | null; status: string | null }>;
  const ids = invRows.map((i) => i.id);
  const { data: payments } = ids.length
    ? await supabaseAdmin.from('payments').select('invoice_id, amount_cents, refunded_cents, status').in('invoice_id', ids)
    : { data: [] as unknown[] };
  const ctx = buildPaymentContext(invRows, (payments as Array<{ invoice_id: string | null; amount_cents: number | null; refunded_cents: number | null; status: string | null }> | null) ?? []);
  return { ctx, invRows };
}

export const GET = withErrorHandler(async (req: NextRequest) => {
  const session = await auth();
  if (!session?.user || !isAdmin(session.user.roles)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const jobId = jobIdFromPath(req.url);
  if (!jobId) return NextResponse.json({ error: 'Missing job id' }, { status: 400 });

  const [{ data: stages }, { data: deliverables }, { ctx, invRows }] = await Promise.all([
    supabaseAdmin.from('delivery_stages').select(STAGE_COLS).eq('job_id', jobId).order('position'),
    supabaseAdmin.from('deliverables').select('id, name, kind, revision, state, stage_id').eq('job_id', jobId).order('created_at', { ascending: false }),
    paymentContextFor(jobId),
  ]);

  const stageRows = (stages ?? []) as Array<StageLike & Record<string, unknown>>;
  const deliverableRows = (deliverables ?? []) as Array<{ id: string; stage_id: string | null }>;

  const withStatus = stageRows.map((s) => ({
    ...s,
    gateSatisfied: isGateSatisfied(s, ctx),
    releasable: isStageReleasable(s, ctx),
    deliverableIds: deliverableRows.filter((d) => d.stage_id === s.id).map((d) => d.id),
  }));

  return NextResponse.json({
    stages: withStatus,
    deliverables: deliverables ?? [],
    invoices: invRows,
    payment: { invoicedCents: ctx.invoicedCents, paidCents: ctx.paidCents, fullyPaid: ctx.fullyPaid },
  }, { headers: { 'Cache-Control': 'no-store' } });
});

export const POST = withErrorHandler(async (req: NextRequest) => {
  const session = await auth();
  if (!session?.user || !isAdmin(session.user.roles)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const jobId = jobIdFromPath(req.url);
  if (!jobId) return NextResponse.json({ error: 'Missing job id' }, { status: 400 });

  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? '').trim();
  const gateType = String(body.gate_type ?? 'full_payment') as GateType;
  if (!name) return NextResponse.json({ error: 'A stage needs a name.' }, { status: 400 });
  if (!GATE_TYPES.includes(gateType)) return NextResponse.json({ error: 'Unknown gate type.' }, { status: 400 });

  // Each gate must carry the field it needs (the DB CHECK enforces this too; we give a kind message).
  const gate_invoice_id = gateType === 'invoice_paid' ? (body.gate_invoice_id ? String(body.gate_invoice_id) : null) : null;
  const gate_amount_cents = gateType === 'amount_paid' ? Number(body.gate_amount_cents) : null;
  const gate_percent = gateType === 'percent_paid' ? Number(body.gate_percent) : null;
  if (gateType === 'invoice_paid' && !gate_invoice_id) return NextResponse.json({ error: 'Pick the invoice that unlocks this stage.' }, { status: 400 });
  if (gateType === 'amount_paid' && !(gate_amount_cents! > 0)) return NextResponse.json({ error: 'Enter the dollar amount that unlocks this stage.' }, { status: 400 });
  if (gateType === 'percent_paid' && !(gate_percent! > 0 && gate_percent! <= 100)) return NextResponse.json({ error: 'Enter a percentage between 1 and 100.' }, { status: 400 });

  const tasks = Array.isArray(body.tasks) ? (body.tasks as string[]).filter((t): t is PostPaymentTaskType => TASK_TYPES.includes(t as PostPaymentTaskType)) : [];

  // Grab the job's org_id and the next position.
  const [{ data: job }, { data: last }] = await Promise.all([
    supabaseAdmin.from('jobs').select('org_id').eq('id', jobId).maybeSingle(),
    supabaseAdmin.from('delivery_stages').select('position').eq('job_id', jobId).order('position', { ascending: false }).limit(1),
  ]);
  const position = Number(body.position ?? (((last ?? [])[0] as { position?: number } | undefined)?.position ?? -1) + 1);

  const { data, error } = await supabaseAdmin
    .from('delivery_stages')
    .insert({
      org_id: (job as { org_id: string | null } | null)?.org_id ?? null,
      job_id: jobId,
      name,
      position,
      gate_type: gateType,
      gate_invoice_id,
      gate_amount_cents,
      gate_percent,
      tasks,
      notify_customer: body.notify_customer === false ? false : true,
      created_by: session.user.email ?? null,
    })
    .select(STAGE_COLS)
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ stage: data });
});
