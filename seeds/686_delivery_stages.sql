-- seeds/686_delivery_stages.sql — staged, payment-gated delivery.
--
-- Plan: docs/planning/in-progress/POST_PAYMENT_DELIVERY_2026-12-20.md (staged-release extension).
-- Owner, via Jacob, 2026-12-21: "delivery can be staged based on payment, and we can deliver goods
-- regardless of payment status. A project may have multiple parts paid in multiple parts — an up-front
-- payment then a final payment. We need to set it up any way we want or need." Decided with Jacob:
-- organise by DELIVERY STAGES (a named group of deliverables with ONE payment gate), and support every
-- trigger type.
--
-- ── WHAT CHANGES, AND WHAT DOES NOT ───────────────────────────────────────────────────────────────
-- Seed 685 gated a whole job on one "paid in full" event. That stays the DEFAULT: a job with NO stages
-- behaves exactly as before (lib/payments/post-payment.ts). Stages are additive — when a job has them,
-- release is decided per stage, by that stage's gate, over the deliverables assigned to it.
--
-- Three things live here:
--   1. delivery_stages      — a named group of deliverables on a job, with one release gate.
--   2. deliverables.stage_id — which stage a deliverable belongs to (NULL = unassigned → gated on
--                              full payment, the safe default).
--   3. (the release decision itself is pure code: lib/payments/delivery-stages.ts, so the webhook, the
--      office clear route and the customer portal all give the same answer.)
--
-- Idempotent.

BEGIN;

-- ── 1. Delivery stages ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.delivery_stages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid REFERENCES organizations(id),
  job_id      uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,

  name        text NOT NULL,                 -- "Deposit set", "Final set", "Phase 1", ...
  position    integer NOT NULL DEFAULT 0,    -- display + release order within the job.

  -- The trigger that releases this stage. Matches GateType in lib/payments/delivery-stages.ts.
  --   immediate     — release as soon as the files are sealed, regardless of payment ("deliver anyway").
  --   invoice_paid  — a specific invoice (gate_invoice_id) is paid in full. Up-front / final / milestone.
  --   amount_paid   — cumulative cleared payment across the job reaches gate_amount_cents.
  --   percent_paid  — cumulative cleared payment across the job reaches gate_percent of what is invoiced.
  --   full_payment  — every non-voided invoice on the job is paid. (The seed-685 default behaviour.)
  --   manual        — nothing automatic; the office clicks "Release now".
  gate_type   text NOT NULL DEFAULT 'full_payment' CHECK (gate_type IN (
                'immediate', 'invoice_paid', 'amount_paid', 'percent_paid', 'full_payment', 'manual')),
  gate_invoice_id uuid REFERENCES customer_invoices(id) ON DELETE SET NULL,  -- for invoice_paid
  gate_amount_cents bigint,                                                   -- for amount_paid
  gate_percent    numeric,                                                    -- for percent_paid (0–100)

  -- Office actions to open when THIS stage releases (file with county / mail / etc). Array of
  -- PostPaymentTaskType values; empty = none. Keeps seed-685's post_payment_tasks as the work list.
  tasks       text[] NOT NULL DEFAULT '{}',

  -- Whether releasing this stage notifies the customer (the consent-gated "your files are ready" text).
  -- A final stage usually yes; an internal/office-only stage may be no.
  notify_customer boolean NOT NULL DEFAULT true,

  -- Release record. released_at set = this stage's sealed files have gone out (idempotency key: the
  -- engine never releases or re-texts a stage that already has released_at). release_mode records how.
  released_at timestamptz,
  released_by text,                          -- 'auto:<gate>' or an admin user id for a manual release.
  release_note text,

  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),

  -- A gate must carry the field it needs. Cheap insurance against a half-set gate that never fires.
  CONSTRAINT delivery_stages_gate_fields CHECK (
    (gate_type <> 'invoice_paid' OR gate_invoice_id IS NOT NULL) AND
    (gate_type <> 'amount_paid'  OR gate_amount_cents IS NOT NULL) AND
    (gate_type <> 'percent_paid' OR gate_percent IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_delivery_stages_job ON public.delivery_stages (job_id, position);
-- The "stages waiting to release" queue — unreleased stages, for the office + the engine.
CREATE INDEX IF NOT EXISTS idx_delivery_stages_unreleased
  ON public.delivery_stages (job_id) WHERE released_at IS NULL;

COMMENT ON TABLE public.delivery_stages IS
  'A named group of a job''s deliverables with one payment gate. A job with no stages keeps seed-685 '
  'behaviour (whole job gated on full payment). gate_type says what releases the stage; tasks are the '
  'office actions to open when it does; released_at is the release + idempotency record.';

-- ── 2. A deliverable belongs to a stage ─────────────────────────────────────────────────────────────
-- NULL = not assigned to any stage. On a job WITH stages, an unassigned deliverable is treated as
-- gated on full payment (the safe default) so a file is never released by accident before it is placed.
ALTER TABLE public.deliverables
  ADD COLUMN IF NOT EXISTS stage_id uuid REFERENCES public.delivery_stages(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_deliverables_stage ON public.deliverables (stage_id);

COMMENT ON COLUMN public.deliverables.stage_id IS
  'Which delivery_stage this deliverable releases with. NULL = unassigned; on a job that has stages, '
  'an unassigned deliverable is gated on full payment.';

COMMIT;
