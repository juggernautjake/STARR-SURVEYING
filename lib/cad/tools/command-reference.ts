// lib/cad/tools/command-reference.ts
//
// Starr Forge — the human-readable tool reference, generated from the Tool Spec
// registry (design doc §9, step G — the foundation for tutorials and in-app help).
//
// WHY GENERATE IT
// ---------------
// Jacob asked for "full tutorials on all of the different tools and how they work."
// A hand-written help page for 51 tools goes stale the moment a tool's hotkey, prompt
// or sequencing changes — and the whole point of the Tool Spec registry is that those
// facts now live in exactly one place. So the reference is DERIVED from the registry
// (plus the hotkey registry for the live key): every tool is guaranteed an entry, the
// key shown is the key that actually fires, and the "what you do" steps are the real
// prompts. The plain-language phrasing of the click shape and the sequencing is the
// only prose, and it lives here, mapped once per shape/modality rather than per tool.
//
// This is data: a help panel, a cheat sheet, or a generated tutorial page renders it.
// It touches no runtime behaviour.

import { ALL_TOOL_SPECS, type ToolSpec, type ClickShape, type ToolModality } from './registry';
import type { ToolType } from '../types';
import { findActionById } from '../hotkeys/registry';

export interface CommandReferenceEntry {
  id: ToolType;
  label: string;
  group: ToolSpec['group'];
  /** The key that activates the tool right now (from the hotkey registry), or null if unbound. */
  hotkey: string | null;
  /** One-line "what it does". */
  summary: string;
  /** Ordered prompts the surveyor answers — the real picks, e.g. ["Specify base point", …]. */
  steps: string[];
  /** Plain-English "how you click it". */
  howToUse: string;
  /** Plain-English "what happens after one use" — the sequencing answer. */
  afterUse: string;
}

/** Plain-language phrasing for each click shape. One sentence a surveyor would recognise. */
export const CLICK_SHAPE_HELP: Record<ClickShape, string> = {
  'zero-click': 'Activates immediately — no clicks on the drawing needed.',
  'one-click-place': 'Click once to place it.',
  'two-click-fixed': 'Click two points.',
  'three-click-fixed': 'Click three points.',
  'variable-length': 'Click to add points; finish with a double-click, Enter, or right-click.',
  'drag-capture': 'Press, drag, and release to define it.',
  'pick-then-act': 'Click an object to act on it.',
  'pick-two': 'Click the first object, then the second.',
  'selection-then-basepoint': 'Select the objects first, then click a base point and a destination.',
  'numeric-assisted': 'Click on the drawing, or type exact values in the command bar.',
  'vertex': 'Click a vertex on an existing feature.',
};

/** Plain-language phrasing for each modality — answers "does it stay on or drop?" */
export const MODALITY_HELP: Record<ToolModality, string> = {
  persistent: 'Stays active until you pick another tool.',
  'one-shot': 'Runs once, then returns to Select.',
  repeat: 'Stays active so you can keep going; press Esc or pick another tool to stop.',
  sticky: 'Stays active and remembers its settings for the next one; press Esc to stop.',
};

/** The live key for a tool, formatted for display (e.g. "C O" for a chord), or null. */
export function toolHotkeyLabel(spec: ToolSpec): string | null {
  if (!spec.hotkeyId) return null;
  const action = findActionById(spec.hotkeyId);
  const key = action?.defaultKey?.trim();
  if (!key) return null;
  // A chord like "c o" reads better upper-cased with spaced keys; "ctrl+s" stays as-is.
  return key.includes('+') ? key : key.toUpperCase();
}

/** Build the reference entry for one tool spec. */
export function toReferenceEntry(spec: ToolSpec): CommandReferenceEntry {
  return {
    id: spec.id,
    label: spec.label,
    group: spec.group,
    hotkey: toolHotkeyLabel(spec),
    summary: spec.summary,
    steps: spec.picks.map((p) => p.prompt),
    howToUse: CLICK_SHAPE_HELP[spec.shape],
    afterUse: MODALITY_HELP[spec.modality],
  };
}

/** The whole tool reference, in registry order. Every tool is present by construction. */
export function buildCommandReference(): CommandReferenceEntry[] {
  return ALL_TOOL_SPECS.map(toReferenceEntry);
}

/** The reference grouped by tool group, for a sectioned help panel / cheat sheet. */
export function buildCommandReferenceByGroup(): Record<ToolSpec['group'], CommandReferenceEntry[]> {
  const out = {} as Record<ToolSpec['group'], CommandReferenceEntry[]>;
  for (const entry of buildCommandReference()) {
    (out[entry.group] ??= []).push(entry);
  }
  return out;
}
