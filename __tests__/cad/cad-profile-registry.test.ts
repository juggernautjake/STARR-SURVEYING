// __tests__/cad/cad-profile-registry.test.ts
//
// Guards the CAD Profile registry (lib/cad/profiles/registry.ts). Profiles are data,
// so the invariants that keep a profile from silently misbehaving once wired live
// here: every command alias must point at a tool the Tool Spec registry actually
// knows, every hotkey override must name an action the hotkey registry can bind, and
// the vocabulary must be fully translated in every profile. The Record<CadProfileId>
// and Record<TermKey> types already force structural completeness at compile time;
// these tests cover the value-level cross-references the compiler can't see.

import { describe, it, expect } from 'vitest';
import {
  CAD_PROFILES,
  ALL_CAD_PROFILES,
  DEFAULT_CAD_PROFILE_ID,
  TERM_KEYS,
  isKnownTool,
  cadProfile,
  term,
  type CadProfileId,
} from '@/lib/cad/profiles/registry';
import { TOOL_SPECS } from '@/lib/cad/tools/registry';
import { DEFAULT_ACTIONS_BY_ID } from '@/lib/cad/hotkeys/registry';

const IDS: CadProfileId[] = ['starr', 'civil3d', 'carlson', 'trimble'];

describe('CAD profile registry', () => {
  it('ships exactly the four declared profiles, each keyed by its own id', () => {
    expect(ALL_CAD_PROFILES.length).toBe(4);
    for (const id of IDS) {
      expect(CAD_PROFILES[id].id).toBe(id);
    }
  });

  it('defaults to the native profile (native-first)', () => {
    expect(DEFAULT_CAD_PROFILE_ID).toBe('starr');
    expect(CAD_PROFILES.starr.basedOn).toBe('starr');
  });

  it('every shim is explicitly based on the native profile', () => {
    for (const p of ALL_CAD_PROFILES) {
      if (p.id !== 'starr') expect(p.basedOn).toBe('starr');
    }
  });

  it('every profile translates every term in the canonical vocabulary', () => {
    for (const p of ALL_CAD_PROFILES) {
      for (const key of TERM_KEYS) {
        const label = p.terminology[key];
        expect(label, `${p.id}.${key}`).toBeTruthy();
        expect(typeof label).toBe('string');
      }
      // no stray keys beyond the canonical set
      expect(Object.keys(p.terminology).sort()).toEqual([...TERM_KEYS].sort());
    }
  });

  it('every command alias points at a tool the Tool Spec registry knows', () => {
    for (const p of ALL_CAD_PROFILES) {
      for (const [alias, tool] of Object.entries(p.commandAliases)) {
        expect(isKnownTool(tool), `${p.id}: ${alias} -> ${tool}`).toBe(true);
        expect(TOOL_SPECS[tool], `${p.id}: ${alias} -> ${tool}`).toBeDefined();
      }
    }
  });

  it('command alias keys are unique within a profile and non-empty', () => {
    for (const p of ALL_CAD_PROFILES) {
      const keys = Object.keys(p.commandAliases);
      for (const k of keys) expect(k.trim().length, p.id).toBeGreaterThan(0);
      expect(new Set(keys).size, p.id).toBe(keys.length);
    }
  });

  it('every hotkey override names an action the hotkey registry can bind', () => {
    for (const p of ALL_CAD_PROFILES) {
      for (const [actionId, key] of Object.entries(p.hotkeys)) {
        expect(DEFAULT_ACTIONS_BY_ID.has(actionId), `${p.id}: ${actionId}`).toBe(true);
        expect(key.trim().length, `${p.id}: ${actionId}`).toBeGreaterThan(0);
      }
    }
  });

  it('every tool-modality override names a real tool', () => {
    for (const p of ALL_CAD_PROFILES) {
      for (const tool of Object.keys(p.toolModalityOverrides)) {
        expect(isKnownTool(tool), `${p.id}: ${tool}`).toBe(true);
      }
    }
  });

  it('units are valid and a layer standard is referenced', () => {
    for (const p of ALL_CAD_PROFILES) {
      expect(['usft', 'ift', 'm']).toContain(p.units.linear);
      expect(['dms', 'dec']).toContain(p.units.angular);
      expect(p.layerStandardId.trim().length, p.id).toBeGreaterThan(0);
    }
  });

  it('isKnownTool rejects a non-tool and accepts a real one', () => {
    expect(isKnownTool('NOT_A_TOOL')).toBe(false);
    expect(isKnownTool('DRAW_LINE')).toBe(true);
  });

  it('helpers resolve a profile and a term', () => {
    expect(cadProfile('trimble').label).toBe('Trimble');
    expect(term(CAD_PROFILES.trimble, 'polyline')).toBe('Linestring');
    expect(term(CAD_PROFILES.civil3d, 'point')).toBe('COGO Point');
    expect(term(CAD_PROFILES.starr, 'point')).toBe('Point');
  });
});
