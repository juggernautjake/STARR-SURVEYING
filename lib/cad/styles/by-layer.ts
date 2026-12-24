// lib/cad/styles/by-layer.ts
//
// Starr Forge — the "ByLayer" style primitive (design doc §3, the ByLayer fix).
//
// THE BUG THIS SETS UP THE FIX FOR
// --------------------------------
// FeatureStyle already models inheritance: `color: string | null`, where null means
// "inherit from the cascade" (resolveStyle in style-cascade.ts: feature → code → layer
// → default). DEFAULT_FEATURE_STYLE is itself fully ByLayer — color / lineWeight /
// lineTypeId are all null. So ByLayer ALREADY WORKS at the resolver: a feature whose
// style leaves those null re-colours the moment its layer's colour changes.
//
// The break is upstream: the draw handlers commit features as
//   { ...DEFAULT_FEATURE_STYLE, ...getActiveLayerStyle() }
// which overwrites those nulls with the layer's CONCRETE colour/weight at draw time.
// From then on the feature carries a frozen copy, the cascade never reaches the layer,
// and changing the layer's colour moves nothing. That is the reported ByLayer bug.
//
// This module is the pure primitive the fix will draw with instead of baking: a named
// constructor for a ByLayer style, and predicates for "is this property inheriting."
// No render path, no draw sites, no store — swapping the draw sites onto makeByLayerStyle
// (and migrating already-baked features) is the live-verified step. The test proves,
// against the real resolveStyle, that a ByLayer feature tracks its layer while a baked
// one does not — i.e. exactly what the wiring must change.

import type { FeatureStyle } from '../types';
import { DEFAULT_FEATURE_STYLE } from '../constants';

/**
 * A feature style that inherits colour, lineweight and linetype from its layer (the
 * cascade resolves the nulls). Starts from DEFAULT_FEATURE_STYLE — which is already
 * ByLayer — and applies any explicit per-feature overrides on top. `isOverride` is
 * left false unless an override is supplied, so a plain ByLayer feature is not flagged
 * as hand-styled.
 *
 * This is what a draw handler should commit so the geometry follows its layer, in place
 * of `{ ...DEFAULT_FEATURE_STYLE, ...getActiveLayerStyle() }`.
 */
export function makeByLayerStyle(overrides: Partial<FeatureStyle> = {}): FeatureStyle {
  return { ...DEFAULT_FEATURE_STYLE, ...overrides };
}

/** True when colour is inherited from the layer (not a per-feature override). */
export function isColorByLayer(style: Pick<FeatureStyle, 'color'>): boolean {
  return style.color === null || style.color === undefined;
}

/** True when lineweight is inherited from the layer. */
export function isLineWeightByLayer(style: Pick<FeatureStyle, 'lineWeight'>): boolean {
  return style.lineWeight === null || style.lineWeight === undefined;
}

/** True when linetype is inherited from the layer. */
export function isLineTypeByLayer(style: Pick<FeatureStyle, 'lineTypeId'>): boolean {
  return style.lineTypeId === null || style.lineTypeId === undefined;
}

/** True when colour, lineweight and linetype all inherit from the layer. */
export function inheritsAllFromLayer(
  style: Pick<FeatureStyle, 'color' | 'lineWeight' | 'lineTypeId'>,
): boolean {
  return isColorByLayer(style) && isLineWeightByLayer(style) && isLineTypeByLayer(style);
}

/**
 * Drop a feature's baked colour/lineweight/linetype back to ByLayer, keeping every
 * other style field. This is the per-feature shape of the migration that frees already-
 * drawn geometry to follow its layer again; the live step decides when to apply it.
 */
export function toByLayer(style: FeatureStyle): FeatureStyle {
  return { ...style, color: null, lineWeight: null, lineTypeId: null };
}
