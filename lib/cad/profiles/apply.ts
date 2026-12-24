// lib/cad/profiles/apply.ts
//
// Starr Forge — resolve what APPLYING a CAD profile means, as a pure function.
//
// Switching the active profile eventually has to mutate several stores at once (the
// hotkey store, the command-bar alias table, the terminology lookups, the new-drawing
// layer seed). That mutation is the live-verified step. This module is the half that
// can be settled now and tested exhaustively: given a profile, compute the EFFECTIVE
// configuration it implies — the full hotkey map (registry defaults with the profile's
// overrides layered on), the normalized command aliases, the terminology, the layer
// standard and the units. The wiring layer will take a ProfileApplication and push each
// field to its store; it will not re-derive any of this.
//
// Same split as the tool-sequencing work: resolve (here, pure, safe) is separate from
// apply-to-stores (later, live). Nothing here touches a store or the DOM.

import type { CadProfile, CadProfileId, Terminology } from './registry';
import type { ToolType } from '../types';
import { DEFAULT_ACTIONS } from '../hotkeys/registry';

export interface ProfileApplication {
  profileId: CadProfileId;
  /** Effective actionId → key: registry defaults, with the profile's overrides applied. */
  hotkeys: Record<string, string>;
  /** Typed command aliases, keys upper-cased and de-duplicated, → tool. */
  commandAliases: Record<string, ToolType>;
  /** The profile's word for each concept. */
  terminology: Terminology;
  /** The layer standard a new drawing seeds under this profile. */
  layerStandardId: string;
  /** Default units for a new drawing. */
  units: CadProfile['units'];
}

/** The registry's default bindings as an actionId → key map (actions with a key only). */
export function defaultHotkeyMap(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of DEFAULT_ACTIONS) {
    const key = a.defaultKey?.trim();
    if (key) out[a.id] = key;
  }
  return out;
}

/**
 * Merge the profile's sparse hotkey overrides over the registry defaults. An override
 * wins; an override may also bind an action that had no default. An override whose key
 * is blank removes the binding (same convention as the hotkey store's user bindings).
 */
export function resolveEffectiveHotkeys(profile: CadProfile): Record<string, string> {
  const out = defaultHotkeyMap();
  for (const [actionId, key] of Object.entries(profile.hotkeys)) {
    const k = key?.trim();
    if (k) out[actionId] = k;
    else delete out[actionId];
  }
  return out;
}

/**
 * Normalize a profile's command aliases: trim, upper-case the typed alias, and keep a
 * single entry per alias. If two aliases collide after upper-casing (e.g. "l" and "L"),
 * the later one in declaration order wins — deterministic, and the registry test
 * already forbids within-profile key collisions, so this only ever folds case.
 */
export function resolveCommandAliases(profile: CadProfile): Record<string, ToolType> {
  const out: Record<string, ToolType> = {};
  for (const [alias, tool] of Object.entries(profile.commandAliases)) {
    const a = alias.trim().toUpperCase();
    if (a) out[a] = tool;
  }
  return out;
}

/** The full effective configuration implied by a profile. Pure; mutates nothing. */
export function resolveProfileApplication(profile: CadProfile): ProfileApplication {
  return {
    profileId: profile.id,
    hotkeys: resolveEffectiveHotkeys(profile),
    commandAliases: resolveCommandAliases(profile),
    terminology: { ...profile.terminology },
    layerStandardId: profile.layerStandardId,
    units: { ...profile.units },
  };
}
