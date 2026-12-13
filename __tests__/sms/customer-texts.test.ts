// __tests__/sms/customer-texts.test.ts — the customer texting rules (Jacob, 2026-12-12: "We don't
// want people getting texts that shouldn't and we don't want to miss people either.")
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { AUTO_REPLY, classifyReply, decide, jobUpdateText, quietUntil, toE164, updatesOfferText, type SmsPreference } from '@/lib/sms/customer-texts';
import { missedCallTextAllowed, MIN_HELD_SECONDS } from '@/lib/sms/missed-call';
import { STAGE_TEXT } from '@/lib/sms/job-updates';
import { DEFAULT_PHONE_OPTIONS } from '@/lib/receptionist/phone-options';

const read = (p: string) => readFileSync(p, 'utf8');
const env = { RECEPTIONIST_OWNER_PHONE: '+12546620077', LEAD_SMS_RECIPIENTS: '+12546620077', TWILIO_PHONE_NUMBER: '+18338426971' };
const noon = new Date('2026-12-14T18:00:00Z'); // 12:00 Central
const pref = (p: Partial<SmsPreference> = {}): SmsPreference => ({ phone: '+12545550123', opted_out: false, job_updates: false, updates_offered_at: null, ...p });
const req = (kind: Parameters<typeof decide>[0]['kind']) => ({ phone: '+12545550123', kind, body: 'x' });

describe('who may be texted', () => {
  it('numbers: US only, never toll-free or our own', () => {
    expect(toE164('(254) 555-0123')).toBe('+12545550123');
    expect(toE164('1-254-555-0123')).toBe('+12545550123');
    expect(toE164('555-0123')).toBeNull();
    expect(decide(req('missed-call'), '+18005550123', { pref: null, lastOfKind: null, now: noon }, env)).toMatchObject({ send: 'no' });
    expect(decide(req('missed-call'), '+12546620077', { pref: null, lastOfKind: null, now: noon }, env)).toMatchObject({ send: 'no' });
    expect(decide(req('missed-call'), null, { pref: null, lastOfKind: null, now: noon }, env)).toMatchObject({ send: 'no' });
  });
  it('STOP blocks every kind, even the link Ellie offered', () => {
    for (const k of ['missed-call', 'caller-link', 'updates-offer', 'job-ready'] as const) {
      expect(decide(req(k), '+12545550123', { pref: pref({ opted_out: true, job_updates: true }), lastOfKind: null, now: noon }, env)).toEqual({ send: 'no', reason: 'opted out (STOP)' });
    }
  });
  it('missed-call: once a month per number', () => {
    expect(decide(req('missed-call'), '+12545550123', { pref: null, lastOfKind: null, now: noon }, env)).toEqual({ send: 'now' });
    expect(decide(req('missed-call'), '+12545550123', { pref: null, lastOfKind: '2026-12-01T00:00:00Z', now: noon }, env)).toMatchObject({ send: 'no' });
    expect(decide(req('missed-call'), '+12545550123', { pref: null, lastOfKind: '2026-11-01T00:00:00Z', now: noon }, env)).toEqual({ send: 'now' });
  });
  it('job updates only with consent; the offer only once', () => {
    expect(decide(req('job-field-started'), '+12545550123', { pref: null, lastOfKind: null, now: noon }, env)).toMatchObject({ send: 'no', reason: 'has not asked for job updates' });
    expect(decide(req('job-field-started'), '+12545550123', { pref: pref({ job_updates: true }), lastOfKind: null, now: noon }, env)).toEqual({ send: 'now' });
    expect(decide(req('updates-offer'), '+12545550123', { pref: null, lastOfKind: null, now: noon }, env)).toEqual({ send: 'now' });
    expect(decide(req('updates-offer'), '+12545550123', { pref: pref({ updates_offered_at: '2026-01-01T00:00:00Z' }), lastOfKind: null, now: noon }, env)).toMatchObject({ send: 'no' });
    expect(decide(req('updates-offer'), '+12545550123', { pref: pref({ job_updates: true }), lastOfKind: null, now: noon }, env)).toMatchObject({ send: 'no' });
  });
});

describe('quiet hours: 8 PM to 8 AM Central', () => {
  it('daytime sends now; evening and early morning wait for 8 AM', () => {
    expect(quietUntil(noon)).toBeNull();
    expect(quietUntil(new Date('2026-12-15T03:30:00Z'))?.toISOString()).toBe('2026-12-15T14:00:00.000Z'); // 9:30 PM CST → 8 AM next day
    expect(quietUntil(new Date('2026-12-15T11:00:00Z'))?.toISOString()).toBe('2026-12-15T14:00:00.000Z'); // 5 AM → 8 AM same day
    expect(quietUntil(new Date('2026-07-15T02:00:00Z'))?.toISOString()).toBe('2026-07-15T13:00:00.000Z'); // 9 PM CDT → 8 AM CDT
    expect(quietUntil(new Date('2026-12-15T14:00:00Z'))).toBeNull(); // 8:00 sharp
    expect(quietUntil(new Date('2026-12-15T01:59:00Z'))).toBeNull(); // 7:59 PM
  });
  it("a held text waits; Ellie's mid-call link ignores the clock", () => {
    const late = new Date('2026-12-15T03:30:00Z');
    expect(decide(req('missed-call'), '+12545550123', { pref: null, lastOfKind: null, now: late }, env)).toMatchObject({ send: 'later' });
    expect(decide({ ...req('caller-link'), ignoreQuietHours: true }, '+12545550123', { pref: null, lastOfKind: null, now: late }, env)).toEqual({ send: 'now' });
  });
});

describe('replies', () => {
  it('carrier keywords, and YES / NO for the offer', () => {
    for (const s of ['STOP', 'stop ', 'Unsubscribe', 'STOPALL', 'cancel', 'Quit.', 'opt out']) expect(classifyReply(s), s).toBe('stop');
    for (const s of ['START', 'unstop']) expect(classifyReply(s)).toBe('start');
    expect(classifyReply('HELP')).toBe('help');
    for (const s of ['Yes', 'Y', 'yes please!', 'Sure']) expect(classifyReply(s)).toBe('yes');
    for (const s of ['No', 'no thanks']) expect(classifyReply(s)).toBe('no');
    // A sentence is a message for Hank, even with a keyword inside it.
    expect(classifyReply("please don't stop by until friday")).toBe('other');
    expect(classifyReply('yes the gate code is 1234')).toBe('other');
  });
  it('the inbound route records STOP and never answers it', () => {
    const route = read('app/api/twilio/sms/route.ts');
    expect(route).toContain('handleInboundText');
    expect(route).not.toMatch(/We got your message and will reply during business hours/);
    expect(read('lib/sms/customer-texts.ts')).toMatch(/if \(kind === 'stop'\) \{[\s\S]*?return \{ reply: null/);
  });
});

describe('the words', () => {
  it('every customer text offers STOP, and the missed-call text fits one message', () => {
    expect(DEFAULT_PHONE_OPTIONS.hangupTextBack).toBe(true);
    expect(DEFAULT_PHONE_OPTIONS.hangupTextBackWording.length).toBeLessThanOrEqual(160);
    expect(updatesOfferText('12 Oak St')).toMatch(/Reply YES\. Reply STOP to opt out\.$/);
    expect(AUTO_REPLY).toMatch(/STOP/);
    for (const k of Object.values(STAGE_TEXT)) expect(jobUpdateText(k, '12 Oak St', 'https://x.test/portal/t')).toMatch(/12 Oak St[\s\S]*STOP to opt out\.$/);
  });
  it('the ready text says where the documents and invoice are', () => {
    expect(jobUpdateText('job-ready', '12 Oak St', 'https://x.test/portal/t')).toMatch(/documents and invoice here: https:\/\/x\.test\/portal\/t/);
    expect(jobUpdateText('job-ready', '12 Oak St', null)).toMatch(/Call \(833\) 842-6971 for your documents and invoice/);
  });
  it('the stages that text', () => {
    expect(STAGE_TEXT).toEqual({ fieldwork: 'job-field-started', drawing: 'job-field-done', delivery: 'job-office-done', completed: 'job-ready' });
  });
});

describe('which unanswered calls get the missed-call text', () => {
  const call = { from_number: '+12545550123', is_test: false, answered_by: 'none' as never, duration_seconds: 22, screened_as: 'rang', caller_verdict: 'hangup' };
  it('a real caller who waited', () => expect(missedCallTextAllowed(call)).toBe(true));
  it('not a misdial, a test, a robocall, spam, a screened number, or a call someone took', () => {
    expect(missedCallTextAllowed({ ...call, duration_seconds: MIN_HELD_SECONDS - 1 })).toBe(false);
    expect(missedCallTextAllowed({ ...call, is_test: true })).toBe(false);
    expect(missedCallTextAllowed({ ...call, caller_verdict: 'robocall' })).toBe(false);
    expect(missedCallTextAllowed({ ...call, caller_verdict: 'spam' })).toBe(false);
    expect(missedCallTextAllowed({ ...call, screened_as: 'blocked' })).toBe(false);
    expect(missedCallTextAllowed({ ...call, screened_as: 'voicemail' })).toBe(false);
    expect(missedCallTextAllowed({ ...call, answered_by: 'ai' as never })).toBe(false);
  });
  it('sent from the one place every unanswered call ends', () => {
    expect(read('app/api/twilio/status/route.ts')).toContain("kind: 'missed-call'");
    expect(read('app/api/twilio/receptionist/after-dial/route.ts')).not.toContain('sendHangupTextBack');
  });
});

describe('wiring', () => {
  it('stage moves, issued deliverables and accepted proposals reach the job texts', () => {
    expect(read('app/api/admin/jobs/stages/route.ts')).toContain('jobStageTexts');
    expect(read('app/api/admin/deliverables/route.ts')).toContain('jobReadyText');
    expect(read('app/api/public/proposal/[token]/route.ts')).toContain('jobStageTexts');
  });
  it('the web form box is recorded as consent; overnight texts are released by the sweep', () => {
    expect(read('app/api/contact/route.ts')).toContain("job_updates_source: 'web-form'");
    expect(read('app/api/cron/receptionist-transcripts/route.ts')).toContain('flushQueuedTexts');
    expect(read('app/api/elevenlabs/tools/text-link/route.ts')).toContain("kind: 'caller-link'");
  });
  it('the office cannot override a STOP', () => {
    expect(read('app/api/admin/jobs/[id]/texts/route.ts')).toMatch(/opted_out && body\.job_updates[\s\S]*409/);
  });
});
