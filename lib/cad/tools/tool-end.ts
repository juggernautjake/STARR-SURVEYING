// lib/cad/tools/tool-end.ts
//
// Starr Forge — the one decision "what happens after a tool finishes one operation."
//
// THE PROBLEM THIS REPLACES
// -------------------------
// Today each tool decides for itself, inside CanvasViewport's completion handlers,
// whether to return to SELECT, stay active and repeat, or keep going. Because the
// decision was copied per tool, it drifted: draw tools repeat, MOVE repeats, but
// ROTATE / SCALE / MIRROR quietly deactivate — an inconsistency no one chose, and the
// exact "sometimes it stays on, sometimes it drops" surprise the tool-sequencing work
// set out to fix. See docs/cad-click-order-contract.md and the C14 notes in the store.
//
// THE FIX
// -------
// The intended per-tool behaviour now lives as one declared field — `modality` — on
// each Tool Spec (lib/cad/tools/registry.ts). This module turns that field into the
// single post-operation decision every completion handler calls, so the behaviour is
// chosen once, in data, and can never drift between two call sites again.

import type { ToolType } from '../types';
import { toolSpec } from './registry';

/**
 * What the canvas should do once the active tool has committed one operation.
 *
 *  - DEACTIVATE — return to SELECT. The tool did its one job (a one-shot transform
 *    like MOVE / ROTATE / SCALE, or a single placement like DRAW_IMAGE).
 *  - REPEAT — clear the tool's pending pick state but keep it active, ready for the
 *    next operation of the same kind (draw tools, COPY, and the sticky tools such as
 *    OFFSET that also carry settings forward between repeats).
 *  - STAY — do nothing; the tool is never "finished" and holds its own state
 *    (SELECT, PAN).
 */
export type ToolEndAction = 'DEACTIVATE' | 'REPEAT' | 'STAY';

/**
 * The canonical post-operation action for a tool, derived from its declared modality.
 * Exhaustive over ToolModality — adding a modality value fails the build here until
 * this mapping is extended.
 */
export function toolEndAction(tool: ToolType): ToolEndAction {
  const modality = toolSpec(tool).modality;
  switch (modality) {
    case 'persistent':
      return 'STAY';
    case 'one-shot':
      return 'DEACTIVATE';
    case 'repeat':
    case 'sticky':
      return 'REPEAT';
    default: {
      // Exhaustiveness guard: if ToolModality gains a member, this stops compiling.
      const _never: never = modality;
      return _never;
    }
  }
}

/** True when the tool should drop back to SELECT after one completed operation. */
export function deactivatesAfterUse(tool: ToolType): boolean {
  return toolEndAction(tool) === 'DEACTIVATE';
}

/** True when the tool should stay active and be ready for another operation. */
export function repeatsAfterUse(tool: ToolType): boolean {
  return toolEndAction(tool) === 'REPEAT';
}

/**
 * Transforms with a "Copy" option that, when on, keeps the tool active so the surveyor
 * can chain more copies (the registry models them as one-shot because that is their
 * behaviour WITHOUT the copy option). When copy mode is on, they repeat instead.
 *
 * These are exactly the transforms whose commit path takes a `copyMode` flag: ROTATE,
 * SCALE, MIRROR, FLIP, INVERT. ARRAY is deliberately NOT here — it has no copy toggle
 * (it always replicates), so its sequencing is not copy-driven.
 */
const COPY_CHAINING_TRANSFORMS: ReadonlySet<ToolType> = new Set<ToolType>([
  'ROTATE', 'SCALE', 'MIRROR', 'FLIP', 'INVERT',
]);

/**
 * The real post-operation decision the canvas should apply, accounting for the one
 * runtime modifier the registry cannot encode: copy mode. A one-shot transform run
 * with its Copy option on chains like COPY does, so it repeats rather than releasing
 * the tool. Everything else is exactly `toolEndAction(tool)`.
 */
export function resolveToolEnd(
  tool: ToolType,
  ctx: { copyMode?: boolean } = {},
): ToolEndAction {
  if (ctx.copyMode && COPY_CHAINING_TRANSFORMS.has(tool)) return 'REPEAT';
  return toolEndAction(tool);
}
