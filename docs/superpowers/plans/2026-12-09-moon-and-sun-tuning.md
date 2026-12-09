# Moon for clear nights + sun tuning — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> Session note: execute **native (inline)** — the tile-fix batch is staged in this working tree, the visual verification tooling (frame previews, PNG audits, preview server) lives in this session, and the whole change is three small files.

**Goal:** clear scenarios scheduled at night (hour ≥ 21 or < 6) render a moon field instead of the sun; the sun field gets a smaller, upper-left disc; birds keep crossing it.

**Architecture:** one mapping function (`asciiModeFor` in `public/app.js`) gains an optional `time` argument and branches clear weather on it; the engine (`public/srtbw/bundle.js`) gains a stateless `moon` field and retunes `sun`; both call sites in `public/admin.html` pass the scenario time through.

**Tech Stack:** vanilla JS (IIFE kit, zero deps), node --test, plain HTML preview harness.

**Spec:** `docs/superpowers/specs/2026-12-09-moon-and-sun-tuning-design.md`

## Global Constraints

- Zero dependencies; tests run with `node --test test/*.test.js` (the CI glob — never a directory arg).
- SRT-B&W identity: black & white, design tokens only, no emoji, no colour.
- Field functions stay stateless (pure `x, y, t, s`); reduced-motion and offscreen pausing are inherited from the engine, not reimplemented.
- Single-argument `asciiModeFor(type)` behaviour (day mapping) must not break — existing tests pin it.
- GPG: at most one signing attempt per commit from the agent shell; on failure leave staged, no retries.
- Commit style: plain imperative sentence, no prefixes.

## Review Focus

- Invalid or missing scenario time (`undefined`, `""`, `"nonsense"`) must fall back to the day mode, not crash or show a moon — pinned in Task 1's tests.
- Night boundaries: 20:59 vs 21:00 and 05:59 vs 06:00 decide sun vs moon — pinned in Task 1's tests.
- Non-clear weather must ignore time entirely (a 23:00 rain stays rain, not moon) — pinned in Task 1's tests.
- `time` arriving as a non-string (number) must not throw — pinned in Task 1's tests via `String(time)` coercion.
- The moon must read as a crescent at tile size (28×9 chars), not a blob or a full disc — gated by frame preview in Task 2 (spec convention: field functions have no unit tests; the visual gate is the preview).

---

### Task 1: Night-aware mapping (TDD)

**Files:**
- Modify: `test/app.test.js` (append a new `test()` block)
- Modify: `public/app.js` (`asciiModeFor`, currently ~line 65-72)
- Modify: `public/admin.html` (two call sites: ~line 243 now-running field, ~line 269 quick-switch tiles)

**Interfaces:**
- Consumes: nothing new.
- Produces: `asciiModeFor(type: number, time?: string) => 'wave'|'rain'|'clouds'|'noise'|'sun'|'moon'` — Task 2's engine export must contain `'moon'`; the harness in Task 3 relies on this mapping.

- [ ] **Step 1: Write the failing test** — append to `test/app.test.js`:

```js
test('asciiModeFor: clear scenarios split into sun by day and moon at night', () => {
  const { asciiModeFor } = load();
  assert.equal(asciiModeFor(15), 'sun');                    // single-arg keeps old behaviour
  assert.equal(asciiModeFor(15, '12:00'), 'sun');
  assert.equal(asciiModeFor(15, '20:59'), 'sun');           // just before night
  assert.equal(asciiModeFor(15, '06:00'), 'sun');           // night ends at 6
  assert.equal(asciiModeFor(15, '21:00'), 'moon');          // night starts at 21
  assert.equal(asciiModeFor(15, '23:30'), 'moon');
  assert.equal(asciiModeFor(15, '05:59'), 'moon');
  assert.equal(asciiModeFor(15, '00:30'), 'moon');          // Midnight Cruise
  assert.equal(asciiModeFor(15, 'nonsense'), 'sun');        // bad time falls back to day
  assert.equal(asciiModeFor(15, ''), 'sun');
  // non-clear weather ignores time entirely
  assert.equal(asciiModeFor(16, '23:00'), 'clouds');
  assert.equal(asciiModeFor(20, '02:00'), 'noise');
  assert.equal(asciiModeFor(7, '03:00'), 'rain');
  assert.equal(asciiModeFor(31, '22:00'), 'wave');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/app.test.js`
Expected: FAIL — `asciiModeFor(15, '21:00')` returns `'sun'`, not `'moon'`.

- [ ] **Step 3: Implement** — replace `asciiModeFor` in `public/app.js` with:

```js
function asciiModeFor(type, time) {
  type = Number(type);
  if (type === 15) {
    // clear: day gets the sun, night a moon; the scenario's own time decides
    var h = time ? parseInt(String(time).slice(0, 2), 10) : 12;
    if (h >= 21 || h < 6) return 'moon';
    return 'sun';
  }
  if (type >= 16 && type <= 19) return 'clouds';
  if (type >= 20 && type <= 25) return 'noise';
  if (type <= 14 || type === 32) return 'rain';
  return 'wave';
}
```

Note: `parseInt('no', 10)` → NaN → both comparisons false → `'sun'`, which is the specified fallback; keep that behaviour.

- [ ] **Step 4: Wire the call sites** — in `public/admin.html`:
  - now-running field (~line 243): `asciiModeFor(cur.weatherType)` → `asciiModeFor(cur.weatherType, cur.time)`
  - quick-switch tiles (~line 269): `asciiModeFor(s.weatherType)` → `asciiModeFor(s.weatherType, s.time)`

- [ ] **Step 5: Run full suite**

Run: `npm test`
Expected: PASS (62 + 1 new tests). Also `node -e` vm-parse the inline script of `public/admin.html` as before.

---

### Task 2: `moon` field + sun tuning

**Files:**
- Modify: `public/srtbw/bundle.js` (FIELDS.sun ~line 21, new FIELDS.moon, `asciiModes` export ~line 81)

**Interfaces:**
- Consumes: Task 1's mapping may return `'moon'`; `SRTBW.ascii(el, {mode:'moon'})` must work after this task.
- Produces: `asciiModes` export includes `'moon'`; both fields stay stateless `(x, y, t, s) => number` in `[0, 1]`.

- [ ] **Step 1: Add `moon`** to `FIELDS` in `public/srtbw/bundle.js`:
  - crescent: bright (1) where inside a disc centred ~`cols*0.3, rows*0.35` with `r = max(1.1, rows*0.26)` (x-squash 0.55 like the sun, chars are ~2:1), and NOT inside an offset shadow disc (shifted ~`+0.6r` x, `−0.4r` y in squashed space);
  - 2 star specks: positions from `hash()`, visible where the crescent doesn't paint, twinkle `0.4 + 0.6*max(0, sin(t*2 + phase))` gated to on/off by `sin(t*2+phase) > -0.2` (sparse blink, not strobe);
  - keep all values in `[0,1]`, finite.

- [ ] **Step 2: Retune `sun`** — centre from `cols*0.5, rows*0.45` to `cols*0.3, rows*0.32` (top-left), disc radius `rows*0.32` → `max(1.2, rows*0.24)` ("a bit smaller"); rays and the two birds' crossing paths unchanged (birds are the "passing" element — keep full width).

- [ ] **Step 3: Export** — add `"moon"` to the `asciiModes` array returned by `SRTBW.ascii`.

- [ ] **Step 4: Frame-preview gate** — `node /tmp/opencode/preview-ascii.js sun moon` at 28×9, ~6 frames each. Expected: crescent reads as a crescent (not full disc, not blob), stars sparse (≤3 visible specks), sun disc smaller and upper-left with birds crossing; `all values finite` line present. Tune geometry until the frames read — this is the spec's visual gate (field functions have no unit tests).

- [ ] **Step 5: Verify** — `node --check public/srtbw/bundle.js` + `npm test` green.

---

### Task 3: Preview harness + verification + commit

**Files:**
- Modify: `public/_repro.html` (untracked preview page — never committed)
- Modify: `/tmp/opencode/commit-tile-fix.sh` (signing script)
- Create: (none)

**Interfaces:**
- Consumes: Tasks 1–2 outputs.
- Produces: two commits on `main`, pushed; CI green.

- [ ] **Step 1: Harness** — add a clear-night case to `public/_repro.html`: `{ time: '00:30', name: 'Midnight Cruise', wx: 'Clear', mode: 'moon' }` so the user can eyeball the moon without a backend. Keep the harness's explicit `data-mode` (it bypasses the mapping on purpose).

- [ ] **Step 2: Full verification** — `npm test`, inline-script vm-parse of `public/admin.html`, `node --check` on both changed JS files.

- [ ] **Step 3: Signing script** — rewrite `/tmp/opencode/commit-tile-fix.sh` to make TWO commits:
  1. the already-staged tile-fix batch: `admin.html` (loud fade) + `app.css` (overlay restore) + `bundle.js` (floor measure, sun v1) — message: `Quick switch tiles: louder field, clearer sun, no edge-clipped glyphs, overlays back in place`;
  2. the moon batch: `test/app.test.js` + `public/app.js` + `public/admin.html` + `public/srtbw/bundle.js` + the two docs — message: `Clear scenarios at night get a moon; sun moves to the top-left`.
  Exclude `public/_repro.html`. Then `git push origin main`.

- [ ] **Step 4: Hand off** — user runs the script (or warms the card), user hard-reloads `http://localhost:8123/_repro.html` and their own instance after pull/restart; watch CI with `gh run list`.