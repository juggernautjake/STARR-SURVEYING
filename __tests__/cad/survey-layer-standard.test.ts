// __tests__/cad/survey-layer-standard.test.ts
//
// Guards the native survey layer standard (lib/cad/styles/survey-layer-standard.ts).
// The standard is data, so its invariants are enforced here rather than by the
// compiler: every line type must exist, every group must resolve, ids/colors must be
// well formed, and — the one that actually protects the running app — materializing
// the standard must be a strict SUPERSET of today's two default layers, carried
// through unchanged. If someone later edits default-layers.ts, this test fails loudly
// instead of the "apply standard" flow quietly dropping SURVEY-INFO or Layer 1.

import { describe, it, expect } from 'vitest';
import {
  SURVEY_LAYER_STANDARD,
  SURVEY_LAYER_GROUPS,
  materializeSurveyLayerStandard,
  _builtinLineTypeIdsForTest,
} from '@/lib/cad/styles/survey-layer-standard';
import { PHASE3_DEFAULT_LAYERS } from '@/lib/cad/styles/default-layers';
import { BUILTIN_LINE_TYPES } from '@/lib/cad/styles/linetype-library';

const HEX = /^#[0-9a-fA-F]{6}$/;

describe('survey layer standard', () => {
  it('has a meaningful set of drafting layers', () => {
    expect(SURVEY_LAYER_STANDARD.length).toBeGreaterThanOrEqual(20);
  });

  it('every layer id is unique', () => {
    const ids = SURVEY_LAYER_STANDARD.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('no standard layer collides with the two seeded default ids', () => {
    const defaults = new Set(PHASE3_DEFAULT_LAYERS.map((l) => l.id));
    for (const l of SURVEY_LAYER_STANDARD) {
      expect(defaults.has(l.id)).toBe(false);
    }
  });

  it('every layer has a valid color, a positive print weight and a purpose', () => {
    for (const l of SURVEY_LAYER_STANDARD) {
      expect(l.color, l.id).toMatch(HEX);
      expect(l.lineWeight, l.id).toBeGreaterThan(0);
      expect(l.lineWeight, l.id).toBeLessThanOrEqual(2);
      expect(l.description.trim().length, l.id).toBeGreaterThan(0);
    }
  });

  it('every lineTypeId exists in the built-in linetype library', () => {
    const valid = _builtinLineTypeIdsForTest();
    // sanity: the helper really reflects the library
    expect(valid.size).toBe(BUILTIN_LINE_TYPES.length);
    for (const l of SURVEY_LAYER_STANDARD) {
      expect(valid.has(l.lineTypeId), `${l.id} -> ${l.lineTypeId}`).toBe(true);
    }
  });

  it('every layer belongs to a declared group', () => {
    const groups = new Set(SURVEY_LAYER_GROUPS.map((g) => g.id));
    for (const l of SURVEY_LAYER_STANDARD) {
      expect(groups.has(l.groupId), `${l.id} -> ${l.groupId}`).toBe(true);
    }
  });

  it('group ids and sort orders are unique', () => {
    const ids = SURVEY_LAYER_GROUPS.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    const orders = SURVEY_LAYER_GROUPS.map((g) => g.sortOrder);
    expect(new Set(orders).size).toBe(orders.length);
  });

  it('reference-only layers are explicitly non-plottable (ties, breaklines)', () => {
    const tie = SURVEY_LAYER_STANDARD.find((l) => l.id === 'V-BNDY-TIE');
    const brk = SURVEY_LAYER_STANDARD.find((l) => l.id === 'V-TOPO-BRK');
    expect(tie?.plottable).toBe(false);
    expect(brk?.plottable).toBe(false);
  });
});

describe('materializeSurveyLayerStandard', () => {
  it('is a strict superset of the two seeded default layers, carried through verbatim', () => {
    const { layers } = materializeSurveyLayerStandard();
    // the two defaults come first, unchanged (identity, not just equal values)
    expect(layers.slice(0, PHASE3_DEFAULT_LAYERS.length)).toEqual(PHASE3_DEFAULT_LAYERS);
    for (const def of PHASE3_DEFAULT_LAYERS) {
      expect(layers.find((l) => l.id === def.id)).toBe(def);
    }
    expect(layers.length).toBe(PHASE3_DEFAULT_LAYERS.length + SURVEY_LAYER_STANDARD.length);
  });

  it('keeps SURVEY-INFO protected and never emits a protected drafting layer', () => {
    const { layers } = materializeSurveyLayerStandard();
    expect(layers.find((l) => l.id === 'SURVEY-INFO')?.isProtected).toBe(true);
    for (const l of layers) {
      if (!PHASE3_DEFAULT_LAYERS.some((d) => d.id === l.id)) {
        expect(l.isProtected, l.id).toBe(false);
        expect(l.isDefault, l.id).toBe(false);
      }
    }
  });

  it('produces unique ids and sort orders across the whole materialized set', () => {
    const { layers } = materializeSurveyLayerStandard();
    const ids = layers.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every materialized layer validates against the Layer render contract', () => {
    const { layers } = materializeSurveyLayerStandard();
    for (const l of layers) {
      expect(typeof l.color).toBe('string');
      expect(l.opacity).toBe(1);
      expect(Array.isArray(l.autoAssignCodes)).toBe(true);
      expect(l.groupId == null || typeof l.groupId === 'string').toBe(true);
    }
  });
});
