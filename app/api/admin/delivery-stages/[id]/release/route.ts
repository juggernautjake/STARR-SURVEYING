// app/api/admin/delivery-stages/[id]/release/route.ts — "Release now."
//
//   POST /api/admin/delivery-stages/{id}/release   application/json
//     body: { note?: string }
//   → { released, notified, tasks, reason? } | 404 | 409 (already released)
//
// The office releasing a stage by hand, whatever its gate says — the way a `manual` stage is released,
// and the override for "deliver this anyway". Stamps the stage, releases its sealed files, opens its
// office tasks, and texts the customer. See releaseStageNow in lib/payments/post-payment-run.ts.

import { NextRequest, NextResponse } from 'next/server';
import { auth, isAdmin } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { withErrorHandler } from '@/lib/apiErrorHandler';
import { releaseStageNow } from '@/lib/payments/post-payment-run';

export const POST = withErrorHandler(async (req: NextRequest) => {
  const session = await auth();
  if (!session?.user || !isAdmin(session.user.roles)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const seg = new URL(req.url).pathname.split('/').filter(Boolean);
  // …/delivery-stages/<id>/release — id is the second-to-last segment.
  const id = seg[seg.length - 2];
  if (!id) return NextResponse.json({ error: 'Missing stage id' }, { status: 400 });

  const body = (await req.json().catch(() => ({}))) as { note?: string };
  const result = await releaseStageNow(supabaseAdmin, id, session.user.email ?? 'office', body.note?.slice(0, 1000));

  if (!result.released) {
    const code = result.reason === 'already released' ? 409 : result.reason === 'stage not found' ? 404 : 500;
    return NextResponse.json({ error: result.reason ?? 'Could not release.' }, { status: code });
  }
  return NextResponse.json(result);
});
