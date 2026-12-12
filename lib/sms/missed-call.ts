// lib/sms/missed-call.ts — should THIS unanswered call get the missed-call text? (2026-12-12)
//
// The per-person rules (STOP, once a month, quiet hours) are in customer-texts.ts. This is the
// per-call judgement: a real person who was trying to reach us, not a misdial, a robocall or a
// number the firm has already decided not to answer.
//
// 8 seconds: the hold notice ("Thanks for calling... may be recorded... please hold") takes about
// seven. Somebody who hung up before it finished most likely dialled wrong or was a dialler checking
// the line; somebody who heard it out and then gave up was a customer we failed to answer. Of the 10
// "hung up while holding" calls in the 2026-12 review, 7 were 20 to 25 seconds.

import type { PhoneCall } from '@/lib/receptionist/calls';

export const MIN_HELD_SECONDS = 8;

const NOT_A_PERSON = new Set(['robocall', 'spam', 'blocked', 'silent']);

export function missedCallTextAllowed(c: Pick<PhoneCall, 'from_number' | 'is_test' | 'answered_by' | 'duration_seconds'> & { screened_as?: string | null; caller_verdict?: string | null }): boolean {
  if (!c.from_number || c.is_test) return false;
  if (c.answered_by && c.answered_by !== 'none') return false;
  if (c.screened_as === 'blocked' || c.screened_as === 'voicemail') return false;
  if (c.caller_verdict && NOT_A_PERSON.has(c.caller_verdict)) return false;
  return (c.duration_seconds ?? 0) >= MIN_HELD_SECONDS;
}
