// __tests__/hours/timesheet-export.test.ts
//
// The weekly timesheet (.xlsx) and activity report (PDF): the rows, the layout of the standard Starr
// template, and that both files actually come out. All names and data here are made up.

import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import {
  activityReportFileName,
  addressLines,
  buildActivityReport,
  buildWeekExport,
  clockLabel,
  clockTimesFor,
  detailLines,
  humanizeLabel,
  longDate,
  mondayOf,
  projectLabel,
  timesheetFileName,
  weekOf,
  type ExportLog,
} from '@/lib/hours/timesheet-export';
import { excelSerial, renderTimesheetXlsx, timesheetLayout } from '@/lib/hours/timesheet-xlsx';
import { pdfSafe, renderActivityReportPdf } from '@/lib/hours/activity-report-pdf';
import { exportTarget } from '@/lib/hours/timesheet-export-loader';

const EMPLOYEE = {
  name: 'Alex Sample',
  email: 'alex.sample@example.com',
  jobTitle: 'Survey Technician',
  address: '100 Example Rd, Testville, TX 70000',
};

const LOGS: ExportLog[] = [
  {
    id: 'a', log_date: '2026-12-08', hours: 4.3, job_id: 'job-1', job_name: 'Lot 7 boundary',
    description: 'Set corner pins\n- Walked the north line', notes: 'Ground was wet', status: 'approved',
    created_at: '2026-12-08T20:00:00Z',
  },
  {
    id: 'b', log_date: '2026-12-09', hours: 8, adjusted_hours: 7.5, work_type: 'office_cad',
    description: 'Drafted the plat', status: 'pending', created_at: '2026-12-09T23:00:00Z',
  },
  {
    id: 'c', log_date: '2026-12-09', hours: 1, job_id: 'job-2', job_name: 'Creek easement',
    description: 'Research at the county', status: 'adjusted', created_at: '2026-12-09T23:30:00Z',
  },
  { id: 'd', log_date: '2026-12-10', hours: 3, description: 'Duplicate entry', status: 'rejected' },
  { id: 'e', log_date: '2026-12-14', hours: 5, description: 'Next week', status: 'approved' },
  // Hours arriving as strings, as numeric columns sometimes do.
  { id: 'f', log_date: '2026-12-13', hours: '2.25', description: 'Sunday equipment check', status: 'approved', work_type: 'equipment' },
];

function sample() {
  return buildWeekExport({
    employee: EMPLOYEE,
    weekStart: '2026-12-10', // any day of the week; snaps to Monday 12/7
    logs: LOGS,
    clockEntries: [
      // 7:30 AM to 12:00 PM Central on 12/8, job-1.
      { job_id: 'job-1', start_time: '2026-12-08T13:30:00Z', end_time: '2026-12-08T18:00:00Z' },
      { job_id: 'job-other', start_time: '2026-12-08T19:00:00Z', end_time: '2026-12-08T21:00:00Z' },
    ],
    generatedOn: '2026-12-11',
    firmName: 'Example Surveying Co',
    workTypeLabels: { office_cad: 'Office / CAD' },
  });
}

describe('weeks and labels', () => {
  it('weeks run Monday to Sunday', () => {
    expect(mondayOf('2026-12-07')).toBe('2026-12-07');
    expect(mondayOf('2026-12-13')).toBe('2026-12-07'); // Sunday belongs to the week before
    expect(mondayOf('2026-12-14')).toBe('2026-12-14');
    const w = weekOf('2026-12-10');
    expect(w.start).toBe('2026-12-07');
    expect(w.end).toBe('2026-12-13');
    expect(w.days).toHaveLength(7);
  });

  it('names the files like the office does', () => {
    const w = weekOf('2026-12-07');
    expect(timesheetFileName('Alex Sample', w)).toBe('Alex Sample Timesheet- 12-7-2026 - 12-13-2026.xlsx');
    expect(activityReportFileName('Alex Sample', w)).toBe('Alex Sample Activity Report- 12-7-2026 - 12-13-2026.pdf');
    expect(timesheetFileName('A/B: "C"', w)).toBe('AB C Timesheet- 12-7-2026 - 12-13-2026.xlsx');
  });

  it('formats dates and titles', () => {
    expect(longDate('2026-12-08')).toBe('Tuesday, December 8, 2026');
    expect(humanizeLabel('survey_technician')).toBe('Survey Technician');
    expect(humanizeLabel('Party Chief')).toBe('Party Chief');
    expect(clockLabel(0.3125)).toBe('7:30 AM');
    expect(clockLabel(0.75)).toBe('6:00 PM');
  });

  it('splits an address into two lines', () => {
    expect(addressLines('100 Example Rd, Testville, TX 70000')).toEqual(['100 Example Rd', 'Testville, TX 70000']);
    expect(addressLines('1 Main\nTown, TX 1')).toEqual(['1 Main', 'Town, TX 1']);
    expect(addressLines(null)).toEqual(['', '']);
  });

  it('uses the job, else the work type label, else the humanised key', () => {
    expect(projectLabel({ job_name: 'Lot 7', work_type: 'field' })).toBe('Lot 7');
    expect(projectLabel({ job_name: null, work_type: 'office_cad' }, { office_cad: 'Office / CAD' })).toBe('Office / CAD');
    expect(projectLabel({ job_name: '', work_type: 'drive_time' })).toBe('Drive Time');
    expect(projectLabel({ job_name: null, work_type: 'unspecified' })).toBe('General');
  });

  it('turns description and notes into clean, de-duplicated lines', () => {
    expect(detailLines({ description: '• One\n\n- Two\n3. Three', notes: 'two\nFour' })).toEqual(['One', 'Two', 'Three', 'Four']);
  });
});

describe('clock times', () => {
  const entries = [
    { job_id: 'j', start_time: '2026-12-08T13:30:00Z', end_time: '2026-12-08T18:00:00Z' },
    { job_id: 'j', start_time: '2026-12-08T19:00:00Z', end_time: '2026-12-08T22:15:00Z' },
  ];

  it('takes the earliest clock-in and latest clock-out for the same job and day', () => {
    const t = clockTimesFor({ log_date: '2026-12-08', job_id: 'j' }, entries, 2);
    expect(clockLabel(t.start!)).toBe('7:30 AM');
    expect(clockLabel(t.end!)).toBe('4:15 PM');
  });

  it('leaves them blank when nothing honestly matches', () => {
    expect(clockTimesFor({ log_date: '2026-12-08', job_id: 'other' }, entries, 1)).toEqual({ start: null, end: null });
    expect(clockTimesFor({ log_date: '2026-12-09', job_id: 'j' }, entries, 1)).toEqual({ start: null, end: null });
    // A job-less log shares the day with another log: which clock entry is whose is a guess.
    expect(clockTimesFor({ log_date: '2026-12-08' }, entries, 2)).toEqual({ start: null, end: null });
  });

  it('uses the day\'s clock for a job-less log that is the only log that day', () => {
    const t = clockTimesFor({ log_date: '2026-12-08' }, entries, 1);
    expect(clockLabel(t.start!)).toBe('7:30 AM');
  });

  it('reads the day on the business calendar, not UTC', () => {
    // 11:30 PM Central on 12/8 is 05:30 UTC on 12/9.
    const late = [{ start_time: '2026-12-09T05:30:00Z', end_time: '2026-12-09T06:00:00Z' }];
    expect(clockTimesFor({ log_date: '2026-12-08' }, late, 1).start).not.toBeNull();
    expect(clockTimesFor({ log_date: '2026-12-09' }, late, 1).start).toBeNull();
  });
});

describe('buildWeekExport', () => {
  it('keeps the week, drops rejected and other weeks, counts adjusted hours', () => {
    const d = sample();
    expect(d.week.start).toBe('2026-12-07');
    expect(d.rows.map((r) => r.date)).toEqual(['2026-12-08', '2026-12-09', '2026-12-09', '2026-12-13']);
    expect(d.rows.map((r) => r.hours)).toEqual([4.3, 7.5, 1, 2.25]);
    expect(d.totalHours).toBe(15.05);
    expect(d.dayCount).toBe(3);
    expect(d.rejectedOmitted).toBe(1);
  });

  it('fills each row the way the template reads', () => {
    const [first, second] = sample().rows;
    expect(first.project).toBe('Lot 7 boundary');
    expect(first.detail).toBe('• Set corner pins\n• Walked the north line\n• Ground was wet');
    expect(clockLabel(first.start!)).toBe('7:30 AM');
    expect(clockLabel(first.end!)).toBe('12:00 PM');
    expect(first.status).toBe('approved');
    expect(second.project).toBe('Office / CAD');
    expect(second.start).toBeNull();
    expect(second.status).toBe('pending');
  });
});

describe('the timesheet (.xlsx)', () => {
  it('lays out the template', () => {
    const l = timesheetLayout(sample());
    expect(l.cells.B1).toBe('TIME SHEET');
    expect(l.cells.A2).toBe('Alex Sample');
    expect(l.cells.C2).toBe('12/7/2026 - 12/13/2026');
    expect(l.cells.A3).toBe('100 Example Rd');
    expect(l.cells.A4).toBe('Testville, TX 70000');
    expect(l.cells.A7).toBe('Employee Name:');
    expect(l.cells.B7).toBe('Alex Sample');
    expect(l.cells.C7).toBe('Survey Technician');
    expect(l.cells.D7).toBe('For: Example Surveying Co');
    expect(['A9', 'B9', 'C9', 'D9', 'E9', 'F9'].map((r) => l.cells[r])).toEqual(
      ['Date', 'Start Time', 'End Time', 'Project', 'Detail', 'Total Hours'],
    );
    expect(l.merges).toEqual(['B1:F1', 'C2:F2', 'D7:F7']);
    expect(l.firstDataRow).toBe(10);
    expect(l.cells.A10).toBe(excelSerial('2026-12-08'));
    expect(l.cells.D10).toBe('Lot 7 boundary\n(approved)');
    expect(l.cells.D11).toBe('Office / CAD\n(pending)');
    expect(l.totalsRow).toBe(14);
    expect(l.cells.A14).toBe('Weekly Totals');
    expect(l.cells.F14).toBe(15.05);
    expect(l.completedRow).toBe(16);
    expect([l.cells.A16, l.cells.B16, l.cells.C16]).toEqual(['Completed', 'Date: ', '12/11/2026']);
  });

  it('Excel day numbers match the 1900 date system', () => {
    expect(excelSerial('2026-12-07')).toBe(46363);
    expect(excelSerial('1900-03-01')).toBe(61);
  });

  it('writes a real workbook with the total as a number, styles and landscape setup', async () => {
    const buf = await renderTimesheetXlsx(sample());
    const wb = XLSX.read(buf, { type: 'buffer' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    expect(ws.B1.v).toBe('TIME SHEET');
    expect(ws.F14.t).toBe('n');
    expect(ws.F14.v).toBe(15.05);
    expect(ws.F14.f).toBeUndefined();
    expect((ws['!merges'] ?? []).map((m) => XLSX.utils.encode_range(m))).toEqual(['B1:F1', 'C2:F2', 'D7:F7']);

    const zip = await JSZip.loadAsync(buf);
    const sheet = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    expect(sheet).toMatch(/<c r="B1"[^>]* s="1"/);
    expect(sheet).toMatch(/<c r="E10"[^>]* s="10"/);
    expect(sheet).toContain('orientation="landscape"');
    expect(sheet).toContain('fitToWidth="1"');
    expect(sheet.indexOf('<sheetPr>')).toBeLessThan(sheet.indexOf('<sheetData>'));
    const styles = await zip.file('xl/styles.xml')!.async('string');
    expect(styles).toContain('<sz val="24"/>');
    expect(styles).toContain('wrapText="1"');
  });

  it('still makes a sheet for an empty week', async () => {
    const d = buildWeekExport({ employee: { name: 'Jordan Example' }, weekStart: '2026-12-07', logs: [], generatedOn: '2026-12-11' });
    const l = timesheetLayout(d);
    expect(l.cells.E10).toBe('No hours logged this week.');
    expect(l.cells.F11).toBe(0);
    expect(l.cells.A3).toBeUndefined();
    // No firm known (e.g. a mobile token with no web session): the label stays, the name is not invented.
    expect(l.cells.D7).toBe('For:');
    expect(buildActivityReport(d).title).toBe('Activity report');
    const wb = XLSX.read(await renderTimesheetXlsx(d), { type: 'buffer' });
    expect(wb.Sheets[wb.SheetNames[0]].A11.v).toBe('Weekly Totals');
  });
});

describe('the activity report', () => {
  it('summarises the week and each day', () => {
    const r = buildActivityReport(sample());
    expect(r.title).toBe('Activity report: Example Surveying Co');
    expect(r.subtitle).toBe('Alex Sample · 12/7/2026 - 12/13/2026 · 15.05 hours over 3 days');
    expect(r.summary).toEqual([
      { day: 'Tue 12/8', hours: '4.3', mainWork: 'Set corner pins' },
      { day: 'Wed 12/9', hours: '8.5', mainWork: 'Drafted the plat' },
      { day: 'Sun 12/13', hours: '2.25', mainWork: 'Sunday equipment check' },
    ]);
    expect(r.days[0].heading).toBe('Tuesday, December 8, 2026 · 4.3 hours');
    expect(r.days[0].entries[0]).toEqual({
      heading: 'Lot 7 boundary · 4.3 hours',
      bullets: ['Set corner pins', 'Walked the north line', 'Ground was wet'],
    });
    expect(r.days[1].entries.map((e) => e.heading)).toEqual([
      'Office / CAD · 7.5 hours (pending)',
      'Creek easement · 1 hour (adjusted)',
    ]);
  });

  it('trims a long first description for the summary', () => {
    const d = buildWeekExport({
      employee: { name: 'Jordan Example' }, weekStart: '2026-12-07', generatedOn: '2026-12-11',
      logs: [{ log_date: '2026-12-07', hours: 1, description: 'x'.repeat(200), status: 'approved' }],
    });
    const main = buildActivityReport(d).summary[0].mainWork;
    expect(main.length).toBeLessThanOrEqual(90);
    expect(main.endsWith('…')).toBe(true);
  });

  it('renders a Letter PDF, and longer weeks run onto more pages', () => {
    const pdf = renderActivityReportPdf(buildActivityReport(sample()));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).toMatch(/\/MediaBox \[0 0 612\.? 792\.?\]/);

    const many: ExportLog[] = [];
    for (let i = 0; i < 7; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        many.push({
          log_date: `2026-12-${String(7 + i).padStart(2, '0')}`, hours: 2, job_name: `Sample job ${j + 1}`,
          description: Array.from({ length: 5 }, (_, k) => `Task ${k + 1}: a reasonably long line of made-up work so that it wraps onto a second line in the report`).join('\n'),
          status: 'approved',
        });
      }
    }
    const big = renderActivityReportPdf(buildActivityReport(buildWeekExport({
      employee: { name: 'Jordan Example' }, weekStart: '2026-12-07', logs: many, generatedOn: '2026-12-11',
    })));
    const pages = (big.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
    expect(pages).toBeGreaterThan(2);
  });

  it('keeps text Helvetica can draw', () => {
    expect(pdfSafe('“Quoted” – done…')).toBe('"Quoted" - done...');
    expect(pdfSafe('a · b')).toBe('a · b');
  });
});

describe('who may export whose week', () => {
  const q = (o: Record<string, string>) => new URLSearchParams(o);

  it('lets anybody export their own week, snapped to Monday', () => {
    expect(exportTarget(q({ week_start: '2026-12-10' }), 'Alex.Sample@example.com', false))
      .toEqual({ ok: true, email: 'alex.sample@example.com', weekStart: '2026-12-07' });
    expect(exportTarget(q({ week_start: '2026-12-10', email: 'alex.sample@example.com' }), 'alex.sample@example.com', false).ok).toBe(true);
  });

  it("refuses somebody else's week unless the caller is an admin", () => {
    expect(exportTarget(q({ week_start: '2026-12-07', email: 'jordan@example.com' }), 'alex.sample@example.com', false))
      .toEqual({ ok: false, status: 403, error: 'Forbidden' });
    expect(exportTarget(q({ week_start: '2026-12-07', email: 'jordan@example.com' }), 'boss@example.com', true))
      .toEqual({ ok: true, email: 'jordan@example.com', weekStart: '2026-12-07' });
  });

  it('rejects a bad date with a 400', () => {
    expect(exportTarget(q({ week_start: '2026-13-40' }), 'alex.sample@example.com', false))
      .toMatchObject({ ok: false, status: 400 });
  });
});
