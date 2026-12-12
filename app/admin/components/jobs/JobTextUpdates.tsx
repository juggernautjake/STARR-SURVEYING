'use client';
// app/admin/components/jobs/JobTextUpdates.tsx — "Text updates" on the job page (2026-12-12).
// Shows whether the customer gets job-progress texts, lets the office turn them on (only when the
// customer agreed) or off, and lists the last few texts with what happened to each.

import { useCallback, useEffect, useState } from 'react';

interface Msg { kind: string; status: string; skip_reason: string | null; created_at: string; send_after: string | null; direction: string }
interface State { phone: string | null; opted_out: boolean; job_updates: boolean; source: string | null; messages: Msg[] }

const KIND: Record<string, string> = {
  'missed-call': 'Missed-call text', 'caller-link': 'Form link (Ellie)', 'updates-offer': 'Updates offer',
  'job-field-started': 'Field work started', 'job-field-done': 'Field work done', 'job-office-done': 'Office work done',
  'job-ready': 'Survey ready', inbound: 'Customer texted', 'auto-reply': 'Auto-reply',
};

export default function JobTextUpdates({ jobId }: { jobId: string }) {
  const [s, setS] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/admin/jobs/${jobId}/texts`);
    if (r.ok) setS(await r.json());
  }, [jobId]);
  useEffect(() => { void load(); }, [load]);

  async function toggle(on: boolean) {
    setBusy(true); setErr(null);
    const r = await fetch(`/api/admin/jobs/${jobId}/texts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ job_updates: on }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok) setS(j); else setErr(j.error ?? 'Could not save.');
    setBusy(false);
  }

  if (!s) return null;
  if (!s.phone) return <span className="ji__muted">No phone number to text</span>;
  return (
    <div>
      {s.opted_out ? (
        <span title="The customer replied STOP. Only they can undo it, by texting START.">Opted out (replied STOP)</span>
      ) : (
        <label style={{ display: 'inline-flex', gap: '0.4rem', alignItems: 'center' }}>
          <input type="checkbox" checked={s.job_updates} disabled={busy} onChange={(e) => {
            if (e.target.checked && !window.confirm('Only turn this on if the customer agreed to text updates. Turn on?')) return;
            void toggle(e.target.checked);
          }} />
          {s.job_updates ? `On${s.source ? ` (${s.source.replace('-', ' ')})` : ''}` : 'Off'}
        </label>
      )}
      {err && <div role="alert" style={{ color: 'var(--danger, #b42318)' }}>{err}</div>}
      {s.messages.length > 0 && (
        <details style={{ marginTop: '0.25rem' }}>
          <summary>Recent texts ({s.messages.length})</summary>
          <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1rem', fontSize: '0.85em' }}>
            {s.messages.map((m, i) => (
              <li key={i}>
                {new Date(m.created_at).toLocaleDateString()} · {KIND[m.kind] ?? m.kind} · {m.status}
                {m.skip_reason ? ` — ${m.skip_reason}` : ''}
                {m.status === 'queued' && m.send_after ? ` — goes out ${new Date(m.send_after).toLocaleString()}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
