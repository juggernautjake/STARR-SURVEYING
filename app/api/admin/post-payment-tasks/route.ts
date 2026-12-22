// app/api/admin/post-payment-tasks/route.ts
//
// The "Paid — needs action" queue. Lists the still-open post-payment tasks (file a plat with the
// county, record a document, mail / deliver hard copies) that the payment trigger opened — see
// lib/payments/post-payment-run.ts and docs/planning/in-progress/POST_PAYMENT_DELIVERY_2026-12-20.md.
//
//   GET /api/admin/post-payment-tasks  → { tasks: [{ …task, job }] }  (open only, newest first, ≤200)
//
// Feeds the money/jobs dashboard and the office TV. Admin-gated like every admin route.

import { NextRequest, NextResponse } from 'next/server';
import { auth, isAdmin } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { withErrorHandler } from '@/lib/apiErrorHandler';

export const GET = withErrorHandler(async (_req: NextRequest) => {
  const session = await auth();
  if (!session?.user || !isAdmin(session.user.roles)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const { data: tasks, error } = await supabaseAdmin
    .from('post_payment_tasks')
    .select('id, job_id, type, status, reference, note, created_at')
    .eq('status', 'open')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Second query for job context (name / address / service) — the same join-by-hand pattern the
  // office-closeout queue uses, so one job's five tasks don't each re-query.
  const rows = (tasks ?? []) as Array<{ id: string; job_id: string; type: string; status: string; reference: string | null; note: string | null; created_at: string }>;
  const jobIds = [...new Set(rows.map((t) => t.job_id))];
  const jobs: Record<string, unknown> = {};
  if (jobIds.length) {
    const { data: jd } = await supabaseAdmin
      .from('jobs')
      .select('id, name, address, city, survey_type')
      .in('id', jobIds);
    for (const j of (jd ?? []) as Array<{ id: string }>) jobs[j.id] = j;
  }

  return NextResponse.json({ tasks: rows.map((t) => ({ ...t, job: jobs[t.job_id] ?? null })) });
});
