// __tests__/cad/tool-spec-registry.test.ts
//
// Makes lib/cad/tools/registry.ts authoritative. Completeness (every ToolType has a spec, no extras)
// is already enforced by the compiler via `Record<ToolType, ToolSpec>`; this guards the value-level
// invariants and the documented modality rules, and cross-checks every hotkeyId against the real
// hotkey registry so the two can't drift. See docs/planning/STARR_FORGE_UX_LAYERS_PROFILES_2026-12-24.md.

import { describe, it, expect } from 'vitest';
import {
  TOOL_SPECS,
  ALL_TOOL_SPECS,
  TOOL_GROUPS,
  CLICK_SHAPES,
  TOOL_MODALITIES,
  type ToolSpec,
} from '@/lib/cad/tools/registry';
import { DEFAULT_ACTIONS_BY_ID } from '@/lib/cad/hotkeys/registry';

const PREVIEWS = ['live', 'cursor-ghost', 'none'] as const;

describe('tool spec registry — shape of every entry', () => {
  it('has a plausible number of tools — a broken import would pass everything', () => {
    // The ToolType union has 51 members (lib/cad/types.ts). If this ever trips, the registry and the
    // union disagreed and the compiler should already have said so; this is the runtime backstop.
    expect(ALL_TOOL_SPECS.length).toBe(51);
  });

  it('keys its own id, and every field is in range', () => {
    for (const [key, spec] of Object.entries(TOOL_SPECS) as [string, ToolSpec][]) {
      expect(spec.id, `${key} keyed under the wrong id`).toBe(key);
      expect(TOOL_GROUPS, `${key} group`).toContain(spec.group);
      expect(CLICK_SHAPES, `${key} shape`).toContain(spec.shape);
      expect(TOOL_MODALITIES, `${key} modality`).toContain(spec.modality);
      expect(PREVIEWS, `${key} preview`).toContain(spec.preview);
      expect(spec.label.trim().length, `${key} label`).toBeGreaterThan(0);
      expect(spec.summary.trim().length, `${key} summary`).toBeGreaterThan(0);
    }
  });

  it('every pick carries a prompt, and only zero-click tools have no picks', () => {
    for (const spec of ALL_TOOL_SPECS) {
      if (spec.shape === 'zero-click') {
        expect(spec.picks.length, `${spec.id} is zero-click and should have no picks`).toBe(0);
      } else {
        expect(spec.picks.length, `${spec.id} needs at least one pick`).toBeGreaterThan(0);
      }
      for (const pick of spec.picks) {
        expect(pick.prompt.trim().length, `${spec.id} has an empty prompt`).toBeGreaterThan(0);
      }
    }
  });
});

describe('tool spec registry — the documented modality rules', () => {
  // These encode the header contract in lib/cad/tools/registry.ts so the registry can't quietly drift
  // back to the accidental, inconsistent behaviour described there.

  it('SELECT and PAN are persistent zero-click tools', () => {
    for (const id of ['SELECT', 'PAN'] as const) {
      expect(TOOL_SPECS[id].modality).toBe('persistent');
      expect(TOOL_SPECS[id].shape).toBe('zero-click');
    }
    // Nothing else is persistent.
    const persistent = ALL_TOOL_SPECS.filter((s) => s.modality === 'persistent').map((s) => s.id).sort();
    expect(persistent).toEqual(['PAN', 'SELECT']);
  });

  it('every transform is one-shot except COPY, which repeats', () => {
    const transforms = ALL_TOOL_SPECS.filter((s) => s.group === 'transform');
    for (const s of transforms) {
      const expected = s.id === 'COPY' ? 'repeat' : 'one-shot';
      expect(s.modality, `${s.id} modality`).toBe(expected);
    }
  });

  it('draw / modify / measure tools repeat or stick, never one-shot (except the DRAW_IMAGE dialog)', () => {
    for (const s of ALL_TOOL_SPECS) {
      if (s.group === 'draw' || s.group === 'modify' || s.group === 'measure') {
        if (s.id === 'DRAW_IMAGE') continue; // opens a modal dialog; one-shot is deliberate
        expect(['repeat', 'sticky'], `${s.id} modality`).toContain(s.modality);
      }
    }
  });
});

describe('tool spec registry — cross-check with the hotkey registry', () => {
  it('every hotkeyId resolves to a real BindableAction', () => {
    for (const spec of ALL_TOOL_SPECS) {
      if (spec.hotkeyId === undefined) continue;
      expect(
        DEFAULT_ACTIONS_BY_ID.has(spec.hotkeyId),
        `${spec.id} references hotkeyId "${spec.hotkeyId}" which is not in lib/cad/hotkeys/registry.ts`,
      ).toBe(true);
    }
  });

  it('no two tools claim the same hotkeyId', () => {
    const ids = ALL_TOOL_SPECS.map((s) => s.hotkeyId).filter((x): x is string => !!x);
    expect(new Set(ids).size, 'duplicate hotkeyId across tools').toBe(ids.length);
  });
});
