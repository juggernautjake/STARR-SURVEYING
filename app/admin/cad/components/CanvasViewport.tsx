'use client';
// app/admin/cad/components/CanvasViewport.tsx — PixiJS canvas rendering engine

import { useEffect, useRef, useCallback, useState } from 'react';
import { useDynamicCursor } from '../hooks/useDynamicCursor';
import { useTooltipApi } from './TooltipProvider';
import { buildFeatureTooltip } from './featureTooltip';
import SelectionDragChip from './SelectionDragChip';
// cad-desktop-tauri-and-perf Slice P6f — extracted N/E coordinate
// tracker. Keeps cursor moves from reconciling the 14k-line parent.
import CanvasCoordsPill from './CanvasCoordsPill';
import BlankCanvasNotice from './BlankCanvasNotice';
import IsolateBadge from './IsolateBadge';
import {
  useDrawingStore,
  useSelectionStore,
  useToolStore,
  hasPendingPick,
  useViewportStore,
  useUndoStore,
  useUIStore,
  useAIStore,
  useTransferStore,
  usePointStore,
  useAnnotationStore,
  useInverseStore,
  useCodeStyleStore,
  makeAddFeatureEntry,
  makeRemoveFeatureEntry,
  makeBatchEntry,
} from '@/lib/cad/store';
// Slice 229 — AreaAnnotation type for the new render path.
import type { AreaAnnotation } from '@/lib/cad/labels/annotation-types';
// Slice 231 — Re-center / Change-format actions in the area-label
// right-click menu need the same centroid picker + text builder the
// PropertyPanel placement path uses, so the menu stays consistent
// with the initial placement.
import { pickFeatureCentroid, buildAreaText } from '@/lib/cad/labels/area-label';
import { buildLineworkFeatures } from '@/lib/cad/import/linework-features';
import { findSnapPoint } from '@/lib/cad/geometry/snap';
import { drawTransformedFeaturePreview } from '@/lib/cad/render/ghost-preview';
import { drawDashedScreenLine } from '@/lib/cad/render/dashed-line';
// Extracted from this file. They duplicate the geometry inside `filletTwoLines`/`chamferTwoLines`,
// which cannot be called for a preview because calling them performs the edit — so a differential
// test now pins the two to the same answers AND the same refusals. See the module header.
import { computeFilletPreview, computeChamferPreview } from '@/lib/cad/geometry/corner-preview';
import {
  buildFeatureIndex,
  cullFeaturesToViewport,
  cullFeaturesWithIndex,
  expandBBox,
  lodSimplificationThreshold,
  shouldRenderLabels,
  shouldUseLOD,
  simplifyPolyline,
  type BoundingBox as LodBoundingBox,
} from '@/lib/cad/geometry/lod';
// cad-desktop-tauri-and-perf Slice P2 — viewport-cull result cache
// memoizes `cullFeaturesWithIndex` on (camera AABB + index identity).
// A no-move re-render skips the spatial query entirely.
import {
  createViewportCullCache,
  getCachedCull,
  setCachedCull,
} from '@/lib/cad/spatial/viewport-cull-cache';
// cad-desktop-tauri-and-perf Slice N1b — per-phase frame-time
// markers feed the Perf overlay + the Phase-3 go/no-go decision.
import { measureRender } from '@/lib/cad/perf/render-markers';
import { wrapTextToWidth, sheetTextSize } from '@/lib/cad/render/text-layout';
import { emergencySave } from '@/lib/cad/persistence/emergency-save';
import { isReservedDrawLayer } from '@/lib/cad/styles/default-layers';
import { featureBounds, computeBounds, computeFeaturesBounds } from '@/lib/cad/geometry/bounds';
import { boundsContains, boundsOverlap, segmentSegmentIntersection } from '@/lib/cad/geometry/intersection';
import { pointToSegmentDistance, pointInPolygon, closestPointOnSegment } from '@/lib/cad/geometry/point';
import { visibleSegmentRuns } from '@/lib/cad/geometry/segment-visibility';
import {
  unitVector as perpUnitVector,
  offsetDirection as perpOffsetDirection,
  offsetEndpoint as perpOffsetEndpoint,
  projectedLength as perpProjectedLength,
  cursorSide as perpCursorSide,
  directionFromAzimuth as perpDirectionFromAzimuth,
} from '@/lib/cad/geometry/perpendicular-line';
import { translate, rotate, mirror, scale, transformFeature } from '@/lib/cad/geometry/transform';
import {
  imageCenter,
  imageCorners,
  worldToImageLocal,
  imageLocalToWorld,
  setImageRotationAroundCenter,
  normalizeDeg,
} from '@/lib/cad/geometry/image';
import { generateId } from '@/lib/cad/types';
import type { ImageGeometry } from '@/lib/cad/types';
import type { Feature, Point2D, BoundingBox, FeatureType, TextLabel, CircleGeometry, EllipseGeometry, ArcGeometry, SplineGeometry, ToolType } from '@/lib/cad/types';
// Forge tool-sequencing (A2): the registry-declared "what happens after one op".
import { resolveToolEnd } from '@/lib/cad/tools/tool-end';

/**
 * Forge tool-sequencing (A2) — apply the ONE end-of-operation decision.
 *
 * Whether a tool releases back to SELECT after one operation or stays active for the
 * next used to be a literal choice copied into each completion handler, and it had
 * drifted (MOVE repeated, the other transforms did not; the click path and the
 * command-bar path disagreed). The decision now lives as the `modality` field on each
 * Tool Spec (lib/cad/tools/registry.ts); `resolveToolEnd` reads it and layers on the
 * one runtime modifier the table can't hold — copy mode, which keeps a transform
 * active so the surveyor can chain more copies.
 *
 * When the decision is "release," this switches to SELECT. When it is "repeat"/"stay,"
 * it calls the handler's own `repeat` cleanup unchanged — so each tool keeps the exact
 * re-arm it already had (and copy mode, which `setTool` preserves but `resetToolState`
 * drops, is never disturbed on a chaining path).
 */
function applyToolEnd(tool: ToolType, opts: { copyMode?: boolean; repeat: () => void }): void {
  if (resolveToolEnd(tool, { copyMode: opts.copyMode }) === 'DEACTIVATE') {
    useToolStore.getState().setTool('SELECT');
  } else {
    opts.repeat();
  }
}
import { DEFAULT_FEATURE_STYLE, SNAP_INDICATOR_STYLES, SNAP_TYPE_LABELS, MIN_ZOOM, MAX_ZOOM, DEFAULT_DISPLAY_PREFERENCES, DEFAULT_LAYER_DISPLAY_PREFERENCES } from '@/lib/cad/constants';
import { PAPER_DIMENSIONS } from '@/lib/cad/templates/types';
import { useTemplateStore } from '@/lib/cad/store/template-store';
import { STANDARD_NOTES as STANDARD_NOTES_LIB } from '@/lib/cad/templates/standard-notes';
import { formatDistance, formatCoordinates, formatAngle, formatSurveyAngle } from '@/lib/cad/geometry/units';
import { inverseBearingDistance, forwardPoint, formatBearing } from '@/lib/cad/geometry/bearing';
import { computeAreaFromPoints2D } from '@/lib/cad/geometry/area';
// Slice W11 — pure helpers for the new DRAW_FREEHAND tool.
import { chaikinSmooth, decimateByMinSpacing } from '@/lib/cad/geometry/freehand';
import { generateLabelsForFeature } from '@/lib/cad/labels';
import { nameDrawnFeature } from '@/lib/cad/points/point-registry';
import { cadLog } from '@/lib/cad/logger';
import {
  computeSideFromCursor,
  computeDistanceToFeature,
  isOffsetableFeature,
  isSegmentableFeature,
  findClosestSegmentIndex,
  getSegmentEndpoints,
  offsetPolyline,
  offsetArc,
  offsetCircle,
  offsetEllipse,
  offsetSpline,
  scaleArcAroundCenter,
  scaleCircleAroundCenter,
  scaleEllipseAroundCenter,
  scalePolylineAroundCentroid,
  scaleSplineAroundCentroid,
} from '@/lib/cad/geometry/offset';
import { computeCurbReturn } from '@/lib/cad/geometry/curb-return';
import {
  applyInteractiveOffset,
  flipSelectionByDirection,
  invertSelection,
  rotateSelection,
  scaleSelection,
  duplicateSelection,
  arraySelectionRectangular,
  arraySelectionPolar,
  splitFeatureAt,
  trimFeatureAt,
  extendFeatureTo,
  joinSelection,
  filletTwoLines,
  filletPolylineVertex,
  chamferTwoLines,
  chamferPolylineVertex,
  divideFeatureBy,
  explodeFeature,
  reverseFeature,
  matchPropertiesTo,
  pointAtDistanceAlong,
  smoothPolyline,
  simplifyPolylineFeature,
  insertVertexAt,
  removeVertexAt,
} from '@/lib/cad/operations';
import {
  drawCircle as drawCircleCurve,
  drawEllipse as drawEllipseCurve,
  drawArc as drawArcCurve,
  drawSpline as drawSplineCurve,
  pointToCircleDistance,
  pointInCircle,
  pointToEllipseDistance,
  pointInEllipse,
  pointToArcDistance,
  pointToSplineDistance,
  circleGripPoints,
  ellipseGripPoints,
  arcGripPoints,
  splineGripPoints,
  fitPointsToBezier,
} from '@/lib/cad/geometry/curve-render';
import {
  bezierToFitPoints,
  getSplineHandles,
  insertInflectionPoint,
  findClosestSplineParam,
  arcFrom3Points,
  type GraphicsLike,
} from '@/lib/cad/geometry/curve-render';
import { simplifyPolyline as simplifyPolylineFn } from '@/lib/cad/geometry/simplify';
import { splineNodeIndices, closestPointOnSpline } from '@/lib/cad/geometry/spline-edit';
import { renderLineWithType } from '@/lib/cad/styles/linetype-renderer';
// cad-trv-fidelity Slice 7 — render assigned point symbols (monument /
// utility / vegetation glyphs) on POINT features.
import { findSymbol } from '@/lib/cad/styles/symbol-library';
import { renderSymbol } from '@/lib/cad/styles/symbol-renderer';
import { resolveLineTypeWithFallback } from '@/lib/cad/styles/linetype-library';
import { resolveFeatureCodeStyle } from '@/lib/cad/styles/code-style-resolve';
import type { CodeStyleOverrides } from '@/lib/cad/styles/code-style-resolve';
import {
  resolveTextLabelStyle,
  effectiveWidthFactor,
  effectiveObliqueRadians,
  getTextStyle,
  resolveTextFeatureStyle,
} from '@/lib/cad/styles/text-style-library';
import TextStylePicker from './TextStylePicker';
// Slice 236 — fill-pattern generators for the textured-polygon render path.
import { generateFillPattern, patternLineWeight, type FillPatternConfig } from '@/lib/cad/styles/fill-patterns';
// cad-fill-stacking Slice 6b — multi-layer infill stack resolver.
import { resolveVisibleFillLayers } from '@/lib/cad/styles/fill-stack';
import { useKeyboard } from '../hooks/useKeyboard';
import { ImageRotationField } from './ImageRotationField';
import FeatureContextMenu from './FeatureContextMenu';
import PickModeContextMenu from './PickModeContextMenu';
import InteractiveOpPanel from './InteractiveOpPanel';
import OnLineOffsetPanel from './OnLineOffsetPanel';
import OffsetPanel from './OffsetPanel';
import ImageInsertDialog from './ImageInsertDialog';
import TitleBlockEditorModal from './TitleBlockEditorModal';
import ScaleBarEditorModal from './ScaleBarEditorModal';
import CertificationEditor from './CertificationEditor';
import StandardNotesEditor from './StandardNotesEditor';
import ColorSwatchInput from './ColorSwatchInput';
import { TB_ELEM_SCALE_MIN, TB_ELEM_SCALE_MAX } from './TitleBlockEditorModal';
import type { ProjectImage } from '@/lib/cad/types';

// ─────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────
const HIT_TOLERANCE_PX = 5;
// cad-trv-fidelity — infill "fineness". The fill pattern is constant in
// WORLD units (scales with zoom); this divides the world spacing + dot
// size + line weight uniformly so the pattern reads FINER (closer to the
// Traverse PC plat) without changing its zoom-independence. Higher =
// smaller/denser. Per-feature density/scale sliders still tune on top.
const PATTERN_WORLD_DETAIL = 3;
// cad-trv-fidelity — global infill density × size tuning, applied on top
// of the per-feature density/scale. DENSITY_MULT doubles how many
// elements pack into a given area (tighter spacing); SIZE_MULT shrinks
// each element (dot radius / line weight) slightly. Decoupled so density
// can rise without enlarging the elements.
const PATTERN_DENSITY_MULT = 2;
const PATTERN_SIZE_MULT = 0.85;
const DEFAULT_GRIP_SIZE = 8; // half-size of grip square in pixels (fallback)
// Image rotation handle: how far (screen px) the circular grip floats
// off the top edge, and the sentinel vertex index that marks it.
const IMAGE_ROTATE_HANDLE_PX = 28;
const IMAGE_ROTATE_GRIP = -2;
// Selection-rotate grab-node: an image-style rotate grip drawn off the top
// of the selection bounding box when the ROTATE tool is active, so any
// feature type rotates "like an image" (box + node + ghost preview).
const SELECTION_ROTATE_HANDLE_PX = 30;
const MAX_GRID_ITERATIONS = 500; // max grid lines per axis to prevent performance issues
// Minimum meaningful segment length in world units before zoom scaling.
// Prevents duplicate zero-length segments on double-click.
const MIN_SEGMENT_LENGTH_BASE = 0.001;

// Inline title-block field editor overlay dimensions
const TB_EDITOR_MIN_WIDTH = 160;         // minimum pixel width of the editor input
const TB_EDITOR_RIGHT_MARGIN = 260;      // minimum pixels from viewport right edge

// Grey background color rendered outside the paper boundary
const CANVAS_SURROUND_COLOR = 0x808080;

// Paper size map (inches): name → [width, height] in portrait
const PAPER_SIZE_MAP: Record<string, [number, number]> = {
  LETTER: [8.5, 11],
  TABLOID: [11, 17],
  ARCH_C: [18, 24],
  ARCH_D: [24, 36],
  ARCH_E: [36, 48],
};

// Grid scale multipliers — find smallest that puts lines >= MIN_PX_GRID apart
const GRID_SCALE_MULTIPLIERS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500];

const SNAP_LABEL: Record<string, string> = {
  ENDPOINT: 'Endpoint',
  MIDPOINT: 'Midpoint',
  INTERSECTION: 'Intersection',
  NEAREST: 'Nearest',
  CENTER: 'Center',
  PERPENDICULAR: 'Perpendicular',
  GRID: 'Grid',
};

// Context menu state
interface ContextMenuState {
  x: number;
  y: number;
  worldX: number;
  worldY: number;
  featureId: string | null;
}

// Drawing-mode mini-menu (right-click during DRAW_POLYGON)
interface DrawingMenuState {
  x: number;
  y: number;
  canClose: boolean; // true when >= 3 points collected
}

// ── Tool-specific CSS cursors ─────────────────────────────────────────────────
// Custom SVG cursors for professional feel
const SVG_CURSOR_CROSSHAIR = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cline x1='12' y1='0' x2='12' y2='10' stroke='%23fff' stroke-width='1.5'/%3E%3Cline x1='12' y1='14' x2='12' y2='24' stroke='%23fff' stroke-width='1.5'/%3E%3Cline x1='0' y1='12' x2='10' y2='12' stroke='%23fff' stroke-width='1.5'/%3E%3Cline x1='14' y1='12' x2='24' y2='12' stroke='%23fff' stroke-width='1.5'/%3E%3Ccircle cx='12' cy='12' r='2' fill='none' stroke='%23fff' stroke-width='1'/%3E%3Cline x1='12' y1='1' x2='12' y2='10' stroke='%23000' stroke-width='0.5'/%3E%3Cline x1='12' y1='14' x2='12' y2='23' stroke='%23000' stroke-width='0.5'/%3E%3Cline x1='1' y1='12' x2='10' y2='12' stroke='%23000' stroke-width='0.5'/%3E%3Cline x1='14' y1='12' x2='23' y2='12' stroke='%23000' stroke-width='0.5'/%3E%3C/svg%3E") 12 12, crosshair`;
// Erase cursor: yellow outline = idle (nothing under cursor), red outline = hovering over erasable element
const SVG_CURSOR_ERASE_IDLE = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 20 20'%3E%3Crect x='3' y='3' width='14' height='14' rx='2' fill='%23ffcc00' fill-opacity='0.15' stroke='%23ddaa00' stroke-width='1.5'/%3E%3Cline x1='6' y1='6' x2='14' y2='14' stroke='%23ddaa00' stroke-width='1.5'/%3E%3Cline x1='14' y1='6' x2='6' y2='14' stroke='%23ddaa00' stroke-width='1.5'/%3E%3C/svg%3E") 10 10, crosshair`;
const SVG_CURSOR_ERASE_ACTIVE = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 20 20'%3E%3Crect x='3' y='3' width='14' height='14' rx='2' fill='%23ff4444' fill-opacity='0.3' stroke='%23ff4444' stroke-width='1.5'/%3E%3Cline x1='6' y1='6' x2='14' y2='14' stroke='white' stroke-width='2'/%3E%3Cline x1='14' y1='6' x2='6' y2='14' stroke='white' stroke-width='2'/%3E%3C/svg%3E") 10 10, crosshair`;
const SVG_CURSOR_ROTATE = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cpath d='M12 3a9 9 0 0 1 8.5 6' fill='none' stroke='white' stroke-width='2' stroke-linecap='round'/%3E%3Cpath d='M17 3l3.5 6-6 0' fill='none' stroke='white' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3Cpath d='M12 3a9 9 0 0 1 8.5 6' fill='none' stroke='%23000' stroke-width='0.5'/%3E%3C/svg%3E") 12 12, alias`;

const SVG_CURSOR_OFFSET = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cpath d='M4 12 h16' fill='none' stroke='white' stroke-width='1.5' stroke-dasharray='3 2'/%3E%3Cpath d='M4 7 h16' fill='none' stroke='white' stroke-width='1.5'/%3E%3Cpath d='M4 17 h16' fill='none' stroke='white' stroke-width='1.5'/%3E%3Ccircle cx='12' cy='12' r='2' fill='white'/%3E%3C/svg%3E") 12 12, crosshair`;

const TOOL_CURSORS: Partial<Record<string, string>> = {
  SELECT: 'default',
  PAN: 'grab',
  DRAW_POINT: SVG_CURSOR_CROSSHAIR,
  DRAW_LINE: SVG_CURSOR_CROSSHAIR,
  DRAW_POLYLINE: SVG_CURSOR_CROSSHAIR,
  DRAW_POLYGON: SVG_CURSOR_CROSSHAIR,
  DRAW_RECTANGLE: SVG_CURSOR_CROSSHAIR,
  DRAW_REGULAR_POLYGON: SVG_CURSOR_CROSSHAIR,
  DRAW_CIRCLE: SVG_CURSOR_CROSSHAIR,
  DRAW_CIRCLE_EDGE: SVG_CURSOR_CROSSHAIR,
  DRAW_ELLIPSE: SVG_CURSOR_CROSSHAIR,
  DRAW_ELLIPSE_EDGE: SVG_CURSOR_CROSSHAIR,
  DRAW_CURVED_LINE: SVG_CURSOR_CROSSHAIR,
  DRAW_SPLINE_FIT: SVG_CURSOR_CROSSHAIR,
  DRAW_SPLINE_CONTROL: SVG_CURSOR_CROSSHAIR,
  DRAW_TEXT: SVG_CURSOR_CROSSHAIR,
  DRAW_IMAGE: SVG_CURSOR_CROSSHAIR,
  MOVE: 'move',
  COPY: 'copy',
  ROTATE: SVG_CURSOR_ROTATE,
  MIRROR: 'col-resize',
  SCALE: 'nwse-resize',
  ERASE: SVG_CURSOR_ERASE_IDLE,
  OFFSET: SVG_CURSOR_OFFSET,
};

const MIN_LABEL_FONT_SIZE_PX = 4;
// §13 — labels scale with zoom × drawingScale; without an upper bound they
// balloon when zoomed in and clutter the drawing. Cap the on-screen size.
const MAX_LABEL_FONT_SIZE_PX = 26;
// Hover treatment for a feature's labels — when the cursor is over a point (or
// any feature), its name / code / description / elevation labels go BOLD in a
// dark accent colour and get a translucent highlight pill behind them, so it's
// obvious which labels belong to the thing under the cursor.
const HOVER_LABEL_TEXT_COLOR = '#1d4ed8'; // blue-700, reads on white + the pill
const HOVER_LABEL_PILL_COLOR = '#bfdbfe'; // blue-200
const HOVER_LABEL_PILL_ALPHA = 0.8;
const HOVER_LABEL_PILL_PADDING = 2;
// §13 — feature strokes are drawn in screen px from `lineWeight`; thin
// weights (e.g. 0.75) render as near-invisible hairlines. Floor the
// on-screen stroke so lines stay legible (never caps bold weights).
const MIN_FEATURE_LINE_PX = 1.1;

// ─────────────────────────────────────────────
// CanvasViewport Component
// ─────────────────────────────────────────────
interface CanvasViewportProps {
  /** When set, the DRAW_IMAGE tool should pre-select this project image id. */
  pendingPlaceImageId?: string | null;
  /** Called after the pending image id has been consumed (image placed or dialog dismissed). */
  onPlaceImageConsumed?: () => void;
}

/**
 * Resolve a mirror-axis [start, end] from a feature picked
 * under the cursor. Uses the closest segment for any vertex-
 * chain feature, the (start, end) pair for LINE, and falls
 * back to null for non-linear geometry. The returned points
 * define the line direction only — `mirror()` ignores the
 * specific length and just uses the direction vector.
 */
function pickAxisFromFeature(
  feature: import('@/lib/cad/types').Feature,
  cursor: import('@/lib/cad/types').Point2D,
): [import('@/lib/cad/types').Point2D, import('@/lib/cad/types').Point2D] | null {
  const idx = findClosestSegmentIndex(feature, cursor);
  if (idx == null) return null;
  return getSegmentEndpoints(feature, idx);
}

// S19d — `drawDashedScreenLine` moved to lib/cad/render/dashed-line.ts. A dash loop with three
// edge cases (degenerate line, clipped final dash, direction-independent rhythm) and no test,
// because it lived here.

// S19c — `drawTransformedFeaturePreview` moved to lib/cad/render/ghost-preview.ts. It draws the
// ghost of a transform (mirror/move/copy/rotate/scale) across nine geometry types and was
// untested, because it sat in this file. It also read the viewport store directly; the extracted
// form takes `zoom` like every other helper in lib/cad/geometry/curve-render.ts.

// Slice 226 — pure hit-test for the title-block + paper-furniture
// element bounds. Extracted so the test suite can lock the priority
// ordering (officialSealLabel above signature, etc.) without
// mounting Pixi. Returns the element under the screen point, or null.
// S19b — moved to lib/cad/sheet/title-block-hit-test.ts. Imported for this file's own use, and
// re-exported because a test imported it FROM here, which pulled Pixi and the whole editor into the
// module graph to check rectangle maths. The re-export keeps that importer working while it moves.
import { hitTestTBElementPure } from '@/lib/cad/sheet/title-block-hit-test';
import type { TBElementBounds, TBHitTarget } from '@/lib/cad/sheet/title-block-hit-test';
// C38 — the AI proposal ghost's shape vocabulary, shared with the builder in lib/cad/ai/preview.ts.
import type { PreviewShape } from '@/lib/cad/ai/preview';
export { hitTestTBElementPure, TB_HIT_PRIORITY } from '@/lib/cad/sheet/title-block-hit-test';
export type { TBElementBounds, TBHitTarget, TBRect } from '@/lib/cad/sheet/title-block-hit-test';


export default function CanvasViewport({ pendingPlaceImageId, onPlaceImageConsumed }: CanvasViewportProps = {}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Phase 8 §4 — apply the resolved cursor to the canvas
  // element on every store change relevant to the resolver.
  useDynamicCursor(canvasRef);
  // Phase 8 §6 — feature-hover tooltip bridge. The tooltip
  // API lives on a context provider mounted at the editor
  // root; we read it once and cache in a ref so the
  // pointermove hot path doesn't re-subscribe every render.
  const tooltipApi = useTooltipApi();
  const tooltipApiRef = useRef(tooltipApi);
  tooltipApiRef.current = tooltipApi;
  const lastHoverFeatureRef = useRef<string | null>(null);
  const pixiRef = useRef<{
    app: import('pixi.js').Application;
    paperLayer: import('pixi.js').Container;
    /** Container that rotates with drawingRotationDeg — wraps grid, features, labels, selection, snap, preview */
    drawingRotContainer: import('pixi.js').Container;
    gridLayer: import('pixi.js').Container;
    featureLayer: import('pixi.js').Container;
    /** Slice 233 — sits between featureLayer and labelLayer so the
     *  opt-in label background rect always draws under its own text. */
    labelBackgroundLayer: import('pixi.js').Container;
    labelLayer: import('pixi.js').Container;
    selectionLayer: import('pixi.js').Container;
    snapLayer: import('pixi.js').Container;
    toolPreviewLayer: import('pixi.js').Container;
    /** Sits above drawingRotContainer — title block does NOT rotate with the drawing */
    titleBlockLayer: import('pixi.js').Container;
    titleBlockGraphics: import('pixi.js').Graphics;
    /** Per-element containers that carry rotation and scale for each TB element. */
    tbTitleBlockContainer: import('pixi.js').Container;
    tbScaleBarContainer: import('pixi.js').Container;
    tbSignatureContainer: import('pixi.js').Container;
    tbNorthArrowContainer: import('pixi.js').Container;
    /** Slice 24: Border / Legend / Certification / Notes — paper furniture
     *  that respects the Print dialog's element toggles. Border lives in its
     *  own Graphics on paperLayer; the others are full title-block-style
     *  sub-containers above the drawing. */
    paperBorderGraphics: import('pixi.js').Graphics;
    tbLegendContainer: import('pixi.js').Container;
    tbLegendGraphics: import('pixi.js').Graphics;
    tbCertificationContainer: import('pixi.js').Container;
    tbCertificationGraphics: import('pixi.js').Graphics;
    tbNotesContainer: import('pixi.js').Container;
    tbNotesGraphics: import('pixi.js').Graphics;
    /** Each container's own Graphics object (drawn in local space). */
    tbTitleBlockGraphics: import('pixi.js').Graphics;
    tbScaleBarGraphics: import('pixi.js').Graphics;
    tbSignatureGraphics: import('pixi.js').Graphics;
    tbNorthArrowGraphics: import('pixi.js').Graphics;
    featureGraphics: Map<string, import('pixi.js').Graphics>;
    /** Slice 236 — per-feature texture overlay (dots + hatch lines)
     *  for closed shapes whose style.fillPattern is set. The `mask`
     *  Graphics holds the polygon shape; the `tex` Graphics carries
     *  the dot/line primitives and uses the mask so the texture
     *  stays inside the polygon boundary. */
    featureTextures: Map<string, { tex: import('pixi.js').Graphics; mask: import('pixi.js').Graphics }>;
    labelTexts: Map<string, import('pixi.js').Text>;
    /** Slice 229 — Pixi Text objects for stored AREA_LABEL
     *  annotations, keyed by annotation id. Drawn on labelLayer so
     *  they rotate with the drawing + sit above features. */
    areaLabelTexts: Map<string, import('pixi.js').Text>;
    /** Slice 233 — opt-in background rect Graphics, one per label
     *  that opts in (style.backgroundColor != null OR annotation
     *  backgroundColor != null). Keyed by `label:${labelKey}` for
     *  per-feature TextLabels and `area:${annotationId}` for area
     *  annotations. Drawn on labelBackgroundLayer below the text. */
    labelBackgrounds: Map<string, import('pixi.js').Graphics>;
    /** PixiJS Sprites for IMAGE features, keyed by featureId */
    imageSprites: Map<string, import('pixi.js').Sprite>;
    /** Texture cache keyed by projectImage.id */
    imageTextures: Map<string, import('pixi.js').Texture>;
    /** Single sprite for the firm-logo overlay in the title-
     *  block header. Lazy-created on first render with a logo
     *  set; texture is rebuilt whenever the data-URL changes. */
    tbSealSprite: import('pixi.js').Sprite | null;
    /** Cached data URL the current `tbSealSprite` texture was built from. */
    tbSealTextureKey: string | null;
    tbLogoSprite: import('pixi.js').Sprite | null;
    /** Cached data URL the current `tbLogoSprite` texture was
     *  built from. When the surveyor swaps logos in Settings
     *  this string changes, triggering a texture rebuild. */
    tbLogoTextureKey: string | null;
    paperGraphics: import('pixi.js').Graphics;
    gridGraphics: import('pixi.js').Graphics;
    selectionGraphics: import('pixi.js').Graphics;
    snapGraphics: import('pixi.js').Graphics;
    /** C17 — names the engaged snap beside its glyph. ONE Text, created at init and re-used:
     *  this updates on every mouse move, so building a Text per frame would allocate a texture
     *  per frame — the exact shape of the GC pause C3 measured and removed. */
    snapLabel: import('pixi.js').Text;
    previewGraphics: import('pixi.js').Graphics;
    GraphicsClass: new () => import('pixi.js').Graphics;
    TextClass: new (text: string, style?: import('pixi.js').TextStyle | Partial<import('pixi.js').ITextStyle>) => import('pixi.js').Text;
    TextStyleClass: new (style?: Partial<import('pixi.js').ITextStyle>) => import('pixi.js').TextStyle;
    SpriteClass: new (texture?: import('pixi.js').Texture) => import('pixi.js').Sprite;
    TextureClass: { from: (src: string) => import('pixi.js').Texture };
    ContainerClass: new () => import('pixi.js').Container;
    /** Per-layer PixiJS sub-containers for per-layer rotation. Lazy-created. */
    _layerContainers: Map<string, import('pixi.js').Container>;
  } | null>(null);

  // cad-desktop-tauri-and-perf Slice P6k — last whole-store sub
  // on CanvasViewport. Subscribe to ONLY the narrow render-time
  // doc fields so the component stops reconciling on every
  // feature add / mutation (which fires constantly during AI
  // runs, bulk imports, and interactive draws). Reads that need
  // the latest snapshot at click / rAF time go through
  // `useDrawingStore.getState().X`.
  const codeDisplayMode = useDrawingStore((s) => s.document.settings.codeDisplayMode);
  const displayPreferences = useDrawingStore((s) => s.document.settings.displayPreferences);
  const drawingRotationDeg = useDrawingStore((s) => s.document.settings.drawingRotationDeg ?? 0);
  const layerOrderLen = useDrawingStore((s) => s.document.layerOrder.length);
  // cad-desktop-tauri-and-perf Slice P6j — last whole-store sub.
  // The render-time tool reads (`activeTool` / `perpStartPoint`
  // / `offsetSourceId` — drive the per-tool floating panels +
  // the `useEffect` cursor swap) move to per-field selectors;
  // every other ~140 callback access reads through
  // `useToolStore.getState().X` at call time so we always get
  // the latest snapshot.
  const perpStartPoint = useToolStore((s) => s.state.perpStartPoint);
  const offsetSourceId = useToolStore((s) => s.state.offsetSourceId);
  // cad-desktop-tauri-and-perf Slice P6f — the only render-time
  // viewport read (`cursorWorld`) moved to the extracted
  // `CanvasCoordsPill`. The remaining 16 viewport-store call
  // sites are inside event handlers and the rAF render loop, so
  // they read the latest snapshot via `useViewportStore.getState()`
  // instead of holding a whole-store subscription that woke React
  // on every mousemove.
  //
  // cad-desktop-tauri-and-perf Slice P6g — same treatment for the
  // selection + undo stores. CanvasViewport never renders selection
  // or undo state directly (selection chrome is painted by the rAF
  // loop off `useSelectionStore.getState()` and undo is consumed
  // by the menu bar / keyboard hooks), so the whole-store subs
  // were pure wake-up cost — ~100 callback usages SED-converted to
  // `useXStore.getState().X`.

  // Interaction state (not store state)
  const isPanningRef = useRef(false);
  const isSpaceDownRef = useRef(false);
  const isMiddleMouseRef = useRef(false);
  // Screen position of the last pointer-down, used to tell a click
  // (deselect) from a drag (pan) in the PAN tool.
  const mouseDownPosRef = useRef<{ x: number; y: number } | null>(null);
  // Tracks which document the image texture cache belongs to. When a
  // different drawing is loaded we rebuild image textures from scratch
  // so a stale/failed texture can't render as a "broken" image.
  const imageCacheDocIdRef = useRef<string | null>(null);
  const lastMouseRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const snapResultRef = useRef<ReturnType<typeof findSnapPoint>>(null);
  /** C22 — the surveyor's code-to-style overrides, refreshed once per frame in `renderAll`. */
  const codeStyleOverridesRef = useRef<CodeStyleOverrides>({});
  // INVERSE tool — the base point (and its snapped name, if any) captured on
  // the first click, held until the second click completes the two-point shot.
  const inverseFromRef = useRef<{ point: { x: number; y: number }; pointName: string | null } | null>(null);
  // Slice W10 — MEASURE_AREA snap-to-foot step. 0 = disabled
  // (default). The AreaMeasureHUD's "Snap to foot" toggle
  // dispatches `cad:setAreaSnap` with `{ enabled, stepFt }`;
  // this ref stays in sync via the listener below.
  const areaSnapStepRef = useRef<number>(0);
  // Slice W11 — DRAW_FREEHAND drag state. The pointer-down
  // handler flips `freehandActiveRef.current = true` and pushes
  // the first point into `toolState.drawingPoints`; mouseMove
  // accumulates subsequent points respecting the surveyor's
  // `freehandMinSpacingFt` (in world ft); mouseUp commits the
  // captured stroke as a POLYLINE feature carrying the current
  // drawStyle (optionally chaikin-smoothed first) and clears
  // the ref.
  const freehandActiveRef = useRef<boolean>(false);
  // Phase 8 §11.6 — true while the IntersectDialog has a slot
  // open for canvas-side picking. Next canvas click feeds the
  // hit feature id back to the dialog and gets swallowed.
  const intersectPickingRef = useRef(false);
  // Phase 8 §11.6 Slice 2 / 3 / 4 — current IntersectDialog
  // state for the live ghost preview (dashed extensions,
  // candidate crosshair, circle ghost). null whenever the
  // dialog is closed. Both sources are now discriminated
  // unions to cover LINE×LINE, LINE×CIRCLE, LINE×ARC, CIRCLE×
  // CIRCLE, ARC×ARC, ARC×CIRCLE.
  type PickedPreview =
    | { kind: 'LINE'; featureId: string; start: Point2D; end: Point2D }
    | { kind: 'CIRCLE'; featureId: string; circle: { center: Point2D; radius: number } }
    | { kind: 'ARC'; featureId: string; arc: { center: Point2D; radius: number; startAngle: number; endAngle: number; anticlockwise: boolean } }
    | { kind: 'RAY'; featureId: string; origin: Point2D; bearingDeg: number };
  const intersectPreviewRef = useRef<{
    sourceA: PickedPreview | null;
    sourceB: PickedPreview | null;
    extendA: boolean;
    extendB: boolean;
    candidate: Point2D | null;
    candidates: Point2D[];
    selectedIndex: number;
    withinA: boolean;
    withinB: boolean;
  } | null>(null);
  /** Phase 6 §32 Slice 5 — COPILOT ghost preview state from
   *  the active proposal. CopilotCard publishes via the
   *  `cad:copilotPreview` event; the canvas paints a dashed
   *  outline keyed off `kind`. Cleared when the card closes. */
  /** C38 — a LIST, because a modify proposal ghosts every feature it touches. Single-shape
   *  senders still work: the listener normalises one object into a one-element list. */
  const copilotPreviewRef = useRef<PreviewShape[]>([]);
  const rafRef = useRef<number>(0);
  /** §19.1 — memoized spatial index for the active document.
   *  Stamped with the `features` object reference so a single
   *  Object.is check tells us whether to rebuild. */
  const featureIndexCacheRef = useRef<
    | (ReturnType<typeof buildFeatureIndex> & {
        featuresById: Record<string, Feature>;
        // Layer map identity is part of the key: toggling a layer's
        // visibility rebuilds `document.layers` (not `document.features`),
        // and the index is built from the *visible* feature set, so it
        // must rebuild when visibility changes — otherwise a layer hidden
        // then re-shown stays culled out (its features are absent from a
        // stale index).
        layersById: Record<string, unknown>;
      })
    | null
  >(null);
  // cad-desktop-tauri-and-perf Slice P2 — memoize the cull RESULT
  // keyed by (camera AABB hash + featureIndex identity). The index
  // already does the O(log) spatial query, but this skips even
  // that on a no-move re-render (the typical animation-frame
  // pattern when the user's just hovering).
  const cullCacheRef = useRef(createViewportCullCache<Feature[]>());
  // cad-desktop-tauri-and-perf Slice P3b — per-feature draw-state
  // cache. Records the feature reference, simplification epsilon,
  // and layer color last used to tessellate each Graphics. On the
  // next render, a feature is redrawn ONLY when any of those
  // changed OR its id is in the store's `dirtyFeatureIds`.
  const drawStateRef = useRef<
    Map<
      string,
      {
        feature: Feature;
        epsilon: number;
        layerColor: string;
        pointSize: number;
      }
    >
  >(new Map());
  // Features are tessellated in SCREEN space (drawFeature bakes the camera via
  // w2s) and the feature container has no pan/zoom transform — so any camera
  // move requires re-tessellation. This tracks the camera used at the last
  // renderFeatures pass; when it changes, the P3b redraw-gate forces a redraw of
  // every visible feature. Without this, a continuously-visible point (e.g. the
  // one you're zooming toward) keeps stale screen coords and drifts off-screen as
  // you zoom in — appearing to "disappear".
  const lastFeatureCameraRef = useRef<{ zoom: number; centerX: number; centerY: number; screenWidth: number; screenHeight: number } | null>(null);
  const gripDragRef = useRef<{
    featureId: string;
    vertexIndex: number;
    type: 'POINT' | 'LINE_START' | 'LINE_END' | 'VERTEX' | 'SPLINE_FIT' | 'SPLINE_HANDLE' | 'ROTATE';
  } | null>(null);
  const gripStartRef = useRef<Feature | null>(null);
  // Active interactive image-rotation session (rotate handle drag or the
  // RO tool acting on a single image). Captures the pivot (image center)
  // and the reference angle so the grabbed point follows the cursor
  // without jumping, and the start state for a single undo entry.
  const imageRotateRef = useRef<{
    featureId: string;
    center: Point2D;
    startRotation: number;
    refAngle: number;
    /** true when driven by the RO tool (commit on click) vs. handle drag (commit on mouseup). */
    viaTool: boolean;
    /** Feature snapshot at session start, for the single undo entry. */
    before: Feature;
  } | null>(null);
  const clickHitFeatureRef = useRef(false);
  const hoveredIdRef = useRef<string | null>(null);
  // cad-ux-cleanup-pass Slice 12 — tracks the live box-select drag
  // direction (`WINDOW` | `CROSSING` | null when not dragging). The
  // render loop pushes changes through `cad:boxSelectMode` so the
  // StatusBar can show a "Window (encloses fully)" /
  // "Crossing (intersects)" caption. `boxSelectLastEmittedRef`
  // guards against per-frame thrash.
  const boxSelectModeRef = useRef<'WINDOW' | 'CROSSING' | null>(null);
  const boxSelectLastEmittedRef = useRef<'WINDOW' | 'CROSSING' | null>(null);
  // Hovered label key (featureId:labelId or text:featureId) for blue highlight
  const hoveredLabelKeyRef = useRef<string | null>(null);
  // Hovered title-block overlay element
  // Slice 226 — widened to include the paper-furniture blocks (Cert
  // + Notes) so hover hit-testing reports them too. The existing
  // hover-styled redraws (titleBlock / signatureBlock / scaleBar)
  // gate on the specific value, so the wider type is a no-op for
  // those branches while letting the cursor hint reflect cert/notes.
  const hoveredTBElemRef = useRef<TBHitTarget | null>(null);
  // Screen bounding boxes of each TB element (updated each render frame)
  const tbBoundsRef = useRef<{
    northArrow:       { screenX: number; screenY: number; w: number; h: number } | null;
    titleBlock:       { screenX: number; screenY: number; w: number; h: number } | null;
    scaleBar:         { screenX: number; screenY: number; w: number; h: number } | null;
    signatureBlock:   { screenX: number; screenY: number; w: number; h: number } | null;
    officialSealLabel:{ screenX: number; screenY: number; w: number; h: number } | null;
    // Slice 226 — paper furniture (Cert + Notes) bounds. Captured
    // during renderPaperFurniture so right-click hit-testing can
    // surface a context menu for each block.
    certification:    { screenX: number; screenY: number; w: number; h: number } | null;
    notes:            { screenX: number; screenY: number; w: number; h: number } | null;
  }>({ northArrow: null, titleBlock: null, scaleBar: null, signatureBlock: null, officialSealLabel: null, certification: null, notes: null });
  // Screen bounding boxes of each individually-editable title block field (rebuilt each frame)
  const tbFieldBoundsRef = useRef<Array<{
    key: keyof import('@/lib/cad/types').TitleBlockConfig;
    label: string;
    /** Value pre-filled in the inline editor (may differ from the display text). */
    editValue: string;
    /** Bounds are in the owning container's LOCAL (un-transformed) space. */
    screenX: number; screenY: number; w: number; h: number;
    /** Transform of the owning container so a screen click can be mapped back
     *  into local space (the block is drawn inside a scaled/rotated Pixi
     *  container; without this the band drifts from the visible field once the
     *  block is scaled or rotated). */
    xform?: { cx: number; cy: number; scale: number; rot: number };
  }>>([]);
  // Paper-inch bottom-left position the signature block was last rendered at,
  // used so a drag starts from the exact rendered spot regardless of the
  // block's scale/rotation (prevents it jumping off-page on click-drag).
  const tbSigPaperPosRef = useRef<{ x: number; y: number } | null>(null);
  // Drag state for title-block overlay elements
  const tbDragRef = useRef<{
    // Slice 227 — cert + notes joined the drag pipeline. They use a
    // top-left-anchored y axis (positive screen-down) instead of the
    // bottom-left convention the title-block family uses; the
    // pointer-move math switches sign on the y-delta based on the
    // element name.
    element: 'northArrow' | 'titleBlock' | 'scaleBar' | 'signatureBlock' | 'officialSealLabel' | 'certification' | 'notes';
    startSX: number;
    startSY: number;
    origPosX: number;  // paper-inch pos at drag start (BL for TB family, TL for cert/notes)
    origPosY: number;
    livePosX: number;  // paper-inch pos during drag
    livePosY: number;
  } | null>(null);
  // Element drag-to-move: tracks feature being dragged in SELECT mode
  const dragFeatureRef = useRef<{
    featureIds: string[];
    startWorld: Point2D;
    originals: Map<string, Feature>;
  } | null>(null);
  // Image body-drag: grab an image's interior to move it. `moved` flips true
  // once the cursor passes the click-vs-drag threshold so a plain click stays a
  // select. The ghost sprite is a translucent preview that follows the cursor.
  const imageBodyDragRef = useRef<{
    featureId: string;
    startWorld: Point2D;
    original: Feature;
    moved: boolean;
  } | null>(null);
  const imageGhostSpriteRef = useRef<import('pixi.js').Sprite | null>(null);
  // WebGL context-loss safety net — handlers registered on the canvas so the
  // unmount cleanup (and StrictMode double-mount) can remove them cleanly.
  const ctxHandlersRef = useRef<{
    canvas: HTMLCanvasElement;
    onLost: (e: Event) => void;
    onRestored: (e: Event) => void;
  } | null>(null);
  // Text label drag tracking
  const labelDragRef = useRef<{
    featureId: string;
    labelId: string;
    startWorld: Point2D;
    startOffset: Point2D;
    // §14 — when point labels are GROUPED, sibling point labels (name +
    // code/desc + elevation) move together; captured at grab time.
    siblings?: { labelId: string; startOffset: Point2D }[];
  } | null>(null);
  // Slice 230 — drag-to-move an AREA_LABEL annotation. Mirrors the
  // labelDragRef pipeline: capture world-pos delta on pointer-down,
  // write live position to the annotation store on pointer-move, clear
  // on pointer-up. The Slice 229 render loop redraws the Pixi Text at
  // the new position next frame.
  const areaLabelDragRef = useRef<{
    annotationId: string;
    startWorld: Point2D;
    startPosition: Point2D;
  } | null>(null);
  // Slice 228 — corner-drag resize for the cert + notes paper-furniture
  // blocks. Held in a separate ref from tbDragRef so the user can't
  // accidentally start both a move and a resize from the same click.
  const tbResizeRef = useRef<{
    element: 'certification' | 'notes';
    startSX: number;
    startWidthIn: number;
    liveWidthIn: number;
  } | null>(null);
  // Interactive rotate/scale mode — driven by cursor position
  const interactiveOpRef = useRef<{
    type: 'ROTATE' | 'SCALE';
    pivot: Point2D;
    originals: Map<string, Feature>;
    /** For ROTATE: angle from pivot to cursor when mode was entered (radians) */
    baseAngle: number;
    /** For SCALE: distance from pivot to cursor when mode was entered (world units) */
    baseDist: number;
  } | null>(null);
  // Live screen position of the selection-rotate grab-node (set while the
  // ROTATE tool renders its bounding-box affordance) so mousedown can
  // hit-test it. pivot is the bounding-box center in world coords.
  const rotateHandleRef = useRef<{ sx: number; sy: number; pivot: Point2D } | null>(null);
  // Active grab-node rotate drag: pivot + the start angle from pivot to the
  // grab-node + snapshots, so dragging spins the selection relative to the
  // grabbed node and release commits a single undo entry.
  const rotateGrabRef = useRef<{
    pivot: Point2D;
    startAngle: number;
    originals: Map<string, Feature>;
  } | null>(null);
  // Canvas pan in SELECT mode (click on empty space + drag)
  // "Move Page" mode: drag the white paper sheet to reposition the frame
  // over the data (updates paperOrigin only — geometry never moves).
  const paperMoveModeRef = useRef(false);
  const [paperMoveMode, setPaperMoveMode] = useState(false);
  const paperDragRef = useRef<{ startWx: number; startWy: number; originX: number; originY: number } | null>(null);
  // "Snap point to another point" pick mode (from the right-click menu): the
  // next click chooses the target point; we then either move just this vertex
  // or translate the whole feature so the vertex lands on the target.
  const snapPickRef = useRef<{ featureId: string; vertexIndex: number; moveWhole: boolean; selectionIds: string[] } | null>(null);
  const [snapPickMode, setSnapPickMode] = useState(false);
  const [cursorStyle, setCursorStyle] = useState('crosshair');
  const [snapLabel, setSnapLabel] = useState<{ sx: number; sy: number; text: string } | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [pickCtxMenu, setPickCtxMenu] = useState<{ x: number; y: number; featureId: string | null } | null>(null);
  const [drawingMenu, setDrawingMenu] = useState<DrawingMenuState | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  // HUD: floating operation info panel near cursor
  const [hud, setHud] = useState<{ sx: number; sy: number; lines: string[] } | null>(null);
  // True while the user is actively dragging geometry on the canvas (resize /
  // rotate / move). Floating overlays (the image rotation field) go
  // pointer-events:none while this is set so the cursor crossing them can't
  // steal the drag and cancel the action.
  const [manipulating, setManipulating] = useState(false);
  const [textInputState, setTextInputState] = useState<{ sx: number; sy: number; wx: number; wy: number } | null>(null);
  // Label attribute editor state (double-click on a bearing/distance label)
  const [labelEditState, setLabelEditState] = useState<{ featureId: string; labelId: string; sx: number; sy: number } | null>(null);
  // Inline title-block field editor (single click on a title block data cell)
  const [tbFieldEditState, setTbFieldEditState] = useState<{
    key: keyof import('@/lib/cad/types').TitleBlockConfig;
    label: string;
    value: string;
    screenX: number; screenY: number; w: number; h: number;
  } | null>(null);
  // Title block element right-click context menu
  // Slice 226 — paper furniture (Cert + Notes) joined the menu so the
  // surveyor can hide / edit / reset either block by right-clicking.
  type TBElemType = 'northArrow' | 'titleBlock' | 'scaleBar' | 'signatureBlock' | 'officialSealLabel' | 'certification' | 'notes';
  const [tbContextMenu, setTbContextMenu] = useState<{
    x: number; y: number;
    element: TBElemType;
  } | null>(null);
  // Slice 231 — right-click context menu on a placed area label.
  // Surfaces Hide / Re-center / Change format (SQFT / ACRES / BOTH) /
  // Delete actions. The id is captured so each action can target the
  // exact annotation under the cursor, even if other state changes
  // while the menu is open.
  const [areaLabelContextMenu, setAreaLabelContextMenu] = useState<{
    x: number; y: number;
    annotationId: string;
  } | null>(null);
  // Title block full editor modal
  const [tbEditorOpen, setTbEditorOpen] = useState<{ focusElement?: 'titleBlock' | 'signatureBlock' | 'northArrow' } | null>(null);
  // Scale bar editor modal
  const [scaleBarEditorOpen, setScaleBarEditorOpen] = useState(false);
  // Slice 226 — Cert + Notes editor modals (mounted lazily).
  const [certEditorOpen, setCertEditorOpen] = useState(false);
  const [notesEditorOpen, setNotesEditorOpen] = useState(false);
  // Interactive rotate/scale HUD: drives the InteractiveOpPanel
  const [interactivePanel, setInteractivePanel] = useState<{
    type: 'ROTATE' | 'SCALE';
    currentAngleDeg: number;
    currentFactor: number;
  } | null>(null);

  /** When set, the ImageInsertDialog is open at this world position. */
  const [imageInsertState, setImageInsertState] = useState<{ wx: number; wy: number } | null>(null);
  /** Tracks the pending pre-selected image id from the ImagePanel. */
  const pendingPlaceImageIdRef = useRef<string | null>(pendingPlaceImageId ?? null);

  // Polyline group ID tracking — each new polyline drawing gets a fresh UUID
  const polylineGroupIdRef = useRef<string | null>(null);
  // Track last segment feature ID for dblclick cleanup
  const lastPolylineSegmentIdRef = useRef<string | null>(null);
  // All segment feature IDs created for the in-progress polyline, so their
  // separate per-segment undo entries can be coalesced into one on finish —
  // a single undo then removes the whole polyline (not one segment at a time).
  const polylineSegmentIdsRef = useRef<string[]>([]);
  // Track whether the text input overlay was explicitly cancelled (Escape) to suppress onBlur commit
  const textInputCancelledRef = useRef(false);

  // Keyboard shortcuts
  useKeyboard();

  // Sync pendingPlaceImageId prop into ref
  useEffect(() => {
    pendingPlaceImageIdRef.current = pendingPlaceImageId ?? null;
  }, [pendingPlaceImageId]);

  // Listen for cad:activateTool event dispatched from ImagePanel
  useEffect(() => {
    const handler = (e: Event) => {
      const { tool } = (e as CustomEvent).detail as { tool: string };
      useToolStore.getState().setTool(tool as import('@/lib/cad/types').ToolType);
    };
    window.addEventListener('cad:activateTool', handler);
    return () => window.removeEventListener('cad:activateTool', handler);
  }, []);

  // Persist the INVERSE readout until the surveyor leaves SELECT. The two-point
  // shot ends by switching to SELECT, so the result survives that transition;
  // the NEXT tool change (a fresh inverse, or any other tool) clears it. This
  // is what keeps the Properties-panel readout + on-canvas line pinned instead
  // of vanishing on a timeout.
  useEffect(() => {
    let prevTool = useToolStore.getState().state.activeTool;
    const unsub = useToolStore.subscribe((s) => {
      const tool = s.state.activeTool;
      if (tool !== prevTool) {
        prevTool = tool;
        if (tool !== 'SELECT') useInverseStore.getState().clear();
      }
    });
    return unsub;
  }, []);

  // Slice W10 — AreaMeasureHUD broadcasts the snap-to-foot
  // toggle here. When enabled, MEASURE_AREA clicks round to
  // the nearest grid step (default 1 ft).
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ enabled: boolean; stepFt?: number }>).detail;
      if (!detail) { areaSnapStepRef.current = 0; return; }
      areaSnapStepRef.current = detail.enabled ? (detail.stepFt ?? 1) : 0;
    };
    window.addEventListener('cad:setAreaSnap', handler);
    return () => {
      window.removeEventListener('cad:setAreaSnap', handler);
      areaSnapStepRef.current = 0;
    };
  }, []);

  // Phase 8 §11.6 Slice 1 — IntersectDialog announces when
  // it wants to receive canvas clicks for source picking.
  // We flip a ref so handleMouseDown can swallow + forward
  // the hit feature back via cad:intersectPicked.
  useEffect(() => {
    const handler = (e: Event) => {
      const { active } = (e as CustomEvent<{ active: boolean }>).detail;
      intersectPickingRef.current = !!active;
    };
    window.addEventListener('cad:intersectPicking', handler);
    return () => {
      window.removeEventListener('cad:intersectPicking', handler);
      intersectPickingRef.current = false;
    };
  }, []);

  // Phase 8 §11.6 Slice 2 — live preview state from the
  // IntersectDialog. Detail is `null` whenever the dialog
  // closes / unmounts so we drop the ghost on the very next
  // render frame.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      intersectPreviewRef.current = detail ?? null;
    };
    window.addEventListener('cad:intersectPreview', handler);
    return () => {
      window.removeEventListener('cad:intersectPreview', handler);
      intersectPreviewRef.current = null;
    };
  }, []);

  // Phase 6 §32 Slice 5 — COPILOT proposal ghost. Same pattern
  // as the intersect preview: CopilotCard dispatches when the
  // head proposal changes, the listener stashes the payload,
  // and the next render frame paints a dashed outline.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as PreviewShape | PreviewShape[] | null;
      copilotPreviewRef.current = Array.isArray(detail) ? detail : detail ? [detail] : [];
    };
    window.addEventListener('cad:copilotPreview', handler);
    return () => {
      window.removeEventListener('cad:copilotPreview', handler);
      copilotPreviewRef.current = [];
    };
  }, []);

  // Update cursor when active tool changes
  const activeTool = useToolStore((s) => s.state.activeTool);
  useEffect(() => {
    if (!isPanningRef.current && !isSpaceDownRef.current) {
      setCursorStyle(TOOL_CURSORS[activeTool] ?? 'crosshair');
    }
  }, [activeTool]);

  // Switch the on-canvas point code between numeric ("308") and alpha
  // ("BC01") when the document's codeDisplayMode changes — regenerate the
  // affected POINT labels so the change shows immediately. `codeDisplayMode`
  // is bound at the top of the component via a per-field selector.
  useEffect(() => {
    const dStore = useDrawingStore.getState();
    const doc = dStore.document;
    const prefs = doc.settings.displayPreferences ?? DEFAULT_DISPLAY_PREFERENCES;
    for (const feature of Object.values(doc.features)) {
      if (feature.type !== 'POINT') continue;
      if (!feature.textLabels || feature.textLabels.length === 0) continue;
      const layer = doc.layers[feature.layerId];
      if (!layer) continue;
      dStore.setFeatureTextLabels(feature.id, generateLabelsForFeature(feature, layer, prefs));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeDisplayMode]);

  // Auto-finish curved line when switching tools (including clicking curved line tool again)
  const prevToolRef = useRef(activeTool);
  useEffect(() => {
    const prev = prevToolRef.current;
    prevToolRef.current = activeTool;
    // Finalize an in-progress image rotation if the surveyor leaves the
    // RO tool without a confirming click — commit what they see so the
    // rotation is undoable and the session doesn't leak into the next tool.
    if (prev === 'ROTATE' && activeTool !== 'ROTATE' && imageRotateRef.current?.viaTool) {
      const session = imageRotateRef.current;
      const after = useDrawingStore.getState().getFeature(session.featureId);
      if (after) {
        useUndoStore.getState().pushUndo({
          id: generateId(),
          description: 'Rotate image',
          timestamp: Date.now(),
          operations: [{ type: 'MODIFY_FEATURE', data: { id: session.featureId, before: session.before, after } }],
        });
      }
      imageRotateRef.current = null;
      setHud(null);
    }
    if (prev === 'DRAW_CURVED_LINE' && activeTool !== 'DRAW_CURVED_LINE') {
      // The tool store's setTool already cleared drawingPoints, but we captured
      // the points before the switch via a subscription. Instead, we rely on
      // the store subscription below to handle this.
    }
  }, [activeTool]);

  // Build and commit a fit-point spline from the given fit points. When
  // `isClosed` is true the tangents wrap around so the closing segment
  // (last point → first point) is as smooth as every interior joint — a
  // ring of points reads as a continuous curve (e.g. a square's corners
  // smooth into a circle) instead of an abrupt snap back to the start.
  const finishFitSpline = useCallback((points: Point2D[], isClosed: boolean) => {
    if (points.length < 2) return;
    const controlPoints = fitPointsToBezier(points, isClosed);
    const dStore = useDrawingStore.getState();
    const layerStyle = dStore.getActiveLayerStyle();
    const feature: Feature = {
      id: generateId(),
      type: 'SPLINE',
      geometry: { type: 'SPLINE', spline: { controlPoints, isClosed } },
      layerId: dStore.activeLayerId,
      style: { ...DEFAULT_FEATURE_STYLE, ...layerStyle },
      properties: {},
    };
    dStore.addFeature(withAutoLabels(feature));
    useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
  }, []);

  // Subscribe to tool store to auto-finish curved line before drawingPoints are cleared
  useEffect(() => {
    let prevTool = useToolStore.getState().state.activeTool;
    let prevPoints = useToolStore.getState().state.drawingPoints;
    const unsub = useToolStore.subscribe((state) => {
      const curTool = state.state.activeTool;
      const isFitTool = prevTool === 'DRAW_CURVED_LINE' || prevTool === 'DRAW_SPLINE_FIT';
      const isCtrlTool = prevTool === 'DRAW_SPLINE_CONTROL';
      if (isFitTool && curTool !== prevTool && prevPoints.length >= 2) {
        // Finish the (open) spline with the captured points before they
        // were cleared. Closed splines are committed in the click handler
        // the moment the user clicks back on the first point.
        finishFitSpline(prevPoints, false);
      } else if (isCtrlTool && curTool !== prevTool && prevPoints.length >= 4) {
        const usable = Math.floor((prevPoints.length - 1) / 3) * 3 + 1;
        const controlPoints = prevPoints.slice(0, usable);
        const dStore = useDrawingStore.getState();
        const layerStyle = dStore.getActiveLayerStyle();
        const feature: Feature = {
          id: generateId(),
          type: 'SPLINE',
          geometry: { type: 'SPLINE', spline: { controlPoints, isClosed: false } },
          layerId: dStore.activeLayerId,
          style: { ...DEFAULT_FEATURE_STYLE, ...layerStyle },
          properties: {},
        };
        dStore.addFeature(withAutoLabels(feature));
        useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
      }
      prevTool = curTool;
      prevPoints = state.state.drawingPoints;
    });
    return unsub;
    // finishFitSpline is a stable useCallback; the subscription is set up
    // once on mount intentionally (re-subscribing each render would drop
    // in-flight drawing points).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─────────────────────────────────────────────
  // Initialize PixiJS
  // ─────────────────────────────────────────────
  useEffect(() => {
    if (typeof window === 'undefined' || !canvasRef.current) return;

    let cancelled = false;

    async function init() {
      try {
        const PIXI = await import('pixi.js');
        if (cancelled || !canvasRef.current) return;

        const canvas = canvasRef.current;
        const width = canvas.offsetWidth || 800;
        const height = canvas.offsetHeight || 600;

        const bgColor = parseInt(
          (useDrawingStore.getState().document.settings.backgroundColor ?? '#FFFFFF').replace('#', ''),
          16,
        );

        // Super-sampled resolution: render at 2× the physical pixel density and let the
        // browser downsample.  The downsampling pass acts as free hardware anti-aliasing
        // (SSAA), which makes diagonal lines, arcs, thin strokes, and text visibly
        // smoother without any changes to the coordinate math (CSS-pixel space throughout).
        // Cap at 4× to keep GPU memory usage reasonable on very high-DPI displays.
        const dpr = window.devicePixelRatio || 1;
        const resolution = Math.min(dpr * 2, 4);

        const app = new PIXI.Application({
          view: canvas,
          width,
          height,
          background: bgColor,
          antialias: true,
          resolution,
          autoDensity: true,
        });

        // ── WebGL context-loss safety net ──────────────────────────────
        // The GPU can drop the WebGL context (driver hiccup, memory
        // pressure, OS sleep). By default the browser will NOT try to
        // restore it — the canvas goes permanently blank and the app
        // looks "crashed". Calling preventDefault() on the lost event
        // tells the browser to attempt restoration. On restore we drop
        // the image texture cache so every sprite re-uploads from source
        // on the next frame instead of rendering from a dead GL handle.
        const onLost = (e: Event) => {
          e.preventDefault();
          cadLog.error('CanvasViewport', 'WebGL context lost — attempting recovery');
          // S12 — save before finding out whether restoration works. This is the state the owner
          // describes as the program "getting bugged out": the canvas is blank and the editor looks
          // dead, but the document is still perfectly intact in the store. preventDefault() above
          // asks the browser to restore the context and it usually does — but if it does not, the
          // drawing is stranded in a page the surveyor can only reload. The snapshot costs
          // milliseconds and is the difference between a blink and a lost afternoon.
          void emergencySave('webgl-context-lost');
        };
        const onRestored = () => {
          cadLog.info('CanvasViewport', 'WebGL context restored — rebuilding image textures');
          // Force renderImageFeatures() into its rebuild branch next frame.
          imageCacheDocIdRef.current = null;
        };
        canvas.addEventListener('webglcontextlost', onLost, false);
        canvas.addEventListener('webglcontextrestored', onRestored, false);
        ctxHandlersRef.current = { canvas, onLost, onRestored };

        // paperLayer is NOT rotated — the paper rectangle stays fixed
        const paperLayer = new PIXI.Container();
        // drawingRotContainer holds everything that visually rotates with the drawing
        const drawingRotContainer = new PIXI.Container();
        const gridLayer = new PIXI.Container();
        const featureLayer = new PIXI.Container();
        // Slice 233 — labelBackgroundLayer sits between featureLayer
        // and labelLayer so the opt-in rect always draws under its
        // own label text without z-shuffling per render frame.
        const labelBackgroundLayer = new PIXI.Container();
        const labelLayer = new PIXI.Container();
        const selectionLayer = new PIXI.Container();
        const snapLayer = new PIXI.Container();
        const toolPreviewLayer = new PIXI.Container();
        drawingRotContainer.addChild(gridLayer, featureLayer, labelBackgroundLayer, labelLayer, selectionLayer, snapLayer, toolPreviewLayer);
        // titleBlockLayer is NOT rotated — title block is paper-fixed
        const titleBlockLayer = new PIXI.Container();

        // Per-element sub-containers that hold their own Graphics + Text children.
        // Each container can be independently rotated and scaled.
        const tbTitleBlockContainer = new PIXI.Container();
        const tbScaleBarContainer   = new PIXI.Container();
        const tbSignatureContainer  = new PIXI.Container();
        const tbNorthArrowContainer = new PIXI.Container();
        const tbLegendContainer        = new PIXI.Container();
        const tbCertificationContainer = new PIXI.Container();
        const tbNotesContainer         = new PIXI.Container();
        const tbTitleBlockGraphics  = new PIXI.Graphics();
        const tbScaleBarGraphics    = new PIXI.Graphics();
        const tbSignatureGraphics   = new PIXI.Graphics();
        const tbNorthArrowGraphics  = new PIXI.Graphics();
        const tbLegendGraphics        = new PIXI.Graphics();
        const tbCertificationGraphics = new PIXI.Graphics();
        const tbNotesGraphics         = new PIXI.Graphics();
        tbTitleBlockContainer.addChild(tbTitleBlockGraphics);
        tbScaleBarContainer.addChild(tbScaleBarGraphics);
        tbSignatureContainer.addChild(tbSignatureGraphics);
        tbNorthArrowContainer.addChild(tbNorthArrowGraphics);
        tbLegendContainer.addChild(tbLegendGraphics);
        tbCertificationContainer.addChild(tbCertificationGraphics);
        tbNotesContainer.addChild(tbNotesGraphics);

        app.stage.addChild(paperLayer, drawingRotContainer, titleBlockLayer);

        const paperGraphics = new PIXI.Graphics();
        // Slice 24: border lives in its own Graphics so the Print dialog's
        // Border toggle can hide it for export without dropping the paper fill.
        const paperBorderGraphics = new PIXI.Graphics();
        paperLayer.addChild(paperGraphics, paperBorderGraphics);

        const gridGraphics = new PIXI.Graphics();
        gridLayer.addChild(gridGraphics);

        const selectionGraphics = new PIXI.Graphics();
        selectionLayer.addChild(selectionGraphics);

        const snapGraphics = new PIXI.Graphics();
        snapLayer.addChild(snapGraphics);

        // C17 — the snap-type label. Added AFTER snapGraphics so it draws over the glyph, and
        // starts hidden because nothing is snapped at init.
        const snapLabel = new PIXI.Text('', new PIXI.TextStyle({
          fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
          fontSize: 11,
          fill: 0xffffff,
          // A drop shadow rather than a filled plate: the label has to be readable over both the
          // dark background and whatever geometry it is sitting on, without hiding that geometry.
          dropShadow: true,
          dropShadowColor: 0x000000,
          dropShadowBlur: 4,
          dropShadowDistance: 0,
          dropShadowAlpha: 0.95,
        }));
        snapLabel.visible = false;
        snapLayer.addChild(snapLabel);

        const previewGraphics = new PIXI.Graphics();
        toolPreviewLayer.addChild(previewGraphics);

        // The master titleBlockGraphics (for shared / hover overlay drawing)
        const titleBlockGraphics = new PIXI.Graphics();
        // Order: element containers first (drawn under hover highlights), then shared graphics on top
        titleBlockLayer.addChild(
          tbTitleBlockContainer, tbScaleBarContainer, tbSignatureContainer, tbNorthArrowContainer,
          tbLegendContainer, tbCertificationContainer, tbNotesContainer,
          titleBlockGraphics,
        );

        pixiRef.current = {
          app,
          paperLayer,
          drawingRotContainer,
          gridLayer,
          featureLayer,
          // Slice 233 — labelBackgroundLayer wired into the rotContainer above.
          labelBackgroundLayer,
          labelLayer,
          selectionLayer,
          snapLayer,
          toolPreviewLayer,
          titleBlockLayer,
          titleBlockGraphics,
          tbTitleBlockContainer,
          tbScaleBarContainer,
          tbSignatureContainer,
          tbNorthArrowContainer,
          tbLegendContainer,
          tbLegendGraphics,
          tbCertificationContainer,
          tbCertificationGraphics,
          tbNotesContainer,
          tbNotesGraphics,
          paperBorderGraphics,
          tbTitleBlockGraphics,
          tbScaleBarGraphics,
          tbSignatureGraphics,
          tbNorthArrowGraphics,
          featureGraphics: new Map(),
          // Slice 236 — per-feature texture overlay + mask for fillPattern.
          featureTextures: new Map(),
          labelTexts: new Map(),
          // Slice 229 — Pixi text objects for area-label annotations.
          areaLabelTexts: new Map(),
          // Slice 233 — opt-in label background rect Graphics.
          labelBackgrounds: new Map(),
          imageSprites: new Map(),
          imageTextures: new Map(),
          tbSealSprite: null,
          tbSealTextureKey: null,
          tbLogoSprite: null,
          tbLogoTextureKey: null,
          paperGraphics,
          gridGraphics,
          selectionGraphics,
          snapGraphics,
          snapLabel,
          previewGraphics,
          GraphicsClass: PIXI.Graphics,
          TextClass: PIXI.Text,
          TextStyleClass: PIXI.TextStyle,
          SpriteClass: PIXI.Sprite,
          TextureClass: PIXI.Texture,
          ContainerClass: PIXI.Container,
          _layerContainers: new Map(),
        };

        useViewportStore.getState().setScreenSize(width, height);

        // ── Zoom-to-fit: center the drawing paper in the viewport ──
        // Calculate the paper bounds from settings and zoom to show the entire page
        {
          const docSettings = useDrawingStore.getState().document.settings;
          const { paperSize: ps, paperOrientation: po, drawingScale: ds } = docSettings;
          let [pw, ph] = PAPER_SIZE_MAP[ps ?? 'TABLOID'] ?? [11, 17];
          if (po === 'LANDSCAPE') { [pw, ph] = [ph, pw]; }
          const paperW = pw * (ds ?? 50);
          const paperH = ph * (ds ?? 50);
          const ox = docSettings.paperOrigin?.x ?? 0;
          const oy = docSettings.paperOrigin?.y ?? 0;

          // Paper frame at its world origin — center the view on it.
          const paperBounds: import('@/lib/cad/types').BoundingBox = {
            minX: ox,
            minY: oy,
            maxX: ox + paperW,
            maxY: oy + paperH,
          };
          useViewportStore.getState().zoomToExtents(paperBounds, 0.05);
        }

        cadLog.info('CanvasViewport', 'PixiJS canvas initialised successfully');

        // Start render loop
        function renderLoop() {
          if (!pixiRef.current) return;
          try {
            renderAll();
          } catch (err) {
            cadLog.error('CanvasViewport', 'Render loop error — frame skipped', err);
          }
          rafRef.current = requestAnimationFrame(renderLoop);
        }
        rafRef.current = requestAnimationFrame(renderLoop);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        cadLog.error('CanvasViewport', 'PixiJS initialisation failed', err);
        setInitError(
          msg.includes('WebGL') || msg.includes('context')
            ? 'WebGL is not available in this browser. Try enabling hardware acceleration in browser settings.'
            : `Canvas failed to initialise: ${msg}`,
        );
      }
    }

    init();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafRef.current);
      // Cancel any queued coalesced mouse-move frame so it can't run after
      // teardown (processMouseMove guards on canvasRef, but don't even fire).
      if (mouseMoveRafRef.current !== null) {
        cancelAnimationFrame(mouseMoveRafRef.current);
        mouseMoveRafRef.current = null;
      }
      // Remove the WebGL context-loss listeners from the canvas.
      const handlers = ctxHandlersRef.current;
      if (handlers) {
        handlers.canvas.removeEventListener('webglcontextlost', handlers.onLost, false);
        handlers.canvas.removeEventListener('webglcontextrestored', handlers.onRestored, false);
        ctxHandlersRef.current = null;
      }
      // Tear down the drag ghost if a move was in flight.
      destroyImageGhost();
      const pixi = pixiRef.current;
      if (pixi) {
        // app.destroy(false) leaves our cached sprites/textures alive on the
        // GPU. Explicitly destroy them first — same pattern as the
        // document-switch cleanup — so leaving and re-entering the editor
        // doesn't leak GPU memory each time.
        for (const [, sprite] of pixi.imageSprites) {
          sprite.parent?.removeChild(sprite);
          try { sprite.destroy(); } catch { /* already torn down */ }
        }
        pixi.imageSprites.clear();
        for (const [, tex] of pixi.imageTextures) {
          try { tex.destroy(true); } catch { /* texture may be shared/already gone */ }
        }
        pixi.imageTextures.clear();
        pixi.app.destroy(false);
        pixiRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─────────────────────────────────────────────
  // Resize observer
  // ─────────────────────────────────────────────
  useEffect(() => {
    if (!containerRef.current) return;

    // Suppress the benign "ResizeObserver loop completed with undelivered
    // notifications" browser error so it cannot reach the React error boundary.
    // This message is consistent across Chromium, Firefox, and Safari.
    const suppressResizeObserverError = (e: ErrorEvent) => {
      if (e.message?.includes('ResizeObserver loop')) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    };
    window.addEventListener('error', suppressResizeObserverError);

    let rafId: ReturnType<typeof requestAnimationFrame> | null = null;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || !pixiRef.current) return;
      // Defer the resize to the next animation frame to prevent the synchronous
      // layout-recalculation cycle that triggers the ResizeObserver loop error.
      if (rafId !== null) cancelAnimationFrame(rafId);
      const { width, height } = entry.contentRect;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (!pixiRef.current) return;
        // Re-compute the super-sampled resolution so that moving between monitors
        // (different DPR values) always produces the sharpest possible rendering.
        const newDpr = window.devicePixelRatio || 1;
        const newResolution = Math.min(newDpr * 2, 4);
        if (Math.abs(pixiRef.current.app.renderer.resolution - newResolution) > 0.01) {
          // The renderer exposes `resolution` as a writable property on the concrete
          // class.  We cast to the minimal structural shape instead of importing the
          // full PixiJS Renderer type to avoid a hard coupling to the renderer backend.
          (pixiRef.current.app.renderer as { resolution: number }).resolution = newResolution;
        }
        pixiRef.current.app.renderer.resize(width, height);
        useViewportStore.getState().setScreenSize(width, height);
      });
    });
    ro.observe(containerRef.current);
    return () => {
      ro.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener('error', suppressResizeObserverError);
    };
    // P6f — actions read off `useViewportStore.getState()` inside
    // the effect body, so the effect needs no store dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─────────────────────────────────────────────
  // W→S coordinate transforms (called per frame)
  // ─────────────────────────────────────────────
  function w2s(wx: number, wy: number) {
    return useViewportStore.getState().worldToScreen(wx, wy);
  }
  function s2w(sx: number, sy: number) {
    return useViewportStore.getState().screenToWorld(sx, sy);
  }

  // ─────────────────────────────────────────────
  // Drawing rotation helpers
  // ─────────────────────────────────────────────
  /** Get paper center in world coordinates. */
  function getPaperDimensions() {
    const doc = useDrawingStore.getState().document;
    const { paperSize, paperOrientation, drawingScale, paperOrigin } = doc.settings;
    let [pw, ph] = PAPER_SIZE_MAP[paperSize ?? 'TABLOID'] ?? [11, 17];
    if (paperOrientation === 'LANDSCAPE') [pw, ph] = [ph, pw];
    const paperW = pw * (drawingScale ?? 50);
    const paperH = ph * (drawingScale ?? 50);
    // Paper frame position in world space (non-destructive — does not move
    // any geometry). Defaults to the origin for legacy drawings.
    const originX = paperOrigin?.x ?? 0;
    const originY = paperOrigin?.y ?? 0;
    return {
      paperW, paperH, originX, originY,
      cx: originX + paperW / 2,
      cy: originY + paperH / 2,
    };
  }

  /**
   * Update the drawingRotContainer pivot & rotation each frame so the drawing
   * visually rotates around the paper center without changing any coordinates.
   */
  function updateDrawingRotContainer() {
    const pixi = pixiRef.current;
    if (!pixi) return;
    const doc = useDrawingStore.getState().document;
    const rotDeg = doc.settings.drawingRotationDeg ?? 0;
    const rotRad = (rotDeg * Math.PI) / 180;
    const { cx, cy } = getPaperDimensions();
    // Paper center in screen coordinates (no rotation applied — pure w2s)
    const { sx: pcSx, sy: pcSy } = w2s(cx, cy);
    // Set pivot to paper center so rotation is around the paper center
    pixi.drawingRotContainer.pivot.set(pcSx, pcSy);
    pixi.drawingRotContainer.position.set(pcSx, pcSy);
    pixi.drawingRotContainer.rotation = rotRad;
  }

  /**
   * Convert a screen point (e.g. mouse click) to world coordinates,
   * accounting for the drawing rotation. Use this instead of plain s2w()
   * for all hit-testing and new-feature placement.
   */
  function screenToDrawingWorld(sx: number, sy: number): { wx: number; wy: number } {
    const doc = useDrawingStore.getState().document;
    const rotDeg = doc.settings.drawingRotationDeg ?? 0;
    if (rotDeg === 0) return s2w(sx, sy);
    // Inverse-rotate the screen point around the paper center first
    const { cx, cy } = getPaperDimensions();
    const { sx: pcSx, sy: pcSy } = w2s(cx, cy);
    const rotRad = -(rotDeg * Math.PI) / 180; // inverse
    const dx = sx - pcSx;
    const dy = sy - pcSy;
    const cos = Math.cos(rotRad);
    const sin = Math.sin(rotRad);
    const unrotSx = cos * dx - sin * dy + pcSx;
    const unrotSy = sin * dx + cos * dy + pcSy;
    return s2w(unrotSx, unrotSy);
  }

  // ─────────────────────────────────────────────
  // Render: Paper background (grey outside paper, white inside)
  // ─────────────────────────────────────────────
  function renderPaper() {
    const pixi = pixiRef.current;
    if (!pixi) return;
    const g = pixi.paperGraphics;
    g.clear();

    const doc = useDrawingStore.getState().document;
    const { paperSize, paperOrientation, drawingScale: scale } = doc.settings;
    const { screenWidth, screenHeight } = useViewportStore.getState();

    let [w, h] = PAPER_SIZE_MAP[paperSize ?? 'TABLOID'] ?? [11, 17];
    if (paperOrientation === 'LANDSCAPE') { [w, h] = [h, w]; }
    const paperW = w * (scale ?? 50);
    const paperH = h * (scale ?? 50);
    const originX = doc.settings.paperOrigin?.x ?? 0;
    const originY = doc.settings.paperOrigin?.y ?? 0;

    // Paper corners in screen coords (paper bottom-left = paperOrigin)
    const tl = w2s(originX, originY + paperH);
    const br = w2s(originX + paperW, originY);
    const pLeft = tl.sx;
    const pTop = tl.sy;
    const pWidth = br.sx - tl.sx;
    const pHeight = br.sy - tl.sy;

    // Grey background covering the whole viewport. Use the LIVE renderer
    // size (not just the viewport-store screen size, which the resize
    // observer only updates on a deferred frame) and oversize slightly so
    // the surround always covers the canvas after a panel/window resize —
    // otherwise stale dimensions leave uncovered bands at the edges.
    const resolution = (pixi.app.renderer as { resolution?: number }).resolution ?? 1;
    const liveW = pixi.app.renderer.width / resolution;
    const liveH = pixi.app.renderer.height / resolution;
    const surroundW = Math.max(screenWidth, liveW) + 40;
    const surroundH = Math.max(screenHeight, liveH) + 40;
    g.beginFill(CANVAS_SURROUND_COLOR, 1);
    g.drawRect(-20, -20, surroundW, surroundH);
    g.endFill();

    // White paper rectangle
    g.beginFill(0xffffff, 1);
    g.drawRect(pLeft, pTop, pWidth, pHeight);
    g.endFill();

    // Paper border (thin drop-shadow effect) — Slice 24: lives in its own
    // Graphics so the Print dialog's Border toggle can hide it for export.
    const b = pixi.paperBorderGraphics;
    b.clear();
    b.lineStyle(1, 0x000000, 0.2);
    b.drawRect(pLeft + 2, pTop + 2, pWidth, pHeight); // shadow
    b.lineStyle(0.5, 0x000000, 0.4);
    b.drawRect(pLeft, pTop, pWidth, pHeight); // border
  }

  // ─────────────────────────────────────────────
  // Render: Grid
  // ─────────────────────────────────────────────
  function renderGrid() {
    const pixi = pixiRef.current;
    if (!pixi) return;
    const g = pixi.gridGraphics;
    g.clear();

    const doc = useDrawingStore.getState().document;
    if (!doc.settings.gridVisible) return;

    const { zoom, screenWidth, screenHeight } = useViewportStore.getState();
    const wb = useViewportStore.getState().getWorldBounds();
    const baseMajor = doc.settings.gridMajorSpacing;
    const baseMinor = baseMajor / doc.settings.gridMinorDivisions;
    const gridStyle = doc.settings.gridStyle;

    // Use configurable colors (fall back to defaults if not set)
    const majorColorHex = (doc.settings.gridMajorColor ?? '#c8c8c8').replace('#', '');
    const minorColorHex = (doc.settings.gridMinorColor ?? '#e8e8e8').replace('#', '');
    const majorColor = parseInt(majorColorHex, 16);
    const minorColor = parseInt(minorColorHex, 16);

    // Auto-scale: find the smallest "nice" spacing that places lines >= MIN_PX apart
    const MIN_PX = gridStyle === 'DOTS' ? 5 : 8;
    let minorSpacing = baseMinor;
    for (const s of GRID_SCALE_MULTIPLIERS) {
      const candidate = baseMinor * s;
      if (candidate * zoom >= MIN_PX) {
        minorSpacing = candidate;
        break;
      }
    }
    if (minorSpacing * zoom < MIN_PX) {
      // Still too small — fall back to major spacing
      minorSpacing = baseMajor;
    }

    // Major spacing is always a multiple of minor
    const majorSpacing = baseMajor > minorSpacing ? baseMajor : minorSpacing * doc.settings.gridMinorDivisions;
    const drawMinor = minorSpacing < majorSpacing && minorSpacing * zoom >= MIN_PX;

    const spacing = drawMinor ? minorSpacing : majorSpacing;
    const startX = Math.floor(wb.minX / spacing) * spacing;
    const endX = Math.ceil(wb.maxX / spacing) * spacing;
    const startY = Math.floor(wb.minY / spacing) * spacing;
    const endY = Math.ceil(wb.maxY / spacing) * spacing;

    // Clamp loop iterations to avoid hang on extreme zoom-out
    const maxIterX = Math.ceil((endX - startX) / spacing) + 1;
    const maxIterY = Math.ceil((endY - startY) / spacing) + 1;
    if (maxIterX > MAX_GRID_ITERATIONS || maxIterY > MAX_GRID_ITERATIONS) return; // too many lines

    const isMajor = (v: number) =>
      Math.abs(Math.round(v / majorSpacing) * majorSpacing - v) < majorSpacing * 0.001;

    if (gridStyle === 'LINES') {
      // Draw vertical lines
      for (let wx = startX; wx <= endX; wx += spacing) {
        const { sx } = w2s(wx, 0);
        const { sy: syTop } = w2s(wx, wb.maxY);
        const { sy: syBot } = w2s(wx, wb.minY);
        const isMajorLine = isMajor(wx);
        g.lineStyle(isMajorLine ? 0.5 : 0.25, isMajorLine ? majorColor : minorColor, 1);
        g.moveTo(sx, syTop);
        g.lineTo(sx, syBot);
      }
      // Draw horizontal lines
      for (let wy = startY; wy <= endY; wy += spacing) {
        const { sy } = w2s(0, wy);
        const { sx: sxLeft } = w2s(wb.minX, wy);
        const { sx: sxRight } = w2s(wb.maxX, wy);
        const isMajorLine = isMajor(wy);
        g.lineStyle(isMajorLine ? 0.5 : 0.25, isMajorLine ? majorColor : minorColor, 1);
        g.moveTo(sxLeft, sy);
        g.lineTo(sxRight, sy);
      }
    } else {
      for (let wx = startX; wx <= endX; wx += spacing) {
        for (let wy = startY; wy <= endY; wy += spacing) {
          const major = isMajor(wx) && isMajor(wy);
          const color = major ? majorColor : minorColor;
          const { sx, sy } = w2s(wx, wy);

          if (gridStyle === 'DOTS') {
            const r = major ? 1.5 : 0.75;
            g.beginFill(color, 1);
            g.drawCircle(sx, sy, r);
            g.endFill();
          } else if (gridStyle === 'CROSSHAIRS') {
            const size = major ? 4 : 2;
            g.lineStyle(0.5, color, 1);
            g.moveTo(sx - size, sy);
            g.lineTo(sx + size, sy);
            g.moveTo(sx, sy - size);
            g.lineTo(sx, sy + size);
          }
        }
      }
    }

    // Origin marker: red cross at (0,0)
    const origin = w2s(0, 0);
    if (
      origin.sx >= -20 &&
      origin.sx <= screenWidth + 20 &&
      origin.sy >= -20 &&
      origin.sy <= screenHeight + 20
    ) {
      g.lineStyle(1.5, 0xff0000, 0.8);
      g.moveTo(origin.sx - 10, origin.sy);
      g.lineTo(origin.sx + 10, origin.sy);
      g.moveTo(origin.sx, origin.sy - 10);
      g.lineTo(origin.sx, origin.sy + 10);
    }
  }

  // ─────────────────────────────────────────────
  // Render: Features
  // ─────────────────────────────────────────────
  function renderFeatures() {
    const pixi = pixiRef.current;
    if (!pixi) return;

    const doc = useDrawingStore.getState().document;
    const visibleFeatures = useDrawingStore.getState().getVisibleFeatures();
    // C3 (2026-08-15) — was `new Set(visibleFeatures.map((f) => f.id))`, built fresh every frame.
    //
    // C2 measured that line at **16.2ms p50 on a 200k drawing — 78% of the entire render pass** —
    // because it allocated a 200k string array plus a 200k hash set per frame regardless of what
    // the camera did. Same shape as the bug S2 fixed: a large allocation completed before a single
    // pixel is drawn.
    //
    // The defect was scale, not algorithm. The consumer below only asks `has(id)` for ids already
    // in `pixi.featureGraphics`, which holds what has actually been drawn — roughly a screenful. So
    // the set was built at the scale of the DOCUMENT to answer questions at the scale of the
    // VIEWPORT. It now lives in the store's visible-set cache, keyed on the same
    // `document.features` / `document.layers` references, so it is rebuilt when the drawing
    // changes rather than when the camera moves.
    //
    // The marker stays: a cost this large should be visible in the overlay, and it is how the
    // before/after was taken.
    const visibleIds = measureRender('cullIdSets', () => useDrawingStore.getState().getVisibleFeatureIds());

    // Phase 7 §19 — frustum culling. Compute the world-space
    // viewport bbox (with a 20% padding so features just
    // outside the screen don't pop on pan), filter the
    // layer-visible feature list to those that overlap, and
    // hide the rest via `g.visible = false` so we keep the
    // Graphics objects around without re-tessellating them.
    //
    // §19.1 — accelerate the cull with a uniform-grid spatial
    // index rebuilt only when `doc.features` mutates. The
    // index lookup is sub-millisecond at every realistic
    // zoom level so big drawings stop paying the O(n) cost
    // on each render.
    const indexCache = ensureFeatureIndex(visibleFeatures, doc.features, doc.layers);
    const viewportBBox = computeViewportWorldBBox();
    // cad-desktop-tauri-and-perf Slice P2 — try the cull cache
    // first. A hit means the camera AABB AND the feature-index
    // identity matched the last render, so the previous result
    // array is still authoritative. The cache key includes the
    // index identity so any add/remove/visibility change
    // invalidates immediately.
    let culledFeatures: Feature[];
    if (!viewportBBox) {
      culledFeatures = visibleFeatures;
    } else {
      const cached = getCachedCull(cullCacheRef.current, viewportBBox, indexCache);
      if (cached) {
        culledFeatures = cached;
      } else {
        culledFeatures = cullFeaturesWithIndex(
          visibleFeatures,
          indexCache.index,
          indexCache.bboxByFeatureId,
          viewportBBox,
        );
        setCachedCull(cullCacheRef.current, viewportBBox, indexCache, culledFeatures);
      }
    }
    const culledIds = new Set(culledFeatures.map((f) => f.id));
    const { zoom, centerX, centerY, screenWidth, screenHeight } = useViewportStore.getState();
    // Screen-space features must re-tessellate whenever the camera moves OR the
    // canvas resizes. `w2s` adds screenWidth/2 + screenHeight/2 (the screen-centre
    // term), so toggling a side panel / the point table, resizing the window, or
    // entering fullscreen shifts every feature's screen coords. Without tracking
    // the screen size here, features kept their pre-resize tessellation while the
    // live overlays (hover highlight, snap marker, selection) redrew at the new
    // centre — leaving the highlight visibly offset from its object until the next
    // zoom/pan happened to trip the redraw. Tracking it keeps geometry and overlays
    // pixel-aligned at all times.
    const lastCam = lastFeatureCameraRef.current;
    const cameraMoved =
      !lastCam ||
      lastCam.zoom !== zoom ||
      lastCam.centerX !== centerX ||
      lastCam.centerY !== centerY ||
      lastCam.screenWidth !== screenWidth ||
      lastCam.screenHeight !== screenHeight;
    lastFeatureCameraRef.current = { zoom, centerX, centerY, screenWidth, screenHeight };
    const worldPerPixel = zoom > 0 ? 1 / zoom : 0;
    // cad-desktop-tauri-and-perf Slice P5 — thread the
    // doc-settings LOD config into every threshold call so a
    // surveyor (or the AI) can tune the dot / simplify behavior
    // per drawing. Undefined config falls back to the original
    // DEFAULT_LOD_* constants.
    const lodConfig = doc.settings.lod;
    const lodActive = shouldUseLOD(worldPerPixel, lodConfig);
    const simplifyEpsilon = lodActive
      ? lodSimplificationThreshold(worldPerPixel, lodConfig)
      : 0;
    // Point-marker size (a display preference) — a change must re-tessellate
    // every point's crosshair, so it participates in the per-feature redraw
    // gate below (otherwise a size change wouldn't repaint until the next
    // pan / edit busted the cache).
    const pointSize = doc.settings.displayPreferences?.pointSize ?? 6;

    // Lazily-maintained per-layer sub-containers (for per-layer rotation)
    const layerContainers = pixi._layerContainers;

    // Remove graphics for features no longer visible
    for (const [id, g] of pixi.featureGraphics) {
      if (!visibleIds.has(id)) {
        g.parent?.removeChild(g);
        g.destroy();
        pixi.featureGraphics.delete(id);
        // Slice 236 — drop the matching texture overlay + mask.
        const tx = pixi.featureTextures.get(id);
        if (tx) {
          tx.tex.parent?.removeChild(tx.tex);
          tx.mask.parent?.removeChild(tx.mask);
          try { tx.tex.destroy(); tx.mask.destroy(); } catch { /* noop */ }
          pixi.featureTextures.delete(id);
        }
      } else if (!culledIds.has(id)) {
        g.visible = false;
        const tx = pixi.featureTextures.get(id);
        if (tx) { tx.tex.visible = false; tx.mask.visible = false; }
      } else {
        g.visible = true;
        const tx = pixi.featureTextures.get(id);
        if (tx) { tx.tex.visible = true; tx.mask.visible = true; }
      }
    }

    // Layer draw order: the layer nearest the TOP of the layer panel
    // (doc.layerOrder[0]) draws ON TOP of the layers listed below it. Map each
    // layer to a zIndex (higher = on top) and let PIXI sort featureLayer's
    // children, so e.g. points on a higher layer cover an image on a lower
    // layer, and dragging a layer up/down in the panel restacks the canvas.
    // (PIXI's zIndex setter only flags a re-sort when the value actually
    // changes, so re-applying the same value each frame is a no-op.)
    const layerZ = new Map<string, number>();
    doc.layerOrder.forEach((id, i) => layerZ.set(id, doc.layerOrder.length - i));
    pixi.featureLayer.sortableChildren = true;

    // Update per-layer container rotations (paper-center pivot) + z-order.
    const { cx, cy } = getPaperDimensions();
    const { sx: pcSx, sy: pcSy } = w2s(cx, cy);
    for (const [layerId, lc] of layerContainers) {
      const layer = doc.layers[layerId];
      const layerRotDeg = layer?.rotationDeg ?? 0;
      lc.zIndex = layerZ.get(layerId) ?? 0;
      if (!layerRotDeg) {
        lc.pivot.set(0, 0);
        lc.position.set(0, 0);
        lc.rotation = 0;
      } else {
        lc.pivot.set(pcSx, pcSy);
        lc.position.set(pcSx, pcSy);
        lc.rotation = (layerRotDeg * Math.PI) / 180;
      }
    }

    // cad-desktop-tauri-and-perf Slice P3b — read the dirty set ONCE
    // per render. We accumulate the ids we actually re-tessellate so
    // they can be cleared after the loop; ids in the dirty set whose
    // features didn't make the cull are intentionally left so they
    // get redrawn next time they enter the viewport.
    const drawnState = drawStateRef.current;
    const dirtyIds = useDrawingStore.getState().dirtyFeatureIds;
    const processedDirty: string[] = [];

    for (const feature of culledFeatures) {
      const layer = doc.layers[feature.layerId];
      const layerRotDeg = layer?.rotationDeg ?? 0;
      const layerColor = layer?.color ?? '';

      // Determine parent container
      let parentContainer: import('pixi.js').Container = pixi.featureLayer;
      if (layerRotDeg) {
        if (!layerContainers.has(feature.layerId)) {
          const lc = new pixi.ContainerClass();
          pixi.featureLayer.addChild(lc);
          layerContainers.set(feature.layerId, lc);
        }
        parentContainer = layerContainers.get(feature.layerId)!;
      }

      let g = pixi.featureGraphics.get(feature.id);
      const freshlyCreated = !g;
      if (!g) {
        g = new pixi.GraphicsClass();
        pixi.featureGraphics.set(feature.id, g);
        parentContainer.addChild(g);
      } else if (g.parent !== parentContainer) {
        g.parent?.removeChild(g);
        parentContainer.addChild(g);
      }
      g.visible = true;
      // Stack by layer panel order (top of panel → on top).
      g.zIndex = layerZ.get(feature.layerId) ?? 0;

      // cad-desktop-tauri-and-perf Slice P3b — skip drawFeature when
      // nothing affecting the tessellation has changed. We compare
      // feature reference identity (zustand returns a fresh object
      // on every mutation), the LOD epsilon, and the layer's
      // current color (a layer-color change goes through
      // updateLayer, which doesn't stamp the feature dirty
      // directly). Any miss → full retessellate, then refresh the
      // cached draw-state.
      const prev = drawnState.get(feature.id);
      const isDirty = dirtyIds.has(feature.id);
      const needsRedraw =
        freshlyCreated ||
        isDirty ||
        cameraMoved ||              // camera pan/zoom → screen-space coords stale
        !prev ||
        prev.feature !== feature ||
        prev.epsilon !== simplifyEpsilon ||
        prev.layerColor !== layerColor ||
        prev.pointSize !== pointSize;
      if (needsRedraw) {
        drawFeature(g, feature, simplifyEpsilon);
        drawStateRef.current.set(feature.id, {
          feature,
          epsilon: simplifyEpsilon,
          layerColor,
          pointSize,
        });
        if (isDirty) processedDirty.push(feature.id);
      }
    }

    // Fill-pattern overlays (tex + mask) live alongside their feature graphic
    // in featureLayer, so they need the SAME layer zIndex — otherwise enabling
    // sortableChildren would shove every fill behind all geometry. Same zIndex
    // as the graphic keeps the fill's existing within-layer position (ties break
    // by insertion order) while still stacking correctly across layers.
    for (const [id, tx] of pixi.featureTextures) {
      const z = layerZ.get(doc.features[id]?.layerId ?? '') ?? 0;
      tx.tex.zIndex = z;
      tx.mask.zIndex = z;
    }

    // Drop drawStateRef entries for features that no longer have a
    // backing Graphics object (visibility-toggled out or removed).
    if (drawnState.size > pixi.featureGraphics.size) {
      for (const id of drawnState.keys()) {
        if (!pixi.featureGraphics.has(id)) drawnState.delete(id);
      }
    }

    // Hand back the dirty stamps we processed. Ids we skipped
    // (off-screen culls etc.) stay dirty so they redraw when they
    // re-enter the viewport.
    if (processedDirty.length > 0) {
      useDrawingStore.getState().clearFeatureDirty(processedDirty);
    }
  }

  /** Memoized feature spatial index. Rebuilds when the
   *  document's features-by-id object changes identity (any
   *  add / remove / mutation goes through `useDrawingStore`
   *  which always returns a new object). Stable across pan /
   *  zoom so the per-frame cost is one Map lookup. */
  function ensureFeatureIndex(
    visibleFeatures: ReadonlyArray<Feature>,
    featuresById: Record<string, Feature>,
    layersById: Record<string, unknown>
  ) {
    const cache = featureIndexCacheRef.current;
    // Rebuild when either the feature map OR the layer map changes —
    // the latter covers layer visibility toggles (hide → re-show).
    if (cache && cache.featuresById === featuresById && cache.layersById === layersById) {
      return cache;
    }
    const next = buildFeatureIndex(visibleFeatures);
    const stamped = { ...next, featuresById, layersById };
    featureIndexCacheRef.current = stamped;
    return stamped;
  }

  /** Convert the screen viewport into a world-space bbox the
   *  LOD culler can read. Returns null when the viewport
   *  hasn't been sized yet (canvas not mounted). */
  function computeViewportWorldBBox(): LodBoundingBox | null {
    const { screenWidth, screenHeight } = useViewportStore.getState();
    if (screenWidth <= 0 || screenHeight <= 0) return null;
    // Sample the four screen corners + run them through s2w
    // (which applies the drawing-rotation inverse). Rotated
    // viewports get an axis-aligned envelope from min/max of
    // the corner set.
    const corners = [
      s2w(0, 0),
      s2w(screenWidth, 0),
      s2w(0, screenHeight),
      s2w(screenWidth, screenHeight),
    ];
    let minX = corners[0].wx;
    let minY = corners[0].wy;
    let maxX = corners[0].wx;
    let maxY = corners[0].wy;
    for (let i = 1; i < corners.length; i += 1) {
      const c = corners[i];
      if (c.wx < minX) minX = c.wx;
      if (c.wy < minY) minY = c.wy;
      if (c.wx > maxX) maxX = c.wx;
      if (c.wy > maxY) maxY = c.wy;
    }
    return expandBBox({ minX, minY, maxX, maxY }, 0.2);
  }

  function drawFeature(
    g: import('pixi.js').Graphics,
    feature: Feature,
    simplifyEpsilon: number = 0
  ) {
    g.clear();
    // C22 — the code tier of the cascade, resolved once for this feature. See the note at the
    // line-type resolution below for what it fixes.
    const codeStyle = resolveFeatureCodeStyle(feature, codeStyleOverridesRef.current);
    // Phase 6 §11 — AI-confidence visual treatment. Features
    // applied from the AI review queue carry a numeric
    // `aiConfidenceTier` property (1-5) that we use here to
    // tint the stroke + bump the weight. Tier 5 = high
    // confidence, drawn as-is. Tier 4 keeps the original color
    // but bumps weight 1.4x. Tier 3 stains the line orange.
    // Tier 2 stains red. Tier 1 stains dark red. Surveyor's
    // own edits (no aiConfidenceTier) render with their layer
    // color exactly as before.
    const aiTier =
      typeof feature.properties?.aiConfidenceTier === 'number'
        ? (feature.properties.aiConfidenceTier as number)
        : null;
    const baseColor = parseInt(
      // C22 — feature override → point code → black. The layer tier is deliberately NOT inserted
      // here: `feature.style.color` is written at creation from the layer, so adding a layer
      // fallback would change the colour of features whose creation-time layer has since been
      // recoloured — a behaviour change well outside this slice.
      (feature.style.color ?? codeStyle?.lineColor ?? '#000000').replace('#', ''),
      16
    );
    const color =
      aiTier === 3
        ? 0xd97706
        : aiTier === 2
        ? 0xdc2626
        : aiTier === 1
        ? 0x7f1d1d
        : baseColor;
    const aiWeightMultiplier =
      aiTier === 4 ? 1.4 : aiTier === 3 ? 1.6 : aiTier === 2 ? 2.0 : aiTier === 1 ? 2.4 : 1;
    // §13 — floor the on-screen stroke so thin weights stay legible
    // (features draw in screen px, so a raw 0.75 is a near-invisible
    // hairline). Never caps bold weights.
    const weight = Math.max(
      MIN_FEATURE_LINE_PX,
      (feature.style.lineWeight ?? codeStyle?.lineWeight ?? 0.75) * aiWeightMultiplier,
    );
    const alpha = feature.style.opacity;
    const geom = feature.geometry;
    const { zoom } = useViewportStore.getState();

    // Resolve the effective line type (feature override → POINT CODE → layer → SOLID)
    // so dashed/dotted/symbol patterns actually render on the canvas.
    const doc = useDrawingStore.getState().document;
    // C22 — the code tier. This is the missing middle of the cascade `style-cascade.ts` has
    // documented since Phase 3: the Code-to-Style panel was fully built, reachable and persisted,
    // and NOTHING read it. A surveyor could set FN01 to Barbed Wire in red and watch the drawing
    // not change, forever, with nothing logged.
    const resolvedLineTypeId =
      feature.style.lineTypeId ?? codeStyle?.lineTypeId ?? doc.layers[feature.layerId]?.lineTypeId ?? 'SOLID';
    const lineType = resolveLineTypeWithFallback(resolvedLineTypeId, doc.customLineTypes);
    const drawingScale = doc.settings.drawingScale ?? 50;
    // A line type may carry its own thickness/color; honor it when the
    // feature isn't being AI-tinted (tier overrides win for review).
    const ltWeight = Math.max(
      MIN_FEATURE_LINE_PX,
      aiTier == null && lineType.lineWeight != null ? lineType.lineWeight : weight,
    );
    const ltColor =
      aiTier == null && lineType.color
        ? parseInt(lineType.color.replace('#', ''), 16)
        : color;

    // Fill a closed curve (circle/ellipse/closed spline) under its stroke
    // when the style carries a fillColor. No-op (and zero overhead) for
    // unfilled shapes, so existing rendering is untouched.
    const fillClosed = (drawFn: () => void) => {
      const fc = feature.style.fillColor;
      if (!fc) return;
      const fi = parseInt(fc.replace('#', ''), 16);
      if (!Number.isFinite(fi)) return;
      g.lineStyle(0);
      g.beginFill(fi, Math.max(0, Math.min(1, feature.style.fillBackgroundOpacity ?? feature.style.fillOpacity ?? alpha)));
      drawFn();
      g.endFill();
    };

    switch (geom.type) {
      case 'POINT': {
        const { sx, sy } = w2s(geom.point!.x, geom.point!.y);
        // cad-trv-fidelity Slice 7 — when the style carries a symbolId
        // (e.g. an iron-rod monument assigned by point code), render
        // that glyph from the symbol library; otherwise fall back to
        // the simple crosshair.
        // C22 — feature override → point code. A shot coded FN01 now draws the symbol the
        // Code-to-Style panel assigns to FN01, which is the entire premise of a code list.
        const symbolId = feature.style.symbolId ?? codeStyle?.symbolId ?? null;
        const symbol = symbolId
          ? findSymbol(symbolId, useDrawingStore.getState().document.customSymbols ?? [])
          : undefined;
        if (symbol) {
          const codeSize = codeStyle?.symbolSize;
          const symPx = feature.style.symbolSize && feature.style.symbolSize > 0
            ? feature.style.symbolSize
            : (codeSize && codeSize > 0 ? codeSize : 14);
          renderSymbol(g, symbol, sx, sy, symPx, feature.style.symbolRotation ?? 0, color, alpha);
        } else {
          // Plain "file point" crosshair. Size is user-tunable via the
          // Point Size display preference (Prefs panel) so points can be
          // made bigger / easier to grab; a bolder stroke floor keeps them
          // readable even when the feature's line weight is hairline-thin.
          const size = doc.settings.displayPreferences?.pointSize ?? 6;
          const ptWeight = Math.max(weight, 2);
          g.lineStyle(ptWeight, color, alpha);
          g.moveTo(sx - size, sy);
          g.lineTo(sx + size, sy);
          g.moveTo(sx, sy - size);
          g.lineTo(sx, sy + size);
        }
        break;
      }
      case 'LINE': {
        const s = w2s(geom.start!.x, geom.start!.y);
        const e = w2s(geom.end!.x, geom.end!.y);
        renderLineWithType(
          g, lineType,
          [{ x: s.sx, y: s.sy }, { x: e.sx, y: e.sy }],
          ltColor, ltWeight, alpha, drawingScale, zoom,
        );
        break;
      }
      case 'POLYLINE': {
        const rawVerts = geom.vertices!;
        if (rawVerts.length < 2) break;
        // cad-fills Slice 2 — with individually-hidden edges we must
        // keep vertex indices aligned with hiddenSegments, so skip the
        // LOD simplify (which would re-index the run).
        const hasHiddenSegs = (geom.hiddenSegments?.length ?? 0) > 0;
        // Phase 7 §19 — when LOD is active drop sub-pixel
        // wobble before tessellating. The 0 path is a
        // no-op (returns the input unchanged).
        const verts =
          !hasHiddenSegs && simplifyEpsilon > 0 && rawVerts.length > 4
            ? simplifyPolyline(rawVerts, simplifyEpsilon)
            : rawVerts;
        const screenPts = verts.map((v) => {
          const p = w2s(v.x, v.y);
          return { x: p.sx, y: p.sy };
        });
        if (hasHiddenSegs) {
          for (const run of visibleSegmentRuns(screenPts.length, false, geom.hiddenSegments)) {
            const runPts = run.map((idx) => screenPts[idx]);
            if (runPts.length >= 2) {
              renderLineWithType(g, lineType, runPts, ltColor, ltWeight, alpha, drawingScale, zoom);
            }
          }
        } else {
          renderLineWithType(g, lineType, screenPts, ltColor, ltWeight, alpha, drawingScale, zoom);
        }
        break;
      }
      case 'POLYGON': {
        const rawVerts = geom.vertices!;
        if (rawVerts.length < 3) break;
        // cad-fills Slice 2 — skip LOD simplify when edges are hidden
        // so vertex indices stay aligned with hiddenSegments.
        const polyHasHiddenSegs = (geom.hiddenSegments?.length ?? 0) > 0;
        const verts =
          !polyHasHiddenSegs && simplifyEpsilon > 0 && rawVerts.length > 4
            ? simplifyPolyline(rawVerts, simplifyEpsilon)
            : rawVerts;
        if (verts.length < 3) break;
        const screenPts = verts.map((v) => {
          const p = w2s(v.x, v.y);
          return { x: p.sx, y: p.sy };
        });
        // Optional area fill (under the stroke) when the style sets fillColor.
        if (feature.style.fillColor) {
          const fillInt = parseInt(feature.style.fillColor.replace('#', ''), 16);
          if (Number.isFinite(fillInt)) {
            g.beginFill(fillInt, Math.max(0, Math.min(1, feature.style.fillBackgroundOpacity ?? feature.style.fillOpacity ?? alpha)));
            g.moveTo(screenPts[0].x, screenPts[0].y);
            for (let i = 1; i < screenPts.length; i++) g.lineTo(screenPts[i].x, screenPts[i].y);
            g.closePath();
            g.endFill();
          }
        }
        // Slice 236 — overlay a procedural texture (dot stipple, hatch,
        // gravel, brick, wave) when feature.style.fillPattern is set.
        // Drawn on a per-feature texture Graphics masked to the polygon
        // shape so the texture stays inside the boundary. cad-fills
        // Slice 3 — the mask uses the FULL vertex loop (screenPts), so
        // the fill still covers the whole enclosed area even when a
        // boundary edge is hidden below.
        drawFillPatternForPolygon(feature, screenPts, alpha);
        // cad-fills Slice 2 — stroke only the visible edges. With no
        // hidden edges this is the closed ring (vertices + closing
        // edge back to 0); with hidden edges, each visible run is
        // stroked separately and the closing edge can be dropped.
        if (polyHasHiddenSegs) {
          for (const run of visibleSegmentRuns(screenPts.length, true, geom.hiddenSegments)) {
            const runPts = run.map((idx) => screenPts[idx]);
            if (runPts.length >= 2) {
              renderLineWithType(g, lineType, runPts, ltColor, ltWeight, alpha, drawingScale, zoom);
            }
          }
        } else {
          // Close the ring so the pattern wraps the final edge.
          screenPts.push(screenPts[0]);
          renderLineWithType(g, lineType, screenPts, ltColor, ltWeight, alpha, drawingScale, zoom);
        }
        break;
      }
      case 'CIRCLE': {
        if (geom.circle) {
          fillClosed(() => drawCircleCurve(g as unknown as GraphicsLike, geom.circle!, w2s, zoom));
          g.lineStyle(weight, color, alpha);
          drawCircleCurve(g as unknown as GraphicsLike, geom.circle, w2s, zoom);
        }
        break;
      }
      case 'ELLIPSE': {
        if (geom.ellipse) {
          fillClosed(() => drawEllipseCurve(g as unknown as GraphicsLike, geom.ellipse!, w2s, zoom));
          g.lineStyle(weight, color, alpha);
          drawEllipseCurve(g as unknown as GraphicsLike, geom.ellipse, w2s, zoom);
        }
        break;
      }
      case 'ARC': {
        if (geom.arc) {
          g.lineStyle(weight, color, alpha);
          drawArcCurve(g as unknown as GraphicsLike, geom.arc, w2s, zoom);
        }
        break;
      }
      case 'SPLINE': {
        if (geom.spline) {
          if (geom.spline.isClosed) {
            fillClosed(() => drawSplineCurve(g as unknown as GraphicsLike, geom.spline!, w2s));
          }
          g.lineStyle(weight, color, alpha);
          drawSplineCurve(g as unknown as GraphicsLike, geom.spline, w2s);
        }
        break;
      }
      case 'TEXT': {
        // TEXT features are rendered via renderTextFeatures(), not here.
        // We just draw a tiny anchor marker in draw mode.
        if (geom.point) {
          const { sx, sy } = w2s(geom.point.x, geom.point.y);
          g.lineStyle(0.5, color, alpha * 0.5);
          g.moveTo(sx - 3, sy - 3);
          g.lineTo(sx + 3, sy + 3);
          g.moveTo(sx + 3, sy - 3);
          g.lineTo(sx - 3, sy + 3);
        }
        break;
      }
      case 'IMAGE': {
        // IMAGE features are rendered via renderImageFeatures() (PixiJS Sprites).
        // drawFeature just draws a dashed selection-bounding-box when selected.
        if (geom.image) {
          const img = geom.image;
          const { bl, br, tr, tl } = imageCorners(img);
          const pBL = w2s(bl.x, bl.y);
          const pBR = w2s(br.x, br.y);
          const pTR = w2s(tr.x, tr.y);
          const pTL = w2s(tl.x, tl.y);
          // Outline of the (possibly rotated) image for the selection hit area
          g.lineStyle(0.5, color, alpha * 0.3);
          g.moveTo(pBL.sx, pBL.sy);
          g.lineTo(pBR.sx, pBR.sy);
          g.lineTo(pTR.sx, pTR.sy);
          g.lineTo(pTL.sx, pTL.sy);
          g.closePath();
        }
        break;
      }
    }
  }

  // ─────────────────────────────────────────────
  // Render: IMAGE features (PixiJS Sprites)
  // ─────────────────────────────────────────────
  // ── Image body-drag ghost ───────────────────────────────────────────────
  // A translucent clone of the image being dragged, following the cursor so
  // the surveyor can see where it will land. Reuses the already-loaded texture;
  // positioned in screen space exactly like the real sprite (anchor bottom-left,
  // width/height × zoom, rotation inverted) but offset by the drag delta.
  function updateImageGhost(original: Feature, dx: number, dy: number) {
    const pixi = pixiRef.current;
    if (!pixi || original.geometry.type !== 'IMAGE' || !original.geometry.image) return;
    const img = original.geometry.image;
    const tex = pixi.imageTextures.get(img.imageId);
    if (!tex) return; // texture not loaded yet — skip the ghost, move still works
    let ghost = imageGhostSpriteRef.current;
    if (!ghost) {
      ghost = new pixi.SpriteClass(tex);
      ghost.anchor.set(0, 1);
      ghost.alpha = 0.5;
      pixi.toolPreviewLayer.addChild(ghost);
      imageGhostSpriteRef.current = ghost;
    }
    const { zoom } = useViewportStore.getState();
    const { sx, sy } = w2s(img.position.x + dx, img.position.y + dy);
    ghost.position.set(sx, sy);
    const scaleX = (img.width * zoom) / (tex.width || 1);
    const scaleY = (img.height * zoom) / (tex.height || 1);
    ghost.scale.set(img.mirrorX ? -scaleX : scaleX, img.mirrorY ? -scaleY : scaleY);
    ghost.rotation = -img.rotation;
  }

  function destroyImageGhost() {
    const ghost = imageGhostSpriteRef.current;
    if (ghost) {
      ghost.parent?.removeChild(ghost);
      try { ghost.destroy(); } catch { /* already torn down */ }
      imageGhostSpriteRef.current = null;
    }
  }

  function renderImageFeatures() {
    const pixi = pixiRef.current;
    if (!pixi) return;

    const doc = useDrawingStore.getState().document;
    const { zoom } = useViewportStore.getState();

    // Image sprites share featureLayer with feature graphics, so they obey the
    // same layer-panel stacking — a higher layer's points/lines draw over an
    // image on a lower layer. (Computed here too since renderImageFeatures runs
    // independently of renderFeatures.)
    const imgLayerZ = new Map<string, number>();
    doc.layerOrder.forEach((id, i) => imgLayerZ.set(id, doc.layerOrder.length - i));

    // On a document switch (open / load), drop every cached sprite +
    // texture so images are rebuilt from THIS document's projectImages.
    // Without this, a texture cached under an imageId from a previous
    // document (or one that failed to decode mid-session) sticks around
    // and renders as a broken image after reopening a saved survey.
    if (imageCacheDocIdRef.current !== doc.id) {
      for (const [, sprite] of pixi.imageSprites) {
        sprite.parent?.removeChild(sprite);
        sprite.destroy();
      }
      pixi.imageSprites.clear();
      for (const [, tex] of pixi.imageTextures) {
        try { tex.destroy(true); } catch { /* texture may be shared/already gone */ }
      }
      pixi.imageTextures.clear();
      imageCacheDocIdRef.current = doc.id;
    }

    // S2b — this line was the single clearest piece of evidence in the S2 profile: it cost 62.9 ms
    // per frame in a drawing with NO images, because it materialised all 200,000 visible features
    // and filtered them down to nothing. The bucket makes an image-free drawing cost nothing here.
    const visibleFeatures = useDrawingStore.getState()
      .getVisibleFeaturesByGeometryType('IMAGE')
      .filter((f) => f.geometry.image);
    const activeIds = new Set(visibleFeatures.map((f) => f.id));

    // Remove sprites for features no longer visible. destroy() the sprite —
    // removeChild alone leaves the Pixi object (and its GPU buffers) alive,
    // so repeatedly hiding/deleting images leaks until the WebGL context
    // dies. Passing no options keeps the shared texture intact (it lives in
    // imageTextures, keyed by imageId, and may back other sprites).
    for (const [fid, sprite] of pixi.imageSprites) {
      if (!activeIds.has(fid)) {
        pixi.featureLayer.removeChild(sprite);
        try { sprite.destroy(); } catch { /* already torn down */ }
        pixi.imageSprites.delete(fid);
      }
    }

    // Prune textures for images no longer in this document's library. These
    // can never be referenced again (a feature without a projectImages entry
    // is skipped below), so holding their GPU memory is a pure leak.
    const knownImageIds = new Set(Object.keys(doc.projectImages ?? {}));
    for (const [imageId, tex] of pixi.imageTextures) {
      if (!knownImageIds.has(imageId)) {
        try { tex.destroy(true); } catch { /* texture may be shared/already gone */ }
        pixi.imageTextures.delete(imageId);
      }
    }

    for (const feature of visibleFeatures) {
      const img = feature.geometry.image!;
      const projImg = (doc.projectImages ?? {})[img.imageId];
      if (!projImg) continue;

      // Ensure texture exists (cached). Prefer the bucket URL; fall
      // back to the inline data URL for legacy drawings.
      if (!pixi.imageTextures.has(img.imageId)) {
        try {
          const src = projImg.url ?? projImg.dataUrl;
          if (!src) continue;
          const tex = pixi.TextureClass.from(src);
          pixi.imageTextures.set(img.imageId, tex);
        } catch {
          continue;
        }
      }
      const texture = pixi.imageTextures.get(img.imageId)!;

      // Ensure sprite exists
      let sprite = pixi.imageSprites.get(feature.id);
      if (!sprite) {
        sprite = new pixi.SpriteClass(texture);
        sprite.anchor.set(0, 1); // anchor at bottom-left (world convention: y up)
        pixi.featureLayer.addChild(sprite);
        pixi.imageSprites.set(feature.id, sprite);
      } else if (sprite.texture !== texture) {
        sprite.texture = texture;
      }

      // Position: bottom-left anchor in world → screen
      const { sx, sy } = w2s(img.position.x, img.position.y);
      sprite.position.set(sx, sy);

      // Scale: world dimensions → screen pixels. With the bottom-left
      // anchor (0,1) at the image's world bottom-left, a POSITIVE y
      // scale draws the image upright extending UP from the anchor —
      // i.e. occupying screen rows [sy - hPx, sy], exactly where the
      // selection frame + grips are drawn. The previous -scaleY pushed
      // the image one full height BELOW its frame (and flipped it).
      const wPx = img.width * zoom;
      const hPx = img.height * zoom;
      const scaleX = wPx / (texture.width || 1);
      const scaleY = hPx / (texture.height || 1);
      sprite.scale.set(
        img.mirrorX ? -scaleX : scaleX,
        img.mirrorY ? -scaleY : scaleY,
      );

      // Rotation: world CCW positive → screen CW positive (invert)
      sprite.rotation = -img.rotation;

      // Opacity from feature style. While this image's body is being dragged,
      // fade the in-place original right down so only the translucent ghost
      // reads at the cursor — no confusing "two copies" during the move.
      const bodyDrag = imageBodyDragRef.current;
      const beingBodyDragged = bodyDrag?.featureId === feature.id && bodyDrag.moved;
      sprite.alpha = beingBodyDragged ? 0.12 : (feature.style.opacity ?? 1);

      // Stack by layer panel order (top of panel → on top), same as graphics.
      sprite.zIndex = imgLayerZ.get(feature.layerId) ?? 0;
    }
  }

  // ─────────────────────────────────────────────
  // Render: Title Block (north arrow + survey info + signature line)
  // Fixed to paper — does NOT rotate with the drawing
  // ─────────────────────────────────────────────
  // ─────────────────────────────────────────────────────────────────
  // Helper: hit-test screen (sx,sy) against a TB element bounding box
  // ─────────────────────────────────────────────────────────────────
  function hitTestTBElement(sx: number, sy: number): TBElemType | null {
    return hitTestTBElementPure(sx, sy, tbBoundsRef.current);
  }

  /** Returns the editable title-block field hit at screen coords, or null.
   *  Fields are stored in their container's local space, so the click is
   *  mapped back through the container transform (scale + rotation about its
   *  center) before the bounds test. */
  function hitTestTBField(sx: number, sy: number) {
    for (const b of tbFieldBoundsRef.current) {
      let lx = sx;
      let ly = sy;
      if (b.xform) {
        const { cx, cy, scale, rot } = b.xform;
        const s = scale || 1;
        const ux = (sx - cx) / s;
        const uy = (sy - cy) / s;
        const cos = Math.cos(rot);
        const sin = Math.sin(rot);
        // Inverse of Pixi's world = center + R(rot)·scale·(local − center).
        lx = cx + cos * ux + sin * uy;
        ly = cy - sin * ux + cos * uy;
      }
      if (lx >= b.screenX && lx <= b.screenX + b.w && ly >= b.screenY && ly <= b.screenY + b.h) {
        return b;
      }
    }
    return null;
  }

  // ─────────────────────────────────────────────────────────────────
  // ─────────────────────────────────────────────────────────────────
  // Render: Paper furniture — Legend, Certification, Notes (Slice 24).
  // Drawn into dedicated containers so the Print dialog's element
  // toggles can hide each independently for export. Layout is compact
  // and paper-fixed; positioning matches the template config defaults
  // (legend top-left, notes mid-left, certification top-right).
  // ─────────────────────────────────────────────────────────────────
  function renderPaperFurniture() {
    const pixi = pixiRef.current;
    if (!pixi) return;
    const doc = useDrawingStore.getState().document;
    const { paperSize, paperOrientation, drawingScale } = doc.settings;
    let [pw, ph] = PAPER_SIZE_MAP[paperSize ?? 'TABLOID'] ?? [11, 17];
    if (paperOrientation === 'LANDSCAPE') [pw, ph] = [ph, pw];
    const paperW = pw * (drawingScale ?? 50);
    const paperH = ph * (drawingScale ?? 50);
    const originX = doc.settings.paperOrigin?.x ?? 0;
    const originY = doc.settings.paperOrigin?.y ?? 0;
    const { zoom } = useViewportStore.getState();
    const inchToPx = zoom * (drawingScale ?? 50);
    const res = (pixi.app.renderer as { resolution?: number }).resolution ?? 2;
    const tl = w2s(originX, originY + paperH); // paper top-left in screen px
    const br = w2s(originX + paperW, originY); // paper bottom-right in screen px

    const tplStore = useTemplateStore.getState();
    const tpl = tplStore.activeTemplate;
    const pcfg = tplStore.printConfig;
    const printVisible = (k: 'printLegend' | 'printCertification' | 'printNotes') =>
      pcfg[k] !== false;

    // Tiny helper — adds text inside one of the new containers.
    const mkText = (
      container: import('pixi.js').Container,
      content: string,
      style: Partial<import('pixi.js').ITextStyle>,
    ) => {
      const t = new pixi.TextClass(content, new pixi.TextStyleClass(style));
      (t as unknown as { _isTitleBlockText: boolean })._isTitleBlockText = true;
      t.resolution = res;
      // S11 — same legibility gate as `mkTBTextIn`. The legend, notes and certification blocks size
      // their text in POINTS scaled by `inchToPx`, so unlike the title block they already shrank
      // correctly with the sheet; the gate stops them rendering a smear of sub-pixel glyphs at
      // thumbnail zoom, which is both illegible and a texture per line.
      if (sheetTextSize(Number(style.fontSize ?? 0)) === null) t.visible = false;
      container.addChild(t);
      return t;
    };

    // ── LEGEND (top-left of paper) ─────────────────────────────────
    if (printVisible('printLegend')) {
      const docState = useDrawingStore.getState().document;
      const layerOrder = docState.layerOrder ?? Object.keys(docState.layers);
      const layers = layerOrder
        .map((id) => docState.layers[id])
        .filter((l): l is NonNullable<typeof l> => !!l && l.visible !== false)
        .slice(0, 8);
      if (layers.length > 0) {
        const lg = pixi.tbLegendGraphics;
        const titleFontPx = Math.max(7, 9 * (tpl.legend?.fontSize ?? 8) / 8) * inchToPx / 50;
        const rowFontPx = Math.max(6, 7 * (tpl.legend?.fontSize ?? 8) / 8) * inchToPx / 50;
        const padPx = 0.08 * inchToPx;
        const rowH = rowFontPx * 1.45;
        const widthPx = Math.min((tpl.legend?.width ?? 1.6), pw * 0.18) * inchToPx;
        const heightPx = padPx * 2 + titleFontPx * 1.4 + layers.length * rowH;
        const lx = tl.sx + (tpl.legend?.position?.x ?? 0.5) * inchToPx;
        const ly = tl.sy + (tpl.legend?.position?.y ?? 0.5) * inchToPx;
        lg.beginFill(0xffffff, 0.9);
        lg.lineStyle(0.5, 0x000000, 0.7);
        lg.drawRect(lx, ly, widthPx, heightPx);
        lg.endFill();
        // Title
        const title = mkText(pixi.tbLegendContainer, (tpl.legend?.title ?? 'LEGEND').toUpperCase(), {
          fontFamily: tpl.legend?.font ?? 'Arial',
          fontSize: titleFontPx, fontWeight: '700', fill: '#000',
        });
        title.position.set(lx + padPx, ly + padPx);
        // Rows: color swatch + layer name
        let ry = ly + padPx + titleFontPx * 1.35;
        for (const layer of layers) {
          const colorHex = layer.color ?? '#000000';
          const colorInt = parseInt(colorHex.replace('#', ''), 16) || 0;
          lg.beginFill(colorInt, 1);
          lg.lineStyle(0.3, 0x000000, 0.5);
          lg.drawRect(lx + padPx, ry + rowFontPx * 0.25, rowFontPx, rowFontPx * 0.85);
          lg.endFill();
          const t = mkText(pixi.tbLegendContainer, layer.name, {
            fontFamily: tpl.legend?.font ?? 'Arial',
            fontSize: rowFontPx, fill: '#111',
          });
          t.position.set(lx + padPx + rowFontPx * 1.6, ry);
          ry += rowH;
        }
      }
    }

    // ── NOTES (left margin, below legend) ──────────────────────────
    // Slice 226 — the surveyor-toggleable `visible` flag (default
    // true) gates the on-canvas render alongside the print toggle.
    if (printVisible('printNotes') && tpl.standardNotes?.visible !== false) {
      const noteIds = tpl.standardNotes?.selectedNoteIds ?? [];
      const customNotes = tpl.standardNotes?.customNotes ?? [];
      const stdLib = STANDARD_NOTES_LIB;
      const noteLines: string[] = [];
      for (const id of noteIds) {
        const note = stdLib.find((n) => n.id === id);
        if (note) noteLines.push(note.text);
      }
      noteLines.push(...customNotes);
      const shown = noteLines.slice(0, 6);
      if (shown.length > 0) {
        const ng = pixi.tbNotesGraphics;
        const titleFontPx = Math.max(7, 9 * (tpl.standardNotes?.fontSize ?? 8) / 8) * inchToPx / 50;
        const rowFontPx = Math.max(6, 7 * (tpl.standardNotes?.fontSize ?? 8) / 8) * inchToPx / 50;
        const padPx = 0.08 * inchToPx;
        // Slice 228 — corner-resize: live width during drag, else stored.
        const notesResize = tbResizeRef.current?.element === 'notes' ? tbResizeRef.current : null;
        const notesWidthIn = notesResize ? notesResize.liveWidthIn : (tpl.standardNotes?.width ?? 3.5);
        const widthPx = Math.min(notesWidthIn, pw * 0.28) * inchToPx;
        const innerW = widthPx - padPx * 2;
        const charPx = rowFontPx * 0.55; // rough monospace-ish approximation
        const charsPerLine = Math.max(20, Math.floor(innerW / charPx));
        let totalRows = 0;
        // S11 — wrap between words. This used to slice every `charsPerLine` characters, which put
        // "Texas State Plan / e Coordinate System", "as note / d on the plat" and "Profess / ional
        // Surveyors" on a real plat. The notes carry the basis of bearing and the monument
        // description, so a hyphenless mid-word break is the kind of thing that gets a plat sent
        // back.
        const wrapped = shown.map((line, i) => {
          const lines = wrapTextToWidth(`${i + 1}. ${line}`, charsPerLine);
          totalRows += lines.length;
          return lines;
        });
        const rowH = rowFontPx * 1.3;
        const heightPx = padPx * 2 + titleFontPx * 1.4 + totalRows * rowH + (shown.length - 1) * (rowFontPx * 0.4);
        // Slice 227 — drag-to-move: when the user is dragging the notes
        // block, render at the live cursor-tracked paper-inch position
        // so the block follows the cursor. Falls back to the stored
        // position, then the default left-margin layout.
        const notesDrag = tbDragRef.current?.element === 'notes' ? tbDragRef.current : null;
        const notesPosX = notesDrag ? notesDrag.livePosX : (tpl.standardNotes?.position?.x ?? 0.5);
        const notesPosY = notesDrag ? notesDrag.livePosY : (tpl.standardNotes?.position?.y ?? 4.5);
        const nx = tl.sx + notesPosX * inchToPx;
        const ny = tl.sy + notesPosY * inchToPx;
        ng.beginFill(0xffffff, 0.9);
        ng.lineStyle(0.5, 0x000000, 0.7);
        ng.drawRect(nx, ny, widthPx, heightPx);
        ng.endFill();
        // Slice 228 — small dark triangle at the BR corner advertises
        // the resize-handle. Renders into the block's own Graphics so
        // it shares the block's z-order; cursor flips to nwse-resize
        // when the user hovers it (see SELECT-mode hover branch).
        const handlePx = Math.max(6, 0.06 * inchToPx);
        ng.beginFill(0x000000, 0.55);
        ng.lineStyle(0);
        ng.moveTo(nx + widthPx, ny + heightPx);
        ng.lineTo(nx + widthPx - handlePx, ny + heightPx);
        ng.lineTo(nx + widthPx, ny + heightPx - handlePx);
        ng.closePath();
        ng.endFill();
        // Slice 226 — record bounds so right-click + select can hit it.
        tbBoundsRef.current.notes = { screenX: nx, screenY: ny, w: widthPx, h: heightPx };
        const title = mkText(pixi.tbNotesContainer, (tpl.standardNotes?.title ?? 'NOTES').toUpperCase(), {
          fontFamily: tpl.standardNotes?.font ?? 'Arial',
          fontSize: titleFontPx, fontWeight: '700', fill: '#000',
        });
        title.position.set(nx + padPx, ny + padPx);
        let ry = ny + padPx + titleFontPx * 1.35;
        for (const lines of wrapped) {
          for (const line of lines) {
            const t = mkText(pixi.tbNotesContainer, line, {
              fontFamily: tpl.standardNotes?.font ?? 'Arial',
              fontSize: rowFontPx, fill: '#111',
            });
            t.position.set(nx + padPx, ry);
            ry += rowH;
          }
          ry += rowFontPx * 0.4; // gap between notes
        }
      }
    }

    // ── CERTIFICATION (top-right, above the title block) ───────────
    if (printVisible('printCertification') && tpl.certification?.visible !== false) {
      const certText = tpl.certification?.certificationText?.trim() ?? '';
      if (certText) {
        const cg = pixi.tbCertificationGraphics;
        const titleFontPx = Math.max(7, 9 * (tpl.certification?.fontSize ?? 8) / 8) * inchToPx / 50;
        const bodyFontPx = Math.max(6, 7 * (tpl.certification?.fontSize ?? 8) / 8) * inchToPx / 50;
        const padPx = 0.1 * inchToPx;
        // Slice 228 — corner-resize: live width during drag, else stored.
        const certResize = tbResizeRef.current?.element === 'certification' ? tbResizeRef.current : null;
        const certWidthIn = certResize ? certResize.liveWidthIn : (tpl.certification?.width ?? 3.5);
        const widthPx = Math.min(certWidthIn, pw * 0.32) * inchToPx;
        const innerW = widthPx - padPx * 2;
        const charPx = bodyFontPx * 0.55;
        const charsPerLine = Math.max(20, Math.floor(innerW / charPx));
        // Substitute the {{vars}} the template engine knows about.
        const filled = certText
          .replace(/\{\{surveyorName\}\}/g, tpl.certification.surveyorName || '')
          .replace(/\{\{licenseNumber\}\}/g, tpl.certification.licenseNumber || '')
          .replace(/\{\{licenseState\}\}/g, tpl.certification.licenseState || '')
          .replace(/\{\{firmName\}\}/g, tpl.certification.firmName || tpl.company?.name || '');
        // S11 — the same wrapper the notes block uses. This one already broke on words; sharing it
        // removes the second copy of the rule and adds the hard-break fallback, so a long licence
        // string or URL in the certification text stops running past the block's edge.
        const lines = wrapTextToWidth(filled, charsPerLine);
        const rowH = bodyFontPx * 1.35;
        const heightPx = padPx * 2 + titleFontPx * 1.4 + lines.length * rowH;
        // Slice 227 — drag-to-move: same live-tracking convention as
        // the notes block above. The render still clamps the right
        // edge via `clampedX` below, so drag respects paper bounds.
        const certDrag = tbDragRef.current?.element === 'certification' ? tbDragRef.current : null;
        const certPosX = certDrag ? certDrag.livePosX : (tpl.certification?.position?.x ?? pw - 4);
        const certPosY = certDrag ? certDrag.livePosY : (tpl.certification?.position?.y ?? 0.5);
        const cx = tl.sx + certPosX * inchToPx;
        const cy = tl.sy + certPosY * inchToPx;
        // Clamp right edge to paper so the block doesn't drift off-sheet.
        const clampedX = Math.min(cx, br.sx - widthPx - 0.1 * inchToPx);
        cg.beginFill(0xffffff, 0.95);
        cg.lineStyle(0.5, 0x000000, 0.7);
        cg.drawRect(clampedX, cy, widthPx, heightPx);
        cg.endFill();
        // Slice 228 — BR-corner resize handle (small dark triangle).
        const certHandlePx = Math.max(6, 0.06 * inchToPx);
        cg.beginFill(0x000000, 0.55);
        cg.lineStyle(0);
        cg.moveTo(clampedX + widthPx, cy + heightPx);
        cg.lineTo(clampedX + widthPx - certHandlePx, cy + heightPx);
        cg.lineTo(clampedX + widthPx, cy + heightPx - certHandlePx);
        cg.closePath();
        cg.endFill();
        // Slice 226 — record bounds so right-click + select can hit it.
        tbBoundsRef.current.certification = { screenX: clampedX, screenY: cy, w: widthPx, h: heightPx };
        const title = mkText(pixi.tbCertificationContainer, 'CERTIFICATION', {
          fontFamily: tpl.certification?.font ?? 'Arial',
          fontSize: titleFontPx, fontWeight: '700', fill: '#000',
        });
        title.position.set(clampedX + padPx, cy + padPx);
        let ry = cy + padPx + titleFontPx * 1.35;
        for (const line of lines) {
          const t = mkText(pixi.tbCertificationContainer, line, {
            fontFamily: tpl.certification?.font ?? 'Arial',
            fontSize: bodyFontPx, fill: '#111',
          });
          t.position.set(clampedX + padPx, ry);
          ry += rowH;
        }
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────
  // Render: Title Block (bottom-right), Signature Block (bottom-left),
  //         North Arrow (top-right), and Scale Bar
  // ─────────────────────────────────────────────────────────────────
  function renderTitleBlock() {
    const pixi = pixiRef.current;
    if (!pixi) return;
    // cad-fill-rotation Slice 3 — gate the entire title-block overlay
    // (title block + scale bar + signature + north arrow + legend +
    // certification + notes) on the SURVEY-INFO layer's visible flag,
    // so toggling that layer's eye in LayerPanel hides every overlay
    // element in one shot. The overlays are paper-fixed canvas
    // graphics (not real Feature rows on the layer), so they need an
    // explicit visibility hook — without this, the SURVEY-INFO eye
    // was dead. Falls back to "visible" if the layer is missing.
    //
    // cad-survey-info-hide Slice 1 — read the LIVE document via
    // getState() (not the stale `drawingStore` hook closure). This
    // function runs from a requestAnimationFrame loop, so the
    // captured `useDrawingStore.getState().document` could hold the SURVEY-INFO
    // visibility as of the last React render — making the eye
    // toggle appear dead. `renderPaperFurniture` already reads
    // getState(); match it.
    const surveyInfoLayer = useDrawingStore.getState().document.layers['SURVEY-INFO'];
    const tbVisible = surveyInfoLayer ? surveyInfoLayer.visible !== false : true;
    pixi.titleBlockLayer.visible = tbVisible;
    if (!tbVisible) {
      // Clear hit-bounds so a hidden overlay can't capture clicks /
      // context menus when invisible.
      tbBoundsRef.current = {
        northArrow: null, titleBlock: null, scaleBar: null,
        signatureBlock: null, officialSealLabel: null,
        certification: null, notes: null,
      };
      return;
    }
    const g = pixi.titleBlockGraphics;   // shared overlay / hover graphics

    // ── Clear shared overlay graphics
    g.clear();

    // ── Clear per-element containers: destroy text children, clear graphics
    const elemContainers = [
      { ctr: pixi.tbTitleBlockContainer,    gfx: pixi.tbTitleBlockGraphics },
      { ctr: pixi.tbScaleBarContainer,      gfx: pixi.tbScaleBarGraphics },
      { ctr: pixi.tbSignatureContainer,     gfx: pixi.tbSignatureGraphics },
      { ctr: pixi.tbNorthArrowContainer,    gfx: pixi.tbNorthArrowGraphics },
      { ctr: pixi.tbLegendContainer,        gfx: pixi.tbLegendGraphics },
      { ctr: pixi.tbCertificationContainer, gfx: pixi.tbCertificationGraphics },
      { ctr: pixi.tbNotesContainer,         gfx: pixi.tbNotesGraphics },
    ] as const;
    for (const { ctr, gfx } of elemContainers) {
      gfx.clear();
      for (const child of [...ctr.children]) {
        if (child !== gfx && (child as { _isTitleBlockText?: boolean })._isTitleBlockText) {
          (child as import('pixi.js').Text).destroy();
        }
      }
    }
    // Also destroy any text directly on titleBlockLayer (legacy path)
    for (const c of [...pixi.titleBlockLayer.children]) {
      if (
        c !== g &&
        c !== pixi.tbTitleBlockContainer && c !== pixi.tbScaleBarContainer &&
        c !== pixi.tbSignatureContainer  && c !== pixi.tbNorthArrowContainer &&
        c !== pixi.tbLegendContainer     && c !== pixi.tbCertificationContainer &&
        c !== pixi.tbNotesContainer      &&
        (c as { _isTitleBlockText?: boolean })._isTitleBlockText
      ) {
        (c as import('pixi.js').Text).destroy();
      }
    }

    // Reset bounds so stale hits don't persist
    tbBoundsRef.current.northArrow      = null;
    tbBoundsRef.current.titleBlock      = null;
    tbBoundsRef.current.scaleBar        = null;
    tbBoundsRef.current.signatureBlock  = null;
    tbBoundsRef.current.officialSealLabel = null;
    // Slice 226 — paper furniture bounds reset every render. Each
    // block's render path (Notes / Cert below) re-populates these
    // when the block is visible; when hidden they stay null so the
    // hit-test correctly reports no hit.
    tbBoundsRef.current.certification = null;
    tbBoundsRef.current.notes         = null;
    // Reset editable field bounds
    tbFieldBoundsRef.current = [];

    const doc = useDrawingStore.getState().document;
    const tb  = doc.settings.titleBlock;
    // cad-survey-info-element-hide — proceed even when the title-block
    // BOX itself is hidden, so the OTHER furniture elements (scale bar /
    // signature / north arrow) can still render based on their own
    // per-element visibility flags. The title-block box, signature, and
    // north arrow are gated individually via container.visible at the
    // end of this function; the scale bar is gated inline below. (The
    // SURVEY-INFO layer eye, handled above, remains the master "hide
    // all furniture" switch.)
    if (!tb) return;

    const { paperSize, paperOrientation, drawingScale } = doc.settings;
    let [pw, ph] = PAPER_SIZE_MAP[paperSize ?? 'TABLOID'] ?? [11, 17];
    if (paperOrientation === 'LANDSCAPE') [pw, ph] = [ph, pw];
    const paperW = pw * (drawingScale ?? 50);
    const paperH = ph * (drawingScale ?? 50);
    const originX = doc.settings.paperOrigin?.x ?? 0;
    const originY = doc.settings.paperOrigin?.y ?? 0;
    const { zoom } = useViewportStore.getState();

    // Paper corners in screen space (title block layer is NOT rotated)
    const tl = w2s(originX, originY + paperH);   // paper top-left
    const br = w2s(originX + paperW, originY);   // paper bottom-right

    const inchToPx = zoom * (drawingScale ?? 50); // screen pixels per paper inch
    const margin   = 0.1 * inchToPx;
    const res      = (pixi.app.renderer as { resolution?: number }).resolution ?? 2;

    // ── Paper-adaptive sizes — prevent elements overlapping on any paper size ──
    // All values in paper-inches, clamped to fractions of paper width (pw).
    const innerGapIn = 0.20;                              // gap between bottom-band elements
    const tbWIn      = Math.min(5.5, pw * 0.47);         // title block width
    const tbHIn      = Math.min(2.2, tbWIn * 0.42);      // title block height
    // Signature block: fixed width independent of title block position.
    const marginIn   = 0.1;                               // page margin in paper-inches
    const sigBoxWIn  = 4.5;                               // fixed 4.5" — plenty of room for a signature
    const sigBoxHIn  = Math.min(1.8, ph * 0.16);          // signature box height
    const naRadiusPx = (tb.northArrowSizeIn ?? 1.5) * inchToPx * 0.44; // star radius in screen px
    // Vertical distance from star center to top of the N label
    // (N label center = starCenter - radius*(1+nOffset/radius) ≈ starCenter - radius*1.55)
    // Top of N label ≈ starCenter - radius*1.775 → use 1.78 for a clean margin.
    const NA_CENTER_OFFSET = 1.78;           // naCy = naScrTop + naRadiusPx * NA_CENTER_OFFSET
    const NA_ELEM_TOTAL_H  = naRadiusPx * 2.78; // full height: N label top → S tip
    const NA_HIT_PAD       = 7;             // hover bounding-box padding (px)

    // ── Per-element scale factors (clamped to safe range) ──────────
    const clampScale = (v: number | undefined) =>
      Math.max(TB_ELEM_SCALE_MIN, Math.min(TB_ELEM_SCALE_MAX, v ?? 1.0));
    const tbScale   = clampScale(tb.titleBlockScale);
    const sigScale  = clampScale(tb.signatureBlockScale);
    const sbScale   = clampScale(tb.scaleBarScale);
    const naScale   = clampScale(tb.northArrowScale);

    // ── Shared text helpers — route text to the right container ────
    const pixiCtx = pixi; // non-nullable capture for use in nested closures
    function mkTBTextIn(
      container: import('pixi.js').Container,
      content: string,
      style: Partial<import('pixi.js').ITextStyle>,
    ) {
      const t = new pixiCtx.TextClass(content, new pixiCtx.TextStyleClass(style));
      (t as unknown as { _isTitleBlockText: boolean })._isTitleBlockText = true;
      t.resolution = res;
      // S11 — sheet lettering is proportional to the sheet, at every zoom.
      //
      // Each size below is now the one the element's own geometry implies, with no pixel floor. The
      // floors were right in intent and wrong in scope: they kept small lettering readable, but they
      // never stopped applying, so as the sheet shrank the boxes kept shrinking and the text did
      // not. At 8% zoom the paper was a thumbnail with "SURVEY FIRM", "GRAPHIC SCALE", "Untitled
      // Drawing" and the north arrow's "N" drawn full-size on top of one another, spilling well
      // outside the paper.
      //
      // Gated here rather than at ~12 call sites because every title-block text factory funnels
      // through this one function, so a label added later cannot forget the rule. Hidden rather
      // than skipped so callers can still position/anchor the returned object unconditionally —
      // PIXI does not rasterise a Text that never renders, so the texture is not paid for either.
      if (sheetTextSize(Number(style.fontSize ?? 0)) === null) t.visible = false;
      container.addChild(t);
      return t;
    }
    // Legacy helper for code paths that haven't been updated yet
    function mkTBText(
      content: string,
      style: Partial<import('pixi.js').ITextStyle>,
    ) {
      return mkTBTextIn(pixiCtx.titleBlockLayer, content, style);
    }

    // ── Helper: apply rotation+scale to a container around its center ──
    // Setting pivot=position=center makes the container rotate and scale
    // around that screen-space point rather than its (0,0) local origin.
    function applyContainerTransform(
      ctr: import('pixi.js').Container,
      cx: number, cy: number,
      scaleFactor: number, rotationDeg: number,
    ) {
      const rotRad = (rotationDeg ?? 0) * (Math.PI / 180);
      ctr.pivot.set(cx, cy);
      ctr.position.set(cx, cy);
      ctr.scale.set(scaleFactor);
      ctr.rotation = rotRad;
    }

    // ── Helper: compute screen-space AABB of a rotated/scaled rect ──
    // Returns the smallest axis-aligned bounding box of the transformed rect.
    function rotatedAabb(
      cx: number, cy: number,   // center in screen space
      w: number, h: number,     // UN-SCALED half-extents (will be × scaleFactor)
      scaleFactor: number,
      rotationDeg: number,
    ) {
      const rotRad = (rotationDeg ?? 0) * (Math.PI / 180);
      const cos = Math.abs(Math.cos(rotRad));
      const sin = Math.abs(Math.sin(rotRad));
      const sw = w * scaleFactor;
      const sh = h * scaleFactor;
      const hw = (sw * cos + sh * sin) / 2;
      const hh = (sw * sin + sh * cos) / 2;
      return { screenX: cx - hw, screenY: cy - hh, w: hw * 2, h: hh * 2 };
    }

    // ────────────────────────────────────────────────────────────────
    // TITLE BLOCK  (bottom-right of page)
    // ────────────────────────────────────────────────────────────────
    const tbW       = tbWIn * inchToPx;
    const tbH       = tbHIn * inchToPx;
    const headerH   = Math.min(0.30, tbHIn * 0.15) * inchToPx;
    const numRows   = 4;
    const dataH     = tbH - headerH;
    const rowH      = dataH / numRows;

    // Resolve position: use live drag pos → stored pos → default bottom-right
    let tbScrLeft: number;
    let tbScrBottom: number;
    const drag = tbDragRef.current;
    if (drag?.element === 'titleBlock') {
      tbScrLeft   = tl.sx + drag.livePosX * inchToPx;
      tbScrBottom = br.sy - drag.livePosY * inchToPx;
    } else if (tb.titleBlockPos) {
      tbScrLeft   = tl.sx + tb.titleBlockPos.x * inchToPx;
      tbScrBottom = br.sy - tb.titleBlockPos.y * inchToPx;
    } else {
      tbScrLeft   = br.sx - margin - tbW;
      tbScrBottom = br.sy - margin;
    }
    const tbScrTop   = tbScrBottom - tbH;
    const tbScrRight = tbScrLeft + tbW;
    const midX       = tbScrLeft + tbW / 2;
    const halfTbW    = tbW / 2;
    const dataTop    = tbScrTop + headerH;

    // Store bounds — use AABB of the rotated rectangle
    const tbCenterX = tbScrLeft + tbW / 2;
    const tbCenterY = tbScrTop  + tbH / 2;
    tbBoundsRef.current.titleBlock = rotatedAabb(tbCenterX, tbCenterY, tbW, tbH, tbScale, tb.titleBlockRotationDeg ?? 0);
    const tbHovered  = hoveredTBElemRef.current === 'titleBlock';
    const tbDragging = drag?.element === 'titleBlock';

    // Draw title block into its dedicated container (local coords relative to container origin)
    const tbc = pixi.tbTitleBlockContainer;
    const tbg = pixi.tbTitleBlockGraphics;
    // Position the container at the element center so rotation is around the center
    applyContainerTransform(tbc, tbCenterX, tbCenterY, tbScale, tb.titleBlockRotationDeg ?? 0);
    // All drawing uses absolute screen coords — the container transform handles the rest
    const mkTBTextTB = (content: string, style: Partial<import('pixi.js').ITextStyle>) =>
      mkTBTextIn(tbc, content, style);

    // ── Outer double border ─────────────────────────────────────────
    tbg.lineStyle(2.5, 0x000000, 1);
    tbg.drawRect(tbScrLeft, tbScrTop, tbW, tbH);
    tbg.lineStyle(0.6, 0x000000, 0.55);
    tbg.drawRect(tbScrLeft + 4, tbScrTop + 4, tbW - 8, tbH - 8);

    // ── Blue hover / drag highlight ─────────────────────────────────
    if (tbHovered || tbDragging) {
      g.lineStyle(2.5, 0x0088ff, 0.9);
      g.drawRect(tbScrLeft - 4, tbScrTop - 4, tbW + 8, tbH + 8);
    }

    // ── Header bar (dark navy) ──────────────────────────────────────
    tbg.lineStyle(0);
    tbg.beginFill(0x1a2b4a, 1);
    tbg.drawRect(tbScrLeft, tbScrTop, tbW, headerH);
    tbg.endFill();
    // Accent line under header
    tbg.lineStyle(1.5, 0x3d6ea6, 0.9);
    tbg.moveTo(tbScrLeft,  tbScrTop + headerH);
    tbg.lineTo(tbScrRight, tbScrTop + headerH);

    // Firm name (white, bold) OR firm logo (when uploaded) —
    // left side of header. The logo lives in `useUIStore` so
    // it applies firm-wide on every drawing; when present we
    // draw the image instead of the text.
    const firmLogoUrl = useUIStore.getState().firmLogoDataUrl;
    const hFontSz  = headerH * 0.52;   // S11: no pixel floor — see mkTBTextIn
    const headerSplitX = tbScrLeft + tbW * 0.55;
    if (!firmLogoUrl) {
      // Tear down any prior logo sprite so a remove-from-Settings
      // takes effect on the next render.
      if (pixi.tbLogoSprite) {
        const parent = pixi.tbLogoSprite.parent;
        if (parent) parent.removeChild(pixi.tbLogoSprite);
        pixi.tbLogoSprite = null;
        pixi.tbLogoTextureKey = null;
      }
      const firmTxt  = mkTBTextTB((tb.firmName || 'SURVEY FIRM').toUpperCase(), {
        fontFamily: 'Arial', fontSize: hFontSz, fill: 0xffffff,
        fontWeight: 'bold', letterSpacing: 2,
      });
      firmTxt.anchor.set(0, 0.5);
      firmTxt.position.set(tbScrLeft + 10, tbScrTop + headerH / 2);
    } else {
      // Logo render — reuse a single Sprite, swap the texture
      // when the data URL changes. Keep ~6 px of padding on
      // every side so the logo doesn't kiss the header edges.
      try {
        if (pixi.tbLogoTextureKey !== firmLogoUrl) {
          const tex = pixi.TextureClass.from(firmLogoUrl);
          if (!pixi.tbLogoSprite) {
            pixi.tbLogoSprite = new pixi.SpriteClass(tex);
            pixi.tbLogoSprite.anchor.set(0, 0.5);
            tbc.addChild(pixi.tbLogoSprite);
          } else {
            pixi.tbLogoSprite.texture = tex;
          }
          pixi.tbLogoTextureKey = firmLogoUrl;
        } else if (pixi.tbLogoSprite && pixi.tbLogoSprite.parent !== tbc) {
          // Container was rebuilt — re-attach the sprite
          tbc.addChild(pixi.tbLogoSprite);
        }
        const sprite = pixi.tbLogoSprite!;
        const tex = sprite.texture;
        const padY = 6;
        const padX = 10;
        const maxLogoH = headerH - padY * 2;
        const maxLogoW = (headerSplitX - tbScrLeft) - padX * 2;
        const texW = Math.max(1, tex.width || 1);
        const texH = Math.max(1, tex.height || 1);
        const fit = Math.min(maxLogoW / texW, maxLogoH / texH);
        sprite.scale.set(fit, fit);
        sprite.position.set(tbScrLeft + padX, tbScrTop + headerH / 2);
      } catch {
        // Texture failed to load — fall back to firm-name text
        // so the title block still has a header label.
        const firmTxt  = mkTBTextTB((tb.firmName || 'SURVEY FIRM').toUpperCase(), {
          fontFamily: 'Arial', fontSize: hFontSz, fill: 0xffffff,
          fontWeight: 'bold', letterSpacing: 2,
        });
        firmTxt.anchor.set(0, 0.5);
        firmTxt.position.set(tbScrLeft + 10, tbScrTop + headerH / 2);
      }
    }
    // Track header fields for click-to-edit (split the header roughly in half)
    const tbHeaderXform = { cx: tbCenterX, cy: tbCenterY, scale: tbScale, rot: (tb.titleBlockRotationDeg ?? 0) * (Math.PI / 180) };
    tbFieldBoundsRef.current.push({ key: 'firmName',   label: 'Firm Name',   editValue: tb.firmName   || '', screenX: tbScrLeft,    screenY: tbScrTop, w: headerSplitX - tbScrLeft,  h: headerH, xform: tbHeaderXform });
    tbFieldBoundsRef.current.push({ key: 'surveyType', label: 'Survey Type', editValue: tb.surveyType || '', screenX: headerSplitX, screenY: tbScrTop, w: tbScrRight - headerSplitX, h: headerH, xform: tbHeaderXform });

    // Right subtitle (italic, muted blue) — survey type
    const subTxt = mkTBTextTB((tb.surveyType || 'BOUNDARY SURVEY').toUpperCase(), {
      fontFamily: 'Arial', fontSize: hFontSz * 0.70,   // S11: no pixel floor
      fill: 0x6a9fcc, fontStyle: 'italic', letterSpacing: 0.5,
    });
    subTxt.anchor.set(1, 0.5);
    subTxt.position.set(tbScrRight - 10, tbScrTop + headerH / 2);

    // ── Horizontal row dividers ─────────────────────────────────────
    tbg.lineStyle(1, 0x000000, 0.85);
    for (let i = 1; i < numRows; i++) {
      const ry = dataTop + i * rowH;
      tbg.moveTo(tbScrLeft, ry);
      tbg.lineTo(tbScrRight, ry);
    }

    // ── Vertical mid-divider ────────────────────────────────────────
    tbg.lineStyle(0.75, 0x000000, 0.7);
    tbg.moveTo(midX, dataTop);
    tbg.lineTo(midX, tbScrBottom);

    // ── Field-cell renderer — draws label + value and registers editable bounds ─
    // editValue: the value pre-filled in the editor (defaults to displayValue when omitted)
    const fl = tb.fieldLabels ?? {};
    function drawCell(
      defaultLabel: string,
      displayValue: string,
      storeKey: keyof import('@/lib/cad/types').TitleBlockConfig,
      cellLeft: number,
      cellTop: number,
      cellW: number,
      cellH: number,
      editValue?: string,
    ) {
      // Allow custom label override
      const flKey = ({
        'PROJECT':        'project',
        'JOB NO.':        'jobNo',
        'CLIENT / OWNER': 'client',
        'DATE':           'date',
        'PREPARED BY':    'preparedBy',
        'LICENSE NO.':    'licenseNo',
        'SCALE':          'scale',
        'SHEET':          'sheet',
      } as Record<string, keyof NonNullable<typeof fl>>)[defaultLabel];
      const label = (flKey && fl[flKey]) ? fl[flKey]! : defaultLabel;

      const pad   = 6;
      const lblSz = cellH * 0.26;   // S11: no pixel floor
      const valSz = cellH * 0.42;   // S11: no pixel floor
      const lbl = mkTBTextTB(label.toUpperCase(), {
        fontFamily: 'Arial', fontSize: lblSz, fill: 0x3a5f8a,
        fontWeight: 'bold', letterSpacing: 0.5,
      });
      lbl.position.set(cellLeft + pad, cellTop + 4);
      const val = mkTBTextTB(displayValue || '—', {
        fontFamily: 'Arial', fontSize: valSz,
        fill: displayValue ? 0x111111 : 0xaaaaaa,
        fontWeight: displayValue ? 'bold' : 'normal',
        wordWrap: true, wordWrapWidth: cellW - pad * 2,
      });
      val.position.set(cellLeft + pad, cellTop + lblSz + 6);
      // Register bounds for click-to-edit; editValue is what gets pre-filled in the input
      tbFieldBoundsRef.current.push({
        key: storeKey, label,
        screenX: cellLeft, screenY: cellTop, w: cellW, h: cellH,
        editValue: editValue ?? displayValue,
        xform: { cx: tbCenterX, cy: tbCenterY, scale: tbScale, rot: (tb.titleBlockRotationDeg ?? 0) * (Math.PI / 180) },
      });
    }

    const ds         = drawingScale ?? 50;
    // Always show the live scale derived from drawingScale so the SCALE field
    // can never drift from the graphic scale bar (which is also drawn from ds).
    // A stored numeric override ("1\" = N'") is ignored in favour of the live
    // value; only a genuinely custom non-numeric label (e.g. "NOT TO SCALE")
    // is shown verbatim.
    const customScale = (tb.scaleLabel ?? '').trim();
    const scaleLabel  = (customScale === '' || /^1"\s*=\s*\d+(?:\.\d+)?'$/.test(customScale))
      ? `1" = ${ds}'`
      : customScale;

    drawCell('PROJECT',        tb.projectName     || doc.name || '', 'projectName',     tbScrLeft, dataTop,             halfTbW, rowH);
    drawCell('JOB NO.',        tb.projectNumber   || '', 'projectNumber',   midX,      dataTop,             halfTbW, rowH);
    drawCell('CLIENT / OWNER', tb.clientName      || '', 'clientName',      tbScrLeft, dataTop + rowH,      halfTbW, rowH);
    drawCell('DATE',           tb.surveyDate      || '', 'surveyDate',      midX,      dataTop + rowH,      halfTbW, rowH);
    drawCell('PREPARED BY',    tb.surveyorName    || '', 'surveyorName',    tbScrLeft, dataTop + 2 * rowH,  halfTbW, rowH);
    drawCell('LICENSE NO.',    tb.surveyorLicense || '', 'surveyorLicense', midX,      dataTop + 2 * rowH,  halfTbW, rowH);
    // SCALE: display the resolved label but pre-fill editor with the stored value so
    // clearing the field restores auto-computed behaviour (tb.scaleLabel === '').
    drawCell('SCALE', scaleLabel, 'scaleLabel', tbScrLeft, dataTop + 3 * rowH, halfTbW, rowH, tb.scaleLabel || '');
    // SHEET: display "X OF Y" composite but only the sheet number is edited here;
    // total sheets can be changed via the sidebar panel.
    drawCell(
      'SHEET', `${tb.sheetNumber || '1'} OF ${tb.totalSheets || '1'}`, 'sheetNumber',
      midX, dataTop + 3 * rowH, halfTbW, rowH, tb.sheetNumber || '',
    );

    // ────────────────────────────────────────────────────────────────
    // SIGNATURE / SEAL BLOCK  (bottom-left of page, draggable)
    // ────────────────────────────────────────────────────────────────
    const sigBoxW  = sigBoxWIn * inchToPx;
    const sigBoxH  = sigBoxHIn * inchToPx;
    // Make the seal column a true square: width equals the full box height.
    const sealColW = sigBoxH;

    // ── Resolve position: drag → stored → default bottom-left ──────
    let sigLeft: number;
    let sigTop:  number;
    if (drag?.element === 'signatureBlock') {
      sigLeft = tl.sx + drag.livePosX * inchToPx;
      sigTop  = br.sy - drag.livePosY * inchToPx - sigBoxH;
    } else if (tb.signatureBlockPos) {
      sigLeft = tl.sx + tb.signatureBlockPos.x * inchToPx;
      sigTop  = br.sy - tb.signatureBlockPos.y * inchToPx - sigBoxH;
    } else {
      sigLeft = tl.sx + margin;
      sigTop  = br.sy - margin - sigBoxH;
    }

    // Apply signature-block container transform
    const sigCenterX = sigLeft + sigBoxW / 2;
    const sigCenterY = sigTop  + sigBoxH / 2;
    applyContainerTransform(pixi.tbSignatureContainer, sigCenterX, sigCenterY, sigScale, tb.signatureBlockRotationDeg ?? 0);
    const mkTBTextSig = (content: string, style: Partial<import('pixi.js').ITextStyle>) =>
      mkTBTextIn(pixi.tbSignatureContainer, content, style);
    const sigg = pixi.tbSignatureGraphics;

    // Store signature block bounds (AABB of rotated rectangle)
    tbBoundsRef.current.signatureBlock = rotatedAabb(sigCenterX, sigCenterY, sigBoxW, sigBoxH, sigScale, tb.signatureBlockRotationDeg ?? 0);
    // Record the exact paper-inch bottom-left the block was drawn at so a drag
    // begins from here regardless of scale/rotation (the AABB is wider than the
    // box once scaled, so deriving the origin from it would shift the block).
    tbSigPaperPosRef.current = {
      x: (sigLeft - tl.sx) / inchToPx,
      y: (br.sy - sigTop - sigBoxH) / inchToPx,
    };
    const sigHovered  = hoveredTBElemRef.current === 'signatureBlock';
    const sigDragging = drag?.element === 'signatureBlock';

    // Outer double border
    sigg.lineStyle(2, 0x000000, 1);
    sigg.drawRect(sigLeft, sigTop, sigBoxW, sigBoxH);
    sigg.lineStyle(0.5, 0x000000, 0.5);
    sigg.drawRect(sigLeft + 3, sigTop + 3, sigBoxW - 6, sigBoxH - 6);

    // ── Blue hover / drag highlight ─────────────────────────────────
    if (sigHovered || sigDragging) {
      g.lineStyle(2.5, 0x0088ff, 0.9);
      g.drawRect(sigLeft - 4, sigTop - 4, sigBoxW + 8, sigBoxH + 8);
    }

    // Seal column divider
    sigg.lineStyle(1, 0x000000, 0.85);
    sigg.moveTo(sigLeft + sealColW, sigTop);
    sigg.lineTo(sigLeft + sealColW, sigTop + sigBoxH);

    // Signature line in right column at ~40% height – leaves more room above for the actual signature
    // and more space below for the date write-in area
    const sigLineX1 = sigLeft + sealColW + 8;
    const sigLineX2 = sigLeft + sigBoxW  - 8;
    const sigLineY  = sigTop  + sigBoxH  * 0.40;
    sigg.lineStyle(1, 0x000000, 1);
    sigg.moveTo(sigLineX1, sigLineY);
    sigg.lineTo(sigLineX2, sigLineY);

    // Font sizes relative to box height, with sensible floor values
    const sLblSz = sigBoxH * 0.12;   // S11: no pixel floor

    // ── "OFFICIAL SEAL" label — centered vertically in seal column ────
    const sCx = sigLeft + sealColW / 2;
    const officialSealDefaultX = sCx;
    const officialSealDefaultY = sigTop + sigBoxH * 0.5;
    let officialSealRenderX: number;
    let officialSealRenderY: number;
    if (drag?.element === 'officialSealLabel') {
      officialSealRenderX = tl.sx + drag.livePosX * inchToPx;
      officialSealRenderY = br.sy - drag.livePosY * inchToPx;
    } else if (tb.officialSealLabelPos) {
      officialSealRenderX = tl.sx + tb.officialSealLabelPos.x * inchToPx;
      officialSealRenderY = br.sy - tb.officialSealLabelPos.y * inchToPx;
    } else {
      officialSealRenderX = officialSealDefaultX;
      officialSealRenderY = officialSealDefaultY;
    }

    const officialSealHovered  = hoveredTBElemRef.current === 'officialSealLabel';
    const officialSealDragging = drag?.element === 'officialSealLabel';
    const sealUrl = tb.sealImageDataUrl ?? null;

    if (sealUrl) {
      // Render the uploaded square seal image, fit to the seal column.
      try {
        if (pixi.tbSealTextureKey !== sealUrl) {
          const tex = pixi.TextureClass.from(sealUrl);
          if (!pixi.tbSealSprite) {
            pixi.tbSealSprite = new pixi.SpriteClass(tex);
            pixi.tbSealSprite.anchor.set(0.5, 0.5);
            pixi.tbSignatureContainer.addChild(pixi.tbSealSprite);
          } else {
            pixi.tbSealSprite.texture = tex;
          }
          pixi.tbSealTextureKey = sealUrl;
        } else if (pixi.tbSealSprite && pixi.tbSealSprite.parent !== pixi.tbSignatureContainer) {
          pixi.tbSignatureContainer.addChild(pixi.tbSealSprite);
        }
        const sprite = pixi.tbSealSprite!;
        const boxPx = Math.max(8, Math.min(sealColW, sigBoxH) - 12);
        const tw = Math.max(1, sprite.texture.width || 1);
        const th = Math.max(1, sprite.texture.height || 1);
        const sc = boxPx / Math.max(tw, th);
        sprite.width = tw * sc;
        sprite.height = th * sc;
        sprite.position.set(sCx, sigTop + sigBoxH * 0.5);
        sprite.visible = true;
      } catch { /* invalid data URL — ignore */ }
    } else if (pixi.tbSealSprite) {
      // Seal removed — tear down the sprite so the placeholder text returns.
      const parent = pixi.tbSealSprite.parent;
      if (parent) parent.removeChild(pixi.tbSealSprite);
      pixi.tbSealSprite = null;
      pixi.tbSealTextureKey = null;
    }

    if (!sealUrl) {
      const osTxt = mkTBTextSig('OFFICIAL\nSEAL', {
        fontFamily: 'Arial', fontSize: sLblSz, fill: 0x555555, letterSpacing: 0.3,
        fontWeight: 'bold',
        align: 'center',
      });
      osTxt.anchor.set(0.5, 0.5);
      osTxt.position.set(officialSealRenderX, officialSealRenderY);
    }

    // Hit bounds — clicking the seal area uploads/replaces the seal image.
    const sealBoxPx = Math.min(sealColW, sigBoxH);
    const osTxtW = sealUrl ? sealBoxPx : Math.min(sealColW, sLblSz * 8);
    const osTxtH = sealUrl ? sealBoxPx : sLblSz * 2.5;
    const osCx   = sealUrl ? sCx : officialSealRenderX;
    const osCy   = sealUrl ? sigTop + sigBoxH * 0.5 : officialSealRenderY;
    const osHitX = osCx - osTxtW / 2 - 4;
    const osHitY = osCy - osTxtH / 2 - 4;
    tbBoundsRef.current.officialSealLabel = { screenX: osHitX, screenY: osHitY, w: osTxtW + 8, h: osTxtH + 8 };
    if (officialSealHovered || officialSealDragging) {
      g.lineStyle(1.5, 0x0088ff, 0.85);
      g.drawRect(osHitX, osHitY, osTxtW + 8, osTxtH + 8);
    }

    // ── "AUTHORIZED SIGNATURE" — single-line label directly below the signature line ──
    const authFontSz   = sLblSz * 0.88;   // S11: no pixel floor
    const authLabelY   = sigLineY + 4;
    const authTxt = mkTBTextSig('AUTHORIZED SIGNATURE', {
      fontFamily: 'Arial', fontSize: authFontSz, fill: 0x2c4a6e,
      fontWeight: 'bold', letterSpacing: 0.3, align: 'left',
    });
    authTxt.anchor.set(0, 0);
    authTxt.position.set(sigLineX1, authLabelY);

    // ── Date write-in line ──────────────────────────────────────────────────
    // Sits at ~82% of the box height, giving clear space below the sig line
    const dateLineY  = sigTop + sigBoxH * 0.82;
    sigg.lineStyle(1, 0x000000, 1);
    sigg.moveTo(sigLineX1, dateLineY);
    sigg.lineTo(sigLineX2, dateLineY);

    // Editable date value written above the line.
    if (tb.signatureDate) {
      const dvTxt = mkTBTextSig(tb.signatureDate, {
        fontFamily: 'Arial', fontSize: sLblSz * 0.95, fill: 0x111111,   // S11: no pixel floor
      });
      dvTxt.anchor.set(0, 1);
      dvTxt.position.set(sigLineX1 + 2, dateLineY - 2);
    }
    // Register the date line as a click-to-edit field (handled by the same
    // signature-block click → hitTestTBField flow as the main title block).
    // The bounds are in the signature container's local space; the xform maps
    // a screen click back through the block's scale/rotation so the band stays
    // aligned with the visible date line.
    {
      const dvBandH = sLblSz * 1.6;   // S11: no pixel floor
      tbFieldBoundsRef.current.push({
        key: 'signatureDate', label: 'Date',
        editValue: tb.signatureDate || '',
        screenX: sigLineX1, screenY: dateLineY - dvBandH - 2,
        w: sigLineX2 - sigLineX1, h: dvBandH + 4,
        xform: { cx: sigCenterX, cy: sigCenterY, scale: sigScale, rot: (tb.signatureBlockRotationDeg ?? 0) * (Math.PI / 180) },
      });
    }

    // ── "DATE" label below the date line ──────────────────────────────────
    const dateLblSz = sLblSz * 0.80;   // S11: no pixel floor
    const dateLbl = mkTBTextSig('DATE', {
      fontFamily: 'Arial', fontSize: dateLblSz, fill: 0x555555, fontWeight: 'bold',
    });
    dateLbl.anchor.set(0, 0);
    dateLbl.position.set(sigLineX1, dateLineY + 4);

    // ────────────────────────────────────────────────────────────────
    // NORTH ARROW  (top-right, no box — just the star + "N" label)
    // ────────────────────────────────────────────────────────────────
    // Uses named constants NA_CENTER_OFFSET, NA_ELEM_TOTAL_H, NA_HIT_PAD defined above.
    // Apply naScale to the radius so the entire arrow grows/shrinks proportionally.
    const naRadiusScaled = naRadiusPx * naScale;
    const NA_ELEM_TOTAL_H_SC = naRadiusScaled * 2.78;
    const naElemW  = naRadiusScaled * 2.0;

    let naScrLeft: number;
    let naScrTop: number;
    if (drag?.element === 'northArrow') {
      naScrLeft = tl.sx + drag.livePosX * inchToPx;
      naScrTop  = br.sy - (drag.livePosY * inchToPx + NA_ELEM_TOTAL_H_SC);
    } else if (tb.northArrowPos) {
      naScrLeft = tl.sx + tb.northArrowPos.x * inchToPx;
      naScrTop  = br.sy - (tb.northArrowPos.y * inchToPx + NA_ELEM_TOTAL_H_SC);
    } else {
      // Default: top-right, N label sits just inside the top margin
      naScrLeft = br.sx - margin - naElemW;
      naScrTop  = tl.sy + margin;
    }

    // Star center — N label is above the center, so offset down by NA_CENTER_OFFSET × radius
    const naCx   = naScrLeft + naRadiusScaled;
    const naCy   = naScrTop  + naRadiusScaled * NA_CENTER_OFFSET;

    // Apply north arrow container transform (rotation is handled inside drawNorthArrow itself, so
    // only use the container for scale — rotation offset applied at arrow draw time)
    const nac = pixi.tbNorthArrowContainer;
    // NOTE: naScale already applied to naRadiusScaled; we set container scale to 1 to avoid double-scaling.
    // Container position is set to (0,0) — the north arrow is drawn at its natural position.
    nac.pivot.set(0, 0);
    nac.position.set(0, 0);
    nac.scale.set(1);
    nac.rotation = 0;
    const mkTBTextNA = (content: string, style: Partial<import('pixi.js').ITextStyle>) =>
      mkTBTextIn(nac, content, style);
    const nag = pixi.tbNorthArrowGraphics;

    tbBoundsRef.current.northArrow = {
      screenX: naScrLeft - NA_HIT_PAD, screenY: naScrTop - NA_HIT_PAD,
      w: naElemW + 2 * NA_HIT_PAD, h: NA_ELEM_TOTAL_H_SC + 2 * NA_HIT_PAD,
    };
    const naHovered  = hoveredTBElemRef.current === 'northArrow';
    const naDragging = drag?.element === 'northArrow';

    // Blue hover highlight — rect around the floating element
    if (naHovered || naDragging) {
      g.lineStyle(2, 0x0088ff, 0.85);
      g.drawRect(
        naScrLeft - NA_HIT_PAD, naScrTop - NA_HIT_PAD,
        naElemW + 2 * NA_HIT_PAD, NA_ELEM_TOTAL_H_SC + 2 * NA_HIT_PAD,
      );
    }

    // Draw star + N label (drawNorthArrow places "N" above the north tip)
    const rotDeg   = doc.settings.drawingRotationDeg ?? 0;
    const rotOffset = tb.northArrowRotationOffsetDeg ?? 0;
    const arrowRad = ((rotDeg + rotOffset) * Math.PI) / 180;
    drawNorthArrow(nag, naCx, naCy, naRadiusScaled, arrowRad,
      tb.northArrowStyle ?? 'STARR', pixi, mkTBTextNA);
    // NOTE: no separate "NORTH" label — just the N inside drawNorthArrow

    // ────────────────────────────────────────────────────────────────
    // GRAPHIC SCALE BAR  (default: centered above the title block)
    // ────────────────────────────────────────────────────────────────
    if (tb.scaleBarVisible !== false) {
      const gapPx          = innerGapIn * inchToPx;
      const hasCustomSbPos = !!(drag?.element === 'scaleBar' || tb.scaleBarPos);

      // Constrain target length to title block width for the default position
      const MIN_SCALE_BAR_WIDTH_IN      = 0.5; // minimum bar width if space is very tight
      const SCALE_BAR_AVAIL_SPACE_RATIO = 0.90; // use 90% of title block width
      const availSbPx = Math.max(tbW * SCALE_BAR_AVAIL_SPACE_RATIO, MIN_SCALE_BAR_WIDTH_IN * inchToPx);

      // Constrain target length to available space for default positions
      const userTargetLenIn = tb.scaleBarLengthIn ?? 2.0;
      const effectiveLenIn  = hasCustomSbPos
        ? userTargetLenIn
        : Math.min(userTargetLenIn, (availSbPx) / inchToPx);

      // Find a nice segment length (round number of feet/world units)
      const targetWorldFt = effectiveLenIn * ds;
      const niceSteps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
      const numSegs   = Math.max(2, Math.min(8, tb.scaleBarSegments ?? 4));
      const rawSeg    = targetWorldFt / numSegs;
      let segFt       = niceSteps[0];
      for (const s of niceSteps) { if (s <= rawSeg) segFt = s; }
      const totalFt   = segFt * numSegs;
      const barLenPx  = (totalFt / ds) * inchToPx;
      const barH      = 0.12 * inchToPx;   // S11: no pixel floor — the BOX must shrink with the sheet too
      const lblAboveH = 0.20 * inchToPx;   // S11: no pixel floor
      const lblBelowH = 0.22 * inchToPx;   // S11: no pixel floor (was 12px; slightly more room below for units label)
      const sbTotalH  = lblAboveH + barH + lblBelowH + 4; // bar + labels above & below

      let sbScrLeft: number;
      let sbScrBottom: number;
      if (drag?.element === 'scaleBar') {
        sbScrLeft   = tl.sx + drag.livePosX * inchToPx;
        sbScrBottom = br.sy - drag.livePosY * inchToPx;
      } else if (tb.scaleBarPos) {
        sbScrLeft   = tl.sx + tb.scaleBarPos.x * inchToPx;
        sbScrBottom = br.sy - tb.scaleBarPos.y * inchToPx;
      } else {
        // Default: centered above the title block with a small gap
        sbScrLeft   = tbScrLeft + (tbW - barLenPx) / 2;
        sbScrBottom = tbScrTop - gapPx;
      }

      const sbScrTop = sbScrBottom - sbTotalH;
      const barTop   = sbScrTop + lblAboveH + 4;

      // Apply scale-bar container transform
      const sbCenterX = sbScrLeft + barLenPx / 2;
      const sbCenterY = sbScrTop  + sbTotalH / 2;
      applyContainerTransform(pixi.tbScaleBarContainer, sbCenterX, sbCenterY, sbScale, tb.scaleBarRotationDeg ?? 0);
      const sbc = pixi.tbScaleBarContainer;
      const sbg = pixi.tbScaleBarGraphics;
      const mkTBTextSB = (content: string, style: Partial<import('pixi.js').ITextStyle>) =>
        mkTBTextIn(sbc, content, style);

      tbBoundsRef.current.scaleBar = rotatedAabb(sbCenterX, sbCenterY, barLenPx, sbTotalH, sbScale, tb.scaleBarRotationDeg ?? 0);
      const sbHovered  = hoveredTBElemRef.current === 'scaleBar';
      const sbDragging = drag?.element === 'scaleBar';

      // Blue hover highlight
      if (sbHovered || sbDragging) {
        g.lineStyle(2.5, 0x0088ff, 0.9);
        g.drawRect(sbScrLeft - 5, sbScrTop - 5, barLenPx + 10, sbTotalH + 10);
      }

      // "GRAPHIC SCALE" label above
      const gsLblSz = barH * 0.9;   // S11: no pixel floor
      const gsTxt = mkTBTextSB('GRAPHIC SCALE', {
        fontFamily: 'Arial', fontSize: gsLblSz, fill: 0x111111, fontWeight: 'bold', letterSpacing: 0.5,
      });
      gsTxt.anchor.set(0.5, 1);
      gsTxt.position.set(sbScrLeft + barLenPx / 2, barTop - 3);

      // Checkered bar segments
      const segPx = barLenPx / numSegs;
      for (let i = 0; i < numSegs; i++) {
        const segLeft = sbScrLeft + i * segPx;
        const fill    = i % 2 === 0 ? 0x000000 : 0xffffff;
        sbg.lineStyle(0);
        sbg.beginFill(fill, 1);
        sbg.drawRect(segLeft, barTop, segPx, barH);
        sbg.endFill();
      }
      // Outer border around entire bar
      sbg.lineStyle(1, 0x000000, 1);
      sbg.drawRect(sbScrLeft, barTop, barLenPx, barH);
      // Segment dividers
      sbg.lineStyle(0.5, 0x000000, 0.7);
      for (let i = 1; i < numSegs; i++) {
        const divX = sbScrLeft + i * segPx;
        sbg.moveTo(divX, barTop);
        sbg.lineTo(divX, barTop + barH);
      }

      // Tick marks + distance labels below bar
      const tickH   = barH * 0.5;
      const lblBelowSz = barH * 0.85;   // S11: no pixel floor
      sbg.lineStyle(0.75, 0x000000, 1);
      for (let i = 0; i <= numSegs; i++) {
        const tickX = sbScrLeft + i * segPx;
        sbg.moveTo(tickX, barTop + barH);
        sbg.lineTo(tickX, barTop + barH + tickH);
        const distFt   = i * segFt;
        const distLabel = distFt >= 1000
          ? `${Math.round(distFt / 1000 * 10) / 10}K`
          : String(distFt);
        const lbl = mkTBTextSB(distLabel, {
          fontFamily: 'Arial', fontSize: lblBelowSz, fill: 0x111111,
        });
        lbl.anchor.set(0.5, 0);
        lbl.position.set(tickX, barTop + barH + tickH + 1);
      }

      // Units label — right of bar, italic
      const unitsLabel = ` ${(tb.scaleBarUnits ?? 'FEET').trim() || 'FEET'}`;
      const unitsLbl = mkTBTextSB(unitsLabel, {
        fontFamily: 'Arial', fontSize: lblBelowSz, fill: 0x444444, fontStyle: 'italic',
      });
      unitsLbl.anchor.set(0, 0);
      unitsLbl.position.set(sbScrLeft + barLenPx + 6, barTop + barH + tickH + 1);
    }

    // cad-survey-info-element-hide — apply each default furniture
    // element's OWN visibility flag by toggling its container, so the
    // surveyor can hide the title block box / signature / scale bar /
    // north arrow individually from the Layers panel (independent of
    // the SURVEY-INFO layer eye, which already hid them all at once).
    // Undefined flag = visible. We also null the hit-bounds of any
    // hidden element so an invisible overlay can't capture clicks or
    // context menus.
    const tbBoxVisible = tb.visible !== false;
    const sigVisible   = tb.signatureBlockVisible !== false;
    const naVisible    = tb.northArrowVisible !== false;
    pixi.tbTitleBlockContainer.visible = tbBoxVisible;
    pixi.tbSignatureContainer.visible  = sigVisible;
    pixi.tbNorthArrowContainer.visible = naVisible;
    if (!tbBoxVisible) tbBoundsRef.current.titleBlock = null;
    if (!sigVisible) {
      tbBoundsRef.current.signatureBlock = null;
      tbBoundsRef.current.officialSealLabel = null;
    }
    if (!naVisible) tbBoundsRef.current.northArrow = null;
  }

  // ─────────────────────────────────────────────────────────────────
  // Draw a north arrow symbol into graphics g, centered at (cx, cy)
  // ─────────────────────────────────────────────────────────────────
  function drawNorthArrow(
    g: import('pixi.js').Graphics,
    cx: number,
    cy: number,
    radius: number,
    rotRad: number,
    style: string,
    pixi: NonNullable<typeof pixiRef.current>,
    mkTBText?: (content: string, style: Partial<import('pixi.js').ITextStyle>) => import('pixi.js').Text,
  ) {
    const cos = Math.cos(rotRad);
    const sin = Math.sin(rotRad);
    // "up" direction after rotation (screen-up = -y, rotated by rotRad)
    const ux = -sin;
    const uy = -cos;
    const tipX  = cx + ux * radius;
    const tipY  = cy + uy * radius;
    const baseX = cx - ux * radius * 0.9;
    const baseY = cy - uy * radius * 0.9;
    const px =  uy;   // perpendicular
    const py = -ux;

    g.lineStyle(0);

    if (style === 'SIMPLE') {
      g.lineStyle(1.5, 0x000000, 1);
      g.moveTo(baseX, baseY);
      g.lineTo(tipX, tipY);
      const hx = cx + ux * radius * 0.6;
      const hy = cy + uy * radius * 0.6;
      const bw = radius * 0.22;
      g.moveTo(tipX, tipY); g.lineTo(hx + px * bw, hy + py * bw);
      g.moveTo(tipX, tipY); g.lineTo(hx - px * bw, hy - py * bw);

    } else if (style === 'TRADITIONAL') {
      const bw = radius * 0.28;
      g.beginFill(0x000000, 1);
      g.moveTo(tipX, tipY); g.lineTo(cx + px * bw, cy + py * bw);
      g.lineTo(baseX, baseY); g.closePath(); g.endFill();
      g.beginFill(0xffffff, 1);
      g.moveTo(tipX, tipY); g.lineTo(cx - px * bw, cy - py * bw);
      g.lineTo(baseX, baseY); g.closePath(); g.endFill();
      g.lineStyle(1, 0x000000, 1);
      g.drawCircle(cx, cy, radius * 0.12);

    } else if (style === 'COMPASS_ROSE') {
      for (let i = 0; i < 4; i++) {
        const a    = rotRad + (i * Math.PI) / 2;
        const tx   = cx - Math.sin(a) * radius;
        const ty   = cy - Math.cos(a) * radius;
        const bx   = cx + Math.sin(a) * radius * 0.3;
        const by   = cy + Math.cos(a) * radius * 0.3;
        const pw2  = radius * 0.18;
        const px2  =  Math.cos(a);
        const py2  = -Math.sin(a);
        const fill = i === 0 ? 0x000000 : 0x888888;
        g.beginFill(fill, 1);
        g.moveTo(tx, ty);
        g.lineTo(cx + px2 * pw2, cy + py2 * pw2);
        g.lineTo(bx, by);
        g.lineTo(cx - px2 * pw2, cy - py2 * pw2);
        g.closePath(); g.endFill();
      }
      g.lineStyle(1, 0x000000, 1);
      g.drawCircle(cx, cy, radius * 0.15);

    } else if (style === 'STARR') {
      // ── STARR 8-pointed star compass ─────────────────────────────
      // Intercardinal points (NE/SE/SW/NW) — drawn first (back layer)
      for (let i = 0; i < 4; i++) {
        const a   = rotRad + Math.PI / 4 + (i * Math.PI) / 2;
        const ax  = -Math.sin(a);
        const ay  = -Math.cos(a);
        const bx2 =  Math.cos(a);
        const by2 = -Math.sin(a);
        const tipX2  = cx + ax * radius * 0.60;
        const tipY2  = cy + ay * radius * 0.60;
        const baseX2 = cx - ax * radius * 0.22;
        const baseY2 = cy - ay * radius * 0.22;
        const hw = radius * 0.15;
        g.lineStyle(0);
        g.beginFill(0xcccccc, 1);
        g.moveTo(tipX2, tipY2);
        g.lineTo(cx + bx2 * hw, cy + by2 * hw);
        g.lineTo(baseX2, baseY2);
        g.lineTo(cx - bx2 * hw, cy - by2 * hw);
        g.closePath(); g.endFill();
        g.lineStyle(0.5, 0x888888, 0.8);
        g.moveTo(tipX2, tipY2); g.lineTo(cx + bx2 * hw, cy + by2 * hw);
        g.moveTo(tipX2, tipY2); g.lineTo(cx - bx2 * hw, cy - by2 * hw);
        g.lineStyle(0);
      }
      // Cardinal points (N/S/E/W) — classic split-blade (half black / half white)
      for (let i = 0; i < 4; i++) {
        const a    = rotRad + (i * Math.PI) / 2;
        const ax   = -Math.sin(a);
        const ay   = -Math.cos(a);
        const bx2  =  Math.cos(a);
        const by2  = -Math.sin(a);
        const tipX2  = cx + ax * radius;
        const tipY2  = cy + ay * radius;
        const hw     = radius * 0.22;
        // Left blade
        g.lineStyle(0);
        g.beginFill(0x111111, 1);
        g.moveTo(tipX2, tipY2); g.lineTo(cx, cy);
        g.lineTo(cx + bx2 * hw, cy + by2 * hw); g.closePath(); g.endFill();
        // Right blade (white)
        g.beginFill(0xfafafa, 1);
        g.moveTo(tipX2, tipY2); g.lineTo(cx, cy);
        g.lineTo(cx - bx2 * hw, cy - by2 * hw); g.closePath(); g.endFill();
        // Outline
        g.lineStyle(0.8, 0x000000, 1);
        g.moveTo(tipX2, tipY2); g.lineTo(cx + bx2 * hw, cy + by2 * hw);
        g.moveTo(tipX2, tipY2); g.lineTo(cx - bx2 * hw, cy - by2 * hw);
        g.lineStyle(0);
      }
      // Center ring (white fill with border, then small dot)
      g.lineStyle(1, 0x000000, 1);
      g.beginFill(0xffffff, 1); g.drawCircle(cx, cy, radius * 0.14); g.endFill();
      g.beginFill(0x000000, 1); g.drawCircle(cx, cy, radius * 0.05); g.endFill();
      g.lineStyle(0);

    } else {
      // DETAILED (default): double-headed with styled tick
      const bw = radius * 0.26;
      g.beginFill(0x000000, 1);
      g.moveTo(tipX, tipY); g.lineTo(cx + px * bw, cy + py * bw);
      g.lineTo(baseX, baseY); g.closePath(); g.endFill();
      g.beginFill(0xffffff, 1);
      g.lineStyle(0.8, 0x000000, 1);
      g.moveTo(tipX, tipY); g.lineTo(cx - px * bw, cy - py * bw);
      g.lineTo(baseX, baseY); g.closePath(); g.endFill();
      g.lineStyle(0);
      g.lineStyle(0.8, 0x000000, 0.4);
      g.moveTo(cx - ux * radius * 1.05, cy - uy * radius * 1.05);
      g.lineTo(cx + ux * radius * 1.05, cy + uy * radius * 1.05);
    }

    // "N" label at the north tip (drawn for all styles)
    if (mkTBText) {
      const nLbl = mkTBText('N', {
        fontFamily: 'Arial',
        fontSize: radius * 0.45,   // S11: no pixel floor
        fill: 0x000000,
        fontWeight: 'bold',
      });
      const nOffset = radius * 0.55;  // clear gap between N and north tip
      nLbl.anchor.set(0.5, 0.5);
      nLbl.position.set(tipX + ux * nOffset, tipY + uy * nOffset);
    } else {
      // Fallback when mkTBText not provided (legacy call path)
      const nLbl = new pixi.TextClass('N', new pixi.TextStyleClass({
        fontFamily: 'Arial',
        fontSize: radius * 0.45,   // S11: no pixel floor
        fill: 0x000000,
        fontWeight: 'bold',
      }));
      (nLbl as unknown as { _isTitleBlockText: boolean })._isTitleBlockText = true;
      // S11 — this legacy path builds the Text directly and so bypasses `mkTBTextIn`, which is
      // where the legibility gate lives. It has to gate itself or the north arrow's "N" stays
      // full-size over a thumbnail sheet while every other label correctly disappears.
      if (sheetTextSize(radius * 0.45) === null) nLbl.visible = false;
      const nOffset = radius * 0.55;  // clear gap between N and north tip
      nLbl.anchor.set(0.5, 0.5);
      nLbl.position.set(tipX + ux * nOffset, tipY + uy * nOffset);
      nLbl.resolution = (pixi.app.renderer as { resolution?: number }).resolution ?? 2;
      pixi.titleBlockLayer.addChild(nLbl);
    }
  }

  // ─────────────────────────────────────────────
  // Render: Stored AREA_LABEL annotations (Slice 229)
  // ─────────────────────────────────────────────
  // The PropertyPanel's "📐 Place area label" button writes an
  // `AreaAnnotation` to the annotation store. This function draws
  // every visible one as a Pixi Text on the same labelLayer as the
  // bearing/distance auto-labels so the user actually sees the
  // result on the canvas. Drag-to-move (Slice 230) and right-click
  // editor (Slice 231) layer onto these texts via the existing
  // dragLabelRef pipeline.
  function renderAreaAnnotations() {
    const pixi = pixiRef.current;
    if (!pixi) return;
    const annStore = useAnnotationStore.getState();
    const doc = useDrawingStore.getState().document;
    const { zoom } = useViewportStore.getState();
    const drawingScale = doc.settings.drawingScale ?? 50;
    const aliveIds = new Set<string>();

    for (const ann of Object.values(annStore.annotations) as AreaAnnotation[]) {
      if (!ann || ann.type !== 'AREA_LABEL') continue;
      if (ann.visible === false) continue;
      aliveIds.add(ann.id);

      const { sx, sy } = w2s(ann.position.x, ann.position.y);

      // Font-size: declared in paper points (1 pt = 1/72 in;
      // 1 in = drawingScale world units → screen px via zoom).
      const fontSizeWorld = (ann.fontSize / 72) * drawingScale;
      const fontSize = Math.min(
        MAX_LABEL_FONT_SIZE_PX,
        Math.max(MIN_LABEL_FONT_SIZE_PX, fontSizeWorld * zoom),
      );

      let textObj = pixi.areaLabelTexts.get(ann.id);
      if (!textObj) {
        const style = new pixi.TextStyleClass({
          fontFamily: ann.font,
          fontSize,
          fontWeight: '600',
          fill: ann.color,
          align: 'center',
        });
        textObj = new pixi.TextClass(ann.text, style);
        textObj.anchor.set(0.5, 0.5);
        textObj.resolution = pixi.app.renderer.resolution;
        pixi.areaLabelTexts.set(ann.id, textObj);
        pixi.labelLayer.addChild(textObj);
      } else {
        if (textObj.text !== ann.text) textObj.text = ann.text;
        const s = textObj.style as import('pixi.js').TextStyle;
        s.fontFamily = ann.font;
        s.fontSize = fontSize;
        s.fill = ann.color;
      }
      textObj.position.set(sx, sy);

      // Slice 233 — opt-in background rect under the area label. Off
      // by default (backgroundColor === null) so existing drawings stay
      // bare. Drawn on labelBackgroundLayer so it sits under the text.
      const bgKey = `area:${ann.id}`;
      if (ann.backgroundColor) {
        let bgGfx = pixi.labelBackgrounds.get(bgKey);
        if (!bgGfx) {
          bgGfx = new pixi.GraphicsClass();
          pixi.labelBackgrounds.set(bgKey, bgGfx);
          pixi.labelBackgroundLayer.addChild(bgGfx);
        }
        drawLabelBackgroundRect(
          bgGfx,
          textObj,
          ann.padding,
          ann.backgroundColor,
          ann.borderVisible ? ann.borderColor : null,
          ann.borderVisible ? 1 : null,
        );
      } else {
        const existing = pixi.labelBackgrounds.get(bgKey);
        if (existing) {
          pixi.labelBackgroundLayer.removeChild(existing);
          try { existing.destroy(); } catch { /* noop */ }
          pixi.labelBackgrounds.delete(bgKey);
        }
      }
    }

    // GC: drop any Pixi Text objects whose annotations were
    // removed from the store this frame.
    for (const [id, txt] of pixi.areaLabelTexts) {
      if (!aliveIds.has(id)) {
        pixi.labelLayer.removeChild(txt);
        try { txt.destroy(); } catch { /* noop */ }
        pixi.areaLabelTexts.delete(id);
        // Slice 233 — drop the matching background rect if any.
        const bgKey = `area:${id}`;
        const bg = pixi.labelBackgrounds.get(bgKey);
        if (bg) {
          pixi.labelBackgroundLayer.removeChild(bg);
          try { bg.destroy(); } catch { /* noop */ }
          pixi.labelBackgrounds.delete(bgKey);
        }
      }
    }
  }

  // ─────────────────────────────────────────────
  // Slice 233 — opt-in label background rect helper
  // ─────────────────────────────────────────────
  /** Clear + redraw a Graphics under `textObj` so the rect sits behind
   *  the text padded by `padding` px on every side. `bgColor` fills the
   *  rect; `borderColor` + `borderWidth` paint an optional stroke
   *  (both nullable so a surveyor can pick fill-only, stroke-only, or
   *  both). The Graphics' x/y is set to the text's screen position so
   *  it tracks live edits + pans without recomputing bounds. */
  function drawLabelBackgroundRect(
    g: import('pixi.js').Graphics,
    textObj: import('pixi.js').Text,
    padding: number,
    bgColor: string | null,
    borderColor: string | null,
    borderWidth: number | null,
    fillAlpha: number = 1,
  ) {
    g.clear();
    const bounds = textObj.getLocalBounds();
    // Pixi Text anchored at (0.5, 0.5) — bounds origin sits at the
    // text's natural top-left in local space; offset matches the
    // anchored render so the rect hugs the visible glyphs.
    const x = bounds.x - padding;
    const y = bounds.y - padding;
    const w = bounds.width + padding * 2;
    const h = bounds.height + padding * 2;
    const toInt = (hex: string) => parseInt(hex.replace('#', ''), 16);
    if (borderColor && borderWidth && borderWidth > 0) {
      const bi = toInt(borderColor);
      if (Number.isFinite(bi)) g.lineStyle(borderWidth, bi, 1);
    }
    if (bgColor) {
      const fi = toInt(bgColor);
      if (Number.isFinite(fi)) g.beginFill(fi, fillAlpha);
    }
    g.drawRect(x, y, w, h);
    if (bgColor) g.endFill();
    g.position.set(textObj.position.x, textObj.position.y);
    g.rotation = textObj.rotation;
    g.alpha = textObj.alpha;
    g.visible = textObj.visible;
  }

  // ─────────────────────────────────────────────
  // Slice 236 — textured polygon fill (procedural dot / hatch / gravel)
  // ─────────────────────────────────────────────
  /** Stable 32-bit hash of a feature id so the pattern generators get
   *  a per-feature seed that survives re-renders. */
  function hashSeed(id: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < id.length; i++) {
      h ^= id.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h | 0;
  }

  /** Overlay a procedural texture inside `feature`'s polygon. Creates
   *  (or re-uses) two Graphics under the same parent as the feature's
   *  main Graphics: `mask` carries the polygon shape, `tex` carries
   *  the dot/line primitives with `mask` applied so the texture stays
   *  inside the boundary. No-op when fillPattern is undefined / SOLID
   *  / NONE — existing drawings keep their current behavior. */
  function drawFillPatternForPolygon(
    feature: Feature,
    screenPts: ReadonlyArray<{ x: number; y: number }>,
    alpha: number,
  ) {
    const pixi = pixiRef.current;
    if (!pixi) return;

    // cad-fill-stacking Slice 6b — when an explicit `fillStack` is
    // present on the style, walk every layer onto the same masked
    // Graphics (bottom-to-top, array order). This is the "multiple
    // infill patterns on one area" code path. The legacy single-
    // pattern code path below stays intact for features that haven't
    // adopted the stacked model, so saved drawings render unchanged.
    if (Array.isArray(feature.style.fillStack)) {
      drawFillStackForPolygon(feature, screenPts);
      return;
    }

    const pattern = feature.style.fillPattern;
    if (!pattern || pattern === 'SOLID' || pattern === 'NONE') {
      const existing = pixi.featureTextures.get(feature.id);
      if (existing) {
        existing.tex.clear();
        existing.mask.clear();
      }
      return;
    }
    if (screenPts.length < 3) return;

    // cad-trv-fidelity — the infill pattern must stay constant in WORLD
    // units (so it scales with zoom like the geometry, instead of
    // keeping a fixed on-screen size). We generate the pattern over the
    // bbox measured in WORLD units (screen size ÷ zoom) and multiply
    // every primitive's coords / radius / line weight by `zoom` when
    // stroking. Result: spacing + dot size + line weight are fixed in
    // world units and the pattern visibly grows when you zoom in.
    // `ps` (pattern screen scale) folds in PATTERN_WORLD_DETAIL so the
    // pattern also reads finer/smaller to match the plat.
    const zoom = useViewportStore.getState().zoom || 1;
    const ps = zoom / PATTERN_WORLD_DETAIL;

    // Bounding rect in screen space drives the pattern generator's
    // local coordinate frame; primitives are then offset by (minX, minY)
    // when stroked onto `tex`.
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of screenPts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const width = Math.max(0, maxX - minX);
    const height = Math.max(0, maxY - minY);
    if (width <= 0 || height <= 0) return;

    const parent = pixi.featureGraphics.get(feature.id)?.parent ?? pixi.featureLayer;
    let entry = pixi.featureTextures.get(feature.id);
    if (!entry) {
      const tex = new pixi.GraphicsClass();
      const mask = new pixi.GraphicsClass();
      parent.addChild(mask, tex);
      tex.mask = mask;
      entry = { tex, mask };
      pixi.featureTextures.set(feature.id, entry);
    } else if (entry.tex.parent !== parent) {
      entry.tex.parent?.removeChild(entry.tex);
      entry.mask.parent?.removeChild(entry.mask);
      parent.addChild(entry.mask, entry.tex);
    }

    // Mask: solid polygon shape so the texture is clipped to it.
    entry.mask.clear();
    entry.mask.beginFill(0xffffff, 1);
    entry.mask.moveTo(screenPts[0].x, screenPts[0].y);
    for (let i = 1; i < screenPts.length; i++) entry.mask.lineTo(screenPts[i].x, screenPts[i].y);
    entry.mask.closePath();
    entry.mask.endFill();
    entry.mask.visible = true;

    // Texture: walk generated primitives in [0, width] × [0, height]
    // local space and translate by (minX, minY) to land in the polygon.
    const cfg: FillPatternConfig = {
      pattern,
      // cad-trv-fidelity — global density boost (tighter spacing) on top
      // of the per-feature density.
      density: (feature.style.patternDensity ?? 1) * PATTERN_DENSITY_MULT,
      seed: hashSeed(feature.id),
      // cad-fills Slice 1 — thickness multiplier (dot radius + line
      // weight); shrunk slightly by the global size multiplier.
      scale: (feature.style.patternScale ?? 1) * PATTERN_SIZE_MULT,
      // cad-fill-rotation Slice 1 — pattern rotation in degrees
      // around the bounding-box center (0 = unrotated baseline).
      angle: feature.style.patternRotation ?? 0,
      // cad-fill-stacking Slice 3 — explicit per-axis dimensions for
      // BRICK (width + height) and WAVE (amplitude + period). Optional
      // ⇒ pure generator falls back to density-derived defaults, so
      // saved drawings render unchanged.
      brickWidth: feature.style.brickWidth,
      brickHeight: feature.style.brickHeight,
      waveAmplitude: feature.style.waveAmplitude,
      wavePeriod: feature.style.wavePeriod,
      // cad-fill-stacking Slice 4 — DASHED_LINES dash + gap lengths.
      dashLen: feature.style.patternDashLen,
      gapLen: feature.style.patternGapLen,
    };
    // Generate in WORLD-unit space (bbox ÷ ps) so spacing + sizes are
    // zoom-independent + finer; scaled back up by `ps` at stroke time.
    const { dots, lines } = generateFillPattern(width / ps, height / ps, cfg);
    // cad-fill-stacking Slice 1 — pattern color defaults to black,
    // and the pattern's alpha is derived from feature.style.fillOpacity
    // (NOT the outer stroke alpha), so picking a pattern renders
    // immediately even on a polygon with `opacity: 0` (the case for
    // the Slice-4 "Fill enclosed area" flow, which intentionally
    // draws an invisible stroke and only the fill). Symptom before:
    // the pattern was invisible until the user changed the polygon's
    // base color — because that path also re-rendered with a non-
    // zero outer alpha. Now the pattern is independent.
    const patternColorHex = feature.style.patternColor ?? '#000000';
    const patternInt = parseInt(patternColorHex.replace('#', ''), 16);
    const colorInt = Number.isFinite(patternInt) ? patternInt : 0x000000;
    const rawFillOpacity = feature.style.fillOpacity;
    const patternAlpha = Number.isFinite(rawFillOpacity)
      ? Math.max(0, Math.min(1, rawFillOpacity as number))
      : 1;

    entry.tex.clear();
    // Scale every world-space primitive back to screen by `ps` so the
    // pattern is constant in world units (grows/shrinks with zoom).
    if (dots.length > 0) {
      entry.tex.lineStyle(0);
      entry.tex.beginFill(colorInt, patternAlpha);
      for (const d of dots) entry.tex.drawCircle(minX + d.x * ps, minY + d.y * ps, d.r * ps);
      entry.tex.endFill();
    }
    if (lines.length > 0) {
      // cad-fills Slice 1 — stroke weight honors the pattern thickness;
      // also scaled by ps so line weight is constant in world units.
      entry.tex.lineStyle(patternLineWeight((feature.style.patternScale ?? 1) * PATTERN_SIZE_MULT) * ps, colorInt, patternAlpha);
      for (const ln of lines) {
        entry.tex.moveTo(minX + ln.x1 * ps, minY + ln.y1 * ps);
        entry.tex.lineTo(minX + ln.x2 * ps, minY + ln.y2 * ps);
      }
    }
    entry.tex.visible = true;
  }

  /** cad-fill-stacking Slice 6b — stacked-infill renderer. Walks the
   *  resolved fillStack bottom-to-top and draws every layer onto the
   *  same masked Graphics. SOLID layers fill the polygon bbox; every
   *  other (non-NONE) pattern routes through generateFillPattern with
   *  a layer-derived FillPatternConfig. */
  function drawFillStackForPolygon(
    feature: Feature,
    screenPts: ReadonlyArray<{ x: number; y: number }>,
  ) {
    const pixi = pixiRef.current;
    if (!pixi) return;
    if (screenPts.length < 3) return;
    // cad-trv-fidelity — keep each stacked-infill pattern constant in
    // WORLD units (scales with zoom) + finer; see drawFillPatternForPolygon.
    const zoom = useViewportStore.getState().zoom || 1;
    const ps = zoom / PATTERN_WORLD_DETAIL;

    const layers = resolveVisibleFillLayers(feature.style);

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of screenPts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const width = Math.max(0, maxX - minX);
    const height = Math.max(0, maxY - minY);
    if (width <= 0 || height <= 0) {
      const existing = pixi.featureTextures.get(feature.id);
      if (existing) { existing.tex.clear(); existing.mask.clear(); }
      return;
    }

    // Empty stack ⇒ wipe the texture entry; nothing to render.
    if (layers.length === 0) {
      const existing = pixi.featureTextures.get(feature.id);
      if (existing) { existing.tex.clear(); existing.mask.clear(); }
      return;
    }

    const parent = pixi.featureGraphics.get(feature.id)?.parent ?? pixi.featureLayer;
    let entry = pixi.featureTextures.get(feature.id);
    if (!entry) {
      const tex = new pixi.GraphicsClass();
      const mask = new pixi.GraphicsClass();
      parent.addChild(mask, tex);
      tex.mask = mask;
      entry = { tex, mask };
      pixi.featureTextures.set(feature.id, entry);
    } else if (entry.tex.parent !== parent) {
      entry.tex.parent?.removeChild(entry.tex);
      entry.mask.parent?.removeChild(entry.mask);
      parent.addChild(entry.mask, entry.tex);
    }

    entry.mask.clear();
    entry.mask.beginFill(0xffffff, 1);
    entry.mask.moveTo(screenPts[0].x, screenPts[0].y);
    for (let i = 1; i < screenPts.length; i++) entry.mask.lineTo(screenPts[i].x, screenPts[i].y);
    entry.mask.closePath();
    entry.mask.endFill();
    entry.mask.visible = true;

    entry.tex.clear();
    // Walk every layer in array order. Last entry draws on top.
    for (const layer of layers) {
      const colorHex = layer.color ?? '#000000';
      const colorParsed = parseInt(colorHex.replace('#', ''), 16);
      const colorInt = Number.isFinite(colorParsed) ? colorParsed : 0x000000;
      const layerAlpha = Math.max(0, Math.min(1, layer.opacity));

      if (layer.pattern === 'SOLID') {
        // Solid wash spanning the polygon bbox. Mask clips it to the
        // actual polygon shape.
        entry.tex.lineStyle(0);
        entry.tex.beginFill(colorInt, layerAlpha);
        entry.tex.drawRect(minX, minY, width, height);
        entry.tex.endFill();
        continue;
      }

      const cfg: FillPatternConfig = {
        pattern: layer.pattern,
        // cad-trv-fidelity — same global density boost + size shrink as
        // the single-pattern path.
        density: layer.density * PATTERN_DENSITY_MULT,
        seed: hashSeed(feature.id + ':' + layer.pattern),
        scale: layer.scale * PATTERN_SIZE_MULT,
        angle: layer.rotation,
        brickWidth: layer.brickWidth,
        brickHeight: layer.brickHeight,
        waveAmplitude: layer.waveAmplitude,
        wavePeriod: layer.wavePeriod,
        dashLen: layer.dashLen,
        gapLen: layer.gapLen,
      };
      // World-unit space (÷ ps), scaled back by ps at stroke time.
      const { dots, lines } = generateFillPattern(width / ps, height / ps, cfg);
      if (dots.length > 0) {
        entry.tex.lineStyle(0);
        entry.tex.beginFill(colorInt, layerAlpha);
        for (const d of dots) entry.tex.drawCircle(minX + d.x * ps, minY + d.y * ps, d.r * ps);
        entry.tex.endFill();
      }
      if (lines.length > 0) {
        entry.tex.lineStyle(patternLineWeight(layer.scale * PATTERN_SIZE_MULT) * ps, colorInt, layerAlpha);
        for (const ln of lines) {
          entry.tex.moveTo(minX + ln.x1 * ps, minY + ln.y1 * ps);
          entry.tex.lineTo(minX + ln.x2 * ps, minY + ln.y2 * ps);
        }
      }
    }
    entry.tex.visible = true;
  }

  // ─────────────────────────────────────────────
  // Render: Text Labels (bearings, distances, areas, names, etc.)
  // ─────────────────────────────────────────────
  function renderLabels() {
    const pixi = pixiRef.current;
    if (!pixi) return;

    // cad-desktop-tauri-and-perf Slice P5 — bail entirely when the
    // current zoom puts world units above `lod.labelThreshold` (or
    // its DEFAULT_LOD_LABEL_THRESHOLD fallback). Labels become
    // illegible long before the geometry LOD trips; running their
    // generation + Pixi.Text creation cost when nothing's readable
    // is pure waste. We also wipe whatever the previous frame
    // rendered so a fast zoom-out doesn't leave stale labels on
    // screen.
    const { zoom: lblZoom } = useViewportStore.getState();
    const lblWorldPerPixel = lblZoom > 0 ? 1 / lblZoom : 0;
    const docSettings = useDrawingStore.getState().document.settings;
    if (!shouldRenderLabels(lblWorldPerPixel, docSettings.lod)) {
      for (const [, txt] of pixi.labelTexts) {
        txt.parent?.removeChild(txt);
        txt.destroy();
      }
      pixi.labelTexts.clear();
      return;
    }

    const layerVisibleFeatures = useDrawingStore.getState().getVisibleFeatures();
    // Phase 7 §19 — skip out-of-viewport features so we don't
    // tessellate labels the surveyor can't see. Keep the
    // unculled set in `keepLabelIds` so labels only get
    // destroyed when they leave the layer-visible set, not
    // when they leave the viewport (which would churn during
    // pan).
    const docNow = useDrawingStore.getState().document;
    const indexCache = ensureFeatureIndex(layerVisibleFeatures, docNow.features, docNow.layers);
    const viewportBBox = computeViewportWorldBBox();
    const visibleFeatures = viewportBBox
      ? cullFeaturesWithIndex(
          layerVisibleFeatures,
          indexCache.index,
          indexCache.bboxByFeatureId,
          viewportBBox
        )
      : layerVisibleFeatures;
    // C4 (2026-08-15) — was an inline walk of every layer-visible feature, per frame.
    //
    // Deliberately built from the UN-culled set (see the note above: culling it would destroy and
    // recreate labels on every pan), which is correct and also why it cost O(document) per frame —
    // 200k iterations plus a Set of every label key, before drawing the handful on screen.
    //
    // Same shape as C3's `visibleIds`, one level down, and the same fix: it derives from exactly
    // the references the store's visible cache is keyed on, so it is built once per document
    // version instead of once per frame.
    const keepLabelIds = useDrawingStore.getState().getVisibleLabelKeys();
    const activeLabelIds = new Set<string>();
    const { zoom } = useViewportStore.getState();
    const doc = useDrawingStore.getState().document;

    for (const feature of visibleFeatures) {
      const labels = feature.textLabels;
      if (!labels || labels.length === 0) continue;

      const layer = doc.layers[feature.layerId];
      if (!layer) continue;

      const geom = feature.geometry;

      // Draw stacked point labels so the NAME ends up on top (drawn last):
      // when zoomed out far enough that the lines overlap, the later-drawn
      // label wins, and the surveyor wants the point name/number visible.
      // Non-point labels keep their original order.
      const POINT_DRAW_ORDER: Record<string, number> = {
        POINT_COORDINATES: 0, POINT_ELEVATION: 1, POINT_DESCRIPTION: 2, POINT_CODE: 3, POINT_NAME: 4,
      };
      const orderedLabels = labels
        .map((l, i) => ({ l, i }))
        .sort((a, b) => {
          const pa = POINT_DRAW_ORDER[a.l.kind];
          const pb = POINT_DRAW_ORDER[b.l.kind];
          if (pa !== undefined && pb !== undefined) return pa - pb;
          return a.i - b.i;
        })
        .map((x) => x.l);

      for (let li = 0; li < orderedLabels.length; li++) {
        const label = orderedLabels[li];
        if (!label.visible) continue;

        const labelKey = `${feature.id}:${label.id}`;
        activeLabelIds.add(labelKey);

        // Compute anchor position in world coordinates based on label kind and feature geometry
        let anchorWorld: Point2D = { x: 0, y: 0 };
        let segmentIndex = -1;

        if (label.kind === 'POINT_NAME' || label.kind === 'POINT_CODE' || label.kind === 'POINT_DESCRIPTION' ||
            label.kind === 'POINT_ELEVATION' || label.kind === 'POINT_COORDINATES') {
          if (geom.point) {
            anchorWorld = geom.point;
          }
        } else if (label.kind === 'BEARING' || label.kind === 'DISTANCE') {
          if (geom.type === 'LINE' && geom.start && geom.end) {
            anchorWorld = {
              x: (geom.start.x + geom.end.x) / 2,
              y: (geom.start.y + geom.end.y) / 2,
            };
          } else if ((geom.type === 'POLYLINE' || geom.type === 'POLYGON') && geom.vertices) {
            // Find which segment this label belongs to (use li as segment proxy for bearing/distance pairs)
            const bearingLabels = labels.filter((l) => l.kind === 'BEARING');
            const distLabels = labels.filter((l) => l.kind === 'DISTANCE');
            if (label.kind === 'BEARING') {
              segmentIndex = bearingLabels.indexOf(label);
            } else {
              segmentIndex = distLabels.indexOf(label);
            }
            const verts = geom.vertices;
            const maxSeg = geom.type === 'POLYGON' ? verts.length : verts.length - 1;
            if (segmentIndex >= 0 && segmentIndex < maxSeg) {
              const from = verts[segmentIndex];
              const to = verts[(segmentIndex + 1) % verts.length];
              anchorWorld = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
            }
          }
        } else if (label.kind === 'AREA' || label.kind === 'PERIMETER') {
          if (geom.vertices && geom.vertices.length >= 3) {
            const cx = geom.vertices.reduce((s, v) => s + v.x, 0) / geom.vertices.length;
            const cy = geom.vertices.reduce((s, v) => s + v.y, 0) / geom.vertices.length;
            anchorWorld = { x: cx, y: cy };
          }
        }

        // Convert anchor to screen
        const { sx: ax, sy: ay } = w2s(anchorWorld.x, anchorWorld.y);

        // Compute screen offset from world-unit offset
        const scale = label.userPositioned ? 1 : label.scale;
        let screenDx = 0;
        let screenDy = 0;
        if (label.rotation !== null && !label.userPositioned) {
          // Line-relative offset: x = along line, y = perpendicular (positive = above/left of direction)
          const θ = label.rotation;
          const along = label.offset.x * scale;
          const perp = label.offset.y * scale;
          // Rotate offset by line angle and convert world → screen (y inverted)
          screenDx = (Math.cos(θ) * along - Math.sin(θ) * perp) * zoom;
          screenDy = -(Math.sin(θ) * along + Math.cos(θ) * perp) * zoom;
        } else {
          // Point labels and user-positioned: world-unit offset applied directly (y inverted)
          screenDx = label.offset.x * scale * zoom;
          screenDy = -label.offset.y * scale * zoom;
        }
        const finalX = ax + screenDx;
        const finalY = ay + screenDy;

        // Get or create text object
        let textObj = pixi.labelTexts.get(labelKey);
        // Highlight every label of the hovered feature together (not just
        // the one under the cursor) so a point's name + description light
        // up as a unit with the marker.
        const isHovered = hoveredIdRef.current === feature.id;
        // C18 — a label naming a text style takes its typography from that style. Resolved HERE,
        // once, before anything reads a font field, so there is exactly one place where "which
        // font is this label" is answered. Colour is deliberately not part of a text style, so it
        // still comes from the label / layer below.
        // C22 — a label with no style of its own falls through to whatever style this feature's
        // POINT CODE names, before falling through to the raw fields. Same tier order as the
        // geometry above: explicit choice beats the code, the code beats the default.
        const labelCodeStyleId = label.style.textStyleId
          ? null
          : resolveFeatureCodeStyle(feature, codeStyleOverridesRef.current)?.textStyleId ?? null;
        const labelStyle = resolveTextLabelStyle(
          labelCodeStyleId ? { ...label.style, textStyleId: labelCodeStyleId } : label.style,
          doc.customTextStyles ?? [],
        );
        const textColor = isHovered ? HOVER_LABEL_TEXT_COLOR : (label.style.color ?? layer.color ?? '#000000');
        // Bold the hovered feature's labels for an unmistakable cue.
        const labelFontWeight = isHovered ? 'bold' : labelStyle.fontWeight;
        // Scale font size: labelStyle.fontSize is in "points on paper"
        // 1 pt = 1/72 inch; 1 inch = drawingScale world units → world units → screen pixels
        const drawingScale = doc.settings.drawingScale ?? 50;
        const fontSizeWorld = (labelStyle.fontSize / 72) * drawingScale * scale;
        const fontSize = Math.min(
          MAX_LABEL_FONT_SIZE_PX,
          Math.max(MIN_LABEL_FONT_SIZE_PX, fontSizeWorld * zoom),
        );

        if (!textObj) {
          const style = new pixi.TextStyleClass({
            fontFamily: labelStyle.fontFamily,
            fontSize,
            fontWeight: labelFontWeight,
            fontStyle: labelStyle.fontStyle,
            fill: textColor,
            align: 'center',
          });
          textObj = new pixi.TextClass(label.text, style);
          textObj.anchor.set(0.5, 0.5);
          // Match the renderer's super-sampled resolution so the text texture is
          // generated at the same density as the rest of the scene.
          textObj.resolution = pixi.app.renderer.resolution;
          pixi.labelTexts.set(labelKey, textObj);
          pixi.labelLayer.addChild(textObj);
        } else {
          // Update existing text
          if (textObj.text !== label.text) textObj.text = label.text;
          const s = textObj.style as import('pixi.js').TextStyle;
          s.fontFamily = labelStyle.fontFamily;
          s.fontSize = fontSize;
          s.fontWeight = labelFontWeight;
          s.fontStyle = labelStyle.fontStyle;
          s.fill = textColor;
        }

        // C18 — the two axes Pixi's TextStyle has no field for. Width factor is a horizontal
        // scale of the rendered glyphs; oblique is a shear of the upright face, which is why it
        // is separate from `fontStyle: 'italic'` (that swaps in a differently drawn typeface).
        // Applied to the display object rather than the style so neither one re-rasterises the
        // text texture — this runs for every label on every frame.
        const wf = effectiveWidthFactor(labelStyle);
        if (textObj.scale.x !== wf) textObj.scale.set(wf, 1);
        //
        // Negated: Pixi's `skew.x` tilts the y basis, and the canvas y-axis points DOWN, so a
        // positive skew leans the top of the glyph LEFT. A positive oblique angle has to lean
        // right — that is what "oblique" means everywhere a surveyor has seen it.
        const shear = -effectiveObliqueRadians(labelStyle);
        if (textObj.skew.x !== shear) textObj.skew.x = shear;

        textObj.position.set(finalX, finalY);

        // Rotation: for line labels, orient along line direction
        if (label.rotation !== null) {
          // PixiJS rotation is clockwise, and our y-axis is inverted (screen),
          // so negate the rotation to match world orientation
          textObj.rotation = -label.rotation;
        } else {
          textObj.rotation = 0;
        }

        textObj.alpha = layer.opacity;
        textObj.visible = true;

        // Slice 233 — opt-in label background rect. style.backgroundColor
        // null = transparent (default), so existing drawings stay bare
        // until the surveyor opts in via the label editor (Slice 234).
        const bgKey = `label:${labelKey}`;
        // An explicit per-label background wins; otherwise a hovered label gets
        // a translucent highlight pill so it clearly reads as belonging to the
        // feature under the cursor.
        const drawHoverPill = isHovered && !label.style.backgroundColor;
        if (label.style.backgroundColor || drawHoverPill) {
          let bgGfx = pixi.labelBackgrounds.get(bgKey);
          if (!bgGfx) {
            bgGfx = new pixi.GraphicsClass();
            pixi.labelBackgrounds.set(bgKey, bgGfx);
            pixi.labelBackgroundLayer.addChild(bgGfx);
          }
          drawLabelBackgroundRect(
            bgGfx,
            textObj,
            label.style.backgroundColor ? label.style.padding : HOVER_LABEL_PILL_PADDING,
            label.style.backgroundColor ?? HOVER_LABEL_PILL_COLOR,
            label.style.backgroundColor ? label.style.borderColor : null,
            label.style.backgroundColor ? label.style.borderWidth : null,
            label.style.backgroundColor ? 1 : HOVER_LABEL_PILL_ALPHA,
          );
        } else {
          const existing = pixi.labelBackgrounds.get(bgKey);
          if (existing) {
            pixi.labelBackgroundLayer.removeChild(existing);
            try { existing.destroy(); } catch { /* noop */ }
            pixi.labelBackgrounds.delete(bgKey);
          }
        }
      }
    }

    // Phase 7 §19 — destroy texts only when they fall off the
    // layer-visible list; flip viewport-culled texts to
    // `visible = false` so re-pan doesn't re-allocate them.
    for (const [key, textObj] of pixi.labelTexts) {
      if (!keepLabelIds.has(key)) {
        pixi.labelLayer.removeChild(textObj);
        textObj.destroy();
        pixi.labelTexts.delete(key);
        // Slice 233 — drop the matching background rect if any.
        const bgKey = `label:${key}`;
        const bg = pixi.labelBackgrounds.get(bgKey);
        if (bg) {
          pixi.labelBackgroundLayer.removeChild(bg);
          try { bg.destroy(); } catch { /* noop */ }
          pixi.labelBackgrounds.delete(bgKey);
        }
      } else if (!activeLabelIds.has(key)) {
        textObj.visible = false;
        const bg = pixi.labelBackgrounds.get(`label:${key}`);
        if (bg) bg.visible = false;
      } else {
        textObj.visible = true;
      }
    }
  }

  // ─────────────────────────────────────────────
  // Render: TEXT features as PixiJS Text objects
  // ─────────────────────────────────────────────
  function renderTextFeatures() {
    const pixi = pixiRef.current;
    if (!pixi) return;
    const { zoom } = useViewportStore.getState();
    const doc = useDrawingStore.getState().document;
    const drawingScale = doc.settings.drawingScale ?? 50;
    // S2b — was `getVisibleFeatures().filter(f => f.type === 'TEXT')`, which walked every feature in
    // the drawing on every frame to find the text. The bucket is built once per document version.
    const layerVisible = useDrawingStore.getState().getVisibleFeaturesByType('TEXT');
    // Phase 7 §19 — viewport cull TEXT features the same way
    // we cull geometry. Keep the layer-visible set so off-
    // viewport text objects survive across pans without
    // re-allocating, and only the in-viewport ones get
    // re-tessellated. The index is the cached one that was
    // (re)built in renderFeatures earlier this frame.
    const indexCache = featureIndexCacheRef.current;
    const viewportBBox = computeViewportWorldBBox();
    const visibleFeatures =
      viewportBBox && indexCache
        ? cullFeaturesWithIndex(
            layerVisible,
            indexCache.index,
            indexCache.bboxByFeatureId,
            viewportBBox
          )
        : viewportBBox
          ? cullFeaturesToViewport(layerVisible, viewportBBox)
          : layerVisible;
    const keepKeys = new Set<string>();
    for (const f of layerVisible) keepKeys.add(`text:${f.id}`);
    const activeKeys = new Set<string>();

    for (const feature of visibleFeatures) {
      const geom = feature.geometry;
      if (!geom.point || !geom.textContent) continue;
      const layer = doc.layers[feature.layerId];
      if (!layer) continue;

      const key = `text:${feature.id}`;
      activeKeys.add(key);

      const { sx, sy } = w2s(geom.point.x, geom.point.y);
      const isHovered = hoveredIdRef.current === feature.id;
      const color = isHovered ? '#3b82f6' : (feature.style.color ?? layer.color ?? '#000000');
      const alpha = feature.style.opacity;
      const rotation = geom.textRotation ?? 0;
      // C20 — a TEXT feature can follow a named style too, resolved through the same helper the
      // labels use. Without this, "give this the Plat Title style" would work on a bearing label
      // and not on the plat's actual title.
      const tf = resolveTextFeatureStyle(feature.properties, doc.customTextStyles ?? []);
      const fontPt = tf.fontSize;
      const fontFamily = tf.fontFamily;
      const fontWeight = tf.fontWeight;
      const fontStyle = tf.fontStyle;
      const align = (feature.properties.textAlign ?? 'left') as 'left' | 'center' | 'right';
      const fontSize = Math.max(MIN_LABEL_FONT_SIZE_PX, (fontPt / 72) * drawingScale * zoom);

      let textObj = pixi.labelTexts.get(key);
      if (!textObj) {
        const style = new pixi.TextStyleClass({
          fontFamily, fontSize, fontWeight, fontStyle,
          fill: color, align,
        });
        textObj = new pixi.TextClass(geom.textContent, style);
        textObj.resolution = pixi.app.renderer.resolution;
        pixi.labelTexts.set(key, textObj);
        pixi.labelLayer.addChild(textObj);
      } else {
        if (textObj.text !== geom.textContent) textObj.text = geom.textContent;
        const s = textObj.style as import('pixi.js').TextStyle;
        s.fontFamily = fontFamily;
        s.fontSize = fontSize;
        s.fontWeight = fontWeight;
        s.fontStyle = fontStyle;
        s.fill = color;
        s.align = align;
      }

      // C20 — width factor / oblique, on the display object for the same reason the label path
      // does it there: neither re-rasterises the texture, and this runs every frame.
      if (textObj.scale.x !== tf.widthFactor) textObj.scale.set(tf.widthFactor, 1);
      const textShear = -((Math.min(60, Math.max(-60, tf.obliqueAngle)) * Math.PI) / 180);
      if (textObj.skew.x !== textShear) textObj.skew.x = textShear;

      // cad-trv-fidelity Slice 4 — anchor the text block by its
      // alignment so CENTER-aligned (imported TRV) text is centered on
      // its point, while LEFT-aligned (text-tool default) text keeps its
      // left edge at the point. Updated every frame so an alignment
      // change re-anchors without re-allocating the Text object.
      const anchorX = align === 'center' ? 0.5 : align === 'right' ? 1 : 0;
      textObj.anchor.set(anchorX, 0.5);
      textObj.position.set(sx, sy);
      textObj.rotation = -rotation;
      textObj.alpha = alpha;
      textObj.visible = true;
    }

    // Phase 7 §19 — destroy only when leaving the layer-visible
    // set; flip viewport-culled texts to `visible = false` so
    // re-pan doesn't re-allocate them.
    for (const [key, textObj] of pixi.labelTexts) {
      if (!key.startsWith('text:')) continue;
      if (!keepKeys.has(key)) {
        pixi.labelLayer.removeChild(textObj);
        textObj.destroy();
        pixi.labelTexts.delete(key);
      } else if (!activeKeys.has(key)) {
        textObj.visible = false;
      }
    }
  }

  // ─────────────────────────────────────────────
  // Render: Selection highlights + grip squares
  // ─────────────────────────────────────────────
  function renderSelection() {
    const pixi = pixiRef.current;
    if (!pixi) return;
    const g = pixi.selectionGraphics;
    g.clear();

    const { selectedIds } = useSelectionStore.getState();
    const toolState = useToolStore.getState().state;
    const docSettings = useDrawingStore.getState().document.settings;

    // Draw box selection rectangle
    if (toolState.isBoxSelecting && toolState.boxStart && toolState.boxEnd) {
      const { boxStart, boxEnd } = toolState;
      const bsMode = docSettings.boxSelectMode ?? 'CROSSING_EXPAND_GROUPS';
      const isWindowDrag = boxEnd.x > boxStart.x;
      // cad-ux-cleanup-pass Slice 12 — honour the optional
      // `boxSelectColorHint` setting. Default (true / unset) keeps the
      // historical AutoCAD-style direction coding (blue = window,
      // green = crossing). When false, the rectangle renders in a
      // single neutral selection color so the surveyor doesn't have
      // to interpret the convention.
      const isWindowSelect = bsMode === 'WINDOW_FULL_ONLY' || isWindowDrag;
      const colorHint = docSettings.boxSelectColorHint !== false;
      const color = colorHint
        ? (isWindowSelect ? 0x0044ff : 0x00aa00)
        : 0x0088ff;
      g.lineStyle(1.5, color, 0.8);
      g.beginFill(color, 0.08);
      g.drawRect(
        Math.min(boxStart.x, boxEnd.x),
        Math.min(boxStart.y, boxEnd.y),
        Math.abs(boxEnd.x - boxStart.x),
        Math.abs(boxEnd.y - boxStart.y),
      );
      g.endFill();
      // cad-ux-cleanup-pass Slice 12 — broadcast the live direction so
      // the StatusBar can render a "Window (encloses fully)" /
      // "Crossing (intersects)" caption. Skipped when the user opted
      // out of the color hint, since they've explicitly asked not to
      // be reminded.
      if (colorHint) {
        boxSelectModeRef.current = isWindowSelect ? 'WINDOW' : 'CROSSING';
      } else if (boxSelectModeRef.current !== null) {
        boxSelectModeRef.current = null;
      }
    } else if (boxSelectModeRef.current !== null) {
      // Drag ended — clear the caption.
      boxSelectModeRef.current = null;
      window.dispatchEvent(new CustomEvent('cad:boxSelectMode', { detail: { mode: null } }));
    }
    // Emit only when the caption changes so the status bar doesn't
    // thrash every frame.
    if (boxSelectModeRef.current !== boxSelectLastEmittedRef.current) {
      boxSelectLastEmittedRef.current = boxSelectModeRef.current;
      window.dispatchEvent(new CustomEvent('cad:boxSelectMode', {
        detail: { mode: boxSelectModeRef.current },
      }));
    }

    // Draw hover glow highlight for ANY tool when hovering over an element.
    // Uses a multi-layer glow: outer (thick, low alpha) + inner (thin, brighter)
    const hoveredId = hoveredIdRef.current;
    const hoverColorHex = (docSettings.hoverColor ?? '#66aaff').replace('#', '');
    const hoverColor = parseInt(hoverColorHex, 16);
    const selColorHex = (docSettings.selectionColor ?? '#0088ff').replace('#', '');
    const selColor = parseInt(selColorHex, 16);
    const glowEnabled = docSettings.hoverGlowEnabled ?? true;
    const glowIntensity = docSettings.hoverGlowIntensity ?? 1.0;
    if (hoveredId && !selectedIds.has(hoveredId) && glowEnabled) {
      const feature = useDrawingStore.getState().getFeature(hoveredId);
      if (feature) {
        const geom = feature.geometry;
        // Helper: draw geometry outline for glow layers
        const currentZoom = useViewportStore.getState().zoom;
        const drawGeomOutline = () => {
          switch (geom.type) {
            case 'POINT': {
              const { sx, sy } = w2s(geom.point!.x, geom.point!.y);
              const ps = useDrawingStore.getState().document.settings.displayPreferences?.pointSize ?? 6;
              g.drawCircle(sx, sy, Math.max(7, ps + 3));
              break;
            }
            case 'LINE': {
              const s = w2s(geom.start!.x, geom.start!.y);
              const e = w2s(geom.end!.x, geom.end!.y);
              g.moveTo(s.sx, s.sy);
              g.lineTo(e.sx, e.sy);
              break;
            }
            case 'POLYLINE': {
              const verts = geom.vertices!;
              if (verts.length < 2) break;
              const first = w2s(verts[0].x, verts[0].y);
              g.moveTo(first.sx, first.sy);
              for (let i = 1; i < verts.length; i++) {
                const v = w2s(verts[i].x, verts[i].y);
                g.lineTo(v.sx, v.sy);
              }
              break;
            }
            case 'POLYGON': {
              const verts = geom.vertices!;
              if (verts.length < 3) break;
              const first = w2s(verts[0].x, verts[0].y);
              g.moveTo(first.sx, first.sy);
              for (let i = 1; i < verts.length; i++) {
                const v = w2s(verts[i].x, verts[i].y);
                g.lineTo(v.sx, v.sy);
              }
              g.closePath();
              break;
            }
            case 'CIRCLE': {
              if (geom.circle) drawCircleCurve(g as unknown as GraphicsLike, geom.circle, w2s, currentZoom);
              break;
            }
            case 'ELLIPSE': {
              if (geom.ellipse) drawEllipseCurve(g as unknown as GraphicsLike, geom.ellipse, w2s, currentZoom);
              break;
            }
            case 'ARC': {
              if (geom.arc) drawArcCurve(g as unknown as GraphicsLike, geom.arc, w2s, currentZoom);
              break;
            }
            case 'SPLINE': {
              if (geom.spline) drawSplineCurve(g as unknown as GraphicsLike, geom.spline, w2s);
              break;
            }
            case 'IMAGE': {
              // Hover glow traces the (possibly rotated) image box so it's
              // obvious the whole image is one grabbable object.
              if (geom.image) {
                const { bl, br, tr, tl } = imageCorners(geom.image);
                const a = w2s(bl.x, bl.y);
                const b = w2s(br.x, br.y);
                const c = w2s(tr.x, tr.y);
                const d = w2s(tl.x, tl.y);
                g.moveTo(a.sx, a.sy);
                g.lineTo(b.sx, b.sy);
                g.lineTo(c.sx, c.sy);
                g.lineTo(d.sx, d.sy);
                g.closePath();
              }
              break;
            }
          }
        };

        // Outer glow layer (thick, soft) — intensity-scaled
        g.lineStyle(6 * glowIntensity, hoverColor, 0.15 * glowIntensity);
        drawGeomOutline();
        // Middle glow layer
        g.lineStyle(3 * glowIntensity, hoverColor, 0.3 * glowIntensity);
        drawGeomOutline();
        // Inner highlight layer (crisp)
        g.lineStyle(1.5, hoverColor, Math.min(1, 0.7 * glowIntensity));
        drawGeomOutline();
      }
    }

    // Draw selection highlights
    for (const featureId of selectedIds) {
      const feature = useDrawingStore.getState().getFeature(featureId);
      if (!feature) continue;

      // Highlight: selection color outline — width from settings.
      // cad-fill-stacking Slice 2 — when a fill pattern is active the
      // outline competes with the textured fill underneath, so bump
      // the stroke weight so the blue reads clearly over dots / hatches
      // / brick / wave.
      const geom = feature.geometry;
      const baseSelLineW = docSettings.selectionLineWidth ?? 1.5;
      const hasFillPattern = !!feature.style.fillPattern
        && feature.style.fillPattern !== 'NONE'
        && feature.style.fillPattern !== 'SOLID';
      const selLineW = hasFillPattern ? baseSelLineW + 1 : baseSelLineW;
      const selZoom = useViewportStore.getState().zoom;
      g.lineStyle(selLineW + 0.5, selColor, 1);
      switch (geom.type) {
        case 'POINT': {
          const { sx, sy } = w2s(geom.point!.x, geom.point!.y);
          const ps = useDrawingStore.getState().document.settings.displayPreferences?.pointSize ?? 6;
          const half = Math.max(5, ps + 2);
          g.drawRect(sx - half, sy - half, half * 2, half * 2);
          break;
        }
        case 'LINE': {
          const s = w2s(geom.start!.x, geom.start!.y);
          const e = w2s(geom.end!.x, geom.end!.y);
          g.moveTo(s.sx, s.sy);
          g.lineTo(e.sx, e.sy);
          break;
        }
        case 'POLYLINE': {
          const verts = geom.vertices!;
          if (verts.length < 2) break;
          const first = w2s(verts[0].x, verts[0].y);
          g.moveTo(first.sx, first.sy);
          for (let i = 1; i < verts.length; i++) {
            const v = w2s(verts[i].x, verts[i].y);
            g.lineTo(v.sx, v.sy);
          }
          break;
        }
        case 'POLYGON': {
          const verts = geom.vertices!;
          if (verts.length < 3) break;
          const first = w2s(verts[0].x, verts[0].y);
          g.moveTo(first.sx, first.sy);
          for (let i = 1; i < verts.length; i++) {
            const v = w2s(verts[i].x, verts[i].y);
            g.lineTo(v.sx, v.sy);
          }
          g.closePath();
          break;
        }
        case 'CIRCLE': {
          if (geom.circle) drawCircleCurve(g as unknown as GraphicsLike, geom.circle, w2s, selZoom);
          break;
        }
        case 'ELLIPSE': {
          if (geom.ellipse) drawEllipseCurve(g as unknown as GraphicsLike, geom.ellipse, w2s, selZoom);
          break;
        }
        case 'ARC': {
          if (geom.arc) drawArcCurve(g as unknown as GraphicsLike, geom.arc, w2s, selZoom);
          break;
        }
        case 'SPLINE': {
          if (geom.spline) drawSplineCurve(g as unknown as GraphicsLike, geom.spline, w2s);
          break;
        }
        case 'IMAGE': {
          // Bright selection outline around the (possibly rotated) image box.
          // Drawn from the rotated corners so the highlight always wraps the
          // image exactly where it sits — including after a rotation.
          if (geom.image) {
            const { bl, br, tr, tl } = imageCorners(geom.image);
            const a = w2s(bl.x, bl.y);
            const b = w2s(br.x, br.y);
            const c = w2s(tr.x, tr.y);
            const d = w2s(tl.x, tl.y);
            g.moveTo(a.sx, a.sy);
            g.lineTo(b.sx, b.sy);
            g.lineTo(c.sx, c.sy);
            g.lineTo(d.sx, d.sy);
            g.closePath();
          }
          break;
        }
      }

      // Grip squares at vertices — size and colors from settings
      const gs = docSettings.gripSize ?? 6;
      const gripColorHex = (docSettings.gripColor ?? docSettings.selectionColor ?? '#0088ff').replace('#', '');
      const gripBorderColor = parseInt(gripColorHex, 16);
      const gripFillHex = (docSettings.gripFillColor ?? '#ffffff').replace('#', '');
      const gripFill = parseInt(gripFillHex, 16);
      // SPLINE: draw tangent handles with specialized grips
      if (geom.type === 'SPLINE' && geom.spline && geom.spline.controlPoints.length >= 4) {
        const cp = geom.spline.controlPoints;
        const fitPts = bezierToFitPoints(cp);
        const fitCount = fitPts.length;

        // Draw tangent handle lines (thin gray lines from inflection point to handle endpoints)
        g.lineStyle(1, 0xaaaaaa, 0.6);
        for (let fi = 0; fi < fitCount; fi++) {
          const handles = getSplineHandles(cp, fi);
          const pt = w2s(handles.point.x, handles.point.y);
          if (handles.leftHandle) {
            const lh = w2s(handles.leftHandle.x, handles.leftHandle.y);
            g.moveTo(pt.sx, pt.sy);
            g.lineTo(lh.sx, lh.sy);
          }
          if (handles.rightHandle) {
            const rh = w2s(handles.rightHandle.x, handles.rightHandle.y);
            g.moveTo(pt.sx, pt.sy);
            g.lineTo(rh.sx, rh.sy);
          }
        }

        // Draw white square grips at handle endpoints (control points)
        g.lineStyle(1, gripBorderColor, 1);
        g.beginFill(gripFill, 1);
        for (let fi = 0; fi < fitCount; fi++) {
          const handles = getSplineHandles(cp, fi);
          if (handles.leftHandle) {
            const lh = w2s(handles.leftHandle.x, handles.leftHandle.y);
            g.drawRect(lh.sx - gs / 2, lh.sy - gs / 2, gs, gs);
          }
          if (handles.rightHandle) {
            const rh = w2s(handles.rightHandle.x, handles.rightHandle.y);
            g.drawRect(rh.sx - gs / 2, rh.sy - gs / 2, gs, gs);
          }
        }
        g.endFill();

        // Draw circle grips at inflection points (on-curve points)
        g.lineStyle(1.5, gripBorderColor, 1);
        g.beginFill(gripFill, 1);
        for (let fi = 0; fi < fitCount; fi++) {
          const pt = w2s(fitPts[fi].x, fitPts[fi].y);
          g.drawCircle(pt.sx, pt.sy, gs / 2 + 1);
        }
        g.endFill();
      } else {
        // Standard grip squares for all other geometry types
        g.lineStyle(1, gripBorderColor, 1);
        g.beginFill(gripFill, 1);
        const gripPoints = getFeatureVertices(feature);
        for (const pt of gripPoints) {
          const { sx, sy } = w2s(pt.x, pt.y);
          g.drawRect(sx - gs / 2, sy - gs / 2, gs, gs);
        }
        g.endFill();

        // IMAGE rotation handle: stalk + round grip off the top edge.
        if (geom.type === 'IMAGE' && geom.image) {
          const { handle, topMid } = imageRotateHandleScreen(geom.image);
          g.lineStyle(1, gripBorderColor, 0.9);
          g.moveTo(topMid.sx, topMid.sy);
          g.lineTo(handle.sx, handle.sy);
          g.lineStyle(1.5, gripBorderColor, 1);
          g.beginFill(gripFill, 1);
          g.drawCircle(handle.sx, handle.sy, gs / 2 + 1);
          g.endFill();
        }
      }
    }

    // Rotation affordance — when the ROTATE tool is active with a
    // selection, draw an image-style bounding box + a single grab-node
    // off the top edge so ANY feature type rotates "like an image."
    // Grabbing the node drives a live ghost-preview rotation (see
    // handleMouseDown / mousemove). A lone image keeps its own grip.
    rotateHandleRef.current = null;
    if (toolState.activeTool === 'ROTATE' && selectedIds.size > 0) {
      const selFeatures = Array.from(selectedIds)
        .map((id) => useDrawingStore.getState().getFeature(id))
        .filter((f): f is Feature => !!f);
      const loneImage =
        selFeatures.length === 1 && selFeatures[0].geometry.type === 'IMAGE';
      const bb = loneImage ? null : computeFeaturesBounds(selFeatures);
      if (bb && Number.isFinite(bb.minX)) {
        const p1 = w2s(bb.minX, bb.minY);
        const p2 = w2s(bb.maxX, bb.maxY);
        const left = Math.min(p1.sx, p2.sx);
        const right = Math.max(p1.sx, p2.sx);
        const top = Math.min(p1.sy, p2.sy);
        const bottom = Math.max(p1.sy, p2.sy);
        const gsR = docSettings.gripSize ?? 6;
        // Bounding box (slightly inset alpha so it reads as a transform frame).
        g.lineStyle(1.25, selColor, 0.85);
        g.drawRect(left, top, right - left, bottom - top);
        // Grab-node stalk + circle off the top-mid edge.
        const midX = (left + right) / 2;
        const handleY = top - SELECTION_ROTATE_HANDLE_PX;
        g.lineStyle(1, selColor, 0.85);
        g.moveTo(midX, top);
        g.lineTo(midX, handleY);
        g.lineStyle(1.5, selColor, 1);
        g.beginFill(0xffffff, 1);
        g.drawCircle(midX, handleY, gsR / 2 + 2);
        g.endFill();
        const pivot = { x: (bb.minX + bb.maxX) / 2, y: (bb.minY + bb.maxY) / 2 };
        rotateHandleRef.current = { sx: midX, sy: handleY, pivot };
      }
    }

    // §29.3 — hover ring around the feature whose card the
    // surveyor is hovering in the AI sidebar. Tier-colored
    // rectangle around the cached bbox; sits on top of every
    // selection mark so it stays visible.
    drawSidebarHoverRing(g);

    // Phase 8 §11.7 — blue glow around features picked in
    // the LayerTransferDialog's Pick mode. Two-layer ring so
    // it reads against any layer color: outer 4 px halo at
    // 25% alpha, inner 2 px line at 80% alpha. Hovered-but-
    // not-yet-picked candidate also gets a thin preview ring
    // (50% alpha) so the surveyor sees what would land on
    // click before they commit.
    const transferState = useTransferStore.getState();
    if (transferState.isOpen && transferState.pickedIds.size > 0) {
      const PICK_COLOR = 0x3b82f6; // blue-500
      for (const fid of transferState.pickedIds) {
        const feat = useDrawingStore.getState().getFeature(fid);
        if (!feat) continue;
        const bb = featureBounds(feat);
        if (!Number.isFinite(bb.minX)) continue;
        const a = w2s(bb.minX, bb.minY);
        const b = w2s(bb.maxX, bb.maxY);
        const x = Math.min(a.sx, b.sx) - 6;
        const y = Math.min(a.sy, b.sy) - 6;
        const w = Math.abs(b.sx - a.sx) + 12;
        const h = Math.abs(b.sy - a.sy) + 12;
        g.lineStyle(4, PICK_COLOR, 0.25);
        g.drawRoundedRect(x - 2, y - 2, w + 4, h + 4, 4);
        g.lineStyle(2, PICK_COLOR, 0.8);
        g.drawRoundedRect(x, y, w, h, 4);
      }
    }
    // Pick-mode hover preview — thin ring on the candidate
    // before the surveyor clicks. Reuses the same blue but
    // half-opacity so it reads as "if you click, this lands."
    if (transferState.isOpen && transferState.pickModeActive) {
      const hoveredId = hoveredIdRef.current;
      if (hoveredId && !transferState.pickedIds.has(hoveredId)) {
        const feat = useDrawingStore.getState().getFeature(hoveredId);
        if (feat) {
          const bb = featureBounds(feat);
          if (Number.isFinite(bb.minX)) {
            const a = w2s(bb.minX, bb.minY);
            const b = w2s(bb.maxX, bb.maxY);
            const x = Math.min(a.sx, b.sx) - 6;
            const y = Math.min(a.sy, b.sy) - 6;
            const w = Math.abs(b.sx - a.sx) + 12;
            const h = Math.abs(b.sy - a.sy) + 12;
            g.lineStyle(2, 0x3b82f6, 0.5);
            g.drawRoundedRect(x, y, w, h, 4);
          }
        }
      }
    }

    // Phase 8 §11.7 Slice 15 — what-changed green pulse.
    // Shortly after Confirm fires, the transfer store stores
    // the result feature ids + a startedAt timestamp. We
    // render a pulsing green halo around each one for
    // ~1500 ms; the store auto-clears when the timer fires.
    // Reads the latest state on every frame so the pulse
    // alpha animates with the render loop.
    if (transferState.recentlyTransferred && transferState.recentlyTransferred.ids.length > 0) {
      const elapsed = Date.now() - transferState.recentlyTransferred.startedAt;
      const PULSE_DURATION_MS = 1500;
      if (elapsed >= 0 && elapsed < PULSE_DURATION_MS) {
        // Ease-out fade so the halo decays naturally.
        const t = elapsed / PULSE_DURATION_MS;
        const fade = 1 - t;
        // Two-pulse cycle so the surveyor's eye catches it
        // even with peripheral attention.
        const pulse = 0.5 + 0.5 * Math.sin((elapsed / PULSE_DURATION_MS) * Math.PI * 2);
        const haloAlpha = 0.55 * fade * pulse;
        const ringAlpha = 0.85 * fade;
        const PULSE_GREEN = 0x22c55e; // green-500
        for (const fid of transferState.recentlyTransferred.ids) {
          const feat = useDrawingStore.getState().getFeature(fid);
          if (!feat) continue;
          const bb = featureBounds(feat);
          if (!Number.isFinite(bb.minX)) continue;
          const a = w2s(bb.minX, bb.minY);
          const b = w2s(bb.maxX, bb.maxY);
          const x = Math.min(a.sx, b.sx) - 8;
          const y = Math.min(a.sy, b.sy) - 8;
          const w = Math.abs(b.sx - a.sx) + 16;
          const h = Math.abs(b.sy - a.sy) + 16;
          g.lineStyle(6, PULSE_GREEN, haloAlpha);
          g.drawRoundedRect(x - 3, y - 3, w + 6, h + 6, 6);
          g.lineStyle(2, PULSE_GREEN, ringAlpha);
          g.drawRoundedRect(x, y, w, h, 6);
        }
      }
    }
  }

  function drawSidebarHoverRing(g: import('pixi.js').Graphics): void {
    // Never draw the AI-sidebar bounding ring while the surveyor is actively
    // manipulating geometry on the canvas (resize / rotate / move / pan). During
    // a drag the canvas hover hit-test is paused, so hoveredIdRef goes stale and
    // diverges from hoveredFeatureId — which would otherwise mistake the
    // in-progress feature for a sidebar hover and flash a burnt-orange AABB box
    // around it (drawn from the STALE cached bbox, so it lags the live image).
    if (
      gripDragRef.current ||
      imageRotateRef.current ||
      imageBodyDragRef.current ||
      interactiveOpRef.current ||
      rotateGrabRef.current ||
      dragFeatureRef.current ||
      isPanningRef.current
    ) return;
    const hoveredId = useUIStore.getState().hoveredFeatureId;
    if (!hoveredId) return;
    // When the cursor is hovering this feature ON THE CANVAS, the
    // geometry-traced hover glow already outlines its edges — drawing the
    // bounding-box ring on top is the "weird box" we want to avoid. The
    // ring is only for hovers that originate in the AI sidebar (where there
    // is no canvas hover to show the shape's edges).
    if (hoveredIdRef.current === hoveredId) return;
    const cache = featureIndexCacheRef.current;
    const bbox = cache?.bboxByFeatureId.get(hoveredId);
    if (!bbox) return;
    const result = useAIStore.getState().result;
    const score = result?.scores?.[hoveredId];
    const tier = (score?.tier ?? 3) as 1 | 2 | 3 | 4 | 5;
    const tierColor =
      tier === 5
        ? 0x16a34a
        : tier === 4
          ? 0x65a30d
          : tier === 3
            ? 0xd97706
            : tier === 2
              ? 0xdc2626
              : 0x7f1d1d;
    const min = w2s(bbox.minX, bbox.minY);
    const max = w2s(bbox.maxX, bbox.maxY);
    const x = Math.min(min.sx, max.sx) - 6;
    const y = Math.min(min.sy, max.sy) - 6;
    const w = Math.abs(max.sx - min.sx) + 12;
    const h = Math.abs(max.sy - min.sy) + 12;
    g.lineStyle(2, tierColor, 0.9);
    g.drawRoundedRect(x, y, w, h, 4);
    g.lineStyle(4, tierColor, 0.25);
    g.drawRoundedRect(x - 2, y - 2, w + 4, h + 4, 6);
  }

  // CSS resize cursor for an IMAGE grip by index (0=BL,1=BR,2=TR,3=TL,
  // 4=Bottom-mid,5=Right-mid,6=Top-mid,7=Left-mid). World→screen flips
  // Y, so BL/TR map to the NE-SW diagonal and BR/TL to the NW-SE one.
  // Pick the double-headed resize cursor whose axis matches a screen-space
  // direction. Folds the angle to [0,180) (the cursors are symmetric) and
  // bins it to the nearest 45°. Screen y is downward, so a vector pointing
  // down-right (dx>0, dy>0) lies on the "\" diagonal → nwse-resize.
  function resizeCursorForScreenAngle(dx: number, dy: number): string {
    if (dx === 0 && dy === 0) return 'move';
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (deg < 0) deg += 180; // fold — the cursor is bidirectional
    if (deg < 22.5 || deg >= 157.5) return 'ew-resize';
    if (deg < 67.5) return 'nwse-resize';
    if (deg < 112.5) return 'ns-resize';
    return 'nesw-resize';
  }

  // Resize cursor for an image grip. The fixed index→cursor mapping is only
  // right for an un-rotated box, so derive the cursor from the grip's actual
  // screen direction out of the image center — correct at any rotation.
  function imageGripCursor(idx: number, img?: ImageGeometry): string {
    if (idx === IMAGE_ROTATE_GRIP) return 'grab'; // rotation handle
    if (img && idx >= 0) {
      // Grip world position — same ordering as getFeatureVertices: 4 corners
      // then 4 edge midpoints.
      const { bl, br, tr, tl } = imageCorners(img);
      const grips: Point2D[] = [
        bl, br, tr, tl,
        { x: (bl.x + br.x) / 2, y: (bl.y + br.y) / 2 },
        { x: (br.x + tr.x) / 2, y: (br.y + tr.y) / 2 },
        { x: (tl.x + tr.x) / 2, y: (tl.y + tr.y) / 2 },
        { x: (bl.x + tl.x) / 2, y: (bl.y + tl.y) / 2 },
      ];
      const grip = grips[idx];
      if (grip) {
        const c = imageCenter(img);
        const gs = w2s(grip.x, grip.y);
        const cs = w2s(c.x, c.y);
        return resizeCursorForScreenAngle(gs.sx - cs.sx, gs.sy - cs.sy);
      }
    }
    // Fallback: legacy fixed mapping (un-rotated assumption).
    switch (idx) {
      case 0: case 2: return 'nesw-resize';
      case 1: case 3: return 'nwse-resize';
      case 4: case 6: return 'ns-resize';
      case 5: case 7: return 'ew-resize';
      default: return 'move';
    }
  }

  // Screen position of an image's rotation handle: a fixed pixel
  // distance straight out from the middle of the (rotated) top edge,
  // plus the top-edge midpoint so the stalk can be drawn between them.
  function imageRotateHandleScreen(img: ImageGeometry): {
    handle: { sx: number; sy: number };
    topMid: { sx: number; sy: number };
  } {
    const tm = imageLocalToWorld(img, { x: img.width / 2, y: img.height });
    const { sx: tmx, sy: tmy } = w2s(tm.x, tm.y);
    // Outward (screen) direction = perpendicular to the top edge, away
    // from the image center. Derive it from the rotated up-axis.
    const c = imageCenter(img);
    const { sx: ccx, sy: ccy } = w2s(c.x, c.y);
    let dx = tmx - ccx;
    let dy = tmy - ccy;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    return {
      topMid: { sx: tmx, sy: tmy },
      handle: { sx: tmx + dx * IMAGE_ROTATE_HANDLE_PX, sy: tmy + dy * IMAGE_ROTATE_HANDLE_PX },
    };
  }

  function getFeatureVertices(feature: Feature): Point2D[] {
    const geom = feature.geometry;
    switch (geom.type) {
      case 'POINT':
        return geom.point ? [geom.point] : [];
      case 'LINE':
        return [geom.start!, geom.end!].filter(Boolean);
      case 'POLYLINE':
      case 'POLYGON':
        return geom.vertices ?? [];
      case 'CIRCLE':
        return geom.circle ? circleGripPoints(geom.circle) : [];
      case 'ELLIPSE':
        return geom.ellipse ? ellipseGripPoints(geom.ellipse) : [];
      case 'ARC':
        return geom.arc ? arcGripPoints(geom.arc) : [];
      case 'SPLINE':
        return geom.spline ? splineGripPoints(geom.spline) : [];
      case 'IMAGE':
        // 4 corners + 4 edge midpoints for IMAGE resize — in the
        // image's rotated frame so the grips ride the visible box.
        if (geom.image) {
          const img = geom.image;
          const { bl, br, tr, tl } = imageCorners(img);
          return [
            bl,                                                 // 0: bottom-left
            br,                                                 // 1: bottom-right
            tr,                                                 // 2: top-right
            tl,                                                 // 3: top-left
            { x: (bl.x + br.x) / 2, y: (bl.y + br.y) / 2 },     // 4: bottom-mid
            { x: (br.x + tr.x) / 2, y: (br.y + tr.y) / 2 },     // 5: right-mid
            { x: (tl.x + tr.x) / 2, y: (tl.y + tr.y) / 2 },     // 6: top-mid
            { x: (bl.x + tl.x) / 2, y: (bl.y + tl.y) / 2 },     // 7: left-mid
          ];
        }
        return [];
      default:
        return [];
    }
  }

  // ─────────────────────────────────────────────
  // Render: Snap indicator
  // ─────────────────────────────────────────────
  function renderSnapIndicator() {
    const pixi = pixiRef.current;
    if (!pixi) return;
    const g = pixi.snapGraphics;
    g.clear();

    const snap = snapResultRef.current;
    if (!snap) {
      if (pixi.snapLabel.visible) pixi.snapLabel.visible = false;
      return;
    }

    const { sx, sy } = w2s(snap.point.x, snap.point.y);
    const style = SNAP_INDICATOR_STYLES[snap.type];
    const color = parseInt(style.color.replace('#', ''), 16);
    const size = 6;

    g.lineStyle(1.5, color, 1);

    switch (style.shape) {
      case 'square':
        g.drawRect(sx - size, sy - size, size * 2, size * 2);
        break;
      case 'triangle':
        g.moveTo(sx, sy - size);
        g.lineTo(sx + size, sy + size);
        g.lineTo(sx - size, sy + size);
        g.closePath();
        break;
      case 'cross':
        g.moveTo(sx - size, sy);
        g.lineTo(sx + size, sy);
        g.moveTo(sx, sy - size);
        g.lineTo(sx, sy + size);
        break;
      case 'diamond':
        g.moveTo(sx, sy - size);
        g.lineTo(sx + size, sy);
        g.lineTo(sx, sy + size);
        g.lineTo(sx - size, sy);
        g.closePath();
        break;
      case 'circle':
        g.drawCircle(sx, sy, size);
        break;
    }

    // C17 — say WHICH snap engaged.
    //
    // The glyph alone cannot: seven snap types share five shapes, so ENDPOINT and PERPENDICULAR are
    // both a square and INTERSECTION and GRID are both a cross, separable only by colour — and a
    // surveyor who has to remember that green-square-not-magenta-square means endpoint is reading a
    // legend, not a drawing. Naming it is what makes the snap trustworthy at the moment it engages,
    // which is the whole of this slice.
    const label = pixi.snapLabel;
    const text = SNAP_TYPE_LABELS[snap.type];
    // Both guarded: assigning either one re-rasterises the text, and this runs on every mouse move.
    if (label.text !== text) label.text = text;
    if (label.style.fill !== color) label.style.fill = color;
    // Up and to the right of the glyph, the one quadrant the cursor itself never occupies.
    label.position.set(sx + size + 5, sy - size - 12);
    label.visible = true;
  }

  // ─────────────────────────────────────────────
  // Render: persistent INVERSE measurement line
  // ─────────────────────────────────────────────
  // Draws the most recent two-point inverse as a bright orange leg with
  // ringed endpoints. Appended to selectionGraphics AFTER renderSelection
  // (which clears it) so it persists every frame without its own layer, and
  // rides the same transform as the geometry it measures — staying pinned to
  // the two points at any zoom. The numeric readout lives in the Properties
  // panel; this is just the on-canvas highlight. Cleared from the store when
  // the surveyor starts a new inverse or switches tools.
  function renderInverseMeasurement() {
    const pixi = pixiRef.current;
    if (!pixi) return;
    const m = useInverseStore.getState().measurement;
    if (!m) return;
    const g = pixi.selectionGraphics;
    const a = w2s(m.from.point.x, m.from.point.y);
    const b = w2s(m.to.point.x, m.to.point.y);
    g.lineStyle(2, 0xffaa33, 0.95);
    g.moveTo(a.sx, a.sy);
    g.lineTo(b.sx, b.sy);
    // Ringed endpoints (dark centre so they read over any line colour).
    g.lineStyle(1.5, 0xffaa33, 1);
    g.beginFill(0x1a1f2e, 0.9);
    g.drawCircle(a.sx, a.sy, 4);
    g.drawCircle(b.sx, b.sy, 4);
    g.endFill();
  }

  // ─────────────────────────────────────────────
  // Render: Tool preview (dashed line)
  // ─────────────────────────────────────────────
  function renderToolPreview() {
    const pixi = pixiRef.current;
    if (!pixi) return;
    const g = pixi.previewGraphics;
    // S19c — read once here rather than inside the ghost helper, which no longer reaches into
    // the store. Same value the rest of this function uses for screen conversion.
    const zoom = useViewportStore.getState().zoom || 1;
    g.clear();

    // Always use getState() to avoid stale closure issues in the render loop
    const toolState = useToolStore.getState().state;
    const { drawingPoints, previewPoint } = toolState;
    const activeTool = toolState.activeTool;

    // Active layer color for drawing previews
    const activeLayerStyle = useDrawingStore.getState().getActiveLayerStyle();
    // Apply draw style overrides for line tools
    const drawStyle = toolState.drawStyle;
    const rawColor = (drawStyle.color ?? activeLayerStyle.color ?? '#0066cc');
    const previewColorHex = rawColor.replace('#', '');
    const previewColor = parseInt(previewColorHex, 16);

    // Configurable selection/hover colors (also used here for preview lines)
    const selColorHex = (useDrawingStore.getState().document.settings.selectionColor ?? '#0088ff').replace('#', '');
    const selColor = parseInt(selColorHex, 16);

    // Grab-node rotate: ghost the ORIGINAL (pre-rotation) outline while the
    // real geometry spins live, so the surveyor sees the before/after —
    // the §15 "original vs. ghost" intent applied to direct manipulation.
    if (rotateGrabRef.current) {
      g.lineStyle(1.25, selColor, 0.4);
      for (const orig of rotateGrabRef.current.originals.values()) {
        if (orig.geometry.type === 'IMAGE') continue;
        drawTransformedFeaturePreview(g, orig, (p) => p, w2s, zoom);
      }
    }

    if (!previewPoint) return;

    // ── C14b — DRAW_POINT's cursor ghost ────────────────────────────────────────────────────────
    //
    // The contract's fourth question is "what will I get before I commit", and for the one-click
    // place tools it says the preview follows the cursor. DRAW_POINT had none: the crosshair
    // cursor showed WHERE and nothing showed WHAT, so the size, colour and symbol of the thing
    // being placed were only knowable after placing it.
    //
    // The style is read the way `createFeature` builds it — DEFAULT_FEATURE_STYLE under the active
    // layer's style — rather than assembled independently here. A preview that computes its own
    // appearance is a second implementation of the same rule, and the two would eventually
    // disagree; then the ghost would be confidently wrong, which is worse than no ghost at all.
    //
    // Drawn at `previewPoint` rather than the raw cursor on purpose: `previewPoint` is already the
    // snapped position, so the ghost lands exactly where the point will. A ghost sitting at the
    // cursor while the point lands on a snap is a preview that lies about the one thing a surveyor
    // is using the preview to check.
    //
    // DRAW_TEXT and DRAW_IMAGE are deliberately left without one. Both open an editor at the click
    // and their content does not exist yet, so there is nothing to draw that the crosshair and the
    // snap marker do not already say.
    if (activeTool === 'DRAW_POINT') {
      const { sx: px, sy: py } = w2s(previewPoint.x, previewPoint.y);
      const ghostStyle = { ...DEFAULT_FEATURE_STYLE, ...activeLayerStyle };
      const ghostAlpha = 0.5;
      const ghostColor = parseInt((ghostStyle.color ?? '#0066cc').replace('#', ''), 16);
      const symbol = ghostStyle.symbolId
        ? findSymbol(ghostStyle.symbolId, useDrawingStore.getState().document.customSymbols ?? [])
        : undefined;
      if (symbol) {
        const symPx = ghostStyle.symbolSize && ghostStyle.symbolSize > 0 ? ghostStyle.symbolSize : 14;
        renderSymbol(g, symbol, px, py, symPx, ghostStyle.symbolRotation ?? 0, ghostColor, ghostAlpha);
      } else {
        const size = useDrawingStore.getState().document.settings.displayPreferences?.pointSize ?? 6;
        g.lineStyle(Math.max(ghostStyle.lineWeight ?? 1, 2), ghostColor, ghostAlpha);
        g.moveTo(px - size, py); g.lineTo(px + size, py);
        g.moveTo(px, py - size); g.lineTo(px, py + size);
      }
      return;
    }

    // For MOVE/COPY: show line from base point to cursor + ghost of the moved/copied selection
    if (
      (activeTool === 'MOVE' || activeTool === 'COPY') &&
      toolState.basePoint &&
      !toolState.displacement
    ) {
      const bp = toolState.basePoint;
      const { sx: bx, sy: by } = w2s(bp.x, bp.y);
      const { sx: x2, sy: y2 } = w2s(previewPoint.x, previewPoint.y);
      g.lineStyle(1, selColor, 0.6);
      g.moveTo(bx, by);
      g.lineTo(x2, y2);
      // Base point cross
      g.moveTo(bx - 5, by); g.lineTo(bx + 5, by);
      g.moveTo(bx, by - 5); g.lineTo(bx, by + 5);

      // Ghost preview of the destination selection — with the same
      // endpoint-snap the commit applies (MOVE only), so the ghost lands
      // exactly where the move will.
      const rawDx = previewPoint.x - bp.x;
      const rawDy = previewPoint.y - bp.y;
      const snapped = activeTool === 'MOVE' ? endpointSnapDelta(rawDx, rawDy) : { dx: rawDx, dy: rawDy };
      const dx = snapped.dx;
      const dy = snapped.dy;
      if (dx !== 0 || dy !== 0) {
        const selIds = Array.from(useSelectionStore.getState().selectedIds);
        if (selIds.length > 0) {
          const drawing = useDrawingStore.getState();
          // COPY ghosts use a brighter cyan-ish hue so the
          // viewer reads "new feature being added"; MOVE ghosts
          // share the selection color so they read "this is
          // where the same feature is going."
          const ghostColor = activeTool === 'COPY' ? 0x66ffcc : selColor;
          g.lineStyle(1.25, ghostColor, 0.55);
          for (const id of selIds) {
            const f = drawing.getFeature(id);
            if (!f) continue;
            drawTransformedFeaturePreview(g, f, (p) => translate(p, dx, dy), w2s, zoom);
          }
        }
      }
      return;
    }

    // For ROTATE: show line from center to cursor + angle arc indicator + ghost of rotated selection
    if (activeTool === 'ROTATE' && toolState.rotateCenter) {
      const center = toolState.rotateCenter;
      const { sx: cx, sy: cy } = w2s(center.x, center.y);
      const { sx: x2, sy: y2 } = w2s(previewPoint.x, previewPoint.y);
      g.lineStyle(1.5, 0xff8800, 0.8);
      g.moveTo(cx, cy);
      g.lineTo(x2, y2);
      // Center crosshair
      g.moveTo(cx - 8, cy); g.lineTo(cx + 8, cy);
      g.moveTo(cx, cy - 8); g.lineTo(cx, cy + 8);
      // Circle at cursor tip
      g.beginFill(0xff8800, 0.6);
      g.drawCircle(x2, y2, 4);
      g.endFill();

      // Ghost preview — angle = atan2 of (cursor - center).
      // Until the user clicks a reference point we treat
      // angle 0 as horizontal, so the cursor angle drives the
      // rotation directly. This mirrors how the toolbar input
      // interprets degrees.
      const angleRad = Math.atan2(previewPoint.y - center.y, previewPoint.x - center.x);
      if (angleRad !== 0 && Number.isFinite(angleRad)) {
        const selIds = Array.from(useSelectionStore.getState().selectedIds);
        if (selIds.length > 0) {
          const drawing = useDrawingStore.getState();
          g.lineStyle(1.25, 0xffaa55, 0.55);
          for (const id of selIds) {
            const f = drawing.getFeature(id);
            if (!f) continue;
            // Images rotate live around their center, so they're already
            // showing the result — skip the ghost to avoid a double image.
            if (f.geometry.type === 'IMAGE') continue;
            drawTransformedFeaturePreview(g, f, (p) => rotate(p, center, angleRad), w2s, zoom);
          }
        }
      }
      return;
    }

    // For SCALE: show line from base point to cursor + ghost of scaled selection
    if (activeTool === 'SCALE' && toolState.basePoint) {
      const bp = toolState.basePoint;
      const { sx: bx, sy: by } = w2s(bp.x, bp.y);
      const { sx: x2, sy: y2 } = w2s(previewPoint.x, previewPoint.y);
      g.lineStyle(1.5, 0x00cc66, 0.8);
      g.moveTo(bx, by);
      g.lineTo(x2, y2);
      // Base point cross
      g.moveTo(bx - 8, by); g.lineTo(bx + 8, by);
      g.moveTo(bx, by - 8); g.lineTo(bx, by + 8);

      // Ghost preview — factor is the ratio of cursor distance
      // from base point to a unit reference. We pick the unit
      // reference so factor = 1 when the cursor sits on a
      // small arbitrary radius near the base, and grows /
      // shrinks linearly with distance. This gives the user
      // a visceral "drag-out-to-grow" feel.
      const refDist = 50; // world-unit reference for factor=1
      const cursorDist = Math.hypot(previewPoint.x - bp.x, previewPoint.y - bp.y);
      const factor = cursorDist / refDist;
      if (factor > 0 && factor !== 1 && Number.isFinite(factor)) {
        const selIds = Array.from(useSelectionStore.getState().selectedIds);
        if (selIds.length > 0) {
          const drawing = useDrawingStore.getState();
          g.lineStyle(1.25, 0x55ddaa, 0.55);
          for (const id of selIds) {
            const f = drawing.getFeature(id);
            if (!f) continue;
            drawTransformedFeaturePreview(g, f, (p) => scale(p, bp, factor), w2s, zoom);
          }
        }
      }
      return;
    }

    // For MIRROR: show axis + ghost based on current axis mode
    if (activeTool === 'MIRROR') {
      const { mirrorAxisMode, mirrorAngle } = useToolStore.getState().state;
      let axisA: Point2D | null = null;
      let axisB: Point2D | null = null;
      let axisLabel = '';

      if (mirrorAxisMode === 'PICK_LINE') {
        // Hit-test under the cursor for a line / polyline /
        // polygon segment to use as the axis. Highlight the
        // chosen segment so the user knows what they're aiming
        // at.
        const ids = useDrawingStore.getState().getAllFeatures().map((f) => f.id);
        // Use the same hit-test the click handler will use —
        // we replicate the logic here without reaching into
        // the closure since hitTest isn't accessible.
        // Simplest: rely on the selection stack's getFeature
        // calls and our own `pickAxisFromFeature`; just walk
        // visible features and pick the one whose closest
        // segment is nearest the cursor.
        let bestId: string | null = null;
        let bestDist = Infinity;
        const drawing = useDrawingStore.getState();
        for (const id of ids) {
          const f = drawing.getFeature(id);
          if (!f) continue;
          const ep = pickAxisFromFeature(f, previewPoint);
          if (!ep) continue;
          // Use perpendicular distance to that segment.
          const dx = ep[1].x - ep[0].x;
          const dy = ep[1].y - ep[0].y;
          const len2 = dx * dx + dy * dy;
          if (len2 < 1e-20) continue;
          const t = Math.max(0, Math.min(1, ((previewPoint.x - ep[0].x) * dx + (previewPoint.y - ep[0].y) * dy) / len2));
          const px = ep[0].x + t * dx;
          const py = ep[0].y + t * dy;
          const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
          // Convert to screen px to apply hit tolerance
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < bestDist && dPx < 12) {
            bestDist = dPx;
            bestId = id;
          }
        }
        if (bestId) {
          const ep = pickAxisFromFeature(drawing.getFeature(bestId)!, previewPoint);
          if (ep) {
            axisA = ep[0];
            axisB = ep[1];
            // Highlight the picked segment in lime so the
            // user reads "this is the axis I'm about to use."
            const a = w2s(ep[0].x, ep[0].y);
            const b = w2s(ep[1].x, ep[1].y);
            g.lineStyle(2.5, 0x99ff44, 0.55);
            g.moveTo(a.sx, a.sy);
            g.lineTo(b.sx, b.sy);
          }
        }
        axisLabel = 'Pick a line to use as axis';
      } else if (mirrorAxisMode === 'ANGLE') {
        // Anchor follows the cursor; axis line shoots out
        // both ways at `mirrorAngle` degrees so the user can
        // see the orientation before committing.
        const rad = (mirrorAngle * Math.PI) / 180;
        axisA = previewPoint;
        axisB = {
          x: previewPoint.x + Math.cos(rad),
          y: previewPoint.y + Math.sin(rad),
        };
        axisLabel = `Axis at ${mirrorAngle.toFixed(1)}°`;
      } else if (drawingPoints.length === 1) {
        // TWO_POINTS — first click placed; cursor is the
        // second axis point.
        axisA = drawingPoints[0];
        axisB = previewPoint;
      }

      if (axisA && axisB) {
        const a = axisA;
        const b = axisB;
        // Draw the axis line — extend beyond endpoints so the
        // user sees the full reflection plane, not just the
        // two clicked points.
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        if (len > 1e-10) {
          const ux = dx / len;
          const uy = dy / len;
          const extend = 1e6; // arbitrary large number to overshoot the viewport
          const fa = w2s(a.x - ux * extend, a.y - uy * extend);
          const fb = w2s(b.x + ux * extend, b.y + uy * extend);
          g.lineStyle(1.5, 0xff00ff, 0.7);
          g.moveTo(fa.sx, fa.sy);
          g.lineTo(fb.sx, fb.sy);
        }

        // Ghost preview of the reflected selection.
        const selIds = Array.from(useSelectionStore.getState().selectedIds);
        if (selIds.length > 0) {
          const drawing = useDrawingStore.getState();
          g.lineStyle(1.25, 0xff66ff, 0.55);
          for (const id of selIds) {
            const f = drawing.getFeature(id);
            if (!f) continue;
            drawTransformedFeaturePreview(g, f, (p) => mirror(p, a, b), w2s, zoom);
          }
        }
      } else if (axisLabel) {
        // No axis yet — just show a hint dot at the cursor
        const { sx, sy } = w2s(previewPoint.x, previewPoint.y);
        g.beginFill(0xff66ff, 0.5);
        g.drawCircle(sx, sy, 4);
        g.endFill();
      }
      return;
    }

    // For FLIP: ghost-preview the flip across selection centroid
    if (activeTool === 'FLIP') {
      const selIds = Array.from(useSelectionStore.getState().selectedIds);
      if (selIds.length === 0) return;
      const drawing = useDrawingStore.getState();
      const features = selIds.map((id) => drawing.getFeature(id)).filter(Boolean) as Feature[];
      if (features.length === 0) return;
      // Compute centroid of all selected points
      const allPts: Point2D[] = [];
      for (const f of features) {
        const g_ = f.geometry;
        if (g_.type === 'POINT' && g_.point) allPts.push(g_.point);
        else if (g_.type === 'LINE' && g_.start && g_.end) allPts.push(g_.start, g_.end);
        else if (g_.vertices) allPts.push(...g_.vertices);
      }
      if (allPts.length === 0) return;
      let cx = 0, cy = 0;
      for (const p of allPts) { cx += p.x; cy += p.y; }
      cx /= allPts.length;
      cy /= allPts.length;
      const c: Point2D = { x: cx, y: cy };

      // Build the same axis the operation will use.
      const D = 1;
      let axisA: Point2D, axisB: Point2D;
      switch (toolState.flipDirection) {
        case 'H':  axisA = { x: c.x - D, y: c.y };     axisB = { x: c.x + D, y: c.y };     break;
        case 'V':  axisA = { x: c.x, y: c.y - D };     axisB = { x: c.x, y: c.y + D };     break;
        case 'D1': axisA = { x: c.x - D, y: c.y - D }; axisB = { x: c.x + D, y: c.y + D }; break;
        case 'D2': axisA = { x: c.x - D, y: c.y + D }; axisB = { x: c.x + D, y: c.y - D }; break;
        default:   axisA = { x: c.x - D, y: c.y };     axisB = { x: c.x + D, y: c.y };
      }

      // Draw extended axis line through centroid
      const dxA = axisB.x - axisA.x;
      const dyA = axisB.y - axisA.y;
      const lenA = Math.hypot(dxA, dyA);
      if (lenA > 1e-10) {
        const ux = dxA / lenA;
        const uy = dyA / lenA;
        const extend = 1e6;
        const fa = w2s(axisA.x - ux * extend, axisA.y - uy * extend);
        const fb = w2s(axisB.x + ux * extend, axisB.y + uy * extend);
        g.lineStyle(1.5, 0xff00ff, 0.6);
        g.moveTo(fa.sx, fa.sy);
        g.lineTo(fb.sx, fb.sy);
      }

      // Centroid marker
      const cs = w2s(c.x, c.y);
      g.lineStyle(1, 0xff66ff, 0.85);
      g.drawCircle(cs.sx, cs.sy, 3);

      // Ghost preview
      g.lineStyle(1.25, 0xff66ff, 0.55);
      for (const f of features) {
        drawTransformedFeaturePreview(g, f, (p) => mirror(p, axisA, axisB), w2s, zoom);
      }
      return;
    }

    // For INVERT: ghost-preview the 180° rotation around the cursor
    if (activeTool === 'INVERT') {
      const selIds = Array.from(useSelectionStore.getState().selectedIds);
      if (selIds.length === 0) return;
      const drawing = useDrawingStore.getState();
      const center = previewPoint;
      const cs = w2s(center.x, center.y);
      // Inversion-center marker (small ring)
      g.lineStyle(1.5, 0xffaa00, 0.85);
      g.drawCircle(cs.sx, cs.sy, 5);
      g.moveTo(cs.sx - 8, cs.sy); g.lineTo(cs.sx + 8, cs.sy);
      g.moveTo(cs.sx, cs.sy - 8); g.lineTo(cs.sx, cs.sy + 8);
      // Ghost preview — point inversion = rotate 180°
      g.lineStyle(1.25, 0xffcc66, 0.55);
      for (const id of selIds) {
        const f = drawing.getFeature(id);
        if (!f) continue;
        drawTransformedFeaturePreview(g, f, (p) => rotate(p, center, Math.PI), w2s, zoom);
      }
      return;
    }

    // For DIM: live preview of the dimension line + the
    // bearing/distance string the surveyor is about to commit
    // to a TEXT feature. Only renders after the first click.
    if (activeTool === 'DIM' && drawingPoints.length === 1) {
      const from = drawingPoints[0];
      const to = previewPoint;
      const fromS = w2s(from.x, from.y);
      const toS = w2s(to.x, to.y);
      // Dimension line — bright cyan with hollow endpoints so
      // the surveyor reads "this is the measurement extent."
      g.lineStyle(1.5, 0x44ddff, 0.85);
      g.moveTo(fromS.sx, fromS.sy);
      g.lineTo(toS.sx, toS.sy);
      g.drawCircle(fromS.sx, fromS.sy, 4);
      g.drawCircle(toS.sx, toS.sy, 4);
      // Midpoint marker — small filled dot where the TEXT
      // feature's anchor will land (with a tiny perpendicular
      // offset). Surveyor can predict the placement before
      // clicking.
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const len = Math.hypot(dx, dy);
      const offset = 6;
      const pxOff = len > 1e-9 ? -dy / len * offset : 0;
      const pyOff = len > 1e-9 ?  dx / len * offset : 0;
      const midS = w2s((from.x + to.x) / 2 + pxOff, (from.y + to.y) / 2 + pyOff);
      g.beginFill(0x44ddff, 0.95);
      g.drawCircle(midS.sx, midS.sy, 3);
      g.endFill();
      return;
    }

    // For MEASURE_AREA: live polygon preview — already-placed
    // vertices form a closed magenta loop with a translucent
    // fill; the cursor's last leg + close-back leg are
    // highlighted so the surveyor can see the next-click
    // shape and predict the area before clicking.
    if (activeTool === 'MEASURE_AREA' && drawingPoints.length >= 1) {
      // Build the closed polygon (existing vertices + cursor)
      const verts = [...drawingPoints, previewPoint];
      // Translucent fill so the surveyor reads the area at a
      // glance — only when ≥ 3 vertices form a real polygon.
      if (verts.length >= 3) {
        g.beginFill(0xff66cc, 0.12);
        const p0 = w2s(verts[0].x, verts[0].y);
        g.moveTo(p0.sx, p0.sy);
        for (let i = 1; i < verts.length; i += 1) {
          const p = w2s(verts[i].x, verts[i].y);
          g.lineTo(p.sx, p.sy);
        }
        g.lineTo(p0.sx, p0.sy); // close back
        g.endFill();
      }
      // Outline — magenta polyline through every vertex
      g.lineStyle(1.5, 0xff66cc, 0.85);
      const sp0 = w2s(drawingPoints[0].x, drawingPoints[0].y);
      g.moveTo(sp0.sx, sp0.sy);
      for (let i = 1; i < drawingPoints.length; i += 1) {
        const sp = w2s(drawingPoints[i].x, drawingPoints[i].y);
        g.lineTo(sp.sx, sp.sy);
      }
      // Live leg from last vertex to cursor
      const lastVert = drawingPoints[drawingPoints.length - 1];
      const lastS = w2s(lastVert.x, lastVert.y);
      const cs = w2s(previewPoint.x, previewPoint.y);
      g.lineStyle(2, 0xff44aa, 0.95);
      g.moveTo(lastS.sx, lastS.sy);
      g.lineTo(cs.sx, cs.sy);
      // Close-back leg from cursor to first vertex (only when ≥ 2 vertices already placed)
      if (drawingPoints.length >= 2) {
        g.lineStyle(1.25, 0xff66cc, 0.55);
        g.moveTo(cs.sx, cs.sy);
        g.lineTo(sp0.sx, sp0.sy);
      }
      // Vertex markers — Slice W10 bumps the visible hit
      // targets from 4 px → 7 px (with a 1.5 px outline ring)
      // so surveyors don't squint at click affordances. The
      // first vertex gets an extra ring so the close-back leg
      // is unambiguous when the cursor crosses the polygon.
      g.lineStyle(1.5, 0xffffff, 0.85);
      g.beginFill(0xff66cc, 0.95);
      for (const v of drawingPoints) {
        const sp = w2s(v.x, v.y);
        g.drawCircle(sp.sx, sp.sy, 7);
      }
      g.endFill();
      // First-vertex emphasis ring — signals where "close" lands.
      if (drawingPoints.length >= 3) {
        const sp = w2s(drawingPoints[0].x, drawingPoints[0].y);
        g.lineStyle(1.5, 0xffeeff, 0.95);
        g.drawCircle(sp.sx, sp.sy, 11);
      }
      // Cursor marker
      g.lineStyle(1.5, 0xff44aa, 0.95);
      g.drawCircle(cs.sx, cs.sy, 7);
      return;
    }

    // Slice W11 — DRAW_FREEHAND live preview. While the user is
    // dragging, render the running stroke through `drawingPoints`
    // in the current tool drawStyle so the surveyor sees the
    // line they're about to commit. We skip the close-back leg
    // and translucent fill since freehand strokes are open by
    // default.
    if (activeTool === 'DRAW_FREEHAND' && drawingPoints.length >= 1) {
      const ds = useToolStore.getState().state.drawStyle;
      // Parse `#rrggbb` → 0xrrggbb for Pixi; fall back to magenta
      // when the surveyor hasn't picked an override.
      let strokeColor = 0xff44aa;
      if (ds.color && /^#[0-9a-fA-F]{6}$/.test(ds.color)) {
        strokeColor = parseInt(ds.color.slice(1), 16);
      }
      const strokeAlpha = ds.opacity != null && Number.isFinite(ds.opacity) ? Math.max(0, Math.min(1, ds.opacity)) : 0.9;
      const strokeWeight = ds.lineWeight != null && Number.isFinite(ds.lineWeight) && ds.lineWeight > 0 ? ds.lineWeight : 1.5;
      g.lineStyle(strokeWeight, strokeColor, strokeAlpha);
      const fp0 = w2s(drawingPoints[0].x, drawingPoints[0].y);
      g.moveTo(fp0.sx, fp0.sy);
      for (let i = 1; i < drawingPoints.length; i += 1) {
        const fp = w2s(drawingPoints[i].x, drawingPoints[i].y);
        g.lineTo(fp.sx, fp.sy);
      }
      // Cursor head so the surveyor sees where the next sample lands.
      const lastFh = drawingPoints[drawingPoints.length - 1];
      const headS = w2s(lastFh.x, lastFh.y);
      g.lineStyle(1, 0xffffff, 0.85);
      g.drawCircle(headS.sx, headS.sy, 3);
      return;
    }

    // For INVERSE: render the running measure-path chain plus
    // a live leg from the last clicked point to the cursor so
    // the surveyor can sight the bearing+distance before
    // committing each click. Bearing+distance values land in
    // the command bar on every click via the click handler.
    if (activeTool === 'INVERSE' && drawingPoints.length >= 1) {
      // Faint chain through every clicked point
      g.lineStyle(1.5, 0xffcc66, 0.55);
      const p0 = w2s(drawingPoints[0].x, drawingPoints[0].y);
      g.moveTo(p0.sx, p0.sy);
      for (let i = 1; i < drawingPoints.length; i += 1) {
        const p = w2s(drawingPoints[i].x, drawingPoints[i].y);
        g.lineTo(p.sx, p.sy);
      }
      // Endpoint markers — small filled dots at every node
      g.beginFill(0xffcc66, 0.95);
      for (const wp of drawingPoints) {
        const sp = w2s(wp.x, wp.y);
        g.drawCircle(sp.sx, sp.sy, 4);
      }
      g.endFill();
      // Live leg — bright orange dashed-look from last node to cursor
      const last = drawingPoints[drawingPoints.length - 1];
      const ls = w2s(last.x, last.y);
      const cs = w2s(previewPoint.x, previewPoint.y);
      g.lineStyle(2, 0xffaa33, 0.95);
      g.moveTo(ls.sx, ls.sy);
      g.lineTo(cs.sx, cs.sy);
      // Tip marker — hollow circle at the cursor end so the
      // user knows that's the new node about to be added.
      g.lineStyle(1.5, 0xffaa33, 0.95);
      g.drawCircle(cs.sx, cs.sy, 5);
      return;
    }

    // For CHAMFER: same flow as FILLET preview but ghosts a
    // straight bevel between the two trim points instead of
    // an arc.
    if (activeTool === 'CHAMFER') {
      const drawing = useDrawingStore.getState();
      const ts = useToolStore.getState().state;
      const all = drawing.getAllFeatures();

      if (ts.chamferPickedLineId) {
        const f = drawing.getFeature(ts.chamferPickedLineId);
        if (f && f.geometry.type === 'LINE' && f.geometry.start && f.geometry.end) {
          const a = w2s(f.geometry.start.x, f.geometry.start.y);
          const b = w2s(f.geometry.end.x, f.geometry.end.y);
          g.lineStyle(2.5, 0x99ff44, 0.6);
          g.moveTo(a.sx, a.sy);
          g.lineTo(b.sx, b.sy);
          if (ts.chamferPickedClickPoint) {
            const cp = w2s(ts.chamferPickedClickPoint.x, ts.chamferPickedClickPoint.y);
            g.beginFill(0x99ff44, 0.95);
            g.drawCircle(cp.sx, cp.sy, 4);
            g.endFill();
          }
        }
      }

      let hoverId: string | null = null;
      let hoverDist = Infinity;
      for (const f of all) {
        if (f.geometry.type !== 'LINE') continue;
        const fg = f.geometry;
        if (!fg.start || !fg.end) continue;
        const dx = fg.end.x - fg.start.x;
        const dy = fg.end.y - fg.start.y;
        const len2 = dx * dx + dy * dy;
        if (len2 < 1e-20) continue;
        let t = ((previewPoint.x - fg.start.x) * dx + (previewPoint.y - fg.start.y) * dy) / len2;
        t = Math.max(0, Math.min(1, t));
        const px = fg.start.x + t * dx;
        const py = fg.start.y + t * dy;
        const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
        const dPx = d * useViewportStore.getState().zoom;
        if (dPx < hoverDist && dPx < 14) {
          hoverDist = dPx;
          hoverId = f.id;
        }
      }
      if (hoverId && hoverId !== ts.chamferPickedLineId) {
        const f = drawing.getFeature(hoverId);
        if (f && f.geometry.type === 'LINE' && f.geometry.start && f.geometry.end) {
          const a = w2s(f.geometry.start.x, f.geometry.start.y);
          const b = w2s(f.geometry.end.x, f.geometry.end.y);
          g.lineStyle(2, 0x88ff88, 0.45);
          g.moveTo(a.sx, a.sy);
          g.lineTo(b.sx, b.sy);
        }
      }

      if (ts.chamferPickedLineId && hoverId && hoverId !== ts.chamferPickedLineId && ts.chamferPickedClickPoint) {
        const f1 = drawing.getFeature(ts.chamferPickedLineId);
        const f2 = drawing.getFeature(hoverId);
        if (
          f1 && f2 &&
          f1.geometry.type === 'LINE' && f2.geometry.type === 'LINE' &&
          f1.geometry.start && f1.geometry.end && f2.geometry.start && f2.geometry.end
        ) {
          const previewBevel = computeChamferPreview(
            f1.geometry.start, f1.geometry.end, ts.chamferPickedClickPoint,
            f2.geometry.start, f2.geometry.end, previewPoint,
            ts.chamferDistance1, ts.chamferDistance2,
          );
          if (previewBevel) {
            g.lineStyle(2, 0x44ddff, 0.85);
            const t1 = w2s(previewBevel.tangent1.x, previewBevel.tangent1.y);
            const t2 = w2s(previewBevel.tangent2.x, previewBevel.tangent2.y);
            g.moveTo(t1.sx, t1.sy);
            g.lineTo(t2.sx, t2.sy);
            g.beginFill(0x44ddff, 0.95);
            g.drawCircle(t1.sx, t1.sy, 3);
            g.drawCircle(t2.sx, t2.sy, 3);
            g.endFill();
          }
        }
      }
      return;
    }

    // For FILLET: highlight the picked line(s) and ghost the
    // arc when both are picked OR (during phase 2) when the
    // cursor is hovering a candidate second line.
    if (activeTool === 'FILLET') {
      const drawing = useDrawingStore.getState();
      const ts = useToolStore.getState().state;
      const all = drawing.getAllFeatures();

      // Highlight the already-picked first line in lime so the
      // surveyor sees the locked-in selection.
      if (ts.filletPickedLineId) {
        const f = drawing.getFeature(ts.filletPickedLineId);
        if (f && f.geometry.type === 'LINE' && f.geometry.start && f.geometry.end) {
          const a = w2s(f.geometry.start.x, f.geometry.start.y);
          const b = w2s(f.geometry.end.x, f.geometry.end.y);
          g.lineStyle(2.5, 0x99ff44, 0.6);
          g.moveTo(a.sx, a.sy);
          g.lineTo(b.sx, b.sy);
          // Click marker
          if (ts.filletPickedClickPoint) {
            const cp = w2s(ts.filletPickedClickPoint.x, ts.filletPickedClickPoint.y);
            g.beginFill(0x99ff44, 0.95);
            g.drawCircle(cp.sx, cp.sy, 4);
            g.endFill();
          }
        }
      }

      // Hit-test for the cursor's candidate line.
      let hoverId: string | null = null;
      let hoverDist = Infinity;
      for (const f of all) {
        if (f.geometry.type !== 'LINE') continue;
        const fg = f.geometry;
        if (!fg.start || !fg.end) continue;
        const dx = fg.end.x - fg.start.x;
        const dy = fg.end.y - fg.start.y;
        const len2 = dx * dx + dy * dy;
        if (len2 < 1e-20) continue;
        let t = ((previewPoint.x - fg.start.x) * dx + (previewPoint.y - fg.start.y) * dy) / len2;
        t = Math.max(0, Math.min(1, t));
        const px = fg.start.x + t * dx;
        const py = fg.start.y + t * dy;
        const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
        const dPx = d * useViewportStore.getState().zoom;
        if (dPx < hoverDist && dPx < 14) {
          hoverDist = dPx;
          hoverId = f.id;
        }
      }
      if (hoverId && hoverId !== ts.filletPickedLineId) {
        const f = drawing.getFeature(hoverId);
        if (f && f.geometry.type === 'LINE' && f.geometry.start && f.geometry.end) {
          const a = w2s(f.geometry.start.x, f.geometry.start.y);
          const b = w2s(f.geometry.end.x, f.geometry.end.y);
          g.lineStyle(2, 0x88ff88, 0.45);
          g.moveTo(a.sx, a.sy);
          g.lineTo(b.sx, b.sy);
        }
      }

      // Phase 2 preview — both lines picked, sketch the
      // resulting arc + trimmed lines.
      if (ts.filletPickedLineId && hoverId && hoverId !== ts.filletPickedLineId && ts.filletPickedClickPoint) {
        const f1 = drawing.getFeature(ts.filletPickedLineId);
        const f2 = drawing.getFeature(hoverId);
        if (
          f1 && f2 &&
          f1.geometry.type === 'LINE' && f2.geometry.type === 'LINE' &&
          f1.geometry.start && f1.geometry.end && f2.geometry.start && f2.geometry.end
        ) {
          const previewArc = computeFilletPreview(
            f1.geometry.start, f1.geometry.end, ts.filletPickedClickPoint,
            f2.geometry.start, f2.geometry.end, previewPoint,
            ts.filletRadius,
          );
          if (previewArc) {
            // Bright cyan arc + tangent stubs
            g.lineStyle(2, 0x44ddff, 0.85);
            // Arc samples
            let s = previewArc.startAngle;
            let e = previewArc.endAngle;
            if (previewArc.anticlockwise) {
              if (e <= s) e += 2 * Math.PI;
            } else {
              if (s <= e) s += 2 * Math.PI;
              [s, e] = [e, s];
            }
            const samples = 32;
            const span = e - s;
            for (let i = 0; i <= samples; i += 1) {
              const a = s + span * (i / samples);
              const wx = previewArc.center.x + previewArc.radius * Math.cos(a);
              const wy = previewArc.center.y + previewArc.radius * Math.sin(a);
              const sp = w2s(wx, wy);
              if (i === 0) g.moveTo(sp.sx, sp.sy);
              else g.lineTo(sp.sx, sp.sy);
            }
            // Tangent point markers
            g.beginFill(0x44ddff, 0.95);
            const t1 = w2s(previewArc.tangent1.x, previewArc.tangent1.y);
            const t2 = w2s(previewArc.tangent2.x, previewArc.tangent2.y);
            g.drawCircle(t1.sx, t1.sy, 3);
            g.drawCircle(t2.sx, t2.sy, 3);
            g.endFill();
          }
        }
      }

      return;
    }

    // For JOIN: highlight every selected vertex-chain feature
    // and drop a magenta dot at every endpoint so the
    // surveyor sees how many endpoints will need to align.
    // We don't try to compute the joined polyline here — the
    // operation is fast and runs on click commit anyway, and
    // partial-selection states can be ambiguous.
    if (activeTool === 'JOIN') {
      const drawing = useDrawingStore.getState();
      const selIds = Array.from(useSelectionStore.getState().selectedIds);
      g.lineStyle(2, 0xff66ff, 0.6);
      for (const id of selIds) {
        const f = drawing.getFeature(id);
        if (!f) continue;
        const fg = f.geometry;
        let chain: Point2D[] | null = null;
        if (fg.type === 'LINE' && fg.start && fg.end) chain = [fg.start, fg.end];
        else if (fg.type === 'POLYLINE' && fg.vertices && fg.vertices.length >= 2) chain = fg.vertices;
        if (!chain) continue;
        // Draw the chain in a light magenta
        const p0 = w2s(chain[0].x, chain[0].y);
        g.moveTo(p0.sx, p0.sy);
        for (let i = 1; i < chain.length; i += 1) {
          const p = w2s(chain[i].x, chain[i].y);
          g.lineTo(p.sx, p.sy);
        }
        // Endpoints — bright magenta dots
        g.beginFill(0xff66ff, 0.95);
        const ep0 = w2s(chain[0].x, chain[0].y);
        const ep1 = w2s(chain[chain.length - 1].x, chain[chain.length - 1].y);
        g.drawCircle(ep0.sx, ep0.sy, 4);
        g.drawCircle(ep1.sx, ep1.sy, 4);
        g.endFill();
      }
      // Crosshair on cursor + a small "+" marker so the user
      // knows clicking adds to the selection.
      const cs = w2s(previewPoint.x, previewPoint.y);
      g.lineStyle(1, 0xff66ff, 0.65);
      g.moveTo(cs.sx - 5, cs.sy); g.lineTo(cs.sx + 5, cs.sy);
      g.moveTo(cs.sx, cs.sy - 5); g.lineTo(cs.sx, cs.sy + 5);
      return;
    }

    // For EXTEND: show the extended geometry — a green ghost
    // line from the chain's nearest endpoint along its
    // tangent direction to the closest target intersection.
    // No target found = no ghost (just the source highlighted)
    // so the surveyor knows the click would be a no-op.
    if (activeTool === 'EXTEND') {
      const drawing = useDrawingStore.getState();
      const all = drawing.getAllFeatures();

      // Hit-test for any LINE / POLYLINE under the cursor.
      let bestId: string | null = null;
      let bestChain: Point2D[] | null = null;
      let bestDist = Infinity;
      for (const f of all) {
        const fg = f.geometry;
        let chain: Point2D[] | null = null;
        if (fg.type === 'LINE' && fg.start && fg.end) chain = [fg.start, fg.end];
        else if (fg.type === 'POLYLINE' && fg.vertices && fg.vertices.length >= 2) chain = fg.vertices;
        if (!chain) continue;
        for (let i = 0; i + 1 < chain.length; i += 1) {
          const a = chain[i];
          const b = chain[i + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          if (len2 < 1e-20) continue;
          let t = ((previewPoint.x - a.x) * dx + (previewPoint.y - a.y) * dy) / len2;
          t = Math.max(0, Math.min(1, t));
          const px = a.x + t * dx;
          const py = a.y + t * dy;
          const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < bestDist && dPx < 14) {
            bestDist = dPx;
            bestId = f.id;
            bestChain = chain;
          }
        }
      }

      if (!bestId || !bestChain) {
        const cs = w2s(previewPoint.x, previewPoint.y);
        g.beginFill(0x666666, 0.5);
        g.drawCircle(cs.sx, cs.sy, 3);
        g.endFill();
        return;
      }

      // Pick the endpoint nearer to the cursor — that's the
      // end the operation will extend.
      const chain = bestChain;
      const startPt = chain[0];
      const endPt = chain[chain.length - 1];
      const dStart = Math.hypot(previewPoint.x - startPt.x, previewPoint.y - startPt.y);
      const dEnd = Math.hypot(previewPoint.x - endPt.x, previewPoint.y - endPt.y);
      const extendStart = dStart < dEnd;
      const anchor = extendStart ? startPt : endPt;
      const tangentSrc = extendStart ? chain[1] : chain[chain.length - 2];
      const tx0 = anchor.x - tangentSrc.x;
      const ty0 = anchor.y - tangentSrc.y;
      const tlen = Math.hypot(tx0, ty0);
      if (tlen < 1e-10) return;
      const tx = tx0 / tlen;
      const ty = ty0 / tlen;

      // Find the closest forward target intersection.
      let bestS = Infinity;
      let bestTargetPt: Point2D | null = null;
      for (const t of all) {
        if (t.id === bestId) continue;
        const tg = t.geometry;
        let segs: Array<[Point2D, Point2D]> | null = null;
        if (tg.type === 'LINE' && tg.start && tg.end) segs = [[tg.start, tg.end]];
        else if ((tg.type === 'POLYLINE' || tg.type === 'MIXED_GEOMETRY') && tg.vertices && tg.vertices.length >= 2) {
          segs = [];
          for (let k = 0; k + 1 < tg.vertices.length; k += 1) segs.push([tg.vertices[k], tg.vertices[k + 1]]);
        } else if (tg.type === 'POLYGON' && tg.vertices && tg.vertices.length >= 2) {
          segs = [];
          for (let k = 0; k < tg.vertices.length; k += 1) segs!.push([tg.vertices[k], tg.vertices[(k + 1) % tg.vertices.length]]);
        }
        if (!segs) continue;
        for (const [c, d] of segs) {
          const dxCd = d.x - c.x;
          const dyCd = d.y - c.y;
          const denom = tx * dyCd - ty * dxCd;
          if (Math.abs(denom) < 1e-10) continue;
          const cxAx = c.x - anchor.x;
          const cyAy = c.y - anchor.y;
          const s = (cxAx * dyCd - cyAy * dxCd) / denom;
          const u = (cxAx * ty - cyAy * tx) / denom;
          if (s <= 1e-6) continue;
          if (u < -1e-6 || u > 1 + 1e-6) continue;
          if (s < bestS) {
            bestS = s;
            bestTargetPt = { x: anchor.x + s * tx, y: anchor.y + s * ty };
          }
        }
      }

      // Highlight the source chain in faint green so the
      // surveyor knows what they're aiming at.
      g.lineStyle(2, 0x77ff77, 0.45);
      const p0 = w2s(chain[0].x, chain[0].y);
      g.moveTo(p0.sx, p0.sy);
      for (let i = 1; i < chain.length; i += 1) {
        const p = w2s(chain[i].x, chain[i].y);
        g.lineTo(p.sx, p.sy);
      }

      if (!bestTargetPt) {
        // No forward intersection — flag the anchor with a
        // grey ring so the user can see no-op state.
        const ap = w2s(anchor.x, anchor.y);
        g.lineStyle(1.5, 0x888888, 0.7);
        g.drawCircle(ap.sx, ap.sy, 5);
        return;
      }

      // Bright green extension preview: anchor → target intersection.
      const ap = w2s(anchor.x, anchor.y);
      const tp = w2s(bestTargetPt.x, bestTargetPt.y);
      g.lineStyle(2, 0x44ff44, 0.95);
      g.moveTo(ap.sx, ap.sy);
      g.lineTo(tp.sx, tp.sy);
      // Mark the new endpoint with a small filled circle.
      g.beginFill(0x44ff44, 0.95);
      g.drawCircle(tp.sx, tp.sy, 4);
      g.endFill();
      return;
    }

    // For TRIM: highlight the portion of the feature that
    // would be removed (between the two adjacent
    // intersections, or back to an endpoint when only one
    // side has a crossing). Surveyors need to see the
    // doomed section explicitly so a misclick doesn't
    // amputate the wrong leg.
    if (activeTool === 'TRIM') {
      const drawing = useDrawingStore.getState();
      const all = drawing.getAllFeatures();

      // Hit-test for any LINE / POLYLINE under the cursor.
      // POLYGON is not a valid trim source (the wrap-around
      // case is ambiguous when there's no crossing) so we
      // skip it here too.
      let bestId: string | null = null;
      let bestChain: Point2D[] | null = null;
      let bestDist = Infinity;
      for (const f of all) {
        const fg = f.geometry;
        let chain: Point2D[] | null = null;
        if (fg.type === 'LINE' && fg.start && fg.end) chain = [fg.start, fg.end];
        else if (fg.type === 'POLYLINE' && fg.vertices && fg.vertices.length >= 2) chain = fg.vertices;
        if (!chain) continue;
        for (let i = 0; i + 1 < chain.length; i += 1) {
          const a = chain[i];
          const b = chain[i + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          if (len2 < 1e-20) continue;
          let t = ((previewPoint.x - a.x) * dx + (previewPoint.y - a.y) * dy) / len2;
          t = Math.max(0, Math.min(1, t));
          const px = a.x + t * dx;
          const py = a.y + t * dy;
          const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < bestDist && dPx < 14) {
            bestDist = dPx;
            bestId = f.id;
            bestChain = chain;
          }
        }
      }

      if (!bestId || !bestChain) {
        const cs = w2s(previewPoint.x, previewPoint.y);
        g.beginFill(0x666666, 0.5);
        g.drawCircle(cs.sx, cs.sy, 3);
        g.endFill();
        return;
      }

      // Compute cursor's chain parameter + adjacent
      // intersections, exactly like trimFeatureAt does.
      const chain = bestChain;
      const targets = all.filter((t) => t.id !== bestId);
      const ints: Array<{ chainParam: number; pt: Point2D }> = [];
      for (let i = 0; i + 1 < chain.length; i += 1) {
        const a = chain[i];
        const b = chain[i + 1];
        const dxA = b.x - a.x;
        const dyA = b.y - a.y;
        const len2 = dxA * dxA + dyA * dyA;
        if (len2 < 1e-20) continue;
        for (const t of targets) {
          const tg = t.geometry;
          let segs: Array<[Point2D, Point2D]> | null = null;
          if (tg.type === 'LINE' && tg.start && tg.end) segs = [[tg.start, tg.end]];
          else if ((tg.type === 'POLYLINE' || tg.type === 'MIXED_GEOMETRY') && tg.vertices && tg.vertices.length >= 2) {
            segs = [];
            for (let k = 0; k + 1 < tg.vertices.length; k += 1) segs.push([tg.vertices[k], tg.vertices[k + 1]]);
          } else if (tg.type === 'POLYGON' && tg.vertices && tg.vertices.length >= 2) {
            segs = [];
            for (let k = 0; k < tg.vertices.length; k += 1) segs!.push([tg.vertices[k], tg.vertices[(k + 1) % tg.vertices.length]]);
          }
          if (!segs) continue;
          for (const [c, d] of segs) {
            // Inline segmentSegmentIntersection
            const denom = (a.x - b.x) * (c.y - d.y) - (a.y - b.y) * (c.x - d.x);
            if (Math.abs(denom) < 1e-10) continue;
            const tParam = ((a.x - c.x) * (c.y - d.y) - (a.y - c.y) * (c.x - d.x)) / denom;
            const uParam = -((a.x - b.x) * (a.y - c.y) - (a.y - b.y) * (a.x - c.x)) / denom;
            if (tParam < 0 || tParam > 1 || uParam < 0 || uParam > 1) continue;
            const ipt = { x: a.x + tParam * (b.x - a.x), y: a.y + tParam * (b.y - a.y) };
            ints.push({ chainParam: i + tParam, pt: ipt });
          }
        }
      }
      ints.sort((p, q) => p.chainParam - q.chainParam);

      // Cursor chain param
      let cursorParam = 0;
      let curBestDist = Infinity;
      for (let i = 0; i + 1 < chain.length; i += 1) {
        const a = chain[i];
        const b = chain[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        if (len2 < 1e-20) continue;
        let t = ((previewPoint.x - a.x) * dx + (previewPoint.y - a.y) * dy) / len2;
        t = Math.max(0, Math.min(1, t));
        const px = a.x + t * dx;
        const py = a.y + t * dy;
        const dd = Math.hypot(previewPoint.x - px, previewPoint.y - py);
        if (dd < curBestDist) {
          curBestDist = dd;
          cursorParam = i + t;
        }
      }

      const eps = 1e-6;
      let leftP = -1;
      let rightP = chain.length - 1 + 1; // beyond end
      let hasLeft = false;
      let hasRight = false;
      for (const it of ints) {
        if (it.chainParam <= cursorParam - eps) {
          if (it.chainParam > leftP) { leftP = it.chainParam; hasLeft = true; }
        } else if (it.chainParam >= cursorParam + eps) {
          if (it.chainParam < rightP) { rightP = it.chainParam; hasRight = true; }
        }
      }

      // Build the doomed-segment vertex list.
      // - Both crossings present: from leftP to rightP.
      // - Only left: from leftP to chain end.
      // - Only right: from chain start to rightP.
      // - Neither: whole chain (will be deleted).
      let pStart: number;
      let pEnd: number;
      if (hasLeft && hasRight) { pStart = leftP; pEnd = rightP; }
      else if (hasLeft) { pStart = leftP; pEnd = chain.length - 1; }
      else if (hasRight) { pStart = 0; pEnd = rightP; }
      else { pStart = 0; pEnd = chain.length - 1; }

      // Inline a tiny chain slicer to render the doomed
      // section without recomputing in operations.ts.
      const sliceVerts: Point2D[] = [];
      const sStartSeg = Math.floor(pStart);
      const sStartT = pStart - sStartSeg;
      const sEndSeg = Math.floor(pEnd);
      const sEndT = pEnd - sEndSeg;
      const a0 = chain[Math.max(0, Math.min(chain.length - 1, sStartSeg))];
      if (sStartSeg + 1 < chain.length) {
        const b0 = chain[sStartSeg + 1];
        sliceVerts.push({
          x: a0.x + sStartT * (b0.x - a0.x),
          y: a0.y + sStartT * (b0.y - a0.y),
        });
      } else {
        sliceVerts.push({ ...a0 });
      }
      for (let k = sStartSeg + 1; k <= sEndSeg; k += 1) {
        if (k < 0 || k >= chain.length) continue;
        sliceVerts.push({ ...chain[k] });
      }
      if (sEndSeg + 1 < chain.length && sEndT > 0) {
        const a1 = chain[sEndSeg];
        const b1 = chain[sEndSeg + 1];
        sliceVerts.push({
          x: a1.x + sEndT * (b1.x - a1.x),
          y: a1.y + sEndT * (b1.y - a1.y),
        });
      }

      // Render the doomed section in red so the surveyor
      // sees what's about to disappear.
      if (sliceVerts.length >= 2) {
        g.lineStyle(2.5, 0xff5555, 0.8);
        const p0 = w2s(sliceVerts[0].x, sliceVerts[0].y);
        g.moveTo(p0.sx, p0.sy);
        for (let i = 1; i < sliceVerts.length; i += 1) {
          const p = w2s(sliceVerts[i].x, sliceVerts[i].y);
          g.lineTo(p.sx, p.sy);
        }
      }

      // Mark each crossing intersection on the chain so the
      // surveyor can see where the trim will land.
      g.beginFill(0xff5555, 0.95);
      for (const it of ints) {
        const ip = w2s(it.pt.x, it.pt.y);
        g.drawCircle(ip.sx, ip.sy, 4);
      }
      g.endFill();
      return;
    }

    // For REMOVE_VERTEX: highlight the hovered POLYLINE /
    // POLYGON in faint red and mark the closest vertex
    // within pick radius with a red X. When the chain has
    // already shrunk to its minimum (2 / 3 vertices) every
    // vertex shows a grey "no-op" indicator instead.
    if (activeTool === 'REMOVE_VERTEX') {
      const drawing = useDrawingStore.getState();
      const all = drawing.getAllFeatures();
      let bestId: string | null = null;
      let bestChain: Point2D[] | null = null;
      let bestIsClosed = false;
      let bestIsSpline = false;
      let bestVertexIdx = -1;
      let bestVertexDist = Infinity;
      for (const f of all) {
        const fg = f.geometry;
        let chain: Point2D[] | null = null;
        let isClosed = false;
        let isSpline = false;
        if (fg.type === 'POLYLINE' && fg.vertices && fg.vertices.length >= 2) chain = fg.vertices;
        else if (fg.type === 'MIXED_GEOMETRY' && fg.vertices && fg.vertices.length >= 2) chain = fg.vertices;
        else if (fg.type === 'POLYGON' && fg.vertices && fg.vertices.length >= 3) {
          chain = fg.vertices;
          isClosed = true;
        } else if (fg.type === 'SPLINE' && fg.spline) {
          // Treat the spline's on-curve nodes as the editable "vertices".
          const idx = splineNodeIndices(fg.spline);
          if (idx.length >= 2) { chain = idx.map((j) => fg.spline!.controlPoints[j]); isSpline = true; }
        }
        if (!chain) continue;
        for (let i = 0; i < chain.length; i += 1) {
          const v = chain[i];
          const d = Math.hypot(previewPoint.x - v.x, previewPoint.y - v.y);
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < bestVertexDist && dPx < 18) {
            bestVertexDist = dPx;
            bestId = f.id;
            bestChain = chain;
            bestIsClosed = isClosed;
            bestIsSpline = isSpline;
            bestVertexIdx = i;
          }
        }
      }
      if (!bestId || !bestChain || bestVertexIdx < 0) {
        const cs = w2s(previewPoint.x, previewPoint.y);
        g.beginFill(0x666666, 0.5);
        g.drawCircle(cs.sx, cs.sy, 3);
        g.endFill();
        return;
      }
      // Outline the chosen feature in faint red. For splines we skip the
      // straight control-polygon outline (it would draw chords across the
      // curve); the curved feature itself is already visible underneath.
      if (!bestIsSpline) {
        g.lineStyle(2, 0xff5566, 0.45);
        const sp0 = w2s(bestChain[0].x, bestChain[0].y);
        g.moveTo(sp0.sx, sp0.sy);
        for (let i = 1; i < bestChain.length; i += 1) {
          const sp = w2s(bestChain[i].x, bestChain[i].y);
          g.lineTo(sp.sx, sp.sy);
        }
        if (bestIsClosed) g.lineTo(sp0.sx, sp0.sy);
      }
      // Existing vertices / nodes — small dim red dots
      g.beginFill(0xff5566, 0.55);
      for (const v of bestChain) {
        const sp = w2s(v.x, v.y);
        g.drawCircle(sp.sx, sp.sy, 3);
      }
      g.endFill();
      // Target vertex — bright X (or grey ring when at min count). Splines need
      // 3 nodes to remove one (keeps ≥2); polylines 2, polygons 3.
      const minVerts = bestIsSpline ? 2 : (bestIsClosed ? 3 : 2);
      const blocked = bestChain.length <= minVerts;
      const tv = bestChain[bestVertexIdx];
      const tvS = w2s(tv.x, tv.y);
      if (blocked) {
        g.lineStyle(1.5, 0x888888, 0.85);
        g.drawCircle(tvS.sx, tvS.sy, 7);
      } else {
        g.lineStyle(2.5, 0xff3344, 0.95);
        g.moveTo(tvS.sx - 7, tvS.sy - 7); g.lineTo(tvS.sx + 7, tvS.sy + 7);
        g.moveTo(tvS.sx - 7, tvS.sy + 7); g.lineTo(tvS.sx + 7, tvS.sy - 7);
      }
      return;
    }

    // For INSERT_VERTEX: highlight the hovered POLYLINE /
    // POLYGON in faint cyan and drop a small filled cyan
    // marker at the closest point on the geometry — that's
    // where the new vertex will land.
    if (activeTool === 'INSERT_VERTEX') {
      const drawing = useDrawingStore.getState();
      const all = drawing.getAllFeatures();
      let bestId: string | null = null;
      let bestChain: Point2D[] | null = null;
      let bestIsClosed = false;
      let bestIsSpline = false;
      let bestDist = Infinity;
      let bestInsertPt: Point2D | null = null;
      for (const f of all) {
        const fg = f.geometry;
        if (fg.type === 'SPLINE' && fg.spline) {
          // Closest point ON the curve is where the new node will land.
          const cps = closestPointOnSpline(fg.spline, previewPoint);
          if (cps) {
            const dPx = cps.dist * useViewportStore.getState().zoom;
            if (dPx < bestDist && dPx < 14) {
              bestDist = dPx;
              bestId = f.id;
              bestChain = splineNodeIndices(fg.spline).map((j) => fg.spline!.controlPoints[j]);
              bestIsClosed = false;
              bestIsSpline = true;
              bestInsertPt = cps.point;
            }
          }
          continue;
        }
        let chain: Point2D[] | null = null;
        let isClosed = false;
        if (fg.type === 'POLYLINE' && fg.vertices && fg.vertices.length >= 2) chain = fg.vertices;
        else if (fg.type === 'MIXED_GEOMETRY' && fg.vertices && fg.vertices.length >= 2) chain = fg.vertices;
        else if (fg.type === 'POLYGON' && fg.vertices && fg.vertices.length >= 2) {
          chain = fg.vertices;
          isClosed = true;
        }
        if (!chain) continue;
        const segCount = isClosed ? chain.length : chain.length - 1;
        for (let i = 0; i < segCount; i += 1) {
          const a = chain[i];
          const b = chain[(i + 1) % chain.length];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          if (len2 < 1e-20) continue;
          let t = ((previewPoint.x - a.x) * dx + (previewPoint.y - a.y) * dy) / len2;
          t = Math.max(0, Math.min(1, t));
          const px = a.x + t * dx;
          const py = a.y + t * dy;
          const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < bestDist && dPx < 14) {
            bestDist = dPx;
            bestId = f.id;
            bestChain = chain;
            bestIsClosed = isClosed;
            bestIsSpline = false;
            bestInsertPt = { x: px, y: py };
          }
        }
      }
      if (!bestId || !bestChain || !bestInsertPt) {
        const cs = w2s(previewPoint.x, previewPoint.y);
        g.beginFill(0x666666, 0.5);
        g.drawCircle(cs.sx, cs.sy, 3);
        g.endFill();
        return;
      }
      // Faint outline of the source (skipped for splines — chords would
      // cut across the visible curve; we just dot the nodes + landing point).
      if (!bestIsSpline) {
        g.lineStyle(2, 0x44ddff, 0.45);
        const sp0 = w2s(bestChain[0].x, bestChain[0].y);
        g.moveTo(sp0.sx, sp0.sy);
        for (let i = 1; i < bestChain.length; i += 1) {
          const sp = w2s(bestChain[i].x, bestChain[i].y);
          g.lineTo(sp.sx, sp.sy);
        }
        if (bestIsClosed) g.lineTo(sp0.sx, sp0.sy);
      }
      // Existing vertices / nodes — small dim dots
      g.beginFill(0x44ddff, 0.45);
      for (const v of bestChain) {
        const sp = w2s(v.x, v.y);
        g.drawCircle(sp.sx, sp.sy, 2);
      }
      g.endFill();
      // Insert position — bright cyan ring + crosshair
      const ip = w2s(bestInsertPt.x, bestInsertPt.y);
      g.lineStyle(2, 0x44ddff, 0.95);
      g.drawCircle(ip.sx, ip.sy, 5);
      g.moveTo(ip.sx - 8, ip.sy); g.lineTo(ip.sx + 8, ip.sy);
      g.moveTo(ip.sx, ip.sy - 8); g.lineTo(ip.sx, ip.sy + 8);
      return;
    }

    // For SIMPLIFY_POLYLINE: highlight the hovered chain in
    // faint orange, then run RDP at the toolbar tolerance
    // and ghost the predicted reduced chain in bright orange
    // so the surveyor sees both vertex counts at a glance.
    if (activeTool === 'SIMPLIFY_POLYLINE') {
      const drawing = useDrawingStore.getState();
      const ts = useToolStore.getState().state;
      const all = drawing.getAllFeatures();
      let bestId: string | null = null;
      let bestVerts: Point2D[] | null = null;
      let bestIsClosed = false;
      let bestDist = Infinity;
      for (const f of all) {
        const fg = f.geometry;
        let chain: Point2D[] | null = null;
        let isClosed = false;
        if (fg.type === 'POLYLINE' && fg.vertices && fg.vertices.length >= 3) chain = fg.vertices;
        else if (fg.type === 'POLYGON' && fg.vertices && fg.vertices.length >= 3) {
          chain = fg.vertices;
          isClosed = true;
        }
        if (!chain) continue;
        const segCount = isClosed ? chain.length : chain.length - 1;
        for (let i = 0; i < segCount; i += 1) {
          const a = chain[i];
          const b = chain[(i + 1) % chain.length];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          if (len2 < 1e-20) continue;
          let t = ((previewPoint.x - a.x) * dx + (previewPoint.y - a.y) * dy) / len2;
          t = Math.max(0, Math.min(1, t));
          const px = a.x + t * dx;
          const py = a.y + t * dy;
          const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < bestDist && dPx < 14) {
            bestDist = dPx;
            bestId = f.id;
            bestVerts = chain;
            bestIsClosed = isClosed;
          }
        }
      }
      if (!bestId || !bestVerts) {
        const cs = w2s(previewPoint.x, previewPoint.y);
        g.beginFill(0x666666, 0.5);
        g.drawCircle(cs.sx, cs.sy, 3);
        g.endFill();
        return;
      }
      // Faint source outline + every vertex as a small dot
      g.lineStyle(1.5, 0xff8844, 0.35);
      const sp0 = w2s(bestVerts[0].x, bestVerts[0].y);
      g.moveTo(sp0.sx, sp0.sy);
      for (let i = 1; i < bestVerts.length; i += 1) {
        const sp = w2s(bestVerts[i].x, bestVerts[i].y);
        g.lineTo(sp.sx, sp.sy);
      }
      if (bestIsClosed) g.lineTo(sp0.sx, sp0.sy);
      g.beginFill(0xff8844, 0.35);
      for (const v of bestVerts) {
        const sp = w2s(v.x, v.y);
        g.drawCircle(sp.sx, sp.sy, 2);
      }
      g.endFill();
      // Predicted reduced chain — full-strength orange + larger dots
      const reduced = simplifyPolylineFn(bestVerts, ts.simplifyTolerance, bestIsClosed);
      if (reduced.length >= 2 && reduced.length < bestVerts.length) {
        g.lineStyle(2, 0xff8844, 0.95);
        const rp0 = w2s(reduced[0].x, reduced[0].y);
        g.moveTo(rp0.sx, rp0.sy);
        for (let i = 1; i < reduced.length; i += 1) {
          const sp = w2s(reduced[i].x, reduced[i].y);
          g.lineTo(sp.sx, sp.sy);
        }
        if (bestIsClosed) g.lineTo(rp0.sx, rp0.sy);
        g.beginFill(0xff8844, 0.95);
        for (const v of reduced) {
          const sp = w2s(v.x, v.y);
          g.drawCircle(sp.sx, sp.sy, 4);
        }
        g.endFill();
      }
      return;
    }

    // For SMOOTH_POLYLINE: highlight the hovered POLYLINE /
    // POLYGON in faint cyan + ghost the predicted spline in
    // bright cyan so the surveyor sees the curve before
    // committing.
    if (activeTool === 'SMOOTH_POLYLINE') {
      const drawing = useDrawingStore.getState();
      const all = drawing.getAllFeatures();
      let bestId: string | null = null;
      let bestVerts: Point2D[] | null = null;
      let bestIsClosed = false;
      let bestDist = Infinity;
      for (const f of all) {
        const fg = f.geometry;
        let chain: Point2D[] | null = null;
        let isClosed = false;
        if (fg.type === 'POLYLINE' && fg.vertices && fg.vertices.length >= 3) chain = fg.vertices;
        else if (fg.type === 'POLYGON' && fg.vertices && fg.vertices.length >= 3) {
          chain = fg.vertices;
          isClosed = true;
        }
        if (!chain) continue;
        const segCount = isClosed ? chain.length : chain.length - 1;
        for (let i = 0; i < segCount; i += 1) {
          const a = chain[i];
          const b = chain[(i + 1) % chain.length];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          if (len2 < 1e-20) continue;
          let t = ((previewPoint.x - a.x) * dx + (previewPoint.y - a.y) * dy) / len2;
          t = Math.max(0, Math.min(1, t));
          const px = a.x + t * dx;
          const py = a.y + t * dy;
          const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < bestDist && dPx < 14) {
            bestDist = dPx;
            bestId = f.id;
            bestVerts = chain;
            bestIsClosed = isClosed;
          }
        }
      }
      if (!bestId || !bestVerts) {
        const cs = w2s(previewPoint.x, previewPoint.y);
        g.beginFill(0x666666, 0.5);
        g.drawCircle(cs.sx, cs.sy, 3);
        g.endFill();
        return;
      }
      // Faint outline of the source so the surveyor knows
      // what they're picking
      g.lineStyle(1.5, 0xaa88ff, 0.4);
      const sp0 = w2s(bestVerts[0].x, bestVerts[0].y);
      g.moveTo(sp0.sx, sp0.sy);
      for (let i = 1; i < bestVerts.length; i += 1) {
        const sp = w2s(bestVerts[i].x, bestVerts[i].y);
        g.lineTo(sp.sx, sp.sy);
      }
      if (bestIsClosed) g.lineTo(sp0.sx, sp0.sy);

      // Ghost smoothed spline — sample the bezier control
      // points and trace a curve through them.
      const cps = fitPointsToBezier(bestVerts, bestIsClosed);
      if (cps.length >= 4) {
        const segCount = Math.floor((cps.length - 1) / 3);
        const stepsPerSeg = 24;
        let started = false;
        g.lineStyle(2, 0xaa88ff, 0.95);
        for (let seg = 0; seg < segCount; seg += 1) {
          const p0 = cps[seg * 3];
          const p1 = cps[seg * 3 + 1];
          const p2 = cps[seg * 3 + 2];
          const p3 = cps[seg * 3 + 3];
          const startStep = started ? 1 : 0;
          for (let i = startStep; i <= stepsPerSeg; i += 1) {
            const t = i / stepsPerSeg;
            const u = 1 - t;
            const wx = u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x;
            const wy = u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y;
            const sp = w2s(wx, wy);
            if (!started) {
              g.moveTo(sp.sx, sp.sy);
              started = true;
            } else {
              g.lineTo(sp.sx, sp.sy);
            }
          }
        }
      }
      // Mark every original vertex with a small dot so the
      // surveyor sees the SPLINE will pass through them.
      g.beginFill(0xaa88ff, 0.95);
      for (const v of bestVerts) {
        const sp = w2s(v.x, v.y);
        g.drawCircle(sp.sx, sp.sy, 3);
      }
      g.endFill();
      return;
    }

    // On-line offset (PERPENDICULAR) tool preview:
    //  • before the start is locked, highlight the line under the cursor and
    //    mark the point the start will lock to;
    //  • after it's locked, ghost the new line from the start toward the
    //    cursor (90° by default, or the panel's angle/azimuth + length).
    if (activeTool === 'PERPENDICULAR') {
      const ts = useToolStore.getState().state;

      if (!ts.perpStartPoint || !ts.perpBaseDir) {
        const anchor = findBaseLineAnchor(previewPoint);
        if (!anchor) {
          const cs = w2s(previewPoint.x, previewPoint.y);
          g.lineStyle(1.5, 0x888888, 0.7);
          g.drawCircle(cs.sx, cs.sy, 5);
          return;
        }
        const feat = useDrawingStore.getState().getFeature(anchor.id);
        // Highlight the locked-onto base line in lime.
        if (feat) {
          const fg = feat.geometry;
          let chain: Point2D[] | null = null;
          let isClosed = false;
          if (fg.type === 'LINE' && fg.start && fg.end) chain = [fg.start, fg.end];
          else if ((fg.type === 'POLYLINE' || fg.type === 'MIXED_GEOMETRY') && fg.vertices) chain = fg.vertices;
          else if (fg.type === 'POLYGON' && fg.vertices) { chain = fg.vertices; isClosed = true; }
          if (chain && chain.length >= 2) {
            g.lineStyle(2.5, 0x99ff44, 0.55);
            const c0 = w2s(chain[0].x, chain[0].y);
            g.moveTo(c0.sx, c0.sy);
            for (let i = 1; i < chain.length; i += 1) {
              const cp = w2s(chain[i].x, chain[i].y);
              g.lineTo(cp.sx, cp.sy);
            }
            if (isClosed) g.lineTo(c0.sx, c0.sy);
          }
        }
        const ap = w2s(anchor.point.x, anchor.point.y);
        g.lineStyle(2, 0x44ddff, 0.95);
        g.beginFill(0x44ddff, 0.95);
        g.drawCircle(ap.sx, ap.sy, 5);
        g.endFill();
        return;
      }

      // Start locked — ghost the offset line toward the cursor.
      const start = ts.perpStartPoint;
      const end = computePerpEndpoint(previewPoint);
      const startS = w2s(start.x, start.y);
      g.lineStyle(2, 0x44ddff, 0.95);
      g.beginFill(0x44ddff, 0.95);
      g.drawCircle(startS.sx, startS.sy, 4);
      g.endFill();
      if (end) {
        const endS = w2s(end.x, end.y);
        g.lineStyle(2, 0x44ddff, 0.95);
        g.moveTo(startS.sx, startS.sy);
        g.lineTo(endS.sx, endS.sy);
        g.beginFill(0x44ddff, 0.95);
        g.drawCircle(endS.sx, endS.sy, 4);
        g.endFill();
      }
      return;
    }

    // For POINT_AT_DISTANCE: highlight the hovered chain in
    // lime + a small ring at the predicted commit point.
    // Shows from-end vs from-start visually so the surveyor
    // can confirm the direction before clicking.
    if (activeTool === 'POINT_AT_DISTANCE') {
      const drawing = useDrawingStore.getState();
      const ts = useToolStore.getState().state;
      const all = drawing.getAllFeatures();
      let bestId: string | null = null;
      let bestChain: Point2D[] | null = null;
      let bestIsClosed = false;
      let bestDist = Infinity;
      for (const f of all) {
        const fg = f.geometry;
        let chain: Point2D[] | null = null;
        let isClosed = false;
        if (fg.type === 'LINE' && fg.start && fg.end) chain = [fg.start, fg.end];
        else if (fg.type === 'POLYLINE' && fg.vertices && fg.vertices.length >= 2) chain = fg.vertices;
        else if (fg.type === 'POLYGON' && fg.vertices && fg.vertices.length >= 2) {
          chain = fg.vertices;
          isClosed = true;
        }
        if (!chain) continue;
        const segCount = isClosed ? chain.length : chain.length - 1;
        for (let i = 0; i < segCount; i += 1) {
          const a = chain[i];
          const b = chain[(i + 1) % chain.length];
          const dxAB = b.x - a.x;
          const dyAB = b.y - a.y;
          const len2 = dxAB * dxAB + dyAB * dyAB;
          if (len2 < 1e-20) continue;
          let t = ((previewPoint.x - a.x) * dxAB + (previewPoint.y - a.y) * dyAB) / len2;
          t = Math.max(0, Math.min(1, t));
          const px = a.x + t * dxAB;
          const py = a.y + t * dyAB;
          const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < bestDist && dPx < 14) {
            bestDist = dPx;
            bestId = f.id;
            bestChain = chain;
            bestIsClosed = isClosed;
          }
        }
      }
      if (!bestId || !bestChain) {
        const cs = w2s(previewPoint.x, previewPoint.y);
        g.beginFill(0x666666, 0.5);
        g.drawCircle(cs.sx, cs.sy, 3);
        g.endFill();
        return;
      }
      // Outline the hovered feature in lime
      g.lineStyle(2.5, 0x99ff44, 0.55);
      const sp0 = w2s(bestChain[0].x, bestChain[0].y);
      g.moveTo(sp0.sx, sp0.sy);
      for (let i = 1; i < bestChain.length; i += 1) {
        const sp = w2s(bestChain[i].x, bestChain[i].y);
        g.lineTo(sp.sx, sp.sy);
      }
      if (bestIsClosed) g.lineTo(sp0.sx, sp0.sy);
      // Mark the chosen origin endpoint with a square so the
      // surveyor sees from-START vs from-END at a glance.
      const origin = ts.pointAtDistanceFromEnd
        ? bestChain[bestChain.length - 1]
        : bestChain[0];
      const oS = w2s(origin.x, origin.y);
      g.lineStyle(2, 0x44ddff, 0.95);
      g.beginFill(0x44ddff, 0.95);
      g.drawRect(oS.sx - 5, oS.sy - 5, 10, 10);
      g.endFill();
      // Compute the predicted commit point using the same
      // arc-length math as the operation. Replicates
      // `pointAlongChain` inline.
      const segCount = bestIsClosed ? bestChain.length : bestChain.length - 1;
      let total = 0;
      const segLens: number[] = [];
      for (let i = 0; i < segCount; i += 1) {
        const a = bestChain[i];
        const b = bestChain[(i + 1) % bestChain.length];
        const lenSeg = Math.hypot(b.x - a.x, b.y - a.y);
        segLens.push(lenSeg);
        total += lenSeg;
      }
      if (total > 1e-12) {
        const clamped = Math.min(ts.pointAtDistanceValue, total);
        const tNorm = ts.pointAtDistanceFromEnd ? 1 - clamped / total : clamped / total;
        const target = Math.max(0, Math.min(1, tNorm)) * total;
        let acc = 0;
        for (let i = 0; i < segCount; i += 1) {
          const lenSeg = segLens[i];
          if (acc + lenSeg >= target || i === segCount - 1) {
            const localT = lenSeg > 1e-12 ? (target - acc) / lenSeg : 0;
            const a = bestChain[i];
            const b = bestChain[(i + 1) % bestChain.length];
            const wx = a.x + (b.x - a.x) * localT;
            const wy = a.y + (b.y - a.y) * localT;
            const sp = w2s(wx, wy);
            g.lineStyle(2, 0x66ff00, 0.95);
            g.beginFill(0x66ff00, 0.95);
            g.drawCircle(sp.sx, sp.sy, 5);
            g.endFill();
            break;
          }
          acc += lenSeg;
        }
      }
      return;
    }

    // For MATCH_PROPERTIES: highlight the locked-in source
    // in cyan + the hovered target candidate in lime so the
    // surveyor sees both feature outlines before clicking.
    if (activeTool === 'MATCH_PROPERTIES') {
      const drawing = useDrawingStore.getState();
      const ts = useToolStore.getState().state;
      const all = drawing.getAllFeatures();

      const drawFeatureOutline = (
        f: import('@/lib/cad/types').Feature,
        color: number,
        alpha: number,
      ) => {
        const fg = f.geometry;
        g.lineStyle(2, color, alpha);
        if (fg.type === 'LINE' && fg.start && fg.end) {
          const a = w2s(fg.start.x, fg.start.y);
          const b = w2s(fg.end.x, fg.end.y);
          g.moveTo(a.sx, a.sy);
          g.lineTo(b.sx, b.sy);
        } else if ((fg.type === 'POLYLINE' || fg.type === 'POLYGON' || fg.type === 'MIXED_GEOMETRY') && fg.vertices && fg.vertices.length >= 2) {
          const p0 = w2s(fg.vertices[0].x, fg.vertices[0].y);
          g.moveTo(p0.sx, p0.sy);
          for (let i = 1; i < fg.vertices.length; i += 1) {
            const p = w2s(fg.vertices[i].x, fg.vertices[i].y);
            g.lineTo(p.sx, p.sy);
          }
          if (fg.type === 'POLYGON') g.lineTo(p0.sx, p0.sy);
        } else if (fg.type === 'CIRCLE' && fg.circle) {
          const sp = w2s(fg.circle.center.x, fg.circle.center.y);
          const radiusPx = fg.circle.radius * useViewportStore.getState().zoom;
          g.drawCircle(sp.sx, sp.sy, radiusPx);
        } else if (fg.type === 'POINT' && fg.point) {
          const sp = w2s(fg.point.x, fg.point.y);
          g.drawCircle(sp.sx, sp.sy, 5);
        }
      };

      // Source — locked-in cyan outline so the surveyor sees
      // the style being copied.
      if (ts.matchPropertiesSourceId) {
        const src = drawing.getFeature(ts.matchPropertiesSourceId);
        if (src) drawFeatureOutline(src, 0x44ddff, 0.85);
      }

      // Hovered target — lime outline so the surveyor sees
      // what's about to be painted.
      let hoverId: string | null = null;
      let hoverDist = Infinity;
      for (const f of all) {
        if (f.id === ts.matchPropertiesSourceId) continue;
        const fg = f.geometry;
        let chain: Point2D[] | null = null;
        if (fg.type === 'LINE' && fg.start && fg.end) chain = [fg.start, fg.end];
        else if ((fg.type === 'POLYLINE' || fg.type === 'POLYGON' || fg.type === 'MIXED_GEOMETRY') && fg.vertices && fg.vertices.length >= 2) chain = fg.vertices;
        else if (fg.type === 'POINT' && fg.point) {
          const d = Math.hypot(previewPoint.x - fg.point.x, previewPoint.y - fg.point.y);
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < hoverDist && dPx < 14) {
            hoverDist = dPx;
            hoverId = f.id;
          }
          continue;
        }
        if (!chain) continue;
        for (let i = 0; i + 1 < chain.length; i += 1) {
          const a = chain[i];
          const b = chain[i + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          if (len2 < 1e-20) continue;
          let t = ((previewPoint.x - a.x) * dx + (previewPoint.y - a.y) * dy) / len2;
          t = Math.max(0, Math.min(1, t));
          const px = a.x + t * dx;
          const py = a.y + t * dy;
          const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < hoverDist && dPx < 14) {
            hoverDist = dPx;
            hoverId = f.id;
          }
        }
      }
      if (hoverId) {
        const target = drawing.getFeature(hoverId);
        if (target) drawFeatureOutline(target, 0x99ff44, 0.65);
      }
      return;
    }

    // For REVERSE: highlight the hovered feature with a
    // directional arrowhead at the current end so the
    // surveyor sees the existing direction. Clicking will
    // flip it — the arrow swaps to the other end after
    // commit on the next render.
    if (activeTool === 'REVERSE') {
      const drawing = useDrawingStore.getState();
      const all = drawing.getAllFeatures();
      let bestId: string | null = null;
      let bestStart: Point2D | null = null;
      let bestEnd: Point2D | null = null;
      let bestChain: Point2D[] | null = null;
      let bestDist = Infinity;
      for (const f of all) {
        const fg = f.geometry;
        let chain: Point2D[] | null = null;
        if (fg.type === 'LINE' && fg.start && fg.end) chain = [fg.start, fg.end];
        else if ((fg.type === 'POLYLINE' || fg.type === 'POLYGON' || fg.type === 'MIXED_GEOMETRY') && fg.vertices && fg.vertices.length >= 2) {
          chain = fg.vertices;
        }
        if (!chain) continue;
        for (let i = 0; i + 1 < chain.length; i += 1) {
          const a = chain[i];
          const b = chain[i + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          if (len2 < 1e-20) continue;
          let t = ((previewPoint.x - a.x) * dx + (previewPoint.y - a.y) * dy) / len2;
          t = Math.max(0, Math.min(1, t));
          const px = a.x + t * dx;
          const py = a.y + t * dy;
          const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < bestDist && dPx < 14) {
            bestDist = dPx;
            bestId = f.id;
            bestChain = chain;
            bestStart = chain[0];
            bestEnd = chain[chain.length - 1];
          }
        }
      }
      if (!bestId || !bestChain || !bestStart || !bestEnd) {
        const cs = w2s(previewPoint.x, previewPoint.y);
        g.beginFill(0x666666, 0.5);
        g.drawCircle(cs.sx, cs.sy, 3);
        g.endFill();
        return;
      }
      // Outline the feature in cyan
      g.lineStyle(2, 0x44ddff, 0.55);
      const sp0 = w2s(bestChain[0].x, bestChain[0].y);
      g.moveTo(sp0.sx, sp0.sy);
      for (let i = 1; i < bestChain.length; i += 1) {
        const sp = w2s(bestChain[i].x, bestChain[i].y);
        g.lineTo(sp.sx, sp.sy);
      }
      // START marker (square) + END marker (circle with arrowhead)
      const sStart = w2s(bestStart.x, bestStart.y);
      const sEnd = w2s(bestEnd.x, bestEnd.y);
      g.lineStyle(2, 0x44ddff, 0.95);
      g.beginFill(0x44ddff, 0.95);
      g.drawRect(sStart.sx - 5, sStart.sy - 5, 10, 10);
      g.endFill();
      // Arrowhead at END pointing along the last segment direction
      const lastA = bestChain[bestChain.length - 2];
      const lastB = bestEnd;
      const tipDx = lastB.x - lastA.x;
      const tipDy = lastB.y - lastA.y;
      const tipLen = Math.hypot(tipDx, tipDy);
      if (tipLen > 1e-10) {
        const ux = tipDx / tipLen;
        const uy = tipDy / tipLen;
        const arrowLen = 14;
        const arrowWide = 6;
        // Convert direction to screen — y axis flips since
        // screen-space y grows downward. We use the Pixi
        // world→screen transform, so the perpendicular needs
        // to come from the screen-space delta.
        const sLastA = w2s(lastA.x, lastA.y);
        const sDx = sEnd.sx - sLastA.sx;
        const sDy = sEnd.sy - sLastA.sy;
        const sLen = Math.hypot(sDx, sDy);
        if (sLen > 1e-6) {
          const sux = sDx / sLen;
          const suy = sDy / sLen;
          const tip = { x: sEnd.sx, y: sEnd.sy };
          const baseX = tip.x - arrowLen * sux;
          const baseY = tip.y - arrowLen * suy;
          // Perpendicular in screen space
          const perpX = -suy;
          const perpY = sux;
          const wing1 = { x: baseX + arrowWide * perpX, y: baseY + arrowWide * perpY };
          const wing2 = { x: baseX - arrowWide * perpX, y: baseY - arrowWide * perpY };
          g.lineStyle(2, 0x44ddff, 0.95);
          g.moveTo(wing1.x, wing1.y);
          g.lineTo(tip.x, tip.y);
          g.lineTo(wing2.x, wing2.y);
        }
        // Reference unused vars to silence lint
        void ux;
        void uy;
      } else {
        g.drawCircle(sEnd.sx, sEnd.sy, 5);
      }
      return;
    }

    // For EXPLODE: highlight the hovered POLYLINE/POLYGON
    // and mark every vertex with a small dot — visualising
    // exactly where the feature will break.
    if (activeTool === 'EXPLODE') {
      const drawing = useDrawingStore.getState();
      const all = drawing.getAllFeatures();
      let bestId: string | null = null;
      let bestChain: Point2D[] | null = null;
      let bestIsClosed = false;
      let bestDist = Infinity;
      for (const f of all) {
        const fg = f.geometry;
        let chain: Point2D[] | null = null;
        let isClosed = false;
        if (fg.type === 'POLYLINE' && fg.vertices && fg.vertices.length >= 2) chain = fg.vertices;
        else if (fg.type === 'POLYGON' && fg.vertices && fg.vertices.length >= 2) {
          chain = fg.vertices;
          isClosed = true;
        } else if (fg.type === 'MIXED_GEOMETRY' && fg.vertices && fg.vertices.length >= 2) {
          chain = fg.vertices;
        }
        if (!chain) continue;
        const segCount = isClosed ? chain.length : chain.length - 1;
        for (let i = 0; i < segCount; i += 1) {
          const a = chain[i];
          const b = chain[(i + 1) % chain.length];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          if (len2 < 1e-20) continue;
          let t = ((previewPoint.x - a.x) * dx + (previewPoint.y - a.y) * dy) / len2;
          t = Math.max(0, Math.min(1, t));
          const px = a.x + t * dx;
          const py = a.y + t * dy;
          const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < bestDist && dPx < 14) {
            bestDist = dPx;
            bestId = f.id;
            bestChain = chain;
            bestIsClosed = isClosed;
          }
        }
      }
      if (!bestId || !bestChain) {
        const cs = w2s(previewPoint.x, previewPoint.y);
        g.beginFill(0x666666, 0.5);
        g.drawCircle(cs.sx, cs.sy, 3);
        g.endFill();
        return;
      }
      // Draw the chain in alternating colors so the surveyor
      // sees the segment boundaries clearly.
      const segCount = bestIsClosed ? bestChain.length : bestChain.length - 1;
      for (let i = 0; i < segCount; i += 1) {
        const a = bestChain[i];
        const b = bestChain[(i + 1) % bestChain.length];
        const aS = w2s(a.x, a.y);
        const bS = w2s(b.x, b.y);
        g.lineStyle(2.5, i % 2 === 0 ? 0xffaa44 : 0x44ddff, 0.7);
        g.moveTo(aS.sx, aS.sy);
        g.lineTo(bS.sx, bS.sy);
      }
      // Vertex markers — mark every breakpoint with a small ring.
      g.lineStyle(1.5, 0xffffff, 0.95);
      for (const v of bestChain) {
        const sp = w2s(v.x, v.y);
        g.drawCircle(sp.sx, sp.sy, 4);
      }
      return;
    }

    // For DIVIDE: highlight the hovered feature in lime + drop
    // ghost station markers at every (count-1) interval so
    // the surveyor sees exactly where the POINTs will land
    // before clicking.
    if (activeTool === 'DIVIDE') {
      const drawing = useDrawingStore.getState();
      const ts = useToolStore.getState().state;
      const all = drawing.getAllFeatures();
      let bestId: string | null = null;
      let bestChain: Point2D[] | null = null;
      let bestIsClosed = false;
      let bestDist = Infinity;
      for (const f of all) {
        const fg = f.geometry;
        let chain: Point2D[] | null = null;
        let isClosed = false;
        if (fg.type === 'LINE' && fg.start && fg.end) chain = [fg.start, fg.end];
        else if ((fg.type === 'POLYLINE' || fg.type === 'POLYGON') && fg.vertices && fg.vertices.length >= 2) {
          chain = fg.vertices;
          isClosed = fg.type === 'POLYGON';
        }
        if (!chain) continue;
        const segCount = isClosed ? chain.length : chain.length - 1;
        for (let i = 0; i < segCount; i += 1) {
          const a = chain[i];
          const b = chain[(i + 1) % chain.length];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          if (len2 < 1e-20) continue;
          let t = ((previewPoint.x - a.x) * dx + (previewPoint.y - a.y) * dy) / len2;
          t = Math.max(0, Math.min(1, t));
          const px = a.x + t * dx;
          const py = a.y + t * dy;
          const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < bestDist && dPx < 14) {
            bestDist = dPx;
            bestId = f.id;
            bestChain = chain;
            bestIsClosed = isClosed;
          }
        }
      }
      if (!bestId || !bestChain) {
        const cs = w2s(previewPoint.x, previewPoint.y);
        g.beginFill(0x666666, 0.5);
        g.drawCircle(cs.sx, cs.sy, 3);
        g.endFill();
        return;
      }
      // Highlight the hovered feature
      g.lineStyle(2.5, 0x99ff44, 0.55);
      const sp0 = w2s(bestChain[0].x, bestChain[0].y);
      g.moveTo(sp0.sx, sp0.sy);
      for (let i = 1; i < bestChain.length; i += 1) {
        const sp = w2s(bestChain[i].x, bestChain[i].y);
        g.lineTo(sp.sx, sp.sy);
      }
      if (bestIsClosed) g.lineTo(sp0.sx, sp0.sy);

      // Replicate `pointAlongChain` from operations.ts so the
      // ghost markers land in the same world-space positions
      // the click will produce.
      const segCnt = bestIsClosed ? bestChain.length : bestChain.length - 1;
      const segLens: number[] = [];
      let total = 0;
      for (let i = 0; i < segCnt; i += 1) {
        const a = bestChain[i];
        const b = bestChain[(i + 1) % bestChain.length];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        segLens.push(len);
        total += len;
      }
      g.beginFill(0x66ff00, 0.95);
      for (let k = 1; k < ts.divideCount; k += 1) {
        const target = (k / ts.divideCount) * total;
        let acc = 0;
        for (let i = 0; i < segCnt; i += 1) {
          const len = segLens[i];
          if (acc + len >= target || i === segCnt - 1) {
            const localT = len > 1e-12 ? (target - acc) / len : 0;
            const a = bestChain[i];
            const b = bestChain[(i + 1) % bestChain.length];
            const wx = a.x + (b.x - a.x) * localT;
            const wy = a.y + (b.y - a.y) * localT;
            const sp = w2s(wx, wy);
            g.drawCircle(sp.sx, sp.sy, 4);
            break;
          }
          acc += len;
        }
      }
      g.endFill();
      return;
    }

    // For SPLIT: highlight the feature under the cursor and
    // mark the closest point on it where the split would
    // land. No ghost geometry — the operation just bisects
    // the feature, so showing the hit feature + the split
    // point is enough feedback for the surveyor to aim.
    if (activeTool === 'SPLIT') {
      // Hit-test the cursor for any vertex-chain feature.
      const drawing = useDrawingStore.getState();
      const all = drawing.getAllFeatures();
      let bestId: string | null = null;
      let bestPt: Point2D | null = null;
      let bestDist = Infinity;
      for (const f of all) {
        const fg = f.geometry;
        let chain: Point2D[] | null = null;
        let isClosed = false;
        if (fg.type === 'LINE' && fg.start && fg.end) chain = [fg.start, fg.end];
        else if ((fg.type === 'POLYLINE' || fg.type === 'POLYGON') && fg.vertices && fg.vertices.length >= 2) {
          chain = fg.vertices;
          isClosed = fg.type === 'POLYGON';
        }
        if (!chain) continue;
        for (let i = 0; i + (isClosed ? 0 : 1) < chain.length; i += 1) {
          const a = chain[i];
          const b = chain[(i + 1) % chain.length];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          if (len2 < 1e-20) continue;
          const t = Math.max(0, Math.min(1, ((previewPoint.x - a.x) * dx + (previewPoint.y - a.y) * dy) / len2));
          const px = a.x + t * dx;
          const py = a.y + t * dy;
          const d = Math.hypot(previewPoint.x - px, previewPoint.y - py);
          // Pixel tolerance — keep hit responsive at all zooms.
          const dPx = d * useViewportStore.getState().zoom;
          if (dPx < bestDist && dPx < 14) {
            bestDist = dPx;
            bestId = f.id;
            bestPt = { x: px, y: py };
          }
        }
      }
      if (bestId && bestPt) {
        // Highlight the picked feature in lime so the user
        // sees what they're aiming at.
        const f = drawing.getFeature(bestId);
        if (f) {
          const fg = f.geometry;
          g.lineStyle(2.5, 0x99ff44, 0.5);
          if (fg.type === 'LINE' && fg.start && fg.end) {
            const a = w2s(fg.start.x, fg.start.y);
            const b = w2s(fg.end.x, fg.end.y);
            g.moveTo(a.sx, a.sy);
            g.lineTo(b.sx, b.sy);
          } else if (fg.vertices && fg.vertices.length >= 2) {
            const p0 = w2s(fg.vertices[0].x, fg.vertices[0].y);
            g.moveTo(p0.sx, p0.sy);
            for (let i = 1; i < fg.vertices.length; i += 1) {
              const p = w2s(fg.vertices[i].x, fg.vertices[i].y);
              g.lineTo(p.sx, p.sy);
            }
            if (fg.type === 'POLYGON') g.lineTo(p0.sx, p0.sy);
          }
        }
        // Split point marker — lime ring + crosshair.
        const sp = w2s(bestPt.x, bestPt.y);
        g.lineStyle(2, 0x66ff00, 0.95);
        g.drawCircle(sp.sx, sp.sy, 6);
        g.moveTo(sp.sx - 9, sp.sy); g.lineTo(sp.sx + 9, sp.sy);
        g.moveTo(sp.sx, sp.sy - 9); g.lineTo(sp.sx, sp.sy + 9);
      } else {
        // No eligible feature — show a small "no target" dot
        // so the user knows the cursor isn't picking anything.
        const cs = w2s(previewPoint.x, previewPoint.y);
        g.beginFill(0x666666, 0.5);
        g.drawCircle(cs.sx, cs.sy, 3);
        g.endFill();
      }
      return;
    }

    // For ARRAY: ghost-preview every cell of the array
    // (rectangular grid OR polar fan, depending on mode).
    if (activeTool === 'ARRAY') {
      const selIds = Array.from(useSelectionStore.getState().selectedIds);
      if (selIds.length === 0) return;
      const ts = useToolStore.getState().state;
      const drawing = useDrawingStore.getState();
      const features = selIds.map((id) => drawing.getFeature(id)).filter(Boolean) as Feature[];
      if (features.length === 0) return;

      if (ts.arrayMode === 'POLAR') {
        const count = ts.arrayPolarCount;
        const angleSpan = ts.arrayPolarAngleDeg;
        if (!Number.isFinite(count) || count < 2) return;
        if (!Number.isFinite(angleSpan)) return;
        // Center: use the locked-in center if the surveyor
        // has already clicked; otherwise follow the cursor so
        // they can see the array form before committing.
        const center = ts.arrayPolarCenter ?? previewPoint;

        const isFull = Math.abs(Math.abs(angleSpan) - 360) < 1e-9;
        const stepDeg = isFull ? angleSpan / count : angleSpan / (count - 1);

        // Ghost geometry — every copy except the original (i=0)
        g.lineStyle(1.25, 0x88ddff, 0.5);
        for (let i = 1; i < count; i += 1) {
          const angleRad = (stepDeg * i * Math.PI) / 180;
          for (const f of features) {
            if (ts.arrayPolarRotate) {
              drawTransformedFeaturePreview(g, f, (p) => rotate(p, center, angleRad), w2s, zoom);
            } else {
              const allPts: Point2D[] = [];
              const fg = f.geometry;
              if (fg.type === 'POINT' && fg.point) allPts.push(fg.point);
              else if (fg.type === 'LINE' && fg.start && fg.end) allPts.push(fg.start, fg.end);
              else if (fg.vertices) allPts.push(...fg.vertices);
              else if (fg.type === 'CIRCLE' && fg.circle) allPts.push(fg.circle.center);
              else if (fg.type === 'ELLIPSE' && fg.ellipse) allPts.push(fg.ellipse.center);
              else if (fg.type === 'ARC' && fg.arc) allPts.push(fg.arc.center);
              else if (fg.type === 'SPLINE' && fg.spline) allPts.push(...fg.spline.controlPoints);
              let cx = 0, cy = 0;
              for (const p of allPts) { cx += p.x; cy += p.y; }
              if (allPts.length > 0) { cx /= allPts.length; cy /= allPts.length; }
              const rotated = rotate({ x: cx, y: cy }, center, angleRad);
              const dx = rotated.x - cx;
              const dy = rotated.y - cy;
              drawTransformedFeaturePreview(g, f, (p) => translate(p, dx, dy), w2s, zoom);
            }
          }
        }

        // Center marker + faint sweep arc to show the angle span
        const cs = w2s(center.x, center.y);
        g.lineStyle(1.5, 0x88ddff, 0.85);
        g.drawCircle(cs.sx, cs.sy, 4);
        g.moveTo(cs.sx - 8, cs.sy); g.lineTo(cs.sx + 8, cs.sy);
        g.moveTo(cs.sx, cs.sy - 8); g.lineTo(cs.sx, cs.sy + 8);
        return;
      }

      // RECT branch (default)
      const rows = Math.max(1, Math.floor(ts.arrayRows));
      const cols = Math.max(1, Math.floor(ts.arrayCols));
      const rowSp = ts.arrayRowSpacing;
      const colSp = ts.arrayColSpacing;
      if (!Number.isFinite(rowSp) || !Number.isFinite(colSp)) return;
      const totalCells = rows * cols;
      if (totalCells <= 1) return;

      g.lineStyle(1.25, 0x88ddff, 0.5);
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          if (r === 0 && c === 0) continue; // original
          const dx = c * colSp;
          const dy = r * rowSp;
          for (const f of features) {
            drawTransformedFeaturePreview(g, f, (p) => translate(p, dx, dy), w2s, zoom);
          }
        }
      }

      // Cell-corner markers — draw a small dot at each grid
      // origin so the user can see the spacing directly.
      const allPts: Point2D[] = [];
      for (const f of features) {
        const fg = f.geometry;
        if (fg.type === 'POINT' && fg.point) allPts.push(fg.point);
        else if (fg.type === 'LINE' && fg.start && fg.end) allPts.push(fg.start, fg.end);
        else if (fg.vertices) allPts.push(...fg.vertices);
        else if (fg.type === 'CIRCLE' && fg.circle) allPts.push(fg.circle.center);
        else if (fg.type === 'ELLIPSE' && fg.ellipse) allPts.push(fg.ellipse.center);
        else if (fg.type === 'ARC' && fg.arc) allPts.push(fg.arc.center);
        else if (fg.type === 'SPLINE' && fg.spline) allPts.push(...fg.spline.controlPoints);
      }
      let cxw = 0, cyw = 0;
      for (const p of allPts) { cxw += p.x; cyw += p.y; }
      if (allPts.length > 0) {
        cxw /= allPts.length;
        cyw /= allPts.length;
        g.beginFill(0x88ddff, 0.55);
        for (let r = 0; r < rows; r += 1) {
          for (let c = 0; c < cols; c += 1) {
            const p = w2s(cxw + c * colSp, cyw + r * rowSp);
            g.drawCircle(p.sx, p.sy, 2.5);
          }
        }
        g.endFill();
      }
      return;
    }

    // ── OFFSET preview ────────────────────────────────────────────────────
    if (activeTool === 'OFFSET') {
      const offsetState = useToolStore.getState().state;
      const {
        offsetSourceId,
        offsetDistance,
        offsetSide,
        offsetCornerHandling,
        offsetMode,
        offsetScaleFactor,
        offsetSegmentMode,
        offsetSourceSegmentIndex,
      } = offsetState;

      if (!offsetSourceId) {
        // Phase 1: Highlight hovered offsettable features
        return;
      }

      // Phase 2: Show offset preview
      const sourceFeat = useDrawingStore.getState().getFeature(offsetSourceId);
      if (!sourceFeat) return;

      // ── Per-segment preview ────────────────────────────
      // When SEGMENT mode locked in a segment at phase-1
      // pick time, only render the offset of that segment
      // and highlight the chosen edge so the user sees what
      // is about to be emitted.
      const segmentActive =
        offsetSegmentMode === 'SEGMENT' &&
        offsetSourceSegmentIndex != null &&
        isSegmentableFeature(sourceFeat);

      if (segmentActive) {
        const ep = getSegmentEndpoints(sourceFeat, offsetSourceSegmentIndex!);
        if (!ep) return;

        // Highlight source segment in a distinct hue
        const a = w2s(ep[0].x, ep[0].y);
        const b = w2s(ep[1].x, ep[1].y);
        g.lineStyle(2.5, 0xffaa00, 0.5);
        g.moveTo(a.sx, a.sy);
        g.lineTo(b.sx, b.sy);

        // SCALE-mode segment preview
        if (offsetMode === 'SCALE') {
          let factor = offsetScaleFactor;
          if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return;
          if (offsetSide === 'RIGHT') factor = 1 / factor;
          // Pivot = centroid of the entire source feature,
          // matching the per-segment SCALE branch in
          // operations.ts so preview and emitted result agree.
          const pts: Array<{ x: number; y: number }> = [];
          const sg = sourceFeat.geometry;
          if (sg.type === 'LINE' && sg.start && sg.end) pts.push(sg.start, sg.end);
          else if (sg.vertices) pts.push(...sg.vertices);
          let cx = 0, cy = 0;
          for (const p of pts) { cx += p.x; cy += p.y; }
          if (pts.length > 0) { cx /= pts.length; cy /= pts.length; }
          const sx0 = cx + (ep[0].x - cx) * factor;
          const sy0 = cy + (ep[0].y - cy) * factor;
          const sx1 = cx + (ep[1].x - cx) * factor;
          const sy1 = cy + (ep[1].y - cy) * factor;
          const s = w2s(sx0, sy0);
          const e = w2s(sx1, sy1);
          g.lineStyle(1.5, 0x00ccff, 0.85);
          g.moveTo(s.sx, s.sy);
          g.lineTo(e.sx, e.sy);
          return;
        }

        // PARALLEL-mode segment preview
        const dynamicDist = offsetDistance > 0
          ? offsetDistance
          : (() => {
              const dx = ep[1].x - ep[0].x;
              const dy = ep[1].y - ep[0].y;
              const len2 = dx * dx + dy * dy;
              if (len2 < 1e-20) return Math.hypot(previewPoint.x - ep[0].x, previewPoint.y - ep[0].y);
              const t = Math.max(0, Math.min(1, ((previewPoint.x - ep[0].x) * dx + (previewPoint.y - ep[0].y) * dy) / len2));
              const px = ep[0].x + t * dx;
              const py = ep[0].y + t * dy;
              return Math.hypot(previewPoint.x - px, previewPoint.y - py);
            })();
        if (dynamicDist <= 0) return;

        const autoSide: 'LEFT' | 'RIGHT' = (() => {
          const cross = (ep[1].x - ep[0].x) * (previewPoint.y - ep[0].y) -
                        (ep[1].y - ep[0].y) * (previewPoint.x - ep[0].x);
          return cross >= 0 ? 'LEFT' : 'RIGHT';
        })();
        const previewSides: Array<'LEFT' | 'RIGHT'> = offsetSide === 'BOTH'
          ? ['LEFT', 'RIGHT']
          : offsetDistance === 0
            ? [autoSide]
            : [offsetSide as 'LEFT' | 'RIGHT'];

        g.lineStyle(1.5, 0x00ccff, 0.85);
        for (const s of previewSides) {
          const cfg = { distance: dynamicDist, side: s, cornerHandling: offsetCornerHandling as 'MITER' | 'ROUND' | 'CHAMFER', miterLimit: 4, maintainLink: false, targetLayerId: null };
          const verts = offsetPolyline([ep[0], ep[1]], cfg);
          if (verts.length >= 2) {
            const sa = w2s(verts[0].x, verts[0].y);
            const sb = w2s(verts[1].x, verts[1].y);
            g.moveTo(sa.sx, sa.sy);
            g.lineTo(sb.sx, sb.sy);
          }
        }
        const { sx: cxp, sy: cyp } = w2s(previewPoint.x, previewPoint.y);
        g.beginFill(0x00ccff, 0.85);
        g.drawCircle(cxp, cyp, 4);
        g.endFill();
        return;
      }

      // TRANSLATE mode preview — programmatic vector offset.
      // Renders the source ghosted at the (distance, bearing)
      // displacement plus an arrow + label so the surveyor
      // can sanity-check the bearing input before committing.
      if (offsetMode === 'TRANSLATE') {
        const dist = offsetDistance;
        if (!Number.isFinite(dist) || dist <= 0) return;
        const bearing = offsetState.offsetBearingDeg;
        if (!Number.isFinite(bearing)) return;
        // Survey azimuth: 0° = North, CW. World coords are
        // math convention, so dx = sin(rad), dy = cos(rad).
        const rad = (bearing * Math.PI) / 180;
        const dx = dist * Math.sin(rad);
        const dy = dist * Math.cos(rad);
        if (dx === 0 && dy === 0) return;

        // Compute source feature centroid for arrow anchor
        const sg = sourceFeat.geometry;
        const pts: Array<{ x: number; y: number }> = [];
        if (sg.type === 'POINT' && sg.point) pts.push(sg.point);
        else if (sg.type === 'LINE' && sg.start && sg.end) pts.push(sg.start, sg.end);
        else if (sg.vertices) pts.push(...sg.vertices);
        else if (sg.type === 'CIRCLE' && sg.circle) pts.push(sg.circle.center);
        else if (sg.type === 'ELLIPSE' && sg.ellipse) pts.push(sg.ellipse.center);
        else if (sg.type === 'ARC' && sg.arc) pts.push(sg.arc.center);
        else if (sg.type === 'SPLINE' && sg.spline) pts.push(...sg.spline.controlPoints);
        let cxw = 0, cyw = 0;
        for (const p of pts) { cxw += p.x; cyw += p.y; }
        if (pts.length > 0) { cxw /= pts.length; cyw /= pts.length; }

        // Direction arrow anchored at source centroid →
        // displaced centroid, so the user sees both magnitude
        // and direction at a glance.
        const fromS = w2s(cxw, cyw);
        const toS = w2s(cxw + dx, cyw + dy);
        g.lineStyle(1.5, 0xffaa55, 0.85);
        g.moveTo(fromS.sx, fromS.sy);
        g.lineTo(toS.sx, toS.sy);
        // Arrowhead at destination
        const ah = 8;
        const ang = Math.atan2(toS.sy - fromS.sy, toS.sx - fromS.sx);
        g.moveTo(toS.sx, toS.sy);
        g.lineTo(toS.sx - ah * Math.cos(ang - Math.PI / 6), toS.sy - ah * Math.sin(ang - Math.PI / 6));
        g.moveTo(toS.sx, toS.sy);
        g.lineTo(toS.sx - ah * Math.cos(ang + Math.PI / 6), toS.sy - ah * Math.sin(ang + Math.PI / 6));

        // Ghost preview of the translated feature(s).
        const useSegment =
          offsetSegmentMode === 'SEGMENT' &&
          offsetSourceSegmentIndex != null &&
          isSegmentableFeature(sourceFeat);
        g.lineStyle(1.5, 0x00ccff, 0.75);
        if (useSegment) {
          const ep = getSegmentEndpoints(sourceFeat, offsetSourceSegmentIndex!);
          if (ep) {
            const a = w2s(ep[0].x + dx, ep[0].y + dy);
            const b = w2s(ep[1].x + dx, ep[1].y + dy);
            g.moveTo(a.sx, a.sy);
            g.lineTo(b.sx, b.sy);
          }
        } else {
          drawTransformedFeaturePreview(g, sourceFeat, (p) => translate(p, dx, dy), w2s, zoom);
        }
        return;
      }

      // SCALE mode preview — proportional resize around the
      // feature's centroid using the live `offsetScaleFactor`.
      // Treats `RIGHT` as the inverse of `LEFT` so the side
      // toggle still flips between "blow up" and "shrink".
      if (offsetMode === 'SCALE') {
        let factor = offsetScaleFactor;
        if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return;
        if (offsetSide === 'RIGHT') factor = 1 / factor;

        g.lineStyle(1.5, 0xffaa00, 0.8);
        const sg = sourceFeat.geometry;

        if (sg.type === 'LINE' && sg.start && sg.end) {
          const verts = scalePolylineAroundCentroid([sg.start, sg.end], factor);
          if (verts.length >= 2) {
            const s = w2s(verts[0].x, verts[0].y);
            const e = w2s(verts[1].x, verts[1].y);
            g.moveTo(s.sx, s.sy);
            g.lineTo(e.sx, e.sy);
          }
        } else if ((sg.type === 'POLYLINE' || sg.type === 'POLYGON') && sg.vertices && sg.vertices.length >= 2) {
          const verts = scalePolylineAroundCentroid(sg.vertices, factor);
          if (verts.length >= 2) {
            const p0 = w2s(verts[0].x, verts[0].y);
            g.moveTo(p0.sx, p0.sy);
            for (let i = 1; i < verts.length; i += 1) {
              const p = w2s(verts[i].x, verts[i].y);
              g.lineTo(p.sx, p.sy);
            }
            if (sg.type === 'POLYGON') g.lineTo(p0.sx, p0.sy);
          }
        } else if (sg.type === 'CIRCLE' && sg.circle) {
          const c = scaleCircleAroundCenter(sg.circle, factor);
          if (c) {
            const sp = w2s(c.center.x, c.center.y);
            const radiusPx = c.radius * useViewportStore.getState().zoom;
            g.drawCircle(sp.sx, sp.sy, radiusPx);
          }
        } else if (sg.type === 'ELLIPSE' && sg.ellipse) {
          const e = scaleEllipseAroundCenter(sg.ellipse, factor);
          if (e) {
            const cosR = Math.cos(e.rotation);
            const sinR = Math.sin(e.rotation);
            const samples = 64;
            for (let i = 0; i <= samples; i += 1) {
              const t = (i / samples) * Math.PI * 2;
              const lx = e.radiusX * Math.cos(t);
              const ly = e.radiusY * Math.sin(t);
              const wx = e.center.x + lx * cosR - ly * sinR;
              const wy = e.center.y + lx * sinR + ly * cosR;
              const sp = w2s(wx, wy);
              if (i === 0) g.moveTo(sp.sx, sp.sy);
              else g.lineTo(sp.sx, sp.sy);
            }
          }
        } else if (sg.type === 'ARC' && sg.arc) {
          const a = scaleArcAroundCenter(sg.arc, factor);
          if (a) {
            const sp = w2s(a.center.x, a.center.y);
            const radiusPx = a.radius * useViewportStore.getState().zoom;
            const steps = 32;
            let startA = a.startAngle;
            let endA = a.endAngle;
            if (a.anticlockwise) {
              if (endA <= startA) endA += Math.PI * 2;
            } else {
              if (startA <= endA) startA += Math.PI * 2;
              [startA, endA] = [endA, startA];
            }
            const span = endA - startA;
            for (let i = 0; i <= steps; i += 1) {
              const t = i / steps;
              const angle = startA + span * t;
              const px = sp.sx + radiusPx * Math.cos(angle);
              const py = sp.sy - radiusPx * Math.sin(angle);
              if (i === 0) g.moveTo(px, py);
              else g.lineTo(px, py);
            }
          }
        } else if (sg.type === 'SPLINE' && sg.spline) {
          const s = scaleSplineAroundCentroid(sg.spline, factor);
          if (s && s.controlPoints.length >= 4) {
            const cps = s.controlPoints;
            const segCount = Math.floor((cps.length - 1) / 3);
            const stepsPerSeg = 24;
            let started = false;
            for (let seg = 0; seg < segCount; seg += 1) {
              const p0 = cps[seg * 3];
              const p1 = cps[seg * 3 + 1];
              const p2 = cps[seg * 3 + 2];
              const p3 = cps[seg * 3 + 3];
              const startStep = started ? 1 : 0;
              for (let i = startStep; i <= stepsPerSeg; i += 1) {
                const t = i / stepsPerSeg;
                const u = 1 - t;
                const wx =
                  u * u * u * p0.x +
                  3 * u * u * t * p1.x +
                  3 * u * t * t * p2.x +
                  t * t * t * p3.x;
                const wy =
                  u * u * u * p0.y +
                  3 * u * u * t * p1.y +
                  3 * u * t * t * p2.y +
                  t * t * t * p3.y;
                const sp = w2s(wx, wy);
                if (!started) {
                  g.moveTo(sp.sx, sp.sy);
                  started = true;
                } else {
                  g.lineTo(sp.sx, sp.sy);
                }
              }
            }
          }
        } else if (sg.type === 'MIXED_GEOMETRY' && sg.vertices && sg.vertices.length >= 2) {
          const verts = scalePolylineAroundCentroid(sg.vertices, factor);
          if (verts.length >= 2) {
            const p0 = w2s(verts[0].x, verts[0].y);
            g.moveTo(p0.sx, p0.sy);
            for (let i = 1; i < verts.length; i += 1) {
              const p = w2s(verts[i].x, verts[i].y);
              g.lineTo(p.sx, p.sy);
            }
          }
        }

        return;
      }

      const dynamicDist = offsetDistance > 0
        ? offsetDistance
        : computeDistanceToFeature(sourceFeat, previewPoint);

      if (dynamicDist <= 0) return;

      // Determine side(s) for preview
      const autoSide = computeSideFromCursor(sourceFeat, previewPoint);
      const previewSides: Array<'LEFT' | 'RIGHT'> = offsetSide === 'BOTH'
        ? ['LEFT', 'RIGHT']
        : offsetDistance === 0
          ? [autoSide]
          : [offsetSide as 'LEFT' | 'RIGHT'];

      const baseConfig = { distance: dynamicDist, cornerHandling: offsetCornerHandling as 'MITER' | 'ROUND' | 'CHAMFER', miterLimit: 4, maintainLink: false, targetLayerId: null };

      g.lineStyle(1.5, 0x00ccff, 0.75);

      for (const side of previewSides) {
        const cfg = { ...baseConfig, side };
        const sg = sourceFeat.geometry;

        // Draw offset preview geometry
        if (sg.type === 'LINE' && sg.start && sg.end) {
          const verts = offsetPolyline([sg.start, sg.end], cfg);
          if (verts.length >= 2) {
            const s = w2s(verts[0].x, verts[0].y);
            const e = w2s(verts[1].x, verts[1].y);
            g.moveTo(s.sx, s.sy);
            g.lineTo(e.sx, e.sy);
          }
        } else if ((sg.type === 'POLYLINE' || sg.type === 'POLYGON') && sg.vertices) {
          const verts = offsetPolyline(sg.vertices, cfg);
          if (verts.length >= 2) {
            const p0 = w2s(verts[0].x, verts[0].y);
            g.moveTo(p0.sx, p0.sy);
            for (let i = 1; i < verts.length; i++) {
              const p = w2s(verts[i].x, verts[i].y);
              g.lineTo(p.sx, p.sy);
            }
            if (sg.type === 'POLYGON') {
              g.lineTo(p0.sx, p0.sy);
            }
          }
        } else if (sg.type === 'CIRCLE' && sg.circle) {
          const newCircle = offsetCircle(sg.circle, cfg);
          if (newCircle) {
            const c = w2s(newCircle.center.x, newCircle.center.y);
            const radiusPx = newCircle.radius * useViewportStore.getState().zoom;
            g.drawCircle(c.sx, c.sy, radiusPx);
          }
        } else if (sg.type === 'ARC' && sg.arc) {
          const newArc = offsetArc(sg.arc, cfg);
          if (newArc) {
            const c = w2s(newArc.center.x, newArc.center.y);
            const radiusPx = newArc.radius * useViewportStore.getState().zoom;
            // Draw arc preview using approximate line segments.
            // ArcGeometry uses math convention (CCW positive, east = 0). For a CCW arc
            // we sweep from startAngle toward larger angles; for CW we reverse the range
            // by swapping start/end so the loop always marches from the smaller angle value
            // to the larger. The y-axis is then flipped for screen coordinates.
            const steps = 32;
            let startA = newArc.startAngle;
            let endA = newArc.endAngle;
            if (newArc.anticlockwise) {
              // CCW: ensure endA > startA (add a full turn if needed)
              if (endA <= startA) endA += Math.PI * 2;
            } else {
              // CW: reverse the arc so we can still iterate startA → endA
              if (startA <= endA) startA += Math.PI * 2;
              [startA, endA] = [endA, startA];
            }
            const spanAngle = endA - startA;
            for (let i = 0; i <= steps; i++) {
              const t = i / steps;
              const angle = startA + spanAngle * t;
              const px = c.sx + radiusPx * Math.cos(angle);
              const py = c.sy - radiusPx * Math.sin(angle); // y-flip for screen coords
              if (i === 0) g.moveTo(px, py);
              else g.lineTo(px, py);
            }
          }
        } else if (sg.type === 'ELLIPSE' && sg.ellipse) {
          const newEllipse = offsetEllipse(sg.ellipse, cfg);
          if (newEllipse) {
            const cosR = Math.cos(newEllipse.rotation);
            const sinR = Math.sin(newEllipse.rotation);
            const samples = 64;
            for (let i = 0; i <= samples; i += 1) {
              const t = (i / samples) * Math.PI * 2;
              const lx = newEllipse.radiusX * Math.cos(t);
              const ly = newEllipse.radiusY * Math.sin(t);
              const wx = newEllipse.center.x + lx * cosR - ly * sinR;
              const wy = newEllipse.center.y + lx * sinR + ly * cosR;
              const sp = w2s(wx, wy);
              if (i === 0) g.moveTo(sp.sx, sp.sy);
              else g.lineTo(sp.sx, sp.sy);
            }
          }
        } else if (sg.type === 'SPLINE' && sg.spline) {
          const newSpline = offsetSpline(sg.spline, cfg);
          if (newSpline && newSpline.controlPoints.length >= 4) {
            const cps = newSpline.controlPoints;
            const segCount = Math.floor((cps.length - 1) / 3);
            const stepsPerSeg = 24;
            let started = false;
            for (let seg = 0; seg < segCount; seg += 1) {
              const p0 = cps[seg * 3];
              const p1 = cps[seg * 3 + 1];
              const p2 = cps[seg * 3 + 2];
              const p3 = cps[seg * 3 + 3];
              const startStep = started ? 1 : 0;
              for (let i = startStep; i <= stepsPerSeg; i += 1) {
                const t = i / stepsPerSeg;
                const u = 1 - t;
                const wx =
                  u * u * u * p0.x +
                  3 * u * u * t * p1.x +
                  3 * u * t * t * p2.x +
                  t * t * t * p3.x;
                const wy =
                  u * u * u * p0.y +
                  3 * u * u * t * p1.y +
                  3 * u * t * t * p2.y +
                  t * t * t * p3.y;
                const sp = w2s(wx, wy);
                if (!started) {
                  g.moveTo(sp.sx, sp.sy);
                  started = true;
                } else {
                  g.lineTo(sp.sx, sp.sy);
                }
              }
            }
          }
        } else if (sg.type === 'MIXED_GEOMETRY' && sg.vertices) {
          const verts = offsetPolyline(sg.vertices, cfg);
          if (verts.length >= 2) {
            const p0 = w2s(verts[0].x, verts[0].y);
            g.moveTo(p0.sx, p0.sy);
            for (let i = 1; i < verts.length; i++) {
              const p = w2s(verts[i].x, verts[i].y);
              g.lineTo(p.sx, p.sy);
            }
          }
        }
      }

      // Draw distance indicator label near cursor
      const { sx: cx, sy: cy } = w2s(previewPoint.x, previewPoint.y);
      g.beginFill(0x00ccff, 0.85);
      g.drawCircle(cx, cy, 4);
      g.endFill();

      return;
    }

    // ── DRAW_CURVED_LINE / DRAW_SPLINE_FIT preview: live bezier curve from fit points + cursor ──
    if (activeTool === 'DRAW_CURVED_LINE' || activeTool === 'DRAW_SPLINE_FIT') {
      if (drawingPoints.length === 0) {
        // No points yet: show start-point crosshair at cursor
        const { sx, sy } = w2s(previewPoint.x, previewPoint.y);
        g.lineStyle(1, previewColor, 0.5);
        g.moveTo(sx - 6, sy); g.lineTo(sx + 6, sy);
        g.moveTo(sx, sy - 6); g.lineTo(sx, sy + 6);
        return;
      }

      // Build temporary fit points including the live cursor position
      const tempFitPoints = [...drawingPoints, previewPoint];
      const tempCP = fitPointsToBezier(tempFitPoints, false);

      // Draw the live bezier curve
      if (tempCP.length >= 4) {
        g.lineStyle(1.5, previewColor, 0.85);
        const p0 = w2s(tempCP[0].x, tempCP[0].y);
        g.moveTo(p0.sx, p0.sy);
        const numSegs = Math.floor((tempCP.length - 1) / 3);
        for (let seg = 0; seg < numSegs; seg++) {
          const idx = seg * 3;
          const cp1 = w2s(tempCP[idx + 1].x, tempCP[idx + 1].y);
          const cp2 = w2s(tempCP[idx + 2].x, tempCP[idx + 2].y);
          const end = w2s(tempCP[idx + 3].x, tempCP[idx + 3].y);
          g.bezierCurveTo(cp1.sx, cp1.sy, cp2.sx, cp2.sy, end.sx, end.sy);
        }
      } else if (drawingPoints.length === 1) {
        // Only 1 fit point + cursor: straight line preview
        const s = w2s(drawingPoints[0].x, drawingPoints[0].y);
        const e = w2s(previewPoint.x, previewPoint.y);
        g.lineStyle(1.5, previewColor, 0.85);
        g.moveTo(s.sx, s.sy);
        g.lineTo(e.sx, e.sy);
      }

      // Draw inflection point dots at each committed fit point
      g.lineStyle(1, previewColor, 0.9);
      for (let i = 0; i < drawingPoints.length; i++) {
        const { sx, sy } = w2s(drawingPoints[i].x, drawingPoints[i].y);
        g.beginFill(i === 0 ? previewColor : 0xffffff, i === 0 ? 0.9 : 0.8);
        g.drawCircle(sx, sy, i === 0 ? 4 : 3);
        g.endFill();
      }

      // Show tangent handles on committed fit points (if >= 2 fit points)
      if (drawingPoints.length >= 2) {
        const committedCP = fitPointsToBezier(drawingPoints, false);
        const fitCount = drawingPoints.length;
        g.lineStyle(0.75, 0xaaaaaa, 0.5);
        for (let fi = 0; fi < fitCount; fi++) {
          const handles = getSplineHandles(committedCP, fi);
          const pt = w2s(handles.point.x, handles.point.y);
          if (handles.leftHandle) {
            const lh = w2s(handles.leftHandle.x, handles.leftHandle.y);
            g.moveTo(pt.sx, pt.sy);
            g.lineTo(lh.sx, lh.sy);
          }
          if (handles.rightHandle) {
            const rh = w2s(handles.rightHandle.x, handles.rightHandle.y);
            g.moveTo(pt.sx, pt.sy);
            g.lineTo(rh.sx, rh.sy);
          }
        }
      }

      // Cursor dot
      const { sx: cx, sy: cy } = w2s(previewPoint.x, previewPoint.y);
      g.beginFill(previewColor, 0.7);
      g.drawCircle(cx, cy, 2.5);
      g.endFill();
      return;
    }

    // ── DRAW_SPLINE_CONTROL preview: show control point polygon + bezier curves ──
    if (activeTool === 'DRAW_SPLINE_CONTROL') {
      const allPts = [...drawingPoints, previewPoint];
      if (allPts.length === 0) return;

      // Draw control polygon (dashed-style thin lines between all points)
      g.lineStyle(0.75, previewColor, 0.3);
      const first = w2s(allPts[0].x, allPts[0].y);
      g.moveTo(first.sx, first.sy);
      for (let i = 1; i < allPts.length; i++) {
        const p = w2s(allPts[i].x, allPts[i].y);
        g.lineTo(p.sx, p.sy);
      }

      // Draw the bezier curve from complete segments
      const numSegs = Math.floor((allPts.length - 1) / 3);
      if (numSegs > 0) {
        g.lineStyle(1.5, previewColor, 0.85);
        const p0 = w2s(allPts[0].x, allPts[0].y);
        g.moveTo(p0.sx, p0.sy);
        for (let seg = 0; seg < numSegs; seg++) {
          const idx = seg * 3;
          const cp1 = w2s(allPts[idx + 1].x, allPts[idx + 1].y);
          const cp2 = w2s(allPts[idx + 2].x, allPts[idx + 2].y);
          const end = w2s(allPts[idx + 3].x, allPts[idx + 3].y);
          g.bezierCurveTo(cp1.sx, cp1.sy, cp2.sx, cp2.sy, end.sx, end.sy);
        }
      }

      // Draw dots at each control point
      for (let i = 0; i < allPts.length; i++) {
        const { sx, sy } = w2s(allPts[i].x, allPts[i].y);
        const isOnCurve = i % 3 === 0;
        g.lineStyle(1, previewColor, 0.9);
        g.beginFill(isOnCurve ? previewColor : 0xffffff, isOnCurve ? 0.9 : 0.7);
        if (isOnCurve) {
          g.drawCircle(sx, sy, 3.5);
        } else {
          g.drawRect(sx - 3, sy - 3, 6, 6);
        }
        g.endFill();
      }
      return;
    }

    // ── DRAW_ARC preview: show arc from committed points + cursor ──
    if (activeTool === 'DRAW_ARC') {
      if (drawingPoints.length === 0) {
        // No points: show crosshair
        const { sx, sy } = w2s(previewPoint.x, previewPoint.y);
        g.lineStyle(1, previewColor, 0.5);
        g.moveTo(sx - 6, sy); g.lineTo(sx + 6, sy);
        g.moveTo(sx, sy - 6); g.lineTo(sx, sy + 6);
        return;
      }

      // Draw dots at committed points
      for (let i = 0; i < drawingPoints.length; i++) {
        const { sx, sy } = w2s(drawingPoints[i].x, drawingPoints[i].y);
        g.lineStyle(1, previewColor, 0.9);
        g.beginFill(previewColor, 0.8);
        g.drawCircle(sx, sy, 3.5);
        g.endFill();
      }

      if (drawingPoints.length === 1) {
        // 1 point: show line to cursor
        const s = w2s(drawingPoints[0].x, drawingPoints[0].y);
        const e = w2s(previewPoint.x, previewPoint.y);
        g.lineStyle(1, previewColor, 0.5);
        g.moveTo(s.sx, s.sy);
        g.lineTo(e.sx, e.sy);
      } else if (drawingPoints.length === 2) {
        // 2 points + cursor: compute and draw the preview arc
        const arcGeom = arcFrom3Points(drawingPoints[0], drawingPoints[1], previewPoint);
        if (arcGeom) {
          const pvZoom = useViewportStore.getState().zoom;
          g.lineStyle(1.5, previewColor, 0.85);
          drawArcCurve(g as unknown as GraphicsLike, arcGeom, w2s, pvZoom);
        } else {
          // Collinear: draw straight lines
          const s = w2s(drawingPoints[0].x, drawingPoints[0].y);
          const m = w2s(drawingPoints[1].x, drawingPoints[1].y);
          const e = w2s(previewPoint.x, previewPoint.y);
          g.lineStyle(1, previewColor, 0.5);
          g.moveTo(s.sx, s.sy);
          g.lineTo(m.sx, m.sy);
          g.lineTo(e.sx, e.sy);
        }
      }

      // Cursor dot
      const { sx: cx, sy: cy } = w2s(previewPoint.x, previewPoint.y);
      g.beginFill(previewColor, 0.7);
      g.drawCircle(cx, cy, 2.5);
      g.endFill();
      return;
    }

    const isDrawing =
      activeTool === 'DRAW_LINE' ||
      activeTool === 'DRAW_POLYLINE' ||
      activeTool === 'DRAW_POLYGON';

    if (!isDrawing || drawingPoints.length === 0) {
      // Rectangle preview — show solid rectangle with light fill
      if (activeTool === 'DRAW_RECTANGLE' && drawingPoints.length === 1 && previewPoint) {
        const p1 = drawingPoints[0];
        const p2 = previewPoint;
        const corners = [
          w2s(p1.x, p1.y),
          w2s(p2.x, p1.y),
          w2s(p2.x, p2.y),
          w2s(p1.x, p2.y),
        ];
        g.lineStyle(1.5, previewColor, 0.9);
        g.beginFill(previewColor, 0.08);
        g.moveTo(corners[0].sx, corners[0].sy);
        for (let i = 1; i < corners.length; i++) g.lineTo(corners[i].sx, corners[i].sy);
        g.closePath();
        g.endFill();
        // Start corner dot
        g.beginFill(previewColor, 0.9);
        g.drawCircle(corners[0].sx, corners[0].sy, 3);
        g.endFill();
        return;
      }
      // Regular polygon preview
      if (activeTool === 'DRAW_REGULAR_POLYGON' && drawingPoints.length === 1 && previewPoint) {
        const center = drawingPoints[0];
        const radius = Math.hypot(previewPoint.x - center.x, previewPoint.y - center.y);
        if (radius > 0) {
          const startAngle = Math.atan2(previewPoint.y - center.y, previewPoint.x - center.x);
          const sides = toolState.regularPolygonSides;
          const pts = Array.from({ length: sides }, (_, i) => {
            const angle = startAngle + (2 * Math.PI * i) / sides;
            return w2s(center.x + radius * Math.cos(angle), center.y + radius * Math.sin(angle));
          });
          g.lineStyle(1.5, previewColor, 0.9);
          g.beginFill(previewColor, 0.08);
          g.moveTo(pts[0].sx, pts[0].sy);
          for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].sx, pts[i].sy);
          g.closePath();
          g.endFill();
          // Draw center crosshair
          const { sx: cx, sy: cy } = w2s(center.x, center.y);
          g.lineStyle(1, previewColor, 0.5);
          g.moveTo(cx - 4, cy); g.lineTo(cx + 4, cy);
          g.moveTo(cx, cy - 4); g.lineTo(cx, cy + 4);
          g.beginFill(previewColor, 0.8);
          g.drawCircle(cx, cy, 2.5);
          g.endFill();
        }
        return;
      }
      // Circle preview (center + radius mode) — true circle using native drawCircle
      if (activeTool === 'DRAW_CIRCLE' && drawingPoints.length === 1 && previewPoint) {
        const center = drawingPoints[0];
        const radius = Math.hypot(previewPoint.x - center.x, previewPoint.y - center.y);
        if (radius > 0) {
          const pvZoom = useViewportStore.getState().zoom;
          const { sx: cx, sy: cy } = w2s(center.x, center.y);
          const screenRadius = radius * pvZoom;
          g.lineStyle(1.5, previewColor, 0.9);
          g.beginFill(previewColor, 0.06);
          g.drawCircle(cx, cy, screenRadius);
          g.endFill();
          // Center crosshair + radius line
          const { sx: rx, sy: ry } = w2s(previewPoint.x, previewPoint.y);
          g.lineStyle(1, previewColor, 0.5);
          g.moveTo(cx - 5, cy); g.lineTo(cx + 5, cy);
          g.moveTo(cx, cy - 5); g.lineTo(cx, cy + 5);
          g.lineStyle(0.75, previewColor, 0.35);
          g.moveTo(cx, cy); g.lineTo(rx, ry);
          g.beginFill(previewColor, 0.8);
          g.drawCircle(cx, cy, 2.5);
          g.endFill();
        }
        return;
      }
      // Circle preview (edge/diameter mode) — true circle using native drawCircle
      if (activeTool === 'DRAW_CIRCLE_EDGE' && drawingPoints.length === 1 && previewPoint) {
        const p1 = drawingPoints[0];
        const diameter = Math.hypot(previewPoint.x - p1.x, previewPoint.y - p1.y);
        const radius = diameter / 2;
        if (radius > 0) {
          const pvZoom = useViewportStore.getState().zoom;
          const center = { x: (p1.x + previewPoint.x) / 2, y: (p1.y + previewPoint.y) / 2 };
          const { sx: cx, sy: cy } = w2s(center.x, center.y);
          const screenRadius = radius * pvZoom;
          g.lineStyle(1.5, previewColor, 0.9);
          g.beginFill(previewColor, 0.06);
          g.drawCircle(cx, cy, screenRadius);
          g.endFill();
          // Diameter line from p1 to preview point
          const { sx: p1x, sy: p1y } = w2s(p1.x, p1.y);
          const { sx: p2x, sy: p2y } = w2s(previewPoint.x, previewPoint.y);
          g.lineStyle(0.75, previewColor, 0.35);
          g.moveTo(p1x, p1y); g.lineTo(p2x, p2y);
          // Center crosshair
          g.lineStyle(1, previewColor, 0.5);
          g.moveTo(cx - 4, cy); g.lineTo(cx + 4, cy);
          g.moveTo(cx, cy - 4); g.lineTo(cx, cy + 4);
          // Edge dots
          g.beginFill(previewColor, 0.8);
          g.drawCircle(p1x, p1y, 2.5);
          g.drawCircle(p2x, p2y, 2.5);
          g.endFill();
        }
        return;
      }
      // Ellipse preview (center + bounding-box corner mode) — true ellipse using native drawEllipse
      if (activeTool === 'DRAW_ELLIPSE' && drawingPoints.length === 1 && previewPoint) {
        const center = drawingPoints[0];
        const rx = Math.abs(previewPoint.x - center.x);
        const ry = Math.abs(previewPoint.y - center.y);
        if (rx > 0 && ry > 0) {
          const pvZoom = useViewportStore.getState().zoom;
          const { sx: cx, sy: cy } = w2s(center.x, center.y);
          const screenRx = rx * pvZoom;
          const screenRy = ry * pvZoom;
          g.lineStyle(1.5, previewColor, 0.9);
          g.beginFill(previewColor, 0.06);
          g.drawEllipse(cx, cy, screenRx, screenRy);
          g.endFill();
          // Center crosshair + bounding box dashes
          const { sx: ex, sy: ey } = w2s(previewPoint.x, previewPoint.y);
          g.lineStyle(1, previewColor, 0.5);
          g.moveTo(cx - 5, cy); g.lineTo(cx + 5, cy);
          g.moveTo(cx, cy - 5); g.lineTo(cx, cy + 5);
          // Semi-axis lines
          g.lineStyle(0.75, previewColor, 0.3);
          g.moveTo(cx, cy); g.lineTo(ex, cy);
          g.moveTo(cx, cy); g.lineTo(cx, ey);
          g.beginFill(previewColor, 0.8);
          g.drawCircle(cx, cy, 2.5);
          g.endFill();
        }
        return;
      }
      // Ellipse preview (edge/diameter mode) — true ellipse using native drawEllipse
      if (activeTool === 'DRAW_ELLIPSE_EDGE' && drawingPoints.length === 1 && previewPoint) {
        const p1 = drawingPoints[0];
        const cx = (p1.x + previewPoint.x) / 2;
        const cy = (p1.y + previewPoint.y) / 2;
        const rx = Math.abs(previewPoint.x - p1.x) / 2;
        const ry = Math.abs(previewPoint.y - p1.y) / 2;
        if (rx > 0 && ry > 0) {
          const pvZoom = useViewportStore.getState().zoom;
          const { sx: scx, sy: scy } = w2s(cx, cy);
          const screenRx = rx * pvZoom;
          const screenRy = ry * pvZoom;
          g.lineStyle(1.5, previewColor, 0.9);
          g.beginFill(previewColor, 0.06);
          g.drawEllipse(scx, scy, screenRx, screenRy);
          g.endFill();
          // Diagonal line from p1 to p2 (bounding box diagonal)
          const { sx: p1x, sy: p1y } = w2s(p1.x, p1.y);
          const { sx: p2x, sy: p2y } = w2s(previewPoint.x, previewPoint.y);
          g.lineStyle(0.75, previewColor, 0.3);
          g.moveTo(p1x, p1y); g.lineTo(p2x, p2y);
          // Center crosshair
          g.lineStyle(1, previewColor, 0.5);
          g.moveTo(scx - 4, scy); g.lineTo(scx + 4, scy);
          g.moveTo(scx, scy - 4); g.lineTo(scx, scy + 4);
          // Edge dots
          g.beginFill(previewColor, 0.8);
          g.drawCircle(p1x, p1y, 2.5);
          g.drawCircle(p2x, p2y, 2.5);
          g.endFill();
        }
        return;
      }
      // DRAW_RECTANGLE/CIRCLE/POLYGON with no points: show start-point indicator at cursor
      if (
        (activeTool === 'DRAW_RECTANGLE' || activeTool === 'DRAW_CIRCLE' ||
         activeTool === 'DRAW_CIRCLE_EDGE' || activeTool === 'DRAW_ELLIPSE' ||
         activeTool === 'DRAW_ELLIPSE_EDGE' ||
         activeTool === 'DRAW_REGULAR_POLYGON' || activeTool === 'DRAW_POLYGON' ||
         activeTool === 'DRAW_LINE' || activeTool === 'DRAW_POLYLINE') &&
        drawingPoints.length === 0
      ) {
        const { sx, sy } = w2s(previewPoint.x, previewPoint.y);
        g.lineStyle(1, previewColor, 0.5);
        g.moveTo(sx - 6, sy); g.lineTo(sx + 6, sy);
        g.moveTo(sx, sy - 6); g.lineTo(sx, sy + 6);
      }
      return;
    }

    // ── DRAW_LINE / DRAW_POLYLINE / DRAW_POLYGON rubber-band preview ──────────
    const lastPt = drawingPoints[drawingPoints.length - 1];
    const { sx: x1, sy: y1 } = w2s(lastPt.x, lastPt.y);
    const { sx: x2, sy: y2 } = w2s(previewPoint.x, previewPoint.y);

    // Draw every segment placed so far so a polygon/polyline shows the edges
    // you've already committed as you click — not just the cursor leg. A
    // DRAW_POLYGON keeps its vertices in `drawingPoints` and doesn't commit a
    // real feature until you close, so without this the placed edges were
    // invisible until completion (the bug being fixed). DRAW_POLYLINE commits
    // each segment as a real feature too, so re-tracing them here is just a
    // harmless overlay in the same colour that keeps the preview consistent.
    if (drawingPoints.length > 1) {
      g.lineStyle(1.5, previewColor, 0.85);
      const { sx: s0x, sy: s0y } = w2s(drawingPoints[0].x, drawingPoints[0].y);
      g.moveTo(s0x, s0y);
      for (let i = 1; i < drawingPoints.length; i++) {
        const { sx, sy } = w2s(drawingPoints[i].x, drawingPoints[i].y);
        g.lineTo(sx, sy);
      }
    }

    // Solid rubber-band line from the last placed vertex to the cursor
    g.lineStyle(1.5, previewColor, 0.85);
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);

    // Draw start-point dot at the first drawing point
    const firstPt = drawingPoints[0];
    const { sx: fx, sy: fy } = w2s(firstPt.x, firstPt.y);
    g.beginFill(previewColor, 0.9);
    g.drawCircle(fx, fy, 3.5);
    g.endFill();

    // Draw an anchor dot at every committed vertex after the first so each
    // placed corner reads clearly while drawing.
    if (drawingPoints.length > 1) {
      g.beginFill(previewColor, 0.7);
      for (let i = 1; i < drawingPoints.length; i++) {
        const { sx, sy } = w2s(drawingPoints[i].x, drawingPoints[i].y);
        g.drawCircle(sx, sy, 2.5);
      }
      g.endFill();
    }

    // For DRAW_POLYGON: also close to first point with a lighter dashed line
    if (activeTool === 'DRAW_POLYGON' && drawingPoints.length >= 2) {
      g.lineStyle(0.75, previewColor, 0.3);
      g.moveTo(x2, y2);
      g.lineTo(fx, fy);
    }
  }

  // ─────────────────────────────────────────────
  // Phase 8 §11.7 Slice 8 — transfer ghost preview.
  // When the LayerTransferDialog is open and a target layer
  // is picked, render a half-opacity preview of each
  // duplicate at its post-offset position, tinted in the
  // destination layer's color. Thin connector lines run
  // from each source feature to its ghost so the surveyor
  // sees the offset at a glance.
  // ─────────────────────────────────────────────
  function renderTransferGhost() {
    const pixi = pixiRef.current;
    if (!pixi) return;
    const g = pixi.previewGraphics;
    const zoom = useViewportStore.getState().zoom || 1;
    const tx = useTransferStore.getState();
    if (!tx.isOpen) return;
    if (tx.pickedIds.size === 0) return;
    if (tx.options.operation !== 'DUPLICATE') return;
    const targetLayerId = tx.options.targetLayerId;
    if (!targetLayerId) return;
    const docState = useDrawingStore.getState().document;
    const targetLayer = docState.layers[targetLayerId];
    if (!targetLayer) return;

    // Resolve destination tint. Layer color is hex; we trim
    // any "#" prefix and parse to a Pixi int. Alpha values
    // are bumped a notch above the picked-blue glow so the
    // surveyor visually separates "this is the source" from
    // "this is where it'll land."
    const tintHex = (targetLayer.color ?? '#3b82f6').replace('#', '');
    const tint = parseInt(tintHex, 16);

    // Resolve the translation (dx, dy) from the options.
    // Mirrors the kernel's math in operations.ts so the ghost
    // lands at the same coords the kernel would write.
    let dx = 0;
    let dy = 0;
    if (tx.options.applyOffset && tx.options.offsetDistanceFt > 0) {
      const az = (tx.options.offsetBearingDeg * Math.PI) / 180;
      dx = tx.options.offsetDistanceFt * Math.sin(az);
      dy = tx.options.offsetDistanceFt * Math.cos(az);
    }
    const translateFn = (p: Point2D): Point2D => ({ x: p.x + dx, y: p.y + dy });

    // Loop the picked features. For each one, paint the
    // ghost geometry + a connector line from the source's
    // centroid to the ghost's centroid (only when offset > 0
    // — otherwise the ghost lands on top of the source and
    // the connector would degenerate to a dot).
    const hasOffset = dx !== 0 || dy !== 0;
    for (const fid of tx.pickedIds) {
      const f = useDrawingStore.getState().getFeature(fid);
      if (!f) continue;

      // Connector line first so the ghost outline draws on
      // top of it.
      if (hasOffset) {
        const srcBB = featureBounds(f);
        if (Number.isFinite(srcBB.minX)) {
          const srcCx = (srcBB.minX + srcBB.maxX) / 2;
          const srcCy = (srcBB.minY + srcBB.maxY) / 2;
          const a = w2s(srcCx, srcCy);
          const b = w2s(srcCx + dx, srcCy + dy);
          g.lineStyle(1, tint, 0.4);
          g.moveTo(a.sx, a.sy);
          g.lineTo(b.sx, b.sy);
        }
      }

      // Ghost outline — destination-layer tint at 45% opacity.
      g.lineStyle(1.5, tint, 0.55);
      drawTransformedFeaturePreview(g, f, translateFn, w2s, zoom);
    }
  }

  // Phase 8 §11.6 Slice 2/3 — render dashed extensions, the
  // full-circle ghost when Source B is a CIRCLE, and a
  // crosshair per candidate (selected one brighter + ringed).
  function renderIntersectPreview() {
    const preview = intersectPreviewRef.current;
    if (!preview) return;
    const { sourceA, sourceB, extendA, extendB, candidate, candidates, selectedIndex, withinA, withinB } = preview;
    if (!sourceA && !sourceB && !candidate) return;
    const pixi = pixiRef.current;
    if (!pixi) return;
    const g = pixi.previewGraphics;

    const SRC_A_COLOR = 0x60a5fa; // sky-400
    const SRC_B_COLOR = 0xa78bfa; // violet-400
    const CAND_OK_COLOR = 0x4ade80; // green-400 (within both)
    const CAND_EXT_COLOR = 0xfbbf24; // amber-400 (any side extended)

    const drawExtension = (
      start: Point2D,
      end: Point2D,
      color: number,
      extendToCandidate: boolean,
    ) => {
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len < 1e-9) return;
      const ux = dx / len;
      const uy = dy / len;
      let reachStart = len;
      let reachEnd = len;
      if (extendToCandidate && candidate) {
        const t =
          ((candidate.x - start.x) * dx + (candidate.y - start.y) * dy) / (len * len);
        if (t < 0) reachStart = Math.max(reachStart, Math.abs(t) * len + 8);
        else if (t > 1) reachEnd = Math.max(reachEnd, (t - 1) * len + 8);
      }
      const pastStart = { x: start.x - ux * reachStart, y: start.y - uy * reachStart };
      const pastEnd = { x: end.x + ux * reachEnd, y: end.y + uy * reachEnd };
      drawDashedScreenLine(g, w2s(pastStart.x, pastStart.y), w2s(start.x, start.y), color, 0.55);
      drawDashedScreenLine(g, w2s(end.x, end.y), w2s(pastEnd.x, pastEnd.y), color, 0.55);
    };

    if (sourceA && sourceA.kind === 'LINE' && extendA) {
      drawExtension(sourceA.start, sourceA.end, SRC_A_COLOR, true);
    }
    if (sourceB && sourceB.kind === 'LINE' && extendB) {
      drawExtension(sourceB.start, sourceB.end, SRC_B_COLOR, true);
    }

    // CIRCLE / ARC sources — paint a thin full-circle ghost
    // (the arc's underlying circle when source is ARC) so the
    // surveyor sees the geometry the math is using.
    const zoom = useViewportStore.getState().zoom;
    const drawCircleGhost = (cx: number, cy: number, r: number, color: number) => {
      const c = w2s(cx, cy);
      g.lineStyle(1, color, 0.5);
      g.drawCircle(c.sx, c.sy, r * zoom);
    };
    if (sourceA && sourceA.kind === 'CIRCLE') {
      drawCircleGhost(sourceA.circle.center.x, sourceA.circle.center.y, sourceA.circle.radius, SRC_A_COLOR);
    } else if (sourceA && sourceA.kind === 'ARC') {
      drawCircleGhost(sourceA.arc.center.x, sourceA.arc.center.y, sourceA.arc.radius, SRC_A_COLOR);
    }
    if (sourceB && sourceB.kind === 'CIRCLE') {
      drawCircleGhost(sourceB.circle.center.x, sourceB.circle.center.y, sourceB.circle.radius, SRC_B_COLOR);
    } else if (sourceB && sourceB.kind === 'ARC') {
      drawCircleGhost(sourceB.arc.center.x, sourceB.arc.center.y, sourceB.arc.radius, SRC_B_COLOR);
    }

    // RAY ghost — dashed half-line from origin along bearing.
    // The "infinite reach" is just the canvas diagonal so the
    // ghost always exits the viewport; origin dot makes the
    // starting point unambiguous.
    const drawRayGhost = (ray: { origin: Point2D; bearingDeg: number }, color: number) => {
      const rad = (ray.bearingDeg * Math.PI) / 180;
      const dx = Math.sin(rad);
      const dy = Math.cos(rad);
      const w = pixi.app.renderer.width;
      const h = pixi.app.renderer.height;
      const reachPx = Math.hypot(w, h) * 1.2;
      const reachWorld = reachPx / zoom;
      const o = w2s(ray.origin.x, ray.origin.y);
      const tip = w2s(ray.origin.x + dx * reachWorld, ray.origin.y + dy * reachWorld);
      drawDashedScreenLine(g, o, tip, color, 0.7);
      g.lineStyle(0, 0, 0);
      g.beginFill(color, 0.9);
      g.drawCircle(o.sx, o.sy, 3);
      g.endFill();
    };
    if (sourceA && sourceA.kind === 'RAY') drawRayGhost(sourceA, SRC_A_COLOR);
    if (sourceB && sourceB.kind === 'RAY') drawRayGhost(sourceB, SRC_B_COLOR);

    // Candidate crosshairs. Slice 3 shows every candidate at
    // 50% opacity with the selected one in full colour + ring.
    if (candidates && candidates.length > 0) {
      const colorFor = (i: number) =>
        i === selectedIndex
          ? withinA && withinB
            ? CAND_OK_COLOR
            : CAND_EXT_COLOR
          : 0x94a3b8; // slate-400 (unselected)
      const R = 8;
      candidates.forEach((c, i) => {
        const { sx, sy } = w2s(c.x, c.y);
        const isSel = i === selectedIndex;
        const alpha = isSel ? 0.95 : 0.6;
        g.lineStyle(isSel ? 1.5 : 1, colorFor(i), alpha);
        g.moveTo(sx - R, sy); g.lineTo(sx + R, sy);
        g.moveTo(sx, sy - R); g.lineTo(sx, sy + R);
        if (isSel) {
          g.lineStyle(1, colorFor(i), 0.5);
          g.drawCircle(sx, sy, R + 3);
        }
      });
    } else if (candidate) {
      // Fallback for single-candidate methods (LINE × LINE).
      const { sx, sy } = w2s(candidate.x, candidate.y);
      const color = withinA && withinB ? CAND_OK_COLOR : CAND_EXT_COLOR;
      const R = 8;
      g.lineStyle(1.5, color, 0.95);
      g.moveTo(sx - R, sy); g.lineTo(sx + R, sy);
      g.moveTo(sx, sy - R); g.lineTo(sx, sy + R);
      g.lineStyle(1, color, 0.5);
      g.drawCircle(sx, sy, R + 3);
    }
  }

  // Phase 6 §32 Slice 5 — paint a dashed ghost for the head
  // COPILOT proposal. Same `drawDashedScreenLine` helper as the
  // intersect preview. Layer-op proposals (createLayer /
  // applyLayerStyle) clear the ref to null, so nothing renders.
  function renderCopilotPreview() {
    const pixi = pixiRef.current;
    if (!pixi) return;
    for (const preview of copilotPreviewRef.current) {
      paintCopilotShape(pixi.previewGraphics, preview);
    }
  }

  function paintCopilotShape(g: import('pixi.js').Graphics, preview: PreviewShape) {
    const color = preview.color
      ? parseInt(preview.color.replace('#', ''), 16)
      : 0xfacc15; // amber-300 — keeps proposal ghosts distinct from selection
    if (preview.kind === 'POINT' && preview.point) {
      const { sx, sy } = w2s(preview.point.x, preview.point.y);
      const R = 7;
      g.lineStyle(1.5, color, 0.9);
      g.moveTo(sx - R, sy); g.lineTo(sx + R, sy);
      g.moveTo(sx, sy - R); g.lineTo(sx, sy + R);
      g.lineStyle(1, color, 0.5);
      g.drawCircle(sx, sy, R + 3);
    } else if (preview.kind === 'LINE' && preview.from && preview.to) {
      drawDashedScreenLine(g, w2s(preview.from.x, preview.from.y), w2s(preview.to.x, preview.to.y), color, 0.85);
    } else if ((preview.kind === 'POLYLINE' || preview.kind === 'POLYGON') && preview.vertices && preview.vertices.length >= 2) {
      const verts = preview.vertices;
      for (let i = 0; i < verts.length - 1; i++) {
        drawDashedScreenLine(g, w2s(verts[i].x, verts[i].y), w2s(verts[i + 1].x, verts[i + 1].y), color, 0.85);
      }
      if (preview.kind === 'POLYGON') {
        drawDashedScreenLine(
          g,
          w2s(verts[verts.length - 1].x, verts[verts.length - 1].y),
          w2s(verts[0].x, verts[0].y),
          color,
          0.85,
        );
      }
    }
  }

  // ─────────────────────────────────────────────
  // Master render function
  // ─────────────────────────────────────────────
  function renderAll() {
    // C22 — refresh the code-style overrides ONCE per frame rather than per feature. `drawFeature`
    // runs for every visible feature; a `getState()` in there would be a store read per feature per
    // frame. Reading here also means no subscription is needed at all: the rAF loop already runs
    // every frame, so an edit in the Code-to-Style panel is picked up on the next one.
    codeStyleOverridesRef.current = useCodeStyleStore.getState().overrides;
    // The background is now a grey surround with a white paper rectangle (renderPaper).
    // Keep the PixiJS canvas background as the grey tone so it blends seamlessly.
    const pixi = pixiRef.current;
    if (pixi) {
      const bgHex = useDrawingStore.getState().document.settings.backgroundColor ?? '#FFFFFF';
      const bgColor = parseInt(bgHex.replace('#', ''), 16);
      if (pixi.app.renderer.background.color !== bgColor) {
        pixi.app.renderer.background.color = bgColor;
      }
    }
    // Update drawing rotation container pivot/rotation before rendering
    updateDrawingRotContainer();
    measureRender('renderAll', () => {
      renderPaper();
      renderGrid();
      measureRender('renderFeatures', renderFeatures);
      measureRender('renderImageFeatures', renderImageFeatures);
      measureRender('renderLabels', renderLabels);
      // Slice 229 — stored AREA_LABEL annotations render here so they
      // sit on the same labelLayer as the auto bearing/distance labels.
      renderAreaAnnotations();
      renderTextFeatures();
      measureRender('renderSelection', renderSelection);
      // Persistent INVERSE highlight — appended to selectionGraphics after
      // renderSelection clears it, so it survives every frame.
      renderInverseMeasurement();
      renderSnapIndicator();
      renderToolPreview();
      renderTransferGhost();
      renderIntersectPreview();
      renderCopilotPreview();
      renderTitleBlock();
      renderPaperFurniture();
    });
  }

  // ─────────────────────────────────────────────
  // Hit testing
  // ─────────────────────────────────────────────
  /**
   * Whether a layer currently permits selecting/editing its features: it must
   * be visible (hidden layers are never editable, even when active) and
   * unlocked, and — when the "restrict editing to active layer" preference is
   * on — it must be the active layer.
   */
  function canEditLayer(layerId: string): boolean {
    const layer = useDrawingStore.getState().getLayer(layerId);
    if (!layer || layer.locked || layer.visible === false) return false;
    if (
      useUIStore.getState().restrictEditingToActiveLayer &&
      layerId !== useDrawingStore.getState().activeLayerId
    ) {
      return false;
    }
    return true;
  }

  function hitTest(sx: number, sy: number): string | null {
    // Use drawing-rotation-aware coordinate conversion
    const { wx, wy } = screenToDrawingWorld(sx, sy);
    const worldTol = HIT_TOLERANCE_PX / useViewportStore.getState().zoom;
    // Exclude features on locked/hidden/non-active layers from selection.
    const layerVisible = useDrawingStore.getState().getVisibleFeatures().filter((f) =>
      canEditLayer(f.layerId),
    );

    // §19.1 — narrow with the spatial index. The cursor's
    // hit envelope is a (worldTol)-padded square at (wx,wy);
    // any feature whose bbox overlaps it is a candidate. The
    // hit-test loops below still run their geometry-precise
    // checks on each candidate, so the narrowing is purely
    // an O(n) → O(cell footprint) speedup.
    const indexCache = ensureFeatureIndex(
      layerVisible,
      useDrawingStore.getState().document.features,
      useDrawingStore.getState().document.layers
    );
    const queryBox: LodBoundingBox = {
      minX: wx - worldTol,
      minY: wy - worldTol,
      maxX: wx + worldTol,
      maxY: wy + worldTol,
    };
    const candidateIds = new Set(indexCache.index.query(queryBox));
    const features =
      candidateIds.size > 0 && indexCache.index.count > 0
        ? layerVisible.filter((f) => candidateIds.has(f.id))
        : layerVisible;

    // Priority: points > line endpoints > lines > polygons
    for (const feature of features) {
      const geom = feature.geometry;
      if (geom.type === 'POINT' && geom.point) {
        const { sx: fx, sy: fy } = w2s(geom.point.x, geom.point.y);
        if (Math.hypot(sx - fx, sy - fy) <= HIT_TOLERANCE_PX) return feature.id;
      }
    }
    for (const feature of features) {
      const geom = feature.geometry;
      if (geom.type === 'LINE' && geom.start && geom.end) {
        const d = pointToSegmentDistance({ x: wx, y: wy }, geom.start, geom.end);
        if (d <= worldTol) return feature.id;
      }
    }
    for (const feature of features) {
      const geom = feature.geometry;
      if (geom.type === 'POLYLINE' && geom.vertices) {
        for (let i = 0; i < geom.vertices.length - 1; i++) {
          const d = pointToSegmentDistance({ x: wx, y: wy }, geom.vertices[i], geom.vertices[i + 1]);
          if (d <= worldTol) return feature.id;
        }
      }
      if (geom.type === 'POLYGON' && geom.vertices) {
        // Check edges
        for (let i = 0; i < geom.vertices.length; i++) {
          const j = (i + 1) % geom.vertices.length;
          const d = pointToSegmentDistance({ x: wx, y: wy }, geom.vertices[i], geom.vertices[j]);
          if (d <= worldTol) return feature.id;
        }
        // Check interior
        if (pointInPolygon({ x: wx, y: wy }, geom.vertices)) return feature.id;
      }
      // True circle hit testing
      if (geom.type === 'CIRCLE' && geom.circle) {
        const d = pointToCircleDistance({ x: wx, y: wy }, geom.circle);
        if (d <= worldTol) return feature.id;
        if (pointInCircle({ x: wx, y: wy }, geom.circle)) return feature.id;
      }
      // True ellipse hit testing
      if (geom.type === 'ELLIPSE' && geom.ellipse) {
        const d = pointToEllipseDistance({ x: wx, y: wy }, geom.ellipse);
        if (d <= worldTol) return feature.id;
        if (pointInEllipse({ x: wx, y: wy }, geom.ellipse)) return feature.id;
      }
      // Arc hit testing
      if (geom.type === 'ARC' && geom.arc) {
        const d = pointToArcDistance({ x: wx, y: wy }, geom.arc);
        if (d <= worldTol) return feature.id;
      }
      // Spline hit testing
      if (geom.type === 'SPLINE' && geom.spline) {
        const d = pointToSplineDistance({ x: wx, y: wy }, geom.spline);
        if (d <= worldTol) return feature.id;
      }
      // TEXT hit testing
      if (geom.type === 'TEXT' && geom.point) {
        const { sx: fx, sy: fy } = w2s(geom.point.x, geom.point.y);
        if (Math.hypot(sx - fx, sy - fy) <= HIT_TOLERANCE_PX * 2) {
          return feature.id;
        }
      }
    }

    // IMAGE hit testing runs LAST — after every thin-geometry type above —
    // so a line / spline / polyline / point / text drawn over (or behind) an
    // image always wins the click. Images are big filled rectangles; without
    // this they'd swallow clicks meant for the geometry on top of them. An
    // image is only picked when nothing else is hit (e.g. clicking an empty
    // part of it). Point-in-(possibly-rotated)-box test in the image's local
    // frame: BL=(0,0), TR=(width,height).
    for (const feature of features) {
      const geom = feature.geometry;
      if (geom.type === 'IMAGE' && geom.image) {
        const img = geom.image;
        const lp = worldToImageLocal(img, { x: wx, y: wy });
        if (lp.x >= 0 && lp.x <= img.width && lp.y >= 0 && lp.y <= img.height) {
          return feature.id;
        }
      }
    }
    return null;
  }

  // Phase 8 §6 — pointermove → feature hover state +
  // tooltip dispatch. Called by `handleMouseMove` after the
  // pan / drag short-circuits clear so a drag never lights
  // up the tooltip mid-move.
  function updateFeatureHover(
    sx: number,
    sy: number,
    clientX: number,
    clientY: number
  ): void {
    const tool = useToolStore.getState().state.activeTool;
    // Hover tooltip is only meaningful while the surveyor
    // is in a non-draw, non-pan tool. Drawing tools want
    // the snap indicator; pan / box-select want clean
    // gestures.
    const interactiveTool = tool === 'SELECT';
    const candidate = interactiveTool ? hitTest(sx, sy) : null;
    if (candidate !== lastHoverFeatureRef.current) {
      lastHoverFeatureRef.current = candidate;
      useUIStore.getState().setHoveredFeatureId(candidate);
    }
    const api = tooltipApiRef.current;
    if (!api) return;
    if (!candidate) {
      api.hideTooltip();
      return;
    }
    const doc = useDrawingStore.getState().document;
    const feature = doc.features[candidate];
    if (!feature) {
      api.hideTooltip();
      return;
    }
    api.showTooltip(
      buildFeatureTooltip(feature, doc),
      clientX,
      clientY,
      'FEATURE'
    );
  }

  // ─────────────────────────────────────────────
  // Hit test: Text labels
  // ─────────────────────────────────────────────
  function hitTestLabel(sx: number, sy: number): { featureId: string; labelId: string; isTextFeature: boolean; key: string } | null {
    const pixi = pixiRef.current;
    if (!pixi) return null;

    for (const [key, textObj] of pixi.labelTexts) {
      if (!textObj.visible) continue;
      const bounds = textObj.getBounds();
      if (sx >= bounds.x && sx <= bounds.x + bounds.width &&
          sy >= bounds.y && sy <= bounds.y + bounds.height) {
        if (key.startsWith('text:')) {
          const featureId = key.slice(5); // strip 'text:' prefix
          const tf = useDrawingStore.getState().getFeature(featureId);
          if (tf && !canEditLayer(tf.layerId)) continue;
          return { featureId, labelId: featureId, isTextFeature: true, key };
        }
        const [featureId, labelId] = key.split(':');
        const lf = useDrawingStore.getState().getFeature(featureId);
        if (lf && !canEditLayer(lf.layerId)) continue;
        return { featureId, labelId, isTextFeature: false, key };
      }
    }
    return null;
  }

  // ─────────────────────────────────────────────
  // Slice 228 — Hit test: cert + notes corner resize handle
  // ─────────────────────────────────────────────
  // Tests a small square region anchored to the bottom-right corner
  // of each paper-furniture block. Returns the element whose corner
  // is under the cursor so SELECT pointer-down can start a resize op
  // BEFORE the regular tbDragRef move pipeline grabs the click.
  function hitTestTBResizeCorner(sx: number, sy: number): 'certification' | 'notes' | null {
    const HZ = 12; // px around the BR corner
    const cert = tbBoundsRef.current.certification;
    if (cert) {
      const cx = cert.screenX + cert.w;
      const cy = cert.screenY + cert.h;
      if (sx >= cx - HZ && sx <= cx + HZ / 2 && sy >= cy - HZ && sy <= cy + HZ / 2) {
        return 'certification';
      }
    }
    const notes = tbBoundsRef.current.notes;
    if (notes) {
      const cx = notes.screenX + notes.w;
      const cy = notes.screenY + notes.h;
      if (sx >= cx - HZ && sx <= cx + HZ / 2 && sy >= cy - HZ && sy <= cy + HZ / 2) {
        return 'notes';
      }
    }
    return null;
  }

  // ─────────────────────────────────────────────
  // Slice 230 — Hit test: AREA_LABEL annotations
  // ─────────────────────────────────────────────
  // Tests the Pixi Text bounds of every rendered AREA_LABEL on the
  // labelLayer. Returns the annotation id under the cursor so the
  // SELECT pointer-down handler can grab it for drag-to-move.
  function hitTestAreaLabel(sx: number, sy: number): { annotationId: string } | null {
    const pixi = pixiRef.current;
    if (!pixi) return null;
    for (const [id, textObj] of pixi.areaLabelTexts) {
      if (!textObj.visible) continue;
      const b = textObj.getBounds();
      if (sx >= b.x && sx <= b.x + b.width && sy >= b.y && sy <= b.y + b.height) {
        return { annotationId: id };
      }
    }
    return null;
  }

  // ─────────────────────────────────────────────
  // Box selection
  // ─────────────────────────────────────────────
  function boxSelectFeatures(start: Point2D, end: Point2D): string[] {
    const isWindowDrag = end.x > start.x; // left-to-right = window, right-to-left = crossing
    const { wx: minX, wy: minY } = s2w(Math.min(start.x, end.x), Math.max(start.y, end.y));
    const { wx: maxX, wy: maxY } = s2w(Math.max(start.x, end.x), Math.min(start.y, end.y));
    const selBox: BoundingBox = { minX, minY, maxX, maxY };

    const mode = useDrawingStore.getState().document.settings.boxSelectMode ?? 'CROSSING_EXPAND_GROUPS';

    // Determine containment test based on mode
    const useFullContainment = mode === 'WINDOW_FULL_ONLY' || isWindowDrag;

    const matchedIds: string[] = useDrawingStore.getState()
      .getVisibleFeatures()
      .filter((f) => {
        if (!canEditLayer(f.layerId)) return false;
        const fb = featureBounds(f);
        if (useFullContainment && mode === 'WINDOW_FULL_ONLY') {
          return boundsContains(selBox, fb);
        } else if (isWindowDrag) {
          return boundsContains(selBox, fb);
        } else {
          return boundsOverlap(selBox, fb);
        }
      })
      .map((f) => f.id);

    // Group expansion: when CROSSING_EXPAND_GROUPS, expand selection to include
    // all members of any polyline/polygon group OR feature group that has at least one selected member
    if (mode === 'CROSSING_EXPAND_GROUPS' && matchedIds.length > 0) {
      const polylineGroupIds = new Set<string>();
      const featureGroupIds  = new Set<string>();
      for (const id of matchedIds) {
        const f = useDrawingStore.getState().getFeature(id);
        const pgid = f?.properties?.polylineGroupId as string | undefined;
        if (pgid) polylineGroupIds.add(pgid);
        if (f?.featureGroupId) featureGroupIds.add(f.featureGroupId);
      }
      if (polylineGroupIds.size > 0 || featureGroupIds.size > 0) {
        const expanded = new Set(matchedIds);
        for (const f of useDrawingStore.getState().getVisibleFeatures()) {
          const pgid = f.properties?.polylineGroupId as string | undefined;
          if (pgid && polylineGroupIds.has(pgid) && canEditLayer(f.layerId)) {
            expanded.add(f.id);
          }
          if (f.featureGroupId && featureGroupIds.has(f.featureGroupId) && canEditLayer(f.layerId)) {
            expanded.add(f.id);
          }
        }
        return Array.from(expanded);
      }
    }

    // WINDOW_FULL_ONLY: also expand to full groups, but only if ALL group members are enclosed
    if (mode === 'WINDOW_FULL_ONLY' && matchedIds.length > 0) {
      const matchedSet = new Set(matchedIds);
      const polylineGroupIds = new Set<string>();
      const featureGroupIds  = new Set<string>();
      for (const id of matchedIds) {
        const f = useDrawingStore.getState().getFeature(id);
        const pgid = f?.properties?.polylineGroupId as string | undefined;
        if (pgid) polylineGroupIds.add(pgid);
        if (f?.featureGroupId) featureGroupIds.add(f.featureGroupId);
      }
      // For each polyline group, check if ALL members are in the box
      if (polylineGroupIds.size > 0) {
        for (const gid of polylineGroupIds) {
          const groupMembers = useDrawingStore.getState().getVisibleFeatures().filter(
            (f) => f.properties?.polylineGroupId === gid
          );
          const allInBox = groupMembers.every((f) => matchedSet.has(f.id));
          if (!allInBox) {
            for (const f of groupMembers) matchedSet.delete(f.id);
          }
        }
      }
      // For each feature group, check if ALL members are in the box
      if (featureGroupIds.size > 0) {
        for (const gid of featureGroupIds) {
          const group = useDrawingStore.getState().getFeatureGroup(gid);
          const groupMembers = (group?.featureIds ?? []).map((id) => useDrawingStore.getState().getFeature(id)).filter(Boolean) as Feature[];
          const allInBox = groupMembers.every((f) => matchedSet.has(f.id));
          if (!allInBox) {
            for (const f of groupMembers) matchedSet.delete(f.id);
          }
        }
      }
      if (polylineGroupIds.size > 0 || featureGroupIds.size > 0) return Array.from(matchedSet);
    }

    return matchedIds;
  }

  // ─────────────────────────────────────────────
  // Create feature helper
  // ─────────────────────────────────────────────
  function createFeature(type: FeatureType, points: Point2D[]): Feature | null {
    const { activeLayerId, getActiveLayerStyle } = useDrawingStore.getState();
    const layerStyle = getActiveLayerStyle();
    const mergedStyle = { ...DEFAULT_FEATURE_STYLE, ...layerStyle };
    const id = generateId();
    const ds = useToolStore.getState().state.drawStyle;
    // Merge draw style overrides on top of layer style for line/polyline tools
    const isLineType = type === 'LINE' || type === 'POLYLINE';
    const style: typeof DEFAULT_FEATURE_STYLE = {
      ...DEFAULT_FEATURE_STYLE,
      ...layerStyle,
      ...(isLineType && ds.color != null ? { color: ds.color } : {}),
      ...(isLineType && ds.lineWeight != null ? { lineWeight: ds.lineWeight } : {}),
      ...(isLineType && ds.opacity != null ? { opacity: ds.opacity } : {}),
      ...(isLineType && ds.lineType !== 'SOLID' ? { lineTypeId: ds.lineType } : {}),
    };

    switch (type) {
      case 'POINT':
        return {
          id,
          type: 'POINT',
          geometry: { type: 'POINT', point: points[0] },
          layerId: activeLayerId,
          style: mergedStyle,
          properties: {},
        };
      case 'LINE': {
        if (points.length < 2) return null;
        const { azimuth: lineAzimuth, distance: lineDist } = inverseBearingDistance(points[0], points[1]);
        return {
          id,
          type: 'LINE',
          geometry: { type: 'LINE', start: points[0], end: points[1] },
          layerId: activeLayerId,
          style,
          properties: {
            azimuth: lineAzimuth,
            distance: lineDist,
          },
        };
      }
      case 'POLYLINE':
        if (points.length < 2) return null;
        return {
          id,
          type: 'POLYLINE',
          geometry: { type: 'POLYLINE', vertices: points },
          layerId: activeLayerId,
          style,
          properties: {},
        };
      case 'POLYGON':
        if (points.length < 3) return null;
        return {
          id,
          type: 'POLYGON',
          geometry: { type: 'POLYGON', vertices: points },
          layerId: activeLayerId,
          style: mergedStyle,
          properties: {},
        };
      case 'CIRCLE':
      case 'ELLIPSE':
      case 'ARC':
      case 'SPLINE':
        // These types are created directly in their tool handlers with parametric geometry
        return null;
      default:
        return null;
    }
  }

  // ─────────────────────────────────────────────
  // Helper: attach auto-generated labels to a feature based on layer preferences
  // ─────────────────────────────────────────────
  function withAutoLabels(feature: Feature): Feature {
    const doc = useDrawingStore.getState().document;
    // §8b — auto-assign point names/refs to newly-drawn geometry before
    // labelling. This is the single chokepoint every manual draw-tool
    // commit passes through (import/AI use their own paths), so naming
    // hooks here without touching ~15 call sites. POINT → pointName;
    // LINE/POLYLINE/POLYGON vertices → pointRefs (reuse / base:N / mint).
    const named = nameDrawnFeature(doc, feature);
    const layer = doc.layers[named.layerId];
    if (!layer) return named;
    const displayPrefs = doc.settings.displayPreferences;
    const labels = generateLabelsForFeature(named, layer, displayPrefs);
    if (labels.length === 0) return named;
    return { ...named, textLabels: labels };
  }

  // ─────────────────────────────────────────────
  // Commit a TEXT feature placed via DRAW_TEXT tool
  // ─────────────────────────────────────────────
  function commitTextFeature(text: string, wx: number, wy: number) {
    if (!text.trim()) return;
    const { activeLayerId, getActiveLayerStyle } = useDrawingStore.getState();
    const layerStyle = getActiveLayerStyle();
    const feature: Feature = {
      id: generateId(),
      type: 'TEXT',
      geometry: {
        type: 'TEXT',
        point: { x: wx, y: wy },
        textContent: text,
        textRotation: 0,
      },
      layerId: activeLayerId,
      style: {
        ...DEFAULT_FEATURE_STYLE,
        ...layerStyle,
      },
      properties: {
        fontSize: 12,
        fontFamily: 'Arial',
        fontWeight: 'normal',
        fontStyle: 'normal',
        textAlign: 'left',
      },
    };
    useDrawingStore.getState().addFeature(feature);
    useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
  }

  // ─────────────────────────────────────────────
  // Helper: get all segment IDs that share a polylineGroupId
  // ─────────────────────────────────────────────
  function getPolylineGroupIds(groupId: string): string[] {
    return useDrawingStore.getState()
      .getAllFeatures()
      .filter((f) => f.properties.polylineGroupId === groupId)
      .map((f) => f.id);
  }

  // ─────────────────────────────────────────────
  // Create a single LINE segment as part of a polyline group
  // ─────────────────────────────────────────────
  function createPolylineSegment(start: Point2D, end: Point2D, groupId: string): Feature {
    const { activeLayerId, getActiveLayerStyle } = useDrawingStore.getState();
    const layerStyle = getActiveLayerStyle();
    const ds = useToolStore.getState().state.drawStyle;
    const { azimuth: segAzimuth, distance: segDist } = inverseBearingDistance(start, end);
    return {
      id: generateId(),
      type: 'LINE',
      geometry: { type: 'LINE', start, end },
      layerId: activeLayerId,
      style: {
        ...DEFAULT_FEATURE_STYLE,
        ...layerStyle,
        ...(ds.color != null ? { color: ds.color } : {}),
        ...(ds.lineWeight != null ? { lineWeight: ds.lineWeight } : {}),
        ...(ds.opacity != null ? { opacity: ds.opacity } : {}),
        ...(ds.lineType !== 'SOLID' ? { lineTypeId: ds.lineType } : {}),
      },
      properties: {
        polylineGroupId: groupId,
        azimuth: segAzimuth,
        distance: segDist,
      },
    };
  }

  /**
   * CAD_AUDIT Slice S7b — place a POINT at a world coordinate, however it was specified.
   *
   * Extracted from the DRAW_POINT click case so the CLICKED point and the TYPED point are the same
   * operation rather than two implementations that agree today. The auto-labels and the undo entry
   * are the parts that would drift: a second copy that forgot `withAutoLabels` would produce points
   * with no number or description, which looks like a labelling bug rather than a second code path.
   */
  function placePointAt(worldPt: Point2D) {
    const feature = createFeature('POINT', [worldPt]);
    if (!feature) return;
    const labelledFeature = withAutoLabels(feature);
    useDrawingStore.getState().addFeature(labelledFeature);
    useUndoStore.getState().pushUndo(makeAddFeatureEntry(labelledFeature));
  }

  function finishFeature(type: FeatureType, overridePoints?: Point2D[]) {
    // IMPORTANT: use getState() to read the LIVE store state, not the stale
    // React snapshot captured during the render cycle.  Without this, points
    // added via addDrawingPoint() in the same event handler won't be visible.
    const drawingPoints = overridePoints ?? useToolStore.getState().state.drawingPoints;

    if (type === 'POLYLINE') {
      // Polyline is drawn as individual LINE segments (grouped by
      // polylineGroupId). Each segment recorded its own undo entry while
      // drawing — collapse them into ONE so a single undo removes the whole
      // polyline instead of peeling off one segment at a time.
      const segIds = polylineSegmentIdsRef.current;
      if (segIds.length >= 2) {
        useUndoStore.getState().coalesceEntries(segIds, 'Draw polyline');
      }
      polylineSegmentIdsRef.current = [];
      polylineGroupIdRef.current = null;
      lastPolylineSegmentIdRef.current = null;
      useToolStore.getState().clearDrawingPoints();
      return;
    }

    // SPLINE: convert fit points to cubic bezier control points
    if (type === 'SPLINE') {
      if (drawingPoints.length < 2) {
        useToolStore.getState().clearDrawingPoints();
        return;
      }
      const controlPoints = fitPointsToBezier(drawingPoints, false);
      const { activeLayerId, getActiveLayerStyle } = useDrawingStore.getState();
      const layerStyle = getActiveLayerStyle();
      const ds = useToolStore.getState().state.drawStyle;
      const feature: Feature = {
        id: generateId(),
        type: 'SPLINE',
        geometry: {
          type: 'SPLINE',
          spline: { controlPoints, isClosed: false },
        },
        layerId: activeLayerId,
        style: {
          ...DEFAULT_FEATURE_STYLE,
          ...layerStyle,
          ...(ds.color != null ? { color: ds.color } : {}),
          ...(ds.lineWeight != null ? { lineWeight: ds.lineWeight } : {}),
          ...(ds.opacity != null ? { opacity: ds.opacity } : {}),
          ...(ds.lineType !== 'SOLID' ? { lineTypeId: ds.lineType } : {}),
        },
        properties: {},
      };
      const labelledFeature = withAutoLabels(feature);
      useDrawingStore.getState().addFeature(labelledFeature);
      useUndoStore.getState().pushUndo(makeAddFeatureEntry(labelledFeature));
      useToolStore.getState().clearDrawingPoints();
      return;
    }

    const feature = createFeature(type, drawingPoints);
    if (!feature) return;
    const labelledFeature = withAutoLabels(feature);
    useDrawingStore.getState().addFeature(labelledFeature);
    useUndoStore.getState().pushUndo(makeAddFeatureEntry(labelledFeature));
    useToolStore.getState().clearDrawingPoints();
  }

  /** Finish a control-point spline (raw control points used directly). */
  function finishControlPointSpline() {
    const drawingPoints = useToolStore.getState().state.drawingPoints;
    if (drawingPoints.length < 4) {
      useToolStore.getState().clearDrawingPoints();
      return;
    }
    // Pad to a multiple of 3 + 1 if needed (trim extra points)
    const usable = Math.floor((drawingPoints.length - 1) / 3) * 3 + 1;
    const controlPoints = drawingPoints.slice(0, usable);
    const { activeLayerId, getActiveLayerStyle } = useDrawingStore.getState();
    const layerStyle = getActiveLayerStyle();
    const ds = useToolStore.getState().state.drawStyle;
    const feature: Feature = {
      id: generateId(),
      type: 'SPLINE',
      geometry: {
        type: 'SPLINE',
        spline: { controlPoints, isClosed: false },
      },
      layerId: activeLayerId,
      style: {
        ...DEFAULT_FEATURE_STYLE,
        ...layerStyle,
        ...(ds.color != null ? { color: ds.color } : {}),
        ...(ds.lineWeight != null ? { lineWeight: ds.lineWeight } : {}),
        ...(ds.opacity != null ? { opacity: ds.opacity } : {}),
        ...(ds.lineType !== 'SOLID' ? { lineTypeId: ds.lineType } : {}),
      },
      properties: {},
    };
    const labelledFeature = withAutoLabels(feature);
    useDrawingStore.getState().addFeature(labelledFeature);
    useUndoStore.getState().pushUndo(makeAddFeatureEntry(labelledFeature));
    useToolStore.getState().clearDrawingPoints();
  }

  // ─────────────────────────────────────────────
  // Ortho / Polar constraint helper
  // ─────────────────────────────────────────────
  function applyConstraints(pt: Point2D): Point2D {
    const ts = useToolStore.getState().state;
    const { orthoEnabled, polarEnabled, polarAngle, drawingPoints, basePoint, rotateCenter } = ts;
    if (!orthoEnabled && !polarEnabled) return pt;

    // Reference point: last drawn point, or base point for move/rotate, or rotate center
    const refPt = drawingPoints[drawingPoints.length - 1] ?? basePoint ?? rotateCenter;
    if (!refPt) return pt;

    const dx = pt.x - refPt.x;
    const dy = pt.y - refPt.y;
    const dist = Math.hypot(dx, dy);
    if (dist === 0) return pt;

    if (orthoEnabled) {
      // Snap to nearest 90° axis (horizontal/vertical)
      if (Math.abs(dx) >= Math.abs(dy)) {
        return { x: pt.x, y: refPt.y }; // horizontal
      } else {
        return { x: refPt.x, y: pt.y }; // vertical
      }
    }

    if (polarEnabled && polarAngle > 0) {
      const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
      const snappedDeg = Math.round(rawDeg / polarAngle) * polarAngle;
      const snappedRad = (snappedDeg * Math.PI) / 180;
      return {
        x: refPt.x + dist * Math.cos(snappedRad),
        y: refPt.y + dist * Math.sin(snappedRad),
      };
    }

    return pt;
  }

  // ─────────────────────────────────────────────
  // Get snapped world position
  // ─────────────────────────────────────────────
  function getSnappedWorld(sx: number, sy: number): Point2D {
    // Use rotation-aware coordinate conversion
    const { wx, wy } = screenToDrawingWorld(sx, sy);
    const cursor = { x: wx, y: wy };
    const { settings } = useDrawingStore.getState().document;
    const activeTool = useToolStore.getState().state.activeTool;

    // Object snap is a placement aid — it tells you where your NEXT click will
    // land. In SELECT a click just selects (nothing snaps), so running snap
    // there only paints a green ENDPOINT square + label on every point you pass
    // over, competing with the real hover highlight. Skip it in SELECT so
    // hovering a point shows a single, clear highlight. (Moving a selection
    // still snaps via endpointSnapDelta, which is independent of this.)
    // Exception: the "snap point to another point" pick mode runs under SELECT
    // and genuinely needs the snap marker to aim the pick.
    const snapAllowed = activeTool !== 'SELECT' || snapPickRef.current !== null;
    if (settings.snapEnabled && snapAllowed) {
      // §19.1 — narrow the feature list with the spatial
      // index before handing it to the snap engine. We pad
      // the query bbox by `snapRadius / zoom` so segments
      // whose bbox just clips the cursor radius still count
      // (snap targets endpoints and midpoints lying inside
      // the radius, which can be on a feature whose bbox
      // overlaps the cursor by less than the radius).
      const layerVisible = useDrawingStore.getState().getVisibleFeatures();
      const indexCache = ensureFeatureIndex(
        layerVisible,
        useDrawingStore.getState().document.features,
        useDrawingStore.getState().document.layers
      );
      // Catch the snap at the SAME cursor radius as the hover highlight
      // (HIT_TOLERANCE_PX) so the green snap glyph and the blue hover glow
      // light up together — the snap no longer engages earlier than the
      // highlight as you move toward a point. (settings.snapRadius still wins
      // if the surveyor set it even tighter.)
      const snapRadiusPx = Math.min(settings.snapRadius, HIT_TOLERANCE_PX);
      const worldRadius = snapRadiusPx / Math.max(0.0001, useViewportStore.getState().zoom);
      const queryBox: LodBoundingBox = {
        minX: cursor.x - worldRadius,
        minY: cursor.y - worldRadius,
        maxX: cursor.x + worldRadius,
        maxY: cursor.y + worldRadius,
      };
      const candidateIds = new Set(indexCache.index.query(queryBox));
      const candidates =
        candidateIds.size > 0 && indexCache.index.count > 0
          ? layerVisible.filter((f) => candidateIds.has(f.id))
          : layerVisible;
      // C17 — the point the in-progress command has already placed. PERPENDICULAR is a foot
      // dropped FROM somewhere; with nothing placed yet there is nothing to be perpendicular to,
      // and the engine skips that branch rather than guessing at the cursor.
      const pending = useToolStore.getState().state.drawingPoints;
      const snap = findSnapPoint(
        cursor,
        candidates,
        snapRadiusPx,
        useViewportStore.getState().zoom,
        settings.snapTypes,
        settings.gridMajorSpacing / settings.gridMinorDivisions,
        pending.length > 0 ? pending[pending.length - 1] : null,
      );
      snapResultRef.current = snap;
      const snapped = snap ? snap.point : cursor;
      return applyConstraints(snapped);
    } else {
      snapResultRef.current = null;
    }
    return applyConstraints(cursor);
  }

  // Endpoint-snap for moves: given a raw (dx,dy) translation of the
  // current selection, if snap is on, nudge the delta so the selection's
  // CLOSEST endpoint lands exactly on a nearby point / line-end of an
  // unselected feature. The whole selection shifts by the same delta, so
  // bearings, lengths, and angles are untouched — it just snaps the end.
  function endpointSnapDelta(dx: number, dy: number): { dx: number; dy: number } {
    const settings = useDrawingStore.getState().document.settings;
    if (!settings.snapEnabled) return { dx, dy };
    const selectedIds = useSelectionStore.getState().selectedIds;
    if (selectedIds.size === 0) return { dx, dy };

    const endpointsOf = (f: Feature): Point2D[] => {
      const g = f.geometry;
      if (g.type === 'POINT' && g.point) return [g.point];
      if (g.type === 'LINE') return [g.start, g.end].filter(Boolean) as Point2D[];
      if ((g.type === 'POLYLINE' || g.type === 'POLYGON') && g.vertices) return g.vertices;
      return [];
    };

    const moving: Point2D[] = [];
    for (const id of selectedIds) {
      const f = useDrawingStore.getState().getFeature(id);
      if (f) for (const p of endpointsOf(f)) moving.push({ x: p.x + dx, y: p.y + dy });
    }
    if (moving.length === 0) return { dx, dy };

    const targets = useDrawingStore.getState().getVisibleFeatures().filter((f) => !selectedIds.has(f.id));
    if (targets.length === 0) return { dx, dy };
    const zoom = Math.max(0.0001, useViewportStore.getState().zoom);
    const worldRadius = settings.snapRadius / zoom;
    const grid = settings.gridMajorSpacing / settings.gridMinorDivisions;

    let best: { dx: number; dy: number; d: number } | null = null;
    for (const mep of moving) {
      const snap = findSnapPoint(mep, targets, settings.snapRadius, zoom, ['ENDPOINT'], grid);
      if (!snap) continue;
      const d = Math.hypot(snap.point.x - mep.x, snap.point.y - mep.y);
      if (d <= worldRadius && (!best || d < best.d)) {
        best = { dx: dx + (snap.point.x - mep.x), dy: dy + (snap.point.y - mep.y), d };
      }
    }
    return best ? { dx: best.dx, dy: best.dy } : { dx, dy };
  }

  // ─────────────────────────────────────────────
  // Grip hit testing
  // ─────────────────────────────────────────────
  function hitTestGrip(sx: number, sy: number): { featureId: string; vertexIndex: number; gripType?: 'SPLINE_FIT' | 'SPLINE_HANDLE' | 'ROTATE' } | null {
    const { selectedIds } = useSelectionStore.getState();
    const gripHitSize = (useDrawingStore.getState().document.settings.gripSize ?? 6) + 2;
    for (const featureId of selectedIds) {
      const feature = useDrawingStore.getState().getFeature(featureId);
      if (!feature) continue;

      // Images get a more forgiving grip target (corners/edges/rotate handle)
      // so they're easy to grab — at least 12px regardless of the grip-size
      // preference.
      const isImage = feature.geometry.type === 'IMAGE';
      const hit = isImage ? Math.max(gripHitSize, 12) : gripHitSize;

      // IMAGE rotation handle takes priority over the resize grips.
      if (feature.geometry.type === 'IMAGE' && feature.geometry.image) {
        const { handle } = imageRotateHandleScreen(feature.geometry.image);
        if (Math.hypot(sx - handle.sx, sy - handle.sy) <= hit + 2) {
          return { featureId, vertexIndex: IMAGE_ROTATE_GRIP, gripType: 'ROTATE' };
        }
      }

      // Specialized grip hit test for SPLINE features
      if (feature.geometry.type === 'SPLINE' && feature.geometry.spline && feature.geometry.spline.controlPoints.length >= 4) {
        const cp = feature.geometry.spline.controlPoints;
        // Test all control points — identify if it's a fit point or handle endpoint
        for (let i = 0; i < cp.length; i++) {
          const { sx: gx, sy: gy } = w2s(cp[i].x, cp[i].y);
          if (Math.abs(sx - gx) <= gripHitSize && Math.abs(sy - gy) <= gripHitSize) {
            const isFitPoint = i % 3 === 0;
            return { featureId, vertexIndex: i, gripType: isFitPoint ? 'SPLINE_FIT' : 'SPLINE_HANDLE' };
          }
        }
        continue;
      }

      const verts = getFeatureVertices(feature);
      for (let i = 0; i < verts.length; i++) {
        const { sx: gx, sy: gy } = w2s(verts[i].x, verts[i].y);
        if (Math.abs(sx - gx) <= hit && Math.abs(sy - gy) <= hit) {
          return { featureId, vertexIndex: i };
        }
      }
    }
    return null;
  }

  // ─────────────────────────────────────────────
  // On-line offset (PERPENDICULAR) tool helpers
  // ─────────────────────────────────────────────

  /**
   * Find the existing line under the cursor and the point locked onto it.
   * Slides along the nearest segment (foot of cursor); if that foot is within
   * a few pixels of a chain vertex, anchors to the vertex instead. Returns the
   * base feature id, the locked point, and the base segment's unit direction.
   */
  function findBaseLineAnchor(
    cursor: Point2D,
  ): { id: string; point: Point2D; dir: Point2D } | null {
    const drawing = useDrawingStore.getState();
    const zoom = useViewportStore.getState().zoom;
    const all = drawing.getVisibleFeatures();
    let best: { id: string; point: Point2D; dir: Point2D } | null = null;
    let bestPx = Infinity;
    for (const f of all) {
      const fg = f.geometry;
      let chain: Point2D[] | null = null;
      let isClosed = false;
      if (fg.type === 'LINE' && fg.start && fg.end) chain = [fg.start, fg.end];
      else if ((fg.type === 'POLYLINE' || fg.type === 'MIXED_GEOMETRY') && fg.vertices && fg.vertices.length >= 2) chain = fg.vertices;
      else if (fg.type === 'POLYGON' && fg.vertices && fg.vertices.length >= 2) { chain = fg.vertices; isClosed = true; }
      if (!chain) continue;
      const segCount = isClosed ? chain.length : chain.length - 1;
      for (let i = 0; i < segCount; i += 1) {
        const a = chain[i];
        const b = chain[(i + 1) % chain.length];
        const dir = perpUnitVector(a, b);
        if (!dir) continue;
        const { point } = closestPointOnSegment(cursor, a, b);
        const dPx = Math.hypot(cursor.x - point.x, cursor.y - point.y) * zoom;
        if (dPx < bestPx && dPx < 14) {
          // Snap to a nearby vertex when the foot lands close to one.
          let anchor = point;
          if (Math.hypot(point.x - a.x, point.y - a.y) * zoom < 8) anchor = a;
          else if (Math.hypot(point.x - b.x, point.y - b.y) * zoom < 8) anchor = b;
          bestPx = dPx;
          best = { id: f.id, point: anchor, dir };
        }
      }
    }
    return best;
  }

  /**
   * Snap a cursor-driven endpoint onto another line when the offset ray meets
   * one near the current endpoint: returns the ray×segment intersection within
   * tolerance (forward along `dir`, nearest to `rawEnd`), else `rawEnd`.
   */
  function snapPerpEndpoint(start: Point2D, dir: Point2D, rawEnd: Point2D): Point2D {
    const drawing = useDrawingStore.getState();
    const zoom = useViewportStore.getState().zoom;
    const baseId = useToolStore.getState().state.perpBaseLineId;
    const far = { x: start.x + dir.x * 1e6, y: start.y + dir.y * 1e6 };
    let best = rawEnd;
    let bestPx = 14;
    for (const f of drawing.getVisibleFeatures()) {
      if (f.id === baseId) continue;
      const fg = f.geometry;
      let chain: Point2D[] | null = null;
      let isClosed = false;
      if (fg.type === 'LINE' && fg.start && fg.end) chain = [fg.start, fg.end];
      else if ((fg.type === 'POLYLINE' || fg.type === 'MIXED_GEOMETRY') && fg.vertices && fg.vertices.length >= 2) chain = fg.vertices;
      else if (fg.type === 'POLYGON' && fg.vertices && fg.vertices.length >= 2) { chain = fg.vertices; isClosed = true; }
      if (!chain) continue;
      const segCount = isClosed ? chain.length : chain.length - 1;
      for (let i = 0; i < segCount; i += 1) {
        const a = chain[i];
        const b = chain[(i + 1) % chain.length];
        const ix = segmentSegmentIntersection(start, far, a, b);
        if (!ix) continue;
        if ((ix.x - start.x) * dir.x + (ix.y - start.y) * dir.y <= 0) continue; // forward only
        const dPx = Math.hypot(ix.x - rawEnd.x, ix.y - rawEnd.y) * zoom;
        if (dPx < bestPx) { bestPx = dPx; best = ix; }
      }
    }
    return best;
  }

  /**
   * Given the locked anchor + the current cursor, compute the offset line's
   * endpoint using the tool's angle/azimuth + numeric length (or the cursor
   * drag). When dragging (no numeric length), the endpoint snaps onto another
   * line it meets. Returns null when the resulting length is effectively zero.
   */
  function computePerpEndpoint(cursor: Point2D): Point2D | null {
    const ts = useToolStore.getState().state;
    const start = ts.perpStartPoint;
    const baseDir = ts.perpBaseDir;
    if (!start || !baseDir) return null;
    const side = perpCursorSide(start, baseDir, cursor);
    const dir = ts.perpUseAzimuth
      ? perpDirectionFromAzimuth(ts.perpAzimuthDeg)
      : perpOffsetDirection(baseDir, ts.perpAngleOffDeg, side);
    if (ts.perpLengthFeet != null && Number.isFinite(ts.perpLengthFeet)) {
      if (Math.abs(ts.perpLengthFeet) < 1e-6) return null;
      return perpOffsetEndpoint(start, dir, ts.perpLengthFeet);
    }
    let length = perpProjectedLength(start, dir, cursor);
    if (length < 0) length = Math.abs(length); // dir already faces the cursor side
    if (length < 1e-6) return null;
    const rawEnd = perpOffsetEndpoint(start, dir, length);
    return snapPerpEndpoint(start, dir, rawEnd);
  }

  /** Commit the offset line from the floating panel (uses the last cursor). */
  function commitPerp() {
    const st = useToolStore.getState().state;
    // C16 — the two silent returns below used to be bare `return`s. "Place (Enter)" on a panel with
    // a blank length and the cursor still sitting on the start point produced a zero-length
    // endpoint, `computePerpEndpoint` returned null, and the panel just sat there. Same failure the
    // OFFSET panel had on Enter: the input was accepted, so there is nothing to retry.
    const refuse = (text: string) => {
      window.dispatchEvent(new CustomEvent('cad:commandOutput', { detail: { text } }));
    };
    if (!st.perpStartPoint) {
      refuse('PERPENDICULAR — click a point on the base line first.');
      return;
    }
    const cursor = st.previewPoint ?? st.perpStartPoint;
    const end = computePerpEndpoint(cursor);
    if (!end) {
      refuse(
        st.perpLengthFeet != null && Number.isFinite(st.perpLengthFeet)
          ? 'PERPENDICULAR — length must be greater than zero.'
          : 'PERPENDICULAR — type a length, or move the cursor off the start point to set one.',
      );
      return;
    }
    finishFeature('LINE', [st.perpStartPoint, end]);
    useToolStore.getState().clearPerp();
    window.dispatchEvent(new CustomEvent('cad:commandOutput', {
      detail: { text: 'PERPENDICULAR — line placed.' },
    }));
  }

  // ─────────────────────────────────────────────
  // Mouse event handlers
  // ─────────────────────────────────────────────
  const handleMouseDown = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      const rect = canvasRef.current!.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      lastMouseRef.current = { x: sx, y: sy };
      mouseDownPosRef.current = { x: sx, y: sy };

      // Defensive: clear a stale image-drag ghost if a prior drag's mouseup
      // was lost (e.g. released off-canvas) before this fresh press.
      if (imageBodyDragRef.current) { imageBodyDragRef.current = null; destroyImageGhost(); }

      // Middle mouse or Space+left → start panning
      if (e.button === 1 || (e.button === 0 && isSpaceDownRef.current)) {
        isPanningRef.current = true;
        isMiddleMouseRef.current = e.button === 1;
        setCursorStyle('grabbing');
        return;
      }

      if (e.button !== 0) return;

      // "Move Page" mode: left-drag repositions the paper sheet. The paper
      // is not affected by drawing rotation, so use plain screen→world.
      if (paperMoveModeRef.current) {
        const { wx, wy } = s2w(sx, sy);
        const { originX, originY } = getPaperDimensions();
        paperDragRef.current = { startWx: wx, startWy: wy, originX, originY };
        setCursorStyle('grabbing');
        return;
      }

      // "Snap point to another point" pick: the click picks the target.
      if (snapPickRef.current) {
        const pick = snapPickRef.current;
        const f = useDrawingStore.getState().getFeature(pick.featureId);
        if (f) {
          // Resolve the target point: snap to a nearby point / endpoint of
          // ANOTHER feature, else use the raw clicked location.
          const settings = useDrawingStore.getState().document.settings;
          const zoom = Math.max(0.0001, useViewportStore.getState().zoom);
          const raw = screenToDrawingWorld(sx, sy);
          const targets = useDrawingStore.getState().getVisibleFeatures().filter((t) => t.id !== pick.featureId);
          const grid = settings.gridMajorSpacing / settings.gridMinorDivisions;
          const snap = findSnapPoint(
            { x: raw.wx, y: raw.wy }, targets,
            Math.max(settings.snapRadius, 20), zoom, ['ENDPOINT'], grid,
          );
          const target = snap ? snap.point : { x: raw.wx, y: raw.wy };

          // Current position of the chosen vertex.
          const g = f.geometry;
          const cur =
            g.type === 'POINT' ? g.point :
            g.type === 'LINE' ? (pick.vertexIndex === 0 ? g.start : g.end) :
            (g.vertices ? g.vertices[pick.vertexIndex] : null);

          if (cur) {
            const before = JSON.parse(JSON.stringify(f));
            // Features to move: the whole multi-selection when more than one
            // element is selected (rigid translate keeps their relative
            // positions), otherwise just the right-clicked feature.
            const groupIds = (pick.selectionIds ?? []).filter((id) => useDrawingStore.getState().getFeature(id));
            const multi = groupIds.length > 1;
            const dx = target.x - cur.x;
            const dy = target.y - cur.y;

            if (multi) {
              // Rigid-translate every selected feature by the same delta so
              // the picked reference point lands on the target and all
              // proportions/relationships are preserved.
              const ops: Parameters<typeof makeBatchEntry>[1] = [];
              for (const id of groupIds) {
                const ff = useDrawingStore.getState().getFeature(id);
                if (!ff) continue;
                const b = JSON.parse(JSON.stringify(ff));
                const moved = transformFeature(ff, (p) => translate(p, dx, dy));
                useDrawingStore.getState().updateFeature(id, { geometry: moved.geometry });
                const a = useDrawingStore.getState().getFeature(id);
                if (a) ops.push({ type: 'MODIFY_FEATURE', data: { id, before: b, after: a } });
              }
              if (ops.length > 0) {
                useUndoStore.getState().pushUndo(makeBatchEntry(`Snap ${ops.length} elements to point`, ops));
              }
              snapPickRef.current = null;
              setSnapPickMode(false);
              setCursorStyle(TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'default');
              return;
            }

            if (pick.moveWhole) {
              // Translate the whole feature so the vertex lands on target.
              const moved = transformFeature(f, (p) => translate(p, dx, dy));
              useDrawingStore.getState().updateFeature(f.id, { geometry: moved.geometry });
            } else {
              // Move just this vertex onto the target.
              const ng = { ...g };
              if (ng.type === 'POINT') ng.point = { ...target };
              else if (ng.type === 'LINE') {
                if (pick.vertexIndex === 0) ng.start = { ...target };
                else ng.end = { ...target };
              } else if (ng.vertices) {
                const verts = [...ng.vertices];
                verts[pick.vertexIndex] = { ...target };
                ng.vertices = verts;
              }
              useDrawingStore.getState().updateFeatureGeometry(f.id, ng);
            }
            const after = useDrawingStore.getState().getFeature(f.id);
            if (after) {
              useUndoStore.getState().pushUndo(makeBatchEntry(
                pick.moveWhole ? 'Snap feature to point' : 'Snap point',
                [{ type: 'MODIFY_FEATURE', data: { id: f.id, before, after } }],
              ));
            }
          }
        }
        snapPickRef.current = null;
        setSnapPickMode(false);
        setCursorStyle(TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'default');
        return;
      }

      const toolState = useToolStore.getState().state;
      const { activeTool } = toolState;

      // Phase 8 §11.7 — Pick-mode box-select. When the
      // LayerTransferDialog is in Pick mode and the user starts
      // dragging on empty canvas, start a box-select; mouseUp adds
      // the captured features to the pick set (not the regular
      // selection). MouseDown on a hit feature is left to the
      // existing click handler at line ~7582 (togglePick on
      // mouseUp), so we only intercept the empty-canvas case here.
      const _pickTx = useTransferStore.getState();
      if (_pickTx.pickModeActive) {
        const _hit = hitTest(sx, sy);
        if (!_hit) {
          useToolStore.getState().setBoxSelect({ x: sx, y: sy }, { x: sx, y: sy }, true);
        }
        return;
      }

      // PAN tool: left-click-drag pans the viewport
      if (activeTool === 'PAN') {
        isPanningRef.current = true;
        setCursorStyle('grabbing');
        return;
      }

      // Block drawing on a HIDDEN or LOCKED active layer — the surveyor has
      // likely forgotten which layer is active and would otherwise draw where
      // they can't see it / on a layer meant to be protected. Warn + hint.
      if (activeTool.startsWith('DRAW_')) {
        const dStore = useDrawingStore.getState();
        const activeLayer = dStore.document.layers[dStore.activeLayerId];
        // S13 — no valid active layer at all. The two guards below are written `if (activeLayer && …)`,
        // so an EMPTY or dangling `activeLayerId` slipped past both, and the geometry was created on
        // `layerId: ''` where `getVisibleFeatures` silently drops it: the line was measured, stored
        // and selectable, and never drawn. "The tool did nothing and said nothing" is the worst
        // failure this editor can present, because the surveyor's only evidence is an empty canvas.
        //
        // It refuses rather than picking a layer for them. Auto-adopting `layerOrder[0]` was the
        // first attempt and it was wrong — that is `SURVEY-INFO`, reserved for the sheet furniture —
        // and more generally, geometry silently landing on a layer nobody chose is the same class of
        // problem as geometry landing nowhere.
        if (!activeLayer) {
          window.dispatchEvent(new CustomEvent('cad:commandOutput', {
            detail: {
              text: dStore.document.layerOrder.some((id) => !isReservedDrawLayer(id))
                ? 'No drawing layer is active. Pick one in the Layers panel — or use "New Layer" — then draw. Nothing was added.'
                : 'This drawing has no layer to draw on. Create one with "New Layer" in the Layers panel first. Nothing was added.',
            },
          }));
          return;
        }
        // Reserved: SURVEY-INFO carries the title block, seal, scale bar, north arrow, notes and
        // certification. Those are paper-fixed overlays toggled as a unit; survey geometry does not
        // belong among them.
        if (isReservedDrawLayer(activeLayer.id)) {
          window.dispatchEvent(new CustomEvent('cad:commandOutput', {
            detail: { text: `"${activeLayer.name}" is reserved for the title block and information panels — you can't draw on it. Pick or create a drawing layer in the Layers panel. Nothing was added.` },
          }));
          return;
        }
        if (activeLayer && activeLayer.visible === false) {
          window.dispatchEvent(new CustomEvent('cad:commandOutput', {
            detail: { text: `Layer "${activeLayer.name}" is hidden — you can't draw on it. Unhide it in the Layers panel, or pick a different (visible) active layer first.` },
          }));
          return;
        }
        if (activeLayer && activeLayer.locked === true) {
          window.dispatchEvent(new CustomEvent('cad:commandOutput', {
            detail: { text: `Layer "${activeLayer.name}" is locked — you can't draw on it. Unlock it in the Layers panel, or pick a different active layer first.` },
          }));
          return;
        }
      }

      // Grab-node rotation: mousedown on the selection rotate node starts a
      // live drag-rotate (mirrors image rotation — drag spins, release
      // commits). Takes priority over the two-click pivot/angle flow.
      if (activeTool === 'ROTATE' && rotateHandleRef.current && !interactiveOpRef.current) {
        const h = rotateHandleRef.current;
        if (Math.hypot(sx - h.sx, sy - h.sy) <= 12) {
          const { wx, wy } = screenToDrawingWorld(sx, sy);
          const startAngle = Math.atan2(wy - h.pivot.y, wx - h.pivot.x);
          const originals = new Map<string, Feature>();
          for (const id of useSelectionStore.getState().selectedIds) {
            const f = useDrawingStore.getState().getFeature(id);
            if (f) originals.set(id, JSON.parse(JSON.stringify(f)));
          }
          if (originals.size > 0) {
            // Clear any half-started two-click pivot so it can't fire a
            // stray rotation after this grab-drag commits.
            if (toolState.rotateCenter) useToolStore.getState().setRotateCenter(null);
            rotateGrabRef.current = { pivot: h.pivot, startAngle, originals };
            // HUD pointer-transparent for the duration of the rotate-handle drag.
            setManipulating(true);
            setCursorStyle('grabbing');
            return;
          }
        }
      }

      // Commit interactive rotate/scale on left-click
      if (interactiveOpRef.current) {
        const op = interactiveOpRef.current;
        const { wx: curWx, wy: curWy } = screenToDrawingWorld(sx, sy);
        const cursorVec = { x: curWx - op.pivot.x, y: curWy - op.pivot.y };
        const ops: { type: 'MODIFY_FEATURE'; data: { id: string; before: Feature; after: Feature } }[] = [];

        if (op.type === 'ROTATE') {
          const currentAngle = Math.atan2(cursorVec.y, cursorVec.x);
          const deltaAngle = currentAngle - op.baseAngle;
          for (const [id, orig] of op.originals) {
            const after = useDrawingStore.getState().getFeature(id);
            if (after) ops.push({ type: 'MODIFY_FEATURE', data: { id, before: orig, after } });
          }
          if (ops.length > 0) {
            const deg = ((deltaAngle * 180) / Math.PI).toFixed(1);
            useUndoStore.getState().pushUndo(makeBatchEntry(`Rotate ${deg}°`, ops));
          }
        } else {
          const curDist = Math.hypot(cursorVec.x, cursorVec.y);
          const factor = op.baseDist > 0 ? curDist / op.baseDist : 1;
          for (const [id, orig] of op.originals) {
            const after = useDrawingStore.getState().getFeature(id);
            if (after) ops.push({ type: 'MODIFY_FEATURE', data: { id, before: orig, after } });
          }
          if (ops.length > 0) {
            useUndoStore.getState().pushUndo(makeBatchEntry(`Scale ×${factor.toFixed(3)}`, ops));
          }
        }
        interactiveOpRef.current = null;
        setInteractivePanel(null);
        setCursorStyle(TOOL_CURSORS[activeTool] ?? 'default');
        return;
      }

      const worldPt = getSnappedWorld(sx, sy);

      // ── Title-block overlay element drag (SELECT mode) ──────────────
      if (activeTool === 'SELECT') {
        // Slice 228 — corner-drag resize on cert + notes wins over the
        // regular move pipeline so a click in the BR corner pulls the
        // edge instead of dragging the block.
        const resizeHit = hitTestTBResizeCorner(sx, sy);
        if (resizeHit) {
          const tpl = useTemplateStore.getState().activeTemplate;
          const startWidthIn = resizeHit === 'certification'
            ? (tpl.certification?.width ?? 3.5)
            : (tpl.standardNotes?.width ?? 3.5);
          tbResizeRef.current = {
            element: resizeHit,
            startSX: sx,
            startWidthIn,
            liveWidthIn: startWidthIn,
          };
          setCursorStyle('nwse-resize');
          return;
        }
        // Slice 227 — Cert + Notes now flow through the same drag
        // pipeline as the title-block family. The pointer-move math
        // and origin lookup branch on `element` to handle the TL-y
        // convention they use vs. the TB family's BL-y.
        const tbHit = hitTestTBElement(sx, sy);
        if (tbHit) {
          const doc        = useDrawingStore.getState().document;
          const tb         = doc.settings.titleBlock;
          const { zoom }   = useViewportStore.getState();
          const ds         = doc.settings.drawingScale ?? 50;
          const inchToPx   = zoom * ds;
          let [pw, ph] = PAPER_SIZE_MAP[doc.settings.paperSize ?? 'TABLOID'] ?? [11, 17];
          if (doc.settings.paperOrientation === 'LANDSCAPE') [pw, ph] = [ph, pw];
          const tl = w2s(0, ph * ds);
          const br = w2s(pw * ds, 0);
          const margin = 0.1 * inchToPx;

          // Compute current paper-inch BL position of the element
          let origPosX = 0;
          let origPosY = 0;
          if (tbHit === 'northArrow') {
            const northArrowSizeIn  = tb?.northArrowSizeIn ?? 1.5;
            const naScaleD          = Math.max(TB_ELEM_SCALE_MIN, Math.min(TB_ELEM_SCALE_MAX, tb?.northArrowScale ?? 1.0));
            const naRadiusPxD       = northArrowSizeIn * inchToPx * 0.44 * naScaleD;
            const naTotalHD         = naRadiusPxD * 2.78; // NA_ELEM_TOTAL_H equivalent
            const naElemWD          = naRadiusPxD * 2.0;
            if (tb?.northArrowPos) {
              origPosX = tb.northArrowPos.x;
              origPosY = tb.northArrowPos.y;
            } else {
              origPosX = (br.sx - margin - naElemWD - tl.sx) / inchToPx;
              origPosY = (br.sy - (tl.sy + margin + naTotalHD)) / inchToPx;
            }
          } else if (tbHit === 'titleBlock') {
            const tbWInD = Math.min(5.5, pw * 0.47);
            const tbHInD = Math.min(2.2, tbWInD * 0.42);
            const tbWD   = tbWInD * inchToPx;
            const tbHD   = tbHInD * inchToPx;
            if (tb?.titleBlockPos) {
              origPosX = tb.titleBlockPos.x;
              origPosY = tb.titleBlockPos.y;
            } else {
              origPosX = (br.sx - margin - tbWD - tl.sx) / inchToPx;
              origPosY = margin / inchToPx;
            }
          } else if (tbHit === 'scaleBar') {
            if (tb?.scaleBarPos) {
              origPosX = tb.scaleBarPos.x;
              origPosY = tb.scaleBarPos.y;
            } else {
              // Read from last-rendered bounds to match the actual rendered position
              // (origPosX/Y remain 0,0 if bounds haven't been drawn yet, which is safe)
              const b = tbBoundsRef.current.scaleBar;
              if (b) {
                origPosX = (b.screenX - tl.sx) / inchToPx;
                origPosY = (br.sy - b.screenY - b.h) / inchToPx;
              }
            }
          } else if (tbHit === 'signatureBlock') {
            // Prefer the exact paper-inch BL position the block was last drawn
            // at (correct under any scale/rotation); fall back to the stored
            // override, then the rotated AABB.
            const stored = tbSigPaperPosRef.current;
            if (stored) {
              origPosX = stored.x;
              origPosY = stored.y;
            } else if (tb?.signatureBlockPos) {
              origPosX = tb.signatureBlockPos.x;
              origPosY = tb.signatureBlockPos.y;
            } else {
              const b = tbBoundsRef.current.signatureBlock;
              if (b) {
                origPosX = (b.screenX - tl.sx) / inchToPx;
                origPosY = (br.sy - b.screenY - b.h) / inchToPx;
              }
            }
          } else if (tbHit === 'officialSealLabel') {
            if (tb?.officialSealLabelPos) {
              origPosX = tb.officialSealLabelPos.x;
              origPosY = tb.officialSealLabelPos.y;
            } else {
              // officialSeal is center-anchored horizontally; center = b.screenX + b.w/2
              const b = tbBoundsRef.current.officialSealLabel;
              if (b) {
                origPosX = (b.screenX + b.w / 2 - tl.sx) / inchToPx;
                origPosY = (br.sy - (b.screenY + 4)) / inchToPx;
              }
            }
          } else if (tbHit === 'certification') {
            // Slice 227 — cert position is paper-inch from TOP-LEFT
            // (positive y = down), unlike the TB family.
            const tpl = useTemplateStore.getState().activeTemplate;
            const stored = tpl.certification?.position;
            if (stored) {
              origPosX = stored.x;
              origPosY = stored.y;
            } else {
              // Default render placement: top-right, above the title block.
              origPosX = Math.max(0.5, pw - 4);
              origPosY = 0.5;
            }
          } else if (tbHit === 'notes') {
            // Slice 227 — notes position is paper-inch from TOP-LEFT.
            const tpl = useTemplateStore.getState().activeTemplate;
            const stored = tpl.standardNotes?.position;
            if (stored) {
              origPosX = stored.x;
              origPosY = stored.y;
            } else {
              // Default render placement: left margin, below legend.
              origPosX = 0.5;
              origPosY = 4.5;
            }
          }

          tbDragRef.current = {
            element: tbHit, startSX: sx, startSY: sy,
            origPosX, origPosY, livePosX: origPosX, livePosY: origPosY,
          };
          // Mark this TB element as "selected" so LayerPanel keeps SURVEY-INFO highlighted
          useSelectionStore.getState().setSelectedTBElem(tbHit);
          setCursorStyle('grabbing');
          return;
        }
      }
      // Clicking outside all TB elements clears TB selection
      useSelectionStore.getState().setSelectedTBElem(null);

      // Check grip first (when SELECT tool active and something selected)
      if (activeTool === 'SELECT' && useSelectionStore.getState().selectedIds.size > 0) {
        const grip = hitTestGrip(sx, sy);
        if (grip) {
          const gType = grip.gripType === 'SPLINE_FIT' ? 'SPLINE_FIT'
            : grip.gripType === 'SPLINE_HANDLE' ? 'SPLINE_HANDLE'
            : grip.gripType === 'ROTATE' ? 'ROTATE'
            : 'VERTEX';
          gripDragRef.current = { featureId: grip.featureId, vertexIndex: grip.vertexIndex, type: gType };
          // Tell the floating rotation HUD to go pointer-transparent so the
          // surveyor can drag a grip / spin the handle straight through it
          // without the box swallowing the gesture.
          setManipulating(true);
          const startFeat = useDrawingStore.getState().getFeature(grip.featureId) ?? null;
          gripStartRef.current = startFeat;
          // Begin an image-rotation session so the handle follows the cursor.
          if (gType === 'ROTATE' && startFeat?.geometry.image) {
            const img = startFeat.geometry.image;
            const center = imageCenter(img);
            const world = screenToDrawingWorld(sx, sy);
            imageRotateRef.current = {
              featureId: grip.featureId,
              center,
              startRotation: img.rotation,
              refAngle: Math.atan2(world.wy - center.y, world.wx - center.x),
              viaTool: false,
              before: startFeat,
            };
          }
          return;
        }
      }

      // Phase 8 §11.7 — Pick mode intercept. When the
      // LayerTransferDialog is in Pick mode, canvas clicks
      // toggle features in / out of the dialog's source set
      // instead of going to the active tool. Alt-click also
      // removes (matches the spec's deselect paths).
      const tx = useTransferStore.getState();
      if (tx.pickModeActive) {
        const hit = hitTest(sx, sy);
        if (!hit) return;
        if (e.altKey) {
          tx.removePick(hit);
        } else {
          tx.togglePick(hit);
        }
        // Don't fall through to the active tool — Pick mode
        // owns the click while it's on.
        return;
      }

      // Phase 8 §11.6 Slice 1 / 5 / 6 — Intersect Tool picking.
      // When the IntersectDialog has a slot selecting, swallow
      // the click and dispatch the hit feature + world-space
      // click point back via cad:intersectPicked. The click
      // point lets the dialog resolve POLYLINE/POLYGON picks
      // to a specific (featureId, segmentIndex) — Slice 5. For
      // RAY origin picks (Slice 6) the dialog needs the click
      // point even when no feature was hit, so we always emit
      // the event when picking is active.
      if (intersectPickingRef.current) {
        const hit = hitTest(sx, sy);
        const snap = snapResultRef.current;
        // Prefer the snap point so vertex/endpoint picks are
        // exact; fall back to raw click coords otherwise.
        const point = snap
          ? { x: snap.point.x, y: snap.point.y }
          : (() => {
              const { wx, wy } = screenToDrawingWorld(sx, sy);
              return { x: wx, y: wy };
            })();
        window.dispatchEvent(new CustomEvent('cad:intersectPicked', {
          detail: { featureId: hit ?? '', point },
        }));
        return;
      }

      switch (activeTool) {
        case 'SELECT': {
          // Inverse dismiss-on-click: after a two-point inverse the tool drops
          // back to SELECT and the orange leg + Properties readout stay pinned.
          // The next left-click in SELECT (selecting a feature, or clicking
          // empty space) clears them — they persist only until you act again.
          // Pan (middle / space-drag) and right-click returned early above, so
          // looking around doesn't dismiss it; and the completing inverse click
          // runs under the INVERSE tool, so it never reaches here.
          if (useInverseStore.getState().measurement) useInverseStore.getState().clear();
          // We've confirmed no TB element was hit (those return early above), so clear TB selection
          useSelectionStore.getState().setSelectedTBElem(null);
          // Ctrl/Cmd (or Shift) make a click additive: toggle the hit
          // feature into/out of the current multi-selection instead of
          // replacing it. Ctrl is the common surveyor habit for picking
          // several points one-by-one.
          const additive = e.shiftKey || e.ctrlKey || e.metaKey;
          // Slice 230 — AREA_LABEL annotations sit on the same labelLayer
          // as bearing/distance labels. Check those first so the surveyor
          // can grab a placed area label and drag it to a better spot
          // without hitting the underlying polygon's edge.
          const areaLabelHit = hitTestAreaLabel(sx, sy);
          if (areaLabelHit) {
            const ann = useAnnotationStore.getState().annotations[areaLabelHit.annotationId] as AreaAnnotation | undefined;
            if (ann && ann.type === 'AREA_LABEL') {
              const { wx, wy } = screenToDrawingWorld(sx, sy);
              areaLabelDragRef.current = {
                annotationId: ann.id,
                startWorld: { x: wx, y: wy },
                startPosition: { x: ann.position.x, y: ann.position.y },
              };
              setCursorStyle('grabbing');
              return;
            }
          }
          // Check label hit first — labels are on top of features visually
          const labelHit = hitTestLabel(sx, sy);
          if (labelHit) {
            if (labelHit.isTextFeature) {
              // TEXT feature — select it and start drag-to-move
              const textFeature = useDrawingStore.getState().getFeature(labelHit.featureId);
              if (textFeature) {
                useSelectionStore.getState().select(labelHit.featureId, additive ? 'TOGGLE' : 'REPLACE');
                const startWorld = screenToDrawingWorld(sx, sy);
                const originals = new Map<string, Feature>();
                originals.set(labelHit.featureId, JSON.parse(JSON.stringify(textFeature)));
                dragFeatureRef.current = {
                  featureIds: [labelHit.featureId],
                  startWorld: { x: startWorld.wx, y: startWorld.wy },
                  originals,
                };
                setCursorStyle('grabbing');
                return;
              }
            } else {
              // Regular feature text label — drag offset
              const feature = useDrawingStore.getState().getFeature(labelHit.featureId);
              const label = feature?.textLabels?.find((l) => l.id === labelHit.labelId);
              if (feature && label) {
                const { wx, wy } = screenToDrawingWorld(sx, sy);
                // §14 — group point name / code / description /
                // elevation / coordinates labels so dragging one moves
                // the whole stack together (unless set to INDEPENDENT).
                // cad-ux-cleanup-pass Slice 9 — POINT_CODE and
                // POINT_COORDINATES were missing from this list, so
                // dragging the name left the code / coordinates row
                // behind (the user-reported "code/desc doesn't move
                // with the name"). Add them.
                const POINT_LABEL_KINDS = [
                  'POINT_NAME',
                  'POINT_CODE',
                  'POINT_DESCRIPTION',
                  'POINT_ELEVATION',
                  'POINT_COORDINATES',
                ];
                const grouping = useDrawingStore.getState().document.settings.pointLabelGrouping ?? 'GROUPED';
                let siblings: { labelId: string; startOffset: Point2D }[] | undefined;
                if (grouping === 'GROUPED' && POINT_LABEL_KINDS.includes(label.kind)) {
                  siblings = (feature.textLabels ?? [])
                    .filter((l) => l.id !== label.id && POINT_LABEL_KINDS.includes(l.kind))
                    .map((l) => ({ labelId: l.id, startOffset: { ...l.offset } }));
                }
                labelDragRef.current = {
                  featureId: labelHit.featureId,
                  labelId: labelHit.labelId,
                  startWorld: { x: wx, y: wy },
                  startOffset: { ...label.offset },
                  siblings,
                };
                setCursorStyle('grabbing');
                return;
              }
            }
          }

          const hit = hitTest(sx, sy);
          if (hit) {
            // ── Image body-drag ──────────────────────────────────────────
            // Grabbing an image's interior (no resize grip was hit above)
            // starts a move with a translucent ghost that follows the cursor.
            // Only IMAGES are body-draggable — survey geometry stays
            // click-to-select (use the Move tool) so real coordinates can't be
            // nudged by accident. A press that never passes the drag threshold
            // is treated as a plain select on mouseup.
            const bodyFeat = useDrawingStore.getState().getFeature(hit);
            if (
              bodyFeat?.geometry.type === 'IMAGE' &&
              !useDrawingStore.getState().document.layers[bodyFeat.layerId]?.locked
            ) {
              useSelectionStore.getState().select(hit, additive ? 'TOGGLE' : 'REPLACE');
              const bw = screenToDrawingWorld(sx, sy);
              imageBodyDragRef.current = {
                featureId: hit,
                startWorld: { x: bw.wx, y: bw.wy },
                original: bodyFeat,
                moved: false,
              };
              // HUD goes pointer-transparent so dragging the image to a new
              // position works even when the cursor crosses the rotation box.
              setManipulating(true);
              clickHitFeatureRef.current = true;
              setCursorStyle('grabbing');
              useToolStore.getState().setBoxSelect(null, null, false);
              return;
            }
            clickHitFeatureRef.current = true;
            const hitFeature = useDrawingStore.getState().getFeature(hit);
            const polylineGid = hitFeature?.properties?.polylineGroupId as string | undefined;
            const featureGid  = hitFeature?.featureGroupId ?? undefined;
            const groupMode = useDrawingStore.getState().document.settings.groupSelectMode ?? 'GROUP_FIRST';
            let featureIds: string[];

            if (polylineGid && !additive) {
              if (groupMode === 'GROUP_FIRST') {
                // GROUP_FIRST: first click selects entire group.
                // If the group is already selected, clicking a specific segment
                // narrows selection to just that segment (drill-down behavior).
                const groupIds = getPolylineGroupIds(polylineGid);
                const allGroupSelected = groupIds.every((id) => useSelectionStore.getState().selectedIds.has(id));
                if (allGroupSelected) {
                  // Already selected whole group — drill down to individual segment
                  useSelectionStore.getState().select(hit, 'REPLACE');
                  featureIds = [hit];
                } else {
                  // Select entire group
                  featureIds = groupIds;
                  useSelectionStore.getState().selectMultiple(featureIds, 'REPLACE');
                }
              } else {
                // ELEMENT_FIRST: first click selects individual segment only.
                // User can right-click > "Select Group" to get the whole group.
                const mode = additive ? 'TOGGLE' : 'REPLACE';
                useSelectionStore.getState().select(hit, mode);
                featureIds = [hit];
              }
            } else if (featureGid && !additive && groupMode === 'GROUP_FIRST') {
              // Feature group (named group): same GROUP_FIRST drill-down behavior.
              const group = useDrawingStore.getState().getFeatureGroup(featureGid);
              const groupMemberIds = group?.featureIds ?? [];
              const allGroupSelected = groupMemberIds.length > 0 &&
                groupMemberIds.every((id) => useSelectionStore.getState().selectedIds.has(id));
              if (allGroupSelected) {
                useSelectionStore.getState().select(hit, 'REPLACE');
                featureIds = [hit];
              } else {
                featureIds = groupMemberIds.filter((id) => !!useDrawingStore.getState().getFeature(id));
                useSelectionStore.getState().selectMultiple(featureIds, 'REPLACE');
              }
            } else {
              const mode = additive ? 'TOGGLE' : 'REPLACE';
              useSelectionStore.getState().select(hit, mode);
              featureIds = [hit];
            }

            // Click-drag NEVER moves geometry — it only selects. To move,
            // select then use the Move tool (M). This prevents accidental
            // nudges to real survey coordinates. (Point names / codes /
            // descriptions are LABELS, handled above, and stay draggable;
            // moving a point with the Move tool carries its labels along.)
            setCursorStyle('pointer');
            useToolStore.getState().setBoxSelect(null, null, false);
          } else {
            clickHitFeatureRef.current = false;
            // Empty canvas → start a box-select (the CAD-standard expectation
            // the command hint advertises). Shift/Ctrl at mouseup adds to the
            // selection; a click with no drag deselects (handled in the
            // box-select mouseup). Panning is on Space+drag or middle-mouse.
            useToolStore.getState().setBoxSelect({ x: sx, y: sy }, { x: sx, y: sy }, true);
          }
          break;
        }

        case 'DRAW_POINT': {
          placePointAt(worldPt);
          break;
        }

        case 'DRAW_FREEHAND': {
          // Slice W11 — pointer-down arms the freehand drag. We
          // capture the first point through the standard
          // drawingPoints store so the existing render loop
          // shows a live preview without a separate path. The
          // ref keeps mouseMove / mouseUp's branches cheap to
          // check on every event.
          freehandActiveRef.current = true;
          useToolStore.getState().clearDrawingPoints();
          useToolStore.getState().addDrawingPoint(worldPt);
          break;
        }

        case 'DRAW_LINE': {
          if (toolState.drawingPoints.length === 0) {
            useToolStore.getState().addDrawingPoint(worldPt);
          } else {
            // Pass both points directly to avoid stale-snapshot issues —
            // addDrawingPoint updates the Zustand store, but the React
            // snapshot (useToolStore.getState().state) won't reflect it until re-render.
            const linePoints = [toolState.drawingPoints[0], worldPt];
            finishFeature('LINE', linePoints);
          }
          break;
        }

        case 'DRAW_POLYLINE': {
          const prevPoints = toolState.drawingPoints;
          if (prevPoints.length === 0) {
            // First click: start a new polyline group
            polylineGroupIdRef.current = generateId();
            polylineSegmentIdsRef.current = [];
            useToolStore.getState().addDrawingPoint(worldPt);
          } else {
            const lastPt = prevPoints[prevPoints.length - 1];
            const dist = Math.hypot(worldPt.x - lastPt.x, worldPt.y - lastPt.y);
            // Only create a segment if the new point is meaningfully different
            if (dist > MIN_SEGMENT_LENGTH_BASE / useViewportStore.getState().zoom) {
              const segment = createPolylineSegment(lastPt, worldPt, polylineGroupIdRef.current!);
              useDrawingStore.getState().addFeature(withAutoLabels(segment));
              useUndoStore.getState().pushUndo(makeAddFeatureEntry(segment));
              lastPolylineSegmentIdRef.current = segment.id;
              polylineSegmentIdsRef.current.push(segment.id);
              useToolStore.getState().addDrawingPoint(worldPt);
            }
          }
          break;
        }

        case 'DRAW_POLYGON': {
          useToolStore.getState().addDrawingPoint(worldPt);
          break;
        }

        case 'DRAW_RECTANGLE': {
          if (toolState.drawingPoints.length === 0) {
            useToolStore.getState().addDrawingPoint(worldPt);
          } else {
            const p1 = toolState.drawingPoints[0];
            const p2 = worldPt;
            // Require both dimensions to be non-trivial (reuse the polyline min-length constant
            // as a sensible minimum world-space dimension for any drawn shape)
            if (Math.abs(p2.x - p1.x) < MIN_SEGMENT_LENGTH_BASE || Math.abs(p2.y - p1.y) < MIN_SEGMENT_LENGTH_BASE) {
              useToolStore.getState().clearDrawingPoints();
              break;
            }
            const vertices: Point2D[] = [
              { x: p1.x, y: p1.y },
              { x: p2.x, y: p1.y },
              { x: p2.x, y: p2.y },
              { x: p1.x, y: p2.y },
            ];
            const feature: Feature = {
              id: generateId(),
              type: 'POLYGON',
              geometry: { type: 'POLYGON', vertices },
              layerId: useDrawingStore.getState().activeLayerId,
              style: { ...DEFAULT_FEATURE_STYLE, ...useDrawingStore.getState().getActiveLayerStyle() },
              properties: { shapeType: 'RECTANGLE' },
            };
            useDrawingStore.getState().addFeature(withAutoLabels(feature));
            useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
            useToolStore.getState().clearDrawingPoints();
          }
          break;
        }

        case 'DRAW_REGULAR_POLYGON': {
          if (toolState.drawingPoints.length === 0) {
            useToolStore.getState().addDrawingPoint(worldPt); // center
          } else {
            const center = toolState.drawingPoints[0];
            const radius = Math.hypot(worldPt.x - center.x, worldPt.y - center.y);
            if (radius < MIN_SEGMENT_LENGTH_BASE) { useToolStore.getState().clearDrawingPoints(); break; }
            const startAngle = Math.atan2(worldPt.y - center.y, worldPt.x - center.x);
            const sides = useToolStore.getState().state.regularPolygonSides;
            const vertices: Point2D[] = Array.from({ length: sides }, (_, i) => {
              const angle = startAngle + (2 * Math.PI * i) / sides;
              return { x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) };
            });
            const feature: Feature = {
              id: generateId(),
              type: 'POLYGON',
              geometry: { type: 'POLYGON', vertices },
              layerId: useDrawingStore.getState().activeLayerId,
              style: { ...DEFAULT_FEATURE_STYLE, ...useDrawingStore.getState().getActiveLayerStyle() },
              properties: { shapeType: 'REGULAR_POLYGON', sides: sides.toString() },
            };
            useDrawingStore.getState().addFeature(withAutoLabels(feature));
            useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
            useToolStore.getState().clearDrawingPoints();
          }
          break;
        }

        case 'DRAW_CIRCLE': {
          if (toolState.drawingPoints.length === 0) {
            useToolStore.getState().addDrawingPoint(worldPt); // center
          } else {
            const center = toolState.drawingPoints[0];
            const radius = Math.hypot(worldPt.x - center.x, worldPt.y - center.y);
            if (radius < MIN_SEGMENT_LENGTH_BASE) { useToolStore.getState().clearDrawingPoints(); break; }
            // True circle: store parametric data, no polygon vertices
            const feature: Feature = {
              id: generateId(),
              type: 'CIRCLE',
              geometry: {
                type: 'CIRCLE',
                circle: { center: { ...center }, radius },
              },
              layerId: useDrawingStore.getState().activeLayerId,
              style: { ...DEFAULT_FEATURE_STYLE, ...useDrawingStore.getState().getActiveLayerStyle() },
              properties: { shapeType: 'CIRCLE' },
            };
            useDrawingStore.getState().addFeature(withAutoLabels(feature));
            useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
            useToolStore.getState().clearDrawingPoints();
          }
          break;
        }

        case 'DRAW_CIRCLE_EDGE': {
          // Edge/diameter mode: first click sets a point on the circle edge,
          // second click sets the diametrically opposite point.
          if (toolState.drawingPoints.length === 0) {
            useToolStore.getState().addDrawingPoint(worldPt); // first edge point
          } else {
            const p1 = toolState.drawingPoints[0];
            const diameter = Math.hypot(worldPt.x - p1.x, worldPt.y - p1.y);
            const radius = diameter / 2;
            if (radius < MIN_SEGMENT_LENGTH_BASE) { useToolStore.getState().clearDrawingPoints(); break; }
            const center = { x: (p1.x + worldPt.x) / 2, y: (p1.y + worldPt.y) / 2 };
            // True circle: store parametric data, no polygon vertices
            const feature: Feature = {
              id: generateId(),
              type: 'CIRCLE',
              geometry: {
                type: 'CIRCLE',
                circle: { center, radius },
              },
              layerId: useDrawingStore.getState().activeLayerId,
              style: { ...DEFAULT_FEATURE_STYLE, ...useDrawingStore.getState().getActiveLayerStyle() },
              properties: { shapeType: 'CIRCLE' },
            };
            useDrawingStore.getState().addFeature(withAutoLabels(feature));
            useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
            useToolStore.getState().clearDrawingPoints();
          }
          break;
        }

        case 'DRAW_ELLIPSE': {
          // Center mode: first click sets the center, second click sets the corner of the bounding box.
          if (toolState.drawingPoints.length === 0) {
            useToolStore.getState().addDrawingPoint(worldPt); // center
          } else {
            const center = toolState.drawingPoints[0];
            const radiusX = Math.abs(worldPt.x - center.x);
            const radiusY = Math.abs(worldPt.y - center.y);
            if (radiusX < MIN_SEGMENT_LENGTH_BASE || radiusY < MIN_SEGMENT_LENGTH_BASE) {
              useToolStore.getState().clearDrawingPoints(); break;
            }
            // True ellipse: store parametric data, no polygon vertices
            const feature: Feature = {
              id: generateId(),
              type: 'ELLIPSE',
              geometry: {
                type: 'ELLIPSE',
                ellipse: { center: { ...center }, radiusX, radiusY, rotation: 0 },
              },
              layerId: useDrawingStore.getState().activeLayerId,
              style: { ...DEFAULT_FEATURE_STYLE, ...useDrawingStore.getState().getActiveLayerStyle() },
              properties: { shapeType: 'ELLIPSE' },
            };
            useDrawingStore.getState().addFeature(withAutoLabels(feature));
            useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
            useToolStore.getState().clearDrawingPoints();
          }
          break;
        }

        case 'DRAW_ELLIPSE_EDGE': {
          // Edge mode: first click sets one corner of the bounding box,
          // second click sets the diametrically opposite corner.
          if (toolState.drawingPoints.length === 0) {
            useToolStore.getState().addDrawingPoint(worldPt); // first corner
          } else {
            const p1 = toolState.drawingPoints[0];
            const radiusX = Math.abs(worldPt.x - p1.x) / 2;
            const radiusY = Math.abs(worldPt.y - p1.y) / 2;
            if (radiusX < MIN_SEGMENT_LENGTH_BASE || radiusY < MIN_SEGMENT_LENGTH_BASE) {
              useToolStore.getState().clearDrawingPoints(); break;
            }
            const center = { x: (p1.x + worldPt.x) / 2, y: (p1.y + worldPt.y) / 2 };
            // True ellipse: store parametric data, no polygon vertices
            const feature: Feature = {
              id: generateId(),
              type: 'ELLIPSE',
              geometry: {
                type: 'ELLIPSE',
                ellipse: { center, radiusX, radiusY, rotation: 0 },
              },
              layerId: useDrawingStore.getState().activeLayerId,
              style: { ...DEFAULT_FEATURE_STYLE, ...useDrawingStore.getState().getActiveLayerStyle() },
              properties: { shapeType: 'ELLIPSE' },
            };
            useDrawingStore.getState().addFeature(withAutoLabels(feature));
            useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
            useToolStore.getState().clearDrawingPoints();
          }
          break;
        }

        case 'DRAW_CURVED_LINE':
        case 'DRAW_SPLINE_FIT': {
          // Curved line / Spline fit-point tool: each click adds a fit point.
          // On finish, the fit points are converted to cubic bezier control points.
          const splinePts = useToolStore.getState().state.drawingPoints;
          // Closing the loop: clicking on (or snapping back to) the first
          // fit point finishes the spline as a CLOSED curve, so it transitions
          // smoothly through the start point instead of stopping abruptly.
          if (splinePts.length >= 3) {
            const first = splinePts[0];
            const splineZoom = Math.max(useViewportStore.getState().zoom, 1e-6);
            const closeWorld = 12 / splineZoom; // ~12 px grab radius
            if (Math.hypot(worldPt.x - first.x, worldPt.y - first.y) <= closeWorld) {
              finishFitSpline(splinePts, true);
              useToolStore.getState().clearDrawingPoints();
              break;
            }
          }
          useToolStore.getState().addDrawingPoint(worldPt);
          break;
        }

        case 'DRAW_SPLINE_CONTROL': {
          // Control-point spline: each click adds a raw control point.
          // Points are used directly as cubic bezier control points (groups of 4).
          useToolStore.getState().addDrawingPoint(worldPt);
          break;
        }

        case 'DRAW_TEXT': {
          // Show inline text input at click position
          setTextInputState({ sx, sy, wx: worldPt.x, wy: worldPt.y });
          break;
        }

        case 'DRAW_IMAGE': {
          // Open image insert dialog at the clicked world position
          setImageInsertState({ wx: worldPt.x, wy: worldPt.y });
          break;
        }

        case 'DRAW_ARC': {
          // 3-point arc: click start point, mid-arc point, end point
          if (toolState.drawingPoints.length < 2) {
            useToolStore.getState().addDrawingPoint(worldPt);
          } else {
            const p1 = toolState.drawingPoints[0];
            const p2 = toolState.drawingPoints[1];
            const p3 = worldPt;
            const arcGeom = arcFrom3Points(p1, p2, p3);
            if (arcGeom && arcGeom.radius > MIN_SEGMENT_LENGTH_BASE) {
              const { activeLayerId, getActiveLayerStyle } = useDrawingStore.getState();
              const layerStyle = getActiveLayerStyle();
              const feature: Feature = {
                id: generateId(),
                type: 'ARC',
                geometry: { type: 'ARC', arc: arcGeom },
                layerId: activeLayerId,
                style: { ...DEFAULT_FEATURE_STYLE, ...layerStyle },
                properties: {},
              };
              useDrawingStore.getState().addFeature(withAutoLabels(feature));
              useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
            }
            useToolStore.getState().clearDrawingPoints();
          }
          break;
        }

        case 'ERASE': {
          const hit = hitTest(sx, sy);
          if (hit) {
            const feature = useDrawingStore.getState().getFeature(hit);
            if (feature) {
              useDrawingStore.getState().removeFeature(hit);
              useSelectionStore.getState().deselectAll();
              useUndoStore.getState().pushUndo(makeRemoveFeatureEntry(feature));
            }
          }
          break;
        }

        case 'MOVE': {
          // If nothing selected, auto-select the clicked element first
          if (useSelectionStore.getState().selectedIds.size === 0) {
            const hit = hitTest(sx, sy);
            if (hit) useSelectionStore.getState().select(hit, 'REPLACE');
            break;
          }
          if (!toolState.basePoint) {
            useToolStore.getState().setBasePoint(worldPt);
          } else {
            const rawDx = worldPt.x - toolState.basePoint.x;
            const rawDy = worldPt.y - toolState.basePoint.y;
            // Snap the selection's nearest endpoint onto a point/line-end.
            const { dx, dy } = endpointSnapDelta(rawDx, rawDy);
            const selectedIds = Array.from(useSelectionStore.getState().selectedIds);
            if (selectedIds.length === 0) break;
            const ops = selectedIds.flatMap((id) => {
              const f = useDrawingStore.getState().getFeature(id);
              if (!f) {
                cadLog.warn('CanvasViewport', `MOVE: feature "${id}" not found — skipped`);
                return [];
              }
              const newF = transformFeature(f, (p) => translate(p, dx, dy));
              useDrawingStore.getState().updateFeature(id, { geometry: newF.geometry });
              return [{ type: 'MODIFY_FEATURE' as const, data: { id, before: f, after: newF } }];
            });
            if (ops.length > 0) useUndoStore.getState().pushUndo(makeBatchEntry('Move', ops));
            // MOVE is one-shot (no copy option): release to SELECT after the move.
            applyToolEnd('MOVE', {
              copyMode: toolState.copyMode,
              repeat: () => useToolStore.getState().resetToolState(),
            });
          }
          break;
        }

        case 'COPY': {
          // If nothing selected, auto-select the clicked element first
          if (useSelectionStore.getState().selectedIds.size === 0) {
            const hit = hitTest(sx, sy);
            if (hit) useSelectionStore.getState().select(hit, 'REPLACE');
            break;
          }
          if (!toolState.basePoint) {
            useToolStore.getState().setBasePoint(worldPt);
          } else {
            const dx = worldPt.x - toolState.basePoint.x;
            const dy = worldPt.y - toolState.basePoint.y;
            const selectedIds = Array.from(useSelectionStore.getState().selectedIds);
            if (selectedIds.length === 0) break;
            const newFeatures: Feature[] = [];
            for (const id of selectedIds) {
              const f = useDrawingStore.getState().getFeature(id);
              if (!f) {
                cadLog.warn('CanvasViewport', `COPY: feature "${id}" not found — skipped`);
                continue;
              }
              const newF = transformFeature(f, (p) => translate(p, dx, dy));
              newF.id = generateId();
              newFeatures.push(newF);
            }
            if (newFeatures.length > 0) {
              useDrawingStore.getState().addFeatures(newFeatures);
              const ops = newFeatures.map((f) => ({ type: 'ADD_FEATURE' as const, data: f }));
              useUndoStore.getState().pushUndo(makeBatchEntry('Copy', ops));
            }
            useToolStore.getState().setBasePoint(worldPt); // Allow multiple copies
          }
          break;
        }

        case 'ROTATE': {
          // If nothing selected, auto-select the clicked element first
          if (useSelectionStore.getState().selectedIds.size === 0) {
            const hit = hitTest(sx, sy);
            if (hit) useSelectionStore.getState().select(hit, 'REPLACE');
            break;
          }
          // Single image → live "follow the cursor" rotation around the
          // image center: click once to start, move to spin, click to set
          // (Shift snaps to 15°). The image rotates for real as you move
          // so you see the result before finalizing.
          {
            const selIds = Array.from(useSelectionStore.getState().selectedIds);
            const only = selIds.length === 1 ? useDrawingStore.getState().getFeature(selIds[0]) : null;
            if (!toolState.copyMode && only?.geometry.type === 'IMAGE' && only.geometry.image) {
              const session = imageRotateRef.current;
              if (session?.viaTool && session.featureId === only.id) {
                // Click 2 — finalize with a single undo entry.
                const after = useDrawingStore.getState().getFeature(session.featureId);
                if (after) {
                  useUndoStore.getState().pushUndo({
                    id: generateId(),
                    description: 'Rotate image',
                    timestamp: Date.now(),
                    operations: [{ type: 'MODIFY_FEATURE', data: { id: session.featureId, before: session.before, after } }],
                  });
                }
                imageRotateRef.current = null;
                useToolStore.getState().setRotateCenter(null);
                setHud(null);
                useToolStore.getState().setTool('SELECT'); // one-shot: release the tool
              } else {
                // Click 1 — begin the live session.
                const center = imageCenter(only.geometry.image);
                const world = screenToDrawingWorld(sx, sy);
                imageRotateRef.current = {
                  featureId: only.id,
                  center,
                  startRotation: only.geometry.image.rotation,
                  refAngle: Math.atan2(world.wy - center.y, world.wx - center.x),
                  viaTool: true,
                  before: only,
                };
                useToolStore.getState().setRotateCenter(center);
              }
              break;
            }
          }
          if (!toolState.rotateCenter) {
            // Click 1: set the pivot
            useToolStore.getState().setRotateCenter(worldPt);
          } else {
            // Click 2: commit the rotation. Angle =
            // atan2(cursor − center) — matches the live ghost
            // preview so what the user sees is what they get.
            const center = toolState.rotateCenter;
            const angleRad = Math.atan2(worldPt.y - center.y, worldPt.x - center.x);
            if (!Number.isFinite(angleRad) || Math.abs(angleRad) < 1e-9) {
              // Cursor sits on the pivot — nothing to do.
              break;
            }
            const angleDeg = (angleRad * 180) / Math.PI;
            const ids = Array.from(useSelectionStore.getState().selectedIds);
            if (ids.length === 0) break;
            if (toolState.copyMode) {
              // Duplicate then rotate the duplicates so
              // originals stay put. selectMultiple is called
              // by duplicateSelection which leaves the new
              // copies selected — rotateSelection then rotates
              // those.
              duplicateSelection(0, 0);
              rotateSelection(angleDeg, center);
              useToolStore.getState().setRotateCenter(null); // chain more copies
            } else {
              rotateSelection(angleDeg, center);
              // One-shot: release the tool back to SELECT so the
              // cursor isn't stuck rotating after the operation.
              useToolStore.getState().setTool('SELECT');
            }
          }
          break;
        }

        case 'SCALE': {
          // If nothing selected, auto-select the clicked element first
          if (useSelectionStore.getState().selectedIds.size === 0) {
            const hit = hitTest(sx, sy);
            if (hit) useSelectionStore.getState().select(hit, 'REPLACE');
            break;
          }
          if (!toolState.basePoint) {
            // Click 1: set the pivot
            useToolStore.getState().setBasePoint(worldPt);
          } else {
            // Click 2: commit the scale. Factor = dist /
            // refDist, matching the live ghost preview so the
            // commit lands exactly where the ghost showed.
            const pivot = toolState.basePoint;
            const refDist = 50; // world-unit reference for factor=1
            const cursorDist = Math.hypot(worldPt.x - pivot.x, worldPt.y - pivot.y);
            const factor = cursorDist / refDist;
            if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 1e-9) {
              break;
            }
            const ids = Array.from(useSelectionStore.getState().selectedIds);
            if (ids.length === 0) break;
            if (toolState.copyMode) {
              duplicateSelection(0, 0);
              scaleSelection(factor);
              useToolStore.getState().setBasePoint(null); // chain more copies
            } else {
              scaleSelection(factor);
              // One-shot: release the tool back to SELECT.
              useToolStore.getState().setTool('SELECT');
            }
          }
          break;
        }

        case 'MIRROR': {
          // If nothing selected, auto-select the clicked element first
          if (useSelectionStore.getState().selectedIds.size === 0) {
            const hit = hitTest(sx, sy);
            if (hit) useSelectionStore.getState().select(hit, 'REPLACE');
            break;
          }

          const { mirrorAxisMode, mirrorAngle } = toolState;

          // Resolve the (lineA, lineB) axis according to mode.
          // PICK_LINE: hit-test under the cursor, use that
          //   feature's nearest segment as the axis. Falls back
          //   to TWO_POINTS behaviour if the hit isn't a line/
          //   polyline.
          // ANGLE: single click sets the anchor; axis runs
          //   through the anchor at `mirrorAngle` degrees.
          // TWO_POINTS: classic two-click flow.
          let lineA: Point2D | null = null;
          let lineB: Point2D | null = null;

          if (mirrorAxisMode === 'PICK_LINE') {
            const hit = hitTest(sx, sy);
            if (hit) {
              const lineFeat = useDrawingStore.getState().getFeature(hit);
              if (lineFeat) {
                const ep = pickAxisFromFeature(lineFeat, worldPt);
                if (ep) {
                  lineA = ep[0];
                  lineB = ep[1];
                }
              }
            }
            if (!lineA || !lineB) {
              cadLog.info('CanvasViewport', 'MIRROR PICK_LINE: no eligible line under cursor');
              break;
            }
          } else if (mirrorAxisMode === 'ANGLE') {
            const rad = (mirrorAngle * Math.PI) / 180;
            lineA = worldPt;
            lineB = {
              x: worldPt.x + Math.cos(rad),
              y: worldPt.y + Math.sin(rad),
            };
          } else {
            // TWO_POINTS — collect first click, then commit on second.
            if (toolState.drawingPoints.length === 0) {
              useToolStore.getState().addDrawingPoint(worldPt);
              break;
            }
            lineA = toolState.drawingPoints[0];
            lineB = worldPt;
          }

          {
            if (!lineA || !lineB) break;
            const a = lineA;
            const b = lineB;
            const selectedIds = Array.from(useSelectionStore.getState().selectedIds);
            if (selectedIds.length === 0) break;
            const reflect = (p: Point2D): Point2D => mirror(p, a, b);

            if (toolState.copyMode) {
              // Copy mode: clone every selected feature, mirror
              // the clone in place, and add it as a new feature.
              // Originals stay untouched. Resulting set is
              // selected so the user can chain more ops.
              const newFeatures: Feature[] = [];
              for (const id of selectedIds) {
                const f = useDrawingStore.getState().getFeature(id);
                if (!f) {
                  cadLog.warn('CanvasViewport', `MIRROR: feature "${id}" not found — skipped`);
                  continue;
                }
                const cloned: Feature = JSON.parse(JSON.stringify(f));
                cloned.id = generateId();
                const mirrored = transformFeature(cloned, reflect);
                newFeatures.push({ ...cloned, geometry: mirrored.geometry });
              }
              if (newFeatures.length > 0) {
                useDrawingStore.getState().addFeatures(newFeatures);
                const ops = newFeatures.map((f) => ({ type: 'ADD_FEATURE' as const, data: f }));
                useUndoStore.getState().pushUndo(makeBatchEntry('Mirror Copy', ops));
                useSelectionStore.getState().selectMultiple(newFeatures.map((f) => f.id), 'REPLACE');
              }
            } else {
              // Default: mirror in place
              const ops = selectedIds.flatMap((id) => {
                const f = useDrawingStore.getState().getFeature(id);
                if (!f) {
                  cadLog.warn('CanvasViewport', `MIRROR: feature "${id}" not found — skipped`);
                  return [];
                }
                const newF = transformFeature(f, reflect);
                useDrawingStore.getState().updateFeature(id, { geometry: newF.geometry });
                return [{ type: 'MODIFY_FEATURE' as const, data: { id, before: f, after: newF } }];
              });
              if (ops.length > 0) useUndoStore.getState().pushUndo(makeBatchEntry('Mirror', ops));
            }
            // One-shot normally; in copy mode it chains (keep the clones selected and
            // the tool armed), matching ROTATE/SCALE copy behaviour.
            applyToolEnd('MIRROR', {
              copyMode: toolState.copyMode,
              repeat: () => useToolStore.getState().clearDrawingPoints(),
            });
          }
          break;
        }

        case 'FLIP': {
          // FLIP commits immediately on any click using the
          // active direction. Auto-selects the clicked feature
          // when nothing is selected so the user can do
          // single-click flips.
          if (useSelectionStore.getState().selectedIds.size === 0) {
            const hit = hitTest(sx, sy);
            if (hit) useSelectionStore.getState().select(hit, 'REPLACE');
            break;
          }
          flipSelectionByDirection(toolState.flipDirection, toolState.copyMode);
          // One-shot; chains when the copy option is on (stay active, nothing to re-arm).
          applyToolEnd('FLIP', { copyMode: toolState.copyMode, repeat: () => {} });
          break;
        }

        case 'INVERT': {
          // INVERT uses the clicked point as the inversion
          // center (= 180° rotation pivot). Auto-selects
          // when empty selection so single-click works.
          if (useSelectionStore.getState().selectedIds.size === 0) {
            const hit = hitTest(sx, sy);
            if (hit) useSelectionStore.getState().select(hit, 'REPLACE');
            break;
          }
          invertSelection(worldPt, toolState.copyMode);
          // One-shot; chains when the copy option is on (stay active, nothing to re-arm).
          applyToolEnd('INVERT', { copyMode: toolState.copyMode, repeat: () => {} });
          break;
        }

        case 'ARRAY': {
          // ARRAY: click commits using the current mode +
          // parameters from the toolbar. Auto-selects the
          // clicked feature when the selection is empty.
          //
          // Forge A2 note: the Tool Spec registry models ARRAY as one-shot, but ARRAY
          // is intentionally NOT routed through applyToolEnd here. Its re-arm (polar
          // centre reset below) is a deliberate "build another array without re-picking
          // the tool" convenience, not the copy-option chaining the other transforms
          // have — flipping it to one-shot is a feel decision, held for the live pass.
          if (useSelectionStore.getState().selectedIds.size === 0) {
            const hit = hitTest(sx, sy);
            if (hit) useSelectionStore.getState().select(hit, 'REPLACE');
            break;
          }
          if (toolState.arrayMode === 'POLAR') {
            // POLAR: first click sets the center; the second
            // click commits with the current count/angle.
            // Re-arming the center for chained arrays only
            // requires another click after commit because
            // arrayPolarCenter resets via setArrayPolarCenter
            // null below.
            if (!toolState.arrayPolarCenter) {
              useToolStore.getState().setArrayPolarCenter(worldPt);
              break;
            }
            arraySelectionPolar(
              toolState.arrayPolarCount,
              toolState.arrayPolarAngleDeg,
              toolState.arrayPolarCenter,
              toolState.arrayPolarRotate,
            );
            useToolStore.getState().setArrayPolarCenter(null);
            break;
          }
          arraySelectionRectangular(
            toolState.arrayRows,
            toolState.arrayCols,
            toolState.arrayRowSpacing,
            toolState.arrayColSpacing,
          );
          break;
        }

        case 'SPLIT': {
          // SPLIT: click anywhere on a vertex-chain feature
          // (LINE / POLYLINE / POLYGON) to break it at that
          // point. The feature under the cursor is hit-
          // tested directly — we don't require a prior
          // selection.
          const hit = hitTest(sx, sy);
          if (!hit) break;
          splitFeatureAt(hit, worldPt);
          break;
        }

        case 'DIVIDE': {
          // DIVIDE: click any vertex-chain feature to drop
          // count-1 POINT features at equal arc-length
          // intervals. The source stays untouched — DIVIDE
          // is a station-marker tool, not a destructive op.
          const hit = hitTest(sx, sy);
          if (!hit) break;
          const ok = divideFeatureBy(hit, toolState.divideCount);
          if (!ok) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'DIVIDE — pick a LINE, POLYLINE, or POLYGON feature.' },
            }));
          } else {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: `DIVIDE — placed ${toolState.divideCount - 1} station marker${toolState.divideCount - 1 === 1 ? '' : 's'} along the feature.` },
            }));
          }
          break;
        }

        case 'EXPLODE': {
          // EXPLODE: click a POLYLINE / POLYGON to burst it
          // into individual LINE features. POLYGON includes
          // the closing leg.
          const hit = hitTest(sx, sy);
          if (!hit) break;
          const ok = explodeFeature(hit);
          if (!ok) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'EXPLODE — pick a POLYLINE or POLYGON.' },
            }));
          } else {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'EXPLODE — burst into individual line segments.' },
            }));
          }
          break;
        }

        case 'REVERSE': {
          // REVERSE: click any vertex-chain feature to flip
          // its direction (LINE swaps endpoints, POLYLINE /
          // POLYGON / MIXED reverse vertex order).
          const hit = hitTest(sx, sy);
          if (!hit) break;
          const ok = reverseFeature(hit);
          if (!ok) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'REVERSE — pick a LINE, POLYLINE, or POLYGON.' },
            }));
          } else {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'REVERSE — feature direction flipped.' },
            }));
          }
          break;
        }

        case 'REMOVE_VERTEX': {
          // REMOVE_VERTEX: click near a vertex on a POLYLINE
          // / POLYGON to delete it. Pick radius is 14 px in
          // screen space converted to world units.
          const hit = hitTest(sx, sy);
          if (!hit) break;
          const pickRadiusWorld = 14 / useViewportStore.getState().zoom;
          const ok = removeVertexAt(hit, worldPt, pickRadiusWorld);
          if (!ok) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'REMOVE NODE — click within 14 px of a node on a POLYLINE / POLYGON / SPLINE. Cannot drop below 2 (line / spline) / 3 (polygon) nodes. Survey points under a node are not affected.' },
            }));
          } else {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'REMOVE NODE — node deleted.' },
            }));
          }
          break;
        }

        case 'LIST': {
          // LIST: dump a comprehensive description of the
          // clicked feature into the command bar — type,
          // layer, vertex count, length / area, key
          // properties. Surveyors use it to verify imported
          // geometry without diving through panels.
          const hit = hitTest(sx, sy);
          if (!hit) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'LIST — click any feature to print its details to the command bar.' },
            }));
            break;
          }
          const f = useDrawingStore.getState().getFeature(hit);
          if (!f) break;
          const layer = useDrawingStore.getState().document.layers[f.layerId];
          const layerName = layer?.name ?? f.layerId;
          const fg = f.geometry;
          const parts: string[] = [];
          parts.push(`LIST — ${fg.type} on layer "${layerName}" (id ${f.id.slice(0, 8)})`);
          if (fg.type === 'LINE' && fg.start && fg.end) {
            const len = Math.hypot(fg.end.x - fg.start.x, fg.end.y - fg.start.y);
            parts.push(`length ${len.toFixed(2)}′`);
            parts.push(`from (${fg.start.x.toFixed(2)}, ${fg.start.y.toFixed(2)}) to (${fg.end.x.toFixed(2)}, ${fg.end.y.toFixed(2)})`);
          } else if ((fg.type === 'POLYLINE' || fg.type === 'POLYGON' || fg.type === 'MIXED_GEOMETRY') && fg.vertices) {
            const v = fg.vertices;
            parts.push(`${v.length} vertices`);
            // Perimeter
            let perim = 0;
            for (let i = 0; i + 1 < v.length; i += 1) perim += Math.hypot(v[i + 1].x - v[i].x, v[i + 1].y - v[i].y);
            if (fg.type === 'POLYGON' && v.length >= 3) {
              perim += Math.hypot(v[0].x - v[v.length - 1].x, v[0].y - v[v.length - 1].y);
              parts.push(`perimeter ${perim.toFixed(2)}′`);
              // Shoelace area
              let dbl = 0;
              for (let i = 0; i < v.length; i += 1) {
                const j = (i + 1) % v.length;
                dbl += v[i].x * v[j].y - v[j].x * v[i].y;
              }
              const area = Math.abs(dbl / 2);
              parts.push(`area ${area.toFixed(2)} sq ft (${(area / 43560).toFixed(4)} ac)`);
            } else {
              parts.push(`length ${perim.toFixed(2)}′`);
            }
          } else if (fg.type === 'CIRCLE' && fg.circle) {
            parts.push(`center (${fg.circle.center.x.toFixed(2)}, ${fg.circle.center.y.toFixed(2)})`);
            parts.push(`radius ${fg.circle.radius.toFixed(2)}′`);
            parts.push(`area ${(Math.PI * fg.circle.radius * fg.circle.radius).toFixed(2)} sq ft`);
          } else if (fg.type === 'ELLIPSE' && fg.ellipse) {
            parts.push(`center (${fg.ellipse.center.x.toFixed(2)}, ${fg.ellipse.center.y.toFixed(2)})`);
            parts.push(`radii ${fg.ellipse.radiusX.toFixed(2)} × ${fg.ellipse.radiusY.toFixed(2)}′`);
            parts.push(`rotation ${(fg.ellipse.rotation * 180 / Math.PI).toFixed(2)}°`);
          } else if (fg.type === 'ARC' && fg.arc) {
            const sweep = Math.abs(fg.arc.endAngle - fg.arc.startAngle);
            parts.push(`center (${fg.arc.center.x.toFixed(2)}, ${fg.arc.center.y.toFixed(2)})`);
            parts.push(`radius ${fg.arc.radius.toFixed(2)}′`);
            parts.push(`sweep ${(sweep * 180 / Math.PI).toFixed(2)}°`);
            parts.push(`arc length ${(fg.arc.radius * sweep).toFixed(2)}′`);
          } else if (fg.type === 'SPLINE' && fg.spline) {
            parts.push(`${fg.spline.controlPoints.length} control points (${fg.spline.isClosed ? 'closed' : 'open'})`);
          } else if (fg.type === 'POINT' && fg.point) {
            parts.push(`(${fg.point.x.toFixed(2)}, ${fg.point.y.toFixed(2)})`);
          } else if (fg.type === 'TEXT' && fg.point) {
            parts.push(`"${fg.textContent ?? ''}" at (${fg.point.x.toFixed(2)}, ${fg.point.y.toFixed(2)})`);
          }
          // Key style + properties
          const style = f.style;
          if (style?.color) parts.push(`color ${style.color}`);
          if (style?.lineWeight != null) parts.push(`weight ${style.lineWeight}pt`);
          if (style?.opacity != null && style.opacity < 1) parts.push(`opacity ${(style.opacity * 100).toFixed(0)}%`);
          // Key custom properties (skip the noisy CAD-internal ones)
          const skipKeys = new Set([
            'polylineGroupId',
            'divideSourceId', 'divideStationOf', 'divideStationIndex',
            'pointAtDistanceSourceId', 'pointAtDistanceValue', 'pointAtDistanceFromEnd',
            'perpendicularTargetId', 'perpendicularFootX', 'perpendicularFootY',
            'dimensionFromX', 'dimensionFromY', 'dimensionToX', 'dimensionToY',
            'fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'textAlign',
          ]);
          const interesting = Object.entries(f.properties).filter(([k]) => !skipKeys.has(k));
          if (interesting.length > 0) {
            parts.push('props: ' + interesting.map(([k, v]) => `${k}=${String(v)}`).join(', '));
          }
          window.dispatchEvent(new CustomEvent('cad:commandOutput', {
            detail: { text: parts.join('  ·  ') },
          }));
          break;
        }

        case 'INSERT_VERTEX': {
          // INSERT_VERTEX: click on a POLYLINE / POLYGON
          // edge to insert a new vertex at the click point.
          // No-op when the click lands on an existing vertex.
          const hit = hitTest(sx, sy);
          if (!hit) break;
          const ok = insertVertexAt(hit, worldPt);
          if (!ok) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'INSERT NODE — pick a POLYLINE / POLYGON edge or a SPLINE curve (clicks on existing nodes are no-ops).' },
            }));
          } else {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'INSERT NODE — node inserted on the closest segment.' },
            }));
          }
          break;
        }

        case 'SIMPLIFY_POLYLINE': {
          // SIMPLIFY_POLYLINE: click any POLYLINE / POLYGON
          // to drop redundant vertices via RDP at the
          // toolbar tolerance. Useful for cleaning up GPS
          // traces, scanned-PDF traces, polygons-from-pixel-
          // trace, or any other noisy import.
          const hit = hitTest(sx, sy);
          if (!hit) break;
          const beforeF = useDrawingStore.getState().getFeature(hit);
          const ok = simplifyPolylineFeature(hit, toolState.simplifyTolerance);
          if (!ok) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'SIMPLIFY — pick a POLYLINE / POLYGON; tolerance may be too small to drop any vertices.' },
            }));
          } else {
            const afterF = useDrawingStore.getState().getFeature(hit);
            const beforeN = (beforeF?.geometry.vertices?.length ?? 0);
            const afterN = (afterF?.geometry.vertices?.length ?? 0);
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: `SIMPLIFY — reduced ${beforeN} → ${afterN} vertices (tolerance ${toolState.simplifyTolerance}′).` },
            }));
          }
          break;
        }

        case 'SMOOTH_POLYLINE': {
          // SMOOTH_POLYLINE: click a POLYLINE / POLYGON to
          // replace it with a SPLINE that interpolates the
          // same vertices. Imported topo / contour traces
          // are the typical use case.
          const hit = hitTest(sx, sy);
          if (!hit) break;
          const ok = smoothPolyline(hit);
          if (!ok) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'SMOOTH — pick a POLYLINE or POLYGON with ≥ 3 vertices.' },
            }));
          } else {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'SMOOTH — converted to spline.' },
            }));
          }
          break;
        }

        case 'PERPENDICULAR': {
          // On-line offset line. First click locks the start point onto an
          // existing line (sliding foot, or a snapped vertex) and records the
          // base direction. Second click commits the new line — perpendicular
          // (90°) by default, or at the angle/azimuth + length from the
          // floating panel — extending toward the cursor.
          if (!toolState.perpStartPoint || !toolState.perpBaseDir) {
            const anchor = findBaseLineAnchor(worldPt);
            if (!anchor) {
              window.dispatchEvent(new CustomEvent('cad:commandOutput', {
                detail: { text: 'PERPENDICULAR — hover an existing line to lock the start point, then click.' },
              }));
              break;
            }
            useToolStore.getState().setPerpAnchor(anchor.id, anchor.point, anchor.dir);
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'PERPENDICULAR — start locked. Drag away from the line (90° by default) and click to set the length, or type length/bearing.' },
            }));
            break;
          }
          const start = toolState.perpStartPoint;
          const end = computePerpEndpoint(worldPt);
          if (!end) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'PERPENDICULAR — drag farther from the line to set a length.' },
            }));
            break;
          }
          finishFeature('LINE', [start, end]);
          useToolStore.getState().clearPerp();
          window.dispatchEvent(new CustomEvent('cad:commandOutput', {
            detail: { text: 'PERPENDICULAR — line placed.' },
          }));
          break;
        }

        case 'POINT_AT_DISTANCE': {
          // POINT_AT_DISTANCE: click any vertex-chain feature
          // to drop ONE POINT at the toolbar's `value` arc-
          // length from the chosen end (start or end). The
          // source stays untouched. Common surveyor workflow
          // for inserting a station marker at a known offset.
          const hit = hitTest(sx, sy);
          if (!hit) break;
          const ok = pointAtDistanceAlong(
            hit,
            toolState.pointAtDistanceValue,
            toolState.pointAtDistanceFromEnd,
          );
          if (!ok) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'POINT @ DIST — pick a LINE / POLYLINE / POLYGON.' },
            }));
          } else {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: {
                text: `POINT @ DIST — placed marker ${toolState.pointAtDistanceValue.toFixed(2)}′ from ${toolState.pointAtDistanceFromEnd ? 'END' : 'START'}.`,
              },
            }));
          }
          break;
        }

        case 'MATCH_PROPERTIES': {
          // MATCH_PROPERTIES: first click sets the source
          // feature; every subsequent click updates the
          // clicked target to match the source's style +
          // layer. Stays in "apply" mode until the surveyor
          // hits Esc / switches tools, so a single source
          // can paint dozens of targets.
          const hit = hitTest(sx, sy);
          if (!hit) break;
          if (!toolState.matchPropertiesSourceId) {
            useToolStore.getState().setMatchPropertiesSourceId(hit);
            useSelectionStore.getState().select(hit, 'REPLACE');
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'MATCH PROPERTIES — source locked. Click any feature to apply the source style. Esc to finish.' },
            }));
            break;
          }
          if (toolState.matchPropertiesSourceId === hit) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'MATCH PROPERTIES — pick a different target (clicking the source has no effect).' },
            }));
            break;
          }
          const ok = matchPropertiesTo(toolState.matchPropertiesSourceId, hit);
          if (ok) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'MATCH PROPERTIES — applied. Click another target or press Esc to finish.' },
            }));
          }
          break;
        }

        case 'TRIM': {
          // TRIM: click a portion of a LINE or POLYLINE that
          // lies between two intersections with other features.
          // The clicked section is removed, leaving the two
          // remaining halves (or one, if there's only an
          // intersection on one side). When the source has
          // no crossings at all, the click deletes it.
          const hit = hitTest(sx, sy);
          if (!hit) break;
          trimFeatureAt(hit, worldPt);
          break;
        }

        case 'EXTEND': {
          // EXTEND: click on the end of a LINE or POLYLINE
          // (cursor closer to one endpoint than the other) to
          // lengthen that end along its tangent until it hits
          // another feature. No-op when the cursor isn't on
          // a vertex-chain feature or no target lies in the
          // extension direction.
          const hit = hitTest(sx, sy);
          if (!hit) break;
          extendFeatureTo(hit, worldPt);
          break;
        }

        case 'FILLET': {
          // FILLET — two flows depending on what the surveyor
          // clicks:
          //   1. Polyline / polygon: single-click on a vertex
          //      fillets that corner via filletPolylineVertex.
          //      The closest vertex within ~12 px of the click
          //      is the target.
          //   2. Two LINE features: original two-click flow.
          //      Click 1 picks the first line + remembers the
          //      click point so we know which leg to keep.
          //      Click 2 picks the second line and commits.
          const hit = hitTest(sx, sy);
          if (!hit) break;
          const f = useDrawingStore.getState().getFeature(hit);
          if (!f) break;
          // Polyline-vertex branch.
          if ((f.geometry.type === 'POLYLINE' || f.geometry.type === 'POLYGON') && f.geometry.vertices) {
            const verts = f.geometry.vertices;
            let bestIdx = -1;
            let bestDist = Infinity;
            for (let i = 0; i < verts.length; i += 1) {
              const v = verts[i];
              const { sx: vx, sy: vy } = w2s(v.x, v.y);
              const d = Math.hypot(sx - vx, sy - vy);
              if (d < bestDist) { bestDist = d; bestIdx = i; }
            }
            // Same vertex-snap radius that grip handles use.
            if (bestIdx < 0 || bestDist > 14) {
              window.dispatchEvent(new CustomEvent('cad:commandOutput', {
                detail: { text: 'FILLET — click closer to a polyline vertex (within ~14 px).' },
              }));
              break;
            }
            const vRes = filletPolylineVertex(hit, bestIdx, toolState.filletRadius);
            if (!vRes.ok) {
              window.dispatchEvent(new CustomEvent('cad:commandOutput', {
                detail: { text: `FILLET — ${vRes.reason}` },
              }));
            } else {
              window.dispatchEvent(new CustomEvent('cad:commandOutput', {
                detail: { text: `FILLET — corner rounded (r=${toolState.filletRadius}).` },
              }));
            }
            break;
          }
          // Two-LINE flow.
          if (f.geometry.type !== 'LINE') {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'FILLET — click a polyline vertex, or pick two LINE features.' },
            }));
            break;
          }
          if (!toolState.filletPickedLineId) {
            useToolStore.getState().setFilletPickedLine(hit, worldPt);
            useSelectionStore.getState().select(hit, 'REPLACE');
            break;
          }
          if (toolState.filletPickedLineId === hit) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'FILLET — pick a different second line.' },
            }));
            break;
          }
          const click1 = toolState.filletPickedClickPoint!;
          const result = filletTwoLines(toolState.filletPickedLineId, click1, hit, worldPt, toolState.filletRadius);
          if (!result.ok) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: `FILLET — ${result.reason ?? 'failed'}` },
            }));
          }
          useToolStore.getState().setFilletPickedLine(null, null);
          break;
        }

        case 'CHAMFER': {
          // CHAMFER — same two flows as FILLET, producing a
          // straight LINE bevel instead of an ARC.
          const hit = hitTest(sx, sy);
          if (!hit) break;
          const f = useDrawingStore.getState().getFeature(hit);
          if (!f) break;
          if ((f.geometry.type === 'POLYLINE' || f.geometry.type === 'POLYGON') && f.geometry.vertices) {
            const verts = f.geometry.vertices;
            let bestIdx = -1;
            let bestDist = Infinity;
            for (let i = 0; i < verts.length; i += 1) {
              const v = verts[i];
              const { sx: vx, sy: vy } = w2s(v.x, v.y);
              const d = Math.hypot(sx - vx, sy - vy);
              if (d < bestDist) { bestDist = d; bestIdx = i; }
            }
            if (bestIdx < 0 || bestDist > 14) {
              window.dispatchEvent(new CustomEvent('cad:commandOutput', {
                detail: { text: 'CHAMFER — click closer to a polyline vertex (within ~14 px).' },
              }));
              break;
            }
            const cRes = chamferPolylineVertex(
              hit, bestIdx,
              toolState.chamferDistance1, toolState.chamferDistance2,
            );
            if (!cRes.ok) {
              window.dispatchEvent(new CustomEvent('cad:commandOutput', {
                detail: { text: `CHAMFER — ${cRes.reason}` },
              }));
            } else {
              const tag = toolState.chamferDistance1 === toolState.chamferDistance2
                ? `${toolState.chamferDistance1}`
                : `${toolState.chamferDistance1}/${toolState.chamferDistance2}`;
              window.dispatchEvent(new CustomEvent('cad:commandOutput', {
                detail: { text: `CHAMFER — corner beveled (${tag}).` },
              }));
            }
            break;
          }
          if (f.geometry.type !== 'LINE') {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'CHAMFER — click a polyline vertex, or pick two LINE features.' },
            }));
            break;
          }
          if (!toolState.chamferPickedLineId) {
            useToolStore.getState().setChamferPickedLine(hit, worldPt);
            useSelectionStore.getState().select(hit, 'REPLACE');
            break;
          }
          if (toolState.chamferPickedLineId === hit) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'CHAMFER — pick a different second line.' },
            }));
            break;
          }
          const cClick1 = toolState.chamferPickedClickPoint!;
          const cResult = chamferTwoLines(
            toolState.chamferPickedLineId, cClick1,
            hit, worldPt,
            toolState.chamferDistance1, toolState.chamferDistance2,
          );
          if (!cResult.ok) {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: `CHAMFER — ${cResult.reason ?? 'failed'}` },
            }));
          }
          useToolStore.getState().setChamferPickedLine(null, null);
          break;
        }

        case 'JOIN': {
          // JOIN: when a feature is hit, add it to the
          // current selection then attempt the merge. With
          // the JOIN tool active, single clicks build up a
          // chain selection; the toolbar Apply button or a
          // click on the canvas with 2+ items selected
          // commits.
          const hit = hitTest(sx, sy);
          if (hit) {
            // Add to selection (toggle if already selected).
            useSelectionStore.getState().select(hit, 'TOGGLE');
            break;
          }
          // Empty click — try to commit the join.
          if (useSelectionStore.getState().selectedIds.size >= 2) {
            const result = joinSelection();
            if (!result.ok) {
              cadLog.info('CanvasViewport', `JOIN: ${result.reason ?? 'failed'}`);
            }
          }
          break;
        }

        case 'OFFSET': {
          const {
            offsetSourceId,
            offsetDistance,
            offsetSide,
            offsetCornerHandling,
            offsetMode,
            offsetScaleFactor,
            offsetScaleLineWeight,
            offsetSegmentMode,
            offsetSourceSegmentIndex,
            offsetBearingDeg,
          } = toolState;

          if (!offsetSourceId) {
            // Phase 1: Select the feature to offset
            const hit = hitTest(sx, sy);
            if (hit) {
              const f = useDrawingStore.getState().getFeature(hit);
              if (f && isOffsetableFeature(f)) {
                useToolStore.getState().setOffsetSourceId(hit);
                // Capture which segment the cursor is closest
                // to so SEGMENT mode can isolate it on commit.
                // Curved features return null and fall through
                // to whole-shape offset.
                if (offsetSegmentMode === 'SEGMENT' && isSegmentableFeature(f)) {
                  useToolStore.getState().setOffsetSourceSegmentIndex(findClosestSegmentIndex(f, worldPt));
                } else {
                  useToolStore.getState().setOffsetSourceSegmentIndex(null);
                }
                useSelectionStore.getState().select(hit, 'REPLACE');
              }
            }
          } else {
            // Phase 2: Commit the offset at the current cursor position
            const sourceFeat = useDrawingStore.getState().getFeature(offsetSourceId);
            if (!sourceFeat) {
              useToolStore.getState().setOffsetSourceId(null);
              useToolStore.getState().setOffsetSourceSegmentIndex(null);
              break;
            }

            const useSegment =
              offsetSegmentMode === 'SEGMENT' &&
              offsetSourceSegmentIndex != null &&
              isSegmentableFeature(sourceFeat);

            if (offsetMode === 'SCALE') {
              if (offsetScaleFactor <= 0 || offsetScaleFactor === 1) break;
              applyInteractiveOffset(
                offsetSourceId,
                0,
                offsetSide,
                offsetCornerHandling,
                {
                  mode: 'SCALE',
                  scaleFactor: offsetScaleFactor,
                  scaleLineWeight: offsetScaleLineWeight,
                  segmentIndex: useSegment ? offsetSourceSegmentIndex : undefined,
                },
              );
              useToolStore.getState().setOffsetSourceId(null);
              useToolStore.getState().setOffsetSourceSegmentIndex(null);
              useSelectionStore.getState().deselectAll();
              break;
            }

            if (offsetMode === 'TRANSLATE') {
              // Programmatic vector offset — distance + azimuth
              // entered in the toolbar. The click here just
              // commits; the cursor position is ignored
              // (placement is computed from the source's own
              // location plus the bearing vector).
              if (offsetDistance <= 0) break;
              applyInteractiveOffset(
                offsetSourceId,
                offsetDistance,
                offsetSide,
                offsetCornerHandling,
                {
                  mode: 'TRANSLATE',
                  bearingDeg: offsetBearingDeg,
                  segmentIndex: useSegment ? offsetSourceSegmentIndex : undefined,
                },
              );
              useToolStore.getState().setOffsetSourceId(null);
              useToolStore.getState().setOffsetSourceSegmentIndex(null);
              useSelectionStore.getState().deselectAll();
              break;
            }

            // Determine effective distance (dynamic from cursor or locked value)
            // For segment-mode we measure against just the
            // chosen segment so the cursor-driven dynamic
            // distance behaves intuitively.
            let effectiveDist = offsetDistance;
            if (effectiveDist <= 0) {
              if (useSegment) {
                const ep = getSegmentEndpoints(sourceFeat, offsetSourceSegmentIndex!);
                if (ep) {
                  const dx = ep[1].x - ep[0].x;
                  const dy = ep[1].y - ep[0].y;
                  const len2 = dx * dx + dy * dy;
                  if (len2 < 1e-20) {
                    effectiveDist = Math.hypot(worldPt.x - ep[0].x, worldPt.y - ep[0].y);
                  } else {
                    const t = Math.max(0, Math.min(1, ((worldPt.x - ep[0].x) * dx + (worldPt.y - ep[0].y) * dy) / len2));
                    const px = ep[0].x + t * dx;
                    const py = ep[0].y + t * dy;
                    effectiveDist = Math.hypot(worldPt.x - px, worldPt.y - py);
                  }
                } else {
                  effectiveDist = computeDistanceToFeature(sourceFeat, worldPt);
                }
              } else {
                effectiveDist = computeDistanceToFeature(sourceFeat, worldPt);
              }
            }

            if (effectiveDist <= 0) break;

            // Determine side — when BOTH is chosen use the cursor side for visual feedback
            // but still apply BOTH sides; when LEFT/RIGHT forced, use that.
            let effectiveSide: 'LEFT' | 'RIGHT' | 'BOTH' = offsetSide;
            if (offsetSide !== 'BOTH' && offsetDistance === 0) {
              if (useSegment) {
                const ep = getSegmentEndpoints(sourceFeat, offsetSourceSegmentIndex!);
                if (ep) {
                  const cross = (ep[1].x - ep[0].x) * (worldPt.y - ep[0].y) -
                                (ep[1].y - ep[0].y) * (worldPt.x - ep[0].x);
                  effectiveSide = cross >= 0 ? 'LEFT' : 'RIGHT';
                } else {
                  effectiveSide = computeSideFromCursor(sourceFeat, worldPt);
                }
              } else {
                // In dynamic distance mode, auto-determine side from cursor
                effectiveSide = computeSideFromCursor(sourceFeat, worldPt);
              }
            }

            applyInteractiveOffset(
              offsetSourceId,
              effectiveDist,
              effectiveSide,
              offsetCornerHandling,
              useSegment ? { segmentIndex: offsetSourceSegmentIndex ?? undefined } : undefined,
            );

            // Reset source selection so user can pick the next feature
            useToolStore.getState().setOffsetSourceId(null);
            useToolStore.getState().setOffsetSourceSegmentIndex(null);
            useSelectionStore.getState().deselectAll();
          }
          break;
        }

        case 'INVERSE': {
          // INVERSE — two-point one-shot. Click a base point, then a
          // second point: we compute the distance + bearing/azimuth
          // between the two, pin the result to the Properties panel and
          // a persistent highlight line on the canvas, then hand the
          // cursor back to SELECT. The readout stays put until the
          // surveyor starts another inverse or switches tools (the tool
          // subscription clears useInverseStore). No more running chain.
          const { drawingPoints: dpts } = toolState;
          // Resolve a point NAME when this click snapped onto an
          // existing survey point, so the readout can name its ends.
          const resolveInverseName = (): string | null => {
            const snap = snapResultRef.current;
            if (!snap?.featureId) return null;
            const f = useDrawingStore.getState().getFeature(snap.featureId);
            if (f && f.geometry.type === 'POINT') {
              const nm = f.properties?.pointName;
              if (typeof nm === 'string' && nm.trim()) return nm;
              const num = f.properties?.pointNumber;
              if (typeof num === 'number') return String(num);
            }
            return null;
          };
          if (dpts.length === 0) {
            // First click — set the base point; drop any prior result.
            useInverseStore.getState().clear();
            inverseFromRef.current = {
              point: { x: worldPt.x, y: worldPt.y },
              pointName: resolveInverseName(),
            };
            useToolStore.getState().addDrawingPoint(worldPt);
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'INVERSE — base point set. Click the second point.' },
            }));
            break;
          }
          // Second click — compute + commit the measurement. The numeric
          // readout lives ONLY in the Properties panel now; we deliberately do
          // NOT echo it to the command bar, which would otherwise flash the
          // bearing/distance in green below the viewer and then vanish on a
          // timeout — duplicating (and contradicting) the persistent panel.
          const from = inverseFromRef.current ?? { point: { x: dpts[0].x, y: dpts[0].y }, pointName: null };
          const to = { point: { x: worldPt.x, y: worldPt.y }, pointName: resolveInverseName() };
          const ds = useDrawingStore.getState();
          const layerId = ds.activeLayerId;
          const layerName = ds.document.layers[layerId]?.name ?? layerId;
          useInverseStore.getState().setMeasurement({ from, to, layerId, layerName });
          // Make sure the Properties panel is open so the readout is visible.
          if (!useUIStore.getState().showPropertyPanel) useUIStore.getState().togglePropertyPanel();
          // One-shot: clear the in-progress point + hand back to SELECT.
          inverseFromRef.current = null;
          useToolStore.getState().clearDrawingPoints();
          useToolStore.getState().setTool('SELECT');
          break;
        }

        case 'FORWARD_POINT': {
          // Click base point → command bar accepts "bearing distance" → places new point.
          const { drawingPoints: dpts } = toolState;
          if (dpts.length === 0) {
            // First click: record the base point and prompt for bearing+distance
            useToolStore.getState().addDrawingPoint(worldPt);
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'Base point set — type bearing and distance in command bar (e.g. N45-30-15E 150.00)' },
            }));
          }
          // Actual point placement is handled via cad:forwardPoint event from CommandBar
          break;
        }

        case 'DIM': {
          // DIM — two-click bearing + distance annotation. The
          // first click sets the from-point; the second
          // computes the inverse and places a TEXT feature at
          // the midpoint of the two clicks, offset
          // perpendicular by ~12 ft so the label sits clear
          // of any line drawn between the same endpoints.
          const dpts = toolState.drawingPoints;
          if (dpts.length === 0) {
            useToolStore.getState().addDrawingPoint(worldPt);
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'DIM — base point set. Click the second point to place the bearing + distance annotation.' },
            }));
            break;
          }
          const from = dpts[0];
          const to = worldPt;
          const { azimuth, distance } = inverseBearingDistance(from, to);
          const bearingStr = formatBearing(azimuth);
          const distStr = distance.toFixed(2);
          const midX = (from.x + to.x) / 2;
          const midY = (from.y + to.y) / 2;
          // Perpendicular offset — push the text 6 world units
          // off the centerline so it doesn't sit on top of any
          // line drawn between the same endpoints.
          const dx = to.x - from.x;
          const dy = to.y - from.y;
          const len = Math.hypot(dx, dy);
          const offset = 6;
          const px = len > 1e-9 ? -dy / len * offset : 0;
          const py = len > 1e-9 ?  dx / len * offset : 0;
          // Rotate the text along the dimension line so it
          // reads parallel to the geometry (math convention,
          // CCW positive).
          const rotation = len > 1e-9 ? Math.atan2(dy, dx) : 0;
          const { activeLayerId, getActiveLayerStyle } = useDrawingStore.getState();
          const layerStyle = getActiveLayerStyle();
          const dimFeature: Feature = {
            id: generateId(),
            type: 'TEXT',
            geometry: {
              type: 'TEXT',
              point: { x: midX + px, y: midY + py },
              textContent: `${bearingStr}  ${distStr}'`,
              textRotation: rotation,
            },
            layerId: activeLayerId,
            style: { ...DEFAULT_FEATURE_STYLE, ...layerStyle },
            properties: {
              fontSize: 10,
              fontFamily: 'Arial',
              fontWeight: 'normal',
              fontStyle: 'normal',
              textAlign: 'center',
              dimensionFromX: from.x,
              dimensionFromY: from.y,
              dimensionToX: to.x,
              dimensionToY: to.y,
            },
          };
          useDrawingStore.getState().addFeature(dimFeature);
          useUndoStore.getState().pushUndo(makeAddFeatureEntry(dimFeature));
          window.dispatchEvent(new CustomEvent('cad:commandOutput', {
            detail: { text: `DIM — placed annotation: ${bearingStr}  ${distStr}'` },
          }));
          useToolStore.getState().clearDrawingPoints();
          break;
        }

        case 'MEASURE_AREA': {
          // MEASURE_AREA — surveyor clicks points to define a
          // polygon. Each click adds a vertex to the chain and
          // logs the running perimeter + area (computed by
          // closing the polygon back to vertex 0). Esc clears,
          // double-click commits and emits the final summary.
          // Slice W10 — when the AreaMeasureHUD's "Snap to
          // foot" toggle is on, `areaSnapStepRef.current` holds
          // a positive grid step (ft) and each click rounds to
          // it before pushing.
          const { drawingPoints: dpts } = toolState;
          const snapStep = areaSnapStepRef.current;
          const ptToPush = snapStep > 0
            ? { x: Math.round(worldPt.x / snapStep) * snapStep, y: Math.round(worldPt.y / snapStep) * snapStep }
            : worldPt;
          useToolStore.getState().addDrawingPoint(ptToPush);
          const updated = [...dpts, ptToPush];
          if (updated.length >= 2) {
            // Perimeter (open chain length plus the close-back leg).
            let perim = 0;
            for (let i = 0; i + 1 < updated.length; i += 1) {
              perim += Math.hypot(updated[i + 1].x - updated[i].x, updated[i + 1].y - updated[i].y);
            }
            const closeLeg = updated.length >= 3
              ? Math.hypot(updated[0].x - updated[updated.length - 1].x, updated[0].y - updated[updated.length - 1].y)
              : 0;
            const closedPerim = perim + closeLeg;
            // Area only meaningful for ≥ 3 points.
            const area = updated.length >= 3 ? computeAreaFromPoints2D(updated) : null;
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: {
                text: area
                  ? `MEASURE AREA — vertices: ${updated.length}, perimeter: ${closedPerim.toFixed(2)}′, area: ${area.squareFeet.toFixed(2)} sq ft (${area.acres.toFixed(4)} ac)`
                  : `MEASURE AREA — vertex ${updated.length} placed; need ≥ 3 vertices for area.`,
              },
            }));
          } else {
            window.dispatchEvent(new CustomEvent('cad:commandOutput', {
              detail: { text: 'MEASURE AREA — first vertex set. Click each polygon vertex; Esc to finish.' },
            }));
          }
          break;
        }

        case 'CURB_RETURN': {
          // Click line 1 → click line 2 → radius prompt → create arc feature + trim lines.
          const { drawingPoints: dpts } = toolState;
          if (dpts.length === 0) {
            // First click: hit-test for a line/polyline
            const hit = hitTest(sx, sy);
            const feat = hit ? useDrawingStore.getState().getFeature(hit) : null;
            if (feat && (feat.geometry.type === 'LINE' || feat.geometry.type === 'POLYLINE')) {
              useToolStore.getState().addDrawingPoint(worldPt);
              useSelectionStore.getState().select(feat.id, 'REPLACE');
              window.dispatchEvent(new CustomEvent('cad:commandOutput', {
                detail: { text: 'First line selected — click second line' },
              }));
            }
          } else if (dpts.length === 1) {
            // Second click: hit-test for a different line/polyline
            const hit = hitTest(sx, sy);
            const feat = hit ? useDrawingStore.getState().getFeature(hit) : null;
            const selIds = Array.from(useSelectionStore.getState().selectedIds);
            const firstId = selIds[0] ?? null;
            if (feat && feat.id !== firstId && (feat.geometry.type === 'LINE' || feat.geometry.type === 'POLYLINE')) {
              useToolStore.getState().addDrawingPoint(worldPt);
              useSelectionStore.getState().selectMultiple([firstId, feat.id].filter(Boolean) as string[], 'REPLACE');
              window.dispatchEvent(new CustomEvent('cad:commandOutput', {
                detail: { text: 'Second line selected — type radius in command bar and press Enter' },
              }));
            }
          }
          // Arc creation is handled via cad:curbReturn event (dispatched by CommandBar with radius)
          break;
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Coalesced pointer-move processing. The raw onMouseMove fires far more
  // often than we can usefully act on (high-Hz mice emit 500–1000 events/s);
  // handleMouseMove below throttles to one run per animation frame using the
  // LATEST cursor position, so hit-testing + snap + store writes happen at
  // most ~60×/s instead of per raw event. Drags stay precise because we
  // always process the most recent coordinates, and rendering is per-frame
  // anyway. This function reads only the four event primitives it needs.
  const processMouseMove = useCallback(
    (e: { clientX: number; clientY: number; shiftKey: boolean; ctrlKey: boolean }) => {
      const canvas = canvasRef.current;
      if (!canvas) return; // unmounted between the rAF schedule and its callback
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (isPanningRef.current) {
        const panMult = useDrawingStore.getState().document.settings.panSpeed ?? 1.0;
        const dx = (sx - lastMouseRef.current.x) * panMult;
        const dy = (sy - lastMouseRef.current.y) * panMult;
        useViewportStore.getState().pan(dx, dy);
      }

      lastMouseRef.current = { x: sx, y: sy };

      // "Move Page" drag: shift the paper origin by the world delta.
      if (paperDragRef.current) {
        const { wx, wy } = s2w(sx, sy);
        const pd = paperDragRef.current;
        useDrawingStore.getState().updateSettings({
          paperOrigin: { x: pd.originX + (wx - pd.startWx), y: pd.originY + (wy - pd.startWy) },
        });
        return;
      }
      // In "Move Page" mode (not yet dragging): keep the move cursor and
      // skip hover/snap work — the sheet is the only draggable thing.
      if (paperMoveModeRef.current) {
        setCursorStyle('move');
        return;
      }
      // Snap-to-point pick: show a snap marker at the cursor's nearest target.
      if (snapPickRef.current) {
        getSnappedWorld(sx, sy); // updates snapResultRef → snap marker draws
        setCursorStyle('crosshair');
        return;
      }

      // Slice W11 — DRAW_FREEHAND drag. Accumulate world points
      // respecting the surveyor's per-tool `freehandMinSpacingFt`
      // setting so we don't blow drawingPoints up with a 5000-
      // vertex stroke on a fast drag. The existing render loop
      // already polylines through drawingPoints for the active
      // tool, so the live preview comes for free.
      if (freehandActiveRef.current) {
        const fwx = screenToDrawingWorld(sx, sy);
        const fpt = { x: fwx.wx, y: fwx.wy };
        const ts = useToolStore.getState().state;
        const minSpacing = ts.freehandMinSpacingFt > 0 ? ts.freehandMinSpacingFt : 0.5;
        const pts = ts.drawingPoints;
        const last = pts.length > 0 ? pts[pts.length - 1] : null;
        if (!last || Math.hypot(fpt.x - last.x, fpt.y - last.y) >= minSpacing) {
          useToolStore.getState().addDrawingPoint(fpt);
        }
        return;
      }

      // Phase 8 §6 — feature-hover tooltip + bridge into
      // `useUIStore.hoveredFeatureId`. We hit-test the
      // cursor (lock-aware via the existing helper),
      // promote the result into the shared hover state for
      // the AI sidebar's bidirectional bridge, and drive
      // the Tooltip provider with a per-feature content
      // builder.
      updateFeatureHover(sx, sy, e.clientX, e.clientY);

      const worldPt = getSnappedWorld(sx, sy);

      // Slice 230 — Area-label drag update
      if (areaLabelDragRef.current) {
        const { annotationId, startWorld, startPosition } = areaLabelDragRef.current;
        const { wx, wy } = screenToDrawingWorld(sx, sy);
        useAnnotationStore.getState().updateAnnotation(annotationId, {
          position: { x: startPosition.x + (wx - startWorld.x), y: startPosition.y + (wy - startWorld.y) },
        } as Partial<AreaAnnotation>);
        setCursorStyle('grabbing');
        return;
      }

      // Label drag update
      if (labelDragRef.current) {
        const { featureId, labelId, startWorld, startOffset, siblings } = labelDragRef.current;
        const { wx, wy } = screenToDrawingWorld(sx, sy);
        const dx = wx - startWorld.x;
        const dy = wy - startWorld.y;
        useDrawingStore.getState().updateTextLabel(featureId, labelId, {
          offset: { x: startOffset.x + dx, y: startOffset.y + dy },
          userPositioned: true,
        });
        // §14 — move grouped sibling labels by the same delta.
        if (siblings) {
          for (const sib of siblings) {
            useDrawingStore.getState().updateTextLabel(featureId, sib.labelId, {
              offset: { x: sib.startOffset.x + dx, y: sib.startOffset.y + dy },
              userPositioned: true,
            });
          }
        }
        return;
      }

      // Slice 228 — Cert / notes corner-resize update
      if (tbResizeRef.current) {
        const r = tbResizeRef.current;
        const { zoom } = useViewportStore.getState();
        const doc      = useDrawingStore.getState().document;
        const inchToPx = zoom * (doc.settings.drawingScale ?? 50);
        const dScreenX = sx - r.startSX;
        const next = r.startWidthIn + dScreenX / inchToPx;
        // Floor 1.0", ceiling 8.0" so the block stays usable + on-sheet
        // (the render path already clamps the visible width to the
        // per-block fraction of paper width — pw * 0.32 for cert,
        // pw * 0.28 for notes — so this is a stored-value floor/cap).
        r.liveWidthIn = Math.max(1.0, Math.min(next, 8.0));
        setCursorStyle('nwse-resize');
        return;
      }

      // Title-block overlay element drag update
      if (tbDragRef.current) {
        const tbDrag = tbDragRef.current;
        const { zoom }  = useViewportStore.getState();
        const doc       = useDrawingStore.getState().document;
        const inchToPx  = zoom * (doc.settings.drawingScale ?? 50);
        const dScreenX  = sx - tbDrag.startSX;
        const dScreenY  = sy - tbDrag.startSY;
        tbDrag.livePosX = tbDrag.origPosX + dScreenX / inchToPx;
        // Slice 227 — cert + notes use TOP-LEFT-anchored y (screen-down ⇒
        // paper-y increases). Title-block family uses BOTTOM-LEFT
        // (screen-down ⇒ paper-y decreases).
        const isTLanchored = tbDrag.element === 'certification' || tbDrag.element === 'notes';
        tbDrag.livePosY = isTLanchored
          ? tbDrag.origPosY + dScreenY / inchToPx
          : tbDrag.origPosY - dScreenY / inchToPx;
        setCursorStyle('grabbing');
        return;
      }

      // Grab-node rotate drag — spin the selection live as the node follows
      // the cursor (Shift snaps to 15°), with a degree readout near the node.
      if (rotateGrabRef.current) {
        const grab = rotateGrabRef.current;
        const { wx, wy } = screenToDrawingWorld(sx, sy);
        const curAngle = Math.atan2(wy - grab.pivot.y, wx - grab.pivot.x);
        let delta = curAngle - grab.startAngle;
        if (e.shiftKey) {
          const step = Math.PI / 12; // 15°
          delta = Math.round(delta / step) * step;
        }
        for (const [id, orig] of grab.originals) {
          const newF = transformFeature(orig, (p) => rotate(p, grab.pivot, delta));
          useDrawingStore.getState().updateFeatureGeometry(id, newF.geometry);
        }
        const deg = normalizeDeg((delta * 180) / Math.PI);
        setHud({
          sx: sx + 18,
          sy: sy - 10,
          lines: [`Rotation: ${deg.toFixed(1)}°`, e.shiftKey ? 'Snapping 15° (Shift)' : 'Hold Shift = snap 15°'],
        });
        setCursorStyle('grabbing');
        return;
      }

      // Interactive rotate/scale preview — cursor drives the transformation
      if (interactiveOpRef.current) {
        const op = interactiveOpRef.current;
        const { wx: curWx, wy: curWy } = screenToDrawingWorld(sx, sy);
        const cursorVec = { x: curWx - op.pivot.x, y: curWy - op.pivot.y };

        if (op.type === 'ROTATE') {
          const currentAngle = Math.atan2(cursorVec.y, cursorVec.x);
          const deltaAngle = currentAngle - op.baseAngle;
          for (const [id, orig] of op.originals) {
            const newF = transformFeature(orig, (p) => rotate(p, op.pivot, deltaAngle));
            useDrawingStore.getState().updateFeatureGeometry(id, newF.geometry);
          }
          const deg = (deltaAngle * 180) / Math.PI;
          setInteractivePanel((prev) =>
            prev ? { ...prev, currentAngleDeg: deg } : { type: 'ROTATE', currentAngleDeg: deg, currentFactor: 1 }
          );
        } else {
          const curDist = Math.hypot(cursorVec.x, cursorVec.y);
          const factor = op.baseDist > 0 ? curDist / op.baseDist : 1;
          for (const [id, orig] of op.originals) {
            const newF = transformFeature(orig, (p) => scale(p, op.pivot, factor));
            useDrawingStore.getState().updateFeatureGeometry(id, newF.geometry);
          }
          setInteractivePanel((prev) =>
            prev ? { ...prev, currentFactor: factor } : { type: 'SCALE', currentAngleDeg: 0, currentFactor: factor }
          );
        }
        setCursorStyle('crosshair');
        return;
      }

      // Grip drag update
      if (gripDragRef.current) {
        const { featureId, vertexIndex } = gripDragRef.current;
        const feature = useDrawingStore.getState().getFeature(featureId);
        if (feature) {
          // Interactive image rotation (rotate-handle drag): spin around
          // the image center so the grabbed handle follows the cursor.
          if (gripDragRef.current.type === 'ROTATE') {
            // Images never snap to survey geometry — clear any snap the shared
            // getSnappedWorld computed this move so no stray glyph shows.
            snapResultRef.current = null;
            const session = imageRotateRef.current;
            const startImg = gripStartRef.current?.geometry.image;
            if (session && startImg) {
              const world = screenToDrawingWorld(sx, sy);
              const cur = Math.atan2(world.wy - session.center.y, world.wx - session.center.x);
              let newRot = session.startRotation + (cur - session.refAngle);
              if (e.shiftKey) {
                const step = Math.PI / 12; // snap to 15°
                newRot = Math.round(newRot / step) * step;
              }
              const rotated = setImageRotationAroundCenter(startImg, newRot);
              useDrawingStore.getState().updateFeatureGeometry(featureId, { ...feature.geometry, image: rotated });
              const deg = normalizeDeg((newRot * 180) / Math.PI);
              setHud({
                sx: sx + 18,
                sy: sy - 10,
                lines: [`Rotation: ${deg.toFixed(1)}°`, e.shiftKey ? 'Snapping 15° (Shift)' : 'Hold Shift = snap 15°'],
              });
            }
            return;
          }
          const geom = { ...feature.geometry };
          switch (geom.type) {
            case 'IMAGE': {
              // IMAGE resize: 8 grips — 0=BL, 1=BR, 2=TR, 3=TL, 4=Bottom-mid,
              // 5=Right-mid, 6=Top-mid, 7=Left-mid. We work in the image's
              // local (un-rotated) frame so resize stays correct at any
              // rotation: BL=(0,0), TR=(w,h). The opposite edge/corner is
              // held fixed and the new bottom-left is mapped back to world.
              const startImg = gripStartRef.current?.geometry.image;
              if (geom.image && startImg) {
                // Images never snap to survey geometry: resize follows the RAW
                // cursor so a corner can't jump to a distant point — and clear
                // any snap glyph the shared getSnappedWorld set this move (this
                // was the stray "orange" marker that appeared away from the
                // image during a resize).
                snapResultRef.current = null;
                const w0 = startImg.width;
                const h0 = startImg.height;
                const rawWorld = screenToDrawingWorld(sx, sy);
                const lc = worldToImageLocal(startImg, { x: rawWorld.wx, y: rawWorld.wy });
                let newW: number;
                let newH: number;
                switch (vertexIndex) {
                  case 0: newW = w0 - lc.x; newH = h0 - lc.y; break; // BL
                  case 1: newW = lc.x;      newH = h0 - lc.y; break; // BR
                  case 2: newW = lc.x;      newH = lc.y;      break; // TR
                  case 3: newW = w0 - lc.x; newH = lc.y;      break; // TL
                  case 4: newW = w0;        newH = h0 - lc.y; break; // Bottom-mid
                  case 5: newW = lc.x;      newH = h0;        break; // Right-mid
                  case 6: newW = w0;        newH = lc.y;      break; // Top-mid
                  case 7: newW = w0 - lc.x; newH = h0;        break; // Left-mid
                  default: newW = w0; newH = h0;
                }
                newW = Math.max(newW, 0.1);
                newH = Math.max(newH, 0.1);

                // Aspect-ratio rules:
                //   • CORNER grips (0–3) keep the original proportions by
                //     DEFAULT — drag a corner to scale the image uniformly.
                //   • EDGE grips (4–7: top/bottom/left/right mids) stretch
                //     freely (distort) by default.
                //   • Holding Ctrl forces proportions on ANY grip.
                const isCorner = vertexIndex >= 0 && vertexIndex <= 3;
                const isWidthEdge = vertexIndex === 5 || vertexIndex === 7;   // right / left mid
                const isHeightEdge = vertexIndex === 4 || vertexIndex === 6;  // bottom / top mid
                const lockAspect = isCorner || e.ctrlKey;
                if (lockAspect && w0 > 0 && h0 > 0) {
                  const aspect = w0 / h0;
                  if (isWidthEdge) {
                    newH = newW / aspect;          // a side grip drives width
                  } else if (isHeightEdge) {
                    newW = newH * aspect;          // a top/bottom grip drives height
                  } else {
                    // corner: whichever axis the cursor pushed harder drives
                    if (newW / w0 >= newH / h0) newH = newW / aspect;
                    else newW = newH * aspect;
                  }
                }

                // New bottom-left in the local frame, derived from which edge
                // stays fixed for this grip. For EDGE grips the perpendicular
                // axis is centred about the fixed edge so an aspect-locked side
                // drag grows symmetrically; with no lock the perpendicular
                // dimension is unchanged and the centring is a no-op (identical
                // to the prior free-stretch behaviour).
                let blX: number;
                let blY: number;
                switch (vertexIndex) {
                  case 0: blX = w0 - newW;         blY = h0 - newH;         break; // fixed TR
                  case 1: blX = 0;                 blY = h0 - newH;         break; // fixed TL
                  case 2: blX = 0;                 blY = 0;                 break; // fixed BL
                  case 3: blX = w0 - newW;         blY = 0;                 break; // fixed BR
                  case 4: blX = w0 / 2 - newW / 2; blY = h0 - newH;         break; // bottom-mid: top fixed
                  case 5: blX = 0;                 blY = h0 / 2 - newH / 2; break; // right-mid: left fixed
                  case 6: blX = w0 / 2 - newW / 2; blY = 0;                 break; // top-mid: bottom fixed
                  case 7: blX = w0 - newW;         blY = h0 / 2 - newH / 2; break; // left-mid: right fixed
                  default: blX = 0; blY = 0;
                }
                const newPos = imageLocalToWorld(startImg, { x: blX, y: blY });
                geom.image = { ...geom.image, position: newPos, width: newW, height: newH, rotation: startImg.rotation };
              }
              break;
            }
            case 'POINT':
              geom.point = worldPt;
              break;
            case 'LINE':
              if (vertexIndex === 0) geom.start = worldPt;
              else geom.end = worldPt;
              break;
            case 'POLYLINE':
            case 'POLYGON': {
              const verts = [...(geom.vertices ?? [])];
              verts[vertexIndex] = worldPt;
              geom.vertices = verts;
              break;
            }
            case 'CIRCLE': {
              if (geom.circle) {
                const c = { ...geom.circle };
                if (vertexIndex === 0) {
                  // Dragging center: move the whole circle
                  c.center = worldPt;
                } else {
                  // Dragging a cardinal point: adjust radius
                  c.radius = Math.hypot(worldPt.x - c.center.x, worldPt.y - c.center.y);
                }
                geom.circle = c;
              }
              break;
            }
            case 'ELLIPSE': {
              if (geom.ellipse) {
                const e = { ...geom.ellipse };
                if (vertexIndex === 0) {
                  // Dragging center: move the whole ellipse
                  e.center = worldPt;
                } else if (vertexIndex === 1 || vertexIndex === 3) {
                  // Dragging X-axis endpoints: adjust radiusX
                  const cosR = Math.cos(-e.rotation);
                  const sinR = Math.sin(-e.rotation);
                  const dx = worldPt.x - e.center.x;
                  const dy = worldPt.y - e.center.y;
                  const localX = dx * cosR - dy * sinR;
                  e.radiusX = Math.max(0.01, Math.abs(localX));
                } else {
                  // Dragging Y-axis endpoints: adjust radiusY
                  const cosR = Math.cos(-e.rotation);
                  const sinR = Math.sin(-e.rotation);
                  const dx = worldPt.x - e.center.x;
                  const dy = worldPt.y - e.center.y;
                  const localY = dx * sinR + dy * cosR;
                  e.radiusY = Math.max(0.01, Math.abs(localY));
                }
                geom.ellipse = e;
              }
              break;
            }
            case 'ARC': {
              if (geom.arc) {
                const a = { ...geom.arc };
                if (vertexIndex === 0) {
                  // Dragging center: move the whole arc
                  a.center = worldPt;
                } else if (vertexIndex === 1) {
                  // Dragging start point: adjust startAngle and radius
                  a.radius = Math.hypot(worldPt.x - a.center.x, worldPt.y - a.center.y);
                  a.startAngle = Math.atan2(worldPt.y - a.center.y, worldPt.x - a.center.x);
                } else if (vertexIndex === 3) {
                  // Dragging end point: adjust endAngle and radius
                  a.radius = Math.hypot(worldPt.x - a.center.x, worldPt.y - a.center.y);
                  a.endAngle = Math.atan2(worldPt.y - a.center.y, worldPt.x - a.center.x);
                } else if (vertexIndex === 2) {
                  // Dragging mid point: adjust radius
                  a.radius = Math.hypot(worldPt.x - a.center.x, worldPt.y - a.center.y);
                }
                geom.arc = a;
              }
              break;
            }
            case 'SPLINE': {
              if (geom.spline) {
                const s = { ...geom.spline, controlPoints: [...geom.spline.controlPoints] };
                const dragType = gripDragRef.current?.type;
                if (dragType === 'SPLINE_FIT') {
                  // Dragging a fit point (on-curve point at index i*3):
                  // Move the fit point and its adjacent handles by the same delta
                  const oldPt = s.controlPoints[vertexIndex];
                  const dx = worldPt.x - oldPt.x;
                  const dy = worldPt.y - oldPt.y;
                  s.controlPoints[vertexIndex] = worldPt;
                  // Move adjacent left handle
                  if (vertexIndex > 0) {
                    const lh = s.controlPoints[vertexIndex - 1];
                    s.controlPoints[vertexIndex - 1] = { x: lh.x + dx, y: lh.y + dy };
                  }
                  // Move adjacent right handle
                  if (vertexIndex + 1 < s.controlPoints.length) {
                    const rh = s.controlPoints[vertexIndex + 1];
                    s.controlPoints[vertexIndex + 1] = { x: rh.x + dx, y: rh.y + dy };
                  }
                } else if (vertexIndex >= 0 && vertexIndex < s.controlPoints.length) {
                  // Dragging a handle endpoint: just move that control point
                  s.controlPoints[vertexIndex] = worldPt;
                }
                geom.spline = s;
              }
              break;
            }
          }
          useDrawingStore.getState().updateFeatureGeometry(featureId, geom);

          // While resizing an image, float a hint at the cursor with the live
          // size and the aspect rule for the grip being dragged: corners keep
          // proportions, edges distort, and Ctrl locks proportions on any grip.
          if (geom.type === 'IMAGE' && geom.image) {
            const isCorner = vertexIndex >= 0 && vertexIndex <= 3;
            const lines = [`${geom.image.width.toFixed(1)} × ${geom.image.height.toFixed(1)} ft`];
            if (isCorner) {
              lines.push('Proportional (corner)');
            } else {
              lines.push(e.ctrlKey ? 'Aspect locked (Ctrl)' : 'Stretch · Ctrl = keep aspect');
            }
            setHud({ sx: sx + 18, sy: sy - 10, lines });
          }
        }
        return; // actively dragging a grip — skip hover/move logic
      }

      // Image body-drag: float a translucent ghost at the cursor so the
      // surveyor sees where the image will land. The real image stays put until
      // release (so origin + target are both visible). Starts after a few
      // pixels of travel so a plain click stays a select.
      if (imageBodyDragRef.current && !gripDragRef.current) {
        // Images never snap — drop any snap glyph the shared getSnappedWorld
        // computed so the move reads cleanly.
        snapResultRef.current = null;
        const drag = imageBodyDragRef.current;
        const down = mouseDownPosRef.current;
        const movedPx = down ? Math.hypot(sx - down.x, sy - down.y) : 999;
        if (drag.moved || movedPx > 3) {
          drag.moved = true;
          const cur = screenToDrawingWorld(sx, sy);
          updateImageGhost(drag.original, cur.wx - drag.startWorld.x, cur.wy - drag.startWorld.y);
          setHud({ sx: sx + 18, sy: sy - 10, lines: ['Drag to place — release to drop'] });
        }
        return;
      }

      // RO tool live-follow on a single image (no button held): the image
      // spins to track the cursor around its center until the next click.
      if (useToolStore.getState().state.activeTool === 'ROTATE' && imageRotateRef.current?.viaTool) {
        const session = imageRotateRef.current;
        const feature = useDrawingStore.getState().getFeature(session.featureId);
        const startImg = session.before.geometry.image;
        if (feature && startImg) {
          const world = screenToDrawingWorld(sx, sy);
          const cur = Math.atan2(world.wy - session.center.y, world.wx - session.center.x);
          let newRot = session.startRotation + (cur - session.refAngle);
          if (e.shiftKey) {
            const step = Math.PI / 12; // 15°
            newRot = Math.round(newRot / step) * step;
          }
          const rotated = setImageRotationAroundCenter(startImg, newRot);
          useDrawingStore.getState().updateFeatureGeometry(session.featureId, { ...feature.geometry, image: rotated });
          useToolStore.getState().setPreviewPoint({ x: world.wx, y: world.wy });
          const deg = normalizeDeg((newRot * 180) / Math.PI);
          setHud({
            sx: sx + 18,
            sy: sy - 10,
            lines: [`Rotation: ${deg.toFixed(1)}°`, e.shiftKey ? 'Snapping 15° (Shift)' : 'Click to set · Shift = snap 15°'],
          });
        }
        return;
      }

      // Element drag-to-move in SELECT mode
      if (dragFeatureRef.current && !gripDragRef.current) {
        const { featureIds, startWorld, originals } = dragFeatureRef.current;
        const currentWorld = screenToDrawingWorld(sx, sy);
        const dx = currentWorld.wx - startWorld.x;
        const dy = currentWorld.wy - startWorld.y;
        // Only start visual drag after a small threshold to distinguish click from drag
        if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) {
          for (const id of featureIds) {
            const orig = originals.get(id);
            if (!orig) continue;
            const translated = transformFeature(orig, (pt) => translate(pt, dx, dy));
            useDrawingStore.getState().updateFeatureGeometry(id, translated.geometry);
          }
        }
      }

      useToolStore.getState().setPreviewPoint(worldPt);
      useViewportStore.getState().setCursorWorld(worldPt);

      // Update hover state for ALL tools — shows highlighted element under cursor
      if (!isPanningRef.current && !dragFeatureRef.current && !tbDragRef.current) {
        // Check TB element hover (SELECT tool only)
        const tbHover = useToolStore.getState().state.activeTool === 'SELECT' ? hitTestTBElement(sx, sy) : null;
        if (tbHover !== hoveredTBElemRef.current) {
          hoveredTBElemRef.current = tbHover;
          // Sync to selection store so LayerPanel can highlight SURVEY-INFO layer
          useSelectionStore.getState().setHoveredTBElem(tbHover);
        }
        if (tbHover) {
          // Show 'text' cursor when hovering over an editable field, 'grab' for drag-only elements
          const fieldHover = (tbHover === 'titleBlock' || tbHover === 'signatureBlock')
            ? hitTestTBField(sx, sy)
            : null;
          setCursorStyle(fieldHover ? 'text' : 'grab');
        }

        // Unified hover: hovering a point's marker OR any of its labels
        // (name / description / elevation / coordinates) lights up the
        // whole group together. The owning feature drives the highlight,
        // so the marker glows and every label of that feature highlights
        // at once — which keeps dense point clouds legible (you can tell
        // which name + code belongs to which marker). Labels render on
        // top, so a label hit takes priority for the owning feature.
        const labelHover = hitTestLabel(sx, sy);
        const hit = hitTest(sx, sy);
        const hoverFeatureId = labelHover?.featureId ?? hit;
        const newLabelKey = labelHover ? labelHover.key : null;
        if (hoverFeatureId !== hoveredIdRef.current || newLabelKey !== hoveredLabelKeyRef.current) {
          const featureChanged = hoverFeatureId !== hoveredIdRef.current;
          hoveredIdRef.current = hoverFeatureId;
          hoveredLabelKeyRef.current = newLabelKey;
          // Drives LayerPanel per-layer + per-item highlighting too.
          useSelectionStore.getState().setHovered(hoverFeatureId);
          // Re-render immediately so label colors track the marker glow.
          if (featureChanged && pixiRef.current?.app) {
            renderLabels();
            renderTextFeatures();
          }
        }
        // Update cursor style for SELECT tool
        if (useToolStore.getState().state.activeTool === 'SELECT') {
          if (!gripDragRef.current && !tbHover) {
            // Test grips/handles whenever something is selected — the
            // image rotation handle floats off the box, so it can be hot
            // even when the cursor isn't over the feature body.
            const onGrip = useSelectionStore.getState().selectedIds.size > 0 ? hitTestGrip(sx, sy) : null;
            if (onGrip) {
              // Image grips get a directional resize cursor so the
              // surveyor knows the corner/edge is draggable to resize.
              const gripFeat = useDrawingStore.getState().getFeature(onGrip.featureId);
              setCursorStyle(
                gripFeat?.geometry.type === 'IMAGE'
                  ? imageGripCursor(onGrip.vertexIndex, gripFeat.geometry.image)
                  : 'move',
              );
            } else if (labelHover) {
              // Hovering over a label: show grab cursor
              setCursorStyle('grab');
            } else if (hitTestAreaLabel(sx, sy)) {
              // Slice 230 — area-label annotations are draggable too.
              setCursorStyle('grab');
            } else if (hitTestTBResizeCorner(sx, sy)) {
              // Slice 228 — cert / notes BR-corner resize handle.
              setCursorStyle('nwse-resize');
            } else if (hit) {
              // Hovering a selectable element. It's NOT drag-to-move
              // (use the Move tool), so show a pointer, not a grab hand.
              setCursorStyle('pointer');
            } else {
              // Hovering over empty canvas: default cursor
              setCursorStyle('default');
            }
          }
        } else if (
          useToolStore.getState().state.activeTool === 'ROTATE' &&
          !rotateGrabRef.current &&
          rotateHandleRef.current &&
          Math.hypot(sx - rotateHandleRef.current.sx, sy - rotateHandleRef.current.sy) <= 12
        ) {
          // Hovering the selection rotate grab-node — show it's grabbable.
          setCursorStyle('grab');
        } else if (useToolStore.getState().state.activeTool === 'ERASE') {
          // Erase tool: yellow when nothing under cursor, red when hovering erasable element
          setCursorStyle(hit ? SVG_CURSOR_ERASE_ACTIVE : SVG_CURSOR_ERASE_IDLE);
        } else if (hit && !useToolStore.getState().state.activeTool.startsWith('DRAW_')) {
          // For modification tools: show pointer cursor when hovering a selectable element
          setCursorStyle('pointer');
        } else if (!tbHover) {
          const cursor = TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? SVG_CURSOR_CROSSHAIR;
          if (!isPanningRef.current) setCursorStyle(cursor);
        }
      } else if (isPanningRef.current) {
        if (hoveredLabelKeyRef.current !== null) {
          hoveredLabelKeyRef.current = null;
        }
        if (hoveredIdRef.current !== null) {
          hoveredIdRef.current = null;
          useSelectionStore.getState().setHovered(null);
        }
        if (hoveredTBElemRef.current !== null) {
          hoveredTBElemRef.current = null;
          useSelectionStore.getState().setHoveredTBElem(null);
        }
      }

      // Box select: update end point
      const toolState = useToolStore.getState().state;
      if (toolState.isBoxSelecting && toolState.boxStart) {
        useToolStore.getState().setBoxSelect(toolState.boxStart, { x: sx, y: sy }, true);
      }

      // Update snap label
      const snap = snapResultRef.current;
      if (snap) {
        const { sx: lx, sy: ly } = useViewportStore.getState().worldToScreen(snap.point.x, snap.point.y);
        setSnapLabel({ sx: lx, sy: ly, text: SNAP_LABEL[snap.type] ?? snap.type });
      } else {
        setSnapLabel(null);
      }

      // Update floating HUD with operation values
      const ts = useToolStore.getState().state;
      const prefs = useDrawingStore.getState().document.settings.displayPreferences ?? DEFAULT_DISPLAY_PREFERENCES;
      const hudLines: string[] = [];
      if (ts.activeTool === 'DRAW_LINE' || ts.activeTool === 'DRAW_POLYLINE') {
        if (ts.drawingPoints.length > 0) {
          const lastPt = ts.drawingPoints[ts.drawingPoints.length - 1];
          const dx = worldPt.x - lastPt.x;
          const dy = worldPt.y - lastPt.y;
          const dist = Math.hypot(dx, dy);
          const mathAngleRad = Math.atan2(dy, dx);
          hudLines.push(`Len: ${formatDistance(dist, prefs)}`);
          hudLines.push(`Bearing: ${formatAngle(mathAngleRad, prefs, 'BEARING')}`);
          hudLines.push(`ΔN: ${formatDistance(Math.abs(dy), prefs)}${dy >= 0 ? ' N' : ' S'}  ΔE: ${formatDistance(Math.abs(dx), prefs)}${dx >= 0 ? ' E' : ' W'}`);
        } else {
          const coords = formatCoordinates(worldPt.x, worldPt.y, prefs);
          hudLines.push(`${coords.label1}: ${coords.value1}`);
          hudLines.push(`${coords.label2}: ${coords.value2}`);
        }
      } else if (ts.activeTool === 'MOVE' && ts.basePoint) {
        const dx = worldPt.x - ts.basePoint.x;
        const dy = worldPt.y - ts.basePoint.y;
        hudLines.push(`ΔN: ${formatDistance(Math.abs(dy), prefs)}${dy >= 0 ? ' N' : ' S'}`);
        hudLines.push(`ΔE: ${formatDistance(Math.abs(dx), prefs)}${dx >= 0 ? ' E' : ' W'}`);
        hudLines.push(`Dist: ${formatDistance(Math.hypot(dx, dy), prefs)}`);
      } else if (ts.activeTool === 'ROTATE' && ts.rotateCenter) {
        const dx = worldPt.x - ts.rotateCenter.x;
        const dy = worldPt.y - ts.rotateCenter.y;
        // Survey azimuth from north, clockwise
        let azimuth = 90 - (Math.atan2(dy, dx) * 180 / Math.PI);
        azimuth = ((azimuth % 360) + 360) % 360;
        hudLines.push(`Bearing: ${formatSurveyAngle(azimuth, prefs)}`);
        hudLines.push(`Radius: ${formatDistance(Math.hypot(dx, dy), prefs)}`);
      } else if (ts.activeTool === 'SCALE' && ts.basePoint) {
        const dist = Math.hypot(worldPt.x - ts.basePoint.x, worldPt.y - ts.basePoint.y);
        hudLines.push(`Radius: ${formatDistance(dist, prefs)}`);
      } else if (
        (ts.activeTool === 'DRAW_RECTANGLE' || ts.activeTool === 'DRAW_CIRCLE' ||
         ts.activeTool === 'DRAW_REGULAR_POLYGON') &&
        ts.drawingPoints.length > 0
      ) {
        const origin = ts.drawingPoints[0];
        const dx = worldPt.x - origin.x;
        const dy = worldPt.y - origin.y;
        const r = Math.hypot(dx, dy);
        if (ts.activeTool === 'DRAW_RECTANGLE') {
          hudLines.push(`W: ${formatDistance(Math.abs(dx), prefs)}`);
          hudLines.push(`H: ${formatDistance(Math.abs(dy), prefs)}`);
        } else {
          hudLines.push(`Radius: ${formatDistance(r, prefs)}`);
        }
      } else if (ts.activeTool === 'DRAW_CIRCLE_EDGE' && ts.drawingPoints.length > 0) {
        const p1 = ts.drawingPoints[0];
        const diameter = Math.hypot(worldPt.x - p1.x, worldPt.y - p1.y);
        hudLines.push(`Diameter: ${formatDistance(diameter, prefs)}`);
        hudLines.push(`Radius: ${formatDistance(diameter / 2, prefs)}`);
      } else if (
        (ts.activeTool === 'DRAW_ELLIPSE' || ts.activeTool === 'DRAW_ELLIPSE_EDGE') &&
        ts.drawingPoints.length > 0
      ) {
        const p1 = ts.drawingPoints[0];
        if (ts.activeTool === 'DRAW_ELLIPSE') {
          hudLines.push(`Semi-X: ${formatDistance(Math.abs(worldPt.x - p1.x), prefs)}`);
          hudLines.push(`Semi-Y: ${formatDistance(Math.abs(worldPt.y - p1.y), prefs)}`);
        } else {
          hudLines.push(`Width: ${formatDistance(Math.abs(worldPt.x - p1.x), prefs)}`);
          hudLines.push(`Height: ${formatDistance(Math.abs(worldPt.y - p1.y), prefs)}`);
        }
      }

      if (hudLines.length > 0) {
        setHud({ sx: sx + 18, sy: sy - 10, lines: hudLines });
      } else {
        setHud(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // rAF-coalesced wrapper for the React onMouseMove. Stores the latest cursor
  // primitives and runs processMouseMove at most once per frame.
  const mouseMoveRafRef = useRef<number | null>(null);
  const latestMoveRef = useRef<{
    clientX: number; clientY: number; shiftKey: boolean; ctrlKey: boolean;
  } | null>(null);
  const handleMouseMove = useCallback(
    (ev: React.MouseEvent<HTMLCanvasElement>) => {
      // Capture only the primitives processMouseMove reads — never retain the
      // React event across the rAF boundary.
      latestMoveRef.current = {
        clientX: ev.clientX, clientY: ev.clientY,
        shiftKey: ev.shiftKey, ctrlKey: ev.ctrlKey,
      };
      if (mouseMoveRafRef.current !== null) return; // a frame is already queued
      mouseMoveRafRef.current = requestAnimationFrame(() => {
        mouseMoveRafRef.current = null;
        const m = latestMoveRef.current;
        if (m) processMouseMove(m);
      });
    },
    [processMouseMove],
  );

  const handleMouseUp = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      if (e.button === 1 || (e.button === 0 && isMiddleMouseRef.current)) {
        isPanningRef.current = false;
        isMiddleMouseRef.current = false;
        setCursorStyle(isSpaceDownRef.current ? 'grab' : (TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'default'));
        return;
      }

      if (e.button !== 0) return;

      // Any left-button release ends an active manipulation, so restore the
      // rotation HUD's pointer interactivity (it was made transparent while a
      // grip / body / rotate drag was in flight).
      setManipulating(false);

      // Slice W11 — DRAW_FREEHAND pointer-up commits the
      // captured stroke as a POLYLINE feature. The current
      // drawStyle (color / opacity / lineWeight / lineType)
      // flows through createFeature. When the surveyor has
      // `freehandSmooth` on, the raw stroke runs through
      // Chaikin's corner-cutting algorithm before commit so
      // hand-drawn strokes read as smooth curves rather than
      // jagged polylines.
      if (freehandActiveRef.current) {
        freehandActiveRef.current = false;
        const ts = useToolStore.getState().state;
        const captured = [...ts.drawingPoints];
        useToolStore.getState().clearDrawingPoints();
        if (captured.length >= 2) {
          const decimated = decimateByMinSpacing(captured, ts.freehandMinSpacingFt);
          const finalPts = ts.freehandSmooth ? chaikinSmooth(decimated, 2) : decimated;
          if (finalPts.length >= 2) {
            const feature = createFeature('POLYLINE', finalPts);
            if (feature) {
              const labelled = withAutoLabels(feature);
              useDrawingStore.getState().addFeature(labelled);
              useUndoStore.getState().pushUndo(makeAddFeatureEntry(labelled));
            }
          }
        }
        return;
      }

      // End a "Move Page" drag (paperOrigin already updated live).
      if (paperDragRef.current) {
        paperDragRef.current = null;
        setCursorStyle('move');
        return;
      }

      // Commit a grab-node rotate drag — one undo entry for the whole spin.
      if (rotateGrabRef.current) {
        const grab = rotateGrabRef.current;
        rotateGrabRef.current = null;
        const ops: { type: 'MODIFY_FEATURE'; data: { id: string; before: Feature; after: Feature } }[] = [];
        for (const [id, before] of grab.originals) {
          const after = useDrawingStore.getState().getFeature(id);
          if (after) ops.push({ type: 'MODIFY_FEATURE', data: { id, before, after } });
        }
        if (ops.length > 0) useUndoStore.getState().pushUndo(makeBatchEntry('Rotate', ops));
        setHud(null);
        setCursorStyle(TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'default');
        return;
      }

      const toolState = useToolStore.getState().state;
      const rect = canvasRef.current!.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      // Image body-drag commit: drop the image at the cursor (translate by the
      // drag delta) and record ONE undo entry. A press that never passed the
      // drag threshold is just a select — no move, no undo.
      if (imageBodyDragRef.current) {
        const { featureId, startWorld, original, moved } = imageBodyDragRef.current;
        imageBodyDragRef.current = null;
        destroyImageGhost();
        setHud(null);
        if (moved && original.geometry.image) {
          const upWorld = screenToDrawingWorld(sx, sy);
          const dx = upWorld.wx - startWorld.x;
          const dy = upWorld.wy - startWorld.y;
          if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9) {
            const movedFeat = transformFeature(original, (p) => translate(p, dx, dy));
            useDrawingStore.getState().updateFeatureGeometry(featureId, movedFeat.geometry);
            const after = useDrawingStore.getState().getFeature(featureId);
            if (after) {
              useUndoStore.getState().pushUndo(
                makeBatchEntry('Move image', [
                  { type: 'MODIFY_FEATURE', data: { id: featureId, before: original, after } },
                ]),
              );
            }
          }
        }
        setCursorStyle(hitTest(sx, sy) ? 'grab' : 'default');
        return;
      }

      // PAN tool: stop panning. A click that didn't drag (no real
      // movement) on empty canvas clears the current selection —
      // panning itself never touches the selection, but the surveyor
      // still expects "click off to deselect" to work while panning.
      if (toolState.activeTool === 'PAN') {
        isPanningRef.current = false;
        setCursorStyle('grab');
        const down = mouseDownPosRef.current;
        const moved = down ? Math.hypot(sx - down.x, sy - down.y) : 0;
        if (moved < 4 && !hitTest(sx, sy) && useSelectionStore.getState().selectedIds.size > 0) {
          useSelectionStore.getState().deselectAll();
        }
        return;
      }

      // Slice 230 — Commit area-label drag.
      if (areaLabelDragRef.current) {
        areaLabelDragRef.current = null;
        setCursorStyle(TOOL_CURSORS[toolState.activeTool] ?? 'default');
        return;
      }

      // Commit label drag
      if (labelDragRef.current) {
        labelDragRef.current = null;
        setCursorStyle(TOOL_CURSORS[toolState.activeTool] ?? 'default');
        return;
      }

      // Slice 228 — Commit cert / notes corner resize.
      if (tbResizeRef.current) {
        const { element, liveWidthIn, startWidthIn } = tbResizeRef.current;
        if (Math.abs(liveWidthIn - startWidthIn) > 0.01) {
          const ts = useTemplateStore.getState();
          if (element === 'certification') {
            ts.updateActiveTemplate({
              certification: { ...ts.activeTemplate.certification, width: liveWidthIn },
            });
          } else {
            ts.updateActiveTemplate({
              standardNotes: { ...ts.activeTemplate.standardNotes, width: liveWidthIn },
            });
          }
        }
        tbResizeRef.current = null;
        setCursorStyle('default');
        return;
      }

      // Commit title-block element drag
      if (tbDragRef.current) {
        const { element, livePosX, livePosY, origPosX, origPosY } = tbDragRef.current;
        const moved = Math.abs(livePosX - origPosX) > 0.01 || Math.abs(livePosY - origPosY) > 0.01;
        if (moved) {
          const pos = { x: livePosX, y: livePosY };
          if (element === 'northArrow')       useDrawingStore.getState().updateTitleBlock({ northArrowPos: pos });
          if (element === 'titleBlock')       useDrawingStore.getState().updateTitleBlock({ titleBlockPos: pos });
          if (element === 'scaleBar')         useDrawingStore.getState().updateTitleBlock({ scaleBarPos: pos });
          if (element === 'signatureBlock')   useDrawingStore.getState().updateTitleBlock({ signatureBlockPos: pos });
          if (element === 'officialSealLabel')useDrawingStore.getState().updateTitleBlock({ officialSealLabelPos: pos });
          // Slice 227 — cert + notes persist into the active template
          // (not the drawing's titleBlock settings) since they're owned
          // by the template store.
          if (element === 'certification') {
            const ts = useTemplateStore.getState();
            ts.updateActiveTemplate({
              certification: { ...ts.activeTemplate.certification, position: pos },
            });
          }
          if (element === 'notes') {
            const ts = useTemplateStore.getState();
            ts.updateActiveTemplate({
              standardNotes: { ...ts.activeTemplate.standardNotes, position: pos },
            });
          }
        } else if (element === 'titleBlock' || element === 'signatureBlock') {
          // Single click (no drag) on the title/signature block → open field editor
          const fieldHit = hitTestTBField(sx, sy);
          if (fieldHit) {
            // The field bounds are in the block's local space; map the local
            // center forward through the container transform so the inline
            // editor pops up over the *visible* field (not its un-scaled spot).
            let anchorX = fieldHit.screenX;
            let anchorY = fieldHit.screenY;
            if (fieldHit.xform) {
              const { cx, cy, scale, rot } = fieldHit.xform;
              const lcx = fieldHit.screenX + fieldHit.w / 2;
              const lcy = fieldHit.screenY + fieldHit.h / 2;
              const cos = Math.cos(rot);
              const sin = Math.sin(rot);
              const scx = cx + scale * (cos * (lcx - cx) - sin * (lcy - cy));
              const scy = cy + scale * (sin * (lcx - cx) + cos * (lcy - cy));
              anchorX = scx - fieldHit.w / 2;
              anchorY = scy - fieldHit.h / 2;
            }
            setTbFieldEditState({
              key: fieldHit.key, label: fieldHit.label,
              // Use the pre-computed editValue (may differ from the display text, e.g. SHEET / SCALE)
              value: fieldHit.editValue,
              screenX: anchorX, screenY: anchorY,
              w: fieldHit.w, h: fieldHit.h,
            });
          }
        } else if (element === 'officialSealLabel') {
          // Single click (no drag) on the seal → open the seal picker
          // (upload from computer, choose a saved cloud seal, or remove).
          window.dispatchEvent(new CustomEvent('cad:openSealPicker'));
        }
        tbDragRef.current = null;
        hoveredTBElemRef.current = null;
        useSelectionStore.getState().setHoveredTBElem(null);
        setCursorStyle('default');
        return;
      }

      // Commit element drag-to-move in SELECT mode
      if (dragFeatureRef.current) {
        const { featureIds, startWorld, originals } = dragFeatureRef.current;
        const currentWorld = screenToDrawingWorld(sx, sy);
        const dx = currentWorld.wx - startWorld.x;
        const dy = currentWorld.wy - startWorld.y;
        const didMove = Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001;

        if (didMove) {
          // Commit the move to undo stack
          const operations: any[] = [];
          for (const id of featureIds) {
            const before = originals.get(id);
            const after = useDrawingStore.getState().getFeature(id);
            if (before && after) {
              operations.push({ type: 'MODIFY_FEATURE', data: { id, before, after } });
            }
          }
          if (operations.length > 0) {
            useUndoStore.getState().pushUndo({
              id: generateId(),
              description: `Move ${featureIds.length} element(s)`,
              timestamp: Date.now(),
              operations,
            });
          }
        }
        dragFeatureRef.current = null;
        const hit = hitTest(sx, sy);
        setCursorStyle(hit ? 'grab' : 'default');
        return;
      }

      // Commit grip drag
      if (gripDragRef.current && gripStartRef.current) {
        const isRotate = gripDragRef.current.type === 'ROTATE';
        const { featureId } = gripDragRef.current;
        const before = gripStartRef.current;
        const after = useDrawingStore.getState().getFeature(featureId);
        if (after) {
          useUndoStore.getState().pushUndo({
            id: generateId(),
            description: isRotate ? 'Rotate image' : 'Grip edit',
            timestamp: Date.now(),
            operations: [{ type: 'MODIFY_FEATURE', data: { id: featureId, before, after } }],
          });
        }
        gripDragRef.current = null;
        gripStartRef.current = null;
        imageRotateRef.current = null;
        setHud(null); // clear the image-resize size/Ctrl hint
        setCursorStyle(isSpaceDownRef.current ? 'grab' : (TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'default'));
        return;
      }

      // Phase 8 §11.7 — Pick-mode box-select resolution. Parallel
      // to the SELECT box-select path below; captured features get
      // added to (or removed from) the transferStore's pick set
      // rather than the selection store. Pick mode preempts the
      // regular flow.
      //
      // Modifier semantics on release:
      //   plain drag           → addPicks (intersection of box + features)
      //   Alt-drag             → removePicks (window-deselect; matches
      //                          the existing Alt-click remove path)
      //   Ctrl+Shift-drag      → also removePicks (alt mapping per spec)
      const _pickTx = useTransferStore.getState();
      if (toolState.isBoxSelecting && _pickTx.pickModeActive) {
        const start = toolState.boxStart!;
        const end = toolState.boxEnd ?? { x: sx, y: sy };
        const dragDist = Math.hypot(end.x - start.x, end.y - start.y);
        const threshold = useDrawingStore.getState().document.settings.dragThreshold ?? 5;
        if (dragDist > threshold) {
          const ids = boxSelectFeatures(start, end);
          if (ids.length > 0) {
            const isDeselect = e.altKey || (e.ctrlKey && e.shiftKey) || (e.metaKey && e.shiftKey);
            if (isDeselect) {
              _pickTx.removePicks(ids);
            } else {
              _pickTx.addPicks(ids);
            }
          }
        }
        // Short-drag no-op: a plain click in Pick mode flows
        // through the click handler at handleClick → togglePick.
        useToolStore.getState().setBoxSelect(null, null, false);
      } else if (toolState.isBoxSelecting && toolState.activeTool === 'SELECT') {
        // Finish box selection
        const start = toolState.boxStart!;
        const end = toolState.boxEnd ?? { x: sx, y: sy };
        const dragDist = Math.hypot(end.x - start.x, end.y - start.y);
        const threshold = useDrawingStore.getState().document.settings.dragThreshold ?? 5;
        if (dragDist > threshold) {
          const ids = boxSelectFeatures(start, end);
          useSelectionStore.getState().selectMultiple(ids, (e.shiftKey || e.ctrlKey || e.metaKey) ? 'ADD' : 'REPLACE');
        } else if (!clickHitFeatureRef.current && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
          useSelectionStore.getState().deselectAll();
        }
        useToolStore.getState().setBoxSelect(null, null, false);
      }

      isPanningRef.current = false;
      setCursorStyle(isSpaceDownRef.current ? 'grab' : (TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'default'));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      const rect = canvasRef.current!.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const toolState = useToolStore.getState().state;
      const { activeTool } = toolState;

      if (activeTool === 'DRAW_POLYLINE') {
        // Double-click while drawing polyline: the second single-click mousedown already
        // created the last segment (if the cursor moved). Just stop drawing.
        // The min-distance check in mousedown prevents zero-length duplicate segments.
        finishFeature('POLYLINE');
        return;
      }

      if (activeTool === 'DRAW_POLYGON' && toolState.drawingPoints.length >= 3) {
        finishFeature('POLYGON');
        return;
      }

      if (activeTool === 'DRAW_CURVED_LINE' || activeTool === 'DRAW_SPLINE_FIT') {
        // Double-click finishes curved line drawing (the last click already added a point)
        if (toolState.drawingPoints.length >= 2) {
          finishFeature('SPLINE');
        }
        return;
      }

      if (activeTool === 'DRAW_SPLINE_CONTROL') {
        // Double-click finishes control-point spline
        if (toolState.drawingPoints.length >= 4) {
          finishControlPointSpline();
        }
        return;
      }

      // SELECT tool (or any non-drawing tool): open feature properties dialog
      // First check if double-clicking on a text label (bearing/distance/etc.)
      const labelHit = hitTestLabel(sx, sy);
      if (labelHit) {
        if (!labelHit.isTextFeature) {
          // It's a feature text label (bearing/distance/etc.) — open label attribute editor
          setLabelEditState({ featureId: labelHit.featureId, labelId: labelHit.labelId, sx: e.clientX, sy: e.clientY });
          return;
        } else {
          // TEXT feature — select it and open properties
          useSelectionStore.getState().select(labelHit.featureId, 'REPLACE');
          return;
        }
      }
      const hit = hitTest(sx, sy);
      if (hit) {
        window.dispatchEvent(
          new CustomEvent('cad:openFeatureDialog', {
            detail: { featureId: hit, x: e.clientX, y: e.clientY },
          }),
        );
      } else if (activeTool === 'SELECT') {
        // Double-click on empty canvas in SELECT mode → deselect all
        useSelectionStore.getState().deselectAll();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ─────────────────────────────────────────────
  // Triple-click: select all features on same layer
  // ─────────────────────────────────────────────
  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      if (e.detail < 3) return; // Only handle triple-click
      const toolState = useToolStore.getState().state;
      if (toolState.activeTool !== 'SELECT') return;
      const rect = canvasRef.current!.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const hit = hitTest(sx, sy);
      if (!hit) return;
      const feature = useDrawingStore.getState().getFeature(hit);
      if (!feature) return;
      const sameLayerIds = useDrawingStore.getState()
        .getVisibleFeatures()
        .filter((f) => f.layerId === feature.layerId)
        .map((f) => f.id);
      useSelectionStore.getState().selectMultiple(sameLayerIds, 'REPLACE');
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ─────────────────────────────────────────────
  // Keyboard pan guard + confirm event
  // ─────────────────────────────────────────────
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Do not steal keyboard events from active text inputs / textareas
      const target = e.target as HTMLElement;
      const isTyping = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
      if (e.code === 'Space' && !isTyping) {
        e.preventDefault();
        isSpaceDownRef.current = true;
        setCursorStyle('grab');
      }
      // Escape cancels a "snap point to point" pick.
      if (e.key === 'Escape' && snapPickRef.current) {
        snapPickRef.current = null;
        setSnapPickMode(false);
        setCursorStyle(TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'default');
        return;
      }
      // Escape leaves "Move Page" mode.
      if (e.key === 'Escape' && paperMoveModeRef.current) {
        paperMoveModeRef.current = false;
        paperDragRef.current = null;
        setPaperMoveMode(false);
        setCursorStyle(TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'default');
        return;
      }
      // Cancel interactive rotate/scale on Escape
      if (e.key === 'Escape' && interactiveOpRef.current) {
        const dwgStore = useDrawingStore.getState();
        for (const [id, orig] of interactiveOpRef.current.originals) {
          dwgStore.updateFeatureGeometry(id, orig.geometry);
        }
        interactiveOpRef.current = null;
        setInteractivePanel(null);
        setCursorStyle(TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'default');
        e.stopPropagation();
      }
      // Cancel a grab-node rotate drag on Escape — restore the originals.
      if (e.key === 'Escape' && rotateGrabRef.current) {
        const dwgStore = useDrawingStore.getState();
        for (const [id, orig] of rotateGrabRef.current.originals) {
          dwgStore.updateFeatureGeometry(id, orig.geometry);
        }
        rotateGrabRef.current = null;
        setHud(null);
        setCursorStyle(TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'default');
        e.stopPropagation();
      }
      // Cancel offset source selection on Escape (so user can re-pick)
      if (e.key === 'Escape' && useToolStore.getState().state.activeTool === 'OFFSET' && useToolStore.getState().state.offsetSourceId) {
        useToolStore.getState().setOffsetSourceId(null);
        useSelectionStore.getState().deselectAll();
        e.stopPropagation();
      }

      // ── C14 — the GENERAL Escape, which did not exist ────────────────────────────────────────
      //
      // Every Escape above is a special case guarded on one ref: a snap pick, paper-move mode, an
      // interactive rotate/scale, a grab-node drag, an offset source. There was no case for the
      // commonest state in the editor — a half-drawn feature.
      //
      // So: pick the polyline tool, click five vertices, realise you started in the wrong place,
      // press Escape. **Nothing happened.** The five points stayed pending, the rubber-band kept
      // following the cursor, and the only ways out were to finish a feature you did not want or
      // to switch tools. `clearDrawingPoints` exists and is called from a dozen places — on commit,
      // on geometry too small to be real — but never from a cancel.
      //
      // C13 measured that 56 of 58 tool descriptions never mention Escape and predicted the
      // convention was missing from the code rather than merely from the docs. It was.
      //
      // Ordered last on purpose: the specific cases above claim their own states first, so this
      // only fires when nothing more precise wanted the key. Two steps, in the order a surveyor
      // expects — abandon the geometry first, and only a SECOND Escape leaves the tool. Dropping
      // straight back to SELECT would make one keypress do two things and lose the tool the
      // surveyor is still using.
      //
      // C14b widened step 1 from `drawingPoints.length > 0` to `hasPendingPick`. The original
      // question was right for the tools that accumulate clicks and wrong for the nine that park
      // a first pick in a field of their own — FILLET, CHAMFER, MATCH_PROPERTIES, PERPENDICULAR,
      // ARRAY (polar centre), MOVE / COPY / SCALE (base point) and ROTATE (centre). For those,
      // Escape skipped straight to step 2 and took the tool away instead of the half-made pick,
      // which is the opposite of what the comment above promises. The definition now lives in the
      // store beside the fields it reads, so the prompt and this handler cannot disagree again.
      if (e.key === 'Escape') {
        const ts = useToolStore.getState();
        if (hasPendingPick(ts.state)) {
          ts.clearPendingPick();
          e.stopPropagation();
        } else if (ts.state.activeTool !== 'SELECT' && ts.state.activeTool !== 'PAN') {
          ts.setTool('SELECT');
          setCursorStyle(TOOL_CURSORS.SELECT ?? 'default');
          e.stopPropagation();
        } else {
          // Idle in SELECT: Escape clears the selection, which is the AutoCAD behaviour and the
          // only remaining thing it could sensibly mean.
          useSelectionStore.getState().deselectAll();
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        isSpaceDownRef.current = false;
        isPanningRef.current = false;
        setCursorStyle(TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'crosshair');
      }
    };
    // S7b — a coordinate typed into the command bar with the Point tool active.
    //
    // Every other draw tool consumes `drawingPoints`, so typing into them already worked. DRAW_POINT
    // creates its feature inside the mouse handler and reads `worldPt` from the click, so a typed
    // coordinate landed in `drawingPoints` and **nothing ever consumed it**: the surveyor typed a
    // known northing and easting, pressed Enter, and the drawing did not change. A silent no-op is
    // the worst version of this — the input was accepted, so there is nothing to retry.
    //
    // Typing a coordinate is how a surveyor enters a control point read off a data sheet, which is
    // exactly the case where clicking is not accurate enough to be worth doing.
    const onPlaceTypedPoint = (e: Event) => {
      const detail = (e as CustomEvent<{ point?: Point2D }>).detail;
      if (!detail?.point) return;
      if (useToolStore.getState().state.activeTool !== 'DRAW_POINT') return;
      placePointAt(detail.point);
      // The point is complete on entry — a POINT needs no confirm step — so clear the pending
      // coordinate. Leaving it would make the NEXT typed pair look like a second vertex.
      useToolStore.getState().clearDrawingPoints();
    };
    const onConfirm = () => {
      const toolState = useToolStore.getState().state;
      const { activeTool, drawingPoints } = toolState;
      if (activeTool === 'DRAW_POLYLINE' && drawingPoints.length >= 2) {
        finishFeature('POLYLINE');
      } else if (activeTool === 'DRAW_POLYGON' && drawingPoints.length >= 3) {
        finishFeature('POLYGON');
      } else if ((activeTool === 'DRAW_CURVED_LINE' || activeTool === 'DRAW_SPLINE_FIT') && drawingPoints.length >= 2) {
        finishFeature('SPLINE');
      } else if (activeTool === 'DRAW_SPLINE_CONTROL' && drawingPoints.length >= 4) {
        finishControlPointSpline();
      } else if (activeTool === 'DRAW_REGULAR_POLYGON' && drawingPoints.length >= 2) {
        // Confirm is not needed (handled by click), but allow Enter to cancel
        useToolStore.getState().clearDrawingPoints();
      }
    };
    const onZoomExtents = () => {
      const dwgStore = useDrawingStore.getState();
      const vpStore = useViewportStore.getState();
      const features = dwgStore.getAllFeatures();
      if (features.length === 0) {
        // No features: zoom to show the full paper so the user can start drawing immediately
        const { paperSize: ps, paperOrientation: po, drawingScale: ds } = dwgStore.document.settings;
        let [pw, ph] = PAPER_SIZE_MAP[ps ?? 'TABLOID'] ?? [11, 17];
        if (po === 'LANDSCAPE') { [pw, ph] = [ph, pw]; }
        const paperW = pw * (ds ?? 50);
        const paperH = ph * (ds ?? 50);
        vpStore.zoomToExtents({ minX: 0, minY: 0, maxX: paperW, maxY: paperH }, 0.05);
        return;
      }
      const allPts = features.flatMap((f) => {
        const g = f.geometry;
        if (g.type === 'POINT') return g.point ? [g.point] : [];
        if (g.type === 'LINE') return [g.start!, g.end!].filter(Boolean);
        if (g.type === 'CIRCLE' && g.circle) {
          const { center, radius } = g.circle;
          return [
            { x: center.x - radius, y: center.y - radius },
            { x: center.x + radius, y: center.y + radius },
          ];
        }
        if (g.type === 'ELLIPSE' && g.ellipse) {
          const { center, radiusX, radiusY } = g.ellipse;
          const r = Math.max(radiusX, radiusY);
          return [
            { x: center.x - r, y: center.y - r },
            { x: center.x + r, y: center.y + r },
          ];
        }
        if (g.type === 'ARC' && g.arc) {
          const { center, radius } = g.arc;
          return [
            { x: center.x - radius, y: center.y - radius },
            { x: center.x + radius, y: center.y + radius },
          ];
        }
        if (g.type === 'SPLINE' && g.spline) return g.spline.controlPoints;
        return g.vertices ?? [];
      });
      if (allPts.length > 0) vpStore.zoomToExtents(computeBounds(allPts));
    };
    // cad-trv-element-coverage-and-immediate-view Slice 1 — zoom
    // to the PAPER rectangle rather than the strict feature bbox.
    // After a TRV import the strict bbox can be dragged out by a
    // single stray GPS point (~13k ft on Garland) and the camera
    // zooms to fit ALL features, leaving the actual lot tiny on
    // screen. Paper-fit has already sized the sheet to the robust
    // (1-99th percentile) bbox; zooming to that sheet guarantees
    // the lot is fully framed + immediately viewable on import.
    // Outliers are still in the doc — surveyor pans to them.
    const onZoomToPaper = () => {
      const dwgStore = useDrawingStore.getState();
      const vpStore = useViewportStore.getState();
      const { paperSize: ps, paperOrientation: po, drawingScale: ds, paperOrigin } = dwgStore.document.settings;
      let [pw, ph] = PAPER_SIZE_MAP[ps ?? 'TABLOID'] ?? [11, 17];
      if (po === 'LANDSCAPE') { [pw, ph] = [ph, pw]; }
      const paperW = pw * (ds ?? 50);
      const paperH = ph * (ds ?? 50);
      const ox = paperOrigin?.x ?? 0;
      const oy = paperOrigin?.y ?? 0;
      vpStore.zoomToExtents({ minX: ox, minY: oy, maxX: ox + paperW, maxY: oy + paperH }, 0.05);
    };
    // Fit the drawing to the page WITHOUT moving any geometry: pick a plot
    // scale that frames the data, then position the paper sheet (paperOrigin)
    // centered over it. Coordinates / distances / angles never change — only
    // the paper frame + plot scale (and thus the graphic scale bar) move.
    const onFitToPage = () => {
      const dwgStore = useDrawingStore.getState();
      const vpStore = useViewportStore.getState();
      const b = computeFeaturesBounds(dwgStore.getAllFeatures());
      if (!b) return;
      const s = dwgStore.document.settings;
      let [pw, ph] = PAPER_SIZE_MAP[s.paperSize ?? 'TABLOID'] ?? [11, 17];
      if (s.paperOrientation === 'LANDSCAPE') { [pw, ph] = [ph, pw]; }
      const dataW = Math.max(b.maxX - b.minX, 1e-6);
      const dataH = Math.max(b.maxY - b.minY, 1e-6);
      const usable = 0.85; // leave a margin around the data
      const required = Math.max(dataW / (pw * usable), dataH / (ph * usable));
      // Snap up to a standard engineering plot scale.
      const STD = [10, 20, 30, 40, 50, 60, 80, 100, 150, 200, 300, 400, 500, 600, 800, 1000];
      const scale = STD.find((v) => v >= required) ?? Math.ceil(required / 100) * 100;
      const paperW = pw * scale;
      const paperH = ph * scale;
      const originX = (b.minX + b.maxX) / 2 - paperW / 2;
      const originY = (b.minY + b.maxY) / 2 - paperH / 2;
      dwgStore.updateSettings({ drawingScale: scale, paperOrigin: { x: originX, y: originY } });
      // Keep the title-block SCALE field in agreement with the graphic scale
      // bar: if its label is auto (blank) or a plain "1\" = N'" value, revert
      // it to auto so it re-derives from the new plot scale. A genuinely
      // custom label (e.g. "1:600", "NOT TO SCALE") is preserved.
      const curLabel = (dwgStore.document.settings.titleBlock?.scaleLabel ?? '').trim();
      if (curLabel !== '' && /^1"\s*=\s*\d+(?:\.\d+)?'$/.test(curLabel)) {
        dwgStore.updateTitleBlock({ scaleLabel: '' });
      }
      vpStore.zoomToExtents({ minX: originX, minY: originY, maxX: originX + paperW, maxY: originY + paperH }, 0.05);
      window.dispatchEvent(new CustomEvent('cad:commandOutput', {
        detail: { text: `Fit to page at 1"=${scale}'. Coordinates unchanged.` },
      }));
    };
    // Field-to-finish on demand: connect the imported line-coded points into
    // linework (separate POLYLINE features) using the code/shot-order strings
    // computed at import time. Points are never modified or removed.
    const onBuildLinework = () => {
      const ptStore = usePointStore.getState();
      const dwgStore = useDrawingStore.getState();
      const undStore = useUndoStore.getState();
      const points = ptStore.getAllPoints();
      const lineStrings = Object.values(ptStore.lineStrings);
      const emit = (text: string) =>
        window.dispatchEvent(new CustomEvent('cad:commandOutput', { detail: { text } }));
      if (points.length === 0) {
        emit('No imported survey points to connect. Import points with line codes first.');
        return;
      }
      if (lineStrings.length === 0) {
        emit('No line-coded points found — nothing to connect.');
        return;
      }
      // Land each line on the layer its first point actually sits on.
      const layerFor = (p: typeof points[number]) => {
        const f = p.featureId ? dwgStore.getFeature(p.featureId) : null;
        return f?.layerId ?? p.layerId ?? 'MISC';
      };
      const features = buildLineworkFeatures(points, lineStrings, layerFor);
      if (features.length === 0) {
        emit('No connectable line strings (each needs at least two points).');
        return;
      }
      dwgStore.addFeatures(features);
      undStore.pushUndo(
        makeBatchEntry(
          'Connect points into linework',
          features.map((f) => ({ type: 'ADD_FEATURE' as const, data: f })),
        ),
      );
      emit(`Connected ${features.length} line${features.length === 1 ? '' : 's'} from point codes. Lines are separate features — delete them anytime without affecting the points.`);
    };
    // Keyboard-shortcut actions that previously dispatched events with no
    // listener (zoom in/out/selection, select-all, ortho toggle).
    const onZoomInEv = () => {
      const vp = useViewportStore.getState();
      vp.zoomAt(vp.screenWidth / 2, vp.screenHeight / 2, 1.2);
    };
    const onZoomOutEv = () => {
      const vp = useViewportStore.getState();
      vp.zoomAt(vp.screenWidth / 2, vp.screenHeight / 2, 1 / 1.2);
    };
    const onSelectAllEv = () => {
      const ids = useDrawingStore.getState().getAllFeatures().map((f) => f.id);
      useSelectionStore.getState().selectMultiple(ids, 'REPLACE');
    };
    const onZoomSelectionEv = () => {
      const dwg = useDrawingStore.getState();
      const sel = Array.from(useSelectionStore.getState().selectedIds);
      const feats = sel.map((id) => dwg.getFeature(id)).filter((f): f is Feature => !!f);
      const b = computeFeaturesBounds(feats);
      if (b) useViewportStore.getState().zoomToExtents(b);
    };
    const onToggleOrthoEv = () => {
      const ts = useToolStore.getState();
      ts.setOrthoEnabled(!ts.state.orthoEnabled);
    };
    const onRotate = (e: Event) => {
      const { center, angleRad } = (e as CustomEvent).detail as {
        center: Point2D;
        angleRad: number;
      };
      const selStore = useSelectionStore.getState();
      const dwgStore = useDrawingStore.getState();
      const undStore = useUndoStore.getState();
      const ids = Array.from(selStore.selectedIds);
      if (ids.length === 0) return;
      const ops = ids
        .map((id) => {
          const f = dwgStore.getFeature(id);
          if (!f) return null;
          const newF = transformFeature(f, (p) => rotate(p, center, angleRad));
          dwgStore.updateFeature(id, { geometry: newF.geometry });
          return { type: 'MODIFY_FEATURE' as const, data: { id, before: f, after: newF } };
        })
        .filter(Boolean) as { type: 'MODIFY_FEATURE'; data: { id: string; before: Feature; after: Feature } }[];
      if (ops.length > 0) undStore.pushUndo(makeBatchEntry('Rotate', ops));
      // Match the click path: one-shot unless copy mode is chaining.
      applyToolEnd('ROTATE', {
        copyMode: useToolStore.getState().state.copyMode,
        repeat: () => useToolStore.getState().resetToolState(),
      });
    };
    const onScale = (e: Event) => {
      const { center, factor } = (e as CustomEvent).detail as {
        center: Point2D;
        factor: number;
      };
      const selStore = useSelectionStore.getState();
      const dwgStore = useDrawingStore.getState();
      const undStore = useUndoStore.getState();
      const ids = Array.from(selStore.selectedIds);
      if (ids.length === 0) return;
      const ops = ids
        .map((id) => {
          const f = dwgStore.getFeature(id);
          if (!f) return null;
          const newF = transformFeature(f, (p) => scale(p, center, factor));
          dwgStore.updateFeature(id, { geometry: newF.geometry });
          return { type: 'MODIFY_FEATURE' as const, data: { id, before: f, after: newF } };
        })
        .filter(Boolean) as { type: 'MODIFY_FEATURE'; data: { id: string; before: Feature; after: Feature } }[];
      if (ops.length > 0) undStore.pushUndo(makeBatchEntry('Scale', ops));
      // Match the click path: one-shot unless copy mode is chaining.
      applyToolEnd('SCALE', {
        copyMode: useToolStore.getState().state.copyMode,
        repeat: () => useToolStore.getState().resetToolState(),
      });
    };
    // Command-bar "type a radius" path for DRAW_CIRCLE. Mirrors
    // the second-click branch at line 7875 but uses the typed
    // value directly instead of `hypot(worldPt - center)`.
    const onDrawCircleByRadius = (e: Event) => {
      const detail = (e as CustomEvent).detail as
        | { center: Point2D; radius: number }
        | undefined;
      if (!detail) return;
      const { center, radius } = detail;
      if (!(radius > 0)) return;
      const dwgStore = useDrawingStore.getState();
      const tStore = useToolStore.getState();
      const feature: Feature = {
        id: generateId(),
        type: 'CIRCLE',
        geometry: { type: 'CIRCLE', circle: { center: { ...center }, radius } },
        layerId: dwgStore.activeLayerId,
        style: {
          ...DEFAULT_FEATURE_STYLE,
          ...dwgStore.getActiveLayerStyle(),
        },
        properties: { shapeType: 'CIRCLE' },
      };
      dwgStore.addFeature(withAutoLabels(feature));
      useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
      tStore.clearDrawingPoints();
    };
    // Mid-draw "undo last vertex" (Ctrl+Z while drawing). POLYLINE commits a
    // LINE segment per placed point, so backing out a vertex must ALSO remove
    // that segment feature + its history entry — not just pop the point (the
    // old bug where the mistaken line stayed on screen while the tool rewound).
    // Other multi-point draws (polygon / spline / curved line) don't commit a
    // feature per point, so they just drop the last point.
    const onUndoDrawVertex = () => {
      const toolState = useToolStore.getState().state;
      if (toolState.drawingPoints.length === 0) return;
      if (toolState.activeTool === 'DRAW_POLYLINE' && polylineSegmentIdsRef.current.length > 0) {
        const segId = polylineSegmentIdsRef.current.pop()!;
        useDrawingStore.getState().removeFeature(segId);
        useUndoStore.getState().dropAddEntry(segId);
        lastPolylineSegmentIdRef.current =
          polylineSegmentIdsRef.current[polylineSegmentIdsRef.current.length - 1] ?? null;
      }
      useToolStore.getState().popDrawingPoint();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('cad:undoDrawVertex', onUndoDrawVertex);
    window.addEventListener('cad:confirm', onConfirm);
    window.addEventListener('cad:placeTypedPoint', onPlaceTypedPoint);
    window.addEventListener('cad:zoomExtents', onZoomExtents);
    window.addEventListener('cad:zoomToPaper', onZoomToPaper);
    window.addEventListener('cad:fitDrawingToPage', onFitToPage);
    window.addEventListener('cad:buildLineworkFromCodes', onBuildLinework);
    window.addEventListener('cad:zoomIn', onZoomInEv);
    window.addEventListener('cad:zoomOut', onZoomOutEv);
    window.addEventListener('cad:zoomSelection', onZoomSelectionEv);
    window.addEventListener('cad:selectAll', onSelectAllEv);
    window.addEventListener('cad:toggleOrtho', onToggleOrthoEv);
    // cad-ux-cleanup-pass Slice 11 — manual canvas refresh. Drops
    // the LOD / feature-index cache + re-runs renderFeatures on the
    // next rAF so a stale edit redraws immediately. The bindable
    // `view.regenerate` action, the canvas right-click "Refresh
    // canvas" item, and any AI tool that dispatches
    // `cad:regenerateCanvas` all converge here.
    const onRegenerateCanvas = () => {
      featureIndexCacheRef.current = null;
      // cad-desktop-tauri-and-perf Slice P3b — bust the per-feature
      // draw-state cache too so the next render rebuilds every
      // Graphics from scratch. Preserves the user-facing
      // "Refresh canvas" semantics shipped in cad-ux-cleanup-pass
      // Slice 11 even after the dirty-region optimization.
      useDrawingStore.getState().markAllFeaturesDirty();
      requestAnimationFrame(() => renderFeatures());
    };
    window.addEventListener('cad:regenerateCanvas', onRegenerateCanvas);
    const onMovePageMode = () => {
      const next = !paperMoveModeRef.current;
      paperMoveModeRef.current = next;
      paperDragRef.current = null;
      setPaperMoveMode(next);
      setCursorStyle(next ? 'move' : (TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'default'));
      window.dispatchEvent(new CustomEvent('cad:commandOutput', {
        detail: { text: next ? 'Move Page: drag the sheet to reposition it (Esc to finish).' : 'Move Page off.' },
      }));
    };
    window.addEventListener('cad:movePageMode', onMovePageMode);
    const onBeginSnapToPoint = (e: Event) => {
      const d = (e as CustomEvent).detail as { featureId: string; vertexIndex: number; moveWhole: boolean; selectionIds?: string[] } | undefined;
      if (!d?.featureId) return;
      snapPickRef.current = {
        featureId: d.featureId,
        vertexIndex: d.vertexIndex ?? 0,
        moveWhole: !!d.moveWhole,
        selectionIds: Array.isArray(d.selectionIds) ? d.selectionIds : [],
      };
      setSnapPickMode(true);
      setCursorStyle('crosshair');
    };
    window.addEventListener('cad:beginSnapToPoint', onBeginSnapToPoint);
    window.addEventListener('cad:rotate', onRotate);
    window.addEventListener('cad:scale', onScale);
    window.addEventListener('cad:drawCircleByRadius', onDrawCircleByRadius);

    // ── Raster export: extract the live Pixi frame to PNG (and PDF) ────────
    // PrintDialog dispatches cad:exportImage; the canvas owns the renderer so
    // it does the pixel extraction here and triggers a download.
    const onExportImage = (e: Event) => {
      const pixi = pixiRef.current;
      if (!pixi) return;
      const detail = (e as CustomEvent).detail as
        | { format?: 'png' | 'pdf'; orientation?: 'PORTRAIT' | 'LANDSCAPE'; plotStyle?: 'AS_DISPLAYED' | 'MONOCHROME' | 'GRAYSCALE';
            paperSize?: keyof typeof PAPER_DIMENSIONS; centerOnPage?: boolean;
            elements?: { titleBlock?: boolean; northArrow?: boolean; scaleBar?: boolean;
                         border?: boolean; legend?: boolean; certification?: boolean; notes?: boolean } }
        | undefined;
      const format = detail?.format === 'pdf' ? 'pdf' : 'png';
      const plotStyle = detail?.plotStyle ?? 'AS_DISPLAYED';
      const elements = detail?.elements;
      const baseName =
        (useDrawingStore.getState().document.name || 'drawing').replace(/[^\w.-]+/g, '_') || 'drawing';
      const emit = (text: string) =>
        window.dispatchEvent(new CustomEvent('cad:commandOutput', { detail: { text } }));
      // Honor the dialog's "Print Elements" toggles by hiding the matching
      // title-block containers just for the export render, then restoring.
      // Safe because no rAF frame runs inside this synchronous handler.
      const hiddenForExport: Array<{ visible: boolean } & object> = [];
      const hideIf = (off: boolean | undefined, ctr?: { visible: boolean }) => {
        if (off === false && ctr && ctr.visible) { ctr.visible = false; hiddenForExport.push(ctr as { visible: boolean } & object); }
      };
      try {
        if (elements) {
          // titleBlock toggle also covers the signature/seal block (same furniture).
          hideIf(elements.titleBlock, pixi.tbTitleBlockContainer);
          hideIf(elements.titleBlock, pixi.tbSignatureContainer);
          hideIf(elements.northArrow, pixi.tbNorthArrowContainer);
          hideIf(elements.scaleBar, pixi.tbScaleBarContainer);
          hideIf(elements.border, pixi.paperBorderGraphics);
          hideIf(elements.legend, pixi.tbLegendContainer);
          hideIf(elements.certification, pixi.tbCertificationContainer);
          hideIf(elements.notes, pixi.tbNotesContainer);
        }
        // Force a fresh frame so the export reflects the requested elements.
        pixi.app.render();
        const srcCanvas = pixi.app.renderer.extract.canvas(pixi.app.stage) as HTMLCanvasElement;
        // Restore visibility immediately; the next rAF frame repaints normally.
        for (const ctr of hiddenForExport) ctr.visible = true;
        const w = srcCanvas.width;
        const h = srcCanvas.height;
        if (!w || !h) { emit('Export failed: empty canvas.'); return; }

        // Composite onto a white background (so transparent areas don't go
        // black in JPEG / on paper), then apply the chosen Plot Style.
        const flat = document.createElement('canvas');
        flat.width = w;
        flat.height = h;
        const fctx = flat.getContext('2d');
        if (!fctx) { emit('Export failed: canvas context unavailable.'); return; }
        fctx.fillStyle = '#ffffff';
        fctx.fillRect(0, 0, w, h);
        fctx.drawImage(srcCanvas, 0, 0);

        // Plot Style: GRAYSCALE → luma; MONOCHROME → luma threshold to B/W.
        if (plotStyle === 'GRAYSCALE' || plotStyle === 'MONOCHROME') {
          const img = fctx.getImageData(0, 0, w, h);
          const px = img.data;
          for (let i = 0; i < px.length; i += 4) {
            const luma = (px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114);
            const v = plotStyle === 'MONOCHROME' ? (luma < 128 ? 0 : 255) : luma;
            px[i] = px[i + 1] = px[i + 2] = v;
          }
          fctx.putImageData(img, 0, 0);
        }

        if (format === 'png') {
          const dataUrl = flat.toDataURL('image/png');
          const a = Object.assign(document.createElement('a'), { href: dataUrl, download: `${baseName}.png` });
          a.click();
          emit('Exported PNG.');
        } else {
          void (async () => {
            try {
              const { jsPDF } = await import('jspdf');
              // JPEG embed: a survey plot is line work on white, so JPEG
              // compresses an order of magnitude smaller than a raw PNG while
              // staying legible.
              const imgData = flat.toDataURL('image/jpeg', 0.85);
              const orientation = (detail?.orientation === 'PORTRAIT' ? 'portrait' : 'landscape') as 'portrait' | 'landscape';
              // Size the page to the selected paper (points = inches × 72) so
              // the PDF is a real plot sheet, then fit the captured image into
              // it preserving aspect ratio (centered, or top-left margin).
              const dim = PAPER_DIMENSIONS[detail?.paperSize ?? 'TABLOID'] ?? PAPER_DIMENSIONS.TABLOID;
              const pdf = new jsPDF({ orientation, unit: 'pt', format: [dim.width * 72, dim.height * 72], compress: true });
              const pageW = pdf.internal.pageSize.getWidth();
              const pageH = pdf.internal.pageSize.getHeight();
              const margin = 18; // 0.25"
              const fit = Math.min((pageW - margin * 2) / w, (pageH - margin * 2) / h);
              const drawW = w * fit;
              const drawH = h * fit;
              const x = detail?.centerOnPage === false ? margin : (pageW - drawW) / 2;
              const y = detail?.centerOnPage === false ? margin : (pageH - drawH) / 2;
              pdf.addImage(imgData, 'JPEG', x, y, drawW, drawH);
              pdf.save(`${baseName}.pdf`);
              emit('Exported PDF.');
            } catch (err) {
              emit('PDF export failed: ' + (err instanceof Error ? err.message : 'unknown error'));
            }
          })();
        }
      } catch (err) {
        // Make sure a thrown extract never leaves furniture hidden on screen.
        for (const ctr of hiddenForExport) ctr.visible = true;
        emit('Export failed: ' + (err instanceof Error ? err.message : 'unknown error'));
      }
    };
    window.addEventListener('cad:exportImage', onExportImage);

    // ── Interactive rotate: cursor drives rotation in real-time ────────────
    const onStartInteractiveRotate = (e: Event) => {
      const detail = (e as CustomEvent).detail as { pivot?: Point2D } | undefined;
      const selStore = useSelectionStore.getState();
      const dwgStore = useDrawingStore.getState();
      const ids = Array.from(selStore.selectedIds);
      if (ids.length === 0) return;

      // Compute pivot (provided or bounding-box centroid)
      let pivot: Point2D = detail?.pivot ?? { x: 0, y: 0 };
      if (!detail?.pivot) {
        const allPts: Point2D[] = [];
        for (const id of ids) {
          const f = dwgStore.getFeature(id);
          if (f) {
            const g = f.geometry;
            if (g.type === 'POINT' && g.point) allPts.push(g.point);
            else if (g.type === 'LINE') { if (g.start) allPts.push(g.start); if (g.end) allPts.push(g.end); }
            else if (g.vertices) allPts.push(...g.vertices);
            else if (g.circle) allPts.push(g.circle.center);
            else if (g.ellipse) allPts.push(g.ellipse.center);
            else if (g.arc) allPts.push(g.arc.center);
            else if (g.spline) allPts.push(...g.spline.controlPoints);
            else if (g.point) allPts.push(g.point);
          }
        }
        if (allPts.length > 0) {
          const bounds = computeBounds(allPts);
          pivot = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
        }
      }

      // Snapshot originals
      const originals = new Map<string, Feature>();
      for (const id of ids) {
        const f = dwgStore.getFeature(id);
        if (f) originals.set(id, JSON.parse(JSON.stringify(f)));
      }

      // Compute base angle from pivot to current cursor (world)
      const cursorWorld = useViewportStore.getState().cursorWorld ?? pivot;
      const baseAngle = Math.atan2(cursorWorld.y - pivot.y, cursorWorld.x - pivot.x);

      interactiveOpRef.current = { type: 'ROTATE', pivot, originals, baseAngle, baseDist: 0 };
      setInteractivePanel({ type: 'ROTATE', currentAngleDeg: 0, currentFactor: 1 });
      setCursorStyle('crosshair');
    };

    // ── Interactive scale: cursor distance from center drives scale ─────────
    const onStartInteractiveScale = (e: Event) => {
      const detail = (e as CustomEvent).detail as { pivot?: Point2D } | undefined;
      const selStore = useSelectionStore.getState();
      const dwgStore = useDrawingStore.getState();
      const ids = Array.from(selStore.selectedIds);
      if (ids.length === 0) return;

      let pivot: Point2D = detail?.pivot ?? { x: 0, y: 0 };
      if (!detail?.pivot) {
        const allPts: Point2D[] = [];
        for (const id of ids) {
          const f = dwgStore.getFeature(id);
          if (f) {
            const g = f.geometry;
            if (g.type === 'POINT' && g.point) allPts.push(g.point);
            else if (g.type === 'LINE') { if (g.start) allPts.push(g.start); if (g.end) allPts.push(g.end); }
            else if (g.vertices) allPts.push(...g.vertices);
            else if (g.circle) allPts.push(g.circle.center);
            else if (g.ellipse) allPts.push(g.ellipse.center);
            else if (g.arc) allPts.push(g.arc.center);
            else if (g.spline) allPts.push(...g.spline.controlPoints);
            else if (g.point) allPts.push(g.point);
          }
        }
        if (allPts.length > 0) {
          const bounds = computeBounds(allPts);
          pivot = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
        }
      }

      const originals = new Map<string, Feature>();
      for (const id of ids) {
        const f = dwgStore.getFeature(id);
        if (f) originals.set(id, JSON.parse(JSON.stringify(f)));
      }

      // Base distance = distance from pivot to current cursor (world)
      const cursorWorld = useViewportStore.getState().cursorWorld ?? pivot;
      const baseDist = Math.hypot(cursorWorld.x - pivot.x, cursorWorld.y - pivot.y);

      interactiveOpRef.current = { type: 'SCALE', pivot, originals, baseAngle: 0, baseDist: Math.max(baseDist, 0.001) };
      setInteractivePanel({ type: 'SCALE', currentAngleDeg: 0, currentFactor: 1 });
      setCursorStyle('crosshair');
    };

    window.addEventListener('cad:startInteractiveRotate', onStartInteractiveRotate);
    window.addEventListener('cad:startInteractiveScale', onStartInteractiveScale);

    // ── Forward Point: command bar dispatches bearing+distance after user types them ──
    const onForwardPoint = (e: Event) => {
      const { bearing, distance } = (e as CustomEvent<{ bearing: number; distance: number }>).detail;
      const tStore = useToolStore.getState();
      if (tStore.state.activeTool !== 'FORWARD_POINT') return;
      const dpts = tStore.state.drawingPoints;
      if (dpts.length === 0) return;
      const basePt = dpts[0];
      const newPt = forwardPoint(basePt, bearing, distance);
      const dwgStore = useDrawingStore.getState();
      const feature: Feature = {
        id: generateId(),
        type: 'POINT',
        geometry: { type: 'POINT', point: newPt },
        layerId: dwgStore.activeLayerId,
        style: { ...DEFAULT_FEATURE_STYLE },
        properties: {},
      };
      dwgStore.addFeature(feature);
      useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
      tStore.clearDrawingPoints();
    };

    // ── Curb Return: command bar dispatches radius after user types it ──
    const onCurbReturn = (e: Event) => {
      const { radius, trim } = (e as CustomEvent<{ radius: number; trim: boolean }>).detail;
      const toolState = useToolStore.getState().state;
      if (toolState.activeTool !== 'CURB_RETURN') return;
      const selIds = Array.from(useSelectionStore.getState().selectedIds);
      if (selIds.length < 2) return;
      const dwgStore = useDrawingStore.getState();
      const feat1 = dwgStore.getFeature(selIds[0]);
      const feat2 = dwgStore.getFeature(selIds[1]);
      if (!feat1 || !feat2) return;
      // Extract endpoints from the two features
      const verts1 = feat1.geometry.type === 'LINE'
        ? [feat1.geometry.start, feat1.geometry.end].filter((p): p is Point2D => p != null)
        : (feat1.geometry.vertices ?? []);
      const verts2 = feat2.geometry.type === 'LINE'
        ? [feat2.geometry.start, feat2.geometry.end].filter((p): p is Point2D => p != null)
        : (feat2.geometry.vertices ?? []);
      if (verts1.length < 2 || verts2.length < 2) return;
      const result = computeCurbReturn({
        line1Start: verts1[verts1.length - 2],
        line1End:   verts1[verts1.length - 1],
        line2Start: verts2[0],
        line2End:   verts2[1],
        radius,
        trimOriginals: trim,
      });
      if (!result) return;
      // Create arc feature from the result
      const { curve } = result;
      // Convert CurveParameters to ArcGeometry (anticlockwise = CCW = LEFT curve)
      const arcFeature: Feature = {
        id: generateId(),
        type: 'ARC',
        geometry: {
          type: 'ARC',
          arc: {
            center: curve.rp,
            radius: curve.R,
            startAngle: Math.atan2(curve.pc.y - curve.rp.y, curve.pc.x - curve.rp.x),
            endAngle:   Math.atan2(curve.pt.y - curve.rp.y, curve.pt.x - curve.rp.x),
            anticlockwise: curve.direction === 'LEFT',
          },
        },
        layerId: dwgStore.activeLayerId,
        style: { ...DEFAULT_FEATURE_STYLE },
        properties: {},
      };
      const ops: { type: 'ADD_FEATURE'; data: Feature }[] = [{ type: 'ADD_FEATURE', data: arcFeature }];
      dwgStore.addFeature(arcFeature);
      // Optionally trim the original lines
      if (trim && result.trimmedLine1) {
        const updated1: Feature = { ...feat1, geometry: { ...feat1.geometry, start: result.trimmedLine1.start, end: result.trimmedLine1.end } };
        dwgStore.updateFeatureGeometry(feat1.id, updated1.geometry);
      }
      if (trim && result.trimmedLine2) {
        const updated2: Feature = { ...feat2, geometry: { ...feat2.geometry, start: result.trimmedLine2.start, end: result.trimmedLine2.end } };
        dwgStore.updateFeatureGeometry(feat2.id, updated2.geometry);
      }
      useUndoStore.getState().pushUndo(makeBatchEntry(`Curb Return R=${radius}′`, ops));
      useSelectionStore.getState().deselectAll();
      useToolStore.getState().clearDrawingPoints();
    };

    // Phase 8 §10.4 — Delete-key dispatch. The hotkey
    // dispatcher fires `cad:deleteSelection` for the
    // edit.delete action; the listener wraps a confirm
    // dialog around bulk deletes (5+ features) so a stray
    // Ctrl+A → Delete can't quietly wipe the drawing.
    // Singletons skip the prompt — Ctrl+Z still works.
    const onDeleteSelection = async () => {
      // During an in-flight polyline / polygon draw, Delete/Backspace
      // pops the last placed vertex (AutoCAD/Carlson convention)
      // instead of deleting features. This used to live in the legacy
      // useKeyboard hook; it now rides the canonical edit.delete path.
      const ts = useToolStore.getState();
      if (
        (ts.state.activeTool === 'DRAW_POLYLINE' || ts.state.activeTool === 'DRAW_POLYGON') &&
        ts.state.drawingPoints.length > 0
      ) {
        ts.popDrawingPoint();
        return;
      }
      const ids = Array.from(useSelectionStore.getState().selectedIds);
      if (ids.length === 0) return;
      const { deleteSelection } = await import('@/lib/cad/operations');
      const { confirmAction } = await import('./ConfirmDialog');
      if (ids.length >= 5) {
        const ok = await confirmAction({
          title: `Delete ${ids.length} features?`,
          message: 'This permanently removes the selected features from the drawing. You can undo with Ctrl+Z.',
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!ok) return;
      }
      deleteSelection();
    };
    window.addEventListener('cad:deleteSelection', onDeleteSelection);

    // Clipboard (Ctrl+C / Ctrl+V / Ctrl+X). The hotkey engine dispatches
    // these events; nothing was listening, so keyboard copy/paste did
    // nothing. Wire them to the CAD clipboard ops. Paste lands near the
    // cursor; copied features keep their source layer (switch the active
    // layer, or use right-click → Copy to Layer, to land them elsewhere).
    const onClipCopy = async () => {
      const ops = await import('@/lib/cad/operations');
      ops.copyCadSelection();
    };
    const onClipCut = async () => {
      const ops = await import('@/lib/cad/operations');
      ops.copyCadSelection();
      ops.deleteSelection();
    };
    const onClipPaste = async () => {
      const ops = await import('@/lib/cad/operations');
      const { wx, wy } = screenToDrawingWorld(lastMouseRef.current.x, lastMouseRef.current.y);
      ops.pasteCadClipboard(wx, wy);
    };
    window.addEventListener('cad:clipboardCopy', onClipCopy);
    window.addEventListener('cad:clipboardCut', onClipCut);
    window.addEventListener('cad:clipboardPaste', onClipPaste);

    window.addEventListener('cad:forwardPoint', onForwardPoint);
    window.addEventListener('cad:curbReturn', onCurbReturn);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('cad:undoDrawVertex', onUndoDrawVertex);
      window.removeEventListener('cad:confirm', onConfirm);
      window.removeEventListener('cad:placeTypedPoint', onPlaceTypedPoint);
      window.removeEventListener('cad:zoomExtents', onZoomExtents);
      window.removeEventListener('cad:zoomToPaper', onZoomToPaper);
      window.removeEventListener('cad:fitDrawingToPage', onFitToPage);
      window.removeEventListener('cad:buildLineworkFromCodes', onBuildLinework);
      window.removeEventListener('cad:zoomIn', onZoomInEv);
      window.removeEventListener('cad:zoomOut', onZoomOutEv);
      window.removeEventListener('cad:zoomSelection', onZoomSelectionEv);
      window.removeEventListener('cad:selectAll', onSelectAllEv);
      window.removeEventListener('cad:toggleOrtho', onToggleOrthoEv);
      window.removeEventListener('cad:regenerateCanvas', onRegenerateCanvas);
      window.removeEventListener('cad:movePageMode', onMovePageMode);
      window.removeEventListener('cad:beginSnapToPoint', onBeginSnapToPoint);
      window.removeEventListener('cad:rotate', onRotate);
      window.removeEventListener('cad:scale', onScale);
      window.removeEventListener('cad:drawCircleByRadius', onDrawCircleByRadius);
      window.removeEventListener('cad:exportImage', onExportImage);
      window.removeEventListener('cad:startInteractiveRotate', onStartInteractiveRotate);
      window.removeEventListener('cad:startInteractiveScale', onStartInteractiveScale);
      window.removeEventListener('cad:deleteSelection', onDeleteSelection);
      window.removeEventListener('cad:clipboardCopy', onClipCopy);
      window.removeEventListener('cad:clipboardCut', onClipCut);
      window.removeEventListener('cad:clipboardPaste', onClipPaste);
      window.removeEventListener('cad:forwardPoint', onForwardPoint);
      window.removeEventListener('cad:curbReturn', onCurbReturn);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─────────────────────────────────────────────
  // Wheel events. Three distinct gestures land here:
  //   • mouse wheel        → zoom at cursor (legacy behaviour)
  //   • trackpad pinch     → zoom at cursor (browsers synthesise ctrlKey=true)
  //   • trackpad two-finger drag → pan the viewport
  // Heuristic for distinguishing trackpad pan from mouse-wheel zoom:
  // mouse-wheel ticks arrive as deltaY = ±100 (or multiples) with deltaX=0;
  // trackpad two-finger scrolling produces small, often fractional deltas and
  // commonly populates deltaX as well. Listener is non-passive so we can
  // suppress page scrolling over the canvas in every case.
  // ─────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const applyZoom = (sx: number, sy: number, deltaY: number) => {
      const zoomSettings = useDrawingStore.getState().document.settings;
      const speed = zoomSettings.zoomSpeed ?? 1.0;
      const invert = zoomSettings.invertScrollZoom ?? false;
      const zoomTowardCursor = zoomSettings.zoomTowardCursor ?? true;
      const baseFactor = 1.0 + 0.15 * speed;
      const scrollUp = invert ? (deltaY > 0) : (deltaY < 0);
      const factor = scrollUp ? baseFactor : 1 / baseFactor;
      if (!zoomTowardCursor) {
        const vp = useViewportStore.getState();
        sx = vp.screenWidth / 2;
        sy = vp.screenHeight / 2;
      }
      useViewportStore.getState().zoomAt(sx, sy, factor);
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault(); // Always prevent page scroll when over canvas
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      // Trackpad pinch arrives as wheel + synthesised ctrlKey. Treat as zoom.
      if (e.ctrlKey) {
        // Pinch deltas are tiny; amplify so a normal pinch feels right.
        applyZoom(sx, sy, e.deltaY * 4);
        return;
      }

      // Heuristic: trackpad two-finger drag → pan; everything else → zoom.
      // Mouse wheels emit large integer deltaY (≥ ~50) with deltaX = 0.
      const looksLikeTrackpadPan =
        e.deltaX !== 0 ||
        (e.deltaMode === 0 && Math.abs(e.deltaY) < 50);

      if (looksLikeTrackpadPan) {
        // Two-finger scroll on a trackpad: drag the drawing. The viewport's
        // pan() takes screen-space deltas in the direction the user dragged,
        // so negate the scroll deltas (scrolling down moves the page up).
        useViewportStore.getState().pan(-e.deltaX, -e.deltaY);
        return;
      }

      applyZoom(sx, sy, e.deltaY);
    };

    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  // ─────────────────────────────────────────────
  // Touch gestures for iPad / phone / touchscreen laptops.
  // Two-finger drag → pan; two-finger pinch → zoom at the gesture centroid.
  // Single-touch taps/drags fall through to the existing pointer-event path
  // (which Pixi already routes to the active tool).
  // ─────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let lastCentroid: { x: number; y: number } | null = null;
    let lastDistance = 0;

    const centroidOf = (touches: TouchList): { x: number; y: number } => {
      const rect = canvas.getBoundingClientRect();
      let cx = 0;
      let cy = 0;
      for (let i = 0; i < touches.length; i++) {
        cx += touches[i].clientX - rect.left;
        cy += touches[i].clientY - rect.top;
      }
      return { x: cx / touches.length, y: cy / touches.length };
    };
    const distanceOf = (touches: TouchList): number => {
      const dx = touches[0].clientX - touches[1].clientX;
      const dy = touches[0].clientY - touches[1].clientY;
      return Math.hypot(dx, dy);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 2) {
        lastCentroid = null;
        lastDistance = 0;
        return;
      }
      e.preventDefault();
      lastCentroid = centroidOf(e.touches);
      lastDistance = distanceOf(e.touches);
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2 || !lastCentroid) return;
      e.preventDefault();
      const centroid = centroidOf(e.touches);
      const distance = distanceOf(e.touches);
      const vp = useViewportStore.getState();

      // Pan by the centroid delta (positive dx/dy = fingers moved right/down,
      // so the drawing follows in the same direction).
      const dx = centroid.x - lastCentroid.x;
      const dy = centroid.y - lastCentroid.y;
      if (dx !== 0 || dy !== 0) {
        vp.pan(dx, dy);
      }

      // Zoom by the distance ratio, anchored on the centroid so the world
      // point under the fingers stays put while spreading or pinching.
      if (lastDistance > 0 && distance > 0) {
        const factor = distance / lastDistance;
        if (factor !== 1) {
          vp.zoomAt(centroid.x, centroid.y, factor);
        }
      }

      lastCentroid = centroid;
      lastDistance = distance;
    };

    const reset = () => {
      lastCentroid = null;
      lastDistance = 0;
    };

    canvas.addEventListener('touchstart', onTouchStart, { passive: false });
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas.addEventListener('touchend', reset);
    canvas.addEventListener('touchcancel', reset);
    return () => {
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', reset);
      canvas.removeEventListener('touchcancel', reset);
    };
  }, []);

  // ─────────────────────────────────────────────
  // Interactive op: cancel (restore originals) / commit (push undo) / preview (apply typed value)
  // These are passed as callbacks to InteractiveOpPanel.
  // ─────────────────────────────────────────────
  function cancelInteractiveOp() {
    const op = interactiveOpRef.current;
    if (!op) return;
    for (const [id, orig] of op.originals) {
      useDrawingStore.getState().updateFeatureGeometry(id, orig.geometry);
    }
    interactiveOpRef.current = null;
    setInteractivePanel(null);
    setCursorStyle(TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'default');
  }

  function commitInteractiveOp(value: number) {
    const op = interactiveOpRef.current;
    if (!op) return;
    // Apply the typed/final value from originals
    if (op.type === 'ROTATE') {
      const angleRad = (value * Math.PI) / 180;
      for (const [id, orig] of op.originals) {
        const newF = transformFeature(orig, (p) => rotate(p, op.pivot, angleRad));
        useDrawingStore.getState().updateFeatureGeometry(id, newF.geometry);
      }
    } else {
      const factor = Math.max(0.0001, value);
      for (const [id, orig] of op.originals) {
        const newF = transformFeature(orig, (p) => scale(p, op.pivot, factor));
        useDrawingStore.getState().updateFeatureGeometry(id, newF.geometry);
      }
    }
    // Collect undo ops
    const ops = [...op.originals.entries()]
      .map(([id, orig]) => {
        const after = useDrawingStore.getState().getFeature(id);
        return after ? { type: 'MODIFY_FEATURE' as const, data: { id, before: orig, after } } : null;
      })
      .filter(Boolean) as { type: 'MODIFY_FEATURE'; data: { id: string; before: Feature; after: Feature } }[];
    if (ops.length > 0) {
      const label = op.type === 'ROTATE'
        ? `Rotate ${value.toFixed(1)}°`
        : `Scale ×${value.toFixed(3)}`;
      useUndoStore.getState().pushUndo(makeBatchEntry(label, ops));
    }
    interactiveOpRef.current = null;
    setInteractivePanel(null);
    setCursorStyle(TOOL_CURSORS[useToolStore.getState().state.activeTool] ?? 'default');
  }

  function previewInteractiveOp(value: number) {
    const op = interactiveOpRef.current;
    if (!op) return;
    if (op.type === 'ROTATE') {
      const angleRad = (value * Math.PI) / 180;
      for (const [id, orig] of op.originals) {
        const newF = transformFeature(orig, (p) => rotate(p, op.pivot, angleRad));
        useDrawingStore.getState().updateFeatureGeometry(id, newF.geometry);
      }
    } else {
      const factor = Math.max(0.0001, value);
      for (const [id, orig] of op.originals) {
        const newF = transformFeature(orig, (p) => scale(p, op.pivot, factor));
        useDrawingStore.getState().updateFeatureGeometry(id, newF.geometry);
      }
    }
  }

  // ─────────────────────────────────────────────
  // Right-click / context menu handler
  // ─────────────────────────────────────────────
  const handleContextMenu = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      const rect = canvasRef.current!.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const { wx, wy } = screenToDrawingWorld(sx, sy);
      const toolState = useToolStore.getState().state;
      const { activeTool } = toolState;

      // Right-click during an interactive op: cancel the op, do not open context menu
      if (interactiveOpRef.current) {
        cancelInteractiveOp();
        return;
      }

      // On-line offset tool: right-click cancels the in-progress anchor
      // (or exits cleanly when idle) instead of opening the context menu.
      if (activeTool === 'PERPENDICULAR' && useToolStore.getState().state.perpStartPoint) {
        useToolStore.getState().clearPerp();
        window.dispatchEvent(new CustomEvent('cad:commandOutput', {
          detail: { text: 'PERPENDICULAR — cancelled.' },
        }));
        return;
      }

      // Phase 8 §11.7 — Pick mode owns right-click while
      // LayerTransferDialog is picking. We don't want the regular
      // feature context menu's Move / Delete / etc. actions to
      // fire on a pick. The Pick-mode menu lets the surveyor
      // remove picks without leaving Pick mode.
      const tx = useTransferStore.getState();
      if (tx.pickModeActive) {
        const hit = hitTest(sx, sy);
        setPickCtxMenu({ x: e.clientX, y: e.clientY, featureId: hit });
        return;
      }

      // Right-click during polyline drawing: finish if we have at least 1 committed segment
      // (drawingPoints.length >= 2 means: start point + at least 1 more = at least 1 segment)
      if (activeTool === 'DRAW_POLYLINE') {
        if (toolState.drawingPoints.length >= 2) {
          finishFeature('POLYLINE');
        } else {
          // Cancel — no segments yet
          polylineGroupIdRef.current = null;
          lastPolylineSegmentIdRef.current = null;
          polylineSegmentIdsRef.current = [];
          useToolStore.getState().clearDrawingPoints();
          useToolStore.getState().setTool('SELECT');
        }
        return;
      }

      // Right-click during curved line / spline fit drawing: finish if enough points
      if (activeTool === 'DRAW_CURVED_LINE' || activeTool === 'DRAW_SPLINE_FIT') {
        if (toolState.drawingPoints.length >= 2) {
          finishFeature('SPLINE');
        } else {
          useToolStore.getState().clearDrawingPoints();
          useToolStore.getState().setTool('SELECT');
        }
        return;
      }

      // Right-click during control-point spline drawing: finish if enough points
      if (activeTool === 'DRAW_SPLINE_CONTROL') {
        if (toolState.drawingPoints.length >= 4) {
          finishControlPointSpline();
        } else {
          useToolStore.getState().clearDrawingPoints();
          useToolStore.getState().setTool('SELECT');
        }
        return;
      }

      // Right-click during arc drawing: cancel
      if (activeTool === 'DRAW_ARC' && toolState.drawingPoints.length > 0) {
        useToolStore.getState().clearDrawingPoints();
        return;
      }

      // Right-click during polygon drawing: show Close / Cancel mini-menu
      if (activeTool === 'DRAW_POLYGON') {
        setDrawingMenu({
          x: e.clientX,
          y: e.clientY,
          canClose: toolState.drawingPoints.length >= 3,
        });
        return;
      }

      // Right-click during rectangle/regular-polygon/circle/ellipse drawing: cancel
      if (
        (activeTool === 'DRAW_RECTANGLE' || activeTool === 'DRAW_REGULAR_POLYGON' ||
         activeTool === 'DRAW_CIRCLE' || activeTool === 'DRAW_CIRCLE_EDGE' ||
         activeTool === 'DRAW_ELLIPSE' || activeTool === 'DRAW_ELLIPSE_EDGE') &&
        toolState.drawingPoints.length > 0
      ) {
        useToolStore.getState().clearDrawingPoints();
        return;
      }

      // Right-click during line drawing: cancel
      if (activeTool === 'DRAW_LINE' && toolState.drawingPoints.length > 0) {
        useToolStore.getState().clearDrawingPoints();
        return;
      }

      // Slice 231 — area-label annotations sit above features on
      // the labelLayer, so their right-click menu takes priority over
      // both the TB element menu and the per-feature menu.
      const areaLabelCtxHit = hitTestAreaLabel(sx, sy);
      if (areaLabelCtxHit) {
        setAreaLabelContextMenu({ x: e.clientX, y: e.clientY, annotationId: areaLabelCtxHit.annotationId });
        return;
      }

      // Right-click with SELECT tool (or any non-drawing tool): check TB elements first
      const tbHitElem = hitTestTBElement(sx, sy);
      if (tbHitElem) {
        setTbContextMenu({ x: e.clientX, y: e.clientY, element: tbHitElem });
        return;
      }
      const hit = hitTest(sx, sy);
      // If hit a feature not yet selected, select it first
      if (hit && !useSelectionStore.getState().selectedIds.has(hit)) {
        useSelectionStore.getState().select(hit, 'REPLACE');
      }
      setContextMenu({ x: e.clientX, y: e.clientY, worldX: wx, worldY: wy, featureId: hit });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ─────────────────────────────────────────────
  // Render
  // ─────────────────────────────────────────────

  const hasNoLayers = layerOrderLen === 0;
  const isDrawingTool = activeTool.startsWith('DRAW_');

  return (
    <div ref={containerRef} className="w-full h-full relative overflow-hidden bg-gray-400">
      {/* PixiJS init failure overlay */}
      {initError && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-gray-950/90">
          <div className="max-w-sm w-full bg-gray-900 border border-red-700 rounded-xl p-5 shadow-2xl space-y-3 text-xs">
            <div className="flex items-center gap-2 text-red-400 font-semibold text-sm">
              <span>⚠️</span> Canvas Initialisation Failed
            </div>
            <p className="text-gray-300 leading-relaxed">{initError}</p>
            <button
              onClick={() => window.location.reload()}
              className="w-full px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded transition-colors"
            >
              Reload Page
            </button>
          </div>
        </div>
      )}

      {/* No-layers warning overlay — shown when trying to draw with no active layer */}
      {hasNoLayers && isDrawingTool && (
        <div className="absolute inset-0 z-30 flex items-center justify-center pointer-events-none">
          <div className="bg-yellow-900/90 border border-yellow-600 text-yellow-200 text-xs font-semibold px-4 py-2 rounded-lg shadow-lg text-center">
            ⚠️ No layers — add a layer in the Layer Panel or create a new drawing.
          </div>
        </div>
      )}

      <canvas
        ref={canvasRef}
        className="block w-full h-full"
        style={{ cursor: cursorStyle }}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
        onMouseLeave={() => {
          // If an image body-drag is in flight when the cursor leaves the
          // canvas, cancel it cleanly: drop the ghost and let the original
          // restore to where it was (the in-place sprite un-dims on the next
          // render). This prevents the image getting stuck faded or dropped at
          // a surprising spot off the edge — just re-grab to try again.
          if (imageBodyDragRef.current) {
            imageBodyDragRef.current = null;
            destroyImageGhost();
            setHud(null);
          }
          // Clear hover state when cursor exits the canvas
          if (hoveredIdRef.current !== null) {
            hoveredIdRef.current = null;
            useSelectionStore.getState().setHovered(null);
          }
          // Phase 8 §6 — drop the feature-hover tooltip too.
          if (lastHoverFeatureRef.current !== null) {
            lastHoverFeatureRef.current = null;
            useUIStore.getState().setHoveredFeatureId(null);
          }
          tooltipApiRef.current?.hideTooltip();
          if (hoveredTBElemRef.current !== null) {
            hoveredTBElemRef.current = null;
            useSelectionStore.getState().setHoveredTBElem(null);
          }
          hoveredLabelKeyRef.current = null;
          setSnapLabel(null);
          setHud(null);
        }}
        onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
        onDrop={(e) => {
          e.preventDefault();
          const imageId = e.dataTransfer.getData('application/starr-image-id');
          if (!imageId) return;
          const rect = canvasRef.current!.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          const worldPt = screenToDrawingWorld(sx, sy);
          const projImg = useDrawingStore.getState().getProjectImage(imageId);
          if (!projImg) return;
          const drawingScale = useDrawingStore.getState().document.settings.drawingScale ?? 50;
          const defaultWidthIn = 4;
          const worldW = defaultWidthIn * drawingScale;
          const worldH = worldW * (projImg.originalHeight / projImg.originalWidth);
          const featureId = generateId();
          const { activeLayerId, getActiveLayerStyle } = useDrawingStore.getState();
          const layerStyle = getActiveLayerStyle();
          const feature: Feature = {
            id: featureId,
            type: 'IMAGE',
            geometry: {
              type: 'IMAGE',
              image: {
                // Center on the drop point (bottom-left = drop − half size).
                imageId,
                position: { x: worldPt.wx - worldW / 2, y: worldPt.wy - worldH / 2 },
                width: worldW,
                height: worldH,
                rotation: 0,
                mirrorX: false,
                mirrorY: false,
              },
            },
            layerId: activeLayerId,
            style: { ...DEFAULT_FEATURE_STYLE, ...layerStyle },
            properties: { imageName: projImg.name },
          };
          useDrawingStore.getState().addFeature(feature);
          useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
          useToolStore.getState().setTool('SELECT');
          useSelectionStore.getState().select(featureId, 'REPLACE');
        }}
      />
      {snapLabel && (
        <div
          className="absolute pointer-events-none text-xs font-mono px-1 py-0.5 rounded"
          style={{
            left: snapLabel.sx + 12,
            top: snapLabel.sy - 8,
            color: '#00ff00',
            background: 'rgba(0,0,0,0.6)',
            transform: 'translateY(-50%)',
            zIndex: 10,
          }}
        >
          {snapLabel.text}
        </div>
      )}

      {paperMoveMode && (
        <div
          className="absolute top-2 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-3 py-1 rounded text-xs font-medium shadow-lg"
          style={{ background: 'rgba(37,99,235,0.95)', color: '#fff' }}
        >
          <span>Move Page — drag the sheet to reposition it. Coordinates won&apos;t change.</span>
          <button
            type="button"
            className="pointer-events-auto underline underline-offset-2"
            onClick={() => window.dispatchEvent(new CustomEvent('cad:movePageMode'))}
          >
            Done (Esc)
          </button>
        </div>
      )}

      {snapPickMode && (
        <div
          className="absolute top-2 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-3 py-1 rounded text-xs font-medium shadow-lg"
          style={{ background: 'rgba(16,185,129,0.95)', color: '#fff' }}
        >
          <span>Click the target point to snap to (Esc to cancel).</span>
        </div>
      )}

      {/* Numeric rotation field for a single selected image */}
      <ImageRotationField suppressPointer={manipulating} />

      {/* Floating operation HUD — shows live numeric values near cursor during operations */}
      {hud && (
        <div
          className="absolute pointer-events-none z-20 text-[10px] font-mono leading-tight rounded px-1.5 py-1"
          style={{
            left: hud.sx,
            top: hud.sy,
            background: 'rgba(0,0,0,0.72)',
            color: '#e0e8ff',
            border: '1px solid rgba(100,140,255,0.4)',
          }}
        >
          {hud.lines.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      )}

      {/* Interactive Rotate / Scale dialogue panel */}
      {interactivePanel && interactiveOpRef.current && (
        <InteractiveOpPanel
          type={interactivePanel.type}
          currentAngleDeg={interactivePanel.currentAngleDeg}
          currentFactor={interactivePanel.currentFactor}
          originals={interactiveOpRef.current.originals}
          displayPrefs={displayPreferences ?? DEFAULT_DISPLAY_PREFERENCES}
          onCommit={commitInteractiveOp}
          onCancel={cancelInteractiveOp}
          onPreview={previewInteractiveOp}
        />
      )}

      {/* On-line offset (PERPENDICULAR) numeric panel */}
      {activeTool === 'PERPENDICULAR' && perpStartPoint && (
        <OnLineOffsetPanel onCommit={commitPerp} onCancel={() => useToolStore.getState().clearPerp()} />
      )}

      {/* Slice 1 of cad-offset-tool-2026-05-29.md — floating offset
          panel. Mounts when the OFFSET tool has a source feature
          picked. Apply hands off to applyInteractiveOffset via the
          panel's own helper; cancel + commit both release the source
          + return the tool-store to the awaiting-pick state. */}
      {activeTool === 'OFFSET' && offsetSourceId && (
        <OffsetPanel
          onCommit={() => useToolStore.getState().setOffsetSourceId(null)}
          onCancel={() => useToolStore.getState().setOffsetSourceId(null)}
        />
      )}

      {/* Rich right-click context menu */}
      {contextMenu && (
        <FeatureContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          worldX={contextMenu.worldX}
          worldY={contextMenu.worldY}
          featureId={contextMenu.featureId}
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* Phase 8 §11.7 — Pick-mode right-click menu */}
      {pickCtxMenu && (
        <PickModeContextMenu
          x={pickCtxMenu.x}
          y={pickCtxMenu.y}
          featureId={pickCtxMenu.featureId}
          onClose={() => setPickCtxMenu(null)}
        />
      )}

      {/* Title-block element right-click context menu */}
      {tbContextMenu && (() => {
        const isScaleBar   = tbContextMenu.element === 'scaleBar';
        const isTitleBlock = tbContextMenu.element === 'titleBlock';
        const isSig        = tbContextMenu.element === 'signatureBlock';
        const isNA         = tbContextMenu.element === 'northArrow';
        const isSeal       = tbContextMenu.element === 'officialSealLabel';
        // Slice 226 — right-click on the paper-furniture blocks
        // (Cert + Notes) surfaces Hide / Edit text… / Reset position.
        const isCert       = tbContextMenu.element === 'certification';
        const isNotes      = tbContextMenu.element === 'notes';
        const focusEl = isTitleBlock ? 'titleBlock' : isSig || isSeal ? 'signatureBlock' : isNA ? 'northArrow' : undefined;
        return (
          <>
          {/* Click-away overlay so a normal click anywhere dismisses the
              menu (not just moving the cursor out of it). */}
          <div
            className="fixed inset-0 z-[149]"
            onClick={() => setTbContextMenu(null)}
            onContextMenu={(e) => { e.preventDefault(); setTbContextMenu(null); }}
          />
          <div
            className="fixed z-[150] bg-gray-900 border border-gray-700 rounded-lg shadow-2xl py-1 min-w-[200px] text-xs"
            style={{ left: tbContextMenu.x, top: tbContextMenu.y }}
          >
            <div className="px-3 py-1.5 text-[10px] text-gray-500 uppercase tracking-wider font-semibold border-b border-gray-700 mb-1">
              {isScaleBar ? 'Graphic Scale Bar'
                : isTitleBlock ? 'Title Block'
                : isSig ? 'Signature / Seal Block'
                : isNA ? 'North Arrow'
                : isSeal ? 'Official Seal Label'
                : isCert ? 'Certification Block'
                : isNotes ? 'Survey Notes Block'
                : 'Element'}
            </div>
            {isScaleBar && (
              <button
                className="w-full text-left px-3 py-1.5 text-gray-200 hover:bg-blue-600/30 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => { setScaleBarEditorOpen(true); setTbContextMenu(null); }}
              >
                ✏️ Edit Scale Bar…
              </button>
            )}
            {(isTitleBlock || isSig || isNA || isSeal) && (
              <button
                className="w-full text-left px-3 py-1.5 text-gray-200 hover:bg-blue-600/30 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => { setTbEditorOpen({ focusElement: focusEl }); setTbContextMenu(null); }}
              >
                ✏️ Edit Title Block…
              </button>
            )}
            {/* Slice 226 — Cert + Notes actions */}
            {(isCert || isNotes) && (
              <>
                <button
                  data-testid="tb-ctx-hide-block"
                  className="w-full text-left px-3 py-1.5 text-gray-200 hover:bg-blue-600/30 hover:text-white transition-colors flex items-center gap-2"
                  onClick={() => {
                    const ts = useTemplateStore.getState();
                    if (isCert) {
                      ts.updateActiveTemplate({
                        certification: { ...ts.activeTemplate.certification, visible: false },
                      });
                    } else {
                      ts.updateActiveTemplate({
                        standardNotes: { ...ts.activeTemplate.standardNotes, visible: false },
                      });
                    }
                    setTbContextMenu(null);
                  }}
                >
                  🙈 Hide block
                </button>
                <button
                  data-testid="tb-ctx-edit-block"
                  className="w-full text-left px-3 py-1.5 text-gray-200 hover:bg-blue-600/30 hover:text-white transition-colors flex items-center gap-2"
                  onClick={() => {
                    if (isCert) setCertEditorOpen(true);
                    else setNotesEditorOpen(true);
                    setTbContextMenu(null);
                  }}
                >
                  ✏️ Edit {isCert ? 'Certification Text' : 'Survey Notes'}…
                </button>
                <button
                  data-testid="tb-ctx-reset-pos"
                  className="w-full text-left px-3 py-1.5 text-gray-200 hover:bg-blue-600/30 hover:text-white transition-colors flex items-center gap-2"
                  onClick={() => {
                    const ts = useTemplateStore.getState();
                    if (isCert) {
                      ts.updateActiveTemplate({
                        certification: { ...ts.activeTemplate.certification, position: undefined },
                      });
                    } else {
                      ts.updateActiveTemplate({
                        standardNotes: { ...ts.activeTemplate.standardNotes, position: undefined },
                      });
                    }
                    setTbContextMenu(null);
                  }}
                >
                  ↩ Reset position
                </button>
              </>
            )}
            <div className="border-t border-gray-700 my-1" />
            <button
              className="w-full text-left px-3 py-1.5 text-gray-200 hover:bg-blue-600/30 hover:text-white transition-colors flex items-center gap-2"
              onClick={() => {
                useDrawingStore.getState().updateTitleBlock({
                  titleBlockPos: null, scaleBarPos: null, signatureBlockPos: null,
                  northArrowPos: null, officialSealLabelPos: null,
                });
                setTbContextMenu(null);
              }}
            >
              ↩ Reset All Positions
            </button>
            <button
              className="w-full text-left px-3 py-1.5 text-gray-200 hover:bg-blue-600/30 hover:text-white transition-colors flex items-center gap-2"
              onClick={() => {
                useDrawingStore.getState().updateTitleBlock({
                  titleBlockScale: 1.0, signatureBlockScale: 1.0, scaleBarScale: 1.0, northArrowScale: 1.0,
                  titleBlockRotationDeg: 0, signatureBlockRotationDeg: 0, scaleBarRotationDeg: 0,
                  northArrowRotationOffsetDeg: 0,
                });
                setTbContextMenu(null);
              }}
            >
              ↩ Reset All Scale &amp; Rotation
            </button>
            <button
              className="w-full text-left px-3 py-1.5 text-gray-500 hover:bg-gray-700 transition-colors flex items-center gap-2 mt-1 border-t border-gray-700"
              onClick={() => setTbContextMenu(null)}
            >
              ✕ Cancel
            </button>
          </div>
          </>
        );
      })()}

      {/* Slice 231 — Area-label annotation right-click context menu */}
      {areaLabelContextMenu && (() => {
        const annStore = useAnnotationStore.getState();
        const ann = annStore.annotations[areaLabelContextMenu.annotationId] as AreaAnnotation | undefined;
        if (!ann || ann.type !== 'AREA_LABEL') return null;
        const close = () => setAreaLabelContextMenu(null);
        const setFormat = (fmt: AreaAnnotation['format']) => {
          const newText = buildAreaText(ann.areaSqFt, fmt, ann.lotNumber ?? undefined, ann.blockNumber ?? undefined);
          annStore.updateAnnotation(ann.id, { format: fmt, text: newText } as Partial<AreaAnnotation>);
          close();
        };
        return (
          <>
          <div
            className="fixed inset-0 z-[149]"
            onClick={close}
            onContextMenu={(e) => { e.preventDefault(); close(); }}
          />
          <div
            data-testid="area-label-context-menu"
            className="fixed z-[150] bg-gray-900 border border-gray-700 rounded-lg shadow-2xl py-1 min-w-[220px] text-xs"
            style={{ left: areaLabelContextMenu.x, top: areaLabelContextMenu.y }}
          >
            <div className="px-3 py-1.5 text-[10px] text-gray-500 uppercase tracking-wider font-semibold border-b border-gray-700 mb-1">
              Area Label
            </div>
            <button
              data-testid="area-label-ctx-hide"
              className="w-full text-left px-3 py-1.5 text-gray-200 hover:bg-blue-600/30 hover:text-white transition-colors flex items-center gap-2"
              onClick={() => {
                annStore.updateAnnotation(ann.id, { visible: false } as Partial<AreaAnnotation>);
                close();
              }}
            >
              🙈 Hide label
            </button>
            <button
              data-testid="area-label-ctx-recenter"
              className="w-full text-left px-3 py-1.5 text-gray-200 hover:bg-blue-600/30 hover:text-white transition-colors flex items-center gap-2"
              onClick={() => {
                const linked = useDrawingStore.getState().getFeature(ann.linkedFeatureId);
                if (linked) {
                  const c = pickFeatureCentroid(linked);
                  annStore.updateAnnotation(ann.id, { position: c } as Partial<AreaAnnotation>);
                }
                close();
              }}
            >
              ⊙ Re-center on feature
            </button>
            <div className="border-t border-gray-700 my-1" />
            <div className="px-3 py-1 text-[10px] text-gray-500 uppercase tracking-wider">Change format</div>
            <button
              data-testid="area-label-ctx-format-sqft"
              className={`w-full text-left px-3 py-1.5 hover:bg-blue-600/30 hover:text-white transition-colors flex items-center gap-2 ${ann.format === 'SQFT' ? 'text-blue-300' : 'text-gray-200'}`}
              onClick={() => setFormat('SQFT')}
            >
              ▸ Square feet
            </button>
            <button
              data-testid="area-label-ctx-format-acres"
              className={`w-full text-left px-3 py-1.5 hover:bg-blue-600/30 hover:text-white transition-colors flex items-center gap-2 ${ann.format === 'ACRES' ? 'text-blue-300' : 'text-gray-200'}`}
              onClick={() => setFormat('ACRES')}
            >
              ▸ Acres
            </button>
            <button
              data-testid="area-label-ctx-format-both"
              className={`w-full text-left px-3 py-1.5 hover:bg-blue-600/30 hover:text-white transition-colors flex items-center gap-2 ${ann.format === 'BOTH' ? 'text-blue-300' : 'text-gray-200'}`}
              onClick={() => setFormat('BOTH')}
            >
              ▸ Both (sq ft + acres)
            </button>
            <div className="border-t border-gray-700 my-1" />
            <button
              data-testid="area-label-ctx-delete"
              className="w-full text-left px-3 py-1.5 text-red-400 hover:bg-red-600/30 hover:text-white transition-colors flex items-center gap-2"
              onClick={() => {
                annStore.removeAnnotation(ann.id);
                close();
              }}
            >
              🗑 Delete label
            </button>
            <button
              className="w-full text-left px-3 py-1.5 text-gray-500 hover:bg-gray-700 transition-colors flex items-center gap-2 mt-1 border-t border-gray-700"
              onClick={close}
            >
              ✕ Cancel
            </button>
          </div>
          </>
        );
      })()}

      {/* Title Block full editor modal */}
      {tbEditorOpen && (
        <TitleBlockEditorModal
          focusElement={tbEditorOpen.focusElement}
          onClose={() => setTbEditorOpen(null)}
        />
      )}

      {/* Scale Bar editor modal */}
      {scaleBarEditorOpen && (
        <ScaleBarEditorModal
          onClose={() => setScaleBarEditorOpen(false)}
        />
      )}

      {/* Slice 226 — Certification editor modal */}
      {certEditorOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Edit certification block"
          data-testid="cert-editor-modal"
          className="fixed inset-0 z-[150] bg-black/60 flex items-start justify-center pt-12 overflow-y-auto"
          onClick={(e) => { if (e.target === e.currentTarget) setCertEditorOpen(false); }}
        >
          <div
            className="bg-gray-900 border border-gray-700 rounded-lg shadow-2xl p-4 w-[520px] max-w-[90vw] max-h-[80vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-center justify-between mb-3 border-b border-gray-700 pb-2">
              <h2 className="text-sm font-semibold text-gray-100">Edit Certification Block</h2>
              <button
                type="button"
                className="text-gray-400 hover:text-white text-lg leading-none"
                onClick={() => setCertEditorOpen(false)}
                aria-label="Close"
              >×</button>
            </header>
            <CertificationEditor />
            <footer className="flex justify-end mt-3 pt-2 border-t border-gray-700">
              <button
                type="button"
                className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
                onClick={() => setCertEditorOpen(false)}
              >Done</button>
            </footer>
          </div>
        </div>
      )}

      {/* Slice 226 — Survey Notes editor modal */}
      {notesEditorOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Edit survey notes block"
          data-testid="notes-editor-modal"
          className="fixed inset-0 z-[150] bg-black/60 flex items-start justify-center pt-12 overflow-y-auto"
          onClick={(e) => { if (e.target === e.currentTarget) setNotesEditorOpen(false); }}
        >
          <div
            className="bg-gray-900 border border-gray-700 rounded-lg shadow-2xl p-4 w-[520px] max-w-[90vw] max-h-[80vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-center justify-between mb-3 border-b border-gray-700 pb-2">
              <h2 className="text-sm font-semibold text-gray-100">Edit Survey Notes Block</h2>
              <button
                type="button"
                className="text-gray-400 hover:text-white text-lg leading-none"
                onClick={() => setNotesEditorOpen(false)}
                aria-label="Close"
              >×</button>
            </header>
            <StandardNotesEditor />
            <footer className="flex justify-end mt-3 pt-2 border-t border-gray-700">
              <button
                type="button"
                className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
                onClick={() => setNotesEditorOpen(false)}
              >Done</button>
            </footer>
          </div>
        </div>
      )}

      {/* DRAW_TEXT inline input overlay */}
      {textInputState && (
        <div
          className="fixed z-50"
          style={{ left: textInputState.sx + 4, top: textInputState.sy - 20 }}
        >
          <input
            autoFocus
            className="bg-gray-900 border-2 border-blue-400 text-white text-sm px-2 py-1 outline-none shadow-2xl min-w-[160px] rounded"
            style={{ caretColor: '#60a5fa' }}
            placeholder="Type text here…"
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'Escape') {
                if (e.key === 'Enter') {
                  commitTextFeature(e.currentTarget.value, textInputState.wx, textInputState.wy);
                } else {
                  textInputCancelledRef.current = true;
                }
                setTextInputState(null);
              }
            }}
            onBlur={(e) => {
              if (!textInputCancelledRef.current && e.currentTarget.value.trim()) {
                commitTextFeature(e.currentTarget.value, textInputState.wx, textInputState.wy);
              }
              textInputCancelledRef.current = false;
              setTextInputState(null);
            }}
          />
          <div className="text-[9px] text-gray-400 mt-0.5 px-0.5">Enter to place · Esc to cancel</div>
        </div>
      )}

      {/* Title-block field inline editor — single click on a title block data cell */}
      {tbFieldEditState && (() => {
        const canvasRect = canvasRef.current?.getBoundingClientRect();
        const offsetX    = canvasRect?.left ?? 0;
        const offsetY    = canvasRect?.top  ?? 0;
        const editorLeft = Math.max(4, Math.min(
          offsetX + tbFieldEditState.screenX,
          (typeof window !== 'undefined' ? window.innerWidth : 800) - TB_EDITOR_RIGHT_MARGIN,
        ));
        const editorTop  = offsetY + tbFieldEditState.screenY + tbFieldEditState.h / 2 - 12;
        return (
          <div
            className="fixed z-50 bg-gray-900 border border-blue-400 rounded shadow-2xl p-1.5 flex flex-col gap-0.5"
            style={{ left: editorLeft, top: editorTop, minWidth: Math.max(tbFieldEditState.w, TB_EDITOR_MIN_WIDTH) }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="text-[9px] text-blue-400 font-semibold uppercase tracking-wider px-0.5 pb-0.5">
              {tbFieldEditState.label}
            </div>
            {tbFieldEditState.key === 'scaleLabel' ? (() => {
              const currentDs = useDrawingStore.getState().document.settings.drawingScale ?? 50;
              const scaleOptions = Array.from({ length: 17 }, (_, i) => 20 + i * 5);
              const currentValue = tbFieldEditState.value || `1" = ${currentDs}'`;
              return (
                <>
                  <select
                    autoFocus
                    className="bg-gray-800 border border-gray-600 text-white text-xs px-2 py-1 rounded outline-none focus:border-blue-400 w-full cursor-pointer"
                    defaultValue={currentValue}
                    onChange={(e) => {
                      // Picking a scale sets the PLOT scale so the graphic
                      // scale bar moves to match, and reverts the label to
                      // auto so it re-derives "1\" = N'" — keeping the bar and
                      // the SCALE field always in agreement.
                      const m = e.currentTarget.value.match(/=\s*(\d+(?:\.\d+)?)/);
                      if (m) {
                        useDrawingStore.getState().updateSettings({ drawingScale: parseFloat(m[1]) });
                        useDrawingStore.getState().updateTitleBlock({ scaleLabel: '' });
                      } else {
                        useDrawingStore.getState().updateTitleBlock({ scaleLabel: e.currentTarget.value });
                      }
                      setTbFieldEditState(null);
                    }}
                    onKeyDown={(e) => { if (e.key === 'Escape') setTbFieldEditState(null); }}
                    onBlur={() => setTbFieldEditState(null)}
                  >
                    {scaleOptions.map(n => (
                      <option key={n} value={`1" = ${n}'`}>{`1" = ${n}'`}</option>
                    ))}
                  </select>
                  <div className="text-[10px] text-gray-500 px-0.5">Select a scale · Esc to cancel</div>
                </>
              );
            })() : (
              <>
                <input
                  autoFocus
                  className="bg-gray-800 border border-gray-600 text-white text-xs px-2 py-1 rounded outline-none focus:border-blue-400 w-full"
                  style={{ caretColor: '#60a5fa' }}
                  defaultValue={tbFieldEditState.value}
                  placeholder={`Enter ${tbFieldEditState.label.toLowerCase()}…`}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      useDrawingStore.getState().updateTitleBlock({ [tbFieldEditState.key]: e.currentTarget.value });
                      setTbFieldEditState(null);
                    } else if (e.key === 'Escape') {
                      setTbFieldEditState(null);
                    }
                  }}
                  onBlur={(e) => {
                    useDrawingStore.getState().updateTitleBlock({ [tbFieldEditState.key]: e.currentTarget.value });
                    setTbFieldEditState(null);
                  }}
                />
                <div className="text-[10px] text-gray-500 px-0.5">Enter to save · Esc to cancel</div>
              </>
            )}
          </div>
        );
      })()}

      {/* Label attribute editor (double-click on bearing/distance label) */}
      {labelEditState && (() => {
        const { featureId, labelId } = labelEditState;
        const feature = useDrawingStore.getState().getFeature(featureId);
        const label = feature?.textLabels?.find((l) => l.id === labelId);
        if (!feature || !label) { setLabelEditState(null); return null; }
        // C19 — computed once so the picker, the summary, the disabled states and the displayed
        // values all agree. A control showing the RAW field while the canvas draws the RESOLVED
        // one is the same two-truths bug C9 refused to ship for point coordinates.
        const labelCustomStyles = useDrawingStore.getState().document.customTextStyles ?? [];
        const labelNamedStyle = getTextStyle(label.style.textStyleId, labelCustomStyles);
        const labelResolved = resolveTextLabelStyle(label.style, labelCustomStyles);
        const labelStyleGoverned = !!labelNamedStyle;
        const labelGovernedHint = labelNamedStyle
          ? `Set by the "${labelNamedStyle.name}" text style. Choose Custom above to edit this directly.`
          : undefined;
        return (
          <div
            className="fixed z-50 bg-gray-900 border border-blue-400 rounded-lg shadow-2xl p-3 w-64"
            style={{ left: Math.min(labelEditState.sx, (typeof window !== 'undefined' ? window.innerWidth : 800) - 270), top: labelEditState.sy + 8 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-blue-300 uppercase tracking-wider">
                {label.kind === 'BEARING' ? 'Bearing'
                  : label.kind === 'DISTANCE' ? 'Distance'
                  : label.kind === 'POINT_NAME' ? 'Point Name'
                  : label.kind === 'POINT_DESCRIPTION' ? 'Point Description'
                  : label.kind} Label
              </span>
              <button
                className="text-gray-500 hover:text-white text-xs p-0.5 rounded"
                onClick={() => setLabelEditState(null)}
              >✕</button>
            </div>
            {(label.kind === 'POINT_NAME' || label.kind === 'POINT_DESCRIPTION') ? (
              <div className="mb-2.5">
                <label className="block text-[9px] text-gray-500 uppercase tracking-wider mb-0.5">
                  {label.kind === 'POINT_NAME' ? 'Point name' : 'Description'}
                </label>
                <input
                  className="w-full bg-gray-700 text-white rounded px-1.5 py-1 text-xs outline-none border border-gray-600 focus:border-blue-500"
                  value={label.text}
                  autoFocus
                  onChange={(e) => {
                    const v = e.target.value;
                    // Persist to the point's property (survives label
                    // regeneration) and update the on-canvas label text in
                    // place — keeping the label id stable so this editor
                    // stays open while typing.
                    const f = useDrawingStore.getState().getFeature(featureId);
                    if (f) {
                      const propKey = label.kind === 'POINT_NAME' ? 'name' : 'description';
                      useDrawingStore.getState().updateFeature(featureId, {
                        properties: { ...f.properties, [propKey]: v },
                      });
                    }
                    useDrawingStore.getState().updateTextLabel(featureId, labelId, { text: v });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === 'Escape') setLabelEditState(null);
                    e.stopPropagation();
                  }}
                />
              </div>
            ) : (
              <div className="text-[10px] text-gray-400 font-mono mb-2 truncate">{label.text}</div>
            )}
            <div className="space-y-2">
              {/* C19 — the named-style picker, first, because it decides whether the controls
                  under it do anything. `labelNamedStyle` / `labelResolved` are computed once
                  above so the summary, the disabled states and the values all agree. */}
              <TextStylePicker
                value={label.style}
                onChange={(s) => useDrawingStore.getState().updateTextLabel(featureId, labelId, { style: s })}
                customStyles={labelCustomStyles}
                inkColor={label.style.color ?? '#e5e7eb'}
                sampleText={label.text || 'Sample text'}
                dense
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-gray-400 text-[10px] shrink-0">Font Size (pt)</span>
                <input
                  type="number" min={4} max={144} step={1}
                  disabled={labelStyleGoverned}
                  title={labelGovernedHint}
                  className="w-14 bg-gray-700 text-white rounded px-1 py-0.5 text-right text-xs outline-none border border-gray-600 focus:border-blue-500 disabled:opacity-40"
                  value={labelResolved.fontSize}
                  onChange={(e) => {
                    const v = Math.max(4, Math.min(144, parseInt(e.target.value) || 10));
                    useDrawingStore.getState().updateTextLabel(featureId, labelId, { style: { ...label.style, fontSize: v } });
                  }}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-gray-400 text-[10px] shrink-0">Scale</span>
                <input
                  type="number" min={0.1} max={10} step={0.1}
                  className="w-14 bg-gray-700 text-white rounded px-1 py-0.5 text-right text-xs outline-none border border-gray-600 focus:border-blue-500"
                  value={Number(label.scale.toFixed(2))}
                  onChange={(e) => {
                    const v = Math.max(0.1, Math.min(10, parseFloat(e.target.value) || 1));
                    useDrawingStore.getState().updateTextLabel(featureId, labelId, { scale: v });
                  }}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-gray-400 text-[10px] shrink-0">Rotation (°)</span>
                <input
                  type="number" min={-360} max={360} step={1}
                  className="w-14 bg-gray-700 text-white rounded px-1 py-0.5 text-right text-xs outline-none border border-gray-600 focus:border-blue-500"
                  value={label.rotation !== null ? Math.round((label.rotation * 180) / Math.PI) : ''}
                  placeholder="auto"
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    const rotation = raw === '' ? null : (parseFloat(raw) * Math.PI) / 180;
                    useDrawingStore.getState().updateTextLabel(featureId, labelId, { rotation });
                  }}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-gray-400 text-[10px] shrink-0">Font</span>
                <select
                  className="flex-1 bg-gray-700 text-white rounded px-1 py-0.5 text-xs outline-none border border-gray-600 focus:border-blue-500 disabled:opacity-40"
                  value={labelResolved.fontFamily}
                  disabled={labelStyleGoverned}
                  title={labelGovernedHint}
                  onChange={(e) => useDrawingStore.getState().updateTextLabel(featureId, labelId, { style: { ...label.style, fontFamily: e.target.value } })}
                >
                  <option value="Arial">Arial</option>
                  <option value="Times New Roman">Times New Roman</option>
                  <option value="Courier New">Courier New</option>
                  <option value="Georgia">Georgia</option>
                  <option value="Verdana">Verdana</option>
                </select>
              </div>
              <div className="flex items-center gap-2">
                <button
                  className={`px-2 py-0.5 text-[10px] rounded border disabled:opacity-40 ${labelResolved.fontWeight === 'bold' ? 'bg-blue-600 border-blue-500 text-white' : 'bg-gray-700 border-gray-600 text-gray-300'}`}
                  disabled={labelStyleGoverned}
                  title={labelGovernedHint}
                  onClick={() => useDrawingStore.getState().updateTextLabel(featureId, labelId, { style: { ...label.style, fontWeight: label.style.fontWeight === 'bold' ? 'normal' : 'bold' } })}
                >B</button>
                <button
                  className={`px-2 py-0.5 text-[10px] rounded border italic disabled:opacity-40 ${labelResolved.fontStyle === 'italic' ? 'bg-blue-600 border-blue-500 text-white' : 'bg-gray-700 border-gray-600 text-gray-300'}`}
                  disabled={labelStyleGoverned}
                  title={labelGovernedHint}
                  onClick={() => useDrawingStore.getState().updateTextLabel(featureId, labelId, { style: { ...label.style, fontStyle: label.style.fontStyle === 'italic' ? 'normal' : 'italic' } })}
                >I</button>
              </div>
              {/* Slice 234 — Opt-in label background highlight. Default
                  off (style.backgroundColor === null); a checkbox toggles
                  it on with a white fill, color swatch, and px padding.
                  Composability hook so an area label can stay readable on
                  top of a textured polygon (Slice 238). */}
              <div className="pt-1.5 border-t border-gray-700/60 space-y-1.5" data-testid="label-editor-background-section">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    className="accent-blue-500"
                    data-testid="label-editor-background-toggle"
                    checked={label.style.backgroundColor !== null}
                    onChange={(e) => {
                      const nextBg = e.target.checked ? (label.style.backgroundColor ?? '#ffffff') : null;
                      useDrawingStore.getState().updateTextLabel(featureId, labelId, {
                        style: { ...label.style, backgroundColor: nextBg },
                      });
                    }}
                  />
                  <span className="text-gray-400 text-[10px]">Add background</span>
                </label>
                {label.style.backgroundColor !== null && (
                  <div className="grid grid-cols-2 gap-1.5 pl-5">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-gray-500 text-[9px]">Color</span>
                      <ColorSwatchInput
                        className="w-6 h-5"
                        data-testid="label-editor-background-color"
                        value={label.style.backgroundColor ?? '#ffffff'}
                        onChange={(c) => useDrawingStore.getState().updateTextLabel(featureId, labelId, {
                          style: { ...label.style, backgroundColor: c },
                        })}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-gray-500 text-[9px]">Padding</span>
                      <input
                        type="number" min={0} max={20} step={1}
                        className="w-10 bg-gray-700 text-white rounded px-1 py-0.5 text-right text-[10px] outline-none border border-gray-600 focus:border-blue-500"
                        data-testid="label-editor-background-padding"
                        value={label.style.padding}
                        onChange={(e) => {
                          const v = Math.max(0, Math.min(20, parseInt(e.target.value) || 0));
                          useDrawingStore.getState().updateTextLabel(featureId, labelId, {
                            style: { ...label.style, padding: v },
                          });
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
              {/* Reset controls — shown when any property has been manually overridden */}
              {(label.userPositioned || label.rotation !== null || label.scale !== 1) && (
                <div className="pt-1.5 border-t border-gray-700/60 space-y-1">
                  <div className="text-[9px] text-gray-600 uppercase tracking-wider font-semibold">Reset</div>
                  <div className="flex flex-wrap gap-1">
                    {label.userPositioned && (
                      <button
                        className="flex items-center gap-0.5 px-1.5 py-0.5 bg-yellow-900/40 hover:bg-yellow-800/60 text-yellow-400 text-[9px] rounded border border-yellow-700/40 transition-colors"
                        onClick={() => {
                          useDrawingStore.getState().updateTextLabel(featureId, labelId, { userPositioned: false });
                          // Regenerate to restore default offset/position
                          const f = useDrawingStore.getState().getFeature(featureId);
                          if (f) {
                            const layerDoc = useDrawingStore.getState().document.layers[f.layerId];
                            if (layerDoc) {
                              const newLabels = generateLabelsForFeature(f, layerDoc, useDrawingStore.getState().document.settings.displayPreferences);
                              useDrawingStore.getState().setFeatureTextLabels(featureId, newLabels);
                            }
                          }
                        }}
                      >↩ Position</button>
                    )}
                    {label.rotation !== null && (
                      <button
                        className="flex items-center gap-0.5 px-1.5 py-0.5 bg-purple-900/40 hover:bg-purple-800/60 text-purple-400 text-[9px] rounded border border-purple-700/40 transition-colors"
                        onClick={() => useDrawingStore.getState().updateTextLabel(featureId, labelId, { rotation: null })}
                      >↩ Rotation</button>
                    )}
                    {label.scale !== 1 && (
                      <button
                        className="flex items-center gap-0.5 px-1.5 py-0.5 bg-sky-900/40 hover:bg-sky-800/60 text-sky-400 text-[9px] rounded border border-sky-700/40 transition-colors"
                        onClick={() => useDrawingStore.getState().updateTextLabel(featureId, labelId, { scale: 1 })}
                      >↩ Scale</button>
                    )}
                    {/* "Reset All" only when more than one property is overridden */}
                    {(label.userPositioned ? 1 : 0) + (label.rotation !== null ? 1 : 0) + (label.scale !== 1 ? 1 : 0) > 1 && (
                      <button
                        className="flex items-center gap-0.5 px-1.5 py-0.5 bg-gray-700 hover:bg-gray-600 text-gray-300 text-[9px] rounded border border-gray-600 transition-colors"
                        onClick={() => {
                          useDrawingStore.getState().updateTextLabel(featureId, labelId, { userPositioned: false, rotation: null, scale: 1 });
                          const f = useDrawingStore.getState().getFeature(featureId);
                          if (f) {
                            const layerDoc = useDrawingStore.getState().document.layers[f.layerId];
                            if (layerDoc) {
                              const newLabels = generateLabelsForFeature(f, layerDoc, useDrawingStore.getState().document.settings.displayPreferences);
                              useDrawingStore.getState().setFeatureTextLabels(featureId, newLabels);
                            }
                          }
                        }}
                      >↩ All</button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Drawing-mode mini-menu (shown on right-click during DRAW_POLYGON) */}
      {drawingMenu && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setDrawingMenu(null)}
            onContextMenu={(e) => { e.preventDefault(); setDrawingMenu(null); }}
          />
          <div
            className="fixed z-50 bg-gray-800 border border-gray-600 rounded-lg shadow-xl py-1 text-xs text-gray-200 min-w-[160px]"
            style={{ top: drawingMenu.y, left: drawingMenu.x }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-3 py-1 text-[10px] text-gray-500 font-semibold uppercase tracking-wider border-b border-gray-700 mb-1">
              Drawing Polygon
            </div>
            {drawingMenu.canClose ? (
              <button
                className="w-full text-left px-3 py-1.5 hover:bg-gray-700 text-green-400"
                onClick={() => {
                  setDrawingMenu(null);
                  finishFeature('POLYGON');
                }}
              >
                ✓ Close Polygon
              </button>
            ) : (
              <div className="px-3 py-1.5 text-gray-500 italic">
                Need ≥ 3 points to close
              </div>
            )}
            <button
              className="w-full text-left px-3 py-1.5 hover:bg-gray-700 text-red-400"
              onClick={() => {
                setDrawingMenu(null);
                useToolStore.getState().clearDrawingPoints();
                useToolStore.getState().setTool('SELECT');
              }}
            >
              ✕ Cancel Drawing
            </button>
          </div>
        </>
      )}

      {/* cad-desktop-tauri-and-perf Slice P6f — the permanent N/E
         coordinate tracker lives in its own memoized sub-component
         (`CanvasCoordsPill`) so cursor moves don't reconcile the
         14k-line CanvasViewport. */}
      <CanvasCoordsPill />

      {/* C25 — the answer to "where did my linework go", put where the person asking is looking.
          Renders nothing unless the drawing has features and none of them are visible; see the
          component for why it is not shown for a partially hidden drawing. */}
      <BlankCanvasNotice />

      {/* C26 — isolate is a mode, so it is visible while it is on, with its own way out. */}
      <IsolateBadge />

      {/* Drawing rotation indicator — shown when rotation is non-zero */}
      {(() => {
        const rotDeg = drawingRotationDeg;
        if (Math.abs(rotDeg) < 0.01) return null;
        return (
          <div
            className="absolute top-2 left-1/2 -translate-x-1/2 pointer-events-none z-20 flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-mono"
            style={{ background: 'rgba(30,60,120,0.7)', color: '#93c5fd', border: '1px solid rgba(96,165,250,0.4)' }}
          >
            ⟳ View rotated {Math.round(rotDeg * 10) / 10}° · bearings unchanged
          </div>
        );
      })()}

      {/* Phase 8 §11.7 Slice 4 — Drag-to-layer chip. Visible
          when ≥1 feature is selected; draggable onto a
          LayerPanel layer row. Drop = Move (default), Alt-
          drop = Duplicate. Sits at the top-right of the
          canvas above any other overlay. */}
      <SelectionDragChip />


      {/* DRAW_IMAGE insert dialog */}
      {imageInsertState && (
        <ImageInsertDialog
          worldX={imageInsertState.wx}
          worldY={imageInsertState.wy}
          onClose={() => {
            setImageInsertState(null);
            onPlaceImageConsumed?.();
            useToolStore.getState().setTool('SELECT');
          }}
          onInsert={(image, worldW, worldH) => {
            const featureId = generateId();
            const { activeLayerId, getActiveLayerStyle } = useDrawingStore.getState();
            const layerStyle = getActiveLayerStyle();
            const feature: Feature = {
              id: featureId,
              type: 'IMAGE',
              geometry: {
                type: 'IMAGE',
                image: {
                  // Center the image on the click point (bottom-left
                  // anchor = click − half size) so it lands under the
                  // cursor instead of up-and-right of it.
                  imageId: image.id,
                  position: { x: imageInsertState.wx - worldW / 2, y: imageInsertState.wy - worldH / 2 },
                  width: worldW,
                  height: worldH,
                  rotation: 0,
                  mirrorX: false,
                  mirrorY: false,
                },
              },
              layerId: activeLayerId,
              style: { ...DEFAULT_FEATURE_STYLE, ...layerStyle },
              properties: { imageName: image.name },
            };
            useDrawingStore.getState().addFeature(feature);
            useUndoStore.getState().pushUndo(makeAddFeatureEntry(feature));
            setImageInsertState(null);
            onPlaceImageConsumed?.();
            // Switch to SELECT + select the new image so its grips +
            // properties are immediately available for scale/rotate.
            useToolStore.getState().setTool('SELECT');
            useSelectionStore.getState().select(featureId, 'REPLACE');
          }}
        />
      )}
    </div>
  );
}
