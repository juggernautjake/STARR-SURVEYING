// lib/receptionist/phone-texts.ts — the short texts the business line sends while a call is live.
//
//   ringText        to Hank, the moment his phone rings: who is calling, and the number to call back.
//                   The 2026-12-12 call review counted at least 14 calls where Hank said "you're calling
//                   through my website, I don't have your number" and asked to be texted instead.
//   hangupTextBack  to a caller who hung up while holding (OFF until Hank approves the wording).
//   agent outage    to Jacob, when Ellie can't be reached twice in an hour (Oct 9: nine callers in a
//                   row got voicemail and nobody knew).
//   caller-ID fail  to Jacob, when Twilio refuses to show the caller's own number on Hank's phone; the
//                   switch turns itself off so Hank's phone rings again.
//
// None of these may ever cost a call: every function here is fire-and-forget safe, never throws,
// and is called through `defer` from the routes.
import { BUSINESS_NAME } from '@/lib/seo/business';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendSMSViaTwilio } from '@/lib/saas/notifications/sms';
import { leadSmsRecipients } from '@/lib/leads/intake';
import { ownerPhone } from './brain';
import { formatUsPhone } from './calls';
import { digitsOf, lookupKnownCaller, type KnownCaller } from './known-caller';
import { writePhoneOptions } from './phone-options';

type Client = Pick<SupabaseClient, 'from'>;

const ALERTS_KEY = 'receptionist_alerts';

/** Who hears about the line itself breaking. Not Hank: he has surveys to do. */
export function techAlertRecipients(env: Record<string, string | undefined> = process.env): string[] {
  const explicit = (env.RECEPTIONIST_ALERT_PHONE ?? '').split(',').map((s) => s.trim()).filter((s) => /^\+1\d{10}$/.test(s));
  if (explicit.length) return explicit;
  const owner = ownerPhone(env);
  return leadSmsRecipients(env).filter((n) => n !== owner);
}

/** Pure: the ring-time text. Short enough to read on a lock screen. */
export function ringTextBody(from: string, known: Pick<KnownCaller, 'name' | 'enquiries' | 'relationship'> | null): string {
  const num = formatUsPhone(from) || 'a blocked number';
  const name = known?.name?.trim();
  const last = known?.enquiries?.[0];
  const about = last ? [last.service, last.address && `at ${last.address}`].filter(Boolean).join(' ') : '';
  const who = name ? `${name} (${num})` : num;
  return `Starr call ringing: ${who}${about ? ` - last called about ${about}` : ''}. Tap the number to call back.`.slice(0, 300);
}

/** The whisper Hank hears before pressing a key. A name only when the office has one on file. */
export function whisperFor(known: Pick<KnownCaller, 'name'> | null): string {
  const first = (known?.name ?? '').trim().split(/\s+/).slice(0, 2).join(' ');
  return first ? `${BUSINESS_NAME} call from ${first}. Press any key to accept.` : `${BUSINESS_NAME} call. Press any key to accept.`;
}

/** Lookup with a hard ceiling: a slow database never delays a call. */
export async function knownCallerQuick(client: Client, from: string, ms = 1500): Promise<KnownCaller | null> {
  if (digitsOf(from).length !== 10) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      lookupKnownCaller(client, from, { since: new Date().toISOString() }).catch(() => null),
      new Promise<null>((r) => { timer = setTimeout(() => r(null), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function sendRingText(client: Client, from: string): Promise<void> {
  try {
    const owner = ownerPhone();
    if (!owner || digitsOf(from) === digitsOf(owner)) return;
    const known = await knownCallerQuick(client, from, 2500);
    await sendSMSViaTwilio({ to: owner, body: ringTextBody(from, known) });
  } catch (err) {
    console.error('[phone-texts] ring text failed:', err);
  }
}

/** Only real US numbers that are not ours. Robocalls are refused before this point (screening). */
export function textableCaller(from: string, env: Record<string, string | undefined> = process.env): boolean {
  const d = digitsOf(from);
  if (d.length !== 10 || /^8(00|33|44|55|66|77|88)/.test(d)) return false;
  const ours = [ownerPhone(env), env.TWILIO_FROM_NUMBER, env.TWILIO_PHONE_NUMBER, ...leadSmsRecipients(env)].map(digitsOf);
  return !ours.includes(d);
}

// The missed-call text moved to lib/sms (customer-texts.ts rules, missed-call.ts guard), sent from
// app/api/twilio/status so every unanswered call is covered exactly once.

// ── Alerts about the line itself, at most one per kind per few hours ───────────────────────────

async function claimAlert(client: Client, kind: string, quietHours: number, now = new Date()): Promise<boolean> {
  try {
    const { data } = await client.from('app_settings').select('value').eq('key', ALERTS_KEY).maybeSingle();
    const value = ((data as { value?: Record<string, string> } | null)?.value ?? {}) as Record<string, string>;
    const last = value[kind] ? Date.parse(value[kind]) : 0;
    if (last && now.getTime() - last < quietHours * 3600_000) return false;
    await client.from('app_settings').upsert({ key: ALERTS_KEY, value: { ...value, [kind]: now.toISOString() }, updated_by: 'phone-alerts', updated_at: now.toISOString() }, { onConflict: 'key' });
    return true;
  } catch {
    return false;
  }
}

/** Text AND email: a text alone is no alert at all when texting is what broke (2026-12-12). */
async function alertTech(body: string): Promise<void> {
  const { emailOffice } = await import('./notify');
  await Promise.all([
    ...techAlertRecipients().map((to) => sendSMSViaTwilio({ to, body }).catch(() => false)),
    emailOffice(body.split(':')[0].slice(0, 80) || 'Starr phone alert', body).catch(() => false),
  ]);
}

// ── ARE TEXTS ACTUALLY ARRIVING? (2026-12-12) ────────────────────────────────────────────────────
// Found on 2026-12-12: every text since at least 2026-10-21 — 190 of them, lead alerts included —
// was accepted by Twilio and then dropped by the carriers (error 30034, unregistered sender), while
// our own log said "sent". Twilio accepting a message is not delivery. This asks Twilio how the last
// day's outbound texts actually ended and emails (not texts) the office when they are failing.
export interface DeliverySummary { total: number; delivered: number; failed: number; codes: Record<string, number> }

export function summariseDelivery(messages: Array<{ direction?: string; status?: string; error_code?: number | string | null }>): DeliverySummary {
  const out: DeliverySummary = { total: 0, delivered: 0, failed: 0, codes: {} };
  for (const m of messages) {
    if (!m.direction?.startsWith('outbound')) continue;
    out.total++;
    if (m.status === 'delivered' || m.status === 'sent') out.delivered++;
    if (m.status === 'undelivered' || m.status === 'failed') {
      out.failed++;
      const c = String(m.error_code ?? '?');
      out.codes[c] = (out.codes[c] ?? 0) + 1;
    }
  }
  return out;
}

const CODE_MEANING: Record<string, string> = {
  '30034': 'the sending number is not registered for business texting (A2P 10DLC) — register it, or send from the toll-free number once its verification is approved',
  '30032': 'the toll-free number is not verified for texting',
  '30007': 'carriers filtered the message as spam',
  '30003': 'the phone was unreachable',
  '30005': 'the number does not exist',
};

export async function checkSmsDelivery(client: Client, env: Record<string, string | undefined> = process.env, now = new Date()): Promise<DeliverySummary | null> {
  const sid = env.TWILIO_ACCOUNT_SID, token = env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) {
    if (process.env.NODE_ENV === 'production') console.error('[phone-texts] delivery check NOT run — missing TWILIO_ACCOUNT_SID or TWILIO_AUTH_TOKEN');
    return null;
  }
  try {
    const after = new Date(now.getTime() - 24 * 3600_000).toISOString().slice(0, 10);
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json?PageSize=100&DateSent%3E=${after}`, {
      headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { messages?: Array<{ direction?: string; status?: string; error_code?: number | null }> };
    const s = summariseDelivery(json.messages ?? []);
    if (s.failed >= 2 && s.failed * 2 >= s.total && (await claimAlert(client, 'sms-undelivered', 20, now))) {
      const why = Object.entries(s.codes).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${n} x error ${c}${CODE_MEANING[c] ? ` (${CODE_MEANING[c]})` : ''}`).join('; ');
      await alertTech(`Starr phone: texts are NOT being delivered: ${s.failed} of ${s.total} outbound texts in the last day failed: ${why}. Lead alerts, ring texts and the morning call-back list are not reaching anyone until this is fixed in the Twilio console.`);
    }
    return s;
  } catch (err) {
    console.error('[phone-texts] delivery check failed:', err);
    return null;
  }
}

/** Called each time Ellie's leg fails. Two failures in an hour → one text, then quiet for 3 hours. */
export async function maybeAlertAgentOutage(client: Client, now = new Date()): Promise<void> {
  try {
    const since = new Date(now.getTime() - 3600_000).toISOString();
    const { count } = await client.from('phone_calls').select('id', { count: 'exact', head: true })
      .in('outcome', ['agent-no-connect', 'agent-ended-early']).gte('created_at', since).or('is_test.is.null,is_test.eq.false');
    if ((count ?? 0) < 2) return;
    if (!(await claimAlert(client, 'agent-outage', 3, now))) return;
    await alertTech(`Starr phone: Ellie could not be reached on ${count} calls in the last hour. Callers are getting the voicemail greeting instead. Check ElevenLabs (credit, agent, SIP trunk).`);
  } catch (err) {
    console.error('[phone-texts] outage alert failed:', err);
  }
}

/** Twilio refused to ring Hank with the caller's own number: turn the switch off and say so. */
export async function handleOwnerDialFailure(client: Client, detail: string): Promise<void> {
  try {
    await writePhoneOptions(client, { passCallerId: false }, 'auto: owner dial failed');
    if (await claimAlert(client, 'caller-id-off', 12)) {
      await alertTech(`Starr phone: Twilio would not ring Hank's cell showing the caller's number (${detail}). Turned "show caller's number" OFF so his phone rings again. The ring-time text still gives him the number.`);
    }
  } catch (err) {
    console.error('[phone-texts] owner dial failure handling failed:', err);
  }
}
