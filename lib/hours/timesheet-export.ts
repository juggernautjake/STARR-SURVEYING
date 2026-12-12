// lib/hours/timesheet-export.ts — one employee's week, shaped for the standard Starr timesheet
// (.xlsx) and the weekly activity report (PDF).
//
// Owner, 2026-12-11: *"I want this time sheet to also work with the starr surveying platform too
// for recording peoples' hours."* The platform builds the same timesheet the office already sends
// (template: "<Name> Timesheet- DATE - DATE.xlsx") and an activity report, for any employee and any
// Monday-to-Sunday week, from the hours they logged in `daily_time_logs`.
//
// Everything here is pure: rows in, plain data out. The file writers (`timesheet-xlsx.ts`,
// `activity-report-pdf.ts`) only lay this data out, so the rules that matter are tested here
// without a spreadsheet or PDF in the way:
//
//   • The hours that count are `effectiveHours` — an approver's adjustment wins over the claim.
//   • Rejected entries are left off. They are not hours anybody is being paid for.
//   • Dates are `YYYY-MM-DD` strings and stay strings; week arithmetic is done at noon UTC.
//   • Start / End come from the clock (`job_time_entries`) only when a clock entry can honestly be
//     tied to a log: same person, same Central-time day, and the same job — or, for a log with no
//     job, only when it is that day's only log. Otherwise they are left blank, never guessed.

import { effectiveHours } from './hours-flags';

/** A `daily_time_logs` row, narrowed to what the export reads. Numeric columns may arrive as strings. */
export interface ExportLog {
  id?: string | null;
  log_date: string;
  work_type?: string | null;
  job_id?: string | null;
  job_name?: string | null;
  description?: string | null;
  notes?: string | null;
  hours?: number | string | null;
  adjusted_hours?: number | string | null;
  status?: string | null;
  created_at?: string | null;
}

/** A `job_time_entries` row: a clock-in / clock-out pair. */
export interface ClockEntry {
  job_id?: string | null;
  start_time: string;
  end_time?: string | null;
}

export interface ExportEmployee {
  name: string;
  email?: string | null;
  /** Human job title, e.g. "Survey Technician". */
  jobTitle?: string | null;
  /** Free-form address, one or more lines (newlines or commas). */
  address?: string | null;
}

/** The business's calendar. Clock times are shown in it. */
export const BUSINESS_TIME_ZONE = 'America/Chicago';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// ── WEEKS ────────────────────────────────────────────────────────────────────────────────────────

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const d = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The Monday of the week holding `iso`. Weeks run Monday to Sunday. */
export function mondayOf(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const dow = d.getUTCDay(); // 0 = Sunday
  return addDays(iso, dow === 0 ? -6 : 1 - dow);
}

export interface ExportWeek {
  start: string; // Monday
  end: string; // Sunday
  days: string[]; // the seven dates
}

export function weekOf(iso: string): ExportWeek {
  const start = mondayOf(iso);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  return { start, end: days[6], days };
}

// ── FORMATTING ───────────────────────────────────────────────────────────────────────────────────

/** '2026-12-07' → '12/7/2026' */
export function usDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${Number(m)}/${Number(d)}/${y}`;
}

/** '2026-12-07' → '12-7-2026' (file names cannot hold '/'). */
export function fileDate(iso: string): string {
  return usDate(iso).replace(/\//g, '-');
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** '2026-12-08' → 'Tuesday, December 8, 2026' */
export function longDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

/** '2026-12-08' → 'Tue 12/8' */
export function shortDay(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()].slice(0, 3)} ${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

/** 4.3 → '4.3', 4 → '4', 4.256 → '4.26' */
export function formatHours(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** 'survey_technician' → 'Survey Technician'. Already-human titles pass through. */
export function humanizeLabel(raw: string | null | undefined): string {
  const s = (raw ?? '').trim();
  if (!s) return '';
  if (/[\s]/.test(s) && !/_/.test(s)) return s;
  return s
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

/** Strip characters Windows will not allow in a file name. */
export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim() || 'Employee';
}

export function timesheetFileName(name: string, week: ExportWeek): string {
  return `${safeFileName(name)} Timesheet- ${fileDate(week.start)} - ${fileDate(week.end)}.xlsx`;
}

export function activityReportFileName(name: string, week: ExportWeek): string {
  return `${safeFileName(name)} Activity Report- ${fileDate(week.start)} - ${fileDate(week.end)}.pdf`;
}

/**
 * An address as the two lines under the name (A3 / A4). Newlines win; otherwise the first comma
 * splits street from "City, ST 00000".
 */
export function addressLines(address: string | null | undefined): [string, string] {
  const s = (address ?? '').trim();
  if (!s) return ['', ''];
  const byLine = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (byLine.length > 1) return [byLine[0], byLine.slice(1).join(', ')];
  const i = s.indexOf(',');
  if (i < 0) return [s, ''];
  return [s.slice(0, i).trim(), s.slice(i + 1).trim()];
}

// ── TEXT ─────────────────────────────────────────────────────────────────────────────────────────

/** Free text → its non-empty lines, with any bullet or dash the writer typed taken off. */
export function textLines(text: string | null | undefined): string[] {
  return (text ?? '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[•\-*·–—]|\d+[.)])\s+/, '').trim())
    .filter(Boolean);
}

/** The description's lines, then the notes' lines, without repeating a line already said. */
export function detailLines(log: Pick<ExportLog, 'description' | 'notes'>): string[] {
  const out: string[] = [];
  for (const line of [...textLines(log.description), ...textLines(log.notes)]) {
    if (!out.some((o) => o.toLowerCase() === line.toLowerCase())) out.push(line);
  }
  return out;
}

export function bulletText(lines: string[]): string {
  return lines.map((l) => `• ${l}`).join('\n');
}

/**
 * Job name, or the work type when there is no job. `workTypeLabels` maps a work_type key to its
 * label from `work_type_rates` ("office_cad" → "Office / CAD"); without one the key is humanised.
 */
export function projectLabel(
  log: Pick<ExportLog, 'job_name' | 'work_type'>,
  workTypeLabels: Readonly<Record<string, string>> = {},
): string {
  const job = (log.job_name ?? '').trim();
  if (job) return job;
  const wt = (log.work_type ?? '').trim();
  if (!wt || wt === 'unspecified') return 'General';
  return workTypeLabels[wt]?.trim() || humanizeLabel(wt);
}

export function statusLabel(status: string | null | undefined): string {
  const s = (status ?? 'pending').trim().toLowerCase() || 'pending';
  return s;
}

export function logHours(log: ExportLog): number {
  const toNum = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
  const h = effectiveHours({ hours: toNum(log.hours), adjusted_hours: toNum(log.adjusted_hours) });
  return Math.round(h * 100) / 100;
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
}

// ── CLOCK TIMES ──────────────────────────────────────────────────────────────────────────────────

/** An instant on the business's calendar: its date and its time as a fraction of a day. */
export function centralParts(isoInstant: string, timeZone = BUSINESS_TIME_ZONE): { date: string; dayFraction: number } | null {
  const d = new Date(isoInstant);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  const date = `${get('year')}-${get('month')}-${get('day')}`;
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  return { date, dayFraction: minutes / 1440 };
}

/** 0.3125 → '7:30 AM' */
export function clockLabel(dayFraction: number): string {
  const total = Math.round(dayFraction * 1440) % 1440;
  const h24 = Math.floor(total / 60);
  const m = total % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${h24 < 12 ? 'AM' : 'PM'}`;
}

export interface ClockTimes {
  /** Fractions of a day (Excel time values), or null when unknown. */
  start: number | null;
  end: number | null;
}

/**
 * Start / End for one log, from the clock entries of that person. See the header for the rule.
 * The earliest clock-in and the latest clock-out among the matching entries.
 */
export function clockTimesFor(
  log: ExportLog,
  entries: readonly ClockEntry[],
  logsThatDay: number,
  timeZone = BUSINESS_TIME_ZONE,
): ClockTimes {
  const none: ClockTimes = { start: null, end: null };
  if (!entries.length) return none;
  if (!log.job_id && logsThatDay !== 1) return none;

  let start: { at: number; frac: number } | null = null;
  let end: { at: number; frac: number } | null = null;
  for (const e of entries) {
    if (log.job_id && e.job_id !== log.job_id) continue;
    const s = centralParts(e.start_time, timeZone);
    if (!s || s.date !== log.log_date) continue;
    const sAt = new Date(e.start_time).getTime();
    if (!start || sAt < start.at) start = { at: sAt, frac: s.dayFraction };
    if (e.end_time) {
      const f = centralParts(e.end_time, timeZone);
      const eAt = new Date(e.end_time).getTime();
      if (f && (!end || eAt > end.at)) end = { at: eAt, frac: f.dayFraction };
    }
  }
  return { start: start?.frac ?? null, end: end?.frac ?? null };
}

// ── THE WEEK, AS ROWS ────────────────────────────────────────────────────────────────────────────

export interface TimesheetRow {
  date: string; // YYYY-MM-DD
  start: number | null;
  end: number | null;
  project: string;
  /** Bullet lines, '• ...' joined by newlines. */
  detail: string;
  hours: number;
  status: string;
}

export interface WeekExport {
  employee: ExportEmployee;
  week: ExportWeek;
  rows: TimesheetRow[];
  totalHours: number;
  /** Distinct days with hours. */
  dayCount: number;
  /** The date the file was made, YYYY-MM-DD. */
  generatedOn: string;
  /** The firm the hours were worked for (the tenant's name), or '' when unknown. */
  firmName: string;
  /** How many rejected entries were left off. */
  rejectedOmitted: number;
}

/** Logs inside the week, oldest first; rejected left off. */
export function weekLogs(logs: readonly ExportLog[], week: ExportWeek): { kept: ExportLog[]; rejected: number } {
  let rejected = 0;
  const kept = logs.filter((l) => {
    if (!isIsoDate(l.log_date) || l.log_date < week.start || l.log_date > week.end) return false;
    if (statusLabel(l.status) === 'rejected') {
      rejected += 1;
      return false;
    }
    return true;
  });
  kept.sort((a, b) =>
    a.log_date.localeCompare(b.log_date) || (a.created_at ?? '').localeCompare(b.created_at ?? ''),
  );
  return { kept, rejected };
}

export function buildWeekExport(input: {
  employee: ExportEmployee;
  weekStart: string;
  logs: readonly ExportLog[];
  clockEntries?: readonly ClockEntry[];
  generatedOn: string;
  /** The tenant firm's display name (organizations.name). Never hard-coded: this is per firm. */
  firmName?: string | null;
  timeZone?: string;
  workTypeLabels?: Readonly<Record<string, string>>;
}): WeekExport {
  const week = weekOf(input.weekStart);
  const { kept, rejected } = weekLogs(input.logs, week);
  const perDay = new Map<string, number>();
  for (const l of kept) perDay.set(l.log_date, (perDay.get(l.log_date) ?? 0) + 1);

  const rows: TimesheetRow[] = kept.map((l) => {
    const times = clockTimesFor(l, input.clockEntries ?? [], perDay.get(l.log_date) ?? 0, input.timeZone);
    return {
      date: l.log_date,
      start: times.start,
      end: times.end,
      project: projectLabel(l, input.workTypeLabels),
      detail: bulletText(detailLines(l)),
      hours: logHours(l),
      status: statusLabel(l.status),
    };
  });
  const totalHours = Math.round(rows.reduce((s, r) => s + r.hours, 0) * 100) / 100;
  return {
    employee: input.employee,
    week,
    rows,
    totalHours,
    dayCount: new Set(rows.filter((r) => r.hours > 0).map((r) => r.date)).size,
    generatedOn: input.generatedOn,
    firmName: (input.firmName ?? '').trim(),
    rejectedOmitted: rejected,
  };
}

// ── THE ACTIVITY REPORT ──────────────────────────────────────────────────────────────────────────

export interface ReportEntry {
  heading: string; // "Boundary survey · 4.3 hours (pending)"
  bullets: string[];
}

export interface ReportDay {
  date: string;
  heading: string; // "Tuesday, December 8, 2026 · 4.3 hours"
  hours: number;
  mainWork: string;
  entries: ReportEntry[];
}

export interface ActivityReport {
  title: string;
  subtitle: string; // "Alex Sample · 12/7/2026 - 12/13/2026 · 12.5 hours over 3 days"
  summary: { day: string; hours: string; mainWork: string }[];
  days: ReportDay[];
  totalHours: number;
  footer: string;
}

export const MAIN_WORK_MAX = 90;

export function buildActivityReport(data: WeekExport): ActivityReport {
  const byDay = new Map<string, TimesheetRow[]>();
  for (const r of data.rows) {
    const list = byDay.get(r.date) ?? [];
    list.push(r);
    byDay.set(r.date, list);
  }

  const days: ReportDay[] = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, rows]) => {
      const hours = Math.round(rows.reduce((s, r) => s + r.hours, 0) * 100) / 100;
      const first = rows.map((r) => r.detail.split('\n')[0]?.replace(/^• /, '') ?? '').find(Boolean) ?? rows[0].project;
      return {
        date,
        heading: `${longDate(date)} · ${formatHours(hours)} ${hours === 1 ? 'hour' : 'hours'}`,
        hours,
        mainWork: truncate(first, MAIN_WORK_MAX),
        entries: rows.map((r) => ({
          heading: `${r.project} · ${formatHours(r.hours)} ${r.hours === 1 ? 'hour' : 'hours'}${r.status === 'approved' ? '' : ` (${r.status})`}`,
          bullets: r.detail ? r.detail.split('\n').map((l) => l.replace(/^• /, '')) : [],
        })),
      };
    });

  const n = data.dayCount;
  return {
    title: data.firmName ? `Activity report: ${data.firmName}` : 'Activity report',
    subtitle:
      `${data.employee.name} · ${usDate(data.week.start)} - ${usDate(data.week.end)} · ` +
      `${formatHours(data.totalHours)} ${data.totalHours === 1 ? 'hour' : 'hours'} over ${n} ${n === 1 ? 'day' : 'days'}`,
    summary: days.map((d) => ({ day: shortDay(d.date), hours: formatHours(d.hours), mainWork: d.mainWork })),
    days,
    totalHours: data.totalHours,
    footer: `Generated ${usDate(data.generatedOn)} from the hours logged on the platform.`,
  };
}
