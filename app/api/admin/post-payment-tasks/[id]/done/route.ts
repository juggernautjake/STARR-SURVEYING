// app/api/admin/post-payment-tasks/[id]/done/route.ts
//
// Close one post-payment task, recording its proof — the county filing number, the recording number,
// the tracking number. See lib/payments/post-payment-run.ts and the plan doc.
//
//   POST /api/admin/post-payment-tasks/{id}/done  application/json
//     body: { reference?: string, note?: string }
//   → { id, status } | 404 (not found) | 409 (already done)
//
// Admin-gated. Marking done leaves the (job_id, type) open-task unique slot free, so a later run or a
// manual re-add of the same task type is allowed.

import { NextRequest, NextResponse } from 'next/server';
import { auth, isAdmin } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { withErrorHandler } from '@/lib/apiErrorHandler';

export const POST = withErrorHandler(async (req: NextRequest) => {
  const session = await auth();
  if (!session?.user || !isAdmin(session.user.roles)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const url = new URL(req.url);
  const segments = url.pathname.split('/').filter(Boolean);
  // …/post-payment-tasks/<id>/done — id is the second-to-last segment.
  const id = segments[segments.length - 2];
  if (!id) {
    return NextResponse.json({ error: 'Missing task id' }, { status: 400 });
  }

  const body = (await req.json().catch(() => ({}))) as { reference?: string; note?: string };

  const { data, error } = await supabaseAdmin
    .from('post_payment_tasks')
    .update({
      status: 'done',
      reference: body.reference?.slice(0, 200) ?? null,
      note: body.note?.slice(0, 1000) ?? null,
      done_by: session.user.email ?? null,
      done_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('status', 'open') // only an open task can be closed — a second click 404s rather than re-stamping.
    .select('id, status')
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json({ error: 'Task not found, or already closed.' }, { status: 409 });
  }
  return NextResponse.json({ id: data.id, status: data.status });
});
