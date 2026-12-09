# Weather ASCII Tiles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quick switch tiles each show a subtle ASCII animation matching their scenario's weather (rain falls, clouds drift, clear gets a sun), via two new engine modes and an extended weather→mode mapping.

**Architecture:** Add two stateless field functions (`clouds`, `sun`) to the existing SRT-B&W ASCII engine (`public/srtbw/bundle.js`), extend the pure `asciiModeFor()` mapping in `public/app.js` (which already drives the "now running" field), and mount quiet per-tile fields in `admin.html`'s quick switch render, destroying old instances before each re-render.

**Tech Stack:** Vanilla browser JS (no dependencies), `node --test` with `vm`-loaded front-end files, GitHub Actions syntax check.

**Spec:** `docs/superpowers/specs/2026-12-09-weather-ascii-tiles-design.md`

## Global Constraints

- Zero dependencies — tests use `node --test` only; no npm packages.
- SRT-B&W identity: black & white, design tokens only, no emoji, no decorative colour.
- Reduced motion: the engine already freezes fields (one static frame) — new modes inherit this; do not bypass it.
- No leaked field instances: tiles re-render via `innerHTML` on every `refresh()`; every mount must be paired with a `destroy()`.
- GPG signing: `commit.gpgsign=true` with a hardware key; from the agent shell signing only works while the user's PIN cache is warm. If `git commit` fails with a gpg error, **do not retry** — leave the changes staged and note it; the user signs via a prepared script at the end.
- Repo commit style: plain imperative sentence, no conventional-commit prefixes (e.g. "Content scan: top-level folders are optional").

## Review Focus

- Tiles re-render on every refresh (polling + after actions): leaked rAF loops / observers would compound. Pinned by Task 3's destroy-before-render structure + a manual devtools check step.
- Weather mapping regressions (e.g. clear falling back to `wave`): pinned by Task 1's unit test covering every weather band.
- Hail (type 32): the spec's coarse "26–32 → wave" range conflicts with the existing code's hail special-case; hail is precipitation and reads better as falling streaks. **Decision (settled here, overrides spec):** 32 → `rain`. Pinned by Task 1's test.
- New modes unreadable or NaN at ~28×9 characters: pinned by Task 2's frame-preview step (print real tile-sized frames before wiring) — `draw()` clamps to [0,1] but NaN would blank the ramp.
- Reduced-motion users must get frozen, not missing, tiles: engine draws one frame at init; Task 3's manual check confirms static fields render.

---

### Task 1: Weather→mode mapping with tests

**Files:**
- Modify: `public/app.js` (replace `asciiModeFor`, lines 15–23)
- Create: `test/app.test.js`
- Commit also carries the uncommitted spec + this plan: `docs/superpowers/specs/2026-12-09-weather-ascii-tiles-design.md`, `docs/superpowers/plans/2026-12-09-weather-ascii-tiles.md`

**Interfaces:**
- Consumes: nothing.
- Produces: `asciiModeFor(type: number) -> 'sun'|'clouds'|'noise'|'rain'|'wave'` — used by Task 3 for tiles and already used by admin.html line 243 for the now-running field.

- [ ] **Step 1: Write the failing test**

Create `test/app.test.js` (vm pattern mirrors `test/srtbw-core.test.js`; `app.js` is pure function declarations, no top-level DOM access):

```js
'use strict';
// public/app.js holds the admin helpers; its pure functions run in a vm, no DOM needed.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadApp() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8'), sandbox, { filename: 'app.js' });
  return sandbox;
}

test('app: asciiModeFor maps each weather band to a field mode', () => {
  const { asciiModeFor } = loadApp();
  assert.strictEqual(asciiModeFor(15), 'sun');      // clear
  assert.strictEqual(asciiModeFor(16), 'clouds');   // few clouds
  assert.strictEqual(asciiModeFor(19), 'clouds');   // overcast
  assert.strictEqual(asciiModeFor(20), 'noise');    // fog
  assert.strictEqual(asciiModeFor(25), 'noise');    // dust
  assert.strictEqual(asciiModeFor(0), 'rain');      // thunderstorm
  assert.strictEqual(asciiModeFor(7), 'rain');      // rain
  assert.strictEqual(asciiModeFor(10), 'rain');     // snow
  assert.strictEqual(asciiModeFor(32), 'rain');     // hail (falls, like rain)
  assert.strictEqual(asciiModeFor(26), 'wave');     // squalls
  assert.strictEqual(asciiModeFor(31), 'wave');     // windy
  assert.strictEqual(asciiModeFor(999), 'wave');    // unknown
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/app.test.js`
Expected: FAIL — `asciiModeFor(15)` returns `'wave'` (old mapping), not `'sun'`.

- [ ] **Step 3: Replace `asciiModeFor` in `public/app.js`**

```js
function asciiModeFor(type) {
  type = Number(type);
  if (type === 15) return 'sun';                      // clear
  if (type >= 16 && type <= 19) return 'clouds';     // few..overcast clouds
  if (type >= 20 && type <= 25) return 'noise';      // fog, mist, smoke, haze, sand, dust
  if (type <= 14 || type === 32) return 'rain';      // drizzle..sleet, hail
  return 'wave';                                     // squalls..windy, unknown
}
```

Keep the existing comment line above it ("Weather as a word, and the ASCII field mode that fits it").

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test`
Expected: 62/62 pass (61 existing + 1 new).

- [ ] **Step 5: Commit (two focused commits)**

```bash
git add docs/ && git commit -m "Design: weather-themed ASCII animations for quick switch tiles"
git add public/app.js test/app.test.js && git commit -m "Map weather to literal ASCII modes: sun, clouds, rain, wave"
```

---

### Task 2: Engine modes `clouds` and `sun`

**Files:**
- Modify: `public/srtbw/bundle.js` (FIELDS object lines 11–20; export line 86)

**Interfaces:**
- Consumes: existing engine internals — `noise(x, y)` value noise, `hash(x, y)`, state object `s = {cols, rows, drops}` (new modes must NOT need new state; derive everything from `x, y, t`).
- Produces: `FIELDS.clouds(x, y, t) -> 0..1`, `FIELDS.sun(x, y, t) -> 0..1` (clamped by `draw()`); `window.SRTBW.asciiModes` includes both; also export `window.SRTBW.fields = FIELDS` (minor addition — lets tooling/tests call field functions directly without a DOM).

- [ ] **Step 1: Add `clouds` and `sun` to FIELDS in `public/srtbw/bundle.js`**

Both are stateless like `wave`/`noise`. Builder's latitude is the exact look; the structure to hit:

- `clouds`: two parallax layers — each layer is horizontal soft cloud bands (threshold the existing `noise()` with different x-drift speeds and scales, e.g. layer 1 `noise(x*0.06 + t*0.25, y*0.3)`, layer 2 slower/offset), combined so the sky is mostly empty with a few drifting banks; output soft-edged 0..1 (square the value like `noise` does for soft falloff).
- `sun`: disc centred upper-middle (`dx = (x - s.cols*0.5)/s.cols*2`, `dy = (y - s.rows*0.35)/s.rows*2` — note `s` is available as the 4th arg), radius ≈ `s.rows*0.32`; inside the disc → bright (1.0); outside → rays: radial intensity falling off with distance, modulated by `sin(angle*8 + t*0.4)` for a slow sweep, clamped near 0 between rays; plus two birds — small bright specks crossing the field on shallow paths, position derived from `t` (e.g. `phase = (t*0.1 + i*0.5) % 1`, only visible while `phase < 0.35`, x sweeps across, y bobs by ±1 row); at tile size they read as motion specks — if they look like noise, drop them (spec allows it).

- [ ] **Step 2: Export the new modes**

Line 86 becomes `window.SRTBW.asciiModes = ["wave", "noise", "orbit", "rain", "clouds", "sun"];` and add `window.SRTBW.fields = FIELDS;` next to the other exports.

- [ ] **Step 3: Syntax check**

Run: `node --check public/srtbw/bundle.js`
Expected: clean.

- [ ] **Step 4: Preview real tile-sized frames (the visual gate)**

Write a throwaway script in `/tmp/opencode/preview-ascii.js` that vm-loads `bundle.js` with a `window: {}` stub, then for each of `clouds` and `sun` prints ~6 frames at `t = 0, 1.5, 3, 4.5, 6, 7.5` on a 28×9 grid (tile proportions), mapping values through the engine ramp `" .:-=+*#%@"`. Run it and eyeball: clouds must read as drifting banks with gaps; the sun must read as a disc with a subtle ray sweep; nothing may come out fully blank or fully solid (NaN check). Adjust the functions until the frames read; this is the tuning loop the spec defers to the builder.

- [ ] **Step 5: Run the suite**

Run: `npm test`
Expected: 62/62 pass (no regressions — engine changes are browser-side only).

- [ ] **Step 6: Commit**

```bash
git add public/srtbw/bundle.js && git commit -m "ASCII engine: clouds and sun field modes"
```

---

### Task 3: Mount fields on quick switch tiles

**Files:**
- Modify: `public/admin.html` (declaration line 162; quick switch render lines 259–265)
- Modify: `public/app.css` (tile background guard near the `.tile` rules, lines 50–54)

**Interfaces:**
- Consumes: `asciiModeFor()` from Task 1; `SRTBW.ascii(el, {mode, speed})` → `{setMode, setSpeed, destroy}` from the engine; `asciiModes` now includes `clouds`/`sun` (Task 2).
- Produces: module-level `tileFields` array in admin.html's inline script; tiles carry the `ascii quiet fade` classes.

- [ ] **Step 1: Track tile field instances**

Line 162: `let O = null, nowField = null;` becomes `let O = null, nowField = null, tileFields = [];`

- [ ] **Step 2: Destroy old fields and mount new ones in the quick switch render**

Replace the quick switch block (lines 259–265) so that it:
1. destroys every tracked instance first: `tileFields.forEach(f => f.destroy()); tileFields = [];`
2. adds `ascii quiet fade` to each tile's class list (tile markup, innards, and `data-switch` attribute otherwise unchanged);
3. after setting `innerHTML`, mounts one field per tile and tracks it:

```js
for (const el of $('tiles').querySelectorAll('.tile')) {
  const s = O.scenarios.find(x => x.id === el.dataset.switch);
  if (s) tileFields.push(SRTBW.ascii(el, { mode: asciiModeFor(s.weatherType), speed: 0.4 }));
}
```

The now-running field (lines 242–246) needs no change — it picks up the new modes through `asciiModeFor` automatically.

- [ ] **Step 3: Keep the tile background**

`.ascii` (bundle.css line 109) sets `background:var(--bg)`, which would override `.tile`'s `var(--bg-3)`. In `public/app.css` next to the other `.tile` rules add:

```css
.tile.ascii{background:var(--bg-3)}
```

- [ ] **Step 4: Verify — syntax + tests + inline script parse**

Run: `npm test` (expect 62/62) and the inline-script parse check used in earlier UI work:

```bash
node -e "const fs=require('fs'),vm=require('vm');const h=fs.readFileSync('public/admin.html','utf8');const m=[...h.matchAll(/<script>([\s\S]*?)<\/script>/g)];m.forEach((x,i)=>new vm.Script(x[1],{filename:'inline'+i}));console.log('parsed',m.length,'inline scripts')"
```

Expected: clean parse of all inline scripts.

- [ ] **Step 5: Manual visual check (user-assisted)**

The panel needs a live backend, so the visual confirmation happens on the user's instance (or a locally started `npm start` if they prefer): tiles show their weather animation (rain streaks / drifting clouds / sun), captions and Running badge stay legible on top, and with `prefers-reduced-motion: reduce` the tiles render one static frame instead of animating. Also watch the page for a minute: no growing rAF/observer count in devtools across refreshes (leak check).

- [ ] **Step 6: Commit**

```bash
git add public/admin.html public/app.css && git commit -m "Quick switch tiles carry weather-shaped ASCII fields"
```

---

## After the tasks

- Push `main` and confirm CI green (`gh run watch`), then hand the user the running panel for the visual check (Task 3 Step 5) if it hasn't happened yet.
- If any commit hit the GPG wall along the way, prepare one `/tmp/opencode/*.sh` signing script (same pattern as the 2026-12-09 batch) and hand it over.