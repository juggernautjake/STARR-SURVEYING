// lib/hours/activity-report-pdf.ts — an `ActivityReport` as a Letter-size PDF.
//
// Title, a one-line subtitle, a Summary table (Day | Hours | Main work), then one section per day
// with each entry's job / work type and hours as a subheading and its description and notes as
// bullets. Headings are never left alone at the foot of a page: before a day heading or an entry
// subheading is drawn, the space for it AND the first lines under it is checked, and the page is
// turned first if they would not fit together.
//
// jsPDF's built-in Helvetica only carries Latin-1, so text is passed through `pdfSafe` (curly quotes,
// dashes and ellipses become their plain forms) and bullets are drawn as dots rather than typed.

import jsPDF from 'jspdf';
import type { ActivityReport } from './timesheet-export';

const PAGE_W = 612; // Letter, points
const PAGE_H = 792;
const MARGIN = 54;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM = PAGE_H - MARGIN - 18; // room for the footer

const NAVY: [number, number, number] = [43, 65, 93];
const GREY: [number, number, number] = [90, 98, 110];
const RULE: [number, number, number] = [205, 212, 222];
const SHADE: [number, number, number] = [232, 237, 243];

/** Text Helvetica can draw. Anything outside Latin-1 that has a plain equivalent gets it. */
export function pdfSafe(s: string): string {
  return s
    .replace(/[‘’‛]/g, "'")
    .replace(/[“”‟]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/•/g, '-')
    .replace(/[   ]/g, ' ')
    .replace(/[^\u0000-ÿ]/g, '?');
}

const LINE = (size: number) => size * 1.3;

export function renderActivityReportPdf(report: ActivityReport): Buffer {
  const doc = new jsPDF({ unit: 'pt', format: 'letter', orientation: 'portrait' });
  let y = MARGIN;

  const font = (size: number, style: 'normal' | 'bold' | 'italic' = 'normal', color: [number, number, number] = [20, 24, 32]) => {
    doc.setFont('helvetica', style);
    doc.setFontSize(size);
    doc.setTextColor(...color);
  };
  const wrap = (text: string, width: number): string[] => doc.splitTextToSize(pdfSafe(text), width) as string[];
  const newPage = () => {
    doc.addPage();
    y = MARGIN;
  };
  const ensure = (needed: number) => {
    if (y + needed > BOTTOM) newPage();
  };

  // ── Title block ──
  font(20, 'bold', NAVY);
  doc.text(pdfSafe(report.title), MARGIN, y + 16);
  y += 28;
  font(11, 'normal', GREY);
  for (const line of wrap(report.subtitle, CONTENT_W)) {
    doc.text(line, MARGIN, y + 10);
    y += LINE(11);
  }
  y += 6;
  doc.setDrawColor(...NAVY);
  doc.setLineWidth(1.2);
  doc.line(MARGIN, y, PAGE_W - MARGIN, y);
  y += 18;

  // ── Summary ──
  const colDay = 78;
  const colHours = 50;
  const colWork = CONTENT_W - colDay - colHours;
  const pad = 5;

  const tableHeader = () => {
    doc.setFillColor(...SHADE);
    doc.rect(MARGIN, y, CONTENT_W, 18, 'F');
    font(9.5, 'bold', NAVY);
    doc.text('Day', MARGIN + pad, y + 12.5);
    doc.text('Hours', MARGIN + colDay + colHours - pad, y + 12.5, { align: 'right' });
    doc.text('Main work', MARGIN + colDay + colHours + pad, y + 12.5);
    y += 18;
  };

  font(13, 'bold', NAVY);
  ensure(16 + 18 + 18);
  doc.text('Summary', MARGIN, y + 11);
  y += 20;

  if (report.summary.length === 0) {
    font(10, 'italic', GREY);
    doc.text('No hours logged this week.', MARGIN, y + 10);
    y += 20;
  } else {
    tableHeader();
    for (const row of report.summary) {
      font(9.5);
      const lines = wrap(row.mainWork || '-', colWork - pad * 2);
      const h = Math.max(18, lines.length * LINE(9.5) + 6);
      if (y + h > BOTTOM) {
        newPage();
        tableHeader();
      }
      font(9.5);
      doc.text(pdfSafe(row.day), MARGIN + pad, y + 12.5);
      doc.text(row.hours, MARGIN + colDay + colHours - pad, y + 12.5, { align: 'right' });
      lines.forEach((l, i) => doc.text(l, MARGIN + colDay + colHours + pad, y + 12.5 + i * LINE(9.5)));
      y += h;
      doc.setDrawColor(...RULE);
      doc.setLineWidth(0.5);
      doc.line(MARGIN, y, PAGE_W - MARGIN, y);
    }
    font(9.5, 'bold');
    ensure(18);
    doc.text('Total', MARGIN + pad, y + 12.5);
    doc.text(String(Math.round(report.totalHours * 100) / 100), MARGIN + colDay + colHours - pad, y + 12.5, { align: 'right' });
    y += 18;
  }
  y += 14;

  // ── Days ──
  const bulletIndent = 14;
  const bulletWidth = CONTENT_W - bulletIndent - 10;

  for (const day of report.days) {
    font(10);
    const firstEntry = day.entries[0];
    const firstBullet = firstEntry?.bullets[0] ? wrap(firstEntry.bullets[0], bulletWidth).length : 0;
    // Day heading + its rule + the first entry's subheading + its first bullet, together.
    ensure(22 + 8 + LINE(10.5) + 4 + firstBullet * LINE(10) + 4);

    font(12.5, 'bold', NAVY);
    for (const line of wrap(day.heading, CONTENT_W)) {
      doc.text(line, MARGIN, y + 11);
      y += LINE(12.5);
    }
    y += 2;
    doc.setDrawColor(...RULE);
    doc.setLineWidth(0.75);
    doc.line(MARGIN, y, PAGE_W - MARGIN, y);
    y += 10;

    for (const entry of day.entries) {
      font(10);
      const firstLines = entry.bullets[0] ? wrap(entry.bullets[0], bulletWidth).length : 0;
      font(10.5, 'bold');
      const headLines = wrap(entry.heading, CONTENT_W);
      ensure(headLines.length * LINE(10.5) + 4 + firstLines * LINE(10));

      font(10.5, 'bold', [30, 36, 48]);
      for (const line of headLines) {
        doc.text(line, MARGIN, y + 9);
        y += LINE(10.5);
      }
      y += 3;

      font(10);
      for (const bullet of entry.bullets) {
        const lines = wrap(bullet, bulletWidth);
        lines.forEach((line, i) => {
          ensure(LINE(10));
          if (i === 0) {
            doc.setFillColor(60, 66, 78);
            doc.circle(MARGIN + 5, y + 5.5, 1.6, 'F');
          }
          font(10);
          doc.text(line, MARGIN + bulletIndent, y + 9);
          y += LINE(10);
        });
        y += 1.5;
      }
      if (entry.bullets.length === 0) {
        font(10, 'italic', GREY);
        ensure(LINE(10));
        doc.text('No description given.', MARGIN + bulletIndent, y + 9);
        y += LINE(10);
      }
      y += 8;
    }
    y += 8;
  }

  // ── Footer on every page ──
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p += 1) {
    doc.setPage(p);
    font(8, 'normal', GREY);
    doc.text(pdfSafe(report.footer), MARGIN, PAGE_H - MARGIN + 14);
    doc.text(`Page ${p} of ${pages}`, PAGE_W - MARGIN, PAGE_H - MARGIN + 14, { align: 'right' });
  }

  return Buffer.from(doc.output('arraybuffer'));
}
