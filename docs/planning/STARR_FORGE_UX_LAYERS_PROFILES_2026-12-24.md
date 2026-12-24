# Starr Forge — UX, Layers, Tool Sequencing & CAD Profiles

**Date:** 2026-12-24 · **Owner:** Jacob Maddux (VP) · **Status:** design / proposal
**Scope:** How the Forge CAD app should work as a *product for other firms* — a declarative tool model, a sound layer model, a unified hotkey/command system, switchable **CAD Profiles** (Civil 3D / Carlson / Trimble / Starr), drawing-speed efficiency, and a tutorials roadmap.

> This is a design doc, not a change. It is grounded in a read of the current code (Dec 2026); every
> "today" claim cites a file. It builds on the completed CAD phase docs — Phase 3 (styles/symbols),
> Phase 8 (UX controls), the click-order contract — rather than restating them.

---

## 0. The ask (what this answers)

Jacob, 2026-12-24: make Forge *viable for other surveying firms* — professional, standardized, fast
to draw with. Specifically: (a) switchable **CAD styles** so someone from a Civil 3D / Carlson /
Trimble background feels at home, with Starr's own native style alongside; (b) a layer model that
"makes the most sense"; (c) **layer and action sequencing** — tools that deactivate after one use vs
stay active, and why; (d) a fleshed-out **hotkey** system; (e) tools that behave the way a user would
*intuit*; (f) eventually, **tutorials** for every tool, action, and how layers work.

---

## 1. Current state — honest breakdown

Forge is a real CAD app, not a prototype: ~128 components (~67k lines) over a mature engine
(`lib/cad/`) — Zustand stores for drawing/tools/layers/hotkeys/selection/undo/viewport, a survey
code→style pipeline, DXF read/write, cursors, calculators, and an AI drafting engine. The bones are
good. The gaps are in **consistency and configurability**, which is exactly what "product for other
firms" needs.

### 1.1 Tools & sequencing
- **51 tools** in one flat `ToolType` union (`lib/cad/types.ts:779`): select/pan, 16 draw, 8
  transform, ~18 modify, 5 measure/annotate.
- **There is no modality flag.** Each tool's click handler in `CanvasViewport.tsx` hard-codes its own
  ending. Result — the behavior is *accidental and inconsistent*:
  - DRAW tools **repeat** (clear points, stay active).
  - Transform tools **disagree with each other**: `MOVE` repeats (ends via `resetToolState()`, which
    preserves `activeTool`), while `ROTATE`/`SCALE`/`MIRROR` are **one-shot** (`setTool('SELECT')`),
    and `COPY` deliberately chains. Three behaviors in one conceptual group — this *is* the user's
    "sometimes it deactivates, sometimes it doesn't," and it is unintentional.
  - Most modify/pick tools repeat; `INVERSE` is one-shot while sibling measure tools repeat.
- **No declarative per-tool spec.** Behavior is split three ways — the click handler
  (`CanvasViewport.tsx`), the prompt text (`CommandBar.tsx getPromptHint`, a ~200-line `switch`), and
  parked-pick fields (`tool-store.ts`). The only "spec" is **prose**: `docs/cad-click-order-contract.md`.
  The `ToolBar.tsx` descriptor array has label/shortcut/icon but **no modality/pick-count**.
- This scatter has already caused shipped bugs — the "C14/C14b" comments in `tool-store.ts:5` document
  Escape stealing the whole tool instead of the pending pick, and the command line stuck asking for a
  pick already made: *"two symptoms, one missing definition."* Good news: there's already an audit +
  ratchet (`scripts/cad-tool-contract-audit.mjs`, `__tests__/cad/tool-contract-ratchet.test.ts`).
- Snap / ortho / polar are **global** (`CanvasViewport.tsx`), driven by `DrawingSettings` + `ToolState`.

### 1.2 Layers & how a feature gets its layer
- **Layer model** (`types.ts:716`): `visible, locked, frozen, color, lineWeight, lineTypeId, opacity,
  groupId, sortOrder, isProtected, autoAssignCodes[]`. **No plot/print flag, no plot styles.**
- Ships **only 2 default layers** (`default-layers.ts`): `SURVEY-INFO` (title-block furniture) and
  `DEFAULT` ("Layer 1"). The ~15 category layers (BOUNDARY-MON, UTILITIES, TOPO, FENCES…) referenced
  by the code library are **not seeded** — they only appear on import.
- **Dual-mode layer assignment** (the crux):
  - **Hand drawing → the active layer** (AutoCAD-style). The tool does *not* choose the layer; every
    manual commit stamps `layerId: activeLayerId`.
  - **Imported field data → the survey code** (`import-pipeline.ts:110`, `codeDef.defaultLayerId ??
    'MISC'`) — Carlson/field-to-finish style.
  So the two halves of the app follow two different philosophies, and neither is configurable per firm.
- **ByLayer is modeled but undermined.** `FeatureStyle` allows `null` = "inherit from layer"
  (`constants.ts:110`), but at draw time `getActiveLayerStyle()` (`drawing-store.ts:1430`) copies the
  layer's concrete color/weight **onto every drawn feature**. Consequence: **changing a layer's color
  does not recolor the geometry already on it** — the opposite of what any AutoCAD/Civil 3D/Carlson
  user expects.
- Strong pieces to keep: rich `PointCodeDefinition` + ~130-entry `MASTER_CODE_LIBRARY`, suffix linework
  (`B`/`E`/`C`/`A`), auto-spline, reversible **isolate**, and named **layer states** with careful
  "leave unknown layers alone" handling.

### 1.3 Hotkeys & commands
- **Hotkeys are already a declarative, persisted, scoped registry** — `lib/cad/hotkeys/registry.ts`
  (~80 actions), a prefix-tree chord engine, `localStorage`-persisted user bindings, and contexts
  (`GLOBAL/CANVAS/COMMAND_BAR/DIALOG`) with conflict detection. **But** the action→behavior map is a
  hardcoded `switch` in `useHotkeys.ts`, and **there is no remap UI** (Phase 8 spec'd one; it never
  shipped).
- **Command line + palette** both exist: `CommandBar` parses aliases (`L`, `PL`, `CO`, `RO`…) *and*
  coordinates (`@dist<angle`, bearing+distance `N45-30-15E 150.00`); `Ctrl+K` palette fuzzy-searches.
  The two alias lists are **duplicated** (two sources of truth).
- **Preset seed exists**: `lib/cad/hotkeys/presets.ts` ships `AUTOCAD_PRESET` + `applyHotkeyPreset` —
  but it's **AutoCAD-only and hotkeys-only**.

### 1.4 Import / export & interop
- **Import (broad):** LandXML, Trimble JobXML, Leica GSI, Carlson/Topcon RW5, CSV/TXT PNEZD, DXF,
  GeoJSON, Traverse `.TRV`, parsed deeds.
- **Export:** CSV/PNEZD, TRV (+bundle), **DXF**, LandXML, **sealed PDF**, GeoJSON, per-layer, zip
  deliverable.
- **Fidelity gap:** DXF writer is **R12/AC1009 ASCII, ACI color only, no true lineweight**, SPLINE→
  sampled polyline, and the reader ignores SPLINE/TEXT/INSERT/DIMENSION. **No DWG.** This limits
  round-tripping with a Civil 3D shop.

### 1.5 Tutorials / onboarding
- **None.** Only a keyboard cheat-sheet overlay (`?`) and a Help menu with "Keyboard Shortcuts / About."
  Greenfield.

---

## 2. The one idea that ties it together: a declarative **Tool Spec registry**

Almost every problem above is the same shape — *behavior that should be data is instead code scattered
across callers.* The fix is a single source of truth each subsystem reads:

```ts
// lib/cad/tools/registry.ts  (proposed)
interface ToolSpec {
  id: ToolType;
  group: 'select' | 'draw' | 'transform' | 'modify' | 'annotate' | 'measure';
  shape: ClickShape;            // the existing click-order-contract shapes, now in code
  picks: PickSpec[];            // ordered: what each click/field means + its prompt text
  modality: 'one-shot' | 'repeat' | 'sticky';   // §3 — the missing flag
  cursor: CursorId;             // already a table in cursors/manager.ts — move its source here
  defaultHotkeyId?: string;     // link to hotkeys/registry.ts, not a duplicate string
  options?: OptionSchema;       // what ToolOptionsBar renders (fillet radius, divide count…)
  preview: 'live' | 'cursor-ghost' | 'none';    // the contract's 4th question, declared
  aiToolName?: string;          // bridges lib/cad/ai/tool-registry.ts
}
```

Then:
- the **canvas click handler** becomes a small state machine driven by `spec.picks` + `spec.modality`
  (instead of 15 ad-hoc `setTool`/`resetToolState` call sites);
- **`CommandBar` prompts** come from `spec.picks[stage].prompt` (delete the giant `switch`);
- **Escape / Enter / cursor / toolbar tooltips / the AI tool-registry / the audit / tutorials** all
  read the same spec.

This is the exact "scattered behavior → one definition" move that fixed C14/C14b, generalized so new
tools and new *profiles* can't reintroduce the drift. It is the prerequisite for everything below.

---

## 3. Layer & action **sequencing** (modality)

Jacob: *"sometimes when we click to place something, the tool should deactivate, and sometimes keep
working."* The right model has **three modalities**, declared per tool, overridable per profile:

| Modality | Behavior | Default for |
|---|---|---|
| **one-shot** | Do it once, drop back to SELECT. | Destructive/rare single acts where staying armed is dangerous or surprising — e.g. a one-off `MIRROR`, `SCALE`. *(Civil 3D actually repeats these; see profiles.)* |
| **repeat** | Stay active, start the next instance; Escape exits. | The default for all **draw** tools and most **modify** tools — fast placement of many. |
| **sticky-until-settings-change** | Repeat, but re-prompt if a key option changed. | Numeric-assisted tools (OFFSET, POINT_AT_DISTANCE). |

Rules that make it *intuitive* (the acceptance bar is the existing 4-question contract):
1. **Within a family, modality is uniform.** All transforms behave the same (today MOVE/ROTATE/SCALE
   disagree — fix that). Pick one family rule; don't let it fall out of `resetToolState` vs `setTool`.
2. **Escape is always the exit, from any state** (already the contract). One press abandons the pending
   pick; a second leaves the tool; a third clears selection.
3. **Repeat-last-command** on `Space`/`Enter` when idle (AutoCAD muscle memory) — re-arm the last tool
   with its last settings. Currently absent; high value for speed.
4. **Modality is a profile knob.** A Civil 3D user expects most commands to repeat only if they
   enabled it; a Carlson user expects linework tools to stay hot. One flag per tool per profile.

### Layer-side sequencing
- When a tool runs, **where the geometry lands must be predictable and visible**: the active layer is
  shown in the status bar and the command prompt ("drawing on **TOPO**"). Switching the active layer is
  one hotkey/field, not a dialog.
- **Code-aware drawing (new):** optionally, a draw tool can be *code-driven* even when hand-drawing —
  type a code (e.g. `FL` fence line) and the tool adopts that code's layer/symbol/linetype, exactly as
  import does. This unifies the two halves of §1.2 and is how Carlson/Trimble users expect to work.

---

## 4. The layer model — how it *should* work

Keep the data model; fix three things and add one.

### 4.1 Honor ByLayer (correctness fix)
Store drawn features with **`null` style fields** (inherit) unless the user explicitly overrides, and
resolve color/weight/linetype through the layer at render time. Then "change the TOPO layer to green"
recolors every TOPO entity — the single most expected CAD behavior, currently broken (`drawing-store.ts:1430`).
Keep an explicit "override" affordance (the Property panel) for the rare per-entity case. This is a
contained change with a clear test: set layer color → assert geometry re-renders.

### 4.2 Seed a real layer standard (not 2 layers)
Ship a **named layer standard** as data (a profile artifact, §5): a coherent set (BOUNDARY, BOUNDARY-MON,
SURVEY-CTRL, TOPO, UTILITIES-*, FENCES, EASEMENTS, ANNOTATION, SHEET/SURVEY-INFO…) with color/weight/
linetype per layer and a documented **naming scheme**. A fresh hand-drawing should start properly
layered, not on "Layer 1." Provide at least: a **Starr standard**, plus profile-matched standards
(§5). Let a firm import their own as a layer-state/standard file.

### 4.3 Add plot/print state per layer
Add a **`plottable`** flag (and, later, a plot-style/CTB concept). Surveyors routinely keep construction
geometry non-plotting. Today only `PrintConfig.layerOverrides` carries this, outside the layer model.

### 4.4 Keep & surface the good parts
Named **layer states** and reversible **isolate** are strong — expose them more prominently (a layer
states dropdown, an isolate toggle on selection). Freeze already excludes snap/selection — document it.

### 4.5 The description-key table, user-editable
Promote the code→layer/symbol/linetype mapping (today a hardcoded `defaultLayerId`, applied only on
import) into a **user-editable description-key table** per profile — Civil 3D "description keys" /
Carlson "field-to-finish" / Trimble "feature code list (FXL)". This is the single most recognizable
"your CAD, our way" surface for a survey firm.

---

## 5. **CAD Profiles** — the headline feature

This is the "different CAD styles" idea, made concrete. A **CAD Profile** is a *named, switchable bundle*
that makes Forge behave like the tool a user already knows — the **white-label of interaction**, parallel
to the visual themes the admin already has. One selector, persisted per user (and settable as a firm
default).

A profile bundles **all** the config that is today scattered across three disconnected stores
(hotkeys, templates, code-style) plus the new tool/layer config:

| Profile layer | What it sets | Where it lives today |
|---|---|---|
| **Hotkeys + chords** | key bindings | `hotkeys/presets.ts` (only AUTOCAD) |
| **Command aliases** | `L`, `CO`, `PL`, vendor command names | `CommandBar` switch (dup) |
| **Tool modality defaults** | which families repeat vs one-shot (§3) | *nothing — new* |
| **Snap/ortho/polar defaults** | running snaps on/off, ortho default | global settings |
| **Layer standard** | the seeded layer set + naming (§4.2) | *nothing — new* |
| **Description-key table** | code→layer/symbol/linetype (§4.5) | one global library |
| **Terminology & UI** | "Pline" vs "Polyline", status-bar labels, command-line phrasing | hardcoded |
| **Units/precision/coordinate order** | N,E vs E,N; bearing vs azimuth display | scattered |

### Shipping profiles
- **Starr** (native default) — our own opinionated, fast, survey-first model. This is the one we polish
  hardest; the others are *familiarity shims* on top of the same engine.
- **AutoCAD / Civil 3D** — AutoCAD aliases (extend the existing preset), description keys, NCS-style
  layer names, commands repeat per `MULTIPLE`/right-click-repeat convention, N,E + bearings, DXF export
  tuned for round-trip (needs §6).
- **Carlson** — field-to-finish terminology, linework codes hot by default, PNEZD, its layer habits.
- **Trimble (Business Center / Access)** — feature-code (FXL) description keys, Trimble layer/feature
  naming, its snapping/stakeout vocabulary.

### Build order for profiles (de-risked)
1. **Unify the three stores** behind one `cad-profile-store` (persisted to the **backend per user**, not
   just `localStorage` — multi-device, and a firm-level default). *(Ties to the white-label/productization
   work: a firm's profile is part of its tenant config.)*
2. **Collapse the duplicate alias lists** into profile data (one source of truth).
3. Add the **tool modality** + **layer standard** + **description-key** layers to the profile (needs §2
   and §4).
4. Author the four built-in profiles as data; add the **hotkey remap UI** (Phase 8's missing page) so a
   user can fork any profile.

A profile is *data*, so a firm customer can be shipped a tuned profile without a code change — which is
the whole productization goal.

---

## 6. Efficiency — "draw quickly"

Beyond modality (§3), the high-leverage speed wins, roughly in order:
1. **Repeat-last-command** (Space/Enter idle) and **sticky tools** (§3) — fewer trips to the toolbar.
2. **Dynamic input at the cursor** — type length/bearing inline while drawing (the parser already exists
   in `CommandBar`; surface it at the crosshair). Bearing+distance entry is survey bread-and-butter.
3. **Running object snaps + snap tracking** done well, with a clear snap marker (foundation exists).
4. **One-source prompts** (§2) so the command line always tells you the next click — speed is mostly
   *not hesitating*.
5. **AI drafting as an accelerator, not a mode** — the engine exists (`lib/cad/ai-engine/`); keep it one
   keystroke away for "draw the linework from these coded points," but never required.
6. **Measured, not vibes:** keep the click-order audit + ratchet; add a "time-to-first-pick" and
   "clicks-per-feature" check on the common flows so regressions show up as numbers.

---

## 7. Tutorials roadmap

Built *on* the Tool Spec registry (§2), so tutorials stay correct as tools change:
1. **Phase 1 — self-documenting tools.** Every tool answers the 4 questions (prompt, end, escape,
   preview) from its spec. This is the floor and it's measurable today.
2. **Phase 2 — "how layers work" + "how tools work" explainers** — short, in-app, profile-aware (shows
   the user's own hotkeys/aliases). A Help → Learn panel.
3. **Phase 3 — interactive coachmarks / guided tasks**: "draw a boundary from a deed," "label a
   distance," "set up layers," driven by the registry's pick steps so the tour knows the real sequence.
4. **Phase 4 — a tool/command reference** generated from the registry (every tool, its shape, modality,
   hotkey, options) — always in sync because it's generated, not written.
5. Reuse Starr Academy (`app/admin/learn/`) for longer-form lessons; keep quick help in-canvas.

---

## 8. Interop fidelity (enabling Civil 3D shops)
- Raise DXF to at least **AC1018/2004**: true lineweights, real SPLINE/TEXT/INSERT read+write, layer
  plot flags. This is what lets a profile claim "round-trips with Civil 3D."
- **DWG** is a bigger lift (needs a library/service); scope separately once DXF is solid.
- These are interop, distinct from the *interaction* profiles — a profile can prefer a DXF flavor, but
  fidelity is engine work.

---

## 9. Suggested sequencing (phased, reviewable)

| # | Work | Unlocks | Risk |
|---|---|---|---|
| **A** | **Tool Spec registry** (§2); migrate click handler + prompts + Escape + cursor + audit to read it | everything; kills modality drift | med (touches canvas) — ratchet protects it |
| **B** | **ByLayer correctness** (§4.1) | layer edits recolor geometry | low, contained + testable |
| **C** | **Modality in the registry** (§3) + repeat-last-command | the "deactivate vs stay" fix | low once A lands |
| **D** | **Unify the 3 config stores → `cad-profile-store`** (backend, per user) (§5.1–5.2) | profiles; firm defaults | med (persistence) |
| **E** | **Seed layer standard + plottable + description-key table** (§4.2–4.5) | pro layering; Carlson/Civil3D feel | med |
| **F** | **Author 4 profiles + hotkey remap UI** (§5) | the headline feature | low after D/E |
| **G** | **Tutorials** (§7) + **DXF fidelity** (§8) | onboarding; interop | tutorials low; DXF med |

A → B → C are the foundation and are worth doing first regardless of the profiles decision; D–F deliver
the customer-facing "CAD styles"; G is polish/interop.

---

## 10. Decisions — LOCKED 2026-12-24 (Jacob: "do what you think is best")
1. **Native-first.** Polish the **Starr** profile as the flagship; Civil3D/Carlson/Trimble are
   *familiarity shims* on the same engine (hotkeys/aliases/terminology/layer-standard), not
   high-fidelity clones. High-fidelity emulation is explicitly out of scope for now.
2. **Profile persistence = both.** A firm sets a default profile (tenant config); a user may fork and
   customize it. Persisted to the backend per user, not just `localStorage`.
3. **Interop:** raise DXF to **2004 fidelity** as mid-term engine work (step G); **DWG is deferred** to
   its own scoped effort. DXF R12 + sealed PDF is acceptable for the first internal cut.
4. **v1 "CAD styles" scope = step F** (hotkeys + command aliases + terminology + a seeded layer
   standard). Description-key tables and DXF-2004 fidelity follow as fast-follows, not v1 blockers.

**Build start:** steps **A** (Tool Spec registry) and **B** (ByLayer fix) proceed now — both are
foundational and worth doing regardless of the profile work. **Packaging, publishing, and full
end-to-end testing are a dedicated later phase** (per Jacob 2026-12-24); until then, prefer safe,
additive, test-guarded increments and keep the riskier canvas-pipeline rewiring (A2+) and render-path
changes for that testing push, where they can be verified in the running app.
