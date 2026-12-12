// app/api/admin/time-logs/export/activity-report/route.ts — the weekly activity report (PDF) for
// one employee and one Monday-to-Sunday week: a summary by day, then every entry's work as bullets.
//
//   GET ?week_start=YYYY-MM-DD (any day; snaps to its Monday; default this week) &email=
//
// Sent alongside the timesheet from the same data. Anybody may download their own; only an admin
// may download somebody else's — the same rule as GET /api/admin/time-logs.

import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/apiErrorHandler';
import { isAdmin } from '@/lib/auth';
import type { UserRole } from '@/lib/auth-roles';
import { resolveHoursCaller } from '@/lib/hours/caller';
import {
  attachmentHeader,
  exportTarget,
  firmNameForRequest,
  loadWeekExport,
} from '@/lib/hours/timesheet-export-loader';
import { activityReportFileName, buildActivityReport } from '@/lib/hours/timesheet-export';
import { renderActivityReportPdf } from '@/lib/hours/activity-report-pdf';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withErrorHandler(async (req: NextRequest) => {
  const session = await resolveHoursCaller(req); // web session, or the mobile app's Supabase token
  if (!session?.user?.email) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  // Own week for anybody; somebody else's for an admin only — the rule GET /api/admin/time-logs uses.
  const ask = exportTarget(new URL(req.url).searchParams, session.user.email, isAdmin(session.user.roles as UserRole[]));
  if (!ask.ok) return NextResponse.json({ error: ask.error }, { status: ask.status });

  const data = await loadWeekExport(ask.email, ask.weekStart, await firmNameForRequest());
  const bytes = renderActivityReportPdf(buildActivityReport(data));

  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': attachmentHeader(activityReportFileName(data.employee.name, data.week)),
      'Cache-Control': 'private, no-store',
    },
  });
}, { routeName: 'time-logs/export/activity-report' });
