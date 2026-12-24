// __tests__/cad/by-layer-style.test.ts
//
// Pins the ByLayer primitive (lib/cad/styles/by-layer.ts) AND proves its promise
// against the real style cascade: a ByLayer feature resolves to its layer's colour and
// re-resolves when the layer changes, while a baked feature (the current draw output)
// does not. That second half is the regression contract for the eventual fix — it
// demonstrates, in a test, exactly the behaviour the draw-site rewrite has to deliver.

import { describe, it, expect } from 'vitest';
import {
  makeByLayerStyle,
  isColorByLayer,
  isLineWeightByLayer,
  isLineTypeByLayer,
  inheritsAllFromLayer,
  toByLayer,
} from '@/lib/cad/styles/by-layer';
import { resolveStyle } from '@/lib/cad/styles/style-cascade';
import { DEFAULT_FEATURE_STYLE } from '@/lib/cad/constants';
import type { Feature, Layer, FeatureStyle } from '@/lib/cad/types';
import type { GlobalStyleConfig } from '@/lib/cad/styles/types';

const GLOBAL = { showPointLabels: false } as GlobalStyleConfig;

function featureWith(style: FeatureStyle): Feature {
  return { style } as unknown as Feature;
}
function layerWith(over: Partial<Layer>): Layer {
  return {
    id: 'L', name: 'L', visible: true, locked: false, frozen: false,
    color: '#111111', lineWeight: 0.5, lineTypeId: 'SOLID', opacity: 1,
    groupId: null, sortOrder: 0, isDefault: false, isProtected: false, autoAssignCodes: [],
    ...over,
  } as Layer;
}

describe('ByLayer primitive', () => {
  it('makeByLayerStyle inherits colour/lineweight/linetype (all null)', () => {
    const s = makeByLayerStyle();
    expect(s.color).toBeNull();
    expect(s.lineWeight).toBeNull();
    expect(s.lineTypeId).toBeNull();
    expect(inheritsAllFromLayer(s)).toBe(true);
  });

  it('DEFAULT_FEATURE_STYLE is itself ByLayer (documents the real root of the bug)', () => {
    expect(inheritsAllFromLayer(DEFAULT_FEATURE_STYLE)).toBe(true);
  });

  it('overrides are applied and flagged as overrides when asked', () => {
    const s = makeByLayerStyle({ color: '#ff0000', isOverride: true });
    expect(s.color).toBe('#ff0000');
    expect(isColorByLayer(s)).toBe(false);
    // lineweight/linetype still inherit
    expect(isLineWeightByLayer(s)).toBe(true);
    expect(isLineTypeByLayer(s)).toBe(true);
  });

  it('toByLayer drops baked colour/lineweight/linetype but keeps other fields', () => {
    const baked: FeatureStyle = { ...DEFAULT_FEATURE_STYLE, color: '#abcdef', lineWeight: 0.7, lineTypeId: 'DASHED', opacity: 0.5 };
    const freed = toByLayer(baked);
    expect(inheritsAllFromLayer(freed)).toBe(true);
    expect(freed.opacity).toBe(0.5); // untouched
  });
});

describe('ByLayer promise, via the real resolveStyle cascade', () => {
  it('a ByLayer feature resolves to its layer colour/weight/linetype', () => {
    const layer = layerWith({ color: '#2277cc', lineWeight: 0.35, lineTypeId: 'DASHED' });
    const resolved = resolveStyle(featureWith(makeByLayerStyle()), null, layer, GLOBAL);
    expect(resolved.color).toBe('#2277cc');
    expect(resolved.lineWeight).toBe(0.35);
    expect(resolved.lineTypeId).toBe('DASHED');
  });

  it('a ByLayer feature re-resolves when the layer colour changes (the whole point)', () => {
    const feature = featureWith(makeByLayerStyle());
    const before = resolveStyle(feature, null, layerWith({ color: '#2277cc' }), GLOBAL);
    const after = resolveStyle(feature, null, layerWith({ color: '#cc2222' }), GLOBAL);
    expect(before.color).toBe('#2277cc');
    expect(after.color).toBe('#cc2222'); // same feature, recoloured by its layer
  });

  it('REGRESSION CONTRACT: a baked feature (current draw output) does NOT track its layer', () => {
    // This is what `{ ...DEFAULT_FEATURE_STYLE, ...getActiveLayerStyle() }` produces:
    // the layer's colour frozen onto the feature at draw time.
    const baked = makeByLayerStyle({ color: '#2277cc' /* baked from the layer */ });
    const resolved = resolveStyle(featureWith(baked), null, layerWith({ color: '#cc2222' }), GLOBAL);
    expect(resolved.color).toBe('#2277cc'); // stuck on the old colour — the bug
    // ...and running the migration frees it:
    const freed = resolveStyle(featureWith(toByLayer(baked)), null, layerWith({ color: '#cc2222' }), GLOBAL);
    expect(freed.color).toBe('#cc2222');
  });
});
