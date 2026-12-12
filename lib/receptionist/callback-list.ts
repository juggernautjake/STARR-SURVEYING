// lib/receptionist/callback-list.ts — the 7 AM "still to call back" text, and the DONE reply.
//
// The 2026-12-12 call review: about 40 quoted or "email me" callers had no follow-up anyone could
// see, including people with closing dates (a sale closing 10/26 called 10/21; a closing 11/9 called
// 10/29). Nothing reminded anyone. Hank lives on his phone, not on /admin/leads, so the list comes to
// him as a text he can tap numbers in, numbered so he can reply "DONE 2" when he has called.
//
//   buildCallbackList   pure: which leads, in what order (deadlines first, then oldest)
//   callbackListText    pure: the text itself, short enough for one or two SMS segments each
//   sendCallbackList    the cron: build, remember the numbering, text the owners
//   markDone            "DONE 2" / "DONE 1 3" from an owner's phone → those leads become `contacted`
import { SITE_URL } from '@/lib/seo/business';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendSMSViaTwilio } from '@/lib/saas/notifications/sms';
import { leadSmsRecipients } from '@/lib/leads/intake';
import { ownerPhone } from './brain';
import { formatUsPhone } from './calls';
import { milestoneForLeadStatus, recordMilestone } from '@/lib/pipeline/events';

type Client = Pick<SupabaseClient, 'from'>;

export const CALLBACK_LIST_KEY = 'receptionist_callback_list';
const MAX_ITEMS = 8;
const LOOKBACK_DAYS = 21;

export interface CallbackLead {
  id: string;
  name: string;
  phone: string | null;
  survey_type: string | null;
  property_address: string | null;
  city: string | null;
  notes: string | null;
  created_at: string;
  status: string;
}

export interface CallbackItem { id: string; line: string; deadline: string | null; ageDays: number }

/** "Deadline: closing Fri Oct 26" from the notes the call sweep wrote (./call-lead.ts). */
export function deadlineOf(notes: string | null): string | null {
  const m = (notes ?? '').match(/^Deadline:\s*(.+)$/m);
  return m ? m[1].trim().slice(0, 40) : null;
}

/** First name and last initial: enough for Hank, and safe on a lock screen. */
export function shortName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Caller';
  if (/^caller$/i.test(parts[0])) return 'Caller';
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0];
}

export function buildCallbackList(leads: CallbackLead[], now: Date = new Date()): CallbackItem[] {
  return leads
    .filter((l) => l.status === 'new')
    .map((l) => {
      const ageDays = Math.max(0, Math.floor((now.getTime() - Date.parse(l.created_at)) / 86400_000));
      const deadline = deadlineOf(l.notes);
      const what = [l.survey_type?.replace(/_/g, ' '), l.city || l.property_address?.split(',').slice(-2, -1)[0]?.trim() || l.property_address]
        .filter(Boolean).join(', ').slice(0, 60);
      const line = `${shortName(l.name)} ${l.phone ? formatUsPhone(l.phone) : '(no number)'}${what ? ` - ${what}` : ''}${deadline ? ` - DUE: ${deadline}` : ''} [${ageDays === 0 ? 'today' : `${ageDays}d`}]`;
      return { id: l.id, line, deadline, ageDays };
    })
    .sort((a, b) => (a.deadline ? 0 : 1) - (b.deadline ? 0 : 1) || b.ageDays - a.ageDays)
    .slice(0, MAX_ITEMS);
}

export function callbackListText(items: CallbackItem[], total: number, now: Date = new Date()): string {
  const day = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'short', month: 'numeric', day: 'numeric' }).format(now);
  if (!items.length) return `Starr callbacks ${day}: nobody waiting. Nice.`;
  const more = total > items.length ? `\n+${total - items.length} more at ${SITE_URL.replace(/^https?:\/\/(www\.)?/, '')}/admin/leads` : '';
  return `Starr callbacks ${day} (${total} waiting):\n${items.map((it, i) => `${i + 1}. ${it.line}`).join('\n')}${more}\nReply DONE 1 (or DONE 1 3) after you call.`;
}

async function openLeads(client: Client, now: Date): Promise<CallbackLead[]> {
  const since = new Date(now.getTime() - LOOKBACK_DAYS * 86400_000).toISOString();
  const { data } = await client.from('leads')
    .select('id, name, phone, survey_type, property_address, city, notes, created_at, status')
    .eq('status', 'new').gte('created_at', since).order('created_at', { ascending: true }).limit(200);
  return (data ?? []) as CallbackLead[];
}

export async function sendCallbackList(client: Client, opts: { now?: Date; to?: string[] } = {}): Promise<{ sent: number; emailed?: boolean; items: number; total: number }> {
  const now = opts.now ?? new Date();
  const leads = await openLeads(client, now);
  const items = buildCallbackList(leads, now);
  await client.from('app_settings').upsert(
    { key: CALLBACK_LIST_KEY, value: { at: now.toISOString(), ids: items.map((i) => i.id) }, updated_by: 'callback-list', updated_at: now.toISOString() },
    { onConflict: 'key' },
  );
  if (!items.length) return { sent: 0, emailed: false, items: 0, total: 0 };
  const to = opts.to ?? [...new Set([ownerPhone(), ...leadSmsRecipients()].filter((n): n is string => !!n))];
  const body = callbackListText(items, leads.length, now);
  let sent = 0;
  for (const n of to) if (await sendSMSViaTwilio({ to: n, body }).catch(() => false)) sent++;
  // Emailed too: a text can be missed, and from 2026-10 to 2026-12 texts were not arriving at all.
  const { emailOffice } = await import('./notify');
  const emailed = await emailOffice(`Call back today: ${items.length} of ${leads.length} open`, `${body}\n\nOpen leads: ${SITE_URL}/admin/leads`).catch(() => false);
  return { sent, emailed, items: items.length, total: leads.length };
}

/** "DONE 2", "done 1 3", "DONE 1,4" → [2], [1,3], [1,4]. Null when it is not a DONE message. */
export function parseDone(text: string): number[] | null {
  const m = text.trim().match(/^(?:done|called)\b\s*([\d,\s]*)$/i);
  if (!m) return null;
  const nums = (m[1].match(/\d+/g) ?? []).map(Number).filter((n) => n >= 1 && n <= 50);
  return nums.length ? [...new Set(nums)] : null;
}

export async function markDone(client: Client, positions: number[], by: string): Promise<string[]> {
  const { data } = await client.from('app_settings').select('value').eq('key', CALLBACK_LIST_KEY).maybeSingle();
  const ids = ((data as { value?: { ids?: string[] } } | null)?.value?.ids ?? []);
  const picked = positions.map((p) => ids[p - 1]).filter((x): x is string => !!x);
  if (!picked.length) return [];
  const stamp = `\n\nMarked contacted by text from ${by} on ${new Date().toISOString().slice(0, 10)}.`;
  const { data: rows } = await client.from('leads').select('id, name, notes, customer_id').in('id', picked);
  const milestone = milestoneForLeadStatus('contacted');
  for (const r of (rows ?? []) as Array<{ id: string; notes: string | null; customer_id: string | null }>) {
    await client.from('leads').update({ status: 'contacted', notes: `${r.notes ?? ''}${stamp}`, updated_at: new Date().toISOString() }).eq('id', r.id);
    // The same pipeline milestone the admin page records on a status change (app/api/admin/leads).
    if (milestone) await recordMilestone({ milestone, leadId: r.id, customerId: r.customer_id ?? null, actor: by, sourceTable: 'leads', sourceId: r.id }).catch(() => undefined);
  }
  return ((rows ?? []) as Array<{ name: string }>).map((r) => shortName(r.name));
}
