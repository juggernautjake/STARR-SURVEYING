// lib/cad/styles/survey-layer-standard.ts
//
// Starr Forge — the native survey layer standard (Forge design doc §4, step D).
//
// WHY THIS EXISTS
// ---------------
// A new drawing ships with only TWO layers today (default-layers.ts: SURVEY-INFO
// + "Layer 1"). That is deliberate as a *blank start*, but it is not a *standard* —
// a surveyor opening a fresh boundary/topo drawing still has to hand-build every
// layer (boundary, easement, ROW, contours, utilities, improvements, vegetation,
// annotation) by memory, with ad-hoc colors and lineweights, every single time.
// Two drawings from two drafters end up looking nothing alike.
//
// This file is the one place that answers "what layers should a Starr drawing have,
// and how should each one look." It is the native half of the eventual CAD Profiles
// (Civil 3D / Carlson / Trimble profiles will each point at their own standard, or
// re-map onto this one). It is the data a "Start from the Starr standard" / "Apply
// layer standard" action reads.
//
// ADDITIVE AND NOT YET WIRED (on purpose)
// ---------------------------------------
// Nothing in the running app imports this yet. Seeding it into the new-drawing flow,
// or exposing an "Apply standard" button, changes what a fresh drawing contains and
// is therefore part of the dedicated testing phase, not this step. Landing the data
// first — reviewable, typed, test-guarded — is the safe foundation. `materialize*`
// below is the wire-ready bridge the runtime step will call; it reuses the existing
// SURVEY-INFO + DEFAULT layer objects verbatim so turning this on can never change or
// drop the two layers every drawing already relies on.
//
// `plottable` is carried here as forward-looking metadata (which layers are reference-
// only and must not print — e.g. control/ties). The core `Layer` type has no such
// field yet; adding it touches the render + export paths, so that is deferred. Until
// then `plottable` is standard metadata only and `materialize*` does not emit it.

import type { LayerGroup } from './types';
import type { Layer } from '../types';
import { BUILTIN_LINE_TYPES } from './linetype-library';
import { PHASE3_DEFAULT_LAYERS, DEFAULT_LAYER_GROUPS } from './default-layers';

/**
 * One layer in a layer standard. A superset of the runtime `Layer`: it carries the
 * draughting intent (purpose, whether it plots) that a bare `Layer` row does not, and
 * `materializeSurveyLayerStandard()` projects it down onto real `Layer` objects.
 */
export interface StandardLayerDef {
  /** Stable id, also used as the runtime Layer id. NCS-style V- prefix. */
  id: string;
  /** Display name shown in the layer panel. */
  name: string;
  /** Group this layer sorts under (resolves to a SURVEY_LAYER_GROUPS id). */
  groupId: string;
  /** Hex color. Chosen to stay legible on Forge's light paper background. */
  color: string;
  /** Print lineweight in mm (matches the existing default layers' scale). */
  lineWeight: number;
  /** A line type id from the built-in linetype library. */
  lineTypeId: string;
  /** False = reference-only layer that must not plot (control, ties, scratch). */
  plottable: boolean;
  /** What belongs on this layer — surfaced in tutorials and the layer panel. */
  description: string;
}

/**
 * Groups for the native standard. Starts from the two existing default groups
 * (so SURVEY-INFO and Layer 1 keep their homes) and adds the drafting groups.
 */
export const SURVEY_LAYER_GROUPS: LayerGroup[] = [
  ...DEFAULT_LAYER_GROUPS,
  { id: 'grp-boundary',     name: 'Boundary & Control', collapsed: false, sortOrder: 2 },
  { id: 'grp-easements',    name: 'Easements & ROW',    collapsed: false, sortOrder: 3 },
  { id: 'grp-topo',         name: 'Topography',         collapsed: false, sortOrder: 4 },
  { id: 'grp-utilities',    name: 'Utilities',          collapsed: false, sortOrder: 5 },
  { id: 'grp-improvements', name: 'Improvements',       collapsed: false, sortOrder: 6 },
  { id: 'grp-vegetation',   name: 'Vegetation & Water', collapsed: false, sortOrder: 7 },
  { id: 'grp-annotation',   name: 'Annotation',         collapsed: false, sortOrder: 8 },
];

/**
 * The native Starr drafting layers, in panel order. This is the *addition* on top of
 * the two layers every drawing already seeds (SURVEY-INFO + Layer 1), which are left
 * untouched; see `materializeSurveyLayerStandard`.
 *
 * Colors follow long-standing survey convention where one exists (boundary red, water
 * blue, sanitary green, gas gold) but are nudged off pure yellow/cyan/white so every
 * one reads on the light background.
 */
export const SURVEY_LAYER_STANDARD: StandardLayerDef[] = [
  // ── Boundary & Control ──
  { id: 'V-BNDY',      name: 'Boundary',          groupId: 'grp-boundary',     color: '#D11A1A', lineWeight: 0.50, lineTypeId: 'SOLID',    plottable: true,  description: 'Surveyed property / boundary lines — the record perimeter.' },
  { id: 'V-BNDY-TIE',  name: 'Boundary Ties',     groupId: 'grp-boundary',     color: '#D11A1A', lineWeight: 0.18, lineTypeId: 'DASHED',   plottable: false, description: 'Ties to found monuments and witness corners. Reference only — does not plot.' },
  { id: 'V-CTRL',      name: 'Control & Monuments', groupId: 'grp-boundary',   color: '#C21FC2', lineWeight: 0.25, lineTypeId: 'SOLID',    plottable: true,  description: 'Control points, found and set monuments, benchmarks.' },

  // ── Easements & ROW ──
  { id: 'V-ESMT',      name: 'Easements',         groupId: 'grp-easements',    color: '#C8721A', lineWeight: 0.25, lineTypeId: 'DASHED',   plottable: true,  description: 'Easements of record (utility, access, drainage).' },
  { id: 'V-ROW',       name: 'Right-of-Way',      groupId: 'grp-easements',    color: '#C21FC2', lineWeight: 0.35, lineTypeId: 'DASH_DOT', plottable: true,  description: 'Road and rail right-of-way lines.' },
  { id: 'V-SETB',      name: 'Setbacks',          groupId: 'grp-easements',    color: '#8A8A2A', lineWeight: 0.18, lineTypeId: 'DASH_DOT_DOT', plottable: true, description: 'Building setback / restriction lines.' },

  // ── Topography ──
  { id: 'V-TOPO-MAJR', name: 'Contours (Major)',  groupId: 'grp-topo',         color: '#7A4B18', lineWeight: 0.35, lineTypeId: 'SOLID',    plottable: true,  description: 'Index (labeled) contours.' },
  { id: 'V-TOPO-MINR', name: 'Contours (Minor)',  groupId: 'grp-topo',         color: '#B07A3A', lineWeight: 0.13, lineTypeId: 'SOLID',    plottable: true,  description: 'Intermediate contours between index lines.' },
  { id: 'V-TOPO-SPOT', name: 'Spot Elevations',   groupId: 'grp-topo',         color: '#707070', lineWeight: 0.18, lineTypeId: 'SOLID',    plottable: true,  description: 'Shot spot grades and elevation labels.' },
  { id: 'V-TOPO-BRK',  name: 'Breaklines',        groupId: 'grp-topo',         color: '#9A6A2A', lineWeight: 0.18, lineTypeId: 'DASHED',   plottable: false, description: 'Surface breaklines for the DTM. Reference only — does not plot.' },

  // ── Utilities ──
  { id: 'V-UTIL-ELEC', name: 'Electric',          groupId: 'grp-utilities',    color: '#D11A1A', lineWeight: 0.25, lineTypeId: 'DASHED',   plottable: true,  description: 'Overhead / underground electric.' },
  { id: 'V-UTIL-WATR', name: 'Water',             groupId: 'grp-utilities',    color: '#1A5FD1', lineWeight: 0.25, lineTypeId: 'DASHED',   plottable: true,  description: 'Potable water mains and services.' },
  { id: 'V-UTIL-SANR', name: 'Sanitary Sewer',    groupId: 'grp-utilities',    color: '#1F8A3B', lineWeight: 0.25, lineTypeId: 'DASHED',   plottable: true,  description: 'Sanitary sewer lines and manholes.' },
  { id: 'V-UTIL-STRM', name: 'Storm Drain',       groupId: 'grp-utilities',    color: '#2AA6A6', lineWeight: 0.25, lineTypeId: 'DASHED',   plottable: true,  description: 'Storm sewer, inlets, culverts.' },
  { id: 'V-UTIL-GAS',  name: 'Gas',               groupId: 'grp-utilities',    color: '#B8860B', lineWeight: 0.25, lineTypeId: 'DASHED',   plottable: true,  description: 'Gas mains and services.' },
  { id: 'V-UTIL-TELE', name: 'Telecom',           groupId: 'grp-utilities',    color: '#C8721A', lineWeight: 0.25, lineTypeId: 'DASHED',   plottable: true,  description: 'Telephone / fiber / CATV.' },

  // ── Improvements ──
  { id: 'V-BLDG',      name: 'Buildings',         groupId: 'grp-improvements', color: '#1A5FD1', lineWeight: 0.35, lineTypeId: 'SOLID',    plottable: true,  description: 'Building footprints and structures.' },
  { id: 'V-ROAD',      name: 'Edge of Pavement',  groupId: 'grp-improvements', color: '#707070', lineWeight: 0.25, lineTypeId: 'SOLID',    plottable: true,  description: 'Edge of pavement, curbs, drives.' },
  { id: 'V-FLAT',      name: 'Flatwork',          groupId: 'grp-improvements', color: '#9A9A9A', lineWeight: 0.18, lineTypeId: 'SOLID',    plottable: true,  description: 'Sidewalks, slabs, patios.' },
  { id: 'V-FENC',      name: 'Fences',            groupId: 'grp-improvements', color: '#1F8A3B', lineWeight: 0.18, lineTypeId: 'DASH_X',   plottable: true,  description: 'Fence lines (type shown by line pattern).' },

  // ── Vegetation & Water ──
  { id: 'V-VEGE-TREE', name: 'Trees',             groupId: 'grp-vegetation',   color: '#1F8A3B', lineWeight: 0.18, lineTypeId: 'SOLID',    plottable: true,  description: 'Individual trees with size / species tags.' },
  { id: 'V-VEGE-LINE', name: 'Tree / Brush Line', groupId: 'grp-vegetation',   color: '#1F8A3B', lineWeight: 0.18, lineTypeId: 'DASHED',   plottable: true,  description: 'Edge of woods, brush, and vegetation masses.' },
  { id: 'V-WATR',      name: 'Water Features',    groupId: 'grp-vegetation',   color: '#1A5FD1', lineWeight: 0.25, lineTypeId: 'SOLID',    plottable: true,  description: 'Creeks, ponds, shorelines, flow lines.' },

  // ── Annotation ──
  { id: 'V-ANNO-TEXT', name: 'Text',              groupId: 'grp-annotation',   color: '#000000', lineWeight: 0.18, lineTypeId: 'SOLID',    plottable: true,  description: 'General notes and labels.' },
  { id: 'V-ANNO-DIMS', name: 'Dimensions',        groupId: 'grp-annotation',   color: '#2AA6A6', lineWeight: 0.13, lineTypeId: 'SOLID',    plottable: true,  description: 'Dimensions, bearings, and distances.' },
  { id: 'V-ANNO-TABL', name: 'Tables',            groupId: 'grp-annotation',   color: '#000000', lineWeight: 0.13, lineTypeId: 'SOLID',    plottable: true,  description: 'Line and curve tables, legends.' },
];

/** All line type ids this standard may reference, for validation. */
function builtinLineTypeIds(): Set<string> {
  return new Set(BUILTIN_LINE_TYPES.map((lt) => lt.id));
}

/**
 * Project the native standard onto real `Layer` objects + groups, ready to seed into
 * a drawing. The two existing default layers (SURVEY-INFO protected, Layer 1) are
 * carried through VERBATIM from `PHASE3_DEFAULT_LAYERS` and placed first, so applying
 * the standard is strictly additive — it can never change or remove a layer the app
 * already depends on. The standard's draughting layers follow, in declaration order.
 *
 * `plottable` is intentionally not emitted (the `Layer` type has no such field yet).
 */
export function materializeSurveyLayerStandard(): { layers: Layer[]; groups: LayerGroup[] } {
  const base = PHASE3_DEFAULT_LAYERS;
  const standardLayers: Layer[] = SURVEY_LAYER_STANDARD.map((def, i) => ({
    id: def.id,
    name: def.name,
    visible: true,
    locked: false,
    frozen: false,
    color: def.color,
    lineWeight: def.lineWeight,
    lineTypeId: def.lineTypeId,
    opacity: 1,
    groupId: def.groupId,
    sortOrder: i,
    isDefault: false,
    isProtected: false,
    autoAssignCodes: [],
    description: def.description,
  }));
  return {
    layers: [...base, ...standardLayers],
    groups: SURVEY_LAYER_GROUPS,
  };
}

export { builtinLineTypeIds as _builtinLineTypeIdsForTest };
