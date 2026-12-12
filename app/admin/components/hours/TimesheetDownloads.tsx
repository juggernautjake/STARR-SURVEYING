'use client';
// app/admin/components/hours/TimesheetDownloads.tsx — the two weekly downloads for one person:
// the standard Starr timesheet (.xlsx) and the activity report (PDF).
//
// Used on My time (your own hours) and on the Field team tab (anyone's, admins only — the API is
// the real boundary and answers 403 to anybody else). The file is fetched rather than linked so a
// refusal or a server error is shown here, instead of downloading a JSON error as a "timesheet".

import { useState } from 'react';
import { FileSpreadsheet, FileText } from 'lucide-react';

type Kind = 'timesheet' | 'activity-report';

/** The file name the server chose, from `filename*=UTF-8''…` or `filename="…"`. */
function fileNameFrom(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (star) {
    try {
      return decodeURIComponent(star[1]);
    } catch {
      /* fall through */
    }
  }
  const plain = /filename="([^"]+)"/i.exec(disposition);
  return plain?.[1] ?? fallback;
}

export function exportUrl(kind: Kind, weekStart: string, email?: string | null): string {
  const q = new URLSearchParams({ week_start: weekStart });
  if (email) q.set('email', email);
  return `/api/admin/time-logs/export/${kind}?${q.toString()}`;
}

interface Props {
  /** Any date in the week; the server snaps it to the Monday. */
  weekStart: string;
  /** Somebody else's email (admin only). Omit for your own. */
  email?: string | null;
  /** Class for each button, so the host page's button style is used. */
  buttonClassName?: string;
  buttonStyle?: React.CSSProperties;
  /** Shown before the buttons, e.g. "This week:". */
  label?: string;
}

export default function TimesheetDownloads({ weekStart, email, buttonClassName, buttonStyle, label }: Props) {
  const [busy, setBusy] = useState<Kind | null>(null);
  const [error, setError] = useState('');

  const download = async (kind: Kind) => {
    setBusy(kind);
    setError('');
    try {
      const res = await fetch(exportUrl(kind, weekStart, email));
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        throw new Error(json?.error ?? `Download failed (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const name = fileNameFrom(
        res.headers.get('content-disposition'),
        kind === 'timesheet' ? 'Timesheet.xlsx' : 'Activity Report.pdf',
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
      {label ? <span style={{ fontSize: 13, color: 'var(--theme-fg-secondary)' }}>{label}</span> : null}
      <button
        type="button"
        className={buttonClassName}
        style={buttonStyle}
        disabled={busy !== null}
        onClick={() => void download('timesheet')}
        title="The standard Starr timesheet for this week (Excel)"
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
          <FileSpreadsheet size={14} strokeWidth={2} aria-hidden />
          {busy === 'timesheet' ? 'Building…' : 'Timesheet (.xlsx)'}
        </span>
      </button>
      <button
        type="button"
        className={buttonClassName}
        style={buttonStyle}
        disabled={busy !== null}
        onClick={() => void download('activity-report')}
        title="What was done each day this week (PDF)"
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
          <FileText size={14} strokeWidth={2} aria-hidden />
          {busy === 'activity-report' ? 'Building…' : 'Activity report (PDF)'}
        </span>
      </button>
      {error ? (
        <span role="alert" style={{ fontSize: 12, color: 'var(--color-error-text)' }}>
          {error}
        </span>
      ) : null}
    </div>
  );
}
