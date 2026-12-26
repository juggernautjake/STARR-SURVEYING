-- seeds/687_threads.sql — the unified cross-channel "thread" (issue) model (2026-12-26).
--
-- Jacob (VP): "AI is managing all emails, texts, and calls to record the information, remind us of
-- what is going on... every time we submit a response the AI will review our response and fully
-- overview what issues are open and update everything."
--
-- Today each channel is its own island: a call is a `phone_calls` row, an email reply is a
-- `lead_replies` row, a text is a `sms_messages` row, a task is an `assignments` row. Nothing says
-- "this customer has one open question, here is every touch on it, and here is where it stands." That
-- object is a THREAD. Every call/email/text/note attaches to a thread as a `thread_events` row, and
-- the thread carries an AI-maintained state (summary, open questions, next action, who we're waiting
-- on). This is the backbone the AI office-manager hangs off; see
-- docs/product/ai-office-manager-roadmap.md (Phase 2).
--
-- This seed is DATA ONLY — the tables and their guards. No app route reads or writes them yet
-- (pre-wiring); the pure matching/state logic lives in lib/threads/model.ts, the wiring comes later.
--
-- Scoping: both tables carry org_id (default = the Starr org) and are enrolled in ORG_SCOPED_TABLES,
-- so a second firm never sees another firm's threads. The server (service role) is the only writer,
-- like owner_checkins; RLS is on with no policies and anon/authenticated get nothing.
--
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS public.threads (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001'::uuid,

  -- Who the thread is with. All nullable: a brand-new inbound may not resolve to a customer yet.
  customer_id    uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  lead_id        uuid REFERENCES public.leads(id)     ON DELETE SET NULL,
  job_id         uuid REFERENCES public.jobs(id)      ON DELETE SET NULL,

  -- The handles we match incoming calls/texts/emails on when there is no id yet.
  primary_phone  text,                                    -- E.164, matches calls + SMS
  primary_email  text,                                    -- lower-cased, matches email
  contact_name   text,

  subject        text,                                    -- short human/AI title for the issue
  status         text NOT NULL DEFAULT 'open',            -- open | waiting | resolved | snoozed
  waiting_on     text,                                    -- 'us' | 'customer' | free text
  snooze_until   timestamptz,

  -- The AI-maintained state. { summary, open_questions:[], next_action, urgency, last_reviewed_at }.
  ai_state       jsonb NOT NULL DEFAULT '{}'::jsonb,

  last_event_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.thread_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001'::uuid,
  thread_id     uuid NOT NULL REFERENCES public.threads(id) ON DELETE CASCADE,

  channel       text NOT NULL,                            -- call | email | sms | note | system
  direction     text,                                     -- in | out | null (note/system)
  occurred_at   timestamptz NOT NULL DEFAULT now(),

  -- Backlink to the authoritative row in its own channel table, so the thread never duplicates data.
  source_table  text,                                     -- phone_calls | lead_replies | sms_messages | ...
  source_id     text,                                     -- that row's id (text: ids vary by table)

  summary       text,                                     -- short (AI or human) line for the timeline
  body          text,                                     -- raw text / snippet
  actor         text,                                     -- who: customer | 'Hank' | 'ai' | 'system'
  meta          jsonb NOT NULL DEFAULT '{}'::jsonb,

  created_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.threads IS
  'One open issue/conversation with a customer, channel-agnostic. ai_state holds the AI summary/open questions/next action. See docs/product/ai-office-manager-roadmap.md.';
COMMENT ON TABLE public.thread_events IS
  'One touch on a thread (call/email/sms/note/action). Backlinks to the source row via (source_table, source_id); never duplicates channel data.';

-- Reads: open threads for a firm; match an inbound by phone/email; a thread's timeline.
CREATE INDEX IF NOT EXISTS threads_org_status_idx       ON public.threads (org_id, status);
CREATE INDEX IF NOT EXISTS threads_primary_phone_idx    ON public.threads (primary_phone) WHERE primary_phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS threads_primary_email_idx    ON public.threads (primary_email) WHERE primary_email IS NOT NULL;
CREATE INDEX IF NOT EXISTS threads_customer_idx         ON public.threads (customer_id)   WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS thread_events_thread_idx     ON public.thread_events (thread_id, occurred_at);

-- Idempotency: the same source row is attached to a thread at most once (so a cron that re-sweeps
-- phone_calls does not append the same call twice).
CREATE UNIQUE INDEX IF NOT EXISTS thread_events_source_unique_idx
  ON public.thread_events (source_table, source_id)
  WHERE source_table IS NOT NULL AND source_id IS NOT NULL;

ALTER TABLE public.threads       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.thread_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.threads       FROM anon, authenticated;
REVOKE ALL ON public.thread_events FROM anon, authenticated;
