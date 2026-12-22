// "Pay, then download." The customer portal shows a sealed document exists but withholds its
// file_url until the job is paid or the post-payment flow released it. See lib/payments/portal-gate.ts.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { hasOutstandingBalance, filesUnlocked, gateDeliverableFiles, LOCKED_REASON } from '@/lib/payments/portal-gate';

describe('hasOutstandingBalance', () => {
  it('true when any invoice is issued/partial/overdue', () => {
    expect(hasOutstandingBalance([{ status: 'paid' }, { status: 'issued' }])).toBe(true);
    expect(hasOutstandingBalance([{ status: 'partial' }])).toBe(true);
    expect(hasOutstandingBalance([{ status: 'overdue' }])).toBe(true);
  });
  it('false when everything is paid, or there are no invoices', () => {
    expect(hasOutstandingBalance([{ status: 'paid' }, { status: 'paid' }])).toBe(false);
    expect(hasOutstandingBalance([])).toBe(false);
    expect(hasOutstandingBalance(null)).toBe(false);
  });
});

describe('filesUnlocked', () => {
  it('unlocked once the post-payment flow released the files', () => {
    expect(filesUnlocked('2026-12-20T00:00:00Z', [{ status: 'issued' }])).toBe(true); // released beats owing
  });
  it('unlocked when nothing is owed (paid, or no invoice)', () => {
    expect(filesUnlocked(null, [{ status: 'paid' }])).toBe(true);
    expect(filesUnlocked(null, [])).toBe(true);
  });
  it('locked when there is an outstanding balance and no release', () => {
    expect(filesUnlocked(null, [{ status: 'issued' }])).toBe(false);
    expect(filesUnlocked(null, [{ status: 'partial' }])).toBe(false);
  });
});

describe('gateDeliverableFiles', () => {
  const rows = [{ name: 'Plat', file_url: 'https://x/plat.pdf', state: 'final' }];
  it('unlocked → keeps file_url, marks not locked', () => {
    const out = gateDeliverableFiles(rows, true);
    expect(out[0].file_url).toBe('https://x/plat.pdf');
    expect(out[0].locked).toBe(false);
  });
  it('locked → strips file_url, keeps the rest, marks locked', () => {
    const out = gateDeliverableFiles(rows, false);
    expect(out[0].file_url).toBeNull();
    expect(out[0].name).toBe('Plat'); // still visible: the customer knows it exists
    expect(out[0].state).toBe('final');
    expect(out[0].locked).toBe(true);
  });
  it('handles empty / null', () => {
    expect(gateDeliverableFiles([], false)).toEqual([]);
    expect(gateDeliverableFiles(null, true)).toEqual([]);
  });
});

describe('portal route wiring (source-lock)', () => {
  const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'app/api/public/portal/[token]/route.ts'), 'utf8');
  it('imports and applies the gate', () => {
    expect(SRC).toMatch(/from '@\/lib\/payments\/portal-gate'/);
    expect(SRC).toMatch(/gateDeliverableFiles\(/);
    expect(SRC).toMatch(/filesUnlocked: unlocked/);
  });
  it('still only exposes issued/final deliverables', () => {
    expect(SRC).toMatch(/\.in\('state', \['issued', 'final'\]\)/);
  });
  it('exposes the locked reason', () => {
    expect(LOCKED_REASON).toMatch(/invoice is paid/);
    expect(SRC).toMatch(/filesLockedReason/);
  });
});
