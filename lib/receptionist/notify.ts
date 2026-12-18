// lib/receptionist/notify.ts — telling the owners what happened on the phone.
//
// Three channels, in this order:
//   1. The website bell + push (`notifyMany`), to everyone with an intake role, linking to the call
//      page where the recording, transcript, and analysis live. This is the one the owner asked
//      for: "notify us on the website and we should be able to click the notification".
//   2. A text. Business calls (customer, vendor, unknown) go to LEAD_SMS_RECIPIENTS, the same list
//      the website form uses. Personal calls go only to RECEPTIONIST_PERSONAL_RECIPIENT.
//   3. An email to the office inbox through Resend, because a text can be missed and an email is
//      searchable a year later.
//
// The text (owner, 2026-09-12): a one-to-two-sentence summary, then the caller's name, number and
// email, then the job (address, property ID, acres), then one link that opens the call page with
// the recording loaded. Facts come from three places, best first: what the receptionist collected
// live, what the call row already holds, and what the analysis read out of the words — which is
// the only source when a caller just leaves a voicemail.
import { BUSINESS_NAME, EMAIL, SITE_URL } from '@/lib/seo/business';
import { sendSMSViaTwilio } from '@/lib/saas/notifications/sms';
import { leadSmsRecipients } from '@/lib/leads/intake';
import { recipientsFor as bellRecipientsFor } from '@/lib/notifications/notification-preferences';
import { notifyMany } from '@/lib/notifications';
import { supabaseAdmin } from '@/lib/supabase';
import { ASSISTANT_NAME, OWNER_NAME } from './knowledge';
import type { CallFacts } from './state';
import type { PhoneCall } from './calls';
import { CALL_COLUMNS, callTitle, factsFromCall, formatUsPhone } from './calls';
import { judgeCall } from './call-verdict';

export interface CallOutcome {
  from: string;
  facts: CallFacts;
  summary: string;
  recordingUrl?: string;
  transcript?: string;
  /** When known, the notification links to the call page. */
  callId?: string;
  answeredBy?: PhoneCall['answered_by'];
  /** The call row when known: its columns and analysis fill in whatever the live facts lack. */
  call?: Partial<PhoneCall> | null;
  /** A test call, when the row is not to hand. Same effect as `call.is_test`: nobody is told. */
  test?: boolean;
  /**
   * This summary is a placeholder and a better one is coming.
   *
   * Set by `after-dial`, whose summary is literally "the recording and a summary follow once it is
   * transcribed". Holding the email for the real one is the difference between an inbox that says
   * "Answered by Hank, 287 seconds" and one that says "Chrissy at Riverway Title called about the
   * 2020 survey for Lot 14". The bell still lights immediately either way.
   */
  provisional?: boolean;
  /** The sweep's last word: judge the call on what is there, because nothing more is coming. */
  final?: boolean;
}

export function personalRecipient(env: Record<string, string | undefined> = process.env): string | null {
  const v = (env.RECEPTIONIST_PERSONAL_RECIPIENT ?? '').trim();
  return /^\+1\d{10}$/.test(v) ? v : null;
}

export function recipientsFor(facts: CallFacts, env: Record<string, string | undefined> = process.env): string[] {
  if (facts.kind === 'personal') {
    const p = personalRecipient(env);
    return p ? [p] : leadSmsRecipients(env);
  }
  return leadSmsRecipients(env);
}

export const SITE = SITE_URL;

/** Live facts first, then the row, then the analysis's reading of the words. */
export function mergedFacts(o: Pick<CallOutcome, 'facts' | 'call'>): CallFacts {
  const c = o.call?.analysis?.contact;
  const fromWords: CallFacts = c
    ? {
        name: c.name ?? undefined,
        phone: c.phone ?? undefined,
        email: c.email ?? undefined,
        address: c.address ?? undefined,
        propertyId: c.property_id ?? undefined,
        acres: c.acres ?? undefined,
        service: c.service ?? undefined,
      }
    : {};
  const out: CallFacts = { ...fromWords, ...factsFromCall(o.call), ...o.facts };
  for (const k of Object.keys(out) as Array<keyof CallFacts>) if (out[k] === undefined || out[k] === null || out[k] === '') delete out[k];
  return out;
}

/** The first one or two sentences, whole, under a soft cap. */
export function briefSummary(text: string, max = 300): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const parts = t.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) ?? [t];
  let out = parts[0] ?? '';
  if (parts[1] && (out + ' ' + parts[1]).length <= max) out += ' ' + parts[1];
  if (out.length > max) out = out.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
  return out;
}

function headline(o: CallOutcome, f: CallFacts): string {
  const type = o.call?.analysis?.caller_type;
  const kind =
    f.kind === 'customer' ? (type === 'existing_client' ? 'Existing client' : 'Customer') :
    f.kind === 'personal' ? 'Personal' :
    f.kind === 'vendor' ? 'Vendor' :
    type === 'spam' ? 'Likely spam' : '';
  const how = o.answeredBy;
  if (how === 'voicemail') return `${kind || 'New'} voicemail`;
  if (how === 'owner') return `${kind ? kind + ' call' : 'Call'} answered by ${OWNER_NAME}`;
  if (how === 'none') return `Missed ${kind ? kind.toLowerCase() + ' call' : 'call'}`;
  if (how === 'ai') return `${kind ? kind + ' call' : 'New call'}, handled by ${ASSISTANT_NAME}`;
  return kind ? `${kind} call` : 'Call';
}

function acresText(n: number): string {
  const s = Number.isInteger(n) ? String(n) : n.toFixed(n < 1 ? 2 : 1).replace(/\.?0+$/, '');
  return `${s} ac`;
}

export function callLink(o: Pick<CallOutcome, 'callId' | 'facts'>): string | null {
  if (o.callId) return `${SITE}/admin/calls/${o.callId}`;
  if (o.facts.leadId) return `${SITE}/admin/leads/${o.facts.leadId}`;
  return null;
}

/**
 * A deadline the caller named, when the analysis found one and called the call urgent.
 *
 * ── WHY THIS IS AT THE TOP OF THE MESSAGE AND NOT IN THE SUMMARY ────────────────────────────────
 *
 * The receptionist now asks every caller whether anything has a date on it, and when there is one
 * she says out loud that ${OWNER} is being told straight away. That is a promise the firm makes on
 * a recorded line, so the text he gets has to keep it — a closing on Friday buried in the third
 * sentence of a summary, in a message that looks like every other message, is not being told.
 *
 * `urgency` has been on the analysis all along and changed nothing about what was sent.
 */
function urgentPrefix(o: CallOutcome): string | null {
  if (o.call?.analysis?.urgency !== 'high') return null;
  const when = (o.call?.analysis?.deadline ?? '').trim();
  return when ? `URGENT — ${when}` : 'URGENT';
}

export function outcomeText(o: CallOutcome): string {
  const f = mergedFacts(o);
  const urgent = urgentPrefix(o);
  const lines: string[] = [
    urgent ? `${urgent}\n${BUSINESS_NAME}: ${headline(o, f)}` : `${BUSINESS_NAME}: ${headline(o, f)}`,
  ];

  // Who, and how to reach them.
  const callback = f.phone && f.phone !== o.from ? f.phone : o.from;
  const who = [f.name, formatUsPhone(callback) || callback].filter(Boolean).join(' · ');
  if (who) lines.push(f.phone && f.phone !== o.from ? `${who} (called from ${formatUsPhone(o.from)})` : who);
  if (f.email) lines.push(f.email);

  // What happened.
  const summary = briefSummary(o.summary);
  if (summary) lines.push(summary);

  // The job.
  const job = [f.address, f.propertyId ? `ID ${f.propertyId}` : null, f.acres != null ? acresText(f.acres) : null].filter(Boolean);
  if (job.length) lines.push(`Property: ${job.join(' · ')}`);
  if (f.service && !summary.toLowerCase().includes(f.service.toLowerCase())) lines.push(`Needs: ${f.service}`);

  // The words themselves, only when nothing better summarised them.
  if (o.transcript && !o.call?.analysis?.summary) lines.push(`"${o.transcript.replace(/\s+/g, ' ').trim().slice(0, 200)}"`);

  // One link: the call page with the recording, or the voicemail file when there is no row yet.
  const link = callLink(o);
  if (link) lines.push(`Listen: ${link}`);
  else if (o.recordingUrl) lines.push(`Voicemail: ${o.recordingUrl}`);
  return lines.join('\n');
}

/**
 * The bell. Everyone with an intake role, linking to the call page.
 *
 * ── ONE ROW PER CALL, REVISED — NOT ONE PER WEBHOOK ─────────────────────────────────────────────
 *
 * Owner, 2026-09-23: "whenever someone calls, we get 2-3 emails and 2-3 app notifications... I want
 * it so that these notifications are all consolidated into one email and one notification."
 *
 * A single call fires several webhooks — the dial result, then the transcript minutes later. The
 * first one to arrive CLAIMS the bell (`belled_at`, a conditional update that only one request can
 * win) and files one row per person, with one push. Every later one revises those rows in place.
 *
 * Until 2026-10-06 the "is there a bell already?" check was a read followed by an insert, so two
 * webhooks landing together could both see nothing and both insert. The claim closes that.
 *
 * A revision marks the bell unread again only when it replaces a placeholder ("the summary follows
 * once it is transcribed") — the one case where the new text is news. Otherwise a call that is
 * revised three times would look like three new notifications.
 */
export async function notifyInApp(o: CallOutcome, opts: { reviseOnly?: boolean } = {}): Promise<number> {
  try {
    // Who hears about a phone call is decided in one place now — lib/notifications/audience.ts —
    // rather than by a role list here. It used to include `employee`, which every person holds, so
    // the filter selected everybody and the field crew got a bell for every customer call.
    const recipients = await bellRecipientsFor(supabaseAdmin, 'call.received');
    if (!recipients.length) return 0;
    const f = mergedFacts(o);
    const personal = f.kind === 'personal';
    const content = {
      title: bellTitle(o, f),
      body: briefSummary(o.summary, 200),
      link: o.callId ? `/admin/calls/${o.callId}` : '/admin/calls',
      escalation_level: (f.kind === 'customer' ? 'high' : personal ? 'low' : 'normal') as 'high' | 'low' | 'normal',
    };

    const first = o.callId && !opts.reviseOnly ? await claim(o.callId, 'belled_at') : !o.callId;
    if (!first) {
      if (!o.callId) return 0;
      const { data: already } = await supabaseAdmin
        .from('notifications')
        .select('id, body, is_read')
        .eq('source_type', 'phone_calls')
        .eq('source_id', o.callId)
        .limit(50);
      const rows = (already ?? []) as Array<{ id: string; body: string | null; is_read: boolean | null }>;
      if (!rows.length) return 0;
      const wasPlaceholder = rows.some((r) => PLACEHOLDER.test(r.body ?? ''));
      const unchanged = rows.every((r) => (r.body ?? '') === content.body);
      if (unchanged) return rows.length;
      await supabaseAdmin
        .from('notifications')
        .update(wasPlaceholder && !opts.reviseOnly ? { ...content, is_read: false, read_at: null } : content)
        .eq('source_type', 'phone_calls')
        .eq('source_id', o.callId);
      console.log(`[receptionist] revised ${rows.length} existing bell rows for call ${o.callId}`);
      return rows.length;
    }

    await notifyMany(recipients, {
      ...content,
      type: 'call.received',
      icon: 'phone',
      source_type: 'phone_calls',
      source_id: o.callId,
    });
    if (o.callId) await logNotice(o.callId, 'bell', true, `${recipients.length} people`);
    return recipients.length;
  } catch (err) {
    console.error('[receptionist] in-app notify failed:', err);
    return 0;
  }
}

/** The text a placeholder summary carries; a revision away from it is worth a fresh "unread". */
const PLACEHOLDER = /follows? once (?:it is )?transcribed|summary follow/i;

/** The bell's title, which says plainly when a call was screened or turned out to be junk. */
function bellTitle(o: CallOutcome, f: CallFacts): string {
  const base = callTitle({ caller_name: f.name ?? null, from_number: o.from, kind: f.kind ?? null, answered_by: o.answeredBy ?? null });
  const v = o.call?.caller_verdict;
  if (v === 'robocall') return `Robocall from ${formatUsPhone(o.from)} — blocked from now on`;
  if (v === 'silent') return `Silent call from ${formatUsPhone(o.from)} — goes to voicemail from now on`;
  if (o.call?.screened_as === 'voicemail') return `${base} (screened number)`;
  return base;
}

export async function notifyOwners(
  o: CallOutcome,
  deps: {
    send?: typeof sendSMSViaTwilio;
    email?: (subject: string, text: string, opts?: { replyTo?: string | null }) => Promise<boolean>;
    inApp?: (o: CallOutcome, opts?: { reviseOnly?: boolean }) => Promise<number>;
    env?: Record<string, string | undefined>;
    /** Has an email already gone out about this call? Injected so the gate can be tested. */
    alreadyNotified?: (callId: string) => Promise<boolean>;
    /** Take the one email for this call. True for exactly one caller, ever (unless released). */
    claimEmail?: (callId: string) => Promise<boolean>;
    /** Give the claim back after every channel failed, so the sweep can try again. */
    releaseEmail?: (callId: string) => Promise<void>;
    /** Record that the email/text went out. */
    stamp?: (callId: string) => Promise<void>;
  } = {},
): Promise<{ texted: number; emailed: boolean; belled: number }> {
  // ── A TEST CALL TELLS NOBODY. THE CHECK LIVES HERE (owner, 2026-09-15) ──────────────────────
  // "For test calls, it should all be closed so I can test the voice and the responses." Every caller
  // used to make this check for itself, and the Voice Intelligence transcript webhook did not — so a
  // test call the owner answered still texted, emailed and rang the bell. One gate, at the door that
  // every text, email and in-app notification goes through, cannot be forgotten by the next caller.
  if (o.test || o.call?.is_test) {
    console.log('[receptionist] test call — no text, no email, no bell');
    return { texted: 0, emailed: false, belled: 0 };
  }
  const none = { texted: 0, emailed: false, belled: 0 };
  const claimFn = deps.claimEmail ?? (deps.alreadyNotified
    ? async (id: string) => !(await deps.alreadyNotified!(id))
    : claimEmailFor);
  const releaseFn = deps.releaseEmail ?? (deps.claimEmail || deps.alreadyNotified ? async () => {} : releaseEmailFor);

  // ── SCREENED AND UNWANTED CALLS (owner, 2026-10-06) ───────────────────────────────────────────
  //
  // What the call turned out to be (lib/receptionist/call-verdict.ts) decides who hears about it:
  //   screened to voicemail, and no real message  → nobody. It is on /admin/calls under "Screened".
  //   screened, and a real person left a message   → exactly like any voicemail (fail-safe 3).
  //   a robocall or a silent call that rang through → the bell already filed is retitled to say so;
  //                                                   no new bell, no email, no text.
  const judged = o.callId && o.call ? judgeCall(o.call as never, { final: o.final }) : null;
  const screened = o.call?.screened_as === 'voicemail' || o.call?.screened_as === 'blocked' || o.call?.answered_by === 'blocked';
  if (o.callId && screened && judged?.verdict !== 'person') {
    if (judged?.ready) {
      // Taken so the sweep never mails about it later; nothing is sent.
      if (await claimFn(o.callId)) await logNotice(o.callId, 'email', false, `not sent: screened (${judged.verdict})`);
    }
    console.log(`[receptionist] call ${o.callId}: screened, ${judged?.verdict ?? 'pending'} — nobody told`);
    return none;
  }
  const verdictForTitle = judged?.ready ? judged.verdict : null;
  const junk = verdictForTitle === 'robocall' || verdictForTitle === 'silent';
  const titled: CallOutcome = junk && o.call ? { ...o, call: { ...o.call, caller_verdict: verdictForTitle } } : o;
  const belled = await (deps.inApp ?? notifyInApp)(titled, junk ? { reviseOnly: true } : {});
  if (o.callId && junk) {
    if (await claimFn(o.callId)) await logNotice(o.callId, 'email', false, `not sent: ${verdictForTitle}`);
    console.log(`[receptionist] call ${o.callId}: ${verdictForTitle} — bell retitled, no email`);
    return { texted: 0, emailed: false, belled };
  }

  // ── ONE EMAIL AND ONE TEXT PER CALL ───────────────────────────────────────────────────────────
  //
  // The bell above can be revised after the fact; a sent email cannot. So the email waits for a
  // summary worth sending, and the first webhook with one CLAIMS it (`emailed_at`, a conditional
  // update) before sending. A second webhook arriving in the same second finds it taken.
  if (o.callId) {
    if (o.provisional) {
      console.log(`[receptionist] call ${o.callId}: bell only — summary is provisional; waiting for the transcript`);
      return { texted: 0, emailed: false, belled };
    }
    if (judged && !judged.ready) {
      console.log(`[receptionist] call ${o.callId}: bell only — ${judged.reason.toLowerCase()}`);
      return { texted: 0, emailed: false, belled };
    }
    if (!(await claimFn(o.callId))) {
      console.log(`[receptionist] call ${o.callId}: bell only — already emailed about this call`);
      return { texted: 0, emailed: false, belled };
    }
  }

  const send = deps.send ?? sendSMSViaTwilio;
  const text = outcomeText(o);
  let texted = 0;
  for (const to of recipientsFor(mergedFacts(o), deps.env)) {
    try {
      if (await send({ to, body: text })) texted += 1;
    } catch (err) {
      console.error('[receptionist] owner SMS threw:', err);
    }
  }
  let emailed = false;
  try {
    const facts = mergedFacts(o);
    const routing = replyRouting(facts.email, o.from);
    emailed = await (deps.email ?? emailOffice)(emailSubject(o), `${routing.note}\n\n${text}`, { replyTo: routing.replyTo });
  } catch (err) {
    console.error('[receptionist] owner email threw:', err);
  }

  if (o.callId) {
    if (emailed || texted) {
      await (deps.stamp ?? stampNotified)(o.callId);
      await logNotice(o.callId, 'email', emailed, emailed ? 'office inbox' : 'email failed');
      if (texted) await logNotice(o.callId, 'text', true, `${texted} sent`);
    } else {
      // Every channel failed: give the claim back so the sweep tries again, rather than marking a
      // call nobody heard about as dealt with.
      await releaseFn(o.callId);
    }
  }
  return { texted, emailed, belled };
}

/** "Missed call — (254) 555-0100" / "Customer voicemail — Lindsey Rusler". */
function emailSubject(o: CallOutcome): string {
  const f = mergedFacts(o);
  const who = f.name || formatUsPhone(o.from) || o.from;
  const urgent = urgentPrefix(o);
  return `${urgent ? `${urgent}: ` : ''}${headline(o, f)} — ${who}`;
}

/**
 * Claim a once-per-call notice: set the column only if it is still empty, and say whether this
 * request was the one that set it. PostgREST runs it as one UPDATE … WHERE col IS NULL, so of two
 * webhooks racing, exactly one gets the row back.
 *
 * Fails toward SENDING: if the claim itself errors, the caller is told it won. The worst case is the
 * duplicate we started with, never a customer nobody hears about.
 */
async function claim(callId: string, column: 'belled_at' | 'emailed_at'): Promise<boolean> {
  try {
    const now = new Date().toISOString();
    const patch: Record<string, string> = { [column]: now };
    if (column === 'emailed_at') patch.notified_at = now;
    const { data, error } = await supabaseAdmin.from('phone_calls').update(patch).eq('id', callId).is(column, null).select('id');
    if (error) { console.error(`[receptionist] ${column} claim failed, sending anyway:`, error); return true; }
    return (data ?? []).length > 0;
  } catch (err) {
    console.error(`[receptionist] ${column} claim threw, sending anyway:`, err);
    return true;
  }
}

const claimEmailFor = (callId: string) => claim(callId, 'emailed_at');

async function releaseEmailFor(callId: string): Promise<void> {
  try {
    await supabaseAdmin.from('phone_calls').update({ emailed_at: null, notified_at: null }).eq('id', callId);
  } catch (err) {
    console.error('[receptionist] could not release the email claim:', err);
  }
}

async function stampNotified(callId: string): Promise<void> {
  try {
    await supabaseAdmin.from('phone_calls')
      .update({ notified_at: new Date().toISOString() }).eq('id', callId);
  } catch (err) {
    console.error('[receptionist] could not stamp notified_at:', err);
  }
}

/** One line in the call's notice record — what the call page shows under "Who was told". */
async function logNotice(callId: string, channel: string, ok: boolean, detail?: string): Promise<void> {
  try {
    const { data } = await supabaseAdmin.from('phone_calls').select('notify_log').eq('id', callId).maybeSingle();
    const log = Array.isArray((data as { notify_log?: unknown } | null)?.notify_log) ? (data as { notify_log: unknown[] }).notify_log : [];
    await supabaseAdmin.from('phone_calls')
      .update({ notify_log: [...log, { at: new Date().toISOString(), channel, ok, ...(detail ? { detail } : {}) }].slice(-20) })
      .eq('id', callId);
  } catch {
    // Bookkeeping; the notice itself already went (or did not) regardless.
  }
}

/**
 * The calls that were never emailed about, because the transcript that was supposed to carry the
 * real summary never came.
 *
 * Without this, holding the provisional email is a silent way to lose a call: the bell would show
 * it and the inbox never would. Run from the receptionist-transcripts cron, which already ticks
 * every 15 minutes for the same reason — ElevenLabs writes its summary a little after the call.
 *
 * `olderThanMinutes` is the grace period: long enough that a transcript still on its way is not
 * pre-empted, short enough that a missed customer is not sitting unseen for an hour.
 */
export async function mailUnnotifiedCalls(
  opts: { olderThanMinutes?: number; notify?: typeof notifyOwners } = {},
): Promise<{ swept: number; mailed: number }> {
  const cutoff = new Date(Date.now() - (opts.olderThanMinutes ?? 20) * 60_000).toISOString();
  const notify = opts.notify ?? notifyOwners;
  try {
    const { data, error } = await supabaseAdmin
      .from('phone_calls')
      .select(CALL_COLUMNS)
      .is('emailed_at', null)
      .not('ended_at', 'is', null)
      .lt('ended_at', cutoff)
      .order('ended_at', { ascending: false })
      .limit(50);
    if (error || !data?.length) return { swept: 0, mailed: 0 };

    let mailed = 0;
    for (const row of data as unknown as PhoneCall[]) {
      // A blocked call is claimed the moment it is refused, so it never reaches here. A test call
      // is refused by notifyOwners itself. Both checks are cheap and both are worth keeping local.
      if (row.is_test) continue;
      const summary = row.analysis?.summary || row.summary || 'Called. No transcript arrived, so there is no summary — the recording is on the call page.';
      const res = await notify({
        from: row.from_number, facts: {}, summary,
        callId: row.id, answeredBy: row.answered_by, call: row, final: true,
      });
      if (res.emailed || res.texted) mailed += 1;
    }
    console.log(`[receptionist] sweep: ${data.length} calls never emailed about, ${mailed} sent`);
    return { swept: data.length, mailed };
  } catch (err) {
    console.error('[receptionist] unnotified sweep failed:', err);
    return { swept: 0, mailed: 0 };
  }
}

/**
 * The office copy of a call.
 *
 * ── IT USED TO FAIL IN COMPLETE SILENCE ───────────────────────────────────────────────────────
 *
 * A missing RESEND_API_KEY returned `false` and said nothing, and a rejected send returned `res.ok`
 * and said nothing. `notifyOwners` then reported `emailed: false` to a caller that does not look at
 * it. So the failure mode was: somebody phones, nobody is emailed, and the first anyone knows is a
 * customer asking why they were never called back.
 *
 * In development the quiet return is right — nobody wants a red line in the console for a key they
 * deliberately did not set. In production a missing key is a misconfiguration, and the log names
 * the variable so whoever reads it knows what to set rather than only that something broke.
 */
/** A plain address we can hand to Resend as reply_to: one @, no spaces, no angle brackets. */
export function replyAddress(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim();
  return /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(v) ? v : null;
}

/**
 * Where a reply to the office copy of a call should go.
 *
 * ── REPLIES USED TO VANISH ────────────────────────────────────────────────────────────────────
 *
 * The office copy went out From noreply@ with no Reply-To, so Hank pressing Reply on an Ellie
 * email answered noreply@ and the customer never heard a word. Michael Hayes's $1,050 quote
 * (2026-10-29) was lost exactly that way. Now: the caller's email when Ellie took one, so Reply
 * reaches the customer; otherwise the office inbox, never the no-reply address. The body says
 * which, so nobody assumes a reply reached a customer who left no email.
 */
export function replyRouting(customerEmail: string | null | undefined, phone?: string | null): { replyTo: string; note: string } {
  const email = replyAddress(customerEmail);
  if (email) return { replyTo: email, note: `Replying to this email goes to the caller (${email}).` };
  const call = phone ? ` Call them at ${formatUsPhone(phone)}.` : '';
  return { replyTo: EMAIL, note: `This caller gave no email address, so replying to this email does NOT reach them; it comes back to the office.${call}` };
}

export async function emailOffice(subject: string, text: string, opts: { replyTo?: string | null } = {}): Promise<boolean> {
  const key = process.env.RESEND_API_KEY;
  if (!key || key === 'your_resend_api_key') {
    if (process.env.NODE_ENV === 'production') {
      console.error('[receptionist] RESEND_API_KEY is not set — the office was NOT emailed about this call');
    }
    return false;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: `${BUSINESS_NAME} <noreply@${EMAIL.split('@')[1]}>`, to: [EMAIL], reply_to: replyAddress(opts.replyTo) ?? EMAIL, subject, text }),
  });
  if (!res.ok) {
    // The body carries Resend's reason — a blocked domain, an unverified sender — and without it
    // the log says only "it did not work", which is the least actionable thing a log can say.
    const detail = await res.text().catch(() => '');
    console.error(`[receptionist] office email rejected (${res.status}): ${detail.slice(0, 300)}`);
  }
  return res.ok;
}
