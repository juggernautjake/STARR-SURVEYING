// app/admin/equipment/maintenance/page.tsx — §5.12.7.4 (F10.7-f)
//
// Maintenance calendar page. Consumes the F10.7-e aggregator
// at GET /api/admin/maintenance/calendar. Three regions:
//
//   * Month grid (7 columns; rows = weeks of the chosen month)
//     — each day cell shows the date + up to 3 event chips +
//     overflow indicator. Click a chip → F10.7-g detail page.
//   * Upcoming sidebar — next-30-days events sorted ASC.
//   * Next-due table — schedule-driven rollup beneath the
//     calendar; rows in the lead window highlight amber, past
//     due highlight red.
//
// Auth: useSession sign-in gate; the aggregator enforces
// EQUIPMENT_ROLES server-side.
'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { LoadingState } from '@/app/admin/components/ui';
import { AlertTriangle } from 'lucide-react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';

import { usePageError } from '../../hooks/usePageError';

interface CalEvent {
  id: string;
  equipment_inventory_id: string | null;
  vehicle_id: string | null;
  kind: string;
  origin: string;
  state: string;
  scheduled_for: string | null;
  started_at: string | null;
  completed_at: string | null;
  expected_back_at: string | null;
  vendor_name: string | null;
  summary: string;
  equipment_name: string | null;
}

interface DayBucket {
  date: string;
  events: CalEvent[];
}

interface NextDueRow {
  schedule_id: string;
  equipment_id: string;
  equipment_name: string | null;
  kind: string;
  frequency_months: number;
  lead_time_days: number;
  last_completed_at: string | null;
  next_due_at: string;
  days_until_due: number;
  in_lead_window: boolean;
}

interface CalendarResponse {
  month: { from: string; to: string };
  days: DayBucket[];
  upcoming: CalEvent[];
  failed_qa: CalEvent[];
  next_due_per_equipment: NextDueRow[];
  summary: {
    month_event_count: number;
    open_count: number;
    by_state: Record<string, number>;
    upcoming_count: number;
    failed_qa_count: number;
    schedules_count: number;
    pairs_count: number;
    due_in_lead_window: number;
  };
  filters: {
    month: string;
    equipment_id: string | null;
    kind: string | null;
  };
}

const ALLOWED_KINDS = [
  'calibration',
  'repair',
  'firmware_update',
  'inspection',
  'cleaning',
  'scheduled_service',
  'damage_triage',
  'recall',
  'software_license',
];

function todayMonth(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function shiftMonth(month: string, delta: number): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return month;
  const d = new Date(Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, 1));
  d.setUTCMonth(d.getUTCMonth() + delta);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function leadingPadCount(firstDayIso: string): number {
  const d = new Date(`${firstDayIso}T00:00:00.000Z`);
  return d.getUTCDay(); // 0 = Sun, 6 = Sat
}

function dayLabel(iso: string): string {
  return new Date(`${iso}T12:00:00.000Z`).toLocaleDateString([], {
    day: 'numeric',
  });
}

export default function MaintenanceCalendarPage() {
  const { data: session } = useSession();
  const { safeFetch } = usePageError('MaintenanceCalendarPage');

  const [month, setMonth] = useState<string>(todayMonth());
  const [equipmentFilter, setEquipmentFilter] = useState<string>('');
  const [kindFilter, setKindFilter] = useState<string>('');
  const [data, setData] = useState<CalendarResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchCalendar = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ month });
    if (equipmentFilter.trim()) params.set('equipment_id', equipmentFilter.trim());
    if (kindFilter) params.set('kind', kindFilter);
    const res = await safeFetch<CalendarResponse>(
      `/api/admin/maintenance/calendar?${params.toString()}`
    );
    setLoading(false);
    if (res) setData(res);
  }, [month, equipmentFilter, kindFilter, safeFetch]);

  useEffect(() => {
    void fetchCalendar();
  }, [fetchCalendar]);

  const monthLabel = useMemo(() => {
    const m = /^(\d{4})-(\d{2})$/.exec(month);
    if (!m) return month;
    const d = new Date(Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, 1));
    return d.toLocaleDateString([], { month: 'long', year: 'numeric' });
  }, [month]);

  const padCount = useMemo(() => {
    if (!data || data.days.length === 0) return 0;
    return leadingPadCount(data.days[0].date);
  }, [data]);

  if (!session?.user?.email) {
    return <div style={styles.empty}>Sign in required.</div>;
  }

  return (
    <div style={styles.wrap}>
      <header style={styles.header}>
        <div>
          <h1 style={styles.h1}>Maintenance · {monthLabel}</h1>
          <p style={styles.subtitle}>
            A month-at-a-glance calendar of every scheduled and open
            maintenance task — calibrations coming due, repairs in
            progress, and recurring services like oil changes. Click
            any chip on the calendar to open the work order, see
            history, or close it out.
          </p>
        </div>
        <div style={styles.headerControls}>
          <button
            type="button"
            onClick={() => setMonth(shiftMonth(month, -1))}
            style={styles.navBtn}
          >
            ← Prev
          </button>
          <button
            type="button"
            onClick={() => setMonth(todayMonth())}
            style={styles.navBtn}
          >
            This month
          </button>
          <button
            type="button"
            onClick={() => setMonth(shiftMonth(month, 1))}
            style={styles.navBtn}
          >
            Next →
          </button>
          <button
            type="button"
            onClick={() => void fetchCalendar()}
            disabled={loading}
            style={styles.refreshBtn}
          >
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
      </header>

      <div style={styles.filterBar}>
        <div style={styles.filterGroup}>
          <span style={styles.filterLabel}>Equipment</span>
          <input
            type="text"
            placeholder="UUID (optional)"
            value={equipmentFilter}
            onChange={(e) => setEquipmentFilter(e.target.value)}
            style={styles.textInput}
          />
        </div>
        <div style={styles.filterGroup}>
          <span style={styles.filterLabel}>Kind</span>
          <select
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value)}
            style={styles.select}
          >
            <option value="">all</option>
            {ALLOWED_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </div>
      </div>

      {data ? (
        <>
          <div style={styles.summaryBar}>
            <span style={styles.summaryStrong}>
              {data.summary.month_event_count}
            </span>
            <span style={styles.muted}>this month ·</span>
            <span style={styles.summaryStrong}>
              {data.summary.open_count}
            </span>
            <span style={styles.muted}>open ·</span>
            <span style={styles.summaryStrong}>
              {data.summary.upcoming_count}
            </span>
            <span style={styles.muted}>upcoming (30d) ·</span>
            <span
              style={
                data.summary.due_in_lead_window > 0
                  ? styles.summaryAmber
                  : styles.summaryStrong
              }
            >
              {data.summary.due_in_lead_window}
            </span>
            <span style={styles.muted}>schedules in lead window</span>
            {data.summary.failed_qa_count > 0 ? (
              <>
                <span style={styles.muted}>·</span>
                <span style={styles.summaryRed}>
                  {data.summary.failed_qa_count}
                </span>
                <span style={styles.muted}>failed QA</span>
              </>
            ) : null}
          </div>

          <FailedQaPanel events={data.failed_qa} />

          <div style={styles.layout}>
            <section style={styles.calendarRegion}>
              <div style={styles.dowRow}>
                {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                  <div key={d} style={styles.dowCell}>
                    {d}
                  </div>
                ))}
              </div>
              <div style={styles.monthGrid}>
                {Array.from({ length: padCount }).map((_, i) => (
                  <div key={`pad-${i}`} style={styles.padCell} />
                ))}
                {data.days.map((bucket) => (
                  <div key={bucket.date} style={styles.dayCell}>
                    <div style={styles.dayCellHeader}>
                      <span style={styles.dayNumber}>
                        {dayLabel(bucket.date)}
                      </span>
                      {bucket.events.length > 0 ? (
                        <span style={styles.dayCount}>
                          {bucket.events.length}
                        </span>
                      ) : null}
                    </div>
                    <div style={styles.eventList}>
                      {bucket.events.slice(0, 3).map((e) => (
                        <Link
                          key={e.id}
                          href={`/admin/equipment/maintenance/${e.id}`}
                          style={chipStyle(e.state)}
                          title={`${e.kind} · ${e.summary}`}
                        >
                          <span style={styles.chipLabel}>
                            {e.equipment_name ?? e.kind}
                          </span>
                        </Link>
                      ))}
                      {bucket.events.length > 3 ? (
                        <span style={styles.overflowChip}>
                          +{bucket.events.length - 3} more
                        </span>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <aside style={styles.sidebar}>
              <h2 style={styles.h2}>Upcoming (30d)</h2>
              {data.upcoming.length === 0 ? (
                <div style={styles.sidebarEmpty}>
                  No open work in the next 30 days.
                </div>
              ) : (
                <ul style={styles.upcomingList}>
                  {data.upcoming.map((e) => (
                    <li key={e.id} style={styles.upcomingItem}>
                      <Link
                        href={`/admin/equipment/maintenance/${e.id}`}
                        style={styles.upcomingLink}
                      >
                        <div style={styles.upcomingTitle}>
                          {e.equipment_name ?? e.kind}
                        </div>
                        <div style={styles.upcomingMeta}>
                          {e.scheduled_for
                            ? new Date(e.scheduled_for).toLocaleDateString()
                            : '—'}
                          {' · '}
                          <span style={chipStyle(e.state)}>{e.state}</span>
                        </div>
                        <div style={styles.upcomingSummary}>{e.summary}</div>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </aside>
          </div>

          <section style={styles.nextDueSection}>
            <h2 style={styles.h2}>
              Next due per equipment{' '}
              <span style={styles.h2Hint}>
                (from {data.summary.schedules_count} schedules across{' '}
                {data.summary.pairs_count} pairs)
              </span>
            </h2>
            {data.next_due_per_equipment.length === 0 ? (
              <div style={styles.empty}>
                No recurring maintenance schedules set up yet. Add
                one from the schedule editor to start seeing
                upcoming due dates here.
              </div>
            ) : (
              <div className="admin-table-wrap"><table style={styles.table}>
                <thead>
                  <tr>
                    <th style={styles.th}>Equipment</th>
                    <th style={styles.th}>Kind</th>
                    <th style={styles.thRight}>Frequency</th>
                    <th style={styles.thRight}>Last completed</th>
                    <th style={styles.thRight}>Next due</th>
                    <th style={styles.thRight}>Days until</th>
                  </tr>
                </thead>
                <tbody>
                  {data.next_due_per_equipment.map((r) => (
                    <tr
                      key={`${r.schedule_id}:${r.equipment_id}`}
                      style={dueRowStyle(r.days_until_due, r.in_lead_window)}
                    >
                      <td style={styles.td}>
                        <Link
                          href={`/admin/equipment/${r.equipment_id}`}
                          style={styles.link}
                        >
                          {r.equipment_name ??
                            r.equipment_id.slice(0, 8)}
                        </Link>
                      </td>
                      <td style={styles.td}>{r.kind}</td>
                      <td style={styles.tdRight}>
                        {r.frequency_months}mo
                      </td>
                      <td style={styles.tdRight}>
                        {r.last_completed_at
                          ? new Date(r.last_completed_at).toLocaleDateString()
                          : <span style={styles.muted}>never</span>}
                      </td>
                      <td style={styles.tdRight}>
                        {new Date(r.next_due_at).toLocaleDateString()}
                      </td>
                      <td style={styles.tdRight}>
                        {r.days_until_due}d
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </section>
        </>
      ) : loading ? (
        <LoadingState />
      ) : (
        <div style={styles.empty}>
          Failed to load. Check the error log; refresh.
        </div>
      )}
    </div>
  );
}

// F10.7-j-ii — dedicated panel for failed_qa events. Sits above
// the calendar grid so a calibration that lapsed last month
// stays in the EM&apos;s field of view even when the month
// scrubs forward. Click → detail page, where the EM can re-open
// the event back to in_progress.
function FailedQaPanel({ events }: { events: CalEvent[] }) {
  if (events.length === 0) return null;
  return (
    <div style={failedQaStyles.panel}>
      <header style={failedQaStyles.panelHeader}>
        <span style={failedQaStyles.panelIcon}><AlertTriangle size={18} strokeWidth={2} /></span>
        <strong style={failedQaStyles.panelTitle}>
          {events.length} failed QA{' '}
          {events.length === 1 ? 'event' : 'events'} need re-work
        </strong>
        <span style={failedQaStyles.panelHint}>
          Open the detail page to re-open the event back to in_progress.
        </span>
      </header>
      <ul style={failedQaStyles.list}>
        {events.slice(0, 10).map((e) => (
          <li key={e.id} style={failedQaStyles.item}>
            <Link
              href={`/admin/equipment/maintenance/${e.id}`}
              style={failedQaStyles.itemLink}
            >
              <span style={failedQaStyles.itemEquip}>
                {e.equipment_name ?? '(no equipment)'}
              </span>
              <span style={failedQaStyles.itemKind}>{e.kind}</span>
              <span style={failedQaStyles.itemSummary}>{e.summary}</span>
              <span style={failedQaStyles.itemDate}>
                {e.scheduled_for
                  ? e.scheduled_for.slice(0, 10)
                  : 'no scheduled_for'}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {events.length > 10 ? (
        <div style={failedQaStyles.overflow}>
          +{events.length - 10} more — narrow the kind filter or scroll
          the calendar grid for older entries.
        </div>
      ) : null}
    </div>
  );
}

const failedQaStyles: Record<string, React.CSSProperties> = {
  panel: {
    background: 'var(--color-error-bg)',
    border: '1px solid #FCA5A5',
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
  },
  panelHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap' as const,
    marginBottom: 12,
  },
  panelIcon: {
    fontSize: 18,
    color: '#B91C1C',
  },
  panelTitle: {
    color: '#7F1D1D',
    fontSize: 14,
    fontWeight: 600,
  },
  panelHint: {
    color: '#9F1239',
    fontSize: 11,
    fontStyle: 'italic' as const,
  },
  list: {
    listStyle: 'none',
    padding: 0,
    margin: 0,
    display: 'flex',
    flexDirection: 'column' as const,
    gap: 6,
  },
  item: { width: '100%' },
  itemLink: {
    display: 'grid',
    gridTemplateColumns: '180px 110px 1fr 90px',
    alignItems: 'center',
    gap: 12,
    padding: '8px 12px',
    background: 'var(--color-bg-card)',
    border: '1px solid #FCA5A5',
    borderLeft: '3px solid #B91C1C',
    borderRadius: 6,
    color: 'var(--theme-fg-primary, #111827)',
    textDecoration: 'none',
    fontSize: 12,
  },
  itemEquip: {
    fontWeight: 600,
    color: 'var(--theme-fg-primary, #111827)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap' as const,
  },
  itemKind: {
    background: 'var(--color-bg-subtle)',
    padding: '2px 8px',
    borderRadius: 4,
    fontSize: 11,
    color: 'var(--theme-fg-secondary, #374151)',
    textTransform: 'capitalize' as const,
    justifySelf: 'start' as const,
  },
  itemSummary: {
    color: 'var(--theme-fg-secondary, #374151)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap' as const,
  },
  itemDate: {
    color: 'var(--color-text-tertiary)',
    fontSize: 11,
    fontFamily: 'Menlo, monospace',
    textAlign: 'right' as const,
  },
  overflow: {
    fontSize: 11,
    color: '#9F1239',
    fontStyle: 'italic' as const,
    marginTop: 8,
    paddingTop: 8,
    borderTop: '1px dashed #FCA5A5',
  },
};

function chipStyle(state: string): React.CSSProperties {
  const map: Record<string, React.CSSProperties> = {
    scheduled: { background: '#DBEAFE', color: '#1E3A8A' },
    in_progress: { background: 'var(--color-brand-navy)', color: 'var(--color-text-on-brand)' },
    awaiting_parts: { background: '#FEF3C7', color: '#78350F' },
    awaiting_vendor: { background: '#FEF3C7', color: '#78350F' },
    complete: { background: '#DCFCE7', color: '#166534' },
    failed_qa: {
      background: '#FEE2E2',
      color: '#7F1D1D',
      border: '1.5px solid #B91C1C',
    },
    cancelled: {
      background: 'var(--color-bg-card)',
      color: 'var(--color-text-muted)',
      border: '1px dashed #D1D5DB',
    },
  };
  return {
    display: 'inline-block',
    padding: '2px 6px',
    borderRadius: 4,
    fontSize: 10,
    fontWeight: 600,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.04em',
    textDecoration: 'none',
    maxWidth: '100%',
    overflow: 'hidden',
    whiteSpace: 'nowrap' as const,
    textOverflow: 'ellipsis',
    ...(map[state] ?? { background: 'var(--color-bg-subtle)', color: 'var(--theme-fg-secondary, #374151)' }),
  };
}

function dueRowStyle(daysUntilDue: number, inLeadWindow: boolean): React.CSSProperties {
  if (daysUntilDue < 0) {
    return { background: '#FEE2E2' };
  }
  if (inLeadWindow) {
    return { background: 'var(--color-warning-bg)' };
  }
  return {};
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { padding: '24px', maxWidth: 1300, margin: '0 auto' },
  /* admin-ui-alignment-2026-08-15 (A11) — a space-between header with no wrap: on a 390px
   * phone the title takes the width it needs and the action cluster runs off the right edge, so
   * Refresh and the period buttons were unreachable. Four equipment/personnel pages shared this
   * exact shape. */
  header: {
    display: 'flex',
    flexWrap: 'wrap' as const,
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 16,
    marginBottom: 16,
  },
  h1: { fontSize: 22, fontWeight: 600, margin: '0 0 4px' },
  h2: {
    fontSize: 14,
    fontWeight: 600,
    margin: '0 0 8px',
    display: 'flex',
    alignItems: 'baseline',
    gap: 6,
  },
  h2Hint: { fontSize: 11, color: 'var(--color-text-muted)', fontWeight: 400 },
  subtitle: { fontSize: 13, color: 'var(--color-text-tertiary)', margin: 0, maxWidth: 720 },
  headerControls: { display: 'flex', flexWrap: 'wrap' as const, gap: 8, alignItems: 'center' },
  /* admin-ui-alignment-2026-08-15 (A11) — nowrap. Squeezed into a phone-width row these
   * buttons wrapped their own labels instead, growing to 56 and 76px beside a 33px Refresh:
   * three heights in one nav cluster, all of them accidental. A button that will not fit
   * should move to the next line, not fold in half. */
  navBtn: {
    whiteSpace: 'nowrap' as const,
    padding: '6px 12px',
    border: '1px solid #E2E5EB',
    borderRadius: 6,
    background: 'var(--color-bg-card)',
    fontSize: 13,
    cursor: 'pointer',
  },
  refreshBtn: {
    padding: '6px 12px',
    border: 'none',
    borderRadius: 6,
    background: 'var(--color-brand-navy)',
    color: 'var(--color-text-on-brand)',
    fontSize: 13,
    cursor: 'pointer',
    fontWeight: 500,
  },
  filterBar: {
    display: 'flex',
    flexWrap: 'wrap' as const,
    alignItems: 'center',
    gap: 16,
    padding: '12px 16px',
    background: 'var(--color-bg-app)',
    border: '1px solid #E2E5EB',
    borderRadius: 8,
    marginBottom: 12,
  },
  /* admin-ui-alignment-2026-08-15 (A11) — `minWidth: 0` so the group can actually shrink. A flex
   * item defaults to `min-width: auto`, which is its content's intrinsic width, so the 280px input
   * inside could never give ground and the group sat 6px past the right edge of a phone. The cap on
   * the input alone was not enough: nothing was asking it to shrink. */
  filterGroup: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, maxWidth: '100%' },
  filterLabel: { fontSize: 12, color: 'var(--color-text-tertiary)', fontWeight: 500 },
  textInput: {
    padding: '4px 8px',
    border: '1px solid #E2E5EB',
    borderRadius: 6,
    fontSize: 12,
    fontFamily: 'inherit',
    /* admin-ui-alignment-2026-08-15 (A11) — a flat `width: 280` plus its label put this 6px past
     * the right edge of a 390px phone. The `max-width: 100%` guard in forms.css cannot help an
     * inline style, so the cap is stated where the width is. */
    width: 280,
    maxWidth: '100%',
    /* A flex item will not shrink below its intrinsic min-width without this, so `max-width` alone
     * left it 6px over. */
    minWidth: 0,
  },
  select: {
    padding: '4px 8px',
    border: '1px solid #E2E5EB',
    borderRadius: 6,
    fontSize: 12,
    fontFamily: 'inherit',
    background: 'var(--color-bg-card)',
  },
  summaryBar: {
    display: 'flex',
    flexWrap: 'wrap' as const,
    alignItems: 'center',
    gap: 6,
    padding: '12px 16px',
    background: 'var(--color-bg-app)',
    border: '1px solid #E2E5EB',
    borderRadius: 8,
    marginBottom: 12,
    fontSize: 13,
  },
  summaryStrong: { color: 'var(--theme-fg-primary, #111827)', fontWeight: 600 },
  summaryAmber: { color: '#B45309', fontWeight: 600 },
  summaryRed: { color: '#B91C1C', fontWeight: 700 },
  muted: { color: 'var(--color-text-muted)' },
  layout: {
    display: 'grid',
    /* admin-ui-alignment-2026-08-15 (A11) — `1fr 280px` never collapses, so on a 390px phone the
     * "Upcoming (30d)" sidebar sat 182px off the right edge, entirely unreadable. `auto-fit` with a
     * 280px floor gives the same two columns wherever they fit and one column where they do not,
     * without a media query to keep in sync with the rest of the file. */
    gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
    gap: 16,
    marginBottom: 16,
  },
  calendarRegion: {
    background: 'var(--color-bg-card)',
    border: '1px solid #E2E5EB',
    borderRadius: 12,
    padding: 12,
  },
  dowRow: {
    display: 'grid',
    gridTemplateColumns: 'repeat(7, 1fr)',
    gap: 4,
    marginBottom: 4,
  },
  dowCell: {
    fontSize: 11,
    fontWeight: 600,
    color: 'var(--color-text-tertiary)',
    textTransform: 'uppercase' as const,
    letterSpacing: '0.04em',
    padding: '4px 0',
    textAlign: 'center' as const,
  },
  monthGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(7, 1fr)',
    gap: 4,
  },
  padCell: {
    background: '#FAFBFC',
    borderRadius: 6,
    minHeight: 110,
  },
  dayCell: {
    background: 'var(--color-bg-card)',
    border: '1px solid #F1F2F4',
    borderRadius: 6,
    padding: 6,
    minHeight: 110,
    display: 'flex',
    flexDirection: 'column' as const,
    gap: 4,
  },
  dayCellHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    fontSize: 11,
  },
  dayNumber: { color: 'var(--theme-fg-secondary, #374151)', fontWeight: 500 },
  dayCount: {
    background: 'var(--color-bg-subtle)',
    color: 'var(--color-text-tertiary)',
    padding: '0 6px',
    borderRadius: 999,
    fontSize: 10,
    fontWeight: 600,
  },
  eventList: {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: 2,
    overflow: 'hidden',
  },
  chipLabel: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  overflowChip: {
    fontSize: 10,
    color: 'var(--color-text-tertiary)',
    padding: '2px 6px',
  },
  sidebar: {
    background: 'var(--color-bg-card)',
    border: '1px solid #E2E5EB',
    borderRadius: 12,
    padding: 12,
  },
  sidebarEmpty: {
    padding: 12,
    fontSize: 12,
    color: 'var(--color-text-muted)',
    fontStyle: 'italic' as const,
  },
  upcomingList: {
    listStyle: 'none',
    padding: 0,
    margin: 0,
    display: 'flex',
    flexDirection: 'column' as const,
    gap: 8,
  },
  upcomingItem: {
    borderBottom: '1px solid #F1F2F4',
    paddingBottom: 8,
  },
  upcomingLink: {
    display: 'block',
    color: 'inherit',
    textDecoration: 'none',
  },
  upcomingTitle: {
    fontWeight: 600,
    fontSize: 13,
    color: 'var(--theme-fg-primary, #111827)',
  },
  upcomingMeta: {
    fontSize: 11,
    color: 'var(--color-text-tertiary)',
    margin: '2px 0',
    display: 'flex',
    alignItems: 'center',
    gap: 4,
  },
  upcomingSummary: {
    fontSize: 11,
    color: 'var(--theme-fg-secondary, #374151)',
  },
  nextDueSection: {
    background: 'var(--color-bg-card)',
    border: '1px solid #E2E5EB',
    borderRadius: 12,
    padding: 16,
  },
  table: { width: '100%', borderCollapse: 'collapse' as const, fontSize: 13 },
  th: {
    textAlign: 'left' as const,
    padding: '8px 12px',
    background: 'var(--color-bg-app)',
    borderBottom: '1px solid #E2E5EB',
    fontSize: 11,
    color: 'var(--color-text-tertiary)',
    fontWeight: 600,
    letterSpacing: '0.04em',
    textTransform: 'uppercase' as const,
  },
  thRight: {
    textAlign: 'right' as const,
    padding: '8px 12px',
    background: 'var(--color-bg-app)',
    borderBottom: '1px solid #E2E5EB',
    fontSize: 11,
    color: 'var(--color-text-tertiary)',
    fontWeight: 600,
    letterSpacing: '0.04em',
    textTransform: 'uppercase' as const,
  },
  td: { padding: '8px 12px', borderBottom: '1px solid #F1F2F4' },
  tdRight: {
    padding: '8px 12px',
    borderBottom: '1px solid #F1F2F4',
    textAlign: 'right' as const,
  },
  link: { color: 'var(--color-brand-navy)', textDecoration: 'none', fontWeight: 500 },
  empty: {
    padding: 32,
    textAlign: 'center' as const,
    color: 'var(--color-text-tertiary)',
    fontSize: 13,
    background: 'var(--color-bg-card)',
    border: '1px solid #E2E5EB',
    borderRadius: 12,
  },
};
