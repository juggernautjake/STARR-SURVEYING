// lib/threads/ingest-calls.ts — turn analysed phone calls into thread touches (first wiring).
//
// The call system already records every call in `phone_calls` and runs Claude over each one
// (lib/receptionist/analysis.ts) to write a `summary` and an `analysis` jsonb. This module maps that
// existing work onto the thread model (lib/threads/model.ts + store.ts): each customer call becomes a
// thread_event, opening or reusing the right thread, and the call's own analysis seeds the thread's
// ai_state — so no new AI call is made here, we only route what the receptionist AI already produced.
//
// Idempotent: a call is attached by (source_table='phone_calls', source_id=<call id>), so the sweep is
// safe to re-run and only genuinely-new calls advance a thread or rewrite its ai_state.
//
// Pure mappers (callToThreadSeed / callToEvent / callToAiState) are tested directly; ingestCall and
// sweepCalls are tested against the in-memory fake in __tests__/threads/ingest-calls.test.ts.

import type { SupabaseClient } from '@supabase/supabase-js';

import { appendEvent, findOrCreateThread, updateThreadAiState, type EventContent, type ThreadSeed } from './store';
import type { ThreadAiState } from './model';

type Client = Pick<SupabaseClient, 'from'>;

/** The slice of `analysis` jsonb we read. Untyped at rest, so every field is optional. */
export interface CallAnalysisLike {
  summary?: string;
  caller_type?: 'customer' | 'existing_client' | 'vendor' | 'personal' | 'spam' | 'unknown';
  intent?: string;
  urgency?: 'low' | 'normal' | 'high';
  deadline?: string | null;
  action_items?: string[];
  follow_up?: string;
  questions_asked?: string[];
  contact?: { name?: string | null; phone?: string | null; email?: string | null } | null;
}

/** The columns of a `phone_calls` row this module needs. */
export interface CallRow {
  id: string;
  direction?: string | null; // inbound | outbound
  from_number?: string | null;
  callback_number?: string | null;
  caller_name?: string | null;
  kind?: string | null; // customer | personal | vendor | unknown
  summary?: string | null;
  analysis?: CallAnalysisLike | null;
  lead_id?: string | null;
  started_at?: string | null; // ISO
}

/** Calls we never open a customer thread for. */
const SKIP_TYPES = new Set(['spam', 'personal']);

const isOutbound = (call: CallRow) => (call.direction ?? 'inbound') === 'outbound';

/** The contact/links a thread for this call should carry, or null when the call should be skipped
 *  (spam/personal, or nothing to identify or route it by). Pure. */
export function callToThreadSeed(call: CallRow): ThreadSeed | null {
  const a = call.analysis ?? undefined;
  const type = a?.caller_type ?? call.kind ?? 'unknown';
  if (SKIP_TYPES.has(type)) return null;

  const phone = call.callback_number || call.from_number || a?.contact?.phone || null;
  const email = a?.contact?.email ?? null;
  const name = call.caller_name || a?.contact?.name || null;
  const leadId = call.lead_id ?? null;

  // Need at least one handle to match/reach them on, else a thread is an island we can't reconcile.
  if (!phone && !email && !leadId) return null;

  const subject = (a?.intent || call.summary || '').toString().trim().slice(0, 120) || null;
  return { phone, email, name, leadId, subject };
}

/** The thread_event for this call. Pure. */
export function callToEvent(call: CallRow): EventContent {
  return {
    channel: 'call',
    direction: isOutbound(call) ? 'out' : 'in',
    occurredAt: call.started_at ? new Date(call.started_at) : undefined,
    sourceTable: 'phone_calls',
    sourceId: call.id,
    summary: call.summary ?? call.analysis?.summary ?? null,
    actor: isOutbound(call) ? 'Hank' : 'customer',
    meta: {
      urgency: call.analysis?.urgency ?? null,
      deadline: call.analysis?.deadline ?? null,
      caller_type: call.analysis?.caller_type ?? call.kind ?? null,
    },
  };
}

/** Map the call's existing analysis onto thread ai_state (no new model call). Pure. */
export function callToAiState(call: CallRow): ThreadAiState {
  const a = call.analysis ?? undefined;
  return {
    summary: call.summary ?? a?.summary ?? undefined,
    urgency: a?.urgency === 'high' ? 'high' : a?.urgency === 'low' ? 'low' : 'normal',
    next_action: a?.follow_up || a?.action_items?.[0] || undefined,
    open_questions: a?.questions_asked?.length ? a.questions_asked.slice(0, 8) : undefined,
  };
}

/** Attach one call to its thread. Returns null when the call is skipped. Idempotent per call. */
export async function ingestCall(
  client: Client,
  call: CallRow,
  now: Date = new Date(),
): Promise<{ threadId: string; created: boolean; inserted: boolean } | null> {
  const seed = callToThreadSeed(call);
  if (!seed) return null;

  const at = call.started_at ? new Date(call.started_at) : now;
  const { id, created } = await findOrCreateThread(client, seed, at);
  const { inserted } = await appendEvent(client, id, callToEvent(call), now);
  // Only a genuinely-new touch updates the AI view, so a re-sweep never rewrites it.
  if (inserted) await updateThreadAiState(client, id, callToAiState(call), now);
  return { threadId: id, created, inserted };
}

/** Sweep recent analysed calls into threads. Safe to re-run (idempotent per call). */
export async function sweepCalls(
  client: Client,
  opts: { now?: Date; lookbackDays?: number; limit?: number } = {},
): Promise<{ scanned: number; threaded: number; created: number }> {
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - (opts.lookbackDays ?? 30) * 86400_000).toISOString();
  const { data } = await client
    .from('phone_calls')
    .select('id, direction, from_number, callback_number, caller_name, kind, summary, analysis, lead_id, started_at')
    .not('summary', 'is', null)
    .gte('started_at', since)
    .order('started_at', { ascending: true })
    .limit(opts.limit ?? 500);

  const calls = (data ?? []) as CallRow[];
  let threaded = 0;
  let created = 0;
  for (const call of calls) {
    const r = await ingestCall(client, call, now);
    if (r) {
      threaded += 1;
      if (r.created) created += 1;
    }
  }
  return { scanned: calls.length, threaded, created };
}
