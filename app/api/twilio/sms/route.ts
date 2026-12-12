// app/api/twilio/sms/route.ts — a text message sent to the business number.
//
// Customers reply to the texts the site sends them, and some text first. Nothing was answering.
// Now every inbound text is forwarded to the owners (LEAD_SMS_RECIPIENTS) with the sender's number,
// and the sender gets one short acknowledgement. STOP/HELP are handled by Twilio itself before this
// route ever sees them (Advanced Opt-Out), so they are not special-cased here.
//
// PUBLIC BY DESIGN: Twilio-signed, like the receptionist routes.
import { BUSINESS_NAME } from '@/lib/seo/business';
import { NextResponse } from 'next/server';
import { validTwilioSignature, publicUrlOf, twilioParams } from '@/lib/twilio/signature';
import { message, twiml, twimlResponse } from '@/lib/twilio/twiml';
import { sendSMSViaTwilio } from '@/lib/saas/notifications/sms';
import { leadSmsRecipients } from '@/lib/leads/intake';
import { supabaseAdmin } from '@/lib/supabase';
import { ownerPhone } from '@/lib/receptionist/brain';
import { centralClock, isBusy, parseBusyCommand, readPhoneOptions, writePhoneOptions } from '@/lib/receptionist/phone-options';
import { markDone, parseDone, sendCallbackList } from '@/lib/receptionist/callback-list';
import { handleInboundText } from '@/lib/sms/customer-texts';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  const params = await twilioParams(request);
  if (!validTwilioSignature(publicUrlOf(request), params, request.headers.get('x-twilio-signature'))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const from = params.From ?? '';
  const body = (params.Body ?? '').trim();
  const owners = leadSmsRecipients();
  const owner = ownerPhone();
  if (body && (owners.includes(from) || from === owner)) {
    const reply = await ownerCommand(from, body);
    return twimlResponse(reply ? twiml(message(reply)) : twiml());
  }
  if (body && !owners.includes(from)) {
    // 2026-12-12: STOP / START / HELP are recorded and left to Twilio's own reply; YES / NO answer
    // the job-updates offer; anything else reaches Hank, with ONE acknowledgement per 12 hours
    // (it used to answer every message, a STOP included). See lib/sms/customer-texts.ts.
    const outcome = await handleInboundText(supabaseAdmin, from, body).catch((err) => {
      console.error('[twilio/sms] inbound handling failed:', err);
      return { reply: null, forward: true, kind: 'other' as const };
    });
    if (outcome.forward) {
      const forward = `Text from ${from} to ${BUSINESS_NAME}: ${body.slice(0, 1200)}`;
      await Promise.all(owners.map((to) => sendSMSViaTwilio({ to, body: forward }).catch((err) => console.error('[twilio/sms] forward failed:', err))));
      const { emailOffice } = await import('@/lib/receptionist/notify');
      await emailOffice(`Text from ${from}`, `${from} texted the ${BUSINESS_NAME} line:\n\n${body.slice(0, 1600)}`).catch(() => false);
    }
    return twimlResponse(outcome.reply ? twiml(message(outcome.reply)) : twiml());
  }
  return twimlResponse(twiml());
}

// ── TEXT COMMANDS FROM THE OWNERS' OWN PHONES (2026-12-12) ───────────────────────────────────────
// Hank does not open /admin. So the switches he needs live here, on the business line he already
// texts from: BUSY [2h | 45m | until 4 | today] [- note], FREE, DONE 1 3, LIST, STATUS, HELP.
// Anything else from an owner is ignored, exactly as before.
const HELP = 'Starr line commands: BUSY (2h), BUSY 45m, BUSY until 4, BUSY today - note; FREE; DONE 1 3 (after the morning list); LIST; STATUS.';

async function ownerCommand(from: string, text: string): Promise<string | null> {
  try {
    const busy = parseBusyCommand(text);
    if (busy?.kind === 'free') {
      await writePhoneOptions(supabaseAdmin, { busyUntil: null, busyNote: null }, `text from ${from}`);
      return 'OK - calls ring your phone again.';
    }
    if (busy?.kind === 'busy') {
      await writePhoneOptions(supabaseAdmin, { busyUntil: busy.until.toISOString(), busyNote: busy.note }, `text from ${from}`);
      return `OK - until ${centralClock(busy.until)} calls go straight to Ellie and she says you'll call back after. Text FREE to end it early.`;
    }
    const done = parseDone(text);
    if (done) {
      const names = await markDone(supabaseAdmin, done, `text from ${from}`);
      return names.length ? `Marked called: ${names.join(', ')}.` : 'No match - reply LIST for today\'s numbering.';
    }
    if (/^list\b/i.test(text.trim())) {
      const r = await sendCallbackList(supabaseAdmin, { to: [from] });
      return r.items ? null : 'Nobody waiting for a callback.';
    }
    if (/^status\b/i.test(text.trim())) {
      const o = await readPhoneOptions(supabaseAdmin);
      return isBusy(o) && o.busyUntil ? `BUSY until ${centralClock(o.busyUntil)} - calls go to Ellie.` : 'Normal - calls ring your phone first, then Ellie.';
    }
    if (/^(help|commands|\?)$/i.test(text.trim())) return HELP;
    return null;
  } catch (err) {
    console.error('[twilio/sms] owner command failed:', err);
    return 'Sorry - that did not go through. Try again in a minute.';
  }
}
