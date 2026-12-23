'use client';
// app/check-in/[token]/page.tsx — the owner's daily job check-in (seeds/684, owner 2026-12-18).
//
// Jacob sends Hank one private link. Each job card shows what happened (emails and calls, with dates
// and links), asks one question, and offers answers picked for that job. Some answers open follow-up
// questions (a quote asks the amount). Every change saves on its own, and the page re-reads the saved
// answers every 20 seconds, so whoever else has the link open sees them appear without asking.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';

type Kind = 'email' | 'call' | 'text' | 'draft';
interface Event { d: string; k: Kind; who: string; t: string; link?: string }
interface Ask { id: string; label: string; type: 'choice' | 'text' | 'number' | 'date'; choices?: string[] }
interface Check { id: string; label: string; done?: boolean }
interface Item {
  id: string; sec: string; title: string; where: string; status: string; due?: string; late?: boolean;
  tl?: Event[]; q: string; opts: string[]; ask?: Ask[];
  // Phase 1 (stage tracker): where the job is, who we're waiting on, the open items to tick,
  // and the leads.json id this maps to (for later two-way sync). All optional + backward-compatible:
  // an older list with none of these still renders exactly as before.
  stage?: string; waiting?: string; checklist?: Check[]; lead?: string;
}
interface List { round?: string; sent?: string; through?: string; warning?: string; items: Item[] }
interface Track { mode: 'keep' | 'snooze' | 'done'; days?: number }
interface Answer {
  choice?: string; label?: string; f?: Record<string, string>; note?: string; at?: string; savedAt?: string;
  stage?: string; waiting?: string; checks?: Record<string, boolean>; track?: Track;
}

type Q = [key: string, type: Ask['type'], label: string, choices?: string[]];
const OPT: Record<string, [string, Q[]]> = {
  confirmed_field: ['Confirmed, planning field work', [['date', 'date', 'Field date'], ['crew', 'text', 'Crew']]],
  field_done: ['Field work done, drafting now', [['eta', 'date', 'Expected delivery date']]],
  delivered: ['Delivered', [['on', 'date', 'Delivered on'], ['how', 'choice', 'How', ['Email', 'In person', 'Mail', 'Hard copies']]]],
  forgot_deliver: ['Done, but I forgot to deliver it', [['send', 'choice', 'Should Jacob send it?', ['Yes, Jacob send it', "No, I'll send it today"]]]],
  running_late: ['Running late on delivery', [['eta', 'date', 'New delivery date'], ['told', 'choice', 'Customer told?', ['Yes', 'Not yet']]]],
  reschedule: ['Need to reschedule', [['date', 'date', 'New date'], ['why', 'text', 'Why']]],
  waiting_customer: ['Waiting for the customer to respond', [['what', 'text', 'What are we waiting for?']]],
  quoted: ['I gave them a quote', [['amt', 'number', 'Quote amount ($)'], ['tax', 'choice', 'Sales tax', ['Plus tax', 'Tax included', 'No tax']], ['on', 'date', 'Quote date'], ['how', 'choice', 'How', ['Email', 'Phone', 'Text']]]],
  accepted: ['Customer accepted (phone or text)', [['on', 'date', 'Accepted on'], ['amt', 'number', 'Agreed price ($)'], ['field', 'date', 'Field date']]],
  not_quoted: ["Haven't quoted yet", [['next', 'choice', 'Next step', ["I'll send a quote", 'Jacob/Ellie draft a quote for me', 'Need more info from them', 'Pass on it']], ['amt', 'number', 'Price, if you know it ($)']]],
  spoke: ['I talked to them by phone or text', [['on', 'date', 'When'], ['said', 'text', 'What was decided']]],
  paid_full: ['Paid in full', [['amt', 'number', 'Amount ($)'], ['how', 'choice', 'Paid by', ['Check', 'Cash', 'Venmo', 'Zelle', 'Card', 'Other']], ['on', 'date', 'Date']]],
  paid_part: ['Partly paid', [['amt', 'number', 'Paid so far ($)'], ['owed', 'number', 'Still owed ($)']]],
  not_paid: ['Never received payment', [['owed', 'number', 'Amount owed ($)'], ['remind', 'choice', 'Send a reminder?', ['Yes, Jacob send one', "No, I'll handle it", 'Write it off']]]],
  declined_us: ["I'm turning it down", [['why', 'text', 'Reason']]],
  declined_them: ['Customer cancelled or went elsewhere', []],
  dont_know: ['Not sure, I need to check', []],
  jacob_handle: ['Jacob, please handle this', [['what', 'text', 'What should Jacob do?']]],
};
const SECS: [string, string, string][] = [
  ['now', "Jobs we're committed to", 'Confirmed jobs, or jobs where you gave a date in writing.'],
  ['yes', 'Customer said yes, waiting on us', "They accepted in writing, but we haven't confirmed back."],
  ['quote', 'Quotes and calls waiting', "You gave a price (or owe one), but the customer hasn't accepted."],
  ['new', 'New leads, no quote yet', 'People waiting to hear from you.'],
  ['unknown', "I don't know what happened", 'Older jobs with no answer in the mail.'],
  ['pay', 'Payment check', "Delivered jobs where payment isn't confirmed."],
];
const KIND: Record<string, string> = { email: 'Email', call: 'Recorded call', text: 'Text', draft: 'Unsent draft' };

// The internal job pipeline. Tapping a stage sets "where it is now"; every earlier stage is treated
// as done (shown ticked), so the pipeline doubles as the progress checklist. Order matters.
const STAGES: [string, string][] = [
  ['lead', 'New lead'], ['quoted', 'Quote sent'], ['accepted', 'Accepted'], ['scheduled', 'Scheduled'],
  ['field', 'Field done'], ['drafting', 'Drafting'], ['delivered', 'Delivered'], ['invoiced', 'Invoiced'],
  ['paid', 'Paid'], ['closed', 'Closed'],
];
const STLABEL: Record<string, string> = Object.fromEntries(STAGES);
const stageIdx = (s?: string) => STAGES.findIndex(([k]) => k === s);
// Who the ball is with — the one field that decides whether a job needs a reminder at all.
const WAITING: [string, string][] = [
  ['us', 'Us'], ['customer', 'The customer'], ['title', 'Title / lender'], ['decision', 'Your call'],
];
const WLABEL: Record<string, string> = Object.fromEntries(WAITING);

function linkFor(l?: string) {
  if (!l) return null;
  const i = l.indexOf(':');
  const t = l.slice(0, i), q = l.slice(i + 1);
  if (t === 'mail') return <a href={`https://mail.yahoo.com/d/search/keyword=${encodeURIComponent(q)}`} target="_blank" rel="noopener noreferrer">Find in Yahoo mail: “{q}”</a>;
  if (t === 'call') return <a href={`/admin/calls?search=${encodeURIComponent(q)}`} target="_blank" rel="noopener noreferrer">Listen to the call (Starr admin): “{q}”</a>;
  return null;
}
const answered = (a?: Answer) => !!(a && (
  a.choice || a.stage || a.waiting || a.track ||
  (a.checks && Object.values(a.checks).some(Boolean)) ||
  (a.note && a.note.trim())
));
const when = (iso?: string) => iso ? new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';

export default function CheckInPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token ?? '';
  const api = `/api/public/check-in/${encodeURIComponent(token)}`;
  const [list, setList] = useState<List | null>(null);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [state, setState] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copied, setCopied] = useState('');
  const dirty = useRef<Record<string, boolean>>({});
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const latest = useRef<Record<string, Answer>>({});
  latest.current = answers;

  const load = useCallback(async (first: boolean) => {
    try {
      const r = await fetch(api, { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { if (first) setLoadError(j.error || 'This link is not valid.'); return; }
      setList(j.list);
      setAnswers((cur) => {
        const next = { ...cur };
        for (const [id, a] of Object.entries(j.answers as Record<string, Answer>)) {
          if (!dirty.current[id]) next[id] = a;   // never overwrite what's being typed
        }
        return next;
      });
    } catch {
      if (first) setLoadError('Could not load the job list. Check your connection and reload.');
    }
  }, [api]);

  useEffect(() => {
    if (!token) return;
    load(true);
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(false); }, 20_000);
    const f = () => load(false);
    window.addEventListener('focus', f);
    return () => { clearInterval(t); window.removeEventListener('focus', f); };
  }, [token, load]);

  async function save(id: string) {
    const a = latest.current[id];
    setState((s) => ({ ...s, [id]: 'Saving…' }));
    try {
      const r = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ item_id: id, answer: { ...a, savedAt: undefined } }) });
      if (!r.ok) throw new Error();
      dirty.current[id] = false;
      setState((s) => ({ ...s, [id]: 'Saved ✓' }));
      setAnswers((cur) => ({ ...cur, [id]: { ...cur[id], savedAt: new Date().toISOString() } }));
    } catch {
      setState((s) => ({ ...s, [id]: "Didn't save. Check your connection; it will retry when you change anything." }));
    }
  }
  function update(id: string, patch: (a: Answer) => Answer) {
    dirty.current[id] = true;
    setAnswers((cur) => {
      const a = patch({ ...(cur[id] ?? {}), f: { ...(cur[id]?.f ?? {}) } });
      a.at = new Date().toISOString();
      if (a.choice) a.label = OPT[a.choice]?.[0];
      return { ...cur, [id]: a };
    });
    setState((s) => ({ ...s, [id]: 'Saving…' }));
    clearTimeout(timers.current[id]);
    timers.current[id] = setTimeout(() => save(id), 700);
  }

  function summary() {
    if (!list) return '';
    return `Starr check-in answers (${list.sent ?? ''})\n\n` + list.items.map((it) => {
      const a = answers[it.id];
      if (!answered(a)) return null;
      const lines = [`${it.title} (${it.where})`];
      if (a!.stage) lines.push('  Stage: ' + (STLABEL[a!.stage] ?? a!.stage));
      if (a!.waiting) lines.push('  Waiting on: ' + (WLABEL[a!.waiting] ?? a!.waiting));
      if (a!.checks && it.checklist) {
        const ticked = it.checklist.filter((c) => a!.checks![c.id]).map((c) => c.label);
        if (ticked.length) lines.push('  Done: ' + ticked.join(', '));
      }
      if (a!.choice) lines.push('  Answer: ' + OPT[a!.choice]?.[0]);
      for (const [k, v] of Object.entries(a!.f ?? {})) {
        if (!v) continue;
        const [g, key] = k.split('.');
        if (g !== 'ask' && g !== a!.choice) continue;
        const label = g === 'ask' ? it.ask?.find((x) => x.id === key)?.label : OPT[g]?.[1].find((x) => x[0] === key)?.[2];
        lines.push(`  ${label ?? key}: ${v}`);
      }
      if (a!.note) lines.push('  Notes: ' + a!.note);
      if (a!.track) lines.push('  Reminders: ' + (a!.track.mode === 'done' ? 'Done — take it off the list'
        : a!.track.mode === 'snooze' ? `Snooze ${a!.track.days ?? 3} days` : 'Keep on the list'));
      return lines.join('\n');
    }).filter(Boolean).join('\n\n');
  }

  // A plain function, not a component: a component defined in here would remount on every keystroke
  // and drop the cursor out of the box being typed in.
  function field(id: string, group: string, q: Q) {
    const [k, type, label, choices] = q;
    const key = `${group}.${k}`;
    const val = answers[id]?.f?.[key] ?? '';
    const name = `${id}__${group}__${k}`;
    const set = (v: string) => update(id, (a) => ({ ...a, f: { ...a.f, [key]: v } }));
    if (type === 'choice') return (
      <div className="f" key={key}><span>{label}</span><div className="ch">
        {(choices ?? []).map((c) => (
          <label key={c}><input type="radio" name={name} checked={val === c} onChange={() => set(c)} />{c}</label>
        ))}
      </div></div>
    );
    return (
      <label className="f" key={key}><span>{label}</span>
        <input type={type} inputMode={type === 'number' ? 'decimal' : undefined} step={type === 'number' ? '0.01' : undefined} value={val} onChange={(e) => set(e.target.value)} />
      </label>
    );
  }

  if (loadError) return <main className="ci"><style dangerouslySetInnerHTML={{ __html: CSS }} /><div className="wrap" style={{ padding: 40 }}><h1>Check-in</h1><p>{loadError}</p></div></main>;
  if (!list) return <main className="ci"><style dangerouslySetInnerHTML={{ __html: CSS }} /><div className="wrap" style={{ padding: 40 }}><p>Loading today&apos;s list…</p></div></main>;

  const n = list.items.length;
  const done = list.items.filter((i) => answered(answers[i.id])).length;
  const secs = SECS.filter((s) => list.items.some((i) => i.sec === s[0]));

  return (
    <main className="ci">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <header className="top"><div className="wrap">
        <h1>Starr jobs: what I need from you</h1>
        <p className="sub">Sent {list.sent}. {list.through}</p>
        <div className="prog"><div className="bar"><i style={{ width: `${n ? (done / n) * 100 : 0}%` }} /></div><span>{done} of {n} answered</span></div>
      </div></header>

      <div className="wrap">
        <div className="howto"><strong>How this works</strong>
          <ol>
            <li>Read what happened on each job. The links open the email in your Yahoo, or the recorded call.</li>
            <li>Tap the answer that fits. Some answers ask one or two more questions.</li>
            <li>Add anything else in the notes box. You can skip the buttons and just write.</li>
          </ol>
          Everything saves as you go, and Jacob sees it right away. You don&apos;t have to finish in one sitting.
        </div>
        {list.warning && <div className="warn"><strong>Heads up: </strong>{list.warning}</div>}
        <nav className="nav">{secs.map((s) => <a key={s[0]} href={`#${s[0]}`}>{s[1]} ({list.items.filter((i) => i.sec === s[0]).length})</a>)}</nav>

        {secs.map(([sid, h, p]) => (
          <section key={sid} id={sid}>
            <h2>{h}</h2><p className="lead">{p}</p>
            {list.items.filter((i) => i.sec === sid).map((it) => {
              const a = answers[it.id] ?? {};
              const fu = a.choice ? OPT[a.choice]?.[1] ?? [] : [];
              const si = stageIdx(a.stage ?? it.stage);
              const curWait = a.waiting ?? it.waiting;
              const trk = a.track?.mode;
              return (
                <article key={it.id} className={`card${answered(a) ? ' done' : ''}`}>
                  <div className="head"><div><h3>{it.title}</h3><p className="where">{it.where}</p></div>
                    <div className="tags"><span className="tag">{it.status}</span>{it.late && <span className="tag late">Late</span>}</div></div>
                  {it.due && <p className="due">{it.due}</p>}
                  {!!it.tl?.length && <ul className="tl">{it.tl.map((e, i) => (
                    <li key={i}><span className="d">{e.d}</span><div><div className="who">{KIND[e.k] ?? e.k} · {e.who}</div><div>{e.t}</div>{linkFor(e.link)}</div></li>
                  ))}</ul>}

                  <div className="prg"><span className="lab">Where is this now? Tap the stage it&apos;s reached.</span>
                    <div className="pipe">{STAGES.map(([k, l], i) => (
                      <button type="button" key={k}
                        className={i === si ? 'on' : i < si ? 'past' : ''}
                        aria-pressed={i === si}
                        onClick={() => update(it.id, (x) => ({ ...x, stage: k }))}>{l}</button>
                    ))}</div>
                  </div>

                  <div className="prg"><span className="lab">Who are we waiting on?</span>
                    <div className="wait">{WAITING.map(([k, l]) => (
                      <button type="button" key={k} className={curWait === k ? 'on' : ''} aria-pressed={curWait === k}
                        onClick={() => update(it.id, (x) => ({ ...x, waiting: k }))}>{l}</button>
                    ))}</div>
                  </div>

                  {!!it.checklist?.length && (
                    <div className="prg"><span className="lab">What&apos;s left? Tap each one that&apos;s done.</span>
                      <div className="cl">{it.checklist.map((c) => {
                        const on = a.checks?.[c.id] ?? c.done ?? false;
                        return (
                          <label key={c.id} className={on ? 'on' : ''}>
                            <input type="checkbox" checked={on}
                              onChange={() => update(it.id, (x) => ({ ...x, checks: { ...x.checks, [c.id]: !on } }))} />{c.label}
                          </label>
                        );
                      })}</div>
                    </div>
                  )}

                  <p className="q">{it.q}</p>
                  {(it.ask ?? []).map((q) => field(it.id, 'ask', [q.id, q.type, q.label, q.choices]))}
                  <div className="opts" style={{ marginTop: it.ask?.length ? 12 : 0 }}>
                    {it.opts.filter((o) => OPT[o]).map((o) => (
                      <label key={o}><input type="radio" name={`${it.id}__choice`} checked={a.choice === o} onChange={() => update(it.id, (x) => ({ ...x, choice: o }))} />{OPT[o][0]}</label>
                    ))}
                  </div>
                  {fu.length > 0 && <div className="fu">{fu.map((q) => field(it.id, a.choice!, q))}</div>}
                  <label className="f note"><span>Your notes (optional)</span>
                    <textarea value={a.note ?? ''} onChange={(e) => update(it.id, (x) => ({ ...x, note: e.target.value }))} />
                  </label>

                  <div className="trk"><span className="lab">Keep this on my follow-up list?</span>
                    <div className="trkb">
                      <button type="button" className={trk === 'keep' ? 'on' : ''} aria-pressed={trk === 'keep'}
                        onClick={() => update(it.id, (x) => ({ ...x, track: { mode: 'keep' } }))}>Keep it on</button>
                      <button type="button" className={trk === 'snooze' ? 'on' : ''} aria-pressed={trk === 'snooze'}
                        onClick={() => update(it.id, (x) => ({ ...x, track: { mode: 'snooze', days: x.track?.days ?? 3 } }))}>Snooze a few days</button>
                      <button type="button" className={trk === 'done' ? 'on done' : ''} aria-pressed={trk === 'done'}
                        onClick={() => update(it.id, (x) => ({ ...x, track: { mode: 'done' } }))}>Done — take it off</button>
                    </div>
                  </div>

                  <div className="st">{state[it.id] ?? (a.savedAt ? `Saved ${when(a.savedAt)}` : '')}</div>
                </article>
              );
            })}
          </section>
        ))}

        <div className="foot">
          <strong>Want a copy?</strong>
          <p>Your answers are already saved. This copies them as text if you&apos;d like to send them somewhere too.</p>
          <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(summary()); setCopied('Copied.'); } catch { setCopied("Copy didn't work on this device."); } }}>Copy all my answers</button> <span className="st">{copied}</span>
        </div>
      </div>
    </main>
  );
}

const CSS = `
.ci{--bg:#f4f8fb;--card:#fff;--ink:#10223a;--mute:#4a5d75;--line:#d5e1ec;--sky:#4fb3e8;--org:#ff7a1a;--ok:#0f7a43;background:var(--bg);color:var(--ink);font:17px/1.55 Inter,system-ui,-apple-system,sans-serif;min-height:100vh;overflow-x:clip}
@media (prefers-color-scheme:dark){.ci{--bg:#0b1726;--card:#13233a;--ink:#e8f0f8;--mute:#a3b4c8;--line:#26405f;--ok:#5fd69a}}
.ci *{box-sizing:border-box;min-width:0}
.ci h1,.ci h2,.ci h3{font-weight:700;line-height:1.1;margin:0}
.ci .wrap{max-width:900px;margin:0 auto;padding:0 16px}
.ci .top{background:var(--sky);color:#10223a;padding:28px 0 24px}
.ci h1{font-size:clamp(30px,6vw,46px)}
.ci .sub{margin:8px 0 0;font-size:18px;color:#10223a}
.ci .top h1{color:#10223a}
.ci .prog{margin-top:18px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-weight:600}
.ci .bar{flex:1 1 220px;height:14px;background:#ffffff99;border-radius:7px;overflow:hidden}
.ci .bar i{display:block;height:100%;background:var(--org);transition:width .3s}
.ci .howto,.ci .warn,.ci .foot{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:20px 0 0}
.ci .howto ol{margin:6px 0 8px;padding-left:22px;list-style:decimal}
.ci .howto li{display:list-item}
.ci .warn{border-left:5px solid var(--org)}
.ci .nav{display:flex;gap:8px;overflow-x:auto;padding:14px 0 4px}
.ci .nav a{flex:none;color:var(--ink);text-decoration:none;border:1px solid var(--line);background:var(--card);padding:8px 14px;border-radius:20px;font-size:15px}
.ci section h2{font-size:28px;margin:34px 0 4px;scroll-margin-top:16px}
.ci .lead{margin:0 0 12px;color:var(--mute)}
.ci .card{background:var(--card);border:2px solid var(--line);border-radius:12px;padding:18px;margin:14px 0}
.ci .card.done{border-color:var(--ok)}
.ci .head{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:flex-start}
.ci .card h3{font-size:23px}
.ci .where{color:var(--mute);margin:4px 0 0}
.ci .tags{display:flex;gap:6px;flex-wrap:wrap}
.ci .tag{font-size:14px;font-weight:600;padding:3px 10px;border-radius:12px;background:#e6f3fb;color:#10223a}
.ci .tag.late{background:var(--org);color:#fff}
.ci .due{font-size:15px;margin:8px 0 0;font-weight:600}
.ci .tl{list-style:none;padding:0;margin:14px 0 0;border-top:1px solid var(--line)}
.ci .tl li{display:grid;grid-template-columns:70px minmax(0,1fr);gap:10px;padding:10px 0;border-bottom:1px solid var(--line)}
.ci .tl .d{font-weight:600}
.ci .tl .who{font-size:14px;color:var(--mute)}
.ci .tl a{font-size:15px;color:#0a6aa8}
@media (prefers-color-scheme:dark){.ci .tl a{color:#7cc8f0}}
.ci .q{font-weight:600;font-size:18px;margin:16px 0 10px}
.ci .opts,.ci .ch{display:flex;flex-wrap:wrap;gap:8px}
.ci .opts label,.ci .ch label{display:flex;align-items:center;gap:8px;min-height:44px;padding:8px 14px;border:2px solid var(--line);border-radius:10px;cursor:pointer;font-size:16px}
.ci .opts input,.ci .ch input{width:20px;height:20px;accent-color:var(--org)}
.ci .opts label:has(input:checked),.ci .ch label:has(input:checked){border-color:var(--org);background:rgba(255,122,26,.12)}
.ci .fu{margin:12px 0 0;padding:12px 14px;border-left:4px solid var(--sky);display:grid;gap:12px}
.ci .prg{margin:14px 0 0}
.ci .lab{display:block;font-weight:600;font-size:15px;color:var(--mute);margin-bottom:7px}
.ci .pipe{display:flex;gap:6px;overflow-x:auto;padding-bottom:4px}
.ci .pipe button{flex:none;font:600 14px Inter,system-ui,sans-serif;min-height:40px;padding:6px 12px;border:2px solid var(--line);border-radius:20px;background:var(--card);color:var(--ink);cursor:pointer}
.ci .pipe button.past{border-color:var(--ok);color:var(--ok)}
.ci .pipe button.past::before{content:"✓ "}
.ci .pipe button.on{border-color:var(--org);background:var(--org);color:#fff}
.ci .wait,.ci .cl,.ci .trkb{display:flex;flex-wrap:wrap;gap:8px}
.ci .wait button,.ci .trkb button{font:600 15px Inter,system-ui,sans-serif;min-height:44px;padding:8px 14px;border:2px solid var(--line);border-radius:10px;background:var(--card);color:var(--ink);cursor:pointer}
.ci .wait button.on,.ci .trkb button.on{border-color:var(--org);background:rgba(255,122,26,.12)}
.ci .trkb button.on.done{border-color:var(--ok);background:rgba(15,122,67,.14);color:var(--ok)}
.ci .cl label{display:flex;align-items:center;gap:8px;min-height:44px;padding:8px 14px;border:2px solid var(--line);border-radius:10px;cursor:pointer;font-size:16px}
.ci .cl label.on{border-color:var(--ok);background:rgba(15,122,67,.1)}
.ci .cl input{width:20px;height:20px;accent-color:var(--ok)}
.ci .trk{margin:16px 0 0;padding-top:14px;border-top:1px dashed var(--line)}
.ci .f{display:block}
.ci .f>span{display:block;font-weight:600;margin-bottom:6px;font-size:16px}
.ci input[type=text],.ci input[type=number],.ci input[type=date],.ci textarea{font:16px Inter,system-ui,sans-serif;padding:10px 12px;border:2px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink);width:100%;max-width:420px}
.ci textarea{max-width:none;min-height:80px;resize:vertical}
.ci :focus-visible{outline:3px solid var(--org);outline-offset:2px}
.ci .note{margin-top:14px}
.ci .st{font-size:14px;color:var(--mute);margin-top:8px;min-height:20px}
.ci .foot{margin:40px 0}
.ci button{font:600 16px Inter,system-ui,sans-serif;min-height:44px;padding:10px 18px;border-radius:10px;border:0;background:var(--org);color:#fff;cursor:pointer}
@media (prefers-reduced-motion:reduce){.ci *{transition:none!important}}
`;
