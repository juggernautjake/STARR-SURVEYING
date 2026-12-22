// "The customer paid; now what?" — the decision engine for post-payment delivery.
//
// The failure this guards: an unsealed plat released to a customer because they paid. A document
// reaches a customer ONLY when it is sealed and final; paying never makes a draft final. See
// lib/payments/post-payment.ts and docs/planning/in-progress/POST_PAYMENT_DELIVERY_2026-12-20.md.

import { describe, it, expect } from 'vitest';
import {
  defaultDeliveryMode,
  requiredPostPaymentTasks,
  canReleaseFiles,
  planPostPayment,
  officeActionLines,
  TASK_LABEL,
  type DeliverableLike,
} from '@/lib/payments/post-payment';

const sealed: DeliverableLike[] = [{ state: 'draft' }, { state: 'final' }];
const unsealed: DeliverableLike[] = [{ state: 'draft' }, { state: 'review' }];

describe('defaultDeliveryMode', () => {
  it('plats and subdivisions deliver AND need filing → both', () => {
    for (const t of ['Subdivision Plat', 'Final Plat', 'Replat', 'Short Form Plat']) {
      expect(defaultDeliveryMode(t)).toBe('both');
    }
  });

  it('ALTA / title surveys → both', () => {
    expect(defaultDeliveryMode('ALTA/NSPS Land Title Survey')).toBe('both');
    expect(defaultDeliveryMode('Title Survey')).toBe('both');
  });

  it("the customer's own documents → release", () => {
    for (const t of ['Boundary', 'Elevation Certificate', 'Legal Description', 'Topographic', 'Construction Staking']) {
      expect(defaultDeliveryMode(t)).toBe('release');
    }
  });

  it('matches inside a multi-type string (a plat anywhere makes it both)', () => {
    expect(defaultDeliveryMode('Legal description; Boundary; Final Plat')).toBe('both');
    expect(defaultDeliveryMode('Legal description; Boundary; Topographic')).toBe('release');
  });

  it('null / empty / unknown → release (the common, safe default)', () => {
    expect(defaultDeliveryMode(null)).toBe('release');
    expect(defaultDeliveryMode(undefined)).toBe('release');
    expect(defaultDeliveryMode('')).toBe('release');
    expect(defaultDeliveryMode('Something New')).toBe('release');
  });
});

describe('requiredPostPaymentTasks', () => {
  it('a plat must be filed with the county and mailed', () => {
    expect(requiredPostPaymentTasks('Subdivision Plat')).toEqual(['file_with_county', 'mail_hard_copies']);
  });
  it('ALTA is mailed (to the customer and the title company)', () => {
    expect(requiredPostPaymentTasks('ALTA/NSPS')).toEqual(['mail_hard_copies']);
  });
  it('a plain deliverable needs no office action', () => {
    expect(requiredPostPaymentTasks('Boundary')).toEqual([]);
    expect(requiredPostPaymentTasks(null)).toEqual([]);
  });
});

describe('canReleaseFiles', () => {
  it('true only when something is sealed/final', () => {
    expect(canReleaseFiles(sealed)).toBe(true);
    expect(canReleaseFiles([{ state: 'FINAL' }])).toBe(true); // case-insensitive
  });
  it('false with no final deliverable, or none at all', () => {
    expect(canReleaseFiles(unsealed)).toBe(false);
    expect(canReleaseFiles([])).toBe(false);
    expect(canReleaseFiles(null)).toBe(false);
    expect(canReleaseFiles(undefined)).toBe(false);
  });
});

describe('planPostPayment', () => {
  it('release job + sealed file → release to customer, text them, no office task', () => {
    const p = planPostPayment({ surveyType: 'Boundary', deliverables: sealed });
    expect(p.mode).toBe('release');
    expect(p.releaseFiles).toBe(true);
    expect(p.notifyCustomer).toBe(true);
    expect(p.tasks).toEqual([]);
    expect(p.notifyOffice).toBe(false);
    expect(p.heldReason).toBeUndefined();
  });

  it('release job + nothing sealed → HOLD: never releases, tells the office, no customer text', () => {
    const p = planPostPayment({ surveyType: 'Boundary', deliverables: unsealed });
    expect(p.releaseFiles).toBe(false);
    expect(p.notifyCustomer).toBe(false);
    expect(p.heldReason).toBeTruthy();
    expect(p.notifyOffice).toBe(true);
  });

  it('plat + sealed → both release AND the county/mail tasks', () => {
    const p = planPostPayment({ surveyType: 'Final Plat', deliverables: sealed });
    expect(p.mode).toBe('both');
    expect(p.releaseFiles).toBe(true);
    expect(p.tasks).toEqual(['file_with_county', 'mail_hard_copies']);
    expect(p.notifyOffice).toBe(true);
    expect(p.notifyCustomer).toBe(true);
  });

  it('plat + nothing sealed → tasks open AND release held, office told, customer not', () => {
    const p = planPostPayment({ surveyType: 'Final Plat', deliverables: unsealed });
    expect(p.releaseFiles).toBe(false);
    expect(p.notifyCustomer).toBe(false);
    expect(p.tasks).toEqual(['file_with_county', 'mail_hard_copies']);
    expect(p.heldReason).toBeTruthy();
    expect(p.notifyOffice).toBe(true);
  });

  it('explicit office_action override never releases, even with a sealed file', () => {
    const p = planPostPayment({ surveyType: 'Boundary', deliveryModeOverride: 'office_action', deliverables: sealed });
    expect(p.mode).toBe('office_action');
    expect(p.releaseFiles).toBe(false);
    expect(p.notifyCustomer).toBe(false);
    expect(p.tasks).toEqual([]); // boundary has no default tasks; override only changes the mode
    expect(p.notifyOffice).toBe(false);
  });

  it('override can force release on a type that defaults to both', () => {
    const p = planPostPayment({ surveyType: 'Final Plat', deliveryModeOverride: 'release', deliverables: sealed });
    expect(p.mode).toBe('release');
    expect(p.releaseFiles).toBe(true);
    expect(p.tasks).toEqual([]);
  });

  it('idempotent: already released → no re-release, no re-text, not held', () => {
    const p = planPostPayment({ surveyType: 'Boundary', deliverables: sealed, alreadyReleased: true });
    expect(p.releaseFiles).toBe(false);
    expect(p.notifyCustomer).toBe(false);
    expect(p.heldReason).toBeUndefined();
    expect(p.notifyOffice).toBe(false);
  });

  it('already released on a plat still leaves the office tasks (they are separate work)', () => {
    const p = planPostPayment({ surveyType: 'Final Plat', deliverables: sealed, alreadyReleased: true });
    expect(p.releaseFiles).toBe(false);
    expect(p.tasks).toEqual(['file_with_county', 'mail_hard_copies']);
    expect(p.notifyOffice).toBe(true);
  });
});

describe('officeActionLines', () => {
  const ctx = { invoiceNumber: 'INV-1001', customerName: 'Jane Doe', jobLabel: '123 Oak St' };

  it('lists the tasks for a paid plat', () => {
    const plan = planPostPayment({ surveyType: 'Final Plat', deliverables: sealed });
    const lines = officeActionLines(plan, ctx);
    expect(lines[0]).toContain('INV-1001');
    expect(lines[0]).toContain('Jane Doe');
    expect(lines.join('\n')).toContain(TASK_LABEL.file_with_county);
    expect(lines.join('\n')).toContain(TASK_LABEL.mail_hard_copies);
  });

  it('explains a held release', () => {
    const plan = planPostPayment({ surveyType: 'Boundary', deliverables: unsealed });
    const lines = officeActionLines(plan, ctx);
    expect(lines.join('\n')).toContain('no sealed final document');
  });

  it('nothing to say for a clean release job', () => {
    const plan = planPostPayment({ surveyType: 'Boundary', deliverables: sealed });
    expect(officeActionLines(plan, ctx)).toEqual([]);
  });
});
