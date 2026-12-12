-- seeds/684_customer_texting.sql — who may be texted, and every text the firm sends (2026-12-12).
--
-- Jacob (VP), 2026-12-12: "We don't want people getting texts that shouldn't and we don't want to
-- miss people either. We need to give them the option to opt out of text messages. We can keep them
-- updated on the progress of jobs if they want it."
--
-- Until now nothing recorded a STOP, a "yes, text me updates", or what had been sent to whom — so
-- there was no way to honour the first or to avoid texting the same person twice. All customer
-- texting goes through lib/sms/customer-texts.ts, which reads and writes these two tables.
--
-- Service-role only (RLS on, no policies): phone numbers and message bodies are customer data.
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS public.sms_preferences (
  phone            text PRIMARY KEY,               -- +1XXXXXXXXXX
  opted_out        boolean NOT NULL DEFAULT false, -- replied STOP (or the office marked it): NO texts at all
  opted_out_at     timestamptz,
  opted_in_at      timestamptz,                    -- replied START after a STOP
  job_updates      boolean NOT NULL DEFAULT false, -- wants job-progress texts
  job_updates_at   timestamptz,
  job_updates_source text,                         -- 'reply-yes' | 'web-form' | 'office' | 'reply-no'
  updates_offered_at timestamptz,                  -- the one "want updates? reply YES" text
  updated_at       timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.sms_preferences IS
  'Per phone number: STOP (opted_out) blocks every text; job_updates is the opt-in for job-progress texts. See lib/sms/customer-texts.ts.';

CREATE TABLE IF NOT EXISTS public.sms_messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  direction   text NOT NULL DEFAULT 'out' CHECK (direction IN ('out', 'in')),
  phone       text NOT NULL,                       -- the customer's number, +1XXXXXXXXXX
  kind        text NOT NULL,                       -- missed-call, updates-offer, job-field-started, ..., inbound, auto-reply
  job_id      uuid,
  dedupe_key  text UNIQUE,                         -- e.g. job:<id>:job-ready — a second send is refused
  body        text NOT NULL,
  status      text NOT NULL DEFAULT 'queued',      -- queued | sending | sent | delivered | undelivered | failed | skipped | received
  skip_reason text,
  send_after  timestamptz,                         -- quiet hours: held until this time
  twilio_sid  text,
  error_code  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz
);

CREATE INDEX IF NOT EXISTS sms_messages_phone_idx ON public.sms_messages (phone, created_at DESC);
CREATE INDEX IF NOT EXISTS sms_messages_queued_idx ON public.sms_messages (send_after) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS sms_messages_sid_idx ON public.sms_messages (twilio_sid) WHERE twilio_sid IS NOT NULL;
CREATE INDEX IF NOT EXISTS sms_messages_job_idx ON public.sms_messages (job_id) WHERE job_id IS NOT NULL;

ALTER TABLE public.sms_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sms_messages ENABLE ROW LEVEL SECURITY;

-- ── THE PORTAL SPEAKS THE JOB'S REAL STAGES ──────────────────────────────────────────────────────
-- seeds/524 labelled stages the job board does not use (fieldwork_complete, drafting, review,
-- delivered, complete), while the real ones — quote, drawing, legal, delivery, completed — had no row,
-- and an unmapped stage fails closed: the portal showed customers NO progress for most of a job.
-- The text updates link to the portal, so it has to show where the job is. Same single-org guard.
DO $$
DECLARE
  n_orgs int;
  only_org uuid;
BEGIN
  SELECT count(*) INTO n_orgs FROM organizations;
  IF n_orgs <> 1 THEN
    RAISE NOTICE 'seeds/684: % organisations — skipping stage labels.', n_orgs;
    RETURN;
  END IF;
  SELECT id INTO only_org FROM organizations LIMIT 1;
  INSERT INTO portal_stage_labels (org_id, stage, customer_label, customer_note, progress_pct, is_visible) VALUES
    (only_org, 'quote',     'Getting started',       'We have your request and are putting your job together.', 5, true),
    (only_org, 'drawing',   'Field work complete',   'Measurements are in. Your survey is being drawn up in the office.', 65, true),
    (only_org, 'legal',     'In the office',         'Your drawing and descriptions are being finished and checked.', 80, true),
    (only_org, 'delivery',  'Office work complete',  'Final review is done. Your survey is being prepared for delivery.', 90, true),
    (only_org, 'completed', 'Ready',                 'Your survey is finished. Your documents and invoice are below.', 100, true)
  ON CONFLICT (org_id, stage) DO NOTHING;
END $$;
