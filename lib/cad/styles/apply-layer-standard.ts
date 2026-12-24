// lib/cad/styles/apply-layer-standard.ts
//
// Starr Forge — resolve applying the survey layer standard to a drawing, as a pure
// function (design doc §4, step D wiring prep).
//
// materializeSurveyLayerStandard() (survey-layer-standard.ts) answers "what layers does
// a BRAND-NEW drawing get." But a surveyor will also want to pull the standard into a
// drawing that already has layers — an import, an older file, a hand-started sheet.
// That is a merge, and a merge is where a careless "apply" destroys work: it must never
// overwrite, recolour or drop a layer the drawing already has, and it must not duplicate
// an id or a group.
//
// This is the pure computation of that merge: given the drawing's current layers and
// groups, return the result of adding the standard's missing layers/groups, plus an
// explicit record of what was added and what was skipped (because it already existed).
// The wiring layer takes this result and sets document state; it makes no decisions.
// Nothing here touches a store or mutates its inputs.

import type { Layer } from '../types';
import type { LayerGroup } from './types';
import { SURVEY_LAYER_STANDARD, SURVEY_LAYER_GROUPS, materializeSurveyLayerStandard } from './survey-layer-standard';

export interface LayerStandardApplication {
  /** The merged layer set: existing layers first (untouched), then the standard's new ones. */
  layers: Layer[];
  /** The merged group set: existing groups first (untouched), then the standard's new ones. */
  groups: LayerGroup[];
  /** Ids of standard layers that were added (were not already present). */
  addedLayerIds: string[];
  /** Ids of standard layers skipped because the drawing already had that id. */
  skippedLayerIds: string[];
  /** Ids of standard groups that were added. */
  addedGroupIds: string[];
}

/**
 * Compute the result of applying the native survey layer standard on top of a drawing's
 * current layers/groups. Purely additive: existing layers and groups are kept exactly as
 * they are (same objects, same order) and only the standard's missing entries are
 * appended. An existing id — even one that happens to share a name or colour — is left
 * untouched and reported in `skippedLayerIds`.
 *
 * `nextSortOrder` continues the drawing's existing sort order so appended layers sort
 * after what's already there rather than colliding on index.
 */
export function resolveLayerStandardApplication(
  existingLayers: readonly Layer[],
  existingGroups: readonly LayerGroup[],
): LayerStandardApplication {
  const haveLayer = new Set(existingLayers.map((l) => l.id));
  const haveGroup = new Set(existingGroups.map((g) => g.id));

  // Build the standard's layers as real Layer objects (reuses materialize so the two
  // can't drift), then take only the ones the drawing is missing.
  const standardLayers = materializeSurveyLayerStandard().layers.filter(
    (l) => SURVEY_LAYER_STANDARD.some((s) => s.id === l.id), // standard drafting layers only, not the seeded defaults
  );

  let nextSort = existingLayers.reduce((m, l) => Math.max(m, l.sortOrder), -1) + 1;
  const addedLayerIds: string[] = [];
  const skippedLayerIds: string[] = [];
  const newLayers: Layer[] = [];
  for (const l of standardLayers) {
    if (haveLayer.has(l.id)) {
      skippedLayerIds.push(l.id);
      continue;
    }
    newLayers.push({ ...l, sortOrder: nextSort++ });
    addedLayerIds.push(l.id);
  }

  const addedGroupIds: string[] = [];
  const newGroups: LayerGroup[] = [];
  let nextGroupSort = existingGroups.reduce((m, g) => Math.max(m, g.sortOrder), -1) + 1;
  for (const g of SURVEY_LAYER_GROUPS) {
    if (haveGroup.has(g.id)) continue;
    newGroups.push({ ...g, sortOrder: nextGroupSort++ });
    addedGroupIds.push(g.id);
  }

  return {
    layers: [...existingLayers, ...newLayers],
    groups: [...existingGroups, ...newGroups],
    addedLayerIds,
    skippedLayerIds,
    addedGroupIds,
  };
}
