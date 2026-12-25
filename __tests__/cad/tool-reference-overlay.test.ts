// __tests__/cad/tool-reference-overlay.test.ts
//
// Source-level wiring contract for the in-app Tool Reference overlay (step G). The
// repo tests CAD UI at the source level rather than rendering it (see the note in
// __tests__/hub/grid-editor-selection.test.tsx about the React+zustand SSR snapshot
// limitation), so this locks the wiring that makes the overlay reachable and correct:
// it's generated from the command reference, it opens on the window event, the action
// exists, the hotkey handler dispatches that event, and CADLayout mounts it. The
// rendered content itself is covered by command-reference.test.ts.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ACTIONS_BY_ID } from '@/lib/cad/hotkeys/registry';

const root = path.join(__dirname, '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

const OVERLAY = read('app/admin/cad/components/ToolReferenceOverlay.tsx');
const USE_HOTKEYS = read('app/admin/cad/hooks/useHotkeys.ts');
const CAD_LAYOUT = read('app/admin/cad/CADLayout.tsx');
const MENU_BAR = read('app/admin/cad/components/MenuBar.tsx');

describe('Tool Reference overlay wiring (step G)', () => {
  it('renders from the generated command reference, not a hand-written list', () => {
    expect(OVERLAY).toMatch(/buildCommandReferenceByGroup/);
    expect(OVERLAY).toMatch(/from '@\/lib\/cad\/tools\/command-reference'/);
  });

  it('opens on the cad:openToolReference event and renders nothing until then', () => {
    expect(OVERLAY).toMatch(/addEventListener\('cad:openToolReference'/);
    expect(OVERLAY).toMatch(/if \(!open\) return null;/);
  });

  it('closes on Escape', () => {
    expect(OVERLAY).toMatch(/e\.key === 'Escape'/);
  });

  it('registers a view.toolReference action', () => {
    expect(DEFAULT_ACTIONS_BY_ID.has('view.toolReference')).toBe(true);
    const action = DEFAULT_ACTIONS_BY_ID.get('view.toolReference')!;
    expect(action.label).toBeTruthy();
    // Unbound by default (opened from the Help menu) — no hotkey conflict. A user can
    // still assign a key to it in Settings; see the Help > Tool Reference menu entry.
    expect(action.defaultKey).toBe('');
  });

  it('the hotkey handler dispatches the open event for that action', () => {
    expect(USE_HOTKEYS).toMatch(/case 'view\.toolReference':/);
    expect(USE_HOTKEYS).toMatch(/new CustomEvent\('cad:openToolReference'\)/);
  });

  it('the Help menu exposes a Tool Reference entry that opens the overlay', () => {
    // Without a discoverable entry point the overlay was unreachable (the action ships
    // unbound). The Help menu item dispatches the same open event the hotkey does.
    expect(MENU_BAR).toMatch(/label: 'Tool Reference…'/);
    const entry = MENU_BAR.slice(MENU_BAR.indexOf("label: 'Tool Reference…'"));
    expect(entry.slice(0, 200)).toMatch(/new CustomEvent\('cad:openToolReference'\)/);
  });

  it('CADLayout mounts the overlay', () => {
    expect(CAD_LAYOUT).toMatch(/import ToolReferenceOverlay from '\.\/components\/ToolReferenceOverlay'/);
    expect(CAD_LAYOUT).toMatch(/<ToolReferenceOverlay \/>/);
  });
});
