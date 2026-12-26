// lib/threads/store.ts — the thin Supabase read/write for threads, on top of the pure model.
//
// The rules (who a touch belongs to, how a thread's status moves) live in ./model.ts and are tested
// there. This file is only the I/O: load the candidate threads, delegate the decision to the pure
// matcher, insert/append rows, and advance the thread by the pure reducer. Like lib/receptionist/
// callback-list.ts, every function takes the Supabase client as an argument (so tests pass a fake and
// cron/webhooks pass `supabaseAdmin`), and no route calls any of this yet — wiring comes next.
//
// org_id is handled the way the rest of the app handles it: a scoped session stamps/filters through
// `supabaseAdmin` (lib/saas/org-scope.ts); a system context (cron/webhook) has no scope, so new rows
// take the table DEFAULT (the Starr org). Nothing here sets org_id by hand.
//
// Tested in __tests__/threads/store.test.ts.

import type { SupabaseClient } from '@supabase/supabase-js';

import {
  matchThread,
  mergeAiState,
  nextThreadState,
  normalizeEmail,
  normalizePhone,
  type Thread,
  type ThreadAiState,
  type ThreadChannel,
  type ThreadDirection,
  type ThreadMatchInput,
  type ThreadStatus,
} from './model';

type Client = Pick<SupabaseClient, 'from'>;

const THREADS = 'threads';
const EVENTS = 'thread_events';
const THREAD_COLS =
  'id, customer_id, lead_id, job_id, primary_phone, primary_email, contact_name, subject, status, waiting_on, ai_state, last_event_at';

/** What a new thread is opened with. All optional except that something should identify the contact. */
export interface ThreadSeed {
  customerId?: string | null;
  leadId?: string | null;
  jobId?: string | null;
  phone?: string | null;
  email?: string | null;
  name?: string | null;
  subject?: string | null;
}

/** One touch to record on a thread. */
export interface EventContent {
  channel: ThreadChannel;
  direction?: ThreadDirection | null;
  occurredAt?: Date;
  /** Backlink to the row in its own channel table; (sourceTable, sourceId) is the idempotency key. */
  sourceTable?: string | null;
  sourceId?: string | null;
  summary?: string | null;
  body?: string | null;
  actor?: string | null;
  meta?: Record<string, unknown>;
}

/** The live threads an inbound is matched against (open + waiting), most-recent first. */
export async function loadOpenThreads(
  client: Client,
  opts: { statuses?: ThreadStatus[]; limit?: number } = {},
): Promise<Thread[]> {
  const statuses = opts.statuses ?? ['open', 'waiting'];
  const { data } = await client
    .from(THREADS)
    .select(THREAD_COLS)
    .in('status', statuses)
    .order('last_event_at', { ascending: false, nullsFirst: false })
    .limit(opts.limit ?? 500);
  return (data ?? []) as Thread[];
}

/** Assemble the candidate set an inbound could belong to, then let the pure matcher decide.
 *
 *  An explicit job/lead id can reopen a thread of ANY status, so those are fetched without a status
 *  filter; phone/email only ever reuse a live thread, so those are filtered to open/waiting. The pure
 *  `matchThread` applies the priority and the never-merge-on-name rule over the combined set. */
export async function findThreadId(client: Client, input: ThreadMatchInput): Promise<string | null> {
  const seen = new Set<string>();
  const candidates: Thread[] = [];
  const add = (rows: unknown) => {
    for (const r of (rows as Thread[]) ?? []) {
      if (r && !seen.has(r.id)) {
        seen.add(r.id);
        candidates.push(r);
      }
    }
  };

  if (input.jobId) {
    const { data } = await client.from(THREADS).select(THREAD_COLS).eq('job_id', input.jobId);
    add(data);
  }
  if (input.leadId) {
    const { data } = await client.from(THREADS).select(THREAD_COLS).eq('lead_id', input.leadId);
    add(data);
  }
  const phone = normalizePhone(input.phone);
  if (phone) {
    const { data } = await client
      .from(THREADS)
      .select(THREAD_COLS)
      .eq('primary_phone', phone)
      .in('status', ['open', 'waiting']);
    add(data);
  }
  const email = normalizeEmail(input.email);
  if (email) {
    const { data } = await client
      .from(THREADS)
      .select(THREAD_COLS)
      .eq('primary_email', email)
      .in('status', ['open', 'waiting']);
    add(data);
  }

  return matchThread(candidates, input);
}

/** Return the thread an inbound belongs to, opening one if nothing matches. */
export async function findOrCreateThread(
  client: Client,
  seed: ThreadSeed,
  now: Date = new Date(),
): Promise<{ id: string; created: boolean }> {
  const matchId = await findThreadId(client, {
    jobId: seed.jobId,
    leadId: seed.leadId,
    phone: seed.phone,
    email: seed.email,
    name: seed.name,
  });
  if (matchId) return { id: matchId, created: false };

  const row = {
    customer_id: seed.customerId ?? null,
    lead_id: seed.leadId ?? null,
    job_id: seed.jobId ?? null,
    primary_phone: normalizePhone(seed.phone),
    primary_email: normalizeEmail(seed.email),
    contact_name: seed.name ?? null,
    subject: seed.subject ?? null,
    status: 'open' as ThreadStatus,
    last_event_at: now.toISOString(),
  };
  const { data, error } = await client.from(THREADS).insert(row).select('id').single();
  if (error || !data) throw new Error(`thread insert failed: ${error?.message ?? 'no row returned'}`);
  return { id: (data as { id: string }).id, created: true };
}

/** Attach a touch to a thread and advance the thread's state.
 *
 *  Idempotent on (sourceTable, sourceId): the unique partial index backs it, so a re-sweep that tries
 *  to attach the same call/email/text a second time is caught (Postgres 23505), the duplicate is
 *  dropped, and the thread's state is NOT advanced again. */
export async function appendEvent(
  client: Client,
  threadId: string,
  ev: EventContent,
  now: Date = new Date(),
): Promise<{ inserted: boolean }> {
  const occurred = ev.occurredAt ?? now;
  const insert = {
    thread_id: threadId,
    channel: ev.channel,
    direction: ev.direction ?? null,
    occurred_at: occurred.toISOString(),
    source_table: ev.sourceTable ?? null,
    source_id: ev.sourceId ?? null,
    summary: ev.summary ?? null,
    body: ev.body ?? null,
    actor: ev.actor ?? null,
    meta: ev.meta ?? {},
  };

  const { error } = await client.from(EVENTS).insert(insert);
  if (error) {
    // 23505 = unique_violation: this source row is already attached. Drop it, leave state untouched.
    if ((error as { code?: string }).code === '23505') return { inserted: false };
    throw new Error(`thread_event insert failed: ${error.message}`);
  }

  const { data: t } = await client
    .from(THREADS)
    .select('id, status, last_event_at')
    .eq('id', threadId)
    .maybeSingle();
  if (t) {
    const patch = nextThreadState(
      t as Thread,
      { channel: ev.channel, direction: ev.direction ?? undefined, occurredAt: occurred },
      now,
    );
    await client
      .from(THREADS)
      .update({ ...patch, updated_at: now.toISOString() })
      .eq('id', threadId);
  }
  return { inserted: true };
}

/** Merge an AI review into a thread's ai_state (read-modify-write through the pure merge). */
export async function updateThreadAiState(
  client: Client,
  threadId: string,
  patch: ThreadAiState,
  now: Date = new Date(),
): Promise<void> {
  const { data } = await client.from(THREADS).select('ai_state').eq('id', threadId).maybeSingle();
  const merged = mergeAiState((data as { ai_state?: ThreadAiState } | null)?.ai_state ?? null, patch, now);
  await client
    .from(THREADS)
    .update({ ai_state: merged, updated_at: now.toISOString() })
    .eq('id', threadId);
}

/** Set a thread's status (resolve / snooze / reopen) — a human or the UI decides this, not the AI. */
export async function setThreadStatus(
  client: Client,
  threadId: string,
  status: ThreadStatus,
  opts: { waitingOn?: string | null; snoozeUntil?: Date | null } = {},
  now: Date = new Date(),
): Promise<void> {
  const patch: Record<string, unknown> = { status, updated_at: now.toISOString() };
  if (opts.waitingOn !== undefined) patch.waiting_on = opts.waitingOn;
  if (opts.snoozeUntil !== undefined) patch.snooze_until = opts.snoozeUntil ? opts.snoozeUntil.toISOString() : null;
  await client.from(THREADS).update(patch).eq('id', threadId);
}
