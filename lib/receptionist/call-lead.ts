// lib/receptionist/call-lead.ts — every phone enquiry becomes a lead, without anyone pressing a button.
//
// The 2026-12-12 call review: about 87 distinct job leads reached the business line between Sep 12
// and Dec 11, and THREE of them were in the leads table. Hank answers most calls himself and the
// "Make a lead" button on /admin/calls was only ever pressed by hand, so a quoted caller who never
// called back simply vanished — about 40 of them, several with closing dates.
//
// The analysis (./analysis.ts) already reads every call and says whether it is a customer with a
// job (`caller_type`, `suggested_project`). This turns that into a lead on the 15-minute sweep
// (app/api/cron/receptionist-transcripts), for EVERY path a call can take — Hank, Ellie, voicemail.
//
// Rules:
//   * Only `customer` calls with a job in them. Existing clients asking about their survey are not
//     new enquiries; they are linked to their lead if one exists, never given a new one.
//   * One lead per caller per 30 days. A second call from the same number is attached to the lead
//     it already has (and noted on it), not turned into a duplicate.
//   * Nobody is texted or belled: the owners already heard about the call itself. The lead is for
//     the follow-up list (./callback-list.ts), not another alert.
//   * Test calls never become leads.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Attribution } from '@/lib/leads/attribution';
import { insertLeadFromForm, type LeadIntakeInput } from '@/lib/leads/intake';
import { CALL_COLUMNS, formatUsPhone, updateCall, type PhoneCall } from './calls';
import { TAP_COLUMNS, tapAttribution, type TapRow } from './call-source';
import { digitsOf } from './known-caller';

type Client = Pick<SupabaseClient, 'from'>;

/** Pure: the lead a call describes. Shared with the "Make a lead" button (app/api/admin/calls/[id]/lead). */
export function leadInputFromCall(call: PhoneCall, attribution: Attribution | null = null): LeadIntakeInput {
  const a = call.analysis;
  const sp = a?.suggested_project ?? null;
  const c = a?.contact ?? null;
  const name = call.caller_name || c?.name || `Caller ${formatUsPhone(call.from_number)}`;
  return {
    name,
    email: call.caller_email || c?.email || '',
    phone: call.callback_number || c?.phone || call.from_number,
    propertyAddress: call.property_address || sp?.address || c?.address || undefined,
    serviceType: call.service || sp?.service || c?.service || undefined,
    estimatedAcreage: typeof call.acres === 'number' ? call.acres : typeof c?.acres === 'number' ? c.acres : undefined,
    projectDetails: [
      a?.summary || call.summary,
      a?.deadline ? `Deadline: ${a.deadline}` : '',
      call.details,
      sp?.notes,
      a?.action_items?.length ? `Action items: ${a.action_items.join('; ')}` : '',
      `From a phone call on ${call.started_at.slice(0, 10)} (${call.answered_by === 'owner' ? 'Hank answered' : call.answered_by === 'ai' ? 'Ellie answered' : call.answered_by ?? 'unknown'}). Call record: /admin/calls/${call.id}`,
    ].filter(Boolean).join('\n'),
    referenceNumber: `PH-${call.started_at.slice(0, 10).replace(/-/g, '')}-${call.from_number.slice(-4)}`,
    source: 'Phone (call record)',
    howHeard: 'Phone call',
    isRush: a?.urgency === 'high',
    attribution,
  };
}

export async function attributionForTap(client: Client, tapId: string | null | undefined): Promise<Attribution | null> {
  if (!tapId) return null;
  const { data } = await client.from('phone_taps').select(TAP_COLUMNS).eq('id', tapId).maybeSingle();
  return tapAttribution((data as TapRow | null) ?? null) as Attribution | null;
}

/** Pure: does this call describe a NEW job enquiry? */
export function isNewEnquiry(call: Pick<PhoneCall, 'is_test' | 'analysis' | 'lead_id' | 'service'>): boolean {
  if (call.is_test || call.lead_id || !call.analysis) return false;
  const a = call.analysis;
  if (a.caller_type !== 'customer') return false;
  return !!(a.suggested_project || a.contact?.service || call.service);
}

/** Pure: an existing client's call that should be attached to their lead if they have one. */
export function isExistingClientCall(call: Pick<PhoneCall, 'is_test' | 'analysis' | 'lead_id'>): boolean {
  return !call.is_test && !call.lead_id && call.analysis?.caller_type === 'existing_client';
}

/** The caller's open lead from the last 30 days, matched on the last 7 digits of either number. */
async function recentLeadFor(client: Client, call: PhoneCall): Promise<{ id: string; notes: string | null } | null> {
  const numbers = [call.from_number, call.callback_number, call.analysis?.contact?.phone].map(digitsOf).filter((d) => d.length === 10);
  if (!numbers.length) return null;
  const since = new Date(Date.parse(call.started_at) - 30 * 86400_000).toISOString();
  for (const d of [...new Set(numbers)]) {
    const { data } = await client.from('leads').select('id, notes, created_at').ilike('phone', `%${d.slice(-7)}%`).gte('created_at', since).order('created_at', { ascending: false }).limit(1);
    const row = (data as Array<{ id: string; notes: string | null }> | null)?.[0];
    if (row) return row;
  }
  return null;
}

export interface AutoLeadResult { created: number; linked: number; skipped: number; errors: string[] }

/** The sweep. Looks at finished, analysed calls from the last `days` days that have no lead yet. */
export async function autoLeadCalls(client: Client, opts: { days?: number; limit?: number; now?: Date } = {}): Promise<AutoLeadResult> {
  const out: AutoLeadResult = { created: 0, linked: 0, skipped: 0, errors: [] };
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - (opts.days ?? 14) * 86400_000).toISOString();
  // Ten minutes after it ended: the analysis and the transcript have had time to land.
  const settledBefore = new Date(now.getTime() - 10 * 60_000).toISOString();
  try {
    const { data, error } = await client.from('phone_calls').select(CALL_COLUMNS)
      .gte('started_at', since).lte('started_at', settledBefore)
      .is('lead_id', null).not('analysis', 'is', null)
      .or('is_test.is.null,is_test.eq.false')
      .order('started_at', { ascending: true }).limit(opts.limit ?? 100);
    if (error) { out.errors.push(error.message); return out; }
    for (const call of (data ?? []) as unknown as PhoneCall[]) {
      try {
        const enquiry = isNewEnquiry(call);
        const existingClient = isExistingClientCall(call);
        if (!enquiry && !existingClient) { out.skipped++; continue; }
        const lead = await recentLeadFor(client, call);
        if (lead) {
          const note = `\n\nCalled again ${call.started_at.slice(0, 10)}: ${call.analysis?.summary ?? call.summary ?? ''} (/admin/calls/${call.id})`;
          await client.from('leads').update({ notes: `${lead.notes ?? ''}${note}`.slice(0, 20000), updated_at: new Date().toISOString() }).eq('id', lead.id);
          await updateCall(client, call.call_sid, { lead_id: lead.id });
          out.linked++;
          continue;
        }
        if (!enquiry) { out.skipped++; continue; }
        const created = await insertLeadFromForm(client, leadInputFromCall(call, await attributionForTap(client, call.tap_id)));
        if (!created) { out.errors.push(`call ${call.id}: lead insert failed`); continue; }
        await updateCall(client, call.call_sid, { lead_id: created.id });
        out.created++;
      } catch (err) {
        out.errors.push(`call ${call.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } catch (err) {
    out.errors.push(err instanceof Error ? err.message : String(err));
  }
  return out;
}
