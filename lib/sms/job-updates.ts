// lib/sms/job-updates.ts — job-progress texts for customers who asked for them (2026-12-12).
//
// Jacob (VP): "we can inform them when the field work has started, concluded, when the office work
// is done for their job, and when it is ready for them and where to go to find their invoice."
//
// The moments come from the job board's stage moves (POST /api/admin/jobs/stages) — the only place a
// job's progress is recorded on the server — plus a deliverable being issued:
//
//   stage → fieldwork    "our crew is starting field work"
//   stage → drawing      "field work is done, being drawn up in the office"
//   stage → delivery     "office work is done, in final review"
//   stage → completed    "your survey is ready" + the portal link (documents, invoice, Pay now)
//   deliverable issued   same "ready" text (whichever happens first; the other is a duplicate)
//
// Consent: nobody gets these without saying yes. The first time a job makes real progress, its
// customer gets ONE offer ("reply YES"); the website form's text-consent box and the office can also
// turn it on. Every rule lives in lib/sms/customer-texts.ts.

import type { SupabaseClient } from '@supabase/supabase-js';
import { mintProposalToken } from '@/lib/proposals/proposals';
import { getPreference, jobPlace, jobUpdateText, portalLink, sendCustomerText, toE164, updatesOfferText, type SendResult, type TextKind } from './customer-texts';

type Client = Pick<SupabaseClient, 'from'>;

export const STAGE_TEXT: Record<string, TextKind> = {
  fieldwork: 'job-field-started',
  drawing: 'job-field-done',
  delivery: 'job-office-done',
  completed: 'job-ready',
};

/** Stages that mean the job is really under way: the moment to offer updates. */
const UNDER_WAY = new Set(['research', 'fieldwork', 'drawing', 'legal', 'delivery', 'accepted']);

export interface JobForText {
  id: string;
  name: string | null;
  address: string | null;
  city: string | null;
  stage: string | null;
  client_name: string | null;
  client_phone: string | null;
  customer_id: string | null;
  origin_lead_id: string | null;
  org_id: string | null;
}

export async function loadJob(client: Client, jobId: string): Promise<JobForText | null> {
  const { data } = await client.from('jobs').select('id, name, address, city, stage, client_name, client_phone, customer_id, origin_lead_id, org_id').eq('id', jobId).maybeSingle();
  return (data as JobForText | null) ?? null;
}

/** The customer's number: the job's own, else the customer record's, else the lead that started it. */
export async function jobPhone(client: Client, job: JobForText): Promise<string | null> {
  const own = toE164(job.client_phone);
  if (own) return own;
  if (job.customer_id) {
    const { data } = await client.from('customers').select('primary_phone').eq('id', job.customer_id).maybeSingle();
    const p = toE164((data as { primary_phone?: string } | null)?.primary_phone);
    if (p) return p;
  }
  if (job.origin_lead_id) {
    const { data } = await client.from('leads').select('phone').eq('id', job.origin_lead_id).maybeSingle();
    const p = toE164((data as { phone?: string } | null)?.phone);
    if (p) return p;
  }
  return null;
}

/** A live portal link for the job, reusing one already issued. */
export async function portalLinkFor(client: Client, job: JobForText): Promise<string | null> {
  try {
    const nowIso = new Date().toISOString();
    const { data } = await client.from('customer_portal_access').select('token, expires_at').eq('job_id', job.id).is('revoked_at', null).order('created_at', { ascending: false }).limit(5);
    const live = ((data as Array<{ token: string; expires_at: string | null }> | null) ?? []).find((g) => !g.expires_at || g.expires_at > nowIso);
    if (live) return portalLink(live.token);
    const token = mintProposalToken();
    const { error } = await client.from('customer_portal_access').insert({
      job_id: job.id, customer_id: job.customer_id, org_id: job.org_id, token,
      issued_to_name: job.client_name, created_by: 'job-update-texts',
    });
    return error ? null : portalLink(token);
  } catch {
    return null;
  }
}

/** Called after a job's stage changes. Never throws; returns what happened for the log. */
export async function jobStageTexts(client: Client, jobId: string, stage: string, now = new Date()): Promise<SendResult[]> {
  const results: SendResult[] = [];
  try {
    const job = await loadJob(client, jobId);
    if (!job) return results;
    const phone = await jobPhone(client, job);
    if (!phone) return results;
    const pref = await getPreference(client, phone);
    if (pref?.opted_out) return results;
    const place = jobPlace(job);

    // First real progress and they have never been asked: ask, once.
    if (!pref?.job_updates && !pref?.updates_offered_at && (UNDER_WAY.has(stage) || STAGE_TEXT[stage])) {
      results.push(await sendCustomerText(client, { phone, kind: 'updates-offer', body: updatesOfferText(place), jobId }, now));
      return results;
    }
    const kind = STAGE_TEXT[stage];
    if (!kind || !pref?.job_updates) return results;
    const link = await portalLinkFor(client, job);
    results.push(await sendCustomerText(client, { phone, kind, body: jobUpdateText(kind, place, link), jobId, dedupeKey: `job:${jobId}:${kind}` }, now));
  } catch (err) {
    console.error('[job-updates] stage texts failed:', err);
  }
  return results;
}

/** A deliverable was issued: the "ready" text, unless the stage move already sent it. */
export async function jobReadyText(client: Client, jobId: string, now = new Date()): Promise<SendResult[]> {
  return jobStageTexts(client, jobId, 'completed', now);
}
