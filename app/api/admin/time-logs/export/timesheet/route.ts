// app/api/admin/time-logs/export/timesheet/route.ts — the standard Starr timesheet (.xlsx) for one
// employee and one Monday-to-Sunday week, built from the hours they logged.
//
//   GET ?week_start=YYYY-MM-DD (any day; snaps to its Monday; default this week) &email=
//
// Owner, 2026-12-11: "I want this time sheet to also work with the starr surveying platform too
// for recording peoples' hours." Anybody may download their own; only an admin may download
// somebody else's — the same rule as GET /api/admin/time-logs.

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
import { timesheetFileName } from '@/lib/hours/timesheet-export';
import { renderTimesheetXlsx } from '@/lib/hours/timesheet-xlsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withErrorHandler(async (req: NextRequest) => {
  const session = await resolveHoursCaller(req); // web session, or the mobile app's Supabase token
  if (!session?.user?.email) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  // Own week for anybody; somebody else's for an admin only — the rule GET /api/admin/time-logs uses.
  const ask = exportTarget(new URL(req.url).searchParams, session.user.email, isAdmin(session.user.roles as UserRole[]));
  if (!ask.ok) return NextResponse.json({ error: ask.error }, { status: ask.status });

  const data = await loadWeekExport(ask.email, ask.weekStart, await firmNameForRequest());
  const bytes = await renderTimesheetXlsx(data);

  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': attachmentHeader(timesheetFileName(data.employee.name, data.week)),
      'Cache-Control': 'private, no-store',
    },
  });
}, { routeName: 'time-logs/export/timesheet' });
