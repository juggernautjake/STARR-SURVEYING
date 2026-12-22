// app/api/admin/delivery-stages/[id]/route.ts — edit or remove one delivery stage.
//
//   PATCH /api/admin/delivery-stages/{id}   application/json
//     body: any of { name, position, gate_type, gate_invoice_id, gate_amount_cents, gate_percent,
//                    tasks, notify_customer }
//   → { stage }
//   DELETE /api/admin/delivery-stages/{id}  → { ok: true }   (deliverables.stage_id falls back to NULL)
//
// Admin-gated. A RELEASED stage's gate is not editable (it is history); rename/notes still allowed.
// See lib/payments/delivery-stages.ts and seed 686.

import { NextRequest, NextResponse } from 'next/server';
import { auth, isAdmin } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { withErrorHandler } from '@/lib/apiErrorHandler';
import type { GateType } from '@/lib/payments/delivery-stages';
import type { PostPaymentTaskType } from '@/lib/payments/post-payment';

const GATE_TYPES: GateType[] = ['immediate', 'invoice_paid', 'amount_paid', 'percent_paid', 'full_payment', 'manual'];
const TASK_TYPES: PostPaymentTaskType[] = ['file_with_county', 'record_document', 'mail_hard_copies', 'deliver_in_person', 'release_files'];
const STAGE_COLS = 'id, org_id, job_id, name, position, gate_type, gate_invoice_id, gate_amount_cents, gate_percent, tasks, notify_customer, released_at, released_by, release_note, created_at, updated_at';

function stageIdFromPath(url: string): string {
  const seg = new URL(url).pathname.split('/').filter(Boolean);
  return seg[seg.length - 1] ?? '';
}

export const PATCH = withErrorHandler(async (req: NextRequest) => {
  const session = await auth();
  if (!session?.user || !isAdmin(session.user.roles)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const id = stageIdFromPath(req.url);
  if (!id) return NextResponse.json({ error: 'Missing stage id' }, { status: 400 });

  const { data: current } = await supabaseAdmin
    .from('delivery_stages').select('id, released_at, gate_type').eq('id', id).maybeSingle();
  const stage = current as { id: string; released_at: string | null; gate_type: GateType } | null;
  if (!stage) return NextResponse.json({ error: 'Stage not found.' }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };

  if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim();
  if (body.position != null) patch.position = Number(body.position);
  if (typeof body.notify_customer === 'boolean') patch.notify_customer = body.notify_customer;
  if (body.release_note != null) patch.release_note = String(body.release_note).slice(0, 1000);
  if (Array.isArray(body.tasks)) {
    patch.tasks = (body.tasks as string[]).filter((t): t is PostPaymentTaskType => TASK_TYPES.includes(t as PostPaymentTaskType));
  }

  // The gate is the one thing you cannot rewrite after the stage has released — that would silently
  // change the record of why files went out.
  if (body.gate_type != null) {
    if (stage.released_at) return NextResponse.json({ error: 'This stage has already been released; its gate is now history and cannot be changed.' }, { status: 409 });
    const gt = String(body.gate_type) as GateType;
    if (!GATE_TYPES.includes(gt)) return NextResponse.json({ error: 'Unknown gate type.' }, { status: 400 });
    patch.gate_type = gt;
    // Reset the gate fields, then set only the one this gate needs, so a stale value can't linger.
    patch.gate_invoice_id = gt === 'invoice_paid' ? (body.gate_invoice_id ? String(body.gate_invoice_id) : null) : null;
    patch.gate_amount_cents = gt === 'amount_paid' ? Number(body.gate_amount_cents) : null;
    patch.gate_percent = gt === 'percent_paid' ? Number(body.gate_percent) : null;
    if (gt === 'invoice_paid' && !patch.gate_invoice_id) return NextResponse.json({ error: 'Pick the invoice that unlocks this stage.' }, { status: 400 });
    if (gt === 'amount_paid' && !((patch.gate_amount_cents as number) > 0)) return NextResponse.json({ error: 'Enter the dollar amount that unlocks this stage.' }, { status: 400 });
    if (gt === 'percent_paid' && !((patch.gate_percent as number) > 0 && (patch.gate_percent as number) <= 100)) return NextResponse.json({ error: 'Enter a percentage between 1 and 100.' }, { status: 400 });
  }

  const { data, error } = await supabaseAdmin.from('delivery_stages').update(patch).eq('id', id).select(STAGE_COLS).single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ stage: data });
});

export const DELETE = withErrorHandler(async (req: NextRequest) => {
  const session = await auth();
  if (!session?.user || !isAdmin(session.user.roles)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const id = stageIdFromPath(req.url);
  if (!id) return NextResponse.json({ error: 'Missing stage id' }, { status: 400 });

  // deliverables.stage_id is ON DELETE SET NULL, so removing a stage un-assigns its files (they fall
  // back to the full-payment default) rather than deleting them.
  const { error } = await supabaseAdmin.from('delivery_stages').delete().eq('id', id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
});
