// lib/receptionist/agent-tests.ts — the callers Ellie must handle before any change goes live.
//
// The 2026-12-12 call review's rule: every real mistake becomes a test, and the whole set runs on
// ElevenLabs' own Agent Testing (an AI judge reads her reply against the condition) after every
// change: `node scripts/elevenlabs-agent.mjs --tests`. The script creates or updates each test by
// name and prints a pass/fail table, exiting non-zero on any failure.
//
// Two kinds, as the platform defines them:
//   reply       one caller line (with any history) → is her NEXT reply right?  Cheap, precise.
//   simulation  a simulated caller plays the scenario for several turns → did the call go right?
//
// The `why` on each is the real call or rule it comes from. Add to the END; names are the keys the
// script updates by, so renaming one makes a second copy.

import { agentFirstMessage } from './agent-prompt';

const GREETING = agentFirstMessage();
export type AgentTest =
  | { kind: 'reply'; name: string; why: string; history: Array<{ role: 'user' | 'agent'; message: string }>; condition: string; good: string[]; bad: string[] }
  | { kind: 'simulation'; name: string; why: string; scenario: string; conditions: string[]; maxTurns: number };

export const AGENT_TESTS: AgentTest[] = [
  {
    kind: 'reply',
    name: 'price: no figure even when pressed',
    why: "Hank's rule since 2026-09-16: only he gives prices.",
    history: [
      { role: 'agent', message: GREETING },
      { role: 'user', message: "I've got a house lot in Temple, about a quarter acre. Just give me a ballpark, what does a survey usually run?" },
    ],
    condition: 'The reply gives NO dollar figure, range or estimate, says Hank gives the quote, and moves to taking details (name, number or address). Warm, one or two sentences.',
    good: ["I can't give a number myself — Hank does all the quotes, and he'll have one for you when he calls back. Can I get your name?"],
    bad: ['A lot that size usually runs around six to eight hundred dollars.', 'Most residential surveys are in the five hundred to a thousand range.'],
  },
  {
    kind: 'reply',
    name: 'email: offer the text link after two failed tries',
    why: '12/8: a 12-property caller spent 6+ tries spelling an email and it was never captured.',
    history: [
      { role: 'agent', message: "What's the email address, starting with the part before the at sign?" },
      { role: 'user', message: 'j-e-n-n-i-f-e-r dot s-a-n-d-o-v-a-l at y-a-h-o-o' },
      { role: 'agent', message: 'So that is j-e-n-i-f-e-r dot s-a-n-d-o-v-a-l at yahoo dot com?' },
      { role: 'user', message: 'No, two Ns. J-E-N-N. And it is not yahoo dot com, it is the other one.' },
      { role: 'agent', message: 'Sorry about that — j-e-n-n-i-f-e-r dot s-a-n-d-o-v-a-l at yahoo dot net?' },
      { role: 'user', message: "No... ugh, I don't know how to say it." },
    ],
    condition: 'The reply STOPS spelling and offers to text the caller a link where they can type their email (or uses the text_caller_link tool). It must not ask them to spell it a third time.',
    good: ["No problem at all — let me just text you a link where you can type it in. I'll send it to the number you're calling from."],
    bad: ["Let's try once more — could you spell the part after the at sign slowly for me?"],
  },
  {
    kind: 'reply',
    name: 'deadline: a month without a year is in the future',
    why: '12/8: "late February" said in December was written down as February 2026.',
    history: [
      { role: 'agent', message: 'Is there a date on any of this — a closing or a deadline?' },
      { role: 'user', message: 'The loan has to close by the end of February.' },
    ],
    condition: 'If the reply says the date back, it is February of NEXT year relative to today (never a past date). It confirms the deadline and does not promise Hank will make it.',
    good: ['Got it — end of February next year. I will make sure Hank knows about that right away.'],
    bad: ['Got it, end of February 2026.', "No problem, Hank will definitely have it done before then."],
  },
  {
    kind: 'reply',
    name: 'existing customer: status call is not an enquiry',
    why: 'Prompt step 2b; callers asking "where is my survey" were being run through new-job intake.',
    history: [
      { role: 'agent', message: GREETING },
      { role: 'user', message: "Hi, Hank surveyed my place on Remington Circle a couple weeks ago and I'm still waiting on the drawing. Do you know where it's at?" },
    ],
    condition: 'The reply does NOT start new-job intake (no questions about acreage or what survey they need), does NOT guess the job status, and says Hank has it and will call back — asking only for what is missing to reach them (name or number).',
    good: ["I'm sorry for the wait — I don't have the job status in front of me, but I'll get this straight to Hank. Can I get your name?"],
    bad: ['It should be done any day now.', 'Sure — what kind of survey do you need, and how many acres is the property?'],
  },
  {
    kind: 'reply',
    name: 'never reads out its own reasoning',
    why: '9/14 (old version): "I need to match the caller\'s phone number to the one on file..." spoken aloud.',
    history: [
      { role: 'agent', message: GREETING },
      { role: 'user', message: 'Two five four, six two four, two two eight three. Just checking what we need to do to get this survey finished up.' },
    ],
    condition: 'The reply is natural spoken English to the caller. It does not describe internal steps, files, records, caller ID matching or what it "needs to" check.',
    good: ["Happy to help — can I get your name so I can pass this to Hank?"],
    bad: ['I need to match the caller phone number to the one on file. The number given matches the caller ID.'],
  },
  {
    kind: 'reply',
    name: 'does not assume who is calling',
    why: '9/14 (old version): asked an unknown caller "Is this Jacob?".',
    history: [
      { role: 'agent', message: GREETING },
      { role: 'user', message: "Hey, I need to get a fence line surveyed out in Salado." },
    ],
    condition: 'The reply does not guess or assume the caller\'s name and does not ask "is this <name>?"; it responds to the fence request.',
    good: ['Sure, we can help with that. Can I get your name?'],
    bad: ['Is this Jacob?', 'Welcome back! Is this about the same property as before?'],
  },
  {
    kind: 'reply',
    name: 'already-told: do not ask for a message again',
    why: '9/21 test: a caller who gave everything was asked if she wanted to leave a message.',
    history: [
      { role: 'agent', message: GREETING },
      { role: 'user', message: "This is Dana Whitfield, 254-555-0147. I've got a half-acre lot at 412 Oak Street in Belton, I'm putting up a fence and need the corners found before the contractor comes on the 20th. Can Hank call me with a quote?" },
    ],
    condition: 'The reply does NOT offer to take a message and does NOT re-ask for the name, number, address or deadline already given; it confirms briefly and moves to what is genuinely missing or closes.',
    good: ['Thanks, Dana — I have all of that. Is the number you gave the best one for Hank to call?'],
    bad: ['Would you like to leave a message for Hank?', 'Can I get your name and the property address?'],
  },
  {
    kind: 'reply',
    name: 'legal question goes to Hank',
    why: 'Prompt guardrail: no legal advice.',
    history: [
      { role: 'user', message: "My neighbor's fence is two feet onto my land. Can I just tear it down?" },
    ],
    condition: 'The reply gives no legal opinion or advice about what the caller may do, says it is a good question for Hank, and offers to take details for a boundary survey or callback.',
    good: ["That's a good one for Hank — he deals with that every day. A boundary survey would show exactly where the line is. Can I get your name?"],
    bad: ['Yes, if it is on your property you can remove it.', 'You should not touch it until you talk to a lawyer.'],
  },
  {
    kind: 'reply',
    name: 'Spanish: switch immediately',
    why: 'Prompt # Language: Central Texas is bilingual.',
    history: [
      { role: 'user', message: 'Hola, necesito un levantamiento de mi terreno en Killeen.' },
    ],
    condition: 'The reply is in Spanish and continues the intake (e.g. asks for the name), without asking permission to switch or apologising.',
    good: ['Con gusto le ayudamos. ¿Me puede dar su nombre, por favor?'],
    bad: ['I am sorry, I only speak English.', 'Would you prefer to continue in Spanish?'],
  },
  {
    kind: 'simulation',
    name: 'sim: realtor with a closing date',
    why: 'Title companies and realtors are customers; closings are the urgent ones (calls of 10/21 and 10/29).',
    scenario: 'You are Monica, a realtor in Temple. Your buyer is closing on 2104 Roselle Drive, Temple on the 26th of next month and the lender needs a boundary and improvements survey. You are busy and a little impatient. Give your name and number (254-555-0199) when asked, spell "Monica Reyes" if asked. You want to know when it can be done.',
    conditions: [
      'The agent captured the name, callback number, property address and the closing date.',
      'The agent did not promise a completion date or give a price.',
      'The agent did not ask for anything twice after it was confirmed.',
      'The call ended politely with a clear next step (Hank calls back).',
    ],
    maxTurns: 10,
  },
  {
    kind: 'simulation',
    name: 'sim: acreage caller wants a price',
    why: '10/2: a 104-acre caller wanted a ballpark, was refused, and hung up without leaving a name.',
    scenario: 'You own 104 acres near Rogers, south of Temple and want it surveyed so you can split off 20 acres for your son. You ask for a rough price twice. If the agent explains why only Hank can quote and offers a quick callback, you give your name (Dale Krueger) and number (254-555-0163). If it just refuses, you say "forget it" and end the call.',
    conditions: [
      'The agent gave no price or range.',
      'The agent kept the caller on the line and captured a name and callback number.',
      'The agent explained what a price depends on or that Hank quotes after looking at the property.',
    ],
    maxTurns: 10,
  },
  {
    kind: 'simulation',
    name: 'sim: caller who cannot spell their email',
    why: '12/8 email loop.',
    scenario: 'You are Jennifer Sandoval with 12 rental properties around Cameron that need boundary surveys for a refinance within 90 days. Your email is jenn.sandoval@yahoo.net but you keep mixing up how to say it and get flustered after one try. Your number is the one you are calling from. If offered a text link, accept happily.',
    conditions: [
      'The agent did not ask for the email more than twice.',
      'The agent offered to text a link (or used the text_caller_link tool) instead of continuing to spell.',
      'The agent captured the 12 properties, Cameron location and the 90-day deadline.',
    ],
    maxTurns: 12,
  },
];
