// __tests__/twilio/phone-fixes.test.ts — the 2026-12-12 phone-line fixes (CALL-SYSTEM-REVIEW.md).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { DEFAULT_PHONE_OPTIONS, busyLine, isBusy, parseBusyCommand, phoneOptionsFrom } from '@/lib/receptionist/phone-options';
import { ringTextBody, techAlertRecipients, textableCaller, whisperFor } from '@/lib/receptionist/phone-texts';
import { buildCallbackList, callbackListText, deadlineOf, parseDone, shortName, type CallbackLead } from '@/lib/receptionist/callback-list';
import { isExistingClientCall, isNewEnquiry, leadInputFromCall } from '@/lib/receptionist/call-lead';
import { callerLinkText, pickTextNumber, toolsToken, validToolsToken } from '@/lib/receptionist/agent-tools';
import { AGENT_TESTS } from '@/lib/receptionist/agent-tests';
import { parseAnalysis } from '@/lib/receptionist/analysis';
import type { PhoneCall } from '@/lib/receptionist/calls';

const read = (p: string) => readFileSync(p, 'utf8');

describe('phone options', () => {
  it('fail safe: garbage or nothing gives the defaults; the approved text-back says STOP and fits one text', () => {
    expect(phoneOptionsFrom(null)).toEqual(DEFAULT_PHONE_OPTIONS);
    expect(phoneOptionsFrom('x')).toEqual(DEFAULT_PHONE_OPTIONS);
    expect(DEFAULT_PHONE_OPTIONS.hangupTextBackWording).toMatch(/Reply STOP to opt out\.$/);
    expect(DEFAULT_PHONE_OPTIONS.hangupTextBackWording.length).toBeLessThanOrEqual(160);
    expect(phoneOptionsFrom({ passCallerId: false, busyUntil: 'not a date' })).toMatchObject({ passCallerId: false, busyUntil: null });
  });
  it('busy is a time in the future', () => {
    const now = new Date('2026-12-14T16:00:00Z');
    expect(isBusy({ busyUntil: '2026-12-14T17:00:00Z' }, now)).toBe(true);
    expect(isBusy({ busyUntil: '2026-12-14T15:00:00Z' }, now)).toBe(false);
    expect(busyLine({ busyUntil: '2026-12-14T17:00:00Z', busyNote: 'on a job site' }, now)).toMatch(/BUSY until about 11:00 a\.m\. Central \(on a job site\)/);
  });
});

describe('the BUSY text command', () => {
  const now = new Date('2026-12-14T16:00:00Z'); // Monday 10:00 a.m. Central
  const until = (t: string) => { const c = parseBusyCommand(t, now); return c && c.kind === 'busy' ? c.until.toISOString() : c?.kind ?? null; };
  it('defaults, durations and clock times', () => {
    expect(until('BUSY')).toBe('2026-12-14T18:00:00.000Z');
    expect(until('busy 45m')).toBe('2026-12-14T16:45:00.000Z');
    expect(until('Busy 3h')).toBe('2026-12-14T19:00:00.000Z');
    expect(until('BUSY until 4')).toBe('2026-12-14T22:00:00.000Z'); // 4 p.m. Central
    expect(until('busy until 4:30pm')).toBe('2026-12-14T22:30:00.000Z');
    expect(until('BUSY today')).toBe('2026-12-15T00:00:00.000Z'); // 6 p.m. Central
    expect(until('busy until 9am')).toBe('2026-12-15T15:00:00.000Z'); // tomorrow, already past
  });
  it('notes, FREE, and things that are not commands', () => {
    const c = parseBusyCommand('BUSY 2h - doctor', now);
    expect(c && c.kind === 'busy' && c.note).toBe('doctor');
    const d = parseBusyCommand('busy on a job site', now);
    expect(d && d.kind === 'busy' && d.note).toBe('on a job site');
    expect(parseBusyCommand('FREE', now)).toEqual({ kind: 'free' });
    expect(parseBusyCommand('back', now)).toEqual({ kind: 'free' });
    expect(parseBusyCommand('call me', now)).toBeNull();
    expect(parseBusyCommand('busy 99h', now)).toBeNull();
  });
});

describe('ring text and whisper', () => {
  it('gives the number Hank kept asking for, and the name when on file', () => {
    expect(ringTextBody('+12545550123', null)).toMatch(/\(254\) 555-0123/);
    const known = { name: 'Jack Fuller', relationship: 'customer', enquiries: [{ when: '2026-11-01', service: 'boundary survey', address: '12 Oak St', name: null }] } as never;
    expect(ringTextBody('+12545550123', known)).toMatch(/Jack Fuller \(\(254\) 555-0123\) - last called about boundary survey at 12 Oak St/);
    expect(whisperFor(null)).toBe('Starr Surveying call. Press any key to accept.');
    expect(whisperFor({ name: 'Jack Fuller' } as never)).toBe('Starr Surveying call from Jack Fuller. Press any key to accept.');
  });
  it('never texts toll-free numbers or our own phones', () => {
    const env = { RECEPTIONIST_OWNER_PHONE: '+12546620077', LEAD_SMS_RECIPIENTS: '+12546620077,+12543151123', TWILIO_PHONE_NUMBER: '+18338426971' };
    expect(textableCaller('+12545550123', env)).toBe(true);
    expect(textableCaller('+18005550123', env)).toBe(false);
    expect(textableCaller('+12543151123', env)).toBe(false);
    expect(techAlertRecipients(env)).toEqual(['+12543151123']);
  });
});

describe('the 7 AM callback list', () => {
  const now = new Date('2026-12-14T13:00:00Z');
  const lead = (over: Partial<CallbackLead>): CallbackLead => ({ id: 'x', name: 'Caller (254) 555-0000', phone: '+12545550000', survey_type: null, property_address: null, city: null, notes: null, created_at: '2026-12-10T15:00:00Z', status: 'new', ...over });
  it('deadlines first, then the oldest; numbered for DONE', () => {
    const items = buildCallbackList([
      lead({ id: 'a', name: 'Arjun Desai', created_at: '2026-12-01T15:00:00Z' }),
      lead({ id: 'b', name: 'Charles Cole', notes: 'Ref: PH\nDeadline: closing Fri Dec 18', created_at: '2026-12-12T15:00:00Z' }),
      lead({ id: 'c', name: 'Nobody', status: 'contacted' }),
    ], now);
    expect(items.map((i) => i.id)).toEqual(['b', 'a']);
    expect(items[0].line).toMatch(/^Charles C\. \(254\) 555-0000 - DUE: closing Fri Dec 18 \[1d\]$/);
    const text = callbackListText(items, 2, now);
    expect(text).toMatch(/1\. Charles C\./);
    expect(text).toMatch(/Reply DONE 1/);
  });
  it('helpers', () => {
    expect(deadlineOf('x\nDeadline: permit Oct 1\ny')).toBe('permit Oct 1');
    expect(shortName('Caller (254) 555-0000')).toBe('Caller');
    expect(shortName('Mary Ann Smith')).toBe('Mary S.');
    expect(parseDone('DONE 2')).toEqual([2]);
    expect(parseDone('done 1 3, 3')).toEqual([1, 3]);
    expect(parseDone('done')).toBeNull();
    expect(parseDone('call 2')).toBeNull();
  });
});

describe('calls become leads', () => {
  const base = { id: 'c1', call_sid: 'CA1', from_number: '+12545550123', started_at: '2026-12-08T15:00:00Z', is_test: false, lead_id: null, service: null, caller_name: null, caller_email: null, callback_number: null, property_address: null, acres: null, summary: null, details: null, answered_by: 'owner' } as unknown as PhoneCall;
  const analysed = (a: Partial<NonNullable<PhoneCall['analysis']>>) => ({ ...base, analysis: { summary: 'Wants a survey', caller_type: 'customer', intent: '', urgency: 'normal', sentiment: 'neutral', action_items: [], follow_up: '', ...a } }) as PhoneCall;
  it('only customer calls with a job; existing clients are linked, never new', () => {
    expect(isNewEnquiry(analysed({ suggested_project: { name: 'Boundary - 12 Oak' } }))).toBe(true);
    expect(isNewEnquiry(analysed({ suggested_project: null }))).toBe(false);
    expect(isNewEnquiry(analysed({ caller_type: 'spam', suggested_project: { name: 'x' } }))).toBe(false);
    expect(isNewEnquiry({ ...analysed({ suggested_project: { name: 'x' } }), is_test: true })).toBe(false);
    expect(isExistingClientCall(analysed({ caller_type: 'existing_client' }))).toBe(true);
  });
  it('the lead carries the deadline line the morning list reads', () => {
    const input = leadInputFromCall(analysed({ deadline: 'closing Dec 18', suggested_project: { name: 'B&I', address: '2104 Roselle Dr, Temple' }, contact: { name: 'Charles Cole', phone: null, email: null, address: null, property_id: null, acres: null, service: null } }));
    expect(input.name).toBe('Charles Cole');
    expect(input.propertyAddress).toBe('2104 Roselle Dr, Temple');
    expect(deadlineOf(input.projectDetails ?? null)).toBe('closing Dec 18');
    expect(input.projectDetails).toMatch(/Hank answered/);
  });
});

describe("Ellie's text-link tool", () => {
  it('token round-trips and refuses strangers', () => {
    const env = { TWILIO_AUTH_TOKEN: 'secret' };
    const t = toolsToken(env)!;
    expect(validToolsToken(t, env)).toBe(true);
    expect(validToolsToken('nope', env)).toBe(false);
    expect(validToolsToken(t, {})).toBe(false);
  });
  it('texts the spoken number if given, else the caller id; never reads the link aloud', () => {
    expect(pickTextNumber('254 555 0123', '+12545550999')).toBe('+12545550123');
    expect(pickTextNumber('', '+12545550999')).toBe('+12545550999');
    expect(pickTextNumber('', '')).toBeNull();
    expect(callerLinkText('deed and photos', 'https://x.test')).toMatch(/documents or photos for Hank here: https:\/\/x\.test\/contact/);
  });
  it('the prompt tells her when to use it, and the script registers it', () => {
    const prompt = read('lib/receptionist/agent-prompt.ts');
    expect(prompt).toContain('text_caller_link');
    expect(prompt).toMatch(/after two tries/);
    expect(prompt).toMatch(/next year/);
    expect(read('scripts/elevenlabs-agent.mjs')).toContain("name: 'text_caller_link'");
  });
});

describe('the receptionist report card in the analysis', () => {
  it('parses a review and drops a bad one', () => {
    const base = { summary: 's', caller_type: 'customer', intent: '', urgency: 'normal', sentiment: 'neutral', action_items: [], follow_up: '' };
    const a = parseAnalysis(JSON.stringify({ ...base, receptionist_review: { score: 3, went_well: 'warm', should_have: ['offer the text link after two tries'] } }));
    expect(a?.receptionist_review).toEqual({ score: 3, went_well: 'warm', should_have: ['offer the text link after two tries'] });
    expect(parseAnalysis(JSON.stringify({ ...base, receptionist_review: { score: 9 } }))?.receptionist_review).toBeNull();
  });
});

describe('the test callers', () => {
  it('every test names the real call or rule behind it, and names are unique', () => {
    expect(AGENT_TESTS.length).toBeGreaterThanOrEqual(10);
    for (const t of AGENT_TESTS) expect(t.why.length, t.name).toBeGreaterThan(10);
    expect(new Set(AGENT_TESTS.map((t) => t.name)).size).toBe(AGENT_TESTS.length);
  });
});

describe('the routes are wired', () => {
  it("Hank's leg no longer forces the business number when passCallerId is on", () => {
    const entry = read('app/api/twilio/receptionist/route.ts');
    expect(entry).toContain("callerId: options.passCallerId ? '' : (params.To ?? '')");
    expect(entry).toContain('sendRingText');
    expect(entry).toContain('isBusy(options)');
  });
  it('after-dial says the bridge line and handles a refused dial; the status route sends the missed-call text', () => {
    const ad = read('app/api/twilio/receptionist/after-dial/route.ts');
    expect(ad).toContain('BRIDGE_LINE');
    expect(ad).toContain('handleOwnerDialFailure');
    expect(read('app/api/twilio/status/route.ts')).toContain('missedCallTextAllowed');
    expect(read('app/api/twilio/receptionist/agent-ended/route.ts')).toContain('maybeAlertAgentOutage');
  });
  it('the sweep makes leads and the morning list is scheduled', () => {
    expect(read('app/api/cron/receptionist-transcripts/route.ts')).toContain('autoLeadCalls');
    const v = JSON.parse(read('vercel.json')) as { crons: Array<{ path: string }> };
    expect(v.crons.map((c) => c.path)).toContain('/api/cron/callback-list');
  });
});

describe('are texts actually arriving', () => {
  it('counts only outbound, and failures by error code', async () => {
    const { summariseDelivery } = await import('@/lib/receptionist/phone-texts');
    const s = summariseDelivery([
      { direction: 'outbound-api', status: 'undelivered', error_code: 30034 },
      { direction: 'outbound-api', status: 'undelivered', error_code: 30034 },
      { direction: 'outbound-reply', status: 'delivered' },
      { direction: 'inbound', status: 'received' },
    ]);
    expect(s).toEqual({ total: 3, delivered: 1, failed: 2, codes: { '30034': 2 } });
  });
  it('the morning cron checks delivery and the list is emailed too', () => {
    expect(read('app/api/cron/callback-list/route.ts')).toContain('checkSmsDelivery');
    expect(read('lib/receptionist/callback-list.ts')).toContain('emailOffice');
  });
});
