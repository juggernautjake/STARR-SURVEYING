// __tests__/cad/tool-end.test.ts
//
// Locks the post-operation ending decision (lib/cad/tools/tool-end.ts). This is the
// behaviour the canvas wiring will depend on, so it is pinned here exhaustively: the
// decision is defined for every tool, SELECT/PAN never finish, transforms are one-shot
// (except COPY, which repeats), and draw/modify/measure/annotate tools repeat. If the
// registry's modality for a tool changes, the matching assertion here changes with it
// on purpose — this test is where that behaviour is reviewed.

import { describe, it, expect } from 'vitest';
import { toolEndAction, deactivatesAfterUse, repeatsAfterUse, resolveToolEnd } from '@/lib/cad/tools/tool-end';
import { ALL_TOOL_SPECS, toolSpec } from '@/lib/cad/tools/registry';
import type { ToolType } from '@/lib/cad/types';

describe('toolEndAction', () => {
  it('is defined for every tool and agrees with the tool modality', () => {
    for (const spec of ALL_TOOL_SPECS) {
      const action = toolEndAction(spec.id);
      expect(['DEACTIVATE', 'REPEAT', 'STAY']).toContain(action);
      const expected =
        spec.modality === 'persistent' ? 'STAY'
        : spec.modality === 'one-shot' ? 'DEACTIVATE'
        : 'REPEAT'; // repeat | sticky
      expect(action, spec.id).toBe(expected);
    }
  });

  it('SELECT and PAN never finish (STAY)', () => {
    expect(toolEndAction('SELECT')).toBe('STAY');
    expect(toolEndAction('PAN')).toBe('STAY');
  });

  it('the one-shot transforms deactivate after one use', () => {
    for (const t of ['MOVE', 'ROTATE', 'SCALE', 'MIRROR'] as ToolType[]) {
      expect(deactivatesAfterUse(t), t).toBe(true);
    }
  });

  it('COPY repeats rather than deactivating', () => {
    expect(repeatsAfterUse('COPY')).toBe(true);
    expect(deactivatesAfterUse('COPY')).toBe(false);
  });

  it('core draw tools repeat so you can keep drawing', () => {
    for (const t of ['DRAW_LINE', 'DRAW_POLYLINE', 'DRAW_POINT', 'DRAW_ARC'] as ToolType[]) {
      expect(repeatsAfterUse(t), t).toBe(true);
    }
  });

  it('deactivates/repeats/stay are mutually exclusive and exhaustive per tool', () => {
    for (const spec of ALL_TOOL_SPECS) {
      const flags = [
        toolEndAction(spec.id) === 'DEACTIVATE',
        toolEndAction(spec.id) === 'REPEAT',
        toolEndAction(spec.id) === 'STAY',
      ].filter(Boolean);
      expect(flags.length, spec.id).toBe(1);
    }
  });

  it('without copy mode, resolveToolEnd equals toolEndAction for every tool', () => {
    for (const spec of ALL_TOOL_SPECS) {
      expect(resolveToolEnd(spec.id)).toBe(toolEndAction(spec.id));
      expect(resolveToolEnd(spec.id, { copyMode: false })).toBe(toolEndAction(spec.id));
    }
  });

  it('copy mode makes the copy-option transforms repeat instead of releasing', () => {
    for (const t of ['ROTATE', 'SCALE', 'MIRROR', 'FLIP', 'INVERT'] as ToolType[]) {
      expect(toolEndAction(t), t).toBe('DEACTIVATE'); // one-shot without the copy option
      expect(resolveToolEnd(t, { copyMode: true }), t).toBe('REPEAT');
    }
  });

  it('copy mode does NOT change tools that have no copy option', () => {
    // MOVE has no Copy option; a stray copyMode flag must not keep it active.
    expect(resolveToolEnd('MOVE', { copyMode: true })).toBe('DEACTIVATE');
    // ARRAY has no copy toggle (it always replicates); copy mode must not affect it.
    expect(resolveToolEnd('ARRAY', { copyMode: true })).toBe('DEACTIVATE');
    // COPY already repeats; copy mode is a no-op for it.
    expect(resolveToolEnd('COPY', { copyMode: true })).toBe('REPEAT');
    // Draw + persistent tools are unaffected.
    expect(resolveToolEnd('DRAW_LINE', { copyMode: true })).toBe('REPEAT');
    expect(resolveToolEnd('SELECT', { copyMode: true })).toBe('STAY');
  });

  it('the convenience booleans match toolEndAction', () => {
    for (const spec of ALL_TOOL_SPECS) {
      expect(deactivatesAfterUse(spec.id)).toBe(toolEndAction(spec.id) === 'DEACTIVATE');
      expect(repeatsAfterUse(spec.id)).toBe(toolEndAction(spec.id) === 'REPEAT');
      // sanity: the helper reads the same spec the registry hands out
      expect(toolSpec(spec.id).id).toBe(spec.id);
    }
  });
});
