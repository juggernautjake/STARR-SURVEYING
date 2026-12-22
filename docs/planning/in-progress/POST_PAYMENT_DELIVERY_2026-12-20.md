# Post-payment delivery & file release

**Owner, 2026-12-20 (via Jacob):** *"Once the customer pays, then they can access their files and
stuff, or we are prompted to submit them to the county or mail/deliver whatever is needed. Please
think through this and build it out."*

**Decision made with Jacob (2026-12-20):** behaviour is decided **per service type**, with sensible
defaults Hank confirms. Most jobs (boundary, elevation cert, legal description) → release the sealed
files to the customer. Plats/subdivisions/ALTA → **both**: release *and* prompt the office to file
with the county / mail hard copies. The guard: **only a sealed, final deliverable ever releases to a
customer** — the RPLS's seal is what makes a document real.

Status: **in-progress.** Slice 1 (the decision engine + spec) lands first; it is pure and fully
tested. Slices 2–5 add the DB, the trigger wiring, the office surface and the portal gate.

---

## Why this is new (what the code does today)

Two payment paths both end at `customer_invoices.status = 'paid'`:

- **Online (Stripe):** `app/api/webhooks/stripe/route.ts` → `rederiveInvoice()` recomputes status from
  all payments and saves it. Returns the new status.
- **Office (cash / check / Venmo / Zelle):** `app/api/admin/payment-attempts/[id]/clear/route.ts`
  computes `nextStatus` and updates the invoice inline.

Neither does anything *after* "paid." Meanwhile the pieces to act already exist:

| Piece | Where | Use here |
|---|---|---|
| Invoice → job link | `customer_invoices.job_id → jobs(id)` (seed 323) | find the job a payment is for |
| Job stage + service type | `jobs.stage`, `jobs.survey_type` (baseline) | default behaviour by type; advance the job |
| Sealed, final deliverables | `deliverables.state='final'` + `sealed_by`/`seal_number` (seed 304 / route) | the release guard |
| Delivery tracking | `deliverables.delivery_method`/`issued_to`/`received_at` | record mail/hand-off |
| Customer file access | `customer_portal_access` tokens + `portalLinkFor()` (lib/sms/job-updates.ts) | release files |
| Customer "ready" text | `lib/sms/job-updates.ts` (consent-gated) | tell the customer, on payment |
| Office alert email | `tellOffice()` in the stripe webhook | prompt the office |

So the work is: **one trigger on paid → one decision → act**, not a new subsystem.

---

## The design

### 1. Trigger (slice 3)
Both paths call one guarded hook when — and only when — the invoice **transitions** to `paid`
(not on a repeat `paid`, and not on `partial`):

```
onInvoicePaid(client, invoiceId)   // idempotent; keyed on the job, safe to run twice
```

- Webhook: call it from `rederiveInvoice` when `status === 'paid'` and it changed.
- Clear route: call it after the `customer_invoices` update when `nextStatus === 'paid'`.
- Idempotency: a `job_post_payment` row per job (unique on job_id); re-running does nothing new.

### 2. Decision — the pure engine (slice 1, this slice)
`lib/payments/post-payment.ts`, no I/O, fully unit-tested, mirrors `lib/payments/readiness.ts`:

- `DeliveryMode = 'release' | 'office_action' | 'both'`
- `defaultDeliveryMode(surveyType)` — plat/subdivision/replat/ALTA → `both`; everything else →
  `release`. (Hank confirms; the map is one table.)
- `requiredPostPaymentTasks(surveyType)` — e.g. subdivision → `['file_with_county','mail_hard_copies']`;
  ALTA → `['mail_hard_copies']`; boundary/elev/legal → `[]`.
- `canReleaseFiles(deliverables)` — true iff at least one deliverable is `state==='final'` (sealed).
- `planPostPayment({ surveyType, deliveryModeOverride, deliverables, alreadyReleased })` → a `PostPaymentPlan`:
  `{ mode, releaseFiles, heldReason?, tasks, notifyCustomer, notifyOffice }`.
  - `release`/`both` + a sealed deliverable → `releaseFiles:true`, `notifyCustomer:true`.
  - `release`/`both` + nothing sealed yet → `releaseFiles:false`, `heldReason` set, `notifyOffice:true`
    ("paid, waiting on the sealed file to release"). **Never releases an unsealed file.**
  - `office_action`/`both` → `tasks` = the required ones, `notifyOffice:true`.
  - `alreadyReleased` → no duplicate release or customer text.

### 3. Data (slice 2) — seed 685
- `jobs.delivery_mode TEXT` nullable — per-job override; NULL = use `defaultDeliveryMode(survey_type)`.
- `post_payment_tasks` — one row per required office action:
  `id, job_id, org_id, type, status('open'|'done'), reference, done_by, done_at, created_at`.
  `type ∈ ('file_with_county','record_document','mail_hard_copies','deliver_in_person','release_files')`.
  Org-scoped + RLS like its siblings (seed 513 / 524 pattern). `reference` holds the county filing /
  recording / tracking number — the proof.
- `job_post_payment` — idempotency + audit: `job_id UNIQUE, paid_invoice_id, plan JSONB, ran_at`.

### 4. Act — the orchestrator (slice 3)
`onInvoicePaid` loads the job + its deliverables, runs `planPostPayment`, then:
- `releaseFiles` → ensure a `customer_portal_access` token (reuse `portalLinkFor`), mark the sealed
  deliverables released, send the consent-gated "your survey is ready" text + a paid-and-ready email.
- `tasks` → insert `post_payment_tasks` rows (skip ones already present).
- `notifyOffice` → `tellOffice()` with the task list / held-file reason.
- advance `jobs.stage` to `delivery`/`completed` where appropriate (reuse `jobStageTexts`).
- write the `job_post_payment` row.

### 5. Surface (slices 4–5)
- **Office:** a "Paid — needs action" queue (open `post_payment_tasks`) on the money/jobs dashboard and
  the office TV feed; each task closes with its reference (county #, tracking #). Reuses the hub-widget
  pattern.
- **Customer:** `/portal/[token]` shows the released sealed files once `releaseFiles` ran; unsealed and
  working files never appear. Payment-gated.

---

## Slices

1. **Decision engine + spec (this).** `lib/payments/post-payment.ts` + `__tests__/payments/post-payment.test.ts`. Pure, green.
2. **Seed 685.** `jobs.delivery_mode`, `post_payment_tasks`, `job_post_payment`; RLS + org scope.
3. **Trigger + orchestrator.** Wire both payment paths → `onInvoicePaid`; integration tests.
4. **Office surface.** "Paid — needs action" queue + TV feed; close-with-reference.
5. **Portal gate.** Payment-gated sealed-file release on `/portal/[token]`.

## Open for Hank
- Confirm the default mode per `survey_type` and the task list per type (the two maps in slice 1).
- Confirm "only sealed/final files release to the customer" (built in as the hard guard).

---

## Extension 2026-12-21 — staged, configurable delivery (Jacob)

Jacob: "Delivery can be staged based on payment, and we can deliver goods regardless of payment
status. A project may have multiple parts paid in multiple parts — an up-front payment then a final
payment. Set it up any way we want or need." Decided: organise by **delivery stages** (a named group
of a job's deliverables with ONE payment gate), and support every trigger type.

- **seed 686** — `delivery_stages` (name, position, gate_type, gate_* fields, tasks[], notify_customer,
  released_at/by) + `deliverables.stage_id`. A job with no stages keeps the seed-685 whole-job default.
- **gate types** — `immediate` (deliver regardless of payment), `invoice_paid` (deposit/final/milestone
  invoices), `amount_paid`, `percent_paid`, `full_payment`, `manual`.
- **lib/payments/delivery-stages.ts** (pure): buildPaymentContext, isGateSatisfied, unlockedDeliverableIds.
- **orchestrator** (post-payment-run.ts): onInvoicePaid is stage-aware — on a staged job it evaluates
  every unreleased stage against the live payment context and releases those whose gate is satisfied
  (runs on PARTIAL payments too, for amount/% gates). `releaseStageNow` is the manual / "Release now".
- **portal** gates each deliverable by its own stage, computed live.
- **webhook + clear route** now call the engine on any succeeded payment (paid OR partial), not only
  paid-in-full.
- **API** — GET/POST `/api/admin/jobs/[id]/delivery-stages`, PATCH/DELETE `/api/admin/delivery-stages/[id]`,
  POST `.../[id]/release`, and deliverables PATCH `action:'assign'`.
- **UI** — JobDeliveryPanel in the job's Financial tab: add/edit/remove stages, assign files, Release now.
- Bundle-gated `office` (api-bundle-gate); also classified the seed-685 `post-payment-tasks` group.

Open: seed 686 (and 685) not yet applied to any DB. "Held" stage (gate satisfied before a file is
sealed) shows in the portal immediately once sealed; the proactive "ready" text fires on the next
payment/seal event.
