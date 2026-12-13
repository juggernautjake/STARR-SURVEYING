// app/api/admin/jobs/[id]/texts — the job's customer texting: are updates on, and what was sent.
//
// GET   → { phone, opted_out, job_updates, source, messages: [...] }
// POST  { job_updates: boolean } → the office turns updates on (the customer said yes in person or
//       on the phone) or off. It can never override a STOP: only the customer texting START does.

import { NextRequest, NextResponse } from 'next/server';
import { auth, isAdmin } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { jobPhone, loadJob } from '@/lib/sms/job-updates';
import { getPreference, setPreference } from '@/lib/sms/customer-texts';

export const runtime = 'nodejs';

interface RouteContext { params: Promise<{ id: string }> }

async function state(jobId: string) {
  const job = await loadJob(supabaseAdmin, jobId);
  if (!job) return null;
  const phone = await jobPhone(supabaseAdmin, job);
  if (!phone) return { phone: null, opted_out: false, job_updates: false, source: null, messages: [] };
  const pref = await getPreference(supabaseAdmin, phone);
  const { data: src } = await supabaseAdmin.from('sms_preferences').select('job_updates_source').eq('phone', phone).maybeSingle();
  const { data: messages } = await supabaseAdmin.from('sms_messages').select('kind, status, skip_reason, created_at, send_after, direction')
    .eq('phone', phone).order('created_at', { ascending: false }).limit(12);
  return {
    phone, opted_out: !!pref?.opted_out, job_updates: !!pref?.job_updates,
    source: (src as { job_updates_source?: string } | null)?.job_updates_source ?? null,
    messages: messages ?? [],
  };
}

export async function GET(_req: NextRequest, ctx: RouteContext): Promise<NextResponse> {
  const session = await auth();
  if (!session?.user || !isAdmin(session.user.roles)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const { id } = await ctx.params;
  const s = await state(id);
  return s ? NextResponse.json(s) : NextResponse.json({ error: 'Job not found.' }, { status: 404 });
}

export async function POST(req: NextRequest, ctx: RouteContext): Promise<NextResponse> {
  const session = await auth();
  if (!session?.user || !isAdmin(session.user.roles)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { job_updates?: unknown };
  if (typeof body.job_updates !== 'boolean') return NextResponse.json({ error: 'job_updates must be true or false.' }, { status: 400 });
  const s = await state(id);
  if (!s) return NextResponse.json({ error: 'Job not found.' }, { status: 404 });
  if (!s.phone) return NextResponse.json({ error: 'This job has no customer phone number to text.' }, { status: 400 });
  if (s.opted_out && body.job_updates) return NextResponse.json({ error: 'This customer replied STOP. Only they can turn texts back on, by texting START.' }, { status: 409 });
  const at = new Date().toISOString();
  await setPreference(supabaseAdmin, s.phone, { job_updates: body.job_updates, job_updates_at: at, job_updates_source: 'office', updates_offered_at: at });
  return NextResponse.json(await state(id));
}
