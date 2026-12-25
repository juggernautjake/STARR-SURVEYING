# Starr Forge — Build Record & Step-by-Step Testing Manual

**Date:** 2026-12-24
**Owner:** Jacob (Starr VP)
**Scope:** Everything built in the 2026-12-24 Forge push (PRs #713–#722 + the Help-menu
entry point), everything still to build, and recommendations. Written so it can be
followed line-by-line to test every feature.

Companion design doc: `docs/planning/STARR_FORGE_UX_LAYERS_PROFILES_2026-12-24.md` (PR #713)
— the *why*. This document is the *how to test* and the *what's left*.

---

## How to read this manual

Every feature is tagged with a **status**:

- ✅ **Click-testable** — you can see and exercise it in the running app.
- 🧪 **Test-verified only** — logic is built and covered by automated tests, but there is
  **no UI yet**, so there is nothing to click. It becomes click-testable after the wiring
  in Part 2 is done.
- 🔜 **Not built yet** — planned; listed in Part 2 with how it will be tested.

Each click-testable feature has: **Setup → Steps → Expected → If it fails**. Fill in the
**Result log** (Part 5) as you go.

> **Important:** None of these PRs are merged yet, and they are *stacked* (several branch
> off each other, not off `main`). To test, you either merge them in order (Part 4) or
> check out the top branch of a stack. The merge/stack order is in **Part 4**.

---

## Part 0 — Running Forge locally

1. Open a terminal in `C:\Users\jacob\Jacob Maddux\dev\STARR-SURVEYING`.
2. Install deps if you haven't lately: `npm install`
3. Start the dev server: `npm run dev`
4. Open **http://localhost:3000/admin/cad** in Chrome.
   - If it redirects to a sign-in/admin gate, sign in with the usual admin account, then
     return to `/admin/cad`.
5. You should land in the CAD editor: a dark canvas, a top **menu bar** (File / Edit /
   View / … / Help), a left tool rail, and a right-side panel (layers / properties).

**New drawing:** File → New (or the drawing that opens by default) gives you the Phase-3
default layers to draw on.

---

## Part 1 — What's built, and how to test each piece

### Legend of the 10 PRs

| PR | Title | What it is | Status |
|----|-------|------------|--------|
| #713 | Forge UX / layers / profiles doc | The design & decisions | n/a (doc) |
| #714 | Tool Spec registry | One declarative table describing all 51 tools | 🧪 |
| #715 | Native survey layer standard (data) | ~26 named drafting layers for survey work | 🧪 |
| #716 | CAD Profile registry | Civil3D / Carlson / Trimble / Starr style definitions | 🧪 |
| #717 | Transform tool sequencing | Move/Rotate/etc. deactivate consistently after one use | ✅ |
| #718 | Command reference (data) | Per-tool help generated from the registry | 🧪 |
| #719 | Tool Reference overlay (UI) | In-app "what every tool does" panel + Help-menu entry | ✅ |
| #720 | Profile-apply resolver | Pure logic to apply a CAD profile | 🧪 |
| #721 | ByLayer style primitive | The fix shape for "features ignore their layer colour" | 🧪 |
| #722 | Layer-standard apply resolver | Pure logic to add the survey standard to a drawing | 🧪 |
| #724 | Apply survey standard (UI + store) | "Apply survey standard" button in the Layers panel | ✅ |

---

### 1.1 ✅ Transform tool sequencing — "tools stop surprising me" (PR #717)

**What changed.** Before, each transform tool decided on its own whether to stay active
after one operation, and they had drifted: MOVE repeated, MIRROR stayed on, but
ROTATE/SCALE quietly dropped back to the arrow. Now the behaviour is declared once (each
tool's `modality` in the registry) and every tool obeys it:

- **One-shot** (MOVE, ROTATE, SCALE, MIRROR, FLIP, INVERT, ARRAY): after one operation the
  tool **drops back to SELECT** (the arrow). You do the thing once, you're back to picking.
- **Repeat** (COPY): stays active so you can keep stamping copies.
- **Copy mode exception:** ROTATE / SCALE / MIRROR / FLIP / INVERT run *with their Copy
  option on* will **stay active** so you can chain multiple copies — then Esc to stop.
- **Persistent** (SELECT, PAN): never "finish."
- **Draw tools** (Line, Polyline, etc.): still repeat as before.

**This is the one to feel out carefully — it's the change most likely to feel wrong if a
tool's modality is miscategorized.**

**Setup:** New drawing. Draw 2–3 lines so you have objects to transform.

**Test A — Move is now one-shot**
1. Click an object to select it.
2. Activate **Move** (toolbar, or `M`).
3. Move the object (click base point, click destination).
4. **Expected:** the tool returns to **SELECT** (arrow) automatically. You are *not* still
   in Move. Previously Move stayed active and repeated.

**Test B — Rotate / Scale / Mirror / Flip / Invert all one-shot**
1. Select an object. Activate **Rotate**. Complete one rotation.
2. **Expected:** back to SELECT.
3. Repeat for Scale, Mirror, Flip, Invert. Each should drop to SELECT after one op.

**Test C — Copy still chains**
1. Select an object. Activate **Copy**.
2. Place a copy. Place another. Place another.
3. **Expected:** Copy **stays active** between placements. Esc ends it.

**Test D — Copy mode on a transform chains**
1. Select an object. Activate **Rotate**, turn **on** its Copy option.
2. Complete a rotation.
3. **Expected:** the tool **stays active** (so you can make more rotated copies), instead
   of dropping to SELECT. Esc ends it.

**Test E — Escape always cancels mid-operation**
1. Activate any transform, click a base point, then press **Esc** before finishing.
2. **Expected:** the operation cancels and you return to SELECT with nothing changed.

**Known intentional exception — ARRAY.** Array is declared one-shot like the others, but
its polar path still re-arms once as a convenience (documented in the code at the ARRAY
commit site). If Array feels like it "goes again once," that is intentional for now — flag
it if it bothers you and we'll make it strictly one-shot.

**If it fails:** note *which* tool and *what it did instead* (stayed on? dropped off when
it shouldn't? lost your copy mode?). The fix is a one-line modality change in
`lib/cad/tools/registry.ts` plus its guard test — cheap to correct.

---

### 1.2 ✅ Tool Reference overlay — the in-app tool encyclopedia (PR #719, + Help-menu entry)

**What it is.** A searchable panel listing **every tool**, grouped, showing: what it does,
how many clicks/picks it takes, whether it repeats or is one-shot, and its hotkey. It is
generated from the Tool Spec registry (#714/#718), so it can never fall out of sync with
the actual tools.

**Entry point (built this session):** **Help menu → Tool Reference…** . (Previously the
overlay existed but nothing could open it — its hotkey ships unbound. The Help entry fixes
that. You can also assign it a key in Settings if you want one.)

**Setup:** Be in the CAD editor.

**Steps**
1. Click **Help** in the top menu bar.
2. Click **Tool Reference…** .
3. **Expected:** a modal opens titled **Tool Reference**, listing tools grouped by category
   (Draw / Modify / etc.).
4. For a few tools, check the row shows: a plain-language summary, the click/pick shape,
   whether it **repeats** or is **one-shot**, and its **hotkey** (blank if unbound).
5. Type in the **search** box (e.g. "offset", "rotate"). The list should filter live.
6. Press **Esc** (or the close control). The overlay closes.

**Cross-check against 1.1:** Move/Rotate/Scale/Mirror/Flip/Invert/Array should read
**one-shot**; Copy should read **repeat**; draw tools **repeat**. This is the same data
that drives the actual behaviour, so if the overlay says "one-shot" the tool *will* drop to
SELECT.

**If it fails:** if the menu item does nothing, the overlay didn't mount (check the console
for errors). If a tool is missing or mis-described, it's a registry data fix (#714).

---

### 1.3 🧪 Tool Spec registry (PR #714)

**What it is.** The single source of truth for all 51 tools: group, click/pick shape,
modality (persistent / one-shot / repeat / sticky), preview behaviour, hotkey id, and a
one-line summary. Compiler-enforced to cover every tool — you cannot add a tool without
describing it.

**Why there's nothing to click:** it's a data table. It *powers* 1.1 and 1.2, so you test
it *through* those. Its own correctness is locked by `__tests__/cad/` guard tests.

**How to verify (optional, developer):**
```
npx vitest run __tests__/cad/tool-contract-ratchet.test.ts
```

---

### 1.4 🧪 Native survey layer standard (PR #715)

**What it is.** ~26 named, grouped drafting layers tuned for survey work (boundary,
easements, improvements, topo, utilities, annotation, etc.), with sensible colours, line
weights and line types. It carries the existing Phase-3 default layers through *verbatim*
and adds the survey ones on top — so turning it on never disturbs layers you already have.

**Why there's nothing to click yet:** there is no "Apply standard" button in the UI yet
(that's Part 2.2). Right now it's the data + the pure logic (#722) that a button will call.

**How it will be tested:** see **2.2** — once the button exists, applying it to a drawing
adds the missing survey layers and leaves your existing ones untouched.

---

### 1.5 🧪 CAD Profile registry (PR #716)

**What it is.** Four profiles — **Starr** (native), **Civil 3D**, **Carlson**, **Trimble**
— each defining the *interaction style* of that CAD world: command aliases (e.g. typing
`L` / `PL` / `CO`), terminology (what things are called), and hotkey overrides. This is the
white-label core: a firm coming from Carlson can keep typing Carlson commands.

**Why there's nothing to click yet:** there is no profile switcher UI yet (Part 2.1), and
nothing consumes the profile at runtime yet. The *logic* to apply a profile is built and
tested (#720).

**How it will be tested:** see **2.1** — pick "Carlson," then confirm Carlson command
aliases and terminology take effect.

---

### 1.6 🧪 Command reference data (PR #718)

**What it is.** The per-tool help content (summary, click-shape help, modality help,
hotkey label) generated from the registry. This is the data the overlay in 1.2 renders.

**How to verify (through the UI):** everything you see in the Tool Reference overlay (1.2)
is this. If the overlay reads correctly, this is correct.

---

### 1.7 🧪 Pure resolvers — the pre-built logic (PRs #720, #721, #722)

These are **pure functions**: they compute *what should change* without touching the app.
They exist so the risky "live wiring" in Part 2 is a thin, safe layer on top of logic that
is already proven by tests. There is nothing to click; each is locked by its test file.

| PR | Resolver | What it computes | Test file |
|----|----------|------------------|-----------|
| #720 | `resolveProfileApplication` | effective hotkeys + command aliases + terminology for a chosen profile | `profile-apply.test.ts` |
| #721 | `makeByLayerStyle` / `toByLayer` | a ByLayer style, and a migration that frees a feature to inherit its layer | `by-layer-style.test.ts` |
| #722 | `resolveLayerStandardApplication` | which survey layers/groups to *add* to a drawing (strictly additive) | `apply-layer-standard.test.ts` |

**Developer verification (all green as of this writing):**
```
npx vitest run __tests__/cad/
```

---

## Part 2 — What still needs to be built (the live wiring)

This is the honest remaining work. Each item **consumes a tested resolver from Part 1**, so
the logic is done; what's left is connecting it to the running app and the UI. These touch
live state/render, so they need your eyes after each one. Ordered by **risk, lowest first**.

### 2.1 🔜 Profile switcher (UI + store wiring) — consumes #716 + #720

**Build:** a dropdown in Format/Preferences listing Starr / Civil 3D / Carlson / Trimble.
On change, call `resolveProfileApplication(profile)` and push the result into the hotkey
store (aliases + overrides) and terminology.
**Risk:** medium — it writes into the hotkey store.
**How you'll test it:**
1. Open Preferences → set profile to **Carlson**.
2. Type a Carlson command alias (e.g. `CO` for copy) → the matching tool activates.
3. Check a renamed term appears where the profile renames it.
4. Switch back to **Starr** → aliases/terms revert.
5. Confirm your *custom* keybindings aren't clobbered by the switch.

### 2.2 ✅ BUILT (PR #724) — "Apply survey standard" button — consumes #715 + #722

**Built this session.** A `applySurveyLayerStandard` drawing-store action (strictly
additive — appends only ids the drawing doesn't already have, so it can never overwrite,
recolour, reorder or drop an existing layer) and an **"Apply survey standard"** button in
the **Layers-panel footer** (next to "New Layer"). It confirms first, applies, then reports
what it added. Undo reverts it. 7 tests (5 real store-behaviour + 2 wiring); full CAD suite
green. Branch `feat/forge-apply-layer-standard-ui`, stacked on #722.

**Test it by hand** (needs #724's stack checked out — see Part 4):
1. New drawing → make sure the **Layers panel** is open (View → Show Layer Panel). Note the
   current layers (a fresh drawing has Survey Info + Layer 1).
2. Click **Apply survey standard** in the panel footer → confirm the dialog.
3. **Expected:** the survey drafting layers appear (boundary, easements, topo, utilities,
   annotation, …) grouped; **Survey Info** and **Layer 1** are still there, unchanged, in
   their original leading position; nothing is duplicated. A summary says how many were
   added.
4. Click it **again** → **Expected:** "Every standard layer is already in this drawing —
   nothing was added."
5. Press **Undo** (Ctrl+Z) after an apply → the added layers go away.
6. **Edge:** rename/recolour an existing layer, then Apply → your edited layer is untouched.

### 2.3 🔜 ByLayer fix — the real colour bug — consumes #721

**The bug:** when you set a layer's colour, objects drawn on it don't all follow, because
~25 draw sites *bake* the active layer's colour onto each feature at creation instead of
leaving it to inherit. The style system already supports inheritance (`color: null` = "use
my layer"); the draw sites just don't use it.
**Build:** swap those ~25 draw sites to create features with `makeByLayerStyle()` (inherit),
and run `toByLayer()` as a one-time migration over existing features so old drawings heal.
**Risk:** highest of the three — it touches every draw path. Do it in one careful PR with a
before/after test drawing.
**How you'll test it:**
1. Make a layer, set its colour to red. Draw a line on it → line is red.
2. Change the layer colour to blue → **Expected:** the line turns **blue** (it followed).
   *Today it would stay red.*
3. Open an **old** drawing, run the migration → recolour a layer → its objects follow.
4. Confirm objects with a deliberately overridden colour still keep their override.

### 2.4 🔜 ARRAY one-shot decision — consumes #717

Decide whether Array's polar re-arm (the "goes once more" convenience) should stay or Array
should be strictly one-shot like the rest. **Testing:** feel it in 1.1 Test (ARRAY note)
and tell me which you prefer; the change is one line + guard test.

### 2.5 🔜 Repeat-last-command (Space / Enter)

Classic CAD nicety: tapping **Space** or **Enter** with nothing active re-runs your last
tool. **Build:** a small handler in `useHotkeys` reading the last-used tool.
**Risk:** low-medium (must not hijack Space/Enter while typing in a field or in text tools).
**How you'll test it:** run a tool, finish, tap Space → the same tool re-activates; verify
it does **not** fire while typing in an input or placing text.

---

## Part 3 — Recommendations

1. **Test in stack order (Part 4), not all at once.** Several PRs branch off each other; a
   feature can't be judged on a branch that's missing its base.
2. **Feel out #717 first and hardest.** It changes muscle memory. If any tool's
   stay/deactivate feels wrong, it's a one-line modality fix — catching it now is cheap.
3. **Do #2.2 (Apply layer standard) next — it's the safest win** and makes #715 real.
4. **Schedule #2.3 (ByLayer) deliberately.** It's the biggest day-to-day UX improvement
   (layer colours finally behave), but it's also the riskiest edit. One focused PR, with a
   test drawing opened before and after, and your click-test before merge.
5. **Profiles (#2.1) are the white-label headline** — the thing that lets another firm
   adopt Forge without relearning commands. Worth polishing once the switcher works.
6. **Tutorials are the next phase, not this one.** The Tool Reference overlay (1.2) is the
   seed: it already describes every tool from the registry. Full step-by-step tutorials and
   "how layers work" lessons build on that data next.
7. **Packaging / publishing / full QA is a later dedicated phase** (per your call). Nothing
   here assumes a build/ship step yet.
8. **Don't "fix" the ByLayer default** — `DEFAULT_FEATURE_STYLE` is *already* correct
   (ByLayer). The bug is only at the draw sites. #721 is the right-shaped fix.

---

## Part 4 — Merge / test order (respect the stack)

Branches off `main` (can merge independently):
- #713 `docs/forge-ux-layers-profiles`
- #714 `feat/forge-tool-spec-registry`
- #715 `feat/forge-survey-layer-standard`
- #721 `feat/forge-bylayer-primitive`
- (this doc) `docs/forge-testing-manual`

Stacks (merge base **before** child):
- #714 → **#717** `feat/forge-wire-modality` (transform sequencing)
- #714 → **#716** `feat/forge-cad-profiles` → **#720** `feat/forge-profile-apply`
- #714 → **#718** `feat/forge-command-reference` → **#719** `feat/forge-tool-reference-ui`
- #715 → **#722** `feat/forge-layer-standard-apply` → **#724** `feat/forge-apply-layer-standard-ui` (Apply survey standard button — check this one out to test 2.2)

**Suggested testing path without merging:** check out the **top** branch of each stack to
test that feature with its base included — e.g. `git checkout feat/forge-tool-reference-ui`
to test the overlay (1.2), `git checkout feat/forge-wire-modality` to test sequencing (1.1).
Run `npm run dev` after each checkout.

> I never merge PRs — that's yours. This is just the order that keeps each branch coherent.

---

## Part 5 — Result log (fill in as you test)

| # | Feature | Pass / Fail | Notes (what it did instead) |
|---|---------|-------------|-----------------------------|
| 1.1A | Move is one-shot | | |
| 1.1B | Rotate/Scale/Mirror/Flip/Invert one-shot | | |
| 1.1C | Copy chains | | |
| 1.1D | Copy-mode transform chains | | |
| 1.1E | Esc cancels | | |
| 1.1 | ARRAY re-arm — keep or kill? | | |
| 1.2 | Tool Reference overlay opens from Help | | |
| 1.2 | Search filters; Esc closes | | |
| 1.2 | Modality column matches 1.1 | | |
| 2.1 | Profile switcher (after build) | | |
| 2.2 | Apply layer standard (after build) | | |
| 2.3 | ByLayer colour follows (after build) | | |
| 2.5 | Repeat-last-command (after build) | | |

---

## Appendix — file map (for whoever does the wiring)

- Tool registry / modality: `lib/cad/tools/registry.ts`
- Post-op decision: `lib/cad/tools/tool-end.ts` (`resolveToolEnd`)
- Transform commit sites (already wired): `app/admin/cad/components/CanvasViewport.tsx`
- Tool Reference overlay: `app/admin/cad/components/ToolReferenceOverlay.tsx`;
  data: `lib/cad/tools/command-reference.ts`; entry: Help menu in
  `app/admin/cad/components/MenuBar.tsx`
- Survey layer standard: `lib/cad/styles/survey-layer-standard.ts`;
  apply resolver: `lib/cad/styles/apply-layer-standard.ts`
- CAD profiles: `lib/cad/profiles/registry.ts`;
  apply resolver: `lib/cad/profiles/apply.ts`
- ByLayer primitive: `lib/cad/styles/by-layer.ts`; cascade: `lib/cad/styles/style-cascade.ts`;
  draw sites to swap: grep `getActiveLayerStyle` in `app/admin/cad/`
- Layer store: `lib/cad/store/drawing-store.ts` (layers/groups are Records keyed by id)
- Hotkeys: `lib/cad/hotkeys/registry.ts`, `app/admin/cad/hooks/useHotkeys.ts`
