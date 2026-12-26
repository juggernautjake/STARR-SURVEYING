// __tests__/threads/model.test.ts — the pure rules of the thread model (lib/threads/model.ts).
//
// What has to be true for a unified thread to be trustworthy:
//   1. An inbound touch lands on the RIGHT thread — strong ids (job/lead) win, a phone/email reuses a
//      live thread, and a bare name NEVER merges two people.
//   2. A closed issue is not silently reopened by an unrelated handle match, but an explicit id does
//      reopen it.
//   3. Status and "who we're waiting on" move correctly as events land, and time never runs backwards.

import { describe, expect, it } from 'vitest';

import {
  matchThread,
  mergeAiState,
  nextThreadState,
  normalizeEmail,
  normalizePhone,
  type Thread,
} from '@/lib/threads/model';

const thread = (over: Partial<Thread>): Thread => ({ id: 'x', status: 'open', ...over });

describe('normalizePhone', () => {
  it('turns a US 10-digit number into E.164', () => {
    expect(normalizePhone('(254) 315-1123')).toBe('+12543151123');
    expect(normalizePhone('254.315.1123')).toBe('+12543151123');
  });
  it('accepts a leading 1', () => {
    expect(normalizePhone('1 254 315 1123')).toBe('+12543151123');
  });
  it('rejects junk, short numbers and N11/0/1 leading digits', () => {
    expect(normalizePhone('')).toBeNull();
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('(123) 456-7890')).toBeNull(); // area code starts with 1
    expect(normalizePhone(null)).toBeNull();
  });
});

describe('normalizeEmail', () => {
  it('lower-cases and trims a real address', () => {
    expect(normalizeEmail('  Hank@Starr-Surveying.COM ')).toBe('hank@starr-surveying.com');
  });
  it('rejects a non-address', () => {
    expect(normalizeEmail('not an email')).toBeNull();
    expect(normalizeEmail('')).toBeNull();
  });
});

describe('matchThread', () => {
  it('matches on job id even when the thread is resolved', () => {
    const t = thread({ id: 't1', status: 'resolved', job_id: 'job-9' });
    expect(matchThread([t], { jobId: 'job-9' })).toBe('t1');
  });

  it('matches on lead id', () => {
    const t = thread({ id: 't2', lead_id: 'lead-5' });
    expect(matchThread([t], { leadId: 'lead-5' })).toBe('t2');
  });

  it('reuses a live thread by phone, in any format', () => {
    const t = thread({ id: 't3', primary_phone: '+12543151123' });
    expect(matchThread([t], { phone: '(254) 315-1123' })).toBe('t3');
  });

  it('does NOT reuse a resolved/snoozed thread by phone', () => {
    const resolved = thread({ id: 't4', status: 'resolved', primary_phone: '+12543151123' });
    expect(matchThread([resolved], { phone: '2543151123' })).toBeNull();
  });

  it('matches by email among live threads', () => {
    const t = thread({ id: 't5', status: 'waiting', primary_email: 'a@b.com' });
    expect(matchThread([t], { email: 'A@B.com' })).toBe('t5');
  });

  it('never merges on name alone', () => {
    const t = thread({ id: 't6', contact_name: 'John Smith' });
    expect(matchThread([t], { name: 'John Smith' })).toBeNull();
  });

  it('prefers a strong id over a weaker handle match', () => {
    const byPhone = thread({ id: 'weak', primary_phone: '+12543151123' });
    const byJob = thread({ id: 'strong', job_id: 'job-1' });
    expect(matchThread([byPhone, byJob], { jobId: 'job-1', phone: '2543151123' })).toBe('strong');
  });

  it('among equal phone matches, the most recently active wins', () => {
    const older = thread({ id: 'old', primary_phone: '+12543151123', last_event_at: '2026-12-01T00:00:00Z' });
    const newer = thread({ id: 'new', primary_phone: '+12543151123', last_event_at: '2026-12-20T00:00:00Z' });
    expect(matchThread([older, newer], { phone: '2543151123' })).toBe('new');
  });

  it('returns null when nothing matches', () => {
    expect(matchThread([], { phone: '2543151123' })).toBeNull();
  });
});

describe('nextThreadState', () => {
  const now = new Date('2026-12-26T18:00:00Z');

  it('advances last_event_at and never runs it backwards', () => {
    const t = thread({ last_event_at: '2026-12-26T19:00:00Z' }); // already later than `now`
    const patch = nextThreadState(t, { channel: 'note' }, now);
    expect(patch.last_event_at).toBe('2026-12-26T19:00:00.000Z');
  });

  it('an inbound touch reopens a waiting thread and puts the ball on us', () => {
    const t = thread({ status: 'waiting' });
    const patch = nextThreadState(t, { channel: 'sms', direction: 'in' }, now);
    expect(patch.status).toBe('open');
    expect(patch.waiting_on).toBe('us');
  });

  it('an outbound touch waits on the customer but does not resolve the thread', () => {
    const t = thread({ status: 'open' });
    const patch = nextThreadState(t, { channel: 'email', direction: 'out' }, now);
    expect(patch.waiting_on).toBe('customer');
    expect(patch.status).toBeUndefined(); // unchanged — closing is a human decision
  });

  it('a note touches only the timestamp', () => {
    const t = thread({ status: 'open' });
    const patch = nextThreadState(t, { channel: 'note' }, now);
    expect(patch.status).toBeUndefined();
    expect(patch.waiting_on).toBeUndefined();
    expect(patch.last_event_at).toBe('2026-12-26T18:00:00.000Z');
  });
});

describe('mergeAiState', () => {
  it('merges new fields over old and stamps the review time', () => {
    const now = new Date('2026-12-26T18:00:00Z');
    const merged = mergeAiState({ summary: 'old', urgency: 'low' }, { summary: 'new', next_action: 'call back' }, now);
    expect(merged.summary).toBe('new');
    expect(merged.urgency).toBe('low'); // preserved
    expect(merged.next_action).toBe('call back');
    expect(merged.last_reviewed_at).toBe('2026-12-26T18:00:00.000Z');
  });
});
