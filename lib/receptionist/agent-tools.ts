// lib/receptionist/agent-tools.ts — the server tools Ellie can call mid-conversation (ElevenLabs
// "webhook" tools), and the token that proves a request came from her.
//
// text_caller_link (2026-12-12 call review): on 12/8 a caller with twelve properties and a 90-day
// loan window spent six tries spelling an email address to Ellie and it was never captured. Spoken
// email is the field voice agents get wrong most (the prompt's own research note says ~60% missed).
// Now, after a second failed try — or whenever a caller has papers, a survey plat or photos to send —
// Ellie texts them a link to the website's request form, where they type it and attach files.
//
// The token is derived from TWILIO_AUTH_TOKEN with its own salt, the same way and for the same reason
// as the conversation-init token (./agent-init.ts): scripts/elevenlabs-agent.mjs on the owner's
// machine must compute the identical value, and that secret is the one both sides already have.
import { createHash, timingSafeEqual } from 'node:crypto';
import { BUSINESS_NAME, SITE_URL } from '@/lib/seo/business';

const TOOLS_SALT = 'elevenlabs-agent-tools:v1';

export function toolsToken(env: Record<string, string | undefined> = process.env): string | null {
  const secret = (env.TWILIO_AUTH_TOKEN ?? '').trim();
  if (!secret) return null;
  return createHash('sha256').update(`${secret}:${TOOLS_SALT}`).digest('hex').slice(0, 32);
}

export function validToolsToken(given: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
  const want = toolsToken(env);
  const got = (given ?? '').trim();
  if (!want || got.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

/** Pure: the text the caller receives. */
export function callerLinkText(purpose: string | null | undefined, site: string = SITE_URL): string {
  const url = `${site.replace(/\/+$/, '')}/contact`;
  const what = /photo|picture|document|paper|plat|deed|file/i.test(purpose ?? '')
    ? 'your email and any documents or photos'
    : 'your email address and any details';
  return `${BUSINESS_NAME}: here's the link Ellie mentioned. Send ${what} for Hank here: ${url} Reply STOP to opt out.`;
}

/** Which number to text: the one the caller read out, else the one they are calling from. */
export function pickTextNumber(spoken: string | null | undefined, callerId: string | null | undefined): string | null {
  const norm = (v: string | null | undefined): string | null => {
    const d = (v ?? '').replace(/\D/g, '');
    const ten = d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
    return ten.length === 10 ? `+1${ten}` : null;
  };
  return norm(spoken) ?? norm(callerId);
}
