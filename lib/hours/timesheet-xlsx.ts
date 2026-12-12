// lib/hours/timesheet-xlsx.ts — a `WeekExport` laid out as the standard Starr timesheet.
//
// The layout follows "<Name> Timesheet- DATE - DATE.xlsx" (the office template): TIME SHEET across
// B1:F1, name and period on row 2, address on rows 3-4, the "Employee Name:" line on row 7, the
// Date | Start Time | End Time | Project | Detail | Total Hours table from row 9, then Weekly Totals
// and the Completed line.
//
// ── WHY THE STYLES ARE WRITTEN BY HAND ───────────────────────────────────────────────────────────
//
// SheetJS community edition writes values, merges, column widths and row heights, but drops every
// cell style (fonts, borders, wrap, number formats) and the print setup. A timesheet without its
// bold 24pt title, its grid and wrapped Detail column is not the template. So SheetJS writes the
// workbook, and then — with jszip, already a dependency — this file swaps in a small stylesheet,
// stamps each cell with its style index, and adds landscape / fit-to-one-page-wide print setup.
// All of it is plain SpreadsheetML that Excel, LibreOffice and Google Sheets read.
//
// The weekly total is written as a NUMBER, not a formula, so viewers that never recalculate
// (phone previews, mail clients) still show it.

import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { addressLines, usDate, type WeekExport } from './timesheet-export';

/** Excel's day number for a `YYYY-MM-DD` (1900 date system). */
export function excelSerial(iso: string): number {
  const ms = Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
  return Math.round(ms / 86_400_000) + 25_569;
}

/** Column widths in characters: A12, B11, C11, D26, E64, F11. */
export const COLUMN_WIDTHS = [12, 11, 11, 26, 64, 11];

/** Rough wrapped-line count for a cell of `width` characters (Arial 10 fits ~1.15 chars a unit). */
export function wrappedLines(text: string, width: number): number {
  const perLine = Math.max(1, Math.floor(width * 1.15));
  return text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / perLine)), 0);
}

// Style indices into CELL_XFS below.
const S = {
  normal: 0,
  title: 1,
  text: 2,
  period: 3,
  label: 4,
  forCompany: 5,
  header: 6,
  date: 7,
  time: 8,
  project: 9,
  detail: 10,
  hours: 11,
  totalLabel: 12,
  totalBlank: 13,
  totalHours: 14,
  completed: 15,
  /** Row 7: the narrow A-C columns shrink their text to fit rather than spill or clip. */
  fitText: 16,
} as const;

const NAVY = 'FF2B415D';

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="3"><numFmt numFmtId="164" formatCode="m/d/yyyy"/><numFmt numFmtId="165" formatCode="h:mm AM/PM"/><numFmt numFmtId="166" formatCode="0.00"/></numFmts>
<fonts count="5">
<font><sz val="10"/><color rgb="FF000000"/><name val="Arial"/><family val="2"/></font>
<font><b/><sz val="24"/><color rgb="${NAVY}"/><name val="Arial"/><family val="2"/></font>
<font><b/><sz val="10"/><color rgb="${NAVY}"/><name val="Arial"/><family val="2"/></font>
<font><b/><sz val="10"/><color rgb="FF000000"/><name val="Arial"/><family val="2"/></font>
<font><i/><sz val="10"/><color rgb="FF000000"/><name val="Arial"/><family val="2"/></font>
</fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EDF3"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="3">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border>
<border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="medium"><color rgb="FF000000"/></top><bottom style="medium"><color rgb="FF000000"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="17">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment shrinkToFit="1"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>
<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
<xf numFmtId="166" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="2" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="2" xfId="0" applyBorder="1"/>
<xf numFmtId="166" fontId="3" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment shrinkToFit="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

export interface TimesheetLayout {
  /** Cell values by A1 reference. Strings, numbers, or null for a styled blank. */
  cells: Record<string, string | number | null>;
  /** Style index per A1 reference. */
  styles: Record<string, number>;
  merges: string[];
  /** Row heights in points, by 1-based row number. */
  rowHeights: Record<number, number>;
  /** 1-based row numbers of the data, totals and completed rows. */
  firstDataRow: number;
  totalsRow: number;
  completedRow: number;
}

const COLS = ['A', 'B', 'C', 'D', 'E', 'F'];

/** Pure: every cell, style and merge of the sheet. Tested on its own. */
export function timesheetLayout(data: WeekExport): TimesheetLayout {
  const cells: TimesheetLayout['cells'] = {};
  const styles: TimesheetLayout['styles'] = {};
  const rowHeights: TimesheetLayout['rowHeights'] = { 1: 34 };
  const put = (ref: string, v: string | number | null, s: number) => {
    cells[ref] = v;
    styles[ref] = s;
  };

  const name = data.employee.name;
  const [addr1, addr2] = addressLines(data.employee.address);

  put('B1', 'TIME SHEET', S.title);
  put('A2', name, S.text);
  put('C2', `${usDate(data.week.start)} - ${usDate(data.week.end)}`, S.period);
  if (addr1) put('A3', addr1, S.text);
  if (addr2) put('A4', addr2, S.text);

  put('A7', 'Employee Name:', S.label);
  put('B7', name, S.fitText);
  if (data.employee.jobTitle) put('C7', data.employee.jobTitle, S.fitText);
  put('D7', data.firmName ? `For: ${data.firmName}` : 'For:', S.forCompany);

  ['Date', 'Start Time', 'End Time', 'Project', 'Detail', 'Total Hours'].forEach((h, i) => put(`${COLS[i]}9`, h, S.header));
  rowHeights[9] = 18;

  let r = 10;
  const firstDataRow = r;
  for (const row of data.rows) {
    put(`A${r}`, excelSerial(row.date), S.date);
    put(`B${r}`, row.start, S.time);
    put(`C${r}`, row.end, S.time);
    // Status sits under the project name, so the hours cell stays a plain number.
    const project = `${row.project}\n(${row.status})`;
    put(`D${r}`, project, S.project);
    put(`E${r}`, row.detail, S.detail);
    put(`F${r}`, row.hours, S.hours);
    const lines = Math.max(wrappedLines(project, COLUMN_WIDTHS[3]), wrappedLines(row.detail || ' ', COLUMN_WIDTHS[4]));
    rowHeights[r] = Math.max(15, Math.ceil(lines * 12.75 + 4));
    r += 1;
  }
  if (data.rows.length === 0) {
    COLS.forEach((c) => put(`${c}${r}`, null, c === 'E' ? S.detail : S.project));
    cells[`E${r}`] = 'No hours logged this week.';
    r += 1;
  }

  const totalsRow = r;
  put(`A${totalsRow}`, 'Weekly Totals', S.totalLabel);
  ['B', 'C', 'D', 'E'].forEach((c) => put(`${c}${totalsRow}`, null, S.totalBlank));
  put(`F${totalsRow}`, data.totalHours, S.totalHours);
  rowHeights[totalsRow] = 18;

  const completedRow = totalsRow + 2;
  put(`A${completedRow}`, 'Completed', S.completed);
  put(`B${completedRow}`, 'Date: ', S.completed);
  put(`C${completedRow}`, usDate(data.generatedOn), S.text);

  return {
    cells,
    styles,
    merges: ['B1:F1', 'C2:F2', 'D7:F7'],
    rowHeights,
    firstDataRow,
    totalsRow,
    completedRow,
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The finished .xlsx file. */
export async function renderTimesheetXlsx(data: WeekExport): Promise<Buffer> {
  const layout = timesheetLayout(data);

  const ws: XLSX.WorkSheet = {};
  let maxRow = 1;
  for (const [ref, v] of Object.entries(layout.cells)) {
    maxRow = Math.max(maxRow, XLSX.utils.decode_cell(ref).r + 1);
    ws[ref] = typeof v === 'number' ? { t: 'n', v } : { t: 's', v: v ?? '' };
  }
  ws['!ref'] = `A1:F${maxRow}`;
  ws['!merges'] = layout.merges.map((m) => XLSX.utils.decode_range(m));
  ws['!cols'] = COLUMN_WIDTHS.map((wch) => ({ wch }));
  const rows: XLSX.RowInfo[] = [];
  for (const [row, hpt] of Object.entries(layout.rowHeights)) rows[Number(row) - 1] = { hpt };
  ws['!rows'] = rows;
  ws['!margins'] = { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 };

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Timesheet');
  const raw = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', bookSST: true, compression: true }) as Buffer;

  // ── Post-process: styles, cell style indices, print setup ──
  const zip = await JSZip.loadAsync(raw);
  zip.file('xl/styles.xml', STYLES_XML);

  const sheetPath = 'xl/worksheets/sheet1.xml';
  let xml = await zip.file(sheetPath)!.async('string');
  for (const [ref, s] of Object.entries(layout.styles)) {
    const re = new RegExp(`<c r="${escapeRegExp(ref)}"((?: [A-Za-z:]+="[^"]*")*)(/?)>`);
    xml = xml.replace(re, (_m, attrs: string, selfClose: string) =>
      `<c r="${ref}"${attrs.replace(/ s="\d+"/, '')} s="${s}"${selfClose}>`,
    );
  }
  // sheetPr must be the worksheet's first child; pageSetup follows pageMargins.
  xml = xml.replace(/<sheetPr[^>]*\/>|<sheetPr[^>]*>[\s\S]*?<\/sheetPr>/, '');
  xml = xml.replace(/(<worksheet[^>]*>)/, '$1<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>');
  xml = xml.replace(/(<pageMargins[^>]*\/>)/, '$1<pageSetup orientation="landscape" paperSize="1" fitToWidth="1" fitToHeight="0"/>');
  zip.file(sheetPath, xml);

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
