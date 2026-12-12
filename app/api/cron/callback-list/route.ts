// app/api/cron/callback-list/route.ts — the 7 AM "still to call back" text (lib/receptionist/callback-list.ts).
//
// Mon-Sat at 13:00 UTC: 7 a.m. Central in winter, 8 a.m. in summer (Vercel cron runs in UTC).
// Runs the call → lead sweep first so a call from last night is on this morning's list.
// Off when the `morningList` switch is off (lib/receptionist/phone-options.ts).
//
// Auth: `Authorization: Bearer <CRON_SECRET>`, the same as every other cron here.
import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/apiErrorHandler';
import { supabaseAdmin } from '@/lib/supabase';
import { autoLeadCalls } from '@/lib/receptionist/call-lead';
import { sendCallbackList } from '@/lib/receptionist/callback-list';
import { readPhoneOptions } from '@/lib/receptionist/phone-options';
import { checkSmsDelivery } from '@/lib/receptionist/phone-texts';

export const GET = withErrorHandler(async (req: NextRequest) => {
  const expected = process.env.CRON_SECRET;
  if (!expected) return NextResponse.json({ error: 'CRON_SECRET not configured.' }, { status: 500 });
  if ((req.headers.get('authorization') ?? '') !== `Bearer ${expected}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const options = await readPhoneOptions(supabaseAdmin);
  const leads = await autoLeadCalls(supabaseAdmin);
  // Yesterday's texts: did they actually arrive? Emails the office if not (see phone-texts.ts).
  const sms = await checkSmsDelivery(supabaseAdmin);
  if (!options.morningList) return NextResponse.json({ leads, sms, list: 'off' });
  const list = await sendCallbackList(supabaseAdmin);
  return NextResponse.json({ leads, sms, list });
}, { routeName: 'cron/callback-list' });
