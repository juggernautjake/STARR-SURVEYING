// The office copy of an Ellie call must be answerable: Reply reaches the caller when they gave an
// email, and the office (never noreply@) when they did not. Michael Hayes's quote was lost to this.
import { describe, expect, it } from 'vitest';
import { replyAddress, replyRouting } from '@/lib/receptionist/notify';
import { EMAIL } from '@/lib/seo/business';

describe('Ellie email reply routing', () => {
  it('sends replies to the caller when they gave an email', () => {
    const r = replyRouting(' Michael.Hayes@example.com ', '+15125550100');
    expect(r.replyTo).toBe('Michael.Hayes@example.com');
    expect(r.note).toMatch(/goes to the caller/);
  });

  it('falls back to the office, never noreply, when there is no email', () => {
    const r = replyRouting(undefined, '+15125550100');
    expect(r.replyTo).toBe(EMAIL);
    expect(r.replyTo).not.toMatch(/noreply/i);
    expect(r.note).toMatch(/does NOT reach them/);
    expect(r.note).toMatch(/555/);
  });

  it('rejects things that are not a single address', () => {
    expect(replyAddress('not an email')).toBeNull();
    expect(replyAddress('a@b.com, c@d.com')).toBeNull();
    expect(replyAddress('Bob <bob@x.com>')).toBeNull();
    expect(replyAddress('bob@x.com')).toBe('bob@x.com');
  });
});
