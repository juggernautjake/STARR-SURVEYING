// lib/cad/profiles/registry.ts
//
// Starr Forge — the CAD Profile registry (design doc §5–§6, steps E/F).
//
// WHAT A PROFILE IS
// -----------------
// Visual themes (themes.css) are the white-label of how Forge *looks*. A CAD Profile
// is the white-label of how Forge *behaves* — the layer that lets a drafter who grew
// up in Civil 3D, Carlson, or Trimble sit down and feel at home without us forking the
// engine. One profile bundles, as data:
//   - which words the UI uses for each concept (a Civil 3D user expects "COGO Point",
//     a Trimble user expects "Linestring", a surveyor expects "Point" / "Line"),
//   - the typed command aliases (L, PL, CO, TR …) that activate each tool,
//   - a hotkey override map layered over the registry defaults,
//   - any tool-modality deviations from the native behaviour,
//   - the units and the layer standard the profile starts a drawing with.
//
// NATIVE-FIRST (locked decision #1)
// ---------------------------------
// `starr` is the flagship and is fully specified from scratch. The other three are
// deliberately *familiarity shims*, not high-fidelity clones: they inherit the native
// behaviour and override only the surface a returning user trips over first — the
// vocabulary, the command aliases, the hotkeys. We are honest about that; a shim that
// pretended to be Civil 3D and then behaved differently in the tenth command would be
// worse than one that is clearly "Forge, speaking Civil 3D."
//
// ADDITIVE AND NOT YET WIRED
// --------------------------
// Nothing reads this at runtime yet. Switching the active profile has to re-point the
// command bar, the hotkey store, the terminology lookups and the new-drawing layer
// seed all at once; that cross-store wiring is the dedicated testing phase, where it
// can be verified live. This step lands the profiles as reviewable, test-guarded data
// and leans on the two foundations already shipped — the Tool Spec registry (aliases
// and modality overrides are validated against it) and the hotkey registry (every
// override action id must resolve).

import type { ToolType } from '../types';
import type { ToolModality } from '../tools/registry';
import { TOOL_SPECS } from '../tools/registry';
import type { HotkeyPreset } from '../hotkeys/presets';
import { AUTOCAD_PRESET } from '../hotkeys/presets';

/** The profiles Forge ships. Native Starr + three familiarity shims. */
export type CadProfileId = 'starr' | 'civil3d' | 'carlson' | 'trimble';

/**
 * The canonical vocabulary. Every profile must supply a label for each key (the
 * `Record` makes that compiler-enforced), so a new term can never be half-translated:
 * add a key here and all four profiles stop compiling until each gives its word.
 */
export type TermKey =
  | 'point'
  | 'line'
  | 'polyline'
  | 'arc'
  | 'vertex'
  | 'layer'
  | 'offset'
  | 'trim'
  | 'extend'
  | 'fillet'
  | 'move'
  | 'copy'
  | 'rotate'
  | 'erase'
  | 'northing'
  | 'easting';

export type Terminology = Record<TermKey, string>;

export interface CadProfile {
  id: CadProfileId;
  /** Name shown in the profile switcher. */
  label: string;
  /** One line: whose muscle memory this profile serves. */
  heritage: string;
  /**
   * The behavioural base. `starr` is authored from scratch; the shims declare `starr`
   * so it is explicit that they are deltas on the native behaviour, not standalone.
   */
  basedOn: CadProfileId;
  /** Forward reference to the layer standard a new drawing seeds (see survey-layer-standard.ts). */
  layerStandardId: string;
  /** Default units for a new drawing under this profile. */
  units: { linear: 'usft' | 'ift' | 'm'; angular: 'dms' | 'dec' };
  /** The profile's word for each canonical concept. */
  terminology: Terminology;
  /** Typed command aliases → the tool they activate. Values are validated against the Tool Spec registry. */
  commandAliases: Record<string, ToolType>;
  /** Sparse hotkey override map (actionId → key), layered over the registry defaults. */
  hotkeys: HotkeyPreset;
  /** Tool-modality deviations from the native registry default. Empty = behave natively. */
  toolModalityOverrides: Partial<Record<ToolType, ToolModality>>;
}

const STARR_LAYER_STANDARD_ID = 'starr-survey';

// AutoCAD-family command aliases. Civil 3D and Carlson both run on the AutoCAD command
// line, so a returning user expects these to activate the matching tool.
const AUTOCAD_ALIASES: Record<string, ToolType> = {
  L: 'DRAW_LINE',
  PL: 'DRAW_POLYLINE',
  POL: 'DRAW_POLYGON',
  A: 'DRAW_ARC',
  SPL: 'DRAW_SPLINE_FIT',
  PO: 'DRAW_POINT',
  T: 'DRAW_TEXT',
  M: 'MOVE',
  CO: 'COPY',
  CP: 'COPY',
  RO: 'ROTATE',
  MI: 'MIRROR',
  SC: 'SCALE',
  O: 'OFFSET',
  TR: 'TRIM',
  EX: 'EXTEND',
  F: 'FILLET',
  E: 'ERASE',
};

export const CAD_PROFILES: Record<CadProfileId, CadProfile> = {
  // ─────────────────────────────────────────── Native Starr (flagship) ──
  starr: {
    id: 'starr',
    label: 'Starr (native)',
    heritage: 'The native Forge experience, tuned for field-to-finish survey drafting.',
    basedOn: 'starr',
    layerStandardId: STARR_LAYER_STANDARD_ID,
    units: { linear: 'usft', angular: 'dms' },
    terminology: {
      point: 'Point',
      line: 'Line',
      polyline: 'Polyline',
      arc: 'Arc',
      vertex: 'Vertex',
      layer: 'Layer',
      offset: 'Offset',
      trim: 'Trim',
      extend: 'Extend',
      fillet: 'Fillet',
      move: 'Move',
      copy: 'Copy',
      rotate: 'Rotate',
      erase: 'Erase',
      northing: 'Northing',
      easting: 'Easting',
    },
    // Native keeps the short, discoverable aliases. No AutoCAD chord baggage.
    commandAliases: {
      L: 'DRAW_LINE',
      PL: 'DRAW_POLYLINE',
      PT: 'DRAW_POINT',
      A: 'DRAW_ARC',
      T: 'DRAW_TEXT',
      M: 'MOVE',
      C: 'COPY',
      O: 'OFFSET',
      TR: 'TRIM',
      EX: 'EXTEND',
    },
    hotkeys: {}, // native = registry defaults
    toolModalityOverrides: {},
  },

  // ─────────────────────────────────────────────────── Civil 3D shim ──
  civil3d: {
    id: 'civil3d',
    label: 'Civil 3D',
    heritage: 'For drafters coming from Autodesk Civil 3D / AutoCAD.',
    basedOn: 'starr',
    layerStandardId: STARR_LAYER_STANDARD_ID,
    units: { linear: 'usft', angular: 'dms' },
    terminology: {
      point: 'COGO Point',
      line: 'Line',
      polyline: 'Polyline',
      arc: 'Arc',
      vertex: 'Vertex',
      layer: 'Layer',
      offset: 'Offset',
      trim: 'Trim',
      extend: 'Extend',
      fillet: 'Fillet',
      move: 'Move',
      copy: 'Copy',
      rotate: 'Rotate',
      erase: 'Erase',
      northing: 'Northing',
      easting: 'Easting',
    },
    commandAliases: AUTOCAD_ALIASES,
    hotkeys: AUTOCAD_PRESET,
    toolModalityOverrides: {},
  },

  // ───────────────────────────────────────────────────── Carlson shim ──
  carlson: {
    id: 'carlson',
    label: 'Carlson',
    heritage: 'For drafters coming from Carlson Survey (AutoCAD / IntelliCAD based).',
    basedOn: 'starr',
    layerStandardId: STARR_LAYER_STANDARD_ID,
    units: { linear: 'usft', angular: 'dms' },
    terminology: {
      point: 'Point',
      line: 'Line',
      polyline: 'Polyline',
      arc: 'Arc',
      vertex: 'Vertex',
      layer: 'Layer',
      offset: 'Offset',
      trim: 'Trim',
      extend: 'Extend',
      fillet: 'Fillet',
      move: 'Move',
      copy: 'Copy',
      rotate: 'Rotate',
      erase: 'Erase',
      northing: 'Northing',
      easting: 'Easting',
    },
    // Carlson inherits the AutoCAD command line; same aliases.
    commandAliases: AUTOCAD_ALIASES,
    hotkeys: AUTOCAD_PRESET,
    toolModalityOverrides: {},
  },

  // ───────────────────────────────────────────────────── Trimble shim ──
  trimble: {
    id: 'trimble',
    label: 'Trimble',
    heritage: 'For drafters coming from Trimble Business Center.',
    basedOn: 'starr',
    layerStandardId: STARR_LAYER_STANDARD_ID,
    units: { linear: 'usft', angular: 'dms' },
    terminology: {
      point: 'Point',
      line: 'Line',
      polyline: 'Linestring', // TBC's term
      arc: 'Arc',
      vertex: 'Node',
      layer: 'Layer',
      offset: 'Offset',
      trim: 'Trim',
      extend: 'Extend',
      fillet: 'Fillet',
      move: 'Move',
      copy: 'Copy',
      rotate: 'Rotate',
      erase: 'Delete', // TBC says Delete, not Erase
      northing: 'Northing',
      easting: 'Easting',
    },
    // TBC is menu/ribbon-driven rather than command-line; expose only the few aliases
    // that genuinely transfer, instead of pretending the AutoCAD line exists here.
    commandAliases: {
      L: 'DRAW_LINE',
      PT: 'DRAW_POINT',
      M: 'MOVE',
      C: 'COPY',
    },
    hotkeys: {},
    toolModalityOverrides: {},
  },
};

export const ALL_CAD_PROFILES: readonly CadProfile[] = Object.values(CAD_PROFILES);

/** The profile a firm/user gets before choosing one. Native-first. */
export const DEFAULT_CAD_PROFILE_ID: CadProfileId = 'starr';

export function cadProfile(id: CadProfileId): CadProfile {
  return CAD_PROFILES[id];
}

/** Resolve a concept to the active profile's word for it. */
export function term(profile: CadProfile, key: TermKey): string {
  return profile.terminology[key];
}

/** Every term key, for callers that need to enumerate the vocabulary (tests, docs, UI). */
export const TERM_KEYS: readonly TermKey[] = [
  'point', 'line', 'polyline', 'arc', 'vertex', 'layer', 'offset',
  'trim', 'extend', 'fillet', 'move', 'copy', 'rotate', 'erase',
  'northing', 'easting',
];

/** True if `t` is a tool the registry knows — used to validate command aliases. */
export function isKnownTool(t: string): t is ToolType {
  return Object.prototype.hasOwnProperty.call(TOOL_SPECS, t);
}
