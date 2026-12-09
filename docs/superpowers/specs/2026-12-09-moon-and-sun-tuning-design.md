# Moon for clear nights + sun tuning — design

Date: 2026-12-09 · Status: approved in chat (option 1 + defaults stated), doc written as approved

## Intent and why

The weather ASCII tiles treat every clear scenario as daytime: "Midnight Cruise" (clear, 00:30)
shows a sun next to a 00:30 time label, which reads wrong. The user wants a night counterpart —
a moon — and the sunny field tuned: smaller disc, top-right placement, birds passing.

This supersedes the earlier "no time-of-day awareness" decision in
`2026-12-09-weather-ascii-tiles-design.md`, by explicit user request.

## Goals

- Clear scenarios scheduled at night show a moon field; clear scenarios by day keep the sun.
- Sun: smaller disc, upper-right placement, two birds crossing the field.
- Tiles and the now-running field both pick the night mode up through the shared mapping.

## Non-goals

- No time-of-day awareness beyond clear: cloudy/misty/windy nights keep their current modes.
- No actual-local-time awareness: the tile reflects its own scenario schedule (option 1, chosen).
- No new weather coverage, no tile layout changes.

## Constraints

- Zero dependencies; SRT-B&W identity (black & white, tokens only, no emoji).
- Field functions stay stateless (derived from `x, y, t, s`); reduced-motion/offscreen pausing
  inherited from the engine; verified by tile-sized frame previews, consistent with the kit's
  existing convention (no unit tests for field functions).
- `asciiModeFor(type)` gains an optional second argument; existing single-arg behaviour (day)
  must not break — the existing tests pin it.

## Approaches considered

1. **Scenario-time aware mapping** (chosen, "option 1"): `asciiModeFor(type, time)` — clear +
   night hour → `moon`. Tiles stay self-consistent with the time they display.
2. Actual-local-time mapping: rejected in chat — a 06:30 tile showing a moon at 8pm contradicts
   its own time label.
3. Time-of-day tinting of the existing sun (no new mode): rejected — a moon is what reads as
   "night" at a glance, at 28×9 characters.

## Design

- **Mapping (`public/app.js`)**: `asciiModeFor(type, time)` — parse the hour from a `"HH:MM"`
  string; night = hour ≥ 21 or hour < 6. Only type 15 (clear) branches on it: night → `moon`,
  day → `sun`. Missing/invalid time falls back to day (`sun`), keeping single-arg calls working.
- **Engine (`public/srtbw/bundle.js`)**: new stateless `moon` field — fat crescent upper-right
  (bright disc minus an offset shadow disc to its left, so the lit limb faces right and the
  horns point into the field), plus two sparse twinkling star specks (positions from `hash()`,
  anchored left of the crescent, twinkle from a sine phase). `asciiModes` export gains `"moon"`.
- **Sun tuning**: disc smaller (`r ≈ rows*0.24`), centre upper-right (`cols*0.7, rows*0.32`),
  rays unchanged in style; the two existing birds keep crossing the full width.
  (Post-approval change: the user moved both fields from upper-left to upper-right.)
- **Call sites (`public/admin.html`)**: tiles pass `s.time`; the now-running field passes
  `cur.time`.
- **Tests**: `test/app.test.js` extended first (RED→GREEN) — night/day boundaries for clear,
  and non-clear weather unchanged at night.
- **Preview**: harness `_repro.html` gains a clear-night case so the look is reviewable without
  a backend; throwaway frame previews gate the field functions before wiring.

## Left to the builder

- Exact crescent geometry, star count/cadence, sun disc size within "a bit smaller".
- Whether the moon keeps birds (no — birds belong to the sun; the moon gets stars instead).
