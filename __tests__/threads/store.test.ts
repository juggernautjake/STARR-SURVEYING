// __tests__/threads/store.test.ts — the thread store's own behaviour (lib/threads/store.ts),
// exercised against a small in-memory fake of the Supabase `.from()` chain.
//
// The matching/transition RULES are proven in model.test.ts; here we prove the STORE wires them to
// the database correctly: it opens a thread when nothing matches, reuses one when something does,
// reopens a resolved thread on an explicit id, is idempotent per source row, and advances the thread
// exactly once per genuinely-new touch.

import { describe, expect, it } from 'vitest';

import {
  appendEvent,
  findOrCreateThread,
  setThreadStatus,
  updateThreadAiState,
} from '@/lib/threads/store';

type Row = Record<string, any>;

/** A tiny stand-in for the Supabase client: enough of the query builder for store.ts, backed by
 *  in-memory arrays. Enforces the (source_table, source_id) unique rule that the real partial index
 *  enforces, so the idempotency path is genuinely tested. */
function makeFake(seed: { threads?: Row[]; thread_events?: Row[] } = {}) {
  const db: Record<string, Row[]> = {
    threads: seed.threads ?? [],
    thread_events: seed.thread_events ?? [],
  };
  let idc = 1;

  function from(table: string) {
    const filters: ((r: Row) => boolean)[] = [];
    let op: 'select' | 'insert' | 'update' = 'select';
    let payload: Row | null = null;
    let projecting = false;
    let orderKey: string | null = null;
    let orderAsc = true;
    let limitN: number | null = null;

    const matchRows = () => db[table].filter((r) => filters.every((f) => f(r)));

    function run(): Promise<{ data: any; error: any }> {
      if (op === 'insert') {
        const row = { ...(payload as Row) };
        if (table === 'thread_events' && row.source_table != null && row.source_id != null) {
          const dup = db[table].some(
            (r) => r.source_table === row.source_table && r.source_id === row.source_id,
          );
          if (dup) return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } });
        }
        if (row.id == null) row.id = `id-${idc++}`;
        db[table].push(row);
        return Promise.resolve({ data: projecting ? [{ id: row.id }] : [row], error: null });
      }
      if (op === 'update') {
        const rows = matchRows();
        for (const r of rows) Object.assign(r, payload);
        return Promise.resolve({ data: rows, error: null });
      }
      let rows = matchRows();
      if (orderKey) {
        const k = orderKey;
        rows = [...rows].sort((a, b) => {
          const av = a[k] ?? '';
          const bv = b[k] ?? '';
          return (av < bv ? -1 : av > bv ? 1 : 0) * (orderAsc ? 1 : -1);
        });
      }
      if (limitN != null) rows = rows.slice(0, limitN);
      return Promise.resolve({ data: rows, error: null });
    }

    const builder: any = {
      select(_cols: string) {
        if (op === 'insert') projecting = true;
        return builder;
      },
      insert(row: Row) {
        op = 'insert';
        payload = row;
        return builder;
      },
      update(patch: Row) {
        op = 'update';
        payload = patch;
        return builder;
      },
      eq(col: string, val: any) {
        filters.push((r) => r[col] === val);
        return builder;
      },
      in(col: string, vals: any[]) {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      order(col: string, o: any) {
        orderKey = col;
        orderAsc = !!o?.ascending;
        return builder;
      },
      limit(n: number) {
        limitN = n;
        return builder;
      },
      maybeSingle() {
        return run().then((res) => ({ data: (res.data as Row[])?.[0] ?? null, error: res.error }));
      },
      single() {
        return run().then((res) => {
          const row = (res.data as Row[])?.[0];
          return { data: row ?? null, error: res.error ?? (row ? null : { message: 'no rows' }) };
        });
      },
      then(resolve: any, reject: any) {
        return run().then(resolve, reject);
      },
    };
    return builder;
  }

  return { from, db } as any;
}

describe('findOrCreateThread', () => {
  it('opens a thread when nothing matches, then reuses it for the same phone', async () => {
    const fake = makeFake();
    const first = await findOrCreateThread(fake, { phone: '(254) 315-1123', name: 'John Smith', subject: 'quote' });
    expect(first.created).toBe(true);
    expect(fake.db.threads).toHaveLength(1);
    expect(fake.db.threads[0].primary_phone).toBe('+12543151123'); // normalised on insert

    const second = await findOrCreateThread(fake, { phone: '254-315-1123' });
    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);
    expect(fake.db.threads).toHaveLength(1);
  });

  it('reopens a resolved thread when an explicit job id matches', async () => {
    const fake = makeFake({
      threads: [{ id: 't-resolved', status: 'resolved', job_id: 'job-9', last_event_at: '2026-12-01T00:00:00Z' }],
    });
    const res = await findOrCreateThread(fake, { jobId: 'job-9' });
    expect(res.created).toBe(false);
    expect(res.id).toBe('t-resolved');
  });

  it('does not reuse a resolved thread by phone alone', async () => {
    const fake = makeFake({
      threads: [{ id: 't-resolved', status: 'resolved', primary_phone: '+12543151123' }],
    });
    const res = await findOrCreateThread(fake, { phone: '2543151123' });
    expect(res.created).toBe(true);
    expect(res.id).not.toBe('t-resolved');
  });
});

describe('appendEvent', () => {
  it('records a touch and advances the thread (inbound reopens, ball on us)', async () => {
    const fake = makeFake({ threads: [{ id: 't1', status: 'waiting', last_event_at: '2026-12-20T00:00:00Z' }] });
    const now = new Date('2026-12-26T18:00:00Z');
    const r = await appendEvent(fake, 't1', { channel: 'sms', direction: 'in', summary: 'called back' }, now);
    expect(r.inserted).toBe(true);
    expect(fake.db.thread_events).toHaveLength(1);
    const t = fake.db.threads[0];
    expect(t.status).toBe('open');
    expect(t.waiting_on).toBe('us');
    expect(t.last_event_at).toBe('2026-12-26T18:00:00.000Z');
  });

  it('is idempotent per source row and does not advance the thread twice', async () => {
    const fake = makeFake({ threads: [{ id: 't1', status: 'open', last_event_at: '2026-12-20T00:00:00Z' }] });
    const src = { sourceTable: 'phone_calls', sourceId: 'call-1' };
    const first = await appendEvent(fake, 't1', { channel: 'call', direction: 'in', ...src }, new Date('2026-12-26T18:00:00Z'));
    expect(first.inserted).toBe(true);

    // Simulate the thread moving on, then a re-sweep tries to attach the SAME call again.
    fake.db.threads[0].status = 'resolved';
    fake.db.threads[0].last_event_at = '2026-12-27T00:00:00Z';
    const again = await appendEvent(fake, 't1', { channel: 'call', direction: 'in', ...src }, new Date('2026-12-28T00:00:00Z'));

    expect(again.inserted).toBe(false);
    expect(fake.db.thread_events).toHaveLength(1); // not duplicated
    expect(fake.db.threads[0].status).toBe('resolved'); // state NOT re-advanced by the duplicate
    expect(fake.db.threads[0].last_event_at).toBe('2026-12-27T00:00:00Z');
  });
});

describe('updateThreadAiState', () => {
  it('merges the AI review into ai_state and stamps the review time', async () => {
    const fake = makeFake({ threads: [{ id: 't1', status: 'open', ai_state: { summary: 'old', urgency: 'low' } }] });
    await updateThreadAiState(fake, 't1', { summary: 'new', next_action: 'call back' }, new Date('2026-12-26T18:00:00Z'));
    const s = fake.db.threads[0].ai_state;
    expect(s.summary).toBe('new');
    expect(s.urgency).toBe('low');
    expect(s.next_action).toBe('call back');
    expect(s.last_reviewed_at).toBe('2026-12-26T18:00:00.000Z');
  });
});

describe('setThreadStatus', () => {
  it('resolves a thread and clears who we are waiting on', async () => {
    const fake = makeFake({ threads: [{ id: 't1', status: 'open', waiting_on: 'us' }] });
    await setThreadStatus(fake, 't1', 'resolved', { waitingOn: null }, new Date('2026-12-26T18:00:00Z'));
    expect(fake.db.threads[0].status).toBe('resolved');
    expect(fake.db.threads[0].waiting_on).toBeNull();
  });
});
