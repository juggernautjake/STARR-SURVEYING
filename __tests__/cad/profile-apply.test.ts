// __tests__/cad/profile-apply.test.ts
//
// Guards the pure profile-application resolver (lib/cad/profiles/apply.ts): the half of
// profile switching that can be settled before the live store wiring. It pins the merge
// rule (profile overrides win over registry defaults; the native profile equals the
// defaults), alias normalization, and faithful passthrough of terminology / layer
// standard / units.

import { describe, it, expect } from 'vitest';
import {
  resolveProfileApplication,
  resolveEffectiveHotkeys,
  resolveCommandAliases,
  defaultHotkeyMap,
} from '@/lib/cad/profiles/apply';
import { CAD_PROFILES, ALL_CAD_PROFILES } from '@/lib/cad/profiles/registry';
import { AUTOCAD_PRESET } from '@/lib/cad/hotkeys/presets';
import { TOOL_SPECS } from '@/lib/cad/tools/registry';

describe('resolveEffectiveHotkeys', () => {
  it('the native profile resolves to exactly the registry defaults', () => {
    expect(resolveEffectiveHotkeys(CAD_PROFILES.starr)).toEqual(defaultHotkeyMap());
  });

  it('a profile with no overrides (trimble) also equals the defaults', () => {
    expect(resolveEffectiveHotkeys(CAD_PROFILES.trimble)).toEqual(defaultHotkeyMap());
  });

  it('AutoCAD-family profiles apply every AUTOCAD_PRESET override', () => {
    for (const id of ['civil3d', 'carlson'] as const) {
      const eff = resolveEffectiveHotkeys(CAD_PROFILES[id]);
      for (const [actionId, key] of Object.entries(AUTOCAD_PRESET)) {
        expect(eff[actionId], `${id}: ${actionId}`).toBe(key);
      }
    }
  });

  it('an override actually changes a default where they differ', () => {
    const defaults = defaultHotkeyMap();
    // tool.scale default is a shift chord; the AutoCAD preset rebinds it to "s c".
    expect(AUTOCAD_PRESET['tool.scale']).toBeTruthy();
    expect(resolveEffectiveHotkeys(CAD_PROFILES.civil3d)['tool.scale']).toBe(AUTOCAD_PRESET['tool.scale']);
    // ...and the native profile keeps the original default, proving the merge isn't global.
    expect(resolveEffectiveHotkeys(CAD_PROFILES.starr)['tool.scale']).toBe(defaults['tool.scale']);
  });
});

describe('resolveCommandAliases', () => {
  it('upper-cases alias keys and keeps them pointing at real tools', () => {
    for (const p of ALL_CAD_PROFILES) {
      const aliases = resolveCommandAliases(p);
      for (const [alias, tool] of Object.entries(aliases)) {
        expect(alias).toBe(alias.toUpperCase());
        expect(TOOL_SPECS[tool], `${p.id}: ${alias}`).toBeDefined();
      }
    }
  });
});

describe('resolveProfileApplication', () => {
  it('bundles the effective config for every profile without mutating the source', () => {
    for (const p of ALL_CAD_PROFILES) {
      const app = resolveProfileApplication(p);
      expect(app.profileId).toBe(p.id);
      expect(app.hotkeys).toEqual(resolveEffectiveHotkeys(p));
      expect(app.commandAliases).toEqual(resolveCommandAliases(p));
      expect(app.terminology).toEqual(p.terminology);
      expect(app.layerStandardId).toBe(p.layerStandardId);
      expect(app.units).toEqual(p.units);
      // returned objects are copies, not the profile's own references
      expect(app.terminology).not.toBe(p.terminology);
      expect(app.units).not.toBe(p.units);
    }
  });
});
