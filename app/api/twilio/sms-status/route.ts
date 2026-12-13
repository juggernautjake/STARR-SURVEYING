// app/api/twilio/sms-status — Twilio's delivery report for each customer text (2026-12-12).
//
// "Sent" only means Twilio accepted it. This is where we learn whether it ARRIVED: delivered,
// undelivered or failed, with the carrier's error code — and 21610 (the person replied STOP at the
// carrier) is recorded as an opt-out so nothing tries that number again. Signature-verified.

import { NextResponse } from 'next/server';
import { validTwilioSignature, publicUrlOf, twilioParams } from '@/lib/twilio/signature';
import { supabaseAdmin } from '@/lib/supabase';
import { recordDeliveryStatus } from '@/lib/sms/customer-texts';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  const params = await twilioParams(request);
  if (!validTwilioSignature(publicUrlOf(request), params, request.headers.get('x-twilio-signature'))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const sid = params.MessageSid ?? params.SmsSid ?? '';
  const status = params.MessageStatus ?? params.SmsStatus ?? '';
  if (sid && status) await recordDeliveryStatus(supabaseAdmin, sid, status, params.ErrorCode || null).catch((err) => console.error('[sms-status] record failed:', err));
  return new NextResponse(null, { status: 204 });
}
