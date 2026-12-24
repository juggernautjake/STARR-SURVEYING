// __tests__/cad/command-reference.test.ts
//
// Guards the generated tool reference (lib/cad/tools/command-reference.ts). The value
// of a generated reference is that it can't go stale or leave a tool out; these tests
// pin exactly that — every tool has an entry, every shape and modality has plain-
// language help, the steps are the real prompts, and the hotkey shown is the one the
// hotkey registry actually binds.

import { describe, it, expect } from 'vitest';
import {
  buildCommandReference,
  buildCommandReferenceByGroup,
  toolHotkeyLabel,
  CLICK_SHAPE_HELP,
  MODALITY_HELP,
} from '@/lib/cad/tools/command-reference';
import { ALL_TOOL_SPECS, TOOL_GROUPS, CLICK_SHAPES, TOOL_MODALITIES, toolSpec } from '@/lib/cad/tools/registry';
import { findActionById } from '@/lib/cad/hotkeys/registry';

describe('command reference', () => {
  const ref = buildCommandReference();

  it('has exactly one entry per tool, in registry order', () => {
    expect(ref.length).toBe(ALL_TOOL_SPECS.length);
    expect(ref.map((e) => e.id)).toEqual(ALL_TOOL_SPECS.map((s) => s.id));
    expect(new Set(ref.map((e) => e.id)).size).toBe(ref.length);
  });

  it('every entry carries a label, a summary, and plain-language help', () => {
    for (const e of ref) {
      expect(e.label.length, e.id).toBeGreaterThan(0);
      expect(e.summary.length, e.id).toBeGreaterThan(0);
      expect(e.howToUse.length, e.id).toBeGreaterThan(0);
      expect(e.afterUse.length, e.id).toBeGreaterThan(0);
    }
  });

  it('steps are the real prompts from the tool spec', () => {
    for (const e of ref) {
      expect(e.steps, e.id).toEqual(toolSpec(e.id).picks.map((p) => p.prompt));
    }
  });

  it('every click shape and every modality has help text', () => {
    for (const shape of CLICK_SHAPES) {
      expect(CLICK_SHAPE_HELP[shape]?.length, shape).toBeGreaterThan(0);
    }
    for (const mod of TOOL_MODALITIES) {
      expect(MODALITY_HELP[mod]?.length, mod).toBeGreaterThan(0);
    }
  });

  it('the hotkey shown is the key the hotkey registry actually binds', () => {
    for (const spec of ALL_TOOL_SPECS) {
      const label = toolHotkeyLabel(spec);
      if (!spec.hotkeyId) {
        expect(label, spec.id).toBeNull();
        continue;
      }
      const action = findActionById(spec.hotkeyId);
      const raw = action?.defaultKey?.trim();
      if (!raw) {
        expect(label, spec.id).toBeNull();
      } else {
        expect(label, spec.id).toBe(raw.includes('+') ? raw : raw.toUpperCase());
      }
    }
  });

  it('grouping covers every tool and uses only real groups', () => {
    const byGroup = buildCommandReferenceByGroup();
    const total = Object.values(byGroup).reduce((n, list) => n + list.length, 0);
    expect(total).toBe(ref.length);
    for (const g of Object.keys(byGroup)) {
      expect(TOOL_GROUPS).toContain(g as (typeof TOOL_GROUPS)[number]);
    }
  });

  it('a known tool renders the way a help panel expects', () => {
    const line = ref.find((e) => e.id === 'DRAW_LINE');
    expect(line).toBeDefined();
    expect(line!.group).toBe('draw');
    expect(line!.steps.length).toBeGreaterThan(0);
    // DRAW_LINE repeats, so its "after use" should be the repeat phrasing.
    expect(line!.afterUse).toBe(MODALITY_HELP.repeat);
  });
});
