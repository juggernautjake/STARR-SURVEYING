// lib/hours/timesheet-export-loader.ts — read one employee's week for the timesheet / activity
// report downloads, and decide who may ask for it.
//
// Shared by app/api/admin/time-logs/export/{timesheet,activity-report}. The shaping is in
// `timesheet-export.ts` (pure, tested); this file only reads the rows it needs.

import { auth } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { getTenantProfile } from '@/lib/saas/tenant-profile';
import { orgIdForSession, type OrgScopeSession } from '@/lib/saas/org-scope-context';
import { loadPayConfig } from '@/lib/payroll/pay-context';
import { matchTier, resolveTierKey } from '@/lib/payroll/tier-match';
import {
  addDays,
  buildWeekExport,
  BUSINESS_TIME_ZONE,
  humanizeLabel,
  isIsoDate,
  mondayOf,
  type ClockEntry,
  type ExportLog,
  type WeekExport,
} from './timesheet-export';

export type ExportTarget =
  | { ok: true; email: string; weekStart: string }
  | { ok: false; status: number; error: string };

/** Today on the business's calendar. */
export function todayCentral(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE }).format(new Date());
}

/**
 * For whom, and which week — with the same rule as GET /api/admin/time-logs: anybody signed in may
 * export their own hours; only an admin may export somebody else's. The route has already resolved
 * the caller (and the sweep in scripts/audit-route-auth.mjs sees that gate in the route file).
 */
export function exportTarget(searchParams: URLSearchParams, callerEmail: string, callerIsAdmin: boolean): ExportTarget {
  const self = callerEmail.toLowerCase();
  const asked = searchParams.get('email')?.trim().toLowerCase() || self;
  if (asked !== self && !callerIsAdmin) return { ok: false, status: 403, error: 'Forbidden' };

  const raw = searchParams.get('week_start') || todayCentral();
  if (!isIsoDate(raw)) return { ok: false, status: 400, error: 'week_start must be YYYY-MM-DD' };
  return { ok: true, email: asked, weekStart: mondayOf(raw) };
}

/** The firm's display name for the signed-in web session, or '' (e.g. a mobile bearer token). */
export async function firmNameForRequest(): Promise<string> {
  const session = await auth();
  const profile = await getTenantProfile(orgIdForSession(session as OrgScopeSession | null));
  return profile.name ?? '';
}

/** Everything the two files need for `email`'s week starting `weekStart` (a Monday). */
export async function loadWeekExport(email: string, weekStart: string, firmName = ''): Promise<WeekExport> {
  const weekEnd = addDays(weekStart, 6);

  const [userRes, profileRes, addressRes, logsRes, clockRes, config] = await Promise.all([
    supabaseAdmin.from('registered_users').select('name').eq('email', email).maybeSingle(),
    supabaseAdmin.from('employee_profiles').select('user_name, job_title, tier_key').eq('user_email', email).maybeSingle(),
    supabaseAdmin
      .from('employee_contact_methods')
      .select('value, is_primary, created_at')
      .eq('user_email', email)
      .eq('kind', 'address')
      .order('is_primary', { ascending: false })
      .order('created_at', { ascending: true })
      .limit(1),
    supabaseAdmin
      .from('daily_time_logs')
      .select('id, log_date, work_type, job_id, job_name, description, notes, hours, adjusted_hours, status, created_at')
      .eq('user_email', email)
      .gte('log_date', weekStart)
      .lte('log_date', weekEnd)
      .order('log_date', { ascending: true })
      .order('created_at', { ascending: true }),
    // A day either side, because the week is on Central time and the column is an instant.
    supabaseAdmin
      .from('job_time_entries')
      .select('job_id, start_time, end_time')
      .eq('user_email', email)
      .gte('start_time', `${addDays(weekStart, -1)}T00:00:00Z`)
      .lt('start_time', `${addDays(weekEnd, 2)}T00:00:00Z`),
    loadPayConfig(),
  ]);

  if (logsRes.error) throw new Error(`Could not read hours: ${logsRes.error.message}`);
  // The clock is a nice-to-have: without it Start / End are blank, and the hours are still right.
  if (clockRes.error) console.error('[time-logs/export] could not read clock entries:', clockRes.error.message);

  const user = userRes.data as { name?: string | null } | null;
  const profile = profileRes.data as { user_name?: string | null; job_title?: string | null; tier_key?: string | null } | null;
  const address = ((addressRes.data ?? []) as { value?: string | null }[])[0]?.value ?? null;

  const tierKey = resolveTierKey(profile);
  const tier = matchTier<{ role_key: string; aliases?: string[] | null; label?: string | null }>(config.tiers, tierKey);
  const jobTitle = tier?.label || humanizeLabel(tierKey) || null;

  const workTypeLabels: Record<string, string> = {};
  for (const wt of config.workTypes) if (wt.label) workTypeLabels[wt.work_type] = wt.label;

  return buildWeekExport({
    employee: {
      name: user?.name?.trim() || profile?.user_name?.trim() || email,
      email,
      jobTitle,
      address,
    },
    weekStart,
    logs: (logsRes.data ?? []) as ExportLog[],
    clockEntries: (clockRes.data ?? []) as ClockEntry[],
    generatedOn: todayCentral(),
    firmName,
    workTypeLabels,
  });
}

/** `Content-Disposition` with a plain-ASCII fallback and the exact name for browsers that read it. */
export function attachmentHeader(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, "'");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
