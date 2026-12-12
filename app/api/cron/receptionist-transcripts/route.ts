// app/api/cron/receptionist-transcripts/route.ts — save every agent conversation, unprompted.
//
// Owner, 2026-09-16: "can you save the transcripts". They were saved only when somebody pressed
// **File the conversation** on /admin/dev/receptionist. Anything said to an agent that nobody
// remembered to file lived only in ElevenLabs' own history page, where it is not searchable beside
// the phone calls and ages out with the retention window. A transcript that exists only if a human
// remembers a button is a transcript that is not being kept.
//
// Every fifteen minutes, so a conversation is on /admin/calls while it is still worth reading, and
// because ElevenLabs writes its `transcript_summary` a little after the call ends — the tick that
// catches a conversation seconds old files the words, and a later tick fills in the summary (the
// row is keyed `EL-<conversation_id>`, so that is an update, never a duplicate).
//
// Auth: `Authorization: Bearer <CRON_SECRET>`, the same as every other cron here.
//
// Vercel cron config (vercel.json):
//   { "path": "/api/cron/receptionist-transcripts", "schedule": "*/15 * * * *" }

import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/apiErrorHandler';
import { agentsConfigured } from '@/lib/receptionist/elevenlabs-agents';
import { importAgentConversations } from '@/lib/receptionist/import-conversations';
import { mailUnnotifiedCalls } from '@/lib/receptionist/notify';
import { settleUnsettled } from '@/lib/receptionist/screening';
import { autoLeadCalls } from '@/lib/receptionist/call-lead';
import { flushQueuedTexts } from '@/lib/sms/customer-texts';
import { supabaseAdmin } from '@/lib/supabase';

/** A quarter-hour of conversations is a handful; 30 is headroom, not a target. */
const PAGE_SIZE = 30;

export const GET = withErrorHandler(async (req: NextRequest) => {
  const expected = process.env.CRON_SECRET;
  if (!expected) {
    console.error('[cron/receptionist-transcripts] CRON_SECRET not set');
    return NextResponse.json({ error: 'CRON_SECRET not configured.' }, { status: 500 });
  }
  if ((req.headers.get('authorization') ?? '') !== `Bearer ${expected}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // A deployment without the ElevenLabs key or the agent ids has nothing to import, which is not a
  // failure: preview and local deploys are in that state permanently. Returning 200 with
  // `configured: false` keeps a cron that genuinely broke distinguishable from one that has no work.
  const configured = agentsConfigured();
  const result = await importAgentConversations(PAGE_SIZE);

  if (result.errors.length) console.error('[cron/receptionist-transcripts] some conversations failed', result.errors);
  else console.log('[cron/receptionist-transcripts] imported', result.imported, 'updated', result.updated, 'skipped', result.skipped);

  // ── THE CALLS NOBODY WAS EMAILED ABOUT ────────────────────────────────────────────────────────
  //
  // Since 2026-09-23 the email for a call Hank answered waits for the transcript, so the owner gets
  // the real summary instead of "a summary follows". This is the other half of that bargain: a
  // transcript that never arrives must not turn into a call nobody hears about. It runs AFTER the
  // import above, so a transcript that landed this tick has already been written and the sweep
  // sends the good summary rather than the fallback.
  //
  // Calls are judged first (robocall, silent, a real person — lib/receptionist/screening.ts) so the
  // sweep knows which of them are junk that should tell nobody.
  const settled = await settleUnsettled(supabaseAdmin);
  const sweep = await mailUnnotifiedCalls();

  // 2026-12-12: every customer call with a job becomes a lead (lib/receptionist/call-lead.ts). Last,
  // so the analysis written by this tick's imports is already on the rows.
  const leads = await autoLeadCalls(supabaseAdmin);
  if (leads.errors.length) console.error('[cron/receptionist-transcripts] auto-lead errors', leads.errors);

  // Customer texts held overnight go out from 8 AM, every rule re-checked (lib/sms/customer-texts.ts).
  const texts = await flushQueuedTexts(supabaseAdmin).catch(() => null);

  return NextResponse.json({ configured, ...result, settled, sweep, leads, texts });
}, { routeName: 'cron/receptionist-transcripts' });
