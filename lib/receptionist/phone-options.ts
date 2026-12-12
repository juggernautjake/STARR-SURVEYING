// lib/receptionist/phone-options.ts — the switches on the business line, in one place.
//
// The 2026-12-12 call review (01-business/starr-surveying/research/business-picture-2026-12/
// CALL-SYSTEM-REVIEW.md) found the leaks were almost all AFTER the call: Hank could not see who was
// calling, phone leads never became leads, callers hung up in the silent hand-off to Ellie. Each fix
// is a switch here so it can be turned off from a text or the admin page without a deploy, and the
// ones that speak to customers in Hank's name (the hang-up text-back) start OFF until he has read
// the wording.
//
// Stored in `app_settings` under its own key, beside the live-version setting (./version-server.ts).
// Every read fails SAFE: a missing row, a bad value or a database error gives the defaults, and the
// defaults are the behaviour the line had before these switches existed except where the review
// showed that behaviour was costing jobs.
import { BUSINESS_NAME } from '@/lib/seo/business';
import type { SupabaseClient } from '@supabase/supabase-js';

type Client = Pick<SupabaseClient, 'from'>;

export const PHONE_OPTIONS_KEY = 'receptionist_options';

export interface PhoneOptions {
  /** Show the caller's own number on Hank's phone instead of the business number. Turned off
   *  automatically if Twilio starts refusing the dial (see `ownerDialFailed` in after-dial). */
  passCallerId: boolean;
  /** Text Hank the caller's number (and name, if on file) the moment his phone rings. */
  ringText: boolean;
  /** Say one line before Ellie picks up, so the caller is not left in silence at the hand-off. */
  bridgeLine: boolean;
  /** The 7 AM "still to call back" text. */
  morningList: boolean;
  /** Text a caller who hung up before anyone answered. Approved and switched on by Jacob (VP), 2026-12-12. */
  hangupTextBack: boolean;
  hangupTextBackWording: string;
  /** Hank's busy switch: until this time every call goes straight to Ellie. ISO string or null. */
  busyUntil: string | null;
  /** What Ellie may say about it, e.g. "on a job site" — never anything private. */
  busyNote: string | null;
}

export const DEFAULT_HANGUP_TEXT =
  `Sorry we missed you at ${BUSINESS_NAME} - Hank is likely out on a job. Reply with your name and what you need and he'll get back to you. Reply STOP to opt out.`;

export const DEFAULT_PHONE_OPTIONS: PhoneOptions = {
  passCallerId: true,
  ringText: true,
  bridgeLine: true,
  morningList: true,
  // Wording approved by Jacob (VP) 2026-12-12. Sent under the texting rules: STOP honoured, once per
  // number per 30 days, never 8 PM-8 AM, never to a misdial or robocall (lib/sms/*).
  hangupTextBack: true,
  hangupTextBackWording: DEFAULT_HANGUP_TEXT,
  busyUntil: null,
  busyNote: null,
};

const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Pure: whatever is stored, a complete and valid options object. */
export function phoneOptionsFrom(value: unknown): PhoneOptions {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const d = DEFAULT_PHONE_OPTIONS;
  const busy = str(v.busyUntil);
  return {
    passCallerId: bool(v.passCallerId, d.passCallerId),
    ringText: bool(v.ringText, d.ringText),
    bridgeLine: bool(v.bridgeLine, d.bridgeLine),
    morningList: bool(v.morningList, d.morningList),
    hangupTextBack: bool(v.hangupTextBack, d.hangupTextBack),
    hangupTextBackWording: str(v.hangupTextBackWording) ?? d.hangupTextBackWording,
    busyUntil: busy && !Number.isNaN(Date.parse(busy)) ? busy : null,
    busyNote: str(v.busyNote),
  };
}

export async function readPhoneOptions(client: Client): Promise<PhoneOptions> {
  try {
    const { data, error } = await client.from('app_settings').select('value').eq('key', PHONE_OPTIONS_KEY).maybeSingle();
    if (error || !data) return { ...DEFAULT_PHONE_OPTIONS };
    return phoneOptionsFrom((data as { value: unknown }).value);
  } catch {
    return { ...DEFAULT_PHONE_OPTIONS };
  }
}

export async function writePhoneOptions(client: Client, patch: Partial<PhoneOptions>, by: string): Promise<PhoneOptions> {
  const next = phoneOptionsFrom({ ...(await readPhoneOptions(client)), ...patch });
  const { error } = await client
    .from('app_settings')
    .upsert({ key: PHONE_OPTIONS_KEY, value: next, updated_by: by, updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) throw new Error(error.message);
  return next;
}

export function isBusy(o: Pick<PhoneOptions, 'busyUntil'>, now: Date = new Date()): boolean {
  return !!o.busyUntil && Date.parse(o.busyUntil) > now.getTime();
}

/** "3:30 p.m." in Central time, the way Ellie and the texts say it. */
export function centralClock(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit', hour12: true })
    .format(d).replace('AM', 'a.m.').replace('PM', 'p.m.');
}

/** What Ellie is told while the busy switch is on. */
export function busyLine(o: Pick<PhoneOptions, 'busyUntil' | 'busyNote'>, now: Date = new Date()): string | null {
  if (!isBusy(o, now) || !o.busyUntil) return null;
  const why = o.busyNote ? ` (${o.busyNote})` : '';
  return `Hank has set himself as BUSY until about ${centralClock(o.busyUntil)} Central${why}, so he is not taking calls right now. Take the caller's details as usual and say he will call back after that. Do not say why he is busy beyond what is written here.`;
}

// ── THE BUSY COMMAND ────────────────────────────────────────────────────────────────────────────
// Hank texts the business line: "BUSY" (2 hours), "BUSY 45m", "BUSY 3h", "BUSY until 4", "BUSY until
// 4:30pm", "BUSY today" (until 6 p.m.), optionally followed by a short note after a dash or colon
// ("BUSY 2h - on a job site"). "FREE" or "BACK" ends it.

export type BusyCommand = { kind: 'busy'; until: Date; note: string | null } | { kind: 'free' };

/** Central-time wall clock → an absolute Date, on the given day. */
function centralAt(now: Date, hour24: number, minute: number): Date {
  // The offset Chicago has right now, from the formatter (handles CST/CDT without a tz library).
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  const offsetMs = asUtc - Math.floor(now.getTime() / 60000) * 60000;
  const target = Date.UTC(get('year'), get('month') - 1, get('day'), hour24, minute) - offsetMs;
  return new Date(target);
}

export function parseBusyCommand(text: string, now: Date = new Date()): BusyCommand | null {
  const t = text.trim();
  if (/^(free|back|available)\b/i.test(t)) return { kind: 'free' };
  const m = t.match(/^busy\b\s*(.*)$/i);
  if (!m) return null;
  let rest = m[1].trim();
  let note: string | null = null;
  const split = rest.match(/^(.*?)\s*[-–:]\s+(.+)$/);
  if (split) { rest = split[1].trim(); note = split[2].trim().slice(0, 60) || null; }
  else {
    // "BUSY on a job site" with no time: the whole rest is the note.
    if (rest && !/^(\d|until|till|til|today|all day)/i.test(rest)) { note = rest.slice(0, 60); rest = ''; }
  }
  let until: Date | null = null;
  if (!rest) until = new Date(now.getTime() + 2 * 3600_000);
  else if (/^(today|all day)$/i.test(rest)) until = centralAt(now, 18, 0);
  else {
    const dur = rest.match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes|h|hr|hrs|hour|hours)$/i);
    if (dur) {
      const n = Number(dur[1]);
      const mins = /^m/i.test(dur[2]) ? n : n * 60;
      if (mins > 0 && mins <= 24 * 60) until = new Date(now.getTime() + mins * 60_000);
    }
    const clock = rest.match(/^(?:until|till|til)?\s*(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/i);
    if (!until && clock) {
      let h = Number(clock[1]);
      const mi = Number(clock[2] ?? 0);
      const ap = (clock[3] ?? '').toLowerCase();
      if (h > 23 || mi > 59) return null;
      if (ap.startsWith('p') && h < 12) h += 12;
      if (ap.startsWith('a') && h === 12) h = 0;
      // No am/pm: a working-hours guess. "until 4" at 10 a.m. means 4 p.m.
      if (!ap && h >= 1 && h <= 7) h += 12;
      let at = centralAt(now, h, mi);
      if (at.getTime() <= now.getTime()) at = new Date(at.getTime() + 24 * 3600_000);
      until = at;
    }
  }
  if (!until) return null;
  return { kind: 'busy', until, note };
}

/** The words spoken before Ellie picks up (see after-dial). Said in the hold-notice voice. */
export const BRIDGE_LINE = 'Hank is out on a job right now, so his assistant Ellie will pick up. One moment.';
export const BRIDGE_LINE_BUSY = 'Hank is tied up right now, so his assistant Ellie will pick up. One moment.';
