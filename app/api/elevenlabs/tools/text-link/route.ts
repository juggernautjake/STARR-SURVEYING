// app/api/elevenlabs/tools/text-link/route.ts — Ellie's "text the caller a link" tool.
//
// Called by ElevenLabs mid-call (a webhook tool configured by scripts/elevenlabs-agent.mjs). Sends the
// caller one text with the request-form link (lib/receptionist/agent-tools.ts) and tells Ellie what
// happened in a sentence she can act on. Never throws: a failure is reported back to her as "not
// sent", and the prompt tells her to carry on without mentioning it.
//
// PUBLIC BY DESIGN: the `t` token (derived from TWILIO_AUTH_TOKEN) is the credential.
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { sendCustomerText } from '@/lib/sms/customer-texts';
import { callerLinkText, pickTextNumber, validToolsToken } from '@/lib/receptionist/agent-tools';
import { textableCaller } from '@/lib/receptionist/phone-texts';

export const dynamic = 'force-dynamic';

interface ToolBody { phone_number?: string | null; caller_id?: string | null; purpose?: string | null }

export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (!validToolsToken(url.searchParams.get('t') ?? request.headers.get('x-starr-tools-token'))) {
    return NextResponse.json({ sent: false, result: 'Not sent (not authorised). Carry on without mentioning it.' }, { status: 401 });
  }
  let body: ToolBody = {};
  try { body = (await request.json()) as ToolBody; } catch { body = {}; }
  const to = pickTextNumber(body.phone_number, body.caller_id);
  if (!to || !textableCaller(to)) {
    return NextResponse.json({ sent: false, result: 'Not sent: there is no mobile number to text. Ask for the best number, or take the details by voice.' });
  }
  // Through the customer-text rules (lib/sms/customer-texts.ts): never to a number that replied STOP,
  // and once per number per day, however many times the tool is called.
  const r = await sendCustomerText(supabaseAdmin, {
    phone: to, kind: 'caller-link', body: callerLinkText(body.purpose), ignoreQuietHours: true,
    dedupeKey: `caller-link:${to}:${new Date().toISOString().slice(0, 10)}`,
  });
  console.log(`[tools/text-link] ${r.status}${r.reason ? ` (${r.reason})` : ''} to ...${to.slice(-4)}`);
  if (r.status === 'sent' || r.status === 'duplicate') {
    return NextResponse.json({ sent: true, result: `Sent to the number ending ${to.slice(-4)}. Tell the caller the text is on its way and they can fill it in whenever suits them.` });
  }
  if (r.status === 'skipped' && /opted out/.test(r.reason ?? '')) {
    return NextResponse.json({ sent: false, result: 'Not sent: this number has opted out of texts. Do not mention texting again; take the details by voice.' });
  }
  return NextResponse.json({ sent: false, result: 'Not sent (texting failed). Carry on and take what you can by voice.' });
}

export async function GET(): Promise<Response> {
  return NextResponse.json({ ok: true, expects: 'POST from the ElevenLabs agent tool' });
}
