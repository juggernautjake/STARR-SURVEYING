// __tests__/cad/apply-survey-layer-standard-ui.test.ts
//
// Source-level wiring for the Layers-panel "Apply survey standard" button (repo convention:
// CAD UI is asserted at the source level, not rendered — see tool-reference-overlay.test.ts).
// It locks that the button exists, is wired to the handler, and the handler calls the store
// action and confirms first. The action's behaviour is covered for real in
// apply-survey-layer-standard-store.test.ts.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(__dirname, '..', '..');
const PANEL = fs.readFileSync(path.join(root, 'app/admin/cad/components/LayerPanel.tsx'), 'utf8');

describe('Apply survey layer standard — Layers panel wiring', () => {
  it('exposes an "Apply survey standard" button bound to the handler', () => {
    expect(PANEL).toMatch(/Apply survey standard/);
    expect(PANEL).toMatch(/onClick=\{handleApplySurveyStandard\}/);
  });

  it('the handler confirms, then calls the strictly-additive store action', () => {
    const start = PANEL.indexOf('async function handleApplySurveyStandard');
    expect(start).toBeGreaterThan(-1);
    const body = PANEL.slice(start, start + 1200);
    expect(body).toMatch(/confirmAction\(/);
    expect(body).toMatch(/applySurveyLayerStandard\(\)/);
    // Reports the outcome back to the surveyor.
    expect(body).toMatch(/alertAction\(/);
  });
});
