// lib/cad/tools/registry.ts — the declarative Tool Spec registry (Forge "step A").
//
// ── WHY THIS EXISTS ─────────────────────────────────────────────────────────────────────────────
//
// A tool's behaviour — how many picks it takes, what each pick means, whether it repeats or drops
// back to SELECT, its cursor, its hotkey, whether it previews — is TODAY spread across three places:
// the click handler in CanvasViewport.tsx, the prompt `switch` in CommandBar.tsx, and the pending
// fields in tool-store.ts. The "C14/C14b" comments in tool-store.ts record real shipped bugs born
// from exactly that scatter ("two symptoms, one missing definition"). `docs/cad-click-order-contract.md`
// wrote the intended behaviour down as PROSE; this file is that contract as DATA, one entry per tool.
//
// It is the single source of truth every consumer should read. As of its introduction it is
// authoritative-by-test (see __tests__/cad/tool-spec-registry.test.ts) and not yet wired into the
// runtime click pipeline — that migration ("step A2") moves CanvasViewport / CommandBar / the Escape
// handler / the cursor resolver onto this registry one consumer at a time, each guarded by the
// existing tool-contract ratchet, and belongs in the dedicated testing phase where it can be verified
// in the running app. See docs/planning/STARR_FORGE_UX_LAYERS_PROFILES_2026-12-24.md §2–3.
//
// ── MODALITY IS THE INTENDED TARGET, NOT A MIRROR OF TODAY ───────────────────────────────────────
//
// `modality` says what the tool SHOULD do when an operation completes. Today it is accidental: all
// DRAW tools repeat, MOVE repeats (via resetToolState preserving activeTool) but ROTATE/SCALE/MIRROR
// are one-shot (setTool('SELECT')), and COPY chains — three behaviours in one family. This registry
// makes it uniform and deliberate (AutoCAD/Civil-3D muscle memory per the click-order contract):
//   • draw / modify / measure / annotate tools  → `repeat`   (place or edit many; Escape exits)
//   • transform tools                            → `one-shot` (consume the selection, return to SELECT)
//       — EXCEPT `COPY`, which is `repeat` (drop multiple copies), the one deliberate exception.
//   • SELECT / PAN                               → `persistent` (never auto-exit)
// Deliberate changes from current runtime when A2 wires this up: MOVE one-shot (was repeat), INVERSE
// repeat (was one-shot). Those are UX changes to validate live, which is why nothing reads `modality`
// yet. A profile (§5 of the design doc) may override modality per tool.

import type { ToolType } from '../types';

/** Coarse grouping for toolbars, menus, tutorials and the command reference. */
export type ToolGroup = 'select' | 'draw' | 'transform' | 'modify' | 'annotate' | 'measure';

/** The click shapes from the click-order contract, now in code. */
export type ClickShape =
  | 'zero-click'               // SELECT, PAN — immediate; drag to box-select / pan
  | 'one-click-place'          // click places the thing
  | 'two-click-fixed'          // click 1 anchors, click 2 commits
  | 'three-click-fixed'        // click 3 commits
  | 'variable-length'          // click to add; Enter / double-click commits
  | 'drag-capture'             // press, drag, release commits
  | 'pick-then-act'            // click the target; acts immediately
  | 'pick-two'                 // click source, then target
  | 'selection-then-basepoint' // selection first, then base point, then destination/angle/factor
  | 'numeric-assisted'         // pick a reference, then click OR type an exact value
  | 'vertex';                  // click the polyline, then the vertex/segment

/** What a completed operation does to the tool. See the header note — this is the TARGET. */
export type ToolModality =
  | 'persistent' // never auto-exits (SELECT, PAN)
  | 'one-shot'   // do it once, return to SELECT
  | 'repeat'     // stay active for the next instance; Escape exits
  | 'sticky';    // repeat, but re-prompt when a key option changes (numeric-assisted)

/** Whether the tool can show live feedback before commit (contract question #4). */
export type PreviewKind = 'live' | 'cursor-ghost' | 'none';

export interface ToolPick {
  /** The command-line prompt for this stage: "Specify start point", etc. */
  readonly prompt: string;
}

export interface ToolSpec {
  readonly id: ToolType;
  readonly group: ToolGroup;
  readonly label: string;
  readonly shape: ClickShape;
  readonly modality: ToolModality;
  /** Ordered picks; empty only for zero-click tools. Variable-length lists [first, subsequent]. */
  readonly picks: readonly ToolPick[];
  readonly preview: PreviewKind;
  /** Links to a BindableAction id in lib/cad/hotkeys/registry.ts, when the tool has a binding. */
  readonly hotkeyId?: string;
  /** One line for tooltips, the command reference and tutorials. */
  readonly summary: string;
}

const p = (prompt: string): ToolPick => ({ prompt });

/**
 * One spec per tool. Typed as Record<ToolType, ToolSpec>, so the compiler refuses to build if a tool
 * is missing or an unknown tool is added — completeness is enforced before any test runs.
 */
export const TOOL_SPECS: Record<ToolType, ToolSpec> = {
  // ── select / navigate ──────────────────────────────────────────────────────────────────────
  SELECT: { id: 'SELECT', group: 'select', label: 'Select', shape: 'zero-click', modality: 'persistent', picks: [], preview: 'none', hotkeyId: 'tool.select', summary: 'Click to select; drag a box to select many.' },
  PAN:    { id: 'PAN', group: 'select', label: 'Pan', shape: 'zero-click', modality: 'persistent', picks: [], preview: 'none', hotkeyId: 'tool.pan', summary: 'Drag to pan the view.' },

  // ── draw ───────────────────────────────────────────────────────────────────────────────────
  DRAW_POINT:           { id: 'DRAW_POINT', group: 'draw', label: 'Point', shape: 'one-click-place', modality: 'repeat', picks: [p('Specify point location')], preview: 'cursor-ghost', hotkeyId: 'tool.point', summary: 'Place a survey point at each click.' },
  DRAW_LINE:            { id: 'DRAW_LINE', group: 'draw', label: 'Line', shape: 'two-click-fixed', modality: 'repeat', picks: [p('Specify start point'), p('Specify end point')], preview: 'live', hotkeyId: 'tool.line', summary: 'Two clicks draw a line; repeats.' },
  DRAW_POLYLINE:        { id: 'DRAW_POLYLINE', group: 'draw', label: 'Polyline', shape: 'variable-length', modality: 'repeat', picks: [p('Specify start point'), p('Specify next point (Enter to finish)')], preview: 'live', hotkeyId: 'tool.polyline', summary: 'Click vertices; Enter or double-click finishes.' },
  DRAW_POLYGON:         { id: 'DRAW_POLYGON', group: 'draw', label: 'Polygon', shape: 'variable-length', modality: 'repeat', picks: [p('Specify first corner'), p('Specify next corner (Enter to close)')], preview: 'live', hotkeyId: 'tool.polygon', summary: 'Click corners; Enter closes the polygon.' },
  DRAW_RECTANGLE:       { id: 'DRAW_RECTANGLE', group: 'draw', label: 'Rectangle', shape: 'two-click-fixed', modality: 'repeat', picks: [p('Specify first corner'), p('Specify opposite corner')], preview: 'live', summary: 'Two opposite corners draw a rectangle.' },
  DRAW_REGULAR_POLYGON: { id: 'DRAW_REGULAR_POLYGON', group: 'draw', label: 'Regular polygon', shape: 'two-click-fixed', modality: 'repeat', picks: [p('Specify center'), p('Specify a vertex (radius)')], preview: 'live', summary: 'Center then radius draws an N-sided polygon.' },
  DRAW_CIRCLE:          { id: 'DRAW_CIRCLE', group: 'draw', label: 'Circle (center)', shape: 'two-click-fixed', modality: 'repeat', picks: [p('Specify center'), p('Specify radius')], preview: 'live', summary: 'Center then radius draws a circle.' },
  DRAW_CIRCLE_EDGE:     { id: 'DRAW_CIRCLE_EDGE', group: 'draw', label: 'Circle (2-point)', shape: 'two-click-fixed', modality: 'repeat', picks: [p('Specify first point on circle'), p('Specify second point (diameter)')], preview: 'live', summary: 'Two points on the circle define the diameter.' },
  DRAW_ELLIPSE:         { id: 'DRAW_ELLIPSE', group: 'draw', label: 'Ellipse (center)', shape: 'three-click-fixed', modality: 'repeat', picks: [p('Specify center'), p('Specify end of major axis'), p('Specify minor-axis distance')], preview: 'live', summary: 'Center, major axis, then minor axis.' },
  DRAW_ELLIPSE_EDGE:    { id: 'DRAW_ELLIPSE_EDGE', group: 'draw', label: 'Ellipse (axis)', shape: 'three-click-fixed', modality: 'repeat', picks: [p('Specify first axis endpoint'), p('Specify other axis endpoint'), p('Specify minor-axis distance')], preview: 'live', summary: 'Axis endpoints then minor-axis distance.' },
  DRAW_ARC:             { id: 'DRAW_ARC', group: 'draw', label: 'Arc', shape: 'three-click-fixed', modality: 'repeat', picks: [p('Specify start point'), p('Specify point on arc'), p('Specify end point')], preview: 'live', hotkeyId: 'tool.arc', summary: 'Three points define the arc.' },
  DRAW_SPLINE_FIT:      { id: 'DRAW_SPLINE_FIT', group: 'draw', label: 'Spline (fit)', shape: 'variable-length', modality: 'repeat', picks: [p('Specify first fit point'), p('Specify next fit point (Enter to finish)')], preview: 'live', hotkeyId: 'tool.spline', summary: 'Click fit points; the curve passes through them.' },
  DRAW_SPLINE_CONTROL:  { id: 'DRAW_SPLINE_CONTROL', group: 'draw', label: 'Spline (control)', shape: 'variable-length', modality: 'repeat', picks: [p('Specify first control point'), p('Specify next control point (Enter to finish)')], preview: 'live', summary: 'Click control points of the curve hull.' },
  DRAW_CURVED_LINE:     { id: 'DRAW_CURVED_LINE', group: 'draw', label: 'Curved line', shape: 'three-click-fixed', modality: 'repeat', picks: [p('Specify start point'), p('Specify through point'), p('Specify end point')], preview: 'live', summary: 'A single curved segment through three points.' },
  DRAW_FREEHAND:        { id: 'DRAW_FREEHAND', group: 'draw', label: 'Freehand', shape: 'drag-capture', modality: 'repeat', picks: [p('Press and drag to draw; release to finish')], preview: 'live', summary: 'Press-drag-release records a freehand polyline.' },

  // ── annotate ───────────────────────────────────────────────────────────────────────────────
  DRAW_TEXT:  { id: 'DRAW_TEXT', group: 'annotate', label: 'Text', shape: 'one-click-place', modality: 'repeat', picks: [p('Specify text location')], preview: 'none', hotkeyId: 'tool.text', summary: 'Click to place a text label (opens an editor).' },
  DRAW_IMAGE: { id: 'DRAW_IMAGE', group: 'annotate', label: 'Image', shape: 'one-click-place', modality: 'one-shot', picks: [p('Specify image location')], preview: 'none', summary: 'Click to place a raster image (opens a dialog).' },
  DIM:        { id: 'DIM', group: 'annotate', label: 'Bearing/Distance dim', shape: 'two-click-fixed', modality: 'repeat', picks: [p('Specify first point'), p('Specify second point')], preview: 'live', hotkeyId: 'tool.dim', summary: 'Two points place a bearing/distance dimension.' },

  // ── transform (one-shot, except COPY) ────────────────────────────────────────────────────────
  MOVE:   { id: 'MOVE', group: 'transform', label: 'Move', shape: 'selection-then-basepoint', modality: 'one-shot', picks: [p('Specify base point'), p('Specify destination')], preview: 'live', hotkeyId: 'tool.move', summary: 'Move the selection from a base point to a destination.' },
  COPY:   { id: 'COPY', group: 'transform', label: 'Copy', shape: 'selection-then-basepoint', modality: 'repeat', picks: [p('Specify base point'), p('Specify destination (repeats for more copies)')], preview: 'live', hotkeyId: 'tool.copyTool', summary: 'Copy the selection; keeps placing until Escape.' },
  ROTATE: { id: 'ROTATE', group: 'transform', label: 'Rotate', shape: 'selection-then-basepoint', modality: 'one-shot', picks: [p('Specify center of rotation'), p('Specify rotation angle')], preview: 'live', hotkeyId: 'tool.rotate', summary: 'Rotate the selection about a center.' },
  MIRROR: { id: 'MIRROR', group: 'transform', label: 'Mirror', shape: 'selection-then-basepoint', modality: 'one-shot', picks: [p('Specify first point of mirror line'), p('Specify second point of mirror line')], preview: 'live', hotkeyId: 'tool.mirror', summary: 'Mirror the selection across a line.' },
  FLIP:   { id: 'FLIP', group: 'transform', label: 'Flip', shape: 'pick-then-act', modality: 'one-shot', picks: [p('Click to flip the selection (H / V / D1 / D2)')], preview: 'live', hotkeyId: 'tool.flip', summary: 'Reflect the selection through its centroid.' },
  INVERT: { id: 'INVERT', group: 'transform', label: 'Invert', shape: 'one-click-place', modality: 'one-shot', picks: [p('Specify center to invert through')], preview: 'live', hotkeyId: 'tool.invert', summary: 'Point-invert (180°) the selection through a center.' },
  SCALE:  { id: 'SCALE', group: 'transform', label: 'Scale', shape: 'selection-then-basepoint', modality: 'one-shot', picks: [p('Specify base point'), p('Specify scale factor or reference length')], preview: 'live', hotkeyId: 'tool.scale', summary: 'Scale the selection about a base point.' },
  ARRAY:  { id: 'ARRAY', group: 'transform', label: 'Array', shape: 'selection-then-basepoint', modality: 'one-shot', picks: [p('Set rows/cols or polar center'), p('Confirm the array')], preview: 'live', hotkeyId: 'tool.array', summary: 'Replicate the selection in a grid or polar fan.' },

  // ── modify (repeat) ──────────────────────────────────────────────────────────────────────────
  SPLIT:            { id: 'SPLIT', group: 'modify', label: 'Split', shape: 'pick-then-act', modality: 'repeat', picks: [p('Click the point to split at')], preview: 'none', hotkeyId: 'tool.split', summary: 'Break a line/polyline/polygon at the click.' },
  TRIM:             { id: 'TRIM', group: 'modify', label: 'Trim', shape: 'pick-then-act', modality: 'repeat', picks: [p('Click the section to trim away')], preview: 'none', hotkeyId: 'tool.trim', summary: 'Remove the section between crossings.' },
  EXTEND:           { id: 'EXTEND', group: 'modify', label: 'Extend', shape: 'pick-then-act', modality: 'repeat', picks: [p('Click near the end to extend')], preview: 'none', hotkeyId: 'tool.extend', summary: 'Lengthen the end nearest the cursor to the next edge.' },
  JOIN:             { id: 'JOIN', group: 'modify', label: 'Join', shape: 'pick-two', modality: 'repeat', picks: [p('Click the first feature'), p('Click the feature to join to it')], preview: 'none', hotkeyId: 'tool.join', summary: 'Merge lines/polylines into one polyline.' },
  FILLET:           { id: 'FILLET', group: 'modify', label: 'Fillet', shape: 'pick-two', modality: 'repeat', picks: [p('Click the first line'), p('Click the second line')], preview: 'live', hotkeyId: 'tool.fillet', summary: 'Round the corner between two lines by the fillet radius.' },
  CHAMFER:          { id: 'CHAMFER', group: 'modify', label: 'Chamfer', shape: 'pick-two', modality: 'repeat', picks: [p('Click the first line'), p('Click the second line')], preview: 'live', hotkeyId: 'tool.chamfer', summary: 'Bevel the corner between two lines with a straight line.' },
  CURB_RETURN:      { id: 'CURB_RETURN', group: 'modify', label: 'Curb return', shape: 'three-click-fixed', modality: 'repeat', picks: [p('Click the first curb line'), p('Click the second curb line'), p('Confirm the return radius')], preview: 'live', summary: 'Build a radius return between two curb lines.' },
  DIVIDE:           { id: 'DIVIDE', group: 'modify', label: 'Divide', shape: 'pick-then-act', modality: 'repeat', picks: [p('Click the feature to divide')], preview: 'none', hotkeyId: 'tool.divide', summary: 'Drop points at equal intervals along a feature.' },
  EXPLODE:          { id: 'EXPLODE', group: 'modify', label: 'Explode', shape: 'pick-then-act', modality: 'repeat', picks: [p('Click the polyline/polygon to explode')], preview: 'none', hotkeyId: 'tool.explode', summary: 'Burst a polyline/polygon into individual lines.' },
  REVERSE:          { id: 'REVERSE', group: 'modify', label: 'Reverse', shape: 'pick-then-act', modality: 'repeat', picks: [p('Click the feature to reverse')], preview: 'none', hotkeyId: 'tool.reverse', summary: 'Flip the direction of a line/polyline/polygon.' },
  MATCH_PROPERTIES: { id: 'MATCH_PROPERTIES', group: 'modify', label: 'Match properties', shape: 'pick-two', modality: 'repeat', picks: [p('Click the source feature'), p('Click features to paint (stays active until Escape)')], preview: 'none', hotkeyId: 'tool.matchProps', summary: 'Copy style + layer from one feature onto others.' },
  POINT_AT_DISTANCE:{ id: 'POINT_AT_DISTANCE', group: 'modify', label: 'Point at distance', shape: 'numeric-assisted', modality: 'sticky', picks: [p('Click the reference feature'), p('Click or type the distance')], preview: 'live', hotkeyId: 'tool.pointAtDist', summary: 'Drop a point at an exact distance along a feature.' },
  PERPENDICULAR:    { id: 'PERPENDICULAR', group: 'modify', label: 'Perpendicular', shape: 'numeric-assisted', modality: 'sticky', picks: [p('Click the start point'), p('Click the target line, or type a length')], preview: 'live', hotkeyId: 'tool.perpendicular', summary: 'Drop a perpendicular from a point to a line.' },
  OFFSET:           { id: 'OFFSET', group: 'modify', label: 'Offset', shape: 'numeric-assisted', modality: 'sticky', picks: [p('Click the source feature'), p('Click a side, or type the offset distance')], preview: 'live', hotkeyId: 'tool.offset', summary: 'Create parallel geometry at an offset distance.' },
  SMOOTH_POLYLINE:  { id: 'SMOOTH_POLYLINE', group: 'modify', label: 'Smooth', shape: 'pick-then-act', modality: 'repeat', picks: [p('Click the polyline to smooth')], preview: 'none', hotkeyId: 'tool.smooth', summary: 'Convert a polyline/polygon to a smooth spline.' },
  SIMPLIFY_POLYLINE:{ id: 'SIMPLIFY_POLYLINE', group: 'modify', label: 'Simplify', shape: 'pick-then-act', modality: 'repeat', picks: [p('Click the polyline to simplify')], preview: 'none', hotkeyId: 'tool.simplify', summary: 'Drop redundant vertices within a tolerance.' },
  INSERT_VERTEX:    { id: 'INSERT_VERTEX', group: 'modify', label: 'Insert vertex', shape: 'vertex', modality: 'repeat', picks: [p('Click the polyline edge'), p('Click where to insert the vertex')], preview: 'live', hotkeyId: 'tool.insertVertex', summary: 'Add a vertex on a polyline/polygon edge.' },
  REMOVE_VERTEX:    { id: 'REMOVE_VERTEX', group: 'modify', label: 'Remove vertex', shape: 'vertex', modality: 'repeat', picks: [p('Click the polyline'), p('Click the vertex to remove')], preview: 'live', hotkeyId: 'tool.removeVertex', summary: 'Delete the nearest vertex of a polyline/polygon.' },
  ERASE:            { id: 'ERASE', group: 'modify', label: 'Erase', shape: 'pick-then-act', modality: 'repeat', picks: [p('Click the feature to erase')], preview: 'none', hotkeyId: 'tool.erase', summary: 'Delete the clicked feature; repeats.' },

  // ── measure / survey math (repeat) ─────────────────────────────────────────────────────────────
  MEASURE_AREA:  { id: 'MEASURE_AREA', group: 'measure', label: 'Measure area', shape: 'variable-length', modality: 'repeat', picks: [p('Click the first corner'), p('Click the next corner (Enter to read area)')], preview: 'live', hotkeyId: 'tool.measureArea', summary: 'Click a boundary to read live perimeter + area.' },
  INVERSE:       { id: 'INVERSE', group: 'measure', label: 'Inverse', shape: 'pick-two', modality: 'repeat', picks: [p('Click the first point'), p('Click the second point')], preview: 'live', hotkeyId: 'tool.inverse', summary: 'Report bearing + distance between two points.' },
  FORWARD_POINT: { id: 'FORWARD_POINT', group: 'measure', label: 'Forward point', shape: 'numeric-assisted', modality: 'sticky', picks: [p('Click the start point'), p('Type the bearing + distance, or click')], preview: 'live', hotkeyId: 'tool.forward', summary: 'Place a point at a bearing + distance from another.' },
  LIST:          { id: 'LIST', group: 'measure', label: 'List', shape: 'pick-then-act', modality: 'repeat', picks: [p('Click a feature to print its details')], preview: 'none', hotkeyId: 'tool.list', summary: 'Print the clicked feature\u2019s details to the command bar.' },
};

/** All tool specs as an array, in declaration order. */
export const ALL_TOOL_SPECS: readonly ToolSpec[] = Object.values(TOOL_SPECS);

/** Look up a tool's spec. */
export function toolSpec(tool: ToolType): ToolSpec {
  return TOOL_SPECS[tool];
}

/** The valid values, exported so tests and UIs don't re-type the unions. */
export const TOOL_GROUPS: readonly ToolGroup[] = ['select', 'draw', 'transform', 'modify', 'annotate', 'measure'];
export const CLICK_SHAPES: readonly ClickShape[] = ['zero-click', 'one-click-place', 'two-click-fixed', 'three-click-fixed', 'variable-length', 'drag-capture', 'pick-then-act', 'pick-two', 'selection-then-basepoint', 'numeric-assisted', 'vertex'];
export const TOOL_MODALITIES: readonly ToolModality[] = ['persistent', 'one-shot', 'repeat', 'sticky'];
