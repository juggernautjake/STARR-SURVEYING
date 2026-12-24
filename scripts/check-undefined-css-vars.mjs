// scripts/check-undefined-css-vars.mjs — find CSS custom properties that are READ but DEFINED NOWHERE.
//
// The gap the inline-hex ratchet and the theme-adoption ratchet both leave open. Those two guard
// against colours a token cannot reach; this one guards the opposite failure — a `var(--x)` whose
// `--x` is declared in no stylesheet at all.
//
// WHY IT MATTERS — this is a live rendering bug, not a style preference. `var(--color-red)` with no
// fallback and no definition resolves to the property's *invalid/initial* value: the Starr-red header
// background in Header.css rendered with no colour until --color-red was defined (2026-12-24). A
// `var(--x, #hex)` with a fallback merely opts out of theming; a bare `var(--x)` with no definition
// renders nothing. This catches the loud half.
//
// A var() FALLBACK counts as a definition for this check — `var(--x, #fff)` always renders something,
// so it is not the bug this guard is about (the inline-hex ratchet owns the fallback-is-debt question).
//
// Usage:
//   node scripts/check-undefined-css-vars.mjs           → report undefined custom properties
//   node scripts/check-undefined-css-vars.mjs --check   → exit 1 if any undefined (beyond the allowlist)
import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.next', '.git', 'dist', 'build', '.claude']);
// /dnd and /AndrewAsh run their own theme systems (see theme-vars-are-adopted.test.ts) — not this question.
const SKIP_PATH = (p) => p.includes(`${path.sep}dnd${path.sep}`) || p.includes('AndrewAsh');

// Custom properties set at RUNTIME (JS `style.setProperty`, data-attr themes, third-party) that no
// stylesheet declares. Add a name here only when it is genuinely defined outside CSS, with a reason.
const ALLOWLIST = new Set([
  // (none yet — populate as real runtime-set vars surface)
]);

function walk(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (SKIP_PATH(p)) continue;
    if (e.isDirectory()) walk(p, out);
    else if (/\.(css|tsx|ts)$/.test(e.name)) out.push(p);
  }
  return out;
}

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

/** Every custom property DEFINED anywhere: `--x:` in CSS, `'--x':`/`"--x":` in style objects, and
 *  `setProperty('--x', …)` in JS. A var() fallback also defines (the read can't render nothing). */
function collectDefined(files) {
  const defined = new Set();
  for (const f of files) {
    const src = stripComments(fs.readFileSync(f, 'utf8'));
    // `--x:` in CSS and `'--x':` / `"--x":` quoted keys in JS/TSX style objects (optional closing quote).
    for (const m of src.matchAll(/(?:^|[;{]\s*|['"])(--[a-z0-9-]+)['"]?\s*:/gim)) defined.add(m[1]);
    for (const m of src.matchAll(/setProperty\(\s*['"`](--[a-z0-9-]+)['"`]/g)) defined.add(m[1]);
    // the fallback side of a var() — `var(--a, var(--b, …))` — means --a never renders nothing.
    for (const m of src.matchAll(/var\(\s*(--[a-z0-9-]+)\s*,/g)) defined.add(m[1]);
  }
  return defined;
}

/** Every custom property READ with NO fallback: `var(--x)` not followed by a comma. */
function collectBareReads(files) {
  const reads = new Map(); // name -> [files]
  for (const f of files) {
    const src = stripComments(fs.readFileSync(f, 'utf8'));
    for (const m of src.matchAll(/var\(\s*(--[a-z0-9-]+)\s*\)/g)) {
      const name = m[1];
      if (!reads.has(name)) reads.set(name, new Set());
      reads.get(name).add(f);
    }
  }
  return reads;
}

/** The scan, as data — so a vitest test can assert on it. `{ name, files }[]`, sorted. */
export function findUndefinedCssVars(root = process.cwd()) {
  const files = walk(path.join(root, 'app'));
  const defined = collectDefined(files);
  const reads = collectBareReads(files);
  return [...reads.keys()]
    .filter((name) => !defined.has(name) && !ALLOWLIST.has(name))
    .sort()
    .map((name) => ({
      name,
      files: [...reads.get(name)].map((f) => path.relative(root, f).split(path.sep).join('/')).sort(),
    }));
}

// Run the CLI only when invoked directly (`node scripts/check-undefined-css-vars.mjs`), not on import.
const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]).endsWith('check-undefined-css-vars.mjs');
if (invokedDirectly) {
  const root = process.cwd();
  const reads = collectBareReads(walk(path.join(root, 'app')));
  const undefinedList = findUndefinedCssVars(root);
  const undefinedVars = undefinedList.map((u) => u.name);

  if (undefinedVars.length === 0) {
    console.log(`No undefined CSS custom properties. (${reads.size} distinct bare var() reads, all defined.)`);
  } else {
    console.log(`${undefinedVars.length} CSS custom propert${undefinedVars.length === 1 ? 'y is' : 'ies are'} READ with no fallback and DEFINED NOWHERE:\n`);
    for (const { name, files: where } of undefinedList) {
      const shown = where.slice(0, 4).join(', ') + (where.length > 4 ? `, +${where.length - 4} more` : '');
      console.log(`  ${name}  —  ${shown}`);
    }
    console.log(`\nDefine each in app/styles/tokens.css (alias the canonical token it meant), or add a`);
    console.log(`var() fallback, or allowlist it in this script if it is set at runtime.`);
    if (process.argv.includes('--check')) process.exitCode = 1;
  }
}
