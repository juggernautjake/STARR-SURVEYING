-- seeds/685_post_payment_delivery.sql — "the customer paid; now what?"
--
-- Plan: docs/planning/in-progress/POST_PAYMENT_DELIVERY_2026-12-20.md (slice 2).
-- Owner, via Jacob, 2026-12-20: once a customer pays, either they get their sealed files, or the
-- office is prompted to file with the county / mail / deliver — decided PER SERVICE TYPE.
--
-- Three things live here:
--   1. jobs.delivery_mode   — a per-job override of the by-service-type default.
--   2. post_payment_tasks   — the office's "now that it is paid, do this" list (file / record / mail).
--   3. job_post_payment     — one row per job: the idempotency + audit record of what the payment fired.
--
-- The decision logic is NOT here — it is in lib/payments/post-payment.ts (pure, tested), so the
-- Stripe webhook and the office "Mark cleared" path give the same answer. Idempotent.

BEGIN;

-- ── 1. Per-job override ──────────────────────────────────────────────────────────────────────────
-- NULL (the default) means "use defaultDeliveryMode(survey_type)". A value overrides it for this one
-- job. Nullable so every existing row keeps loading.
ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS delivery_mode TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_delivery_mode_check') THEN
    ALTER TABLE public.jobs
      ADD CONSTRAINT jobs_delivery_mode_check
      CHECK (delivery_mode IS NULL OR delivery_mode IN ('release', 'office_action', 'both'));
  END IF;
END $$;

COMMENT ON COLUMN public.jobs.delivery_mode IS
  'Per-job override of the post-payment behaviour. NULL = use the by-service-type default '
  '(lib/payments/post-payment.ts defaultDeliveryMode). release = the customer downloads the sealed '
  'file; office_action = we file/record/mail; both = both. Set by the office on the job page.';

-- ── 2. The office action list ────────────────────────────────────────────────────────────────────
-- One row per thing a person must do after payment. `reference` is the proof — the county filing
-- number, the recording number, the tracking number — so a done task can be audited later.
CREATE TABLE IF NOT EXISTS public.post_payment_tasks (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid REFERENCES organizations(id),
  job_id     uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,

  -- Matches PostPaymentTaskType in lib/payments/post-payment.ts.
  type       text NOT NULL CHECK (type IN (
               'file_with_county', 'record_document', 'mail_hard_copies',
               'deliver_in_person', 'release_files')),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),

  reference  text,                 -- county filing # / recording # / tracking # — the proof.
  note       text,
  done_by    text,
  done_at    timestamptz,

  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_post_payment_tasks_job ON public.post_payment_tasks (job_id);
-- The office queue: every still-to-do task, newest job first. Partial index keeps it small.
CREATE INDEX IF NOT EXISTS idx_post_payment_tasks_open
  ON public.post_payment_tasks (created_at DESC) WHERE status = 'open';
-- One open task of a given type per job — re-running the trigger never piles up duplicates.
CREATE UNIQUE INDEX IF NOT EXISTS uq_post_payment_task_open_type
  ON public.post_payment_tasks (job_id, type) WHERE status = 'open';

COMMENT ON TABLE public.post_payment_tasks IS
  'What the office must do after a job is paid — file a plat with the county, record a document, mail '
  'or hand-deliver hard copies. Created by the post-payment trigger from the job''s delivery mode. '
  'reference holds the proof (filing/recording/tracking number). Surfaced as the "Paid — needs action" '
  'queue and on the office TV.';

-- ── 3. Idempotency + audit ───────────────────────────────────────────────────────────────────────
-- One row per job. UNIQUE(job_id) is the idempotency key: the trigger fires on every observation of
-- "paid" (webhook retries, a re-derive after a partial refund re-clears), and this row is how a
-- second run knows the files were already released and the tasks already opened.
CREATE TABLE IF NOT EXISTS public.job_post_payment (
  job_id          uuid PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  org_id          uuid REFERENCES organizations(id),
  paid_invoice_id uuid REFERENCES customer_invoices(id) ON DELETE SET NULL,
  mode            text,            -- the DeliveryMode that was applied.
  released_at     timestamptz,     -- when the sealed files were released to the customer (NULL = not yet).
  plan            jsonb,           -- the PostPaymentPlan that ran, for the audit trail.
  ran_at          timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.job_post_payment IS
  'One row per job: the audit + idempotency record of what a payment triggered. released_at NULL means '
  'payment landed but no sealed file was ready to release yet — it releases automatically once sealed.';

COMMIT;
