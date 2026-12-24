// __tests__/cad/apply-layer-standard.test.ts
//
// Guards the pure "apply the survey layer standard to an existing drawing" resolver
// (lib/cad/styles/apply-layer-standard.ts). The property that matters is that it is
// strictly additive: it never overwrites, recolours, reorders or drops a layer the
// drawing already has, it never duplicates an id, and it reports honestly what it added
// vs skipped.

import { describe, it, expect } from 'vitest';
import { resolveLayerStandardApplication } from '@/lib/cad/styles/apply-layer-standard';
import { SURVEY_LAYER_STANDARD, SURVEY_LAYER_GROUPS } from '@/lib/cad/styles/survey-layer-standard';
import { PHASE3_DEFAULT_LAYERS, DEFAULT_LAYER_GROUPS } from '@/lib/cad/styles/default-layers';
import type { Layer } from '@/lib/cad/types';

describe('resolveLayerStandardApplication', () => {
  it('onto an empty drawing, adds every standard drafting layer', () => {
    const r = resolveLayerStandardApplication([], []);
    expect(r.addedLayerIds).toEqual(SURVEY_LAYER_STANDARD.map((s) => s.id));
    expect(r.skippedLayerIds).toEqual([]);
    expect(r.layers.length).toBe(SURVEY_LAYER_STANDARD.length);
    expect(r.addedGroupIds).toEqual(SURVEY_LAYER_GROUPS.map((g) => g.id));
  });

  it('keeps the existing layers first, untouched and in order', () => {
    const existing = PHASE3_DEFAULT_LAYERS;
    const r = resolveLayerStandardApplication(existing, DEFAULT_LAYER_GROUPS);
    // existing layers are the same objects, same order, at the front
    expect(r.layers.slice(0, existing.length)).toEqual(existing);
    for (const l of existing) expect(r.layers.find((x) => x.id === l.id)).toBe(l);
  });

  it('skips a standard id the drawing already has (no overwrite, no duplicate)', () => {
    // Pretend the drawing already has a differently-coloured V-BNDY.
    const mine: Layer = {
      id: 'V-BNDY', name: 'My Boundary', visible: true, locked: false, frozen: false,
      color: '#00ff00', lineWeight: 0.9, lineTypeId: 'SOLID', opacity: 1,
      groupId: null, sortOrder: 0, isDefault: false, isProtected: false, autoAssignCodes: [],
    };
    const r = resolveLayerStandardApplication([mine], []);
    expect(r.skippedLayerIds).toContain('V-BNDY');
    expect(r.addedLayerIds).not.toContain('V-BNDY');
    // the user's version is untouched and still the only V-BNDY
    const bndy = r.layers.filter((l) => l.id === 'V-BNDY');
    expect(bndy).toHaveLength(1);
    expect(bndy[0]).toBe(mine);
  });

  it('never duplicates a layer id in the result', () => {
    const existing = [PHASE3_DEFAULT_LAYERS[0], SURVEY_LAYER_STANDARD[0]].map((l) => ({ ...l } as Layer));
    const r = resolveLayerStandardApplication(existing, []);
    const ids = r.layers.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('appended layers sort after the existing ones', () => {
    const existing: Layer[] = [{
      id: 'EXIST', name: 'Existing', visible: true, locked: false, frozen: false,
      color: '#000', lineWeight: 0.5, lineTypeId: 'SOLID', opacity: 1,
      groupId: null, sortOrder: 42, isDefault: false, isProtected: false, autoAssignCodes: [],
    }];
    const r = resolveLayerStandardApplication(existing, []);
    const appended = r.layers.filter((l) => l.id !== 'EXIST');
    for (const l of appended) expect(l.sortOrder).toBeGreaterThan(42);
  });

  it('does not mutate its inputs', () => {
    const existing = [...PHASE3_DEFAULT_LAYERS];
    const groups = [...DEFAULT_LAYER_GROUPS];
    const lenL = existing.length;
    const lenG = groups.length;
    resolveLayerStandardApplication(existing, groups);
    expect(existing.length).toBe(lenL);
    expect(groups.length).toBe(lenG);
  });
});
