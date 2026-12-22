'use client';

// app/admin/components/jobs/JobDeliveryPanel.tsx — staged, payment-gated delivery for one job.
//
// The office sets up HOW a job is delivered: one or more delivery stages, each with its own gate —
// released immediately, when a deposit invoice is paid, when a dollar amount or a percentage is in,
// when the job is paid in full, or by hand. Each of the job's deliverables (files) is dropped into a
// stage, and that stage decides when the customer can download it.
//
//   GET    /api/admin/jobs/{id}/delivery-stages        — stages + deliverables + invoices + payment
//   POST   /api/admin/jobs/{id}/delivery-stages        — add a stage
//   PATCH  /api/admin/delivery-stages/{id}             — edit a stage
//   DELETE /api/admin/delivery-stages/{id}             — remove a stage
//   POST   /api/admin/delivery-stages/{id}/release     — release now (manual / "deliver anyway")
//   PATCH  /api/admin/deliverables  {id,action:'assign',stage_id}  — put a file in a stage
//
// See lib/payments/delivery-stages.ts (the rule) and seed 686 (the schema).

import { useCallback, useEffect, useState } from 'react';
import { Layers, Plus, Trash2, Send, Lock, Unlock } from 'lucide-react';
import { GATE_LABEL, type GateType } from '@/lib/payments/delivery-stages';
import { TASK_LABEL, type PostPaymentTaskType } from '@/lib/payments/post-payment';

interface Invoice { id: string; invoice_number: string; total_cents: number | null; status: string | null }
interface Deliverable { id: string; name: string; kind?: string | null; revision?: number | null; state: string | null; stage_id: string | null }
interface Stage {
  id: string;
  name: string;
  position: number;
  gate_type: GateType;
  gate_invoice_id: string | null;
  gate_amount_cents: number | null;
  gate_percent: number | null;
  tasks: PostPaymentTaskType[] | null;
  notify_customer: boolean | null;
  released_at: string | null;
  released_by: string | null;
  gateSatisfied: boolean;
  releasable: boolean;
  deliverableIds: string[];
}
interface Data {
  stages: Stage[];
  deliverables: Deliverable[];
  invoices: Invoice[];
  payment: { invoicedCents: number; paidCents: number; fullyPaid: boolean };
}

const TASK_TYPES: PostPaymentTaskType[] = ['file_with_county', 'record_document', 'mail_hard_copies', 'deliver_in_person', 'release_files'];
const GATE_TYPES: GateType[] = ['immediate', 'invoice_paid', 'amount_paid', 'percent_paid', 'full_payment', 'manual'];

function money(cents: number | null | undefined): string {
  return `$${(((cents ?? 0) / 100)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// A blank stage form.
interface Draft { name: string; gate_type: GateType; gate_invoice_id: string; gate_dollars: string; gate_percent: string; tasks: PostPaymentTaskType[]; notify_customer: boolean }
const blankDraft = (): Draft => ({ name: '', gate_type: 'full_payment', gate_invoice_id: '', gate_dollars: '', gate_percent: '', tasks: [], notify_customer: true });

export default function JobDeliveryPanel({ jobId }: { jobId: string }): React.ReactElement {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<Draft>(blankDraft());

  const load = useCallback(async () => {
    setError(null);
    const res = await fetch(`/api/admin/jobs/${jobId}/delivery-stages`);
    if (!res.ok) { setError((await res.json().catch(() => ({}))).error ?? 'Failed to load delivery stages.'); return; }
    setData(await res.json());
  }, [jobId]);
  useEffect(() => { load(); }, [load]);

  function invoiceLabel(id: string | null): string {
    const inv = data?.invoices.find((i) => i.id === id);
    return inv ? `${inv.invoice_number} (${money(inv.total_cents)})` : 'an invoice';
  }
  function gateText(s: Stage): string {
    switch (s.gate_type) {
      case 'immediate': return 'Delivered immediately — no payment needed';
      case 'invoice_paid': return `When ${invoiceLabel(s.gate_invoice_id)} is paid`;
      case 'amount_paid': return `When ${money(s.gate_amount_cents)} is paid`;
      case 'percent_paid': return `When ${s.gate_percent}% is paid`;
      case 'full_payment': return 'When the job is paid in full';
      case 'manual': return 'Manual — release by hand';
      default: return s.gate_type;
    }
  }
  function badge(s: Stage): { label: string; tone: 'released' | 'ready' | 'waiting' } {
    if (s.released_at) return { label: 'Released', tone: 'released' };
    if (s.releasable) return { label: 'Ready to release', tone: 'ready' };
    return { label: 'Waiting for payment', tone: 'waiting' };
  }

  async function addStage() {
    const body: Record<string, unknown> = { name: draft.name.trim(), gate_type: draft.gate_type, tasks: draft.tasks, notify_customer: draft.notify_customer };
    if (draft.gate_type === 'invoice_paid') body.gate_invoice_id = draft.gate_invoice_id;
    if (draft.gate_type === 'amount_paid') body.gate_amount_cents = Math.round(parseFloat(draft.gate_dollars || '0') * 100);
    if (draft.gate_type === 'percent_paid') body.gate_percent = parseFloat(draft.gate_percent || '0');
    setBusy(true);
    const res = await fetch(`/api/admin/jobs/${jobId}/delivery-stages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    setBusy(false);
    if (!res.ok) { setError((await res.json().catch(() => ({}))).error ?? 'Could not add the stage.'); return; }
    setDraft(blankDraft()); setAdding(false); load();
  }

  async function deleteStage(id: string) {
    setBusy(true);
    const res = await fetch(`/api/admin/delivery-stages/${id}`, { method: 'DELETE' });
    setBusy(false);
    if (!res.ok) { setError((await res.json().catch(() => ({}))).error ?? 'Could not remove the stage.'); return; }
    load();
  }

  async function releaseNow(id: string) {
    setBusy(true);
    const res = await fetch(`/api/admin/delivery-stages/${id}/release`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    setBusy(false);
    if (!res.ok && res.status !== 409) { setError((await res.json().catch(() => ({}))).error ?? 'Could not release.'); return; }
    load();
  }

  async function assign(deliverableId: string, stageId: string) {
    setBusy(true);
    const res = await fetch('/api/admin/deliverables', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: deliverableId, action: 'assign', stage_id: stageId || null }) });
    setBusy(false);
    if (!res.ok) { setError((await res.json().catch(() => ({}))).error ?? 'Could not move the file.'); return; }
    load();
  }

  const hasStages = (data?.stages.length ?? 0) > 0;

  return (
    <section className="jd jh__card" data-testid="job-delivery-panel">
      <div className="jd__head">
        <h3 className="jd__title"><Layers size={18} aria-hidden /> Staged delivery</h3>
        {data && (
          <span className="jd__paid">{money(data.payment.paidCents)} paid of {money(data.payment.invoicedCents)}{data.payment.fullyPaid ? ' · paid in full' : ''}</span>
        )}
      </div>
      <p className="jd__lede">
        Decide when each file reaches the customer. Add stages (e.g. a deposit set and a final set), gate
        each on the payment that unlocks it, then drop each file into a stage. With no stages, the whole
        job unlocks when it is paid in full.
      </p>

      {error && <p className="jd__error" role="alert">{error}</p>}
      {data === null && <p className="jd__muted" role="status" aria-busy="true">Loading…</p>}

      {data && (
        <>
          {/* ── Stages ──────────────────────────────────────────────────────── */}
          <ul className="jd__stages">
            {data.stages.map((s) => {
              const b = badge(s);
              const files = data.deliverables.filter((d) => d.stage_id === s.id);
              return (
                <li key={s.id} className="jd-stage" data-testid={`stage-${s.id}`}>
                  <div className="jd-stage__top">
                    <div className="jd-stage__name">{s.name}</div>
                    <span className={`jd-badge jd-badge--${b.tone}`}>{b.label}</span>
                  </div>
                  <div className="jd-stage__gate">{gateText(s)}</div>
                  {s.tasks && s.tasks.length > 0 && (
                    <div className="jd-stage__tasks">On release: {s.tasks.map((t) => TASK_LABEL[t]).join(' · ')}</div>
                  )}
                  <div className="jd-stage__files">
                    {files.length === 0 ? <span className="jd__muted">No files in this stage yet.</span>
                      : files.map((f) => <span key={f.id} className="jd-file">{f.state === 'final' ? <Unlock size={12} aria-hidden /> : <Lock size={12} aria-hidden />}{f.name}</span>)}
                  </div>
                  {s.released_at && <div className="jd__muted">Released {new Date(s.released_at).toLocaleDateString()}{s.released_by ? ` · ${s.released_by}` : ''}</div>}
                  <div className="jd-stage__actions">
                    {!s.released_at && (
                      <button type="button" className="jd-btn jd-btn--go" disabled={busy} onClick={() => releaseNow(s.id)}>
                        <Send size={14} aria-hidden /> Release now
                      </button>
                    )}
                    <button type="button" className="jd-btn jd-btn--danger" disabled={busy} onClick={() => deleteStage(s.id)}>
                      <Trash2 size={14} aria-hidden /> Remove
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>

          {/* ── Add a stage ─────────────────────────────────────────────────── */}
          {adding ? (
            <div className="jd-form" data-testid="stage-form">
              <input className="jd-input" placeholder="Stage name (e.g. Deposit set, Final set)" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              <label className="jd-label">Unlocks:
                <select className="jd-input" value={draft.gate_type} onChange={(e) => setDraft({ ...draft, gate_type: e.target.value as GateType })}>
                  {GATE_TYPES.map((g) => <option key={g} value={g}>{GATE_LABEL[g]}</option>)}
                </select>
              </label>
              {draft.gate_type === 'invoice_paid' && (
                <select className="jd-input" value={draft.gate_invoice_id} onChange={(e) => setDraft({ ...draft, gate_invoice_id: e.target.value })}>
                  <option value="">Pick an invoice…</option>
                  {data.invoices.map((i) => <option key={i.id} value={i.id}>{i.invoice_number} — {money(i.total_cents)} ({i.status})</option>)}
                </select>
              )}
              {draft.gate_type === 'amount_paid' && (
                <input className="jd-input" type="number" min="0" step="0.01" placeholder="Dollar amount, e.g. 400" value={draft.gate_dollars} onChange={(e) => setDraft({ ...draft, gate_dollars: e.target.value })} />
              )}
              {draft.gate_type === 'percent_paid' && (
                <input className="jd-input" type="number" min="1" max="100" placeholder="Percent, e.g. 50" value={draft.gate_percent} onChange={(e) => setDraft({ ...draft, gate_percent: e.target.value })} />
              )}
              <fieldset className="jd-tasks">
                <legend className="jd__muted">Office actions when this stage releases (optional)</legend>
                {TASK_TYPES.map((t) => (
                  <label key={t} className="jd-check">
                    <input type="checkbox" checked={draft.tasks.includes(t)} onChange={(e) => setDraft({ ...draft, tasks: e.target.checked ? [...draft.tasks, t] : draft.tasks.filter((x) => x !== t) })} />
                    {TASK_LABEL[t]}
                  </label>
                ))}
              </fieldset>
              <label className="jd-check"><input type="checkbox" checked={draft.notify_customer} onChange={(e) => setDraft({ ...draft, notify_customer: e.target.checked })} /> Text the customer when this stage releases</label>
              <div className="jd-stage__actions">
                <button type="button" className="jd-btn jd-btn--go" disabled={busy || !draft.name.trim()} onClick={addStage}>Add stage</button>
                <button type="button" className="jd-btn" onClick={() => { setAdding(false); setDraft(blankDraft()); }}>Cancel</button>
              </div>
            </div>
          ) : (
            <button type="button" className="jd-btn jd-btn--add" onClick={() => setAdding(true)} data-testid="add-stage"><Plus size={14} aria-hidden /> Add a delivery stage</button>
          )}

          {/* ── Assign files ────────────────────────────────────────────────── */}
          {hasStages && (
            <div className="jd-assign">
              <h4 className="jd-assign__title">Files</h4>
              {data.deliverables.length === 0 ? (
                <p className="jd__muted">No deliverables on this job yet. Create them in the deliverables area, then assign each to a stage here.</p>
              ) : (
                <ul className="jd-assign__list">
                  {data.deliverables.map((d) => (
                    <li key={d.id} className="jd-assign__row">
                      <span className="jd-assign__file">{d.state === 'final' ? <Unlock size={12} aria-hidden /> : <Lock size={12} aria-hidden />}{d.name}{d.state !== 'final' && <span className="jd__muted"> · not sealed</span>}</span>
                      <select className="jd-input jd-input--sm" value={d.stage_id ?? ''} onChange={(e) => assign(d.id, e.target.value)} disabled={busy}>
                        <option value="">Unassigned (unlocks when paid in full)</option>
                        {data.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}

      <style jsx>{styles}</style>
    </section>
  );
}

const styles = `
  .jd { font-family: 'Inter', sans-serif; color: #152050; }
  .jd__head { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; flex-wrap: wrap; }
  .jd__title { font-family: 'Sora','Inter',sans-serif; font-size: 1.05rem; font-weight: 700; margin: 0; display: flex; align-items: center; gap: 0.45rem; }
  .jd__paid { font-size: 0.85rem; color: #1f6d3c; font-weight: 600; }
  .jd__lede { margin: 0.4rem 0 0.9rem; color: #4a5470; font-size: 0.88rem; max-width: 62ch; }
  .jd__error { background: #fdecec; color: #8a0e13; padding: 0.55rem 0.8rem; border-radius: 8px; margin: 0 0 0.75rem; }
  .jd__muted { color: #6b7280; font-size: 0.82rem; }
  .jd__stages { list-style: none; padding: 0; margin: 0 0 0.9rem; display: flex; flex-direction: column; gap: 0.7rem; }
  .jd-stage { border: 1px solid #e4e7ee; border-radius: 12px; padding: 0.85rem 1rem; background: #fbfbfd; }
  .jd-stage__top { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; }
  .jd-stage__name { font-weight: 700; font-family: 'Sora',sans-serif; }
  .jd-stage__gate { color: #334; font-size: 0.9rem; margin-top: 0.15rem; }
  .jd-stage__tasks { color: #6b7280; font-size: 0.8rem; margin-top: 0.25rem; }
  .jd-stage__files { display: flex; flex-wrap: wrap; gap: 0.4rem; margin: 0.5rem 0; }
  .jd-file { display: inline-flex; align-items: center; gap: 0.25rem; background: #eef1fb; color: #1D3095; border-radius: 999px; padding: 0.12rem 0.55rem; font-size: 0.78rem; font-weight: 600; }
  .jd-badge { font-size: 0.72rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; padding: 0.15rem 0.55rem; border-radius: 999px; white-space: nowrap; }
  .jd-badge--released { background: #e3f3e8; color: #1f6d3c; }
  .jd-badge--ready { background: #fff4d6; color: #8a6300; }
  .jd-badge--waiting { background: #eef0f4; color: #51607a; }
  .jd-stage__actions { display: flex; gap: 0.5rem; flex-wrap: wrap; margin-top: 0.55rem; }
  .jd-btn { font: inherit; font-size: 0.85rem; font-weight: 600; display: inline-flex; align-items: center; gap: 0.35rem; padding: 0.45rem 0.85rem; border-radius: 9px; border: 1px solid #d6d9e3; background: #fff; color: #152050; cursor: pointer; }
  .jd-btn:hover:not(:disabled) { background: #f3f4f8; }
  .jd-btn:disabled { opacity: 0.55; cursor: not-allowed; }
  .jd-btn--go { background: #1f6d3c; color: #fff; border-color: #1f6d3c; }
  .jd-btn--go:hover:not(:disabled) { background: #185a30; }
  .jd-btn--danger { color: #8a0e13; border-color: #f0c7c7; }
  .jd-btn--danger:hover:not(:disabled) { background: #fdecec; }
  .jd-btn--add { border-style: dashed; color: #1D3095; }
  .jd-form { border: 1px solid #d6d9e3; border-radius: 12px; padding: 0.9rem 1rem; background: #fff; display: flex; flex-direction: column; gap: 0.6rem; margin-bottom: 0.9rem; }
  .jd-label { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.85rem; color: #4a5470; font-weight: 600; }
  .jd-input { font: inherit; padding: 0.5rem 0.65rem; border: 1px solid #d6d9e3; border-radius: 9px; background: #fff; color: #152050; }
  .jd-input--sm { padding: 0.35rem 0.5rem; font-size: 0.85rem; }
  .jd-input:focus { outline: 2px solid rgba(29,48,149,0.22); border-color: #1D3095; }
  .jd-tasks { border: 1px solid #e4e7ee; border-radius: 9px; padding: 0.5rem 0.7rem; display: flex; flex-direction: column; gap: 0.3rem; }
  .jd-check { display: flex; align-items: center; gap: 0.45rem; font-size: 0.85rem; color: #334; }
  .jd-assign { border-top: 1px solid #eef0f4; margin-top: 0.4rem; padding-top: 0.8rem; }
  .jd-assign__title { font-family: 'Sora',sans-serif; font-size: 0.95rem; margin: 0 0 0.5rem; }
  .jd-assign__list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.5rem; }
  .jd-assign__row { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap; }
  .jd-assign__file { display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.88rem; min-width: 0; overflow-wrap: anywhere; }
  @media (max-width: 640px) { .jd-assign__row { align-items: flex-start; } }
`;
