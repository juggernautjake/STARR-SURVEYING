// lib/threads/model.ts — the pure logic of the unified thread (issue) model (2026-12-26).
//
// A THREAD is one open issue/conversation with a customer; every call, email, text, note and action
// is a thread_event attached to it. The schema is seeds/687_threads.sql; the design is
// docs/product/ai-office-manager-roadmap.md (Phase 2). This module is the PURE part: the rules for
// matching an inbound touch to the right thread, and for moving a thread's status/waiting-on as events
// land. No I/O, no Supabase, no Node built-ins — so it is cheap to test and the store layer (and the
// AI) can be wired on top later without changing any of these rules.
//
// Tested in __tests__/threads/model.test.ts.

export const THREAD_STATUSES = ['open', 'waiting', 'resolved', 'snoozed'] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export const THREAD_CHANNELS = ['call', 'email', 'sms', 'note', 'system'] as const;
export type ThreadChannel = (typeof THREAD_CHANNELS)[number];

export type ThreadDirection = 'in' | 'out';

/** The AI-maintained view of a thread. Deliberately small and all-optional: it is advisory, and a
 *  thread is valid before the AI has ever looked at it. */
export interface ThreadAiState {
  summary?: string;
  open_questions?: string[];
  next_action?: string;
  urgency?: 'low' | 'normal' | 'high';
  last_reviewed_at?: string; // ISO
}

export interface Thread {
  id: string;
  customer_id?: string | null;
  lead_id?: string | null;
  job_id?: string | null;
  primary_phone?: string | null;
  primary_email?: string | null;
  contact_name?: string | null;
  subject?: string | null;
  status: ThreadStatus;
  waiting_on?: string | null;
  ai_state?: ThreadAiState | null;
  last_event_at?: string | null; // ISO
}

/** What we know about an inbound (or outbound) touch, before it is a row. */
export interface ThreadMatchInput {
  jobId?: string | null;
  leadId?: string | null;
  phone?: string | null;
  email?: string | null;
  name?: string | null;
}

export interface ThreadEventInput {
  channel: ThreadChannel;
  direction?: ThreadDirection | null;
  occurredAt?: Date;
  actor?: string | null;
}

// ── NORMALISERS ──────────────────────────────────────────────────────────────────────────────────

/** US number → E.164, or null. Mirrors lib/sms/customer-texts.ts `toE164`; kept here so this module
 *  stays dependency-free. If one changes, change both (they encode the same rule). */
export function normalizePhone(raw: string | null | undefined): string | null {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 10 && /^[2-9]/.test(d)) return `+1${d}`;
  if (d.length === 11 && d.startsWith('1') && /^[2-9]/.test(d.slice(1))) return `+${d}`;
  return null;
}

/** Lower-cased, trimmed email, or null when it is not an address. */
export function normalizeEmail(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

// ── MATCHING ─────────────────────────────────────────────────────────────────────────────────────

/** Pick the OPEN thread an inbound touch belongs to, or null to open a new one.
 *
 *  Priority, strongest first: same job → same lead → same phone → same email. A name on its own is
 *  NEVER enough to merge — two different people share a name, and a wrong merge hides one customer's
 *  issue inside another's. Resolved/snoozed threads are not reused by phone/email (a new call about a
 *  closed job is a new issue); an explicit job/lead id still reopens its thread.
 *
 *  Among equally-strong matches the most recently active thread wins. */
export function matchThread(openThreads: readonly Thread[], input: ThreadMatchInput): string | null {
  const phone = normalizePhone(input.phone);
  const email = normalizeEmail(input.email);

  const byRecency = (a: Thread, b: Thread) =>
    (Date.parse(b.last_event_at ?? '') || 0) - (Date.parse(a.last_event_at ?? '') || 0);

  const firstMatch = (pred: (t: Thread) => boolean): string | null => {
    const hits = openThreads.filter(pred).sort(byRecency);
    return hits.length ? hits[0].id : null;
  };

  // Explicit ids reopen their thread whatever its status.
  if (input.jobId) {
    const m = firstMatch((t) => t.job_id === input.jobId);
    if (m) return m;
  }
  if (input.leadId) {
    const m = firstMatch((t) => t.lead_id === input.leadId);
    if (m) return m;
  }
  // Handle matches only reuse a thread that is still live (open/waiting).
  const live = (t: Thread) => t.status === 'open' || t.status === 'waiting';
  if (phone) {
    const m = firstMatch((t) => live(t) && normalizePhone(t.primary_phone) === phone);
    if (m) return m;
  }
  if (email) {
    const m = firstMatch((t) => live(t) && normalizeEmail(t.primary_email) === email);
    if (m) return m;
  }
  return null;
}

// ── STATE TRANSITIONS ────────────────────────────────────────────────────────────────────────────

/** The fields to write on a thread when an event lands. Pure: returns a patch, never mutates.
 *
 *  Rules:
 *   · last_event_at advances to the latest touch (never goes backwards).
 *   · an inbound touch (from the customer) reopens a waiting/snoozed/resolved thread — they came back,
 *     the issue is live again — and sets waiting_on = 'us' (the ball is ours).
 *   · an outbound touch (from us) sets waiting_on = 'customer' but does NOT by itself resolve the
 *     thread; closing is a human decision (draft-only autonomy).
 *   · notes / system events touch only last_event_at. */
export function nextThreadState(thread: Thread, event: ThreadEventInput, now: Date = new Date()): Partial<Thread> {
  const at = event.occurredAt ?? now;
  const prevAt = Date.parse(thread.last_event_at ?? '') || 0;
  const patch: Partial<Thread> = {
    last_event_at: new Date(Math.max(prevAt, at.getTime())).toISOString(),
  };

  if (event.direction === 'in') {
    if (thread.status !== 'open') patch.status = 'open';
    patch.waiting_on = 'us';
  } else if (event.direction === 'out') {
    patch.waiting_on = 'customer';
  }
  return patch;
}

/** Merge an AI review into a thread's ai_state, stamping when it was reviewed. Pure. */
export function mergeAiState(prev: ThreadAiState | null | undefined, patch: ThreadAiState, now: Date = new Date()): ThreadAiState {
  return { ...(prev ?? {}), ...patch, last_reviewed_at: now.toISOString() };
}
