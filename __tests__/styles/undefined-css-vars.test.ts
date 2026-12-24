// __tests__/styles/undefined-css-vars.test.ts
//
// The guard the inline-hex ratchet and the theme-adoption ratchet both leave open: a `var(--x)` whose
// `--x` is declared in NO stylesheet. With no fallback that resolves to the property's invalid/initial
// value and renders nothing — the Starr-red header background (Header.css) and the Testing Lab
// dependency-graph panel both rendered colourless this way until 2026-12-24.
//
// Unlike the two ratchets (which grandfather thousands of pre-existing debts and only forbid growth),
// this one is a hard ZERO: an undefined custom property is a live bug, not a style preference, and the
// set was driven to empty in the same commit that added this test. If it ever regresses, define the
// token in app/styles/tokens.css (alias the canonical token it meant) or give the read a var() fallback.

import { describe, it, expect } from 'vitest';
import { findUndefinedCssVars } from '../../scripts/check-undefined-css-vars.mjs';

describe('CSS custom properties', () => {
  it('are all defined somewhere (no bare var() reads of an undeclared token)', () => {
    const undefinedVars = findUndefinedCssVars(process.cwd());
    // A readable failure: name + where it is read, not just a count.
    expect(undefinedVars, undefinedVars.map((u) => `${u.name} — ${u.files.join(', ')}`).join('\n')).toEqual([]);
  });
});
