# Weather-themed ASCII animations for quick switch — design

Date: 2026-12-09 · Status: approved in chat (approach + design), doc written as approved

## Intent and why

The quick switch tiles are the panel's primary way to change what the server runs, and they are
plain cards: time, name, a weather word. The SRT-B&W kit already renders ambient ASCII fields
(`public/srtbw/bundle.js`), and the big "now running" field is already weather-shaped — but the
mapping is abstract (clouds → marble `noise`, clear → `wave`) and the tiles carry no motion at
all. The user wants each quick switch case to read as its weather at a glance: rain falls,
clouds drift, a clear sky gets a sun. Decorative polish inside the existing SRT-B&W identity —
black & white, monospace, no new colour, no emoji.

## Goals

- Quick switch tiles show a subtle ASCII animation matching the scenario's weather.
- New engine modes that read literally: `clouds` (drifting cloud banks) and `sun` (disc with
  sweeping rays, two birds crossing occasionally).
- `asciiModeFor()` extended so cloudy scenarios stop mapping to abstract `noise` and clear to
  `wave`; the same mapping drives the "now running" field (one source of truth).
- Reduced motion, offscreen pausing, and hidden-tab pausing keep working for all of it.

## Non-goals

- No new weather coverage beyond the existing `WEATHER_TYPES`; snow keeps the rain streaks,
  fog/mist/haze keep `noise`, wind types keep `wave`.
- No time-of-day awareness: a clear night (e.g. Midnight Cruise) still gets the sun, because the
  tile reflects the weather word it already shows.
- No redesign of tiles, captions, or the now-running field beyond mode changes.

## Constraints

- Zero dependencies; everything stays in the existing SRT-B&W kit.
- Tiles re-render via `innerHTML` on every refresh — field instances must not leak (observers,
  rAF loops) across re-renders.
- Tile field is ~28×9 characters; motifs must be recognisable at that size.
- `prefers-reduced-motion` must freeze fields (engine already draws one static frame).

## Approaches considered

1. **Reuse existing modes only** (rain/noise/wave) — rejected: cloudy stays abstract marble and
   clear has no sun; the user explicitly asked for clouds and a sun.
2. **Literal new modes + per-tile fields** (chosen): two new stateless field functions in the
   engine, extended mapping, quiet faded field behind each tile's caption.
3. **CSS-only animation of static ASCII** — rejected: the engine's value is motion; CSS keyframes
   on a text grid would fight the existing architecture and reduced-motion handling.

## Design

- **Engine (`public/srtbw/bundle.js`)**: add `clouds` and `sun` to `FIELDS`, stateless like
  `wave`/`noise` (bird positions derived from `t`, no new per-instance state). Extend the
  `asciiModes` export.
  - `clouds`: two parallax layers of soft cloud banks, different drift speeds, gaps of clear sky
    between banks.
  - `sun`: disc (roughly upper third) with slowly sweeping rays; two birds (`v`-shapes) cross the
    field every ~10 s on offset paths.
- **Mapping (`public/app.js` `asciiModeFor`)**: 15 → `sun`; 16–19 → `clouds`; 20–25 → `noise`;
  0–14 → `rain`; 26–32 → `wave`. The now-running field picks this up automatically (already
  wired); tiles use the same function per scenario.
- **Tiles (`public/admin.html`)**: each tile gets the `ascii quiet fade` treatment with a field
  mounted after render; previous instances destroyed before re-render so nothing leaks. Captions,
  time, and Running badge stay on top (z-index already handled by `.ascii`).
- **Tests**: `asciiModeFor` mapping is a pure function — cover it with the existing
  `node --test` suite (load `app.js` in a VM like `test/srtbw-core.test.js` does for `core.js`,
  or test the mapping where it lands if that is cleaner). Engine field functions stay verified by
  eye in the browser, consistent with how `wave`/`noise`/`orbit` are.

## Left to the builder

- Exact glyphs, ray sweep rate, bird cadence, and parallax speeds (parameters, not structure).
- Whether the sun disc sits upper-centre or upper-right within the tile.
- How the tile fields are tracked across re-renders (array of instances vs. querying
  `#tiles [data-ascii]` after render), as long as no leaks.