'use client';

// app/admin/invoicing/_tabs/ToDeliverTab.tsx — the "Paid — needs action" queue.
//
// The customer paid; the file decision (release / office_action / both) ran on the payment path
// (lib/payments/post-payment-run.ts). When a job needs the office to DO something — file the plat
// with the county, record a document, mail or hand-deliver hard copies — that becomes an open row in
// post_payment_tasks. This tab is where the office works that queue down.
//
//   GET  /api/admin/post-payment-tasks            → { tasks: [{ …task, job }] }  (open, newest first)
//   POST /api/admin/post-payment-tasks/{id}/done  { reference?, note? } → closes it, records the proof
//
// Modeled on IncomingTab (the office close-out queue): same card shape, same "fill the reference, then
// one click" flow, same self-contained styled-jsx so it needs no shared stylesheet. This is the screen
// the office TV points at — a glanceable list of what paid work still owes a delivery.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Truck } from 'lucide-react';
import { TASK_LABEL, type PostPaymentTaskType } from '@/lib/payments/post-payment';

interface DeliverJob {
  id: string;
  name: string | null;
  address: string | null;
  city: string | null;
  survey_type: string | null;
}

interface DeliverTask {
  id: string;
  job_id: string;
  type: PostPaymentTaskType | string;
  status: string;
  reference: string | null;
  note: string | null;
  created_at: string;
  job: DeliverJob | null;
}

// What proof the office records when it closes each kind of task — shown as the input placeholder.
const REF_PLACEHOLDER: Record<string, string> = {
  file_with_county: 'County filing / instrument #',
  record_document: 'Recording #',
  mail_hard_copies: 'Tracking #',
  deliver_in_person: 'Who received it',
  release_files: 'Reference (optional)',
};

function taskLabel(type: string): string {
  return (TASK_LABEL as Record<string, string>)[type] ?? type.replace(/_/g, ' ');
}

export default function ToDeliverTab(): React.ReactElement {
  const [tasks, setTasks] = useState<DeliverTask[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<Record<string, boolean>>({});

  async function load() {
    setError(null);
    const res = await fetch('/api/admin/post-payment-tasks');
    if (!res.ok) {
      setError((await res.json().catch(() => ({}))).error ?? 'Failed to load the delivery queue.');
      return;
    }
    const json = await res.json();
    setTasks(json.tasks as DeliverTask[]);
  }
  useEffect(() => { load(); }, []);

  async function markDone(task: DeliverTask) {
    setSaving((s) => ({ ...s, [task.id]: true }));
    const res = await fetch(`/api/admin/post-payment-tasks/${task.id}/done`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference: refs[task.id]?.trim() || undefined }),
    });
    setSaving((s) => ({ ...s, [task.id]: false }));
    if (!res.ok) {
      // 409 = already closed (a second click, or someone else got it) — just refresh so the row drops.
      if (res.status !== 409) {
        setError((await res.json().catch(() => ({}))).error ?? 'Could not close the task.');
        return;
      }
    }
    load();
  }

  function jobLabel(job: DeliverJob | null): string {
    if (!job) return 'Unlinked job';
    return job.name || job.address || 'Job';
  }
  function jobWhere(job: DeliverJob | null): string {
    if (!job) return '—';
    return [job.address, job.city].filter(Boolean).join(', ') || '—';
  }

  return (
    <main className="deliver" data-testid="post-payment-queue">
      <header className="deliver__header">
        <div>
          <h1 className="deliver__title"><Truck size={20} aria-hidden /> Paid — needs action</h1>
          <p className="deliver__lede">
            Jobs the customer has paid for that still need the office to file, record, mail, or deliver.
            Close each one with its proof — the county filing number, the recording number, the tracking number.
          </p>
        </div>
      </header>

      {error && <p className="deliver__error" role="alert" data-testid="post-payment-error">{error}</p>}

      {tasks === null && (
        <p className="deliver__loading" role="status" aria-busy="true" aria-live="polite" data-testid="post-payment-loading">
          Loading…
        </p>
      )}

      {tasks && tasks.length === 0 && (
        <p className="deliver__empty" data-testid="post-payment-empty">
          All caught up — no paid jobs waiting on a delivery.
        </p>
      )}

      {tasks && tasks.length > 0 && (
        <ul className="deliver-list" data-testid="post-payment-list">
          {tasks.map((t) => (
            <li className="deliver-card" key={t.id} data-testid={`post-payment-task-${t.id}`}>
              <div className="deliver-card__head">
                <div className="deliver-card__title">
                  <Link href={`/admin/jobs/${t.job_id}`} className="deliver-card__job">
                    {jobLabel(t.job)}
                  </Link>
                  <span className="deliver-card__chip">{taskLabel(t.type)}</span>
                </div>
                <div className="deliver-card__since">
                  Paid {new Date(t.created_at).toLocaleDateString()}
                </div>
              </div>

              <dl className="deliver-card__meta">
                <div><dt>Where</dt><dd>{jobWhere(t.job)}</dd></div>
                <div><dt>Service</dt><dd>{t.job?.survey_type ?? '—'}</dd></div>
                {t.note && <div><dt>Note</dt><dd>{t.note}</dd></div>}
              </dl>

              <div className="deliver-card__actions">
                <input
                  className="deliver-card__ref"
                  placeholder={REF_PLACEHOLDER[t.type] ?? 'Reference (optional)'}
                  value={refs[t.id] ?? ''}
                  onChange={(e) => setRefs((r) => ({ ...r, [t.id]: e.target.value }))}
                  data-testid={`post-payment-ref-${t.id}`}
                />
                <button
                  type="button"
                  className="deliver-card__done"
                  onClick={() => markDone(t)}
                  disabled={!!saving[t.id]}
                  data-testid={`post-payment-done-${t.id}`}
                >
                  {saving[t.id] ? 'Saving…' : 'Mark done'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <style jsx>{styles}</style>
    </main>
  );
}

const styles = `
  .deliver {
    font-family: 'Inter', sans-serif;
    color: #152050;
    padding: 0.5rem 0 2rem;
  }
  .deliver__header { max-width: 900px; margin: 0 auto 1.25rem; }
  .deliver__title {
    font-family: 'Sora', 'Inter', sans-serif;
    font-size: 1.4rem; margin: 0; font-weight: 700;
    display: flex; align-items: center; gap: 0.5rem;
  }
  .deliver__lede { margin: 0.35rem 0 0; color: #4a5470; max-width: 60ch; }
  .deliver__error {
    max-width: 900px; margin: 0 auto 1rem;
    background: #fdecec; color: #8a0e13; padding: 0.6rem 0.85rem; border-radius: 8px;
  }
  .deliver__loading, .deliver__empty {
    max-width: 900px; margin: 2rem auto; text-align: center; color: #4a5470;
    background: #ffffff; border: 1px dashed #d6d9e3; border-radius: 12px; padding: 2rem;
  }
  .deliver-list {
    list-style: none; padding: 0; margin: 0 auto; max-width: 900px;
    display: flex; flex-direction: column; gap: 1rem;
  }
  .deliver-card {
    background: #ffffff; border: 1px solid #e4e7ee; border-radius: 14px;
    padding: 1.25rem 1.4rem; box-shadow: 0 4px 16px rgba(21, 32, 80, 0.05);
  }
  .deliver-card__head {
    display: flex; justify-content: space-between; align-items: baseline;
    gap: 1rem; flex-wrap: wrap;
  }
  .deliver-card__title { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
  .deliver-card__job {
    font-family: 'Sora', sans-serif; font-weight: 700; color: #1D3095; text-decoration: none;
  }
  .deliver-card__chip {
    font-size: 0.75rem; letter-spacing: 0.05em; text-transform: uppercase;
    padding: 0.15rem 0.6rem; border-radius: 999px; font-weight: 700;
    background: #fff4d6; color: #8a6300;
  }
  .deliver-card__since { color: #6b7280; font-size: 0.85rem; white-space: nowrap; }
  .deliver-card__meta {
    display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem 1rem;
    margin: 0.85rem 0 1rem; font-size: 0.9rem;
  }
  .deliver-card__meta > div { display: flex; gap: 0.5rem; align-items: baseline; min-width: 0; }
  .deliver-card__meta dt { color: #6b7280; font-weight: 600; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.05em; min-width: 70px; }
  .deliver-card__meta dd { margin: 0; color: #152050; min-width: 0; overflow-wrap: anywhere; }
  .deliver-card__actions { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: stretch; }
  .deliver-card__ref {
    flex: 1 1 220px; font: inherit; padding: 0.6rem 0.8rem;
    border: 1px solid #d6d9e3; border-radius: 10px; background: #fff;
  }
  .deliver-card__ref:focus { outline: 2px solid rgba(29, 48, 149, 0.25); border-color: #1D3095; }
  .deliver-card__done {
    font: inherit; font-weight: 700; padding: 0.65rem 1.2rem;
    background: #1f6d3c; color: #fff; border: none; border-radius: 10px; cursor: pointer;
  }
  .deliver-card__done:hover:not(:disabled) { background: #185a30; }
  .deliver-card__done:disabled { opacity: 0.6; cursor: not-allowed; }
  @media (max-width: 700px) {
    .deliver-card__meta { grid-template-columns: 1fr; }
    .deliver-card__head { align-items: flex-start; }
  }
`;
