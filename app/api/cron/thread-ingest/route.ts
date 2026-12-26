// app/api/cron/thread-ingest/route.ts — sweep analysed phone calls into threads.
//
// Every 30 minutes: find recent calls the receptionist AI has already summarised and attach each to
// its thread (lib/threads/ingest-calls.ts). Idempotent — a call is attached once by its id — so this
// only ever adds the calls that appeared since the last run. The thread/thread_events tables ship in
// seeds/687_threads.sql (PR "Threads: unified cross-channel issue model"); this cron is a no-op until
// that seed is applied.
//
// Auth: `Authorization: Bearer <CRON_SECRET>`, the same as every other cron here.
import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/apiErrorHandler';
import { supabaseAdmin } from '@/lib/supabase';
import { sweepCalls } from '@/lib/threads/ingest-calls';

export const GET = withErrorHandler(async (req: NextRequest) => {
  const expected = process.env.CRON_SECRET;
  if (!expected) return NextResponse.json({ error: 'CRON_SECRET not configured.' }, { status: 500 });
  if ((req.headers.get('authorization') ?? '') !== `Bearer ${expected}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const calls = await sweepCalls(supabaseAdmin);
  return NextResponse.json({ calls });
}, { routeName: 'cron/thread-ingest' });
