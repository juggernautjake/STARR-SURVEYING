// __tests__/cad/apply-survey-layer-standard-store.test.ts
//
// Behavioural test for the drawing store's `applySurveyLayerStandard` action — the live
// wiring that lets a surveyor pull the native Starr survey layer standard into a drawing
// from the Layers panel. Unlike the overlay/UI (tested at source level), this is pure store
// logic over a real document, so it is tested for real here.
//
// The contract that matters: it is STRICTLY ADDITIVE. It may only add the standard's missing
// layers/groups; it must never overwrite, recolour, reorder or drop a layer the drawing
// already has — including the seeded defaults — and running it twice must be a no-op the
// second time. Expectations are derived from the standard/defaults constants so the test
// can't drift if the standard's contents change.

import { describe, it, expect, beforeEach } from 'vitest';
import { useDrawingStore } from '@/lib/cad/store/drawing-store';
import { SURVEY_LAYER_STANDARD, SURVEY_LAYER_GROUPS } from '@/lib/cad/styles/survey-layer-standard';
import { PHASE3_DEFAULT_LAYERS, DEFAULT_LAYER_GROUPS } from '@/lib/cad/styles/default-layers';

const defaultLayerIds = new Set(PHASE3_DEFAULT_LAYERS.map((l) => l.id));
const defaultGroupIds = new Set(DEFAULT_LAYER_GROUPS.map((g) => g.id));
const expectedNewLayerIds = SURVEY_LAYER_STANDARD.map((l) => l.id).filter((id) => !defaultLayerIds.has(id));
const expectedNewGroupIds = SURVEY_LAYER_GROUPS.map((g) => g.id).filter((id) => !defaultGroupIds.has(id));

beforeEach(() => {
  useDrawingStore.getState().newDocument();
});

describe('applySurveyLayerStandard (store wiring)', () => {
  it('adds exactly the standard layers the drawing is missing', () => {
    const result = useDrawingStore.getState().applySurveyLayerStandard();
    expect([...result.addedLayerIds].sort()).toEqual([...expectedNewLayerIds].sort());
    const ids = useDrawingStore.getState().document.layerOrder;
    for (const id of expectedNewLayerIds) expect(ids).toContain(id);
  });

  it('adds the standard groups the drawing is missing', () => {
    const result = useDrawingStore.getState().applySurveyLayerStandard();
    expect([...result.addedGroupIds].sort()).toEqual([...expectedNewGroupIds].sort());
    const groupIds = useDrawingStore.getState().document.layerGroupOrder;
    for (const id of expectedNewGroupIds) expect(groupIds).toContain(id);
  });

  it('keeps the seeded default layers present, in place, and byref-unchanged', () => {
    const before = useDrawingStore.getState().document;
    const beforeOrder = [...before.layerOrder];
    const survey = before.layers['SURVEY-INFO'];
    const def = before.layers['DEFAULT'];

    useDrawingStore.getState().applySurveyLayerStandard();

    const after = useDrawingStore.getState().document;
    // Every default still exists and is the SAME object (not recoloured or rebuilt).
    expect(after.layers['SURVEY-INFO']).toBe(survey);
    expect(after.layers['DEFAULT']).toBe(def);
    // The defaults keep their original leading position; new layers are appended after.
    expect(after.layerOrder.slice(0, beforeOrder.length)).toEqual(beforeOrder);
  });

  it('is idempotent — a second apply adds nothing and reports the rest as skipped', () => {
    useDrawingStore.getState().applySurveyLayerStandard();
    const orderAfterFirst = [...useDrawingStore.getState().document.layerOrder];

    const second = useDrawingStore.getState().applySurveyLayerStandard();
    expect(second.addedLayerIds).toEqual([]);
    expect(second.addedGroupIds).toEqual([]);
    expect(second.skippedLayerIds.length).toBeGreaterThan(0);
    // Nothing moved or got added the second time.
    expect(useDrawingStore.getState().document.layerOrder).toEqual(orderAfterFirst);
  });

  it('marks the document dirty when it actually adds something, and the added layers are real', () => {
    const result = useDrawingStore.getState().applySurveyLayerStandard();
    expect(result.addedLayerIds.length).toBeGreaterThan(0);
    expect(useDrawingStore.getState().isDirty).toBe(true);
    const layers = useDrawingStore.getState().document.layers;
    for (const id of result.addedLayerIds) {
      expect(layers[id]).toBeTruthy();
      expect(typeof layers[id].name).toBe('string');
      expect(layers[id].groupId).toBeTruthy();
    }
  });
});
