// app/api/twilio/receptionist/route.ts — the business line rings.
//
// Owner, 2026-09-11: "for the website and google and facebook and everywhere online for Starr
// Surveying, we have the twilio number. when they call that number, they will be routed to my
// dad's number, and if he doesn't pick up, then the AI voice agent will handle the call."
//
// So: the call row is opened, the caller hears the recording notice (owner, 2026-09-11: "the caller
// should also hear that the call may be recorded"), and the call is dialled through to the owner's
// cell, recorded from the moment he answers. His leg gets a short whisper ("press any key to
// accept", see ./screen), which is what makes this work when HIS carrier voicemail answers instead
// of him: nobody presses a key, the leg is dropped, and ./after-dial hands the caller to the AI.
//
// The notice is spoken BEFORE the dial because that is the only moment the caller's leg is ours:
// once <Dial> bridges, both people are talking and nothing can be played to one without the other.
// It doubles as the "please hold" that stops a caller hanging up during 15 seconds of ringing.
//
// PUBLIC BY DESIGN: the Twilio signature is the credential. A request without a valid
// X-Twilio-Signature for this exact URL is refused before any TwiML is produced.
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { validTwilioSignature, publicUrlOf, twilioParams } from '@/lib/twilio/signature';
import { dial, hangup, say, twiml, twimlResponse } from '@/lib/twilio/twiml';
import { RING_SECONDS, holdNotice, ownerPhone } from '@/lib/receptionist/brain';
import { startCall, updateCall } from '@/lib/receptionist/calls';
import { noteBlockHit } from '@/lib/receptionist/blocklist';
import { refreshNumber, screenIncoming } from '@/lib/receptionist/screening';
import { machineStart } from '@/lib/receptionist/answering-machine';
import { readLiveVersion } from '@/lib/receptionist/version-server';
import { defer } from '@/lib/server/defer';
import { isBusy, readPhoneOptions } from '@/lib/receptionist/phone-options';
import { sendRingText } from '@/lib/receptionist/phone-texts';
import { recordOutcome } from '@/lib/receptionist/call-outcome';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  const params = await twilioParams(request);
  if (!validTwilioSignature(publicUrlOf(request), params, request.headers.get('x-twilio-signature'))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const callSid = params.CallSid ?? '';
  const from = params.From ?? '';
  if (callSid) await startCall(supabaseAdmin, { callSid, from, to: params.To ?? '' });

  // ── BLOCKED CALLERS NEVER REACH THE PHONE (owner, 2026-09-23) ────────────────────────────────
  //
  // "There were three or four today from the same number and it was just a recorded message
  //  playing... the call should not go through and it should be blocked automatically if it has
  //  been put on the list."
  //
  // Checked HERE, before the owner's phone rings, because the point of a block is that his phone
  // does not ring. The row is already open above, so a blocked call is still recorded — the
  // caller's number, its area code, and the time — and simply tells nobody. That is what makes a
  // block auditable: you can see it working, and a number blocked by mistake shows up as a
  // customer who stopped getting through rather than as silence.
  //
  // `isBlocked` fails open. A caller refused because a lookup timed out is a lost job; a robocall
  // that gets through once is an annoyance.
  //
  // Since 2026-10-06 the block list is one input to a wider decision (lib/receptionist/screening.ts):
  // ring, voicemail, or refuse. Read that file's header for the fail-safes — the short version is
  // that only a recording is ever refused automatically, anything else unwanted goes to voicemail,
  // and a number tied to a customer or a job is never screened at all.
  const door = await screenIncoming(supabaseAdmin, from);
  if (door.route === 'block') {
    console.log(`[receptionist] blocked ${from} — ${door.reason}`);
    if (callSid) {
      const now = new Date().toISOString();
      await updateCall(supabaseAdmin, callSid, {
        status: 'completed',
        answered_by: 'blocked',
        ended_at: now,
        summary: `Blocked: ${door.reason}`,
        screened_as: 'blocked',
        screen_reason: door.reason,
        caller_verdict: 'blocked',
        number_id: door.numberId,
        // Marked as notified so no later webhook — recording, transcript, status — can decide this
        // call still deserves an email. A blocked call tells nobody, at every stage.
        notified_at: now,
        emailed_at: now,
      });
      defer(refreshNumber(supabaseAdmin, from), 'blocked call tally');
    }
    if (door.ruleId) await noteBlockHit(supabaseAdmin, door.ruleId);
    // <Reject> rather than <Hangup>: Twilio never answers the leg, so the campaign's dialler reads
    // it as a dead line rather than a connected call, and we are not billed for the minute.
    return twimlResponse(twiml('<Reject reason="rejected"/>'));
  }

  if (door.route === 'voicemail') {
    // Screened: nobody's phone rings and Ellie is not used. The caller hears the voicemail greeting
    // — thank you, the website, leave a message after the tone — so a real person loses nothing
    // but the ring. A real message notifies like any voicemail and clears the mark (screening.ts).
    console.log(`[receptionist] screened ${from} to voicemail — ${door.reason}`);
    if (callSid) {
      await updateCall(supabaseAdmin, callSid, { status: 'in-progress', screened_as: 'voicemail', screen_reason: door.reason, number_id: door.numberId });
    }
    const live = await readLiveVersion(supabaseAdmin);
    return twimlResponse(machineStart(live.voice));
  }
  // Written in the background: the caller is waiting, and this is bookkeeping.
  if (callSid) defer(updateCall(supabaseAdmin, callSid, { screened_as: 'rang', screen_reason: door.reason, number_id: door.numberId }), 'screening note');

  const owner = ownerPhone();
  const options = await readPhoneOptions(supabaseAdmin);

  // ── HANK'S BUSY SWITCH (2026-12-12 call review) ──────────────────────────────────────────────
  // He texts "BUSY 2h" (or the admin page sets it) when he is driving, on a job site or at the
  // doctor: his phone does not ring and Ellie takes the call with full details, instead of him
  // answering and asking the caller to text him. after-dial sees no DialCallStatus and hands over.
  if (owner && isBusy(options)) {
    if (callSid) defer(recordOutcome(supabaseAdmin, callSid, 'owner-busy', { note: `busy until ${options.busyUntil}` }), 'busy outcome');
    return twimlResponse(twiml(say(holdNotice()), `<Redirect method="POST">/api/twilio/receptionist/after-dial?busy=1</Redirect>`));
  }
  if (!owner) {
    // No owner phone configured: go straight to the receptionist rather than dropping the call.
    return twimlResponse(twiml(`<Redirect method="POST">/api/twilio/receptionist/after-dial</Redirect>`));
  }
  // ── WHO IS CALLING, ON HANK'S SCREEN (2026-12-12 call review) ─────────────────────────────────
  // This used to dial him with the BUSINESS number as caller ID, so the caller's number never
  // reached his phone: at least 14 calls ended with "I don't have your number, text me". With
  // `passCallerId` the callerId attribute is left off, and Twilio's documented behaviour is then to
  // keep the inbound caller's number on the forwarded leg. If Twilio ever refuses that, after-dial
  // sees `failed`, turns the switch off and texts Jacob (lib/receptionist/phone-texts.ts). The
  // ring-time text gives him the number either way.
  if (options.ringText && from) defer(sendRingText(supabaseAdmin, from), 'ring text');
  const xml = twiml(
    say(holdNotice()),
    dial(owner, {
      timeout: RING_SECONDS,
      callerId: options.passCallerId ? '' : (params.To ?? ''),
      action: `/api/twilio/receptionist/after-dial${options.passCallerId ? '?cid=caller' : ''}`,
      // The whisper runs on the owner's leg, where Twilio's From is OUR number, not the caller's.
      // The parent call sid travels in the query so the whisper can mark the right row as accepted.
      screenUrl: `/api/twilio/receptionist/screen?parent=${encodeURIComponent(callSid)}&from=${encodeURIComponent(from)}`,
      recordingCallback: '/api/twilio/recording',
    }),
    // Reached only if <Dial> returns without an action redirect, which it does not; kept as a safety net.
    say('One moment.'),
    hangup(),
  );
  return twimlResponse(xml);
}
