// app/api/public/check-in/[token]/route.ts — the owner's daily job check-in (seeds/684).
//
//   GET  → the day's job list and every answer saved so far.
//   POST → save one job's answer. body: { item_id, answer: { choice?, f?, note?, at? } }
//
// Public by token, like /api/public/proposal: no session, so the token (256 bits, never listed
// anywhere) is the whole authorisation, and every read is addressed by it.
import { NextRequest, NextResponse } from 'next/server';
import { supabaseUnscoped } from '@/lib/supabase';
import { withErrorHandler } from '@/lib/apiErrorHandler';

const db = supabaseUnscoped;
const MAX_ANSWER_BYTES = 20_000;

function tokenFrom(req: NextRequest) {
  return decodeURIComponent(new URL(req.url).pathname.split('/').filter(Boolean).pop() ?? '');
}

async function loadCheckin(token: string) {
  if (!token || token.length < 20) return null;
  const { data, error } = await db
    .from('owner_checkins')
    .select('id, title, round, items, updated_at')
    .eq('public_token', token)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as { id: string; title: string; round: string | null; items: { items?: Array<{ id: string }> } & Record<string, unknown>; updated_at: string } | null;
}

export const GET = withErrorHandler(async (req: NextRequest) => {
  const checkin = await loadCheckin(tokenFrom(req));
  if (!checkin) return NextResponse.json({ error: 'This link is not valid.' }, { status: 404 });
  const { data: rows, error } = await db
    .from('owner_checkin_answers')
    .select('item_id, round, answer, updated_at')
    .eq('checkin_id', checkin.id);
  if (error) throw new Error(error.message);
  const answers: Record<string, unknown> = {};
  for (const r of rows ?? []) answers[r.item_id] = { ...(r.answer as object), savedAt: r.updated_at };
  return NextResponse.json(
    { title: checkin.title, round: checkin.round, list: checkin.items, answers },
    { headers: { 'Cache-Control': 'no-store' } },
  );
});

export const POST = withErrorHandler(async (req: NextRequest) => {
  const checkin = await loadCheckin(tokenFrom(req));
  if (!checkin) return NextResponse.json({ error: 'This link is not valid.' }, { status: 404 });

  const body = await req.json().catch(() => null) as { item_id?: unknown; answer?: unknown } | null;
  const itemId = typeof body?.item_id === 'string' ? body.item_id : '';
  const answer = body?.answer;
  if (!itemId || !answer || typeof answer !== 'object' || Array.isArray(answer)) {
    return NextResponse.json({ error: 'Missing item_id or answer.' }, { status: 400 });
  }
  // Only jobs on the current list can be answered — the link is not a free-form store.
  const known = (checkin.items?.items ?? []).some((i) => i.id === itemId);
  if (!known) return NextResponse.json({ error: 'That job is not on this list.' }, { status: 400 });
  if (JSON.stringify(answer).length > MAX_ANSWER_BYTES) {
    return NextResponse.json({ error: 'That answer is too long.' }, { status: 413 });
  }

  const { error } = await db.from('owner_checkin_answers').upsert(
    { checkin_id: checkin.id, item_id: itemId, round: checkin.round, answer, updated_at: new Date().toISOString() },
    { onConflict: 'checkin_id,item_id' },
  );
  if (error) throw new Error(error.message);
  return NextResponse.json({ ok: true });
});
