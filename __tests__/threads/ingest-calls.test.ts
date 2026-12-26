// __tests__/threads/ingest-calls.test.ts — mapping analysed phone calls onto threads
// (lib/threads/ingest-calls.ts).
//
// The pure mappers decide what becomes a thread and what is skipped; ingestCall/sweepCalls wire them
// through the store. The fake below is a sibling of the one in store.test.ts, extended with the
// `.not()`/`.gte()` the call sweep uses; it enforces the (source_table, source_id) unique rule so the
// re-sweep idempotency is genuinely exercised.

import { describe, expect, it } from 'vitest';

import {
  callToAiState,
  callToEvent,
  callToThreadSeed,
  ingestCall,
  sweepCalls,
  type CallRow,
} from '@/lib/threads/ingest-calls';

type Row = Record<string, any>;

function makeFake(seed: Record<string, Row[]> = {}) {
  const db: Record<string, Row[]> = { threads: [], thread_events: [], phone_calls: [], ...seed };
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
          if (db[table].some((r) => r.source_table === row.source_table && r.source_id === row.source_id)) {
            return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } });
          }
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
      select(_c: string) {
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
      not(col: string, _op: string, _val: any) {
        filters.push((r) => r[col] != null); // only `.not(col,'is',null)` is used
        return builder;
      },
      gte(col: string, val: any) {
        filters.push((r) => (r[col] ?? '') >= val);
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

const customerCall = (over: Partial<CallRow> = {}): CallRow => ({
  id: 'call-1',
  direction: 'inbound',
  from_number: '+12543151123',
  callback_number: '2543151123',
  caller_name: 'John Smith',
  kind: 'customer',
  summary: 'John wants a boundary survey on 5 acres in Belton; closing Friday.',
  analysis: {
    caller_type: 'customer',
    intent: 'boundary survey quote',
    urgency: 'high',
    deadline: 'closing Fri',
    action_items: ['Call John back with a quote'],
    questions_asked: ['How much for 5 acres?'],
    contact: { name: 'John Smith', phone: '2543151123', email: 'john@example.com' },
  },
  lead_id: null,
  started_at: '2026-12-26T15:00:00Z',
  ...over,
});

describe('callToThreadSeed', () => {
  it('builds a seed from a customer call, preferring the callback number', () => {
    const seed = callToThreadSeed(customerCall());
    expect(seed).not.toBeNull();
    expect(seed!.phone).toBe('2543151123');
    expect(seed!.name).toBe('John Smith');
    expect(seed!.subject).toBe('boundary survey quote');
  });

  it('skips spam and personal calls', () => {
    expect(callToThreadSeed(customerCall({ analysis: { caller_type: 'spam' } }))).toBeNull();
    expect(callToThreadSeed(customerCall({ kind: 'personal', analysis: null }))).toBeNull();
  });

  it('skips a call with no phone, email or lead to route it by', () => {
    expect(
      callToThreadSeed({ id: 'c', kind: 'unknown', summary: 'hung up', from_number: null, callback_number: null }),
    ).toBeNull();
  });
});

describe('callToEvent / callToAiState', () => {
  it('maps an inbound call to an in event from the customer', () => {
    const ev = callToEvent(customerCall());
    expect(ev.channel).toBe('call');
    expect(ev.direction).toBe('in');
    expect(ev.actor).toBe('customer');
    expect(ev.sourceTable).toBe('phone_calls');
    expect(ev.sourceId).toBe('call-1');
    expect(ev.meta?.urgency).toBe('high');
  });

  it('maps an outbound call to an out event from Hank', () => {
    const ev = callToEvent(customerCall({ direction: 'outbound' }));
    expect(ev.direction).toBe('out');
    expect(ev.actor).toBe('Hank');
  });

  it('maps the call analysis onto ai_state', () => {
    const s = callToAiState(customerCall());
    expect(s.urgency).toBe('high');
    expect(s.next_action).toBe('Call John back with a quote');
    expect(s.open_questions).toEqual(['How much for 5 acres?']);
  });
});

describe('ingestCall', () => {
  it('opens a thread, records the call, and seeds ai_state', async () => {
    const fake = makeFake();
    const r = await ingestCall(fake, customerCall());
    expect(r).not.toBeNull();
    expect(r!.created).toBe(true);
    expect(r!.inserted).toBe(true);
    expect(fake.db.threads).toHaveLength(1);
    expect(fake.db.thread_events).toHaveLength(1);
    expect(fake.db.threads[0].ai_state.next_action).toBe('Call John back with a quote');
    expect(fake.db.threads[0].last_event_at).toBe('2026-12-26T15:00:00.000Z');
  });

  it('is idempotent: re-ingesting the same call adds nothing and does not rewrite ai_state', async () => {
    const fake = makeFake();
    await ingestCall(fake, customerCall());
    fake.db.threads[0].ai_state = { summary: 'edited by a human' }; // someone curated it
    const again = await ingestCall(fake, customerCall());
    expect(again!.inserted).toBe(false);
    expect(fake.db.thread_events).toHaveLength(1);
    expect(fake.db.threads[0].ai_state.summary).toBe('edited by a human'); // untouched
  });

  it('returns null and writes nothing for a skipped call', async () => {
    const fake = makeFake();
    const r = await ingestCall(fake, customerCall({ analysis: { caller_type: 'spam' } }));
    expect(r).toBeNull();
    expect(fake.db.threads).toHaveLength(0);
  });
});

describe('sweepCalls', () => {
  it('threads the analysed customer calls and skips spam, idempotently', async () => {
    const fake = makeFake({
      phone_calls: [
        customerCall({ id: 'c1', callback_number: '2543151123' }),
        customerCall({ id: 'c2', callback_number: '9365550100', caller_name: 'Mary Lou', analysis: { caller_type: 'customer', intent: 'ALTA survey' } }),
        customerCall({ id: 'c3', analysis: { caller_type: 'spam' }, summary: 'robocall' }),
      ],
    });
    const first = await sweepCalls(fake, { now: new Date('2026-12-26T18:00:00Z') });
    expect(first.scanned).toBe(3);
    expect(first.threaded).toBe(2); // spam skipped
    expect(first.created).toBe(2);
    expect(fake.db.threads).toHaveLength(2);

    const second = await sweepCalls(fake, { now: new Date('2026-12-26T18:30:00Z') });
    expect(second.created).toBe(0); // nothing new
    expect(fake.db.thread_events).toHaveLength(2); // no duplicates
  });
});
