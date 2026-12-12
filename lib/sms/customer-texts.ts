// lib/sms/customer-texts.ts — every text the firm sends a CUSTOMER goes through here (2026-12-12).
//
// Jacob (VP), 2026-12-12: "We don't want people getting texts that shouldn't and we don't want to
// miss people either. We need to give them the option to opt out of text messages. We can keep them
// updated on the progress of jobs if they want it."
//
// THE RULES, in the order they are checked (`decide`, pure and tested):
//   1. A real US mobile-style number that is not toll-free and not one of the firm's own phones.
//   2. Never after STOP. Twilio also blocks it at the carrier, but we record it so nothing even tries.
//   3. Each kind has its own consent:
//        missed-call    they just called us — implied; at most once per number per 30 days
//        caller-link    Ellie offered it and they said yes on the call — once per call
//        updates-offer  one "want updates? reply YES" per number, ever, and only if not already in
//        job-*          ONLY with job-update consent (YES reply, the web form's box, or the office)
//   4. Each job update at most once per job (a unique dedupe key, so a stage moved back and forth
//      does not text twice).
//   5. Quiet hours: nothing between 8 PM and 8 AM Central. Held texts are queued and sent at 8 AM by
//      the receptionist sweep (every 15 minutes), after checking the rules AGAIN — a STOP sent at
//      midnight cancels the 8 AM text, and a caller who rang back overnight gets no missed-call text.
//
// Texts to the firm's own people (lead alerts, ring texts, the call-back list) do not come here.

import type { SupabaseClient } from '@supabase/supabase-js';
import { BUSINESS_NAME, PHONE_DISPLAY, SITE_URL } from '@/lib/seo/business';
import { textableCaller } from '@/lib/receptionist/phone-texts';

type Client = Pick<SupabaseClient, 'from'>;

export type TextKind =
  | 'missed-call'
  | 'caller-link'
  | 'updates-offer'
  | 'job-field-started'
  | 'job-field-done'
  | 'job-office-done'
  | 'job-ready';

export const JOB_KINDS: TextKind[] = ['job-field-started', 'job-field-done', 'job-office-done', 'job-ready'];

export interface SmsPreference {
  phone: string;
  opted_out: boolean;
  job_updates: boolean;
  updates_offered_at: string | null;
}

export function toE164(raw: string | null | undefined): string | null {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 10 && /^[2-9]/.test(d)) return `+1${d}`;
  if (d.length === 11 && d.startsWith('1') && /^[2-9]/.test(d.slice(1))) return `+${d}`;
  return null;
}

// ── QUIET HOURS ────────────────────────────────────────────────────────────────────────────────────

function centralParts(at: Date): { y: number; m: number; d: number; h: number; offsetMs: number } {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, offsetMs: asUtc - Math.floor(at.getTime() / 1000) * 1000 };
}

export const QUIET_START = 20; // 8 PM Central
export const QUIET_END = 8; //   8 AM Central

/** Null when a text may go now; otherwise the next 8 AM Central. */
export function quietUntil(now: Date): Date | null {
  const c = centralParts(now);
  if (c.h >= QUIET_END && c.h < QUIET_START) return null;
  const dayShift = c.h >= QUIET_START ? 1 : 0;
  const local8 = Date.UTC(c.y, c.m - 1, c.d + dayShift, QUIET_END, 0, 0);
  return new Date(local8 - c.offsetMs);
}

// ── THE DECISION ───────────────────────────────────────────────────────────────────────────────────

export interface TextRequest {
  phone: string | null | undefined;
  kind: TextKind;
  body: string;
  jobId?: string | null;
  /** Unique per intended message; a second request with the same key is refused. */
  dedupeKey?: string | null;
  /** caller-link: the caller is on the phone right now, so the clock does not apply. */
  ignoreQuietHours?: boolean;
}

export interface Facts {
  pref: SmsPreference | null;
  /** When the last text of this kind went to this number (sent/queued/delivered), if any. */
  lastOfKind: string | null;
  now: Date;
}

export type Decision = { send: 'now' } | { send: 'later'; at: Date } | { send: 'no'; reason: string };

const DAY = 86_400_000;

export function decide(req: TextRequest, phone: string | null, f: Facts, env: Record<string, string | undefined> = process.env): Decision {
  if (!phone) return { send: 'no', reason: 'no usable number' };
  if (!textableCaller(phone, env)) return { send: 'no', reason: 'toll-free or our own number' };
  if (f.pref?.opted_out) return { send: 'no', reason: 'opted out (STOP)' };
  switch (req.kind) {
    case 'missed-call':
      if (f.lastOfKind && f.now.getTime() - Date.parse(f.lastOfKind) < 30 * DAY) return { send: 'no', reason: 'already texted about a missed call in the last 30 days' };
      break;
    case 'updates-offer':
      if (f.pref?.job_updates) return { send: 'no', reason: 'already signed up for updates' };
      if (f.pref?.updates_offered_at || f.lastOfKind) return { send: 'no', reason: 'already offered updates once' };
      break;
    case 'caller-link':
      break;
    default:
      if (!f.pref?.job_updates) return { send: 'no', reason: 'has not asked for job updates' };
  }
  const later = req.ignoreQuietHours ? null : quietUntil(f.now);
  return later ? { send: 'later', at: later } : { send: 'now' };
}

// ── THE WORDS ──────────────────────────────────────────────────────────────────────────────────────

const STOP_LINE = 'Reply STOP to opt out.';

export function jobPlace(job: { address?: string | null; city?: string | null; name?: string | null }): string {
  const a = (job.address ?? '').trim();
  if (a) return job.city && !a.toLowerCase().includes(job.city.toLowerCase()) ? `${a}, ${job.city}` : a;
  return (job.name ?? '').trim() || 'your property';
}

export function updatesOfferText(place: string): string {
  return `${BUSINESS_NAME}: thanks for choosing us for the survey at ${place}. Want a text when the crew starts, when field work is done, and when your survey is ready? Reply YES. ${STOP_LINE}`;
}

export function jobUpdateText(kind: TextKind, place: string, link: string | null): string {
  const tail = link ? ` Details: ${link}` : '';
  switch (kind) {
    case 'job-field-started': return `${BUSINESS_NAME}: our crew is starting field work at ${place}. You do not need to be there unless Hank asked you to be.${tail} ${STOP_LINE}`;
    case 'job-field-done': return `${BUSINESS_NAME}: field work at ${place} is done. Your survey is now being drawn up in the office.${tail} ${STOP_LINE}`;
    case 'job-office-done': return `${BUSINESS_NAME}: the office work for ${place} is done. Your survey is in final review and will be ready soon.${tail} ${STOP_LINE}`;
    case 'job-ready': return `${BUSINESS_NAME}: your survey for ${place} is ready.${link ? ` See your documents and invoice here: ${link}` : ` Call ${PHONE_DISPLAY} for your documents and invoice.`} Questions? Call ${PHONE_DISPLAY}. ${STOP_LINE}`;
    default: return '';
  }
}

export const UPDATES_YES_REPLY = `You're signed up for updates on your survey from ${BUSINESS_NAME}. Reply STOP any time to stop all texts.`;
export const UPDATES_NO_REPLY = `No problem - no update texts. Hank will still call you about anything important.`;
export const AUTO_REPLY = `Thanks for texting ${BUSINESS_NAME}. Hank will get back to you, usually the same or next business day. For anything urgent call ${PHONE_DISPLAY}. ${STOP_LINE}`;

// ── INBOUND REPLIES ────────────────────────────────────────────────────────────────────────────────

export type ReplyKind = 'stop' | 'start' | 'help' | 'yes' | 'no' | 'other';

// The carrier/CTIA keyword sets Twilio itself honours, so our record matches what Twilio enforces.
const STOP_WORDS = new Set(['stop', 'stopall', 'stop all', 'unsubscribe', 'cancel', 'end', 'quit', 'optout', 'opt out', 'revoke']);
const START_WORDS = new Set(['start', 'unstop', 'subscribe']);
const HELP_WORDS = new Set(['help', 'info']);
const YES_WORDS = new Set(['yes', 'y', 'yes please', 'yeah', 'yep', 'sure', 'updates', 'yes updates', 'ok', 'okay']);
const NO_WORDS = new Set(['no', 'n', 'no thanks', 'no thank you', 'nope', 'no updates']);

export function classifyReply(body: string): ReplyKind {
  const t = body.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (STOP_WORDS.has(t)) return 'stop';
  if (START_WORDS.has(t)) return 'start';
  if (HELP_WORDS.has(t)) return 'help';
  if (YES_WORDS.has(t)) return 'yes';
  if (NO_WORDS.has(t)) return 'no';
  return 'other';
}

// ── STORAGE ────────────────────────────────────────────────────────────────────────────────────────

export async function getPreference(client: Client, phone: string): Promise<SmsPreference | null> {
  const { data } = await client.from('sms_preferences').select('phone, opted_out, job_updates, updates_offered_at').eq('phone', phone).maybeSingle();
  return (data as SmsPreference | null) ?? null;
}

export async function setPreference(client: Client, phone: string, patch: Partial<{ opted_out: boolean; opted_out_at: string | null; opted_in_at: string; job_updates: boolean; job_updates_at: string; job_updates_source: string; updates_offered_at: string }>): Promise<void> {
  await client.from('sms_preferences').upsert({ phone, ...patch, updated_at: new Date().toISOString() }, { onConflict: 'phone' });
}

async function lastOfKind(client: Client, phone: string, kind: TextKind): Promise<string | null> {
  const { data } = await client.from('sms_messages').select('created_at').eq('phone', phone).eq('kind', kind).eq('direction', 'out')
    .in('status', ['queued', 'sending', 'sent', 'delivered']).order('created_at', { ascending: false }).limit(1);
  return ((data as Array<{ created_at: string }> | null) ?? [])[0]?.created_at ?? null;
}

export type SendResult = { status: 'sent' | 'queued' | 'skipped' | 'duplicate' | 'failed'; reason?: string; id?: string };

/** The one way to text a customer. Never throws. */
export async function sendCustomerText(client: Client, req: TextRequest, now = new Date(), env: Record<string, string | undefined> = process.env): Promise<SendResult> {
  try {
    const phone = toE164(req.phone);
    const pref = phone ? await getPreference(client, phone) : null;
    const last = phone ? await lastOfKind(client, phone, req.kind) : null;
    const d = decide(req, phone, { pref, lastOfKind: last, now }, env);
    if (d.send === 'no') {
      if (phone) await client.from('sms_messages').insert({ phone, kind: req.kind, job_id: req.jobId ?? null, body: req.body, status: 'skipped', skip_reason: d.reason });
      return { status: 'skipped', reason: d.reason };
    }
    const { data, error } = await client.from('sms_messages').insert({
      phone: phone!, kind: req.kind, job_id: req.jobId ?? null, dedupe_key: req.dedupeKey ?? null, body: req.body,
      status: d.send === 'later' ? 'queued' : 'sending', send_after: d.send === 'later' ? d.at.toISOString() : null,
    }).select('id').single();
    if (error) {
      // 23505 = the dedupe key already exists: this exact message was already sent or queued.
      if ((error as { code?: string }).code === '23505') return { status: 'duplicate' };
      throw error;
    }
    const id = (data as { id: string }).id;
    if (req.kind === 'updates-offer') await setPreference(client, phone!, { updates_offered_at: now.toISOString() });
    if (d.send === 'later') return { status: 'queued', id, reason: `quiet hours until ${d.at.toISOString()}` };
    const r = await deliver(client, id, phone!, req.body, env);
    return { ...r, id };
  } catch (err) {
    console.error('[customer-texts] send failed:', err);
    return { status: 'failed', reason: 'error' };
  }
}

async function deliver(client: Client, id: string, phone: string, body: string, env: Record<string, string | undefined>): Promise<SendResult> {
  const sid = env.TWILIO_ACCOUNT_SID, token = env.TWILIO_AUTH_TOKEN, from = env.TWILIO_FROM_NUMBER ?? env.TWILIO_PHONE_NUMBER;
  if (!sid || !token || !from) {
    if (process.env.NODE_ENV === 'production') console.error('[customer-texts] NOT SENT — missing TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN or TWILIO_FROM_NUMBER/TWILIO_PHONE_NUMBER');
    await client.from('sms_messages').update({ status: 'failed', skip_reason: 'Twilio is not configured' }).eq('id', id);
    return { status: 'failed', reason: 'Twilio is not configured' };
  }
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: phone, From: from, Body: body.slice(0, 640), StatusCallback: `${SITE_URL}/api/twilio/sms-status` }).toString(),
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json().catch(() => ({}))) as { sid?: string; status?: string; code?: number; message?: string };
  if (!res.ok) {
    // 21610: the number replied STOP to us at the carrier. Record it so nothing tries again.
    if (json.code === 21610) await setPreference(client, phone, { opted_out: true, opted_out_at: new Date().toISOString(), job_updates: false });
    await client.from('sms_messages').update({ status: 'failed', error_code: String(json.code ?? res.status), skip_reason: (json.message ?? '').slice(0, 200) }).eq('id', id);
    return { status: 'failed', reason: `Twilio ${json.code ?? res.status}` };
  }
  await client.from('sms_messages').update({ status: 'sent', twilio_sid: json.sid ?? null, sent_at: new Date().toISOString() }).eq('id', id);
  return { status: 'sent' };
}

/** Twilio's delivery report for one message (app/api/twilio/sms-status). */
export async function recordDeliveryStatus(client: Client, sid: string, status: string, errorCode: string | null): Promise<void> {
  if (!sid) return;
  await client.from('sms_messages').update({ status, error_code: errorCode }).eq('twilio_sid', sid);
  if (errorCode === '21610') {
    const { data } = await client.from('sms_messages').select('phone').eq('twilio_sid', sid).maybeSingle();
    const phone = (data as { phone?: string } | null)?.phone;
    if (phone) await setPreference(client, phone, { opted_out: true, opted_out_at: new Date().toISOString(), job_updates: false });
  }
}

/** The 8 AM release of texts held overnight — every rule checked again. Run by the 15-minute sweep. */
export async function flushQueuedTexts(client: Client, now = new Date(), env: Record<string, string | undefined> = process.env): Promise<{ sent: number; skipped: number }> {
  const out = { sent: 0, skipped: 0 };
  if (quietUntil(now)) return out;
  const { data } = await client.from('sms_messages').select('id, phone, kind, body, created_at').eq('status', 'queued').lte('send_after', now.toISOString()).order('send_after').limit(50);
  for (const row of (data as Array<{ id: string; phone: string; kind: TextKind; body: string; created_at: string }> | null) ?? []) {
    const pref = await getPreference(client, row.phone);
    let reason: string | null = null;
    if (pref?.opted_out) reason = 'opted out (STOP) before it was sent';
    else if (JOB_KINDS.includes(row.kind) && !pref?.job_updates) reason = 'turned job updates off before it was sent';
    else if (row.kind === 'missed-call' && (await calledAgainSince(client, row.phone, row.created_at))) reason = 'called again before it was sent';
    if (reason) {
      await client.from('sms_messages').update({ status: 'skipped', skip_reason: reason }).eq('id', row.id);
      out.skipped++;
      continue;
    }
    const r = await deliver(client, row.id, row.phone, row.body, env);
    if (r.status === 'sent') out.sent++;
  }
  return out;
}

async function calledAgainSince(client: Client, phone: string, since: string): Promise<boolean> {
  const { count } = await client.from('phone_calls').select('id', { count: 'exact', head: true }).eq('from_number', phone).gt('started_at', since);
  return (count ?? 0) > 0;
}

// ── A TEXT FROM A CUSTOMER ─────────────────────────────────────────────────────────────────────────

export interface InboundOutcome {
  /** What to answer in the TwiML reply, or null for none. */
  reply: string | null;
  /** Pass the message on to Hank. */
  forward: boolean;
  kind: ReplyKind;
}

/**
 * STOP / START / HELP are answered by Twilio itself (its standard opt-out handling on US numbers), so
 * we only RECORD them — answering too would send the person two texts, and replying to a STOP with
 * anything at all is exactly the text that should never go out.
 */
export async function handleInboundText(client: Client, fromRaw: string, body: string, now = new Date()): Promise<InboundOutcome> {
  const phone = toE164(fromRaw) ?? fromRaw;
  const kind = classifyReply(body);
  await client.from('sms_messages').insert({ direction: 'in', phone, kind: 'inbound', body: body.slice(0, 1600), status: 'received' });
  const iso = now.toISOString();
  if (kind === 'stop') {
    await setPreference(client, phone, { opted_out: true, opted_out_at: iso, job_updates: false, job_updates_source: 'stop' });
    return { reply: null, forward: false, kind };
  }
  if (kind === 'start') {
    await setPreference(client, phone, { opted_out: false, opted_out_at: null, opted_in_at: iso });
    return { reply: null, forward: false, kind };
  }
  if (kind === 'help') return { reply: null, forward: false, kind };

  const pref = await getPreference(client, phone);
  const offered = !!pref?.updates_offered_at && now.getTime() - Date.parse(pref.updates_offered_at) < 60 * DAY;
  if (kind === 'yes' && offered) {
    await setPreference(client, phone, { job_updates: true, job_updates_at: iso, job_updates_source: 'reply-yes' });
    return { reply: UPDATES_YES_REPLY, forward: false, kind };
  }
  if (kind === 'no' && offered) {
    await setPreference(client, phone, { job_updates: false, job_updates_at: iso, job_updates_source: 'reply-no' });
    return { reply: UPDATES_NO_REPLY, forward: false, kind };
  }
  // A real message: Hank sees it. The acknowledgement goes at most once every 12 hours, so a
  // back-and-forth is not answered by the same robot line each time.
  if (pref?.opted_out) return { reply: null, forward: true, kind };
  const { data } = await client.from('sms_messages').select('created_at').eq('phone', phone).eq('kind', 'auto-reply')
    .gte('created_at', new Date(now.getTime() - 12 * 3600_000).toISOString()).limit(1);
  if (((data as unknown[] | null) ?? []).length) return { reply: null, forward: true, kind };
  await client.from('sms_messages').insert({ phone, kind: 'auto-reply', body: AUTO_REPLY, status: 'sent', sent_at: iso });
  return { reply: AUTO_REPLY, forward: true, kind };
}

export { STOP_LINE };
export const portalLink = (token: string): string => `${SITE_URL}/portal/${token}`;
