'use strict';
// Scenario "rules": difficulty, realism, grip, temperature/wind, sessions and server rules.
// One list drives validation, server_cfg.ini writing and the editor in the browser.
// A rule left empty in a scenario is not written: server_cfg.ini keeps its current value.

const { iniSet, iniGet } = require('./acconfig');

const ALLOW3 = [[0, 'Off'], [1, 'If the car has it'], [2, 'Forced on']];
const ONOFF = [[1, 'Allowed'], [0, 'Not allowed']];
const OPEN = [[1, 'Open'], [0, 'Closed']];

// type: select | number | text | session ; ini key is written in section `s`
const RULES = [
  // ----- difficulty -----
  { g: 'diff', s: 'SERVER', k: 'ABS_ALLOWED', label: 'ABS', type: 'select', options: ALLOW3 },
  { g: 'diff', s: 'SERVER', k: 'TC_ALLOWED', label: 'Traction control', type: 'select', options: ALLOW3 },
  { g: 'diff', s: 'SERVER', k: 'STABILITY_ALLOWED', label: 'Stability control', type: 'select', options: ONOFF },
  { g: 'diff', s: 'SERVER', k: 'AUTOCLUTCH_ALLOWED', label: 'Auto clutch', type: 'select', options: ONOFF },
  { g: 'diff', s: 'SERVER', k: 'TYRE_BLANKETS_ALLOWED', label: 'Tyre blankets', type: 'select', options: [[1, 'On: tyres start warm'], [0, 'Off: cold tyres']] },
  { g: 'diff', s: 'SERVER', k: 'FORCE_VIRTUAL_MIRROR', label: 'Virtual mirror', type: 'select', options: [[1, 'Forced on'], [0, 'Player choice']] },
  // ----- realism -----
  { g: 'real', s: 'SERVER', k: 'DAMAGE_MULTIPLIER', label: 'Damage', type: 'number', min: 0, max: 100, unit: '%' },
  { g: 'real', s: 'SERVER', k: 'FUEL_RATE', label: 'Fuel use', type: 'number', min: 0, max: 500, unit: '%', hint: '0 = no fuel used' },
  { g: 'real', s: 'SERVER', k: 'TYRE_WEAR_RATE', label: 'Tyre wear', type: 'number', min: 0, max: 500, unit: '%', hint: '0 = no wear' },
  { g: 'real', s: 'SERVER', k: 'ALLOWED_TYRES_OUT', label: 'Wheels allowed off track', type: 'number', min: -1, max: 4, hint: 'before a lap counts as a cut; -1 = no limit' },
  { g: 'real', s: 'SERVER', k: 'MAX_BALLAST_KG', label: 'Max ballast', type: 'number', min: 0, max: 300, unit: 'kg' },
  { g: 'real', s: 'SERVER', k: 'LEGAL_TYRES', label: 'Allowed tyres', type: 'text', max: 200, placeholder: 'e.g. SM;M;H', hint: 'Tyre short names, separated by ;' },
  // ----- grip -----
  { g: 'grip', s: 'DYNAMIC_TRACK', k: 'SESSION_START', label: 'Start grip', type: 'number', min: 0, max: 100, unit: '%' },
  { g: 'grip', s: 'DYNAMIC_TRACK', k: 'RANDOMNESS', label: 'Randomness', type: 'number', min: 0, max: 100, unit: '%' },
  { g: 'grip', s: 'DYNAMIC_TRACK', k: 'SESSION_TRANSFER', label: 'Kept between sessions', type: 'number', min: 0, max: 100, unit: '%' },
  { g: 'grip', s: 'DYNAMIC_TRACK', k: 'LAP_GAIN', label: 'Laps for +1% grip', type: 'number', min: 0, max: 10000 },
  // ----- temperature and wind (the ambient temperature is in Time and weather) -----
  { g: 'temp', s: 'WEATHER_0', k: 'BASE_TEMPERATURE_ROAD', label: 'Road vs air', type: 'number', min: -20, max: 40, unit: '°C', hint: 'added to the air temperature' },
  { g: 'temp', s: 'WEATHER_0', k: 'VARIATION_AMBIENT', label: 'Air variation', type: 'number', min: 0, max: 20, unit: '±°C' },
  { g: 'temp', s: 'WEATHER_0', k: 'VARIATION_ROAD', label: 'Road variation', type: 'number', min: 0, max: 20, unit: '±°C' },
  { g: 'temp', s: 'WEATHER_0', k: 'WIND_BASE_SPEED_MIN', label: 'Wind min', type: 'number', min: 0, max: 40, unit: 'km/h' },
  { g: 'temp', s: 'WEATHER_0', k: 'WIND_BASE_SPEED_MAX', label: 'Wind max', type: 'number', min: 0, max: 40, unit: 'km/h' },
  { g: 'temp', s: 'WEATHER_0', k: 'WIND_BASE_DIRECTION', label: 'Wind direction', type: 'number', min: 0, max: 359, unit: '°' },
  { g: 'temp', s: 'WEATHER_0', k: 'WIND_VARIATION_DIRECTION', label: 'Direction variation', type: 'number', min: 0, max: 90, unit: '±°' },
  // ----- sessions -----
  { g: 'sess', s: 'PRACTICE', k: '@', label: 'Practice', type: 'session' },
  { g: 'sess', s: 'PRACTICE', k: 'TIME', label: 'Practice length', type: 'number', min: 0, max: 100000, unit: 'min' },
  { g: 'sess', s: 'PRACTICE', k: 'IS_OPEN', label: 'Practice joining', type: 'select', options: OPEN },
  { g: 'sess', s: 'QUALIFY', k: '@', label: 'Qualifying', type: 'session' },
  { g: 'sess', s: 'QUALIFY', k: 'TIME', label: 'Qualifying length', type: 'number', min: 1, max: 1000, unit: 'min' },
  { g: 'sess', s: 'QUALIFY', k: 'IS_OPEN', label: 'Qualifying joining', type: 'select', options: OPEN },
  { g: 'sess', s: 'RACE', k: '@', label: 'Race', type: 'session' },
  { g: 'sess', s: 'RACE', k: 'LAPS', label: 'Race laps', type: 'number', min: 0, max: 1000, hint: '0 = timed race' },
  { g: 'sess', s: 'RACE', k: 'TIME', label: 'Race length', type: 'number', min: 0, max: 1000, unit: 'min', hint: 'used when laps is 0' },
  { g: 'sess', s: 'RACE', k: 'WAIT_TIME', label: 'Wait before start', type: 'number', min: 0, max: 600, unit: 's' },
  { g: 'sess', s: 'RACE', k: 'IS_OPEN', label: 'Race joining', type: 'select', options: [[0, 'Closed'], [1, 'Open'], [2, 'Open until 20 s before start']] },
  { g: 'sess', s: 'SERVER', k: 'LOOP_MODE', label: 'Loop sessions', type: 'select', options: [[1, 'Yes, start over'], [0, 'No']] },
  { g: 'sess', s: 'SERVER', k: 'PICKUP_MODE_ENABLED', label: 'Join any time (pickup mode)', type: 'select', options: [[1, 'Yes'], [0, 'No, booking']] },
  { g: 'sess', s: 'SERVER', k: 'START_RULE', label: 'Jump start', type: 'select', options: [[0, 'Car locked'], [1, 'Teleport to pits'], [2, 'Drive-through']] },
  { g: 'sess', s: 'SERVER', k: 'RACE_OVER_TIME', label: 'Time after winner', type: 'number', min: 0, max: 3600, unit: 's' },
  { g: 'sess', s: 'SERVER', k: 'RESULT_SCREEN_TIME', label: 'Results screen', type: 'number', min: 0, max: 600, unit: 's' },
  { g: 'sess', s: 'SERVER', k: 'REVERSED_GRID_RACE_POSITIONS', label: 'Reverse grid (2nd race)', type: 'number', min: -1, max: 100, hint: '0 off, -1 all' },
  { g: 'sess', s: 'SERVER', k: 'RACE_PIT_WINDOW_START', label: 'Pit window opens', type: 'number', min: 0, max: 1000, hint: 'lap or minute' },
  { g: 'sess', s: 'SERVER', k: 'RACE_PIT_WINDOW_END', label: 'Pit window closes', type: 'number', min: 0, max: 1000 },
  { g: 'sess', s: 'SERVER', k: 'RACE_EXTRA_LAP', label: 'Extra lap (timed race)', type: 'select', options: [[0, 'No'], [1, 'Yes']] },
  { g: 'sess', s: 'SERVER', k: 'QUALIFY_MAX_WAIT_PERC', label: 'Qualify finish wait', type: 'number', min: 0, max: 1000, unit: '%' },
  // ----- server rules -----
  { g: 'srv', s: 'SERVER', k: 'KICK_QUORUM', label: 'Kick vote quorum', type: 'number', min: 0, max: 100, unit: '%' },
  { g: 'srv', s: 'SERVER', k: 'VOTING_QUORUM', label: 'Session vote quorum', type: 'number', min: 0, max: 100, unit: '%' },
  { g: 'srv', s: 'SERVER', k: 'VOTE_DURATION', label: 'Vote duration', type: 'number', min: 5, max: 120, unit: 's' },
  { g: 'srv', s: 'SERVER', k: 'BLACKLIST_MODE', label: 'Kicked players', type: 'select', options: [[0, 'Can rejoin'], [1, 'Out until restart'], [2, 'Banned']] },
  { g: 'srv', s: 'SERVER', k: 'MAX_CONTACTS_PER_KM', label: 'Max contacts per km', type: 'number', min: -1, max: 100, hint: '-1 = no limit' },
];
const GROUPS = { diff: 'Difficulty and assists', real: 'Realism', grip: 'Track grip', temp: 'Temperature and wind', sess: 'Sessions', srv: 'Server rules' };

// Starting points; the editor fills the fields, the user can still change each one
const PRESETS = {
  diff: {
    Casual: { ABS_ALLOWED: 2, TC_ALLOWED: 2, STABILITY_ALLOWED: 1, AUTOCLUTCH_ALLOWED: 1, TYRE_BLANKETS_ALLOWED: 1, DAMAGE_MULTIPLIER: 0 },
    Realistic: { ABS_ALLOWED: 1, TC_ALLOWED: 1, STABILITY_ALLOWED: 0, AUTOCLUTCH_ALLOWED: 1, TYRE_BLANKETS_ALLOWED: 1, DAMAGE_MULTIPLIER: 50 },
    Hardcore: { ABS_ALLOWED: 0, TC_ALLOWED: 0, STABILITY_ALLOWED: 0, AUTOCLUTCH_ALLOWED: 0, TYRE_BLANKETS_ALLOWED: 0, DAMAGE_MULTIPLIER: 100 },
  },
  real: {
    'Freeroam (nothing wears)': { FUEL_RATE: 0, TYRE_WEAR_RATE: 0 },
    Normal: { FUEL_RATE: 100, TYRE_WEAR_RATE: 100 },
    'Endurance x2': { FUEL_RATE: 200, TYRE_WEAR_RATE: 200 },
  },
  grip: { // start grip, randomness, kept between sessions, laps for +1%
    Optimum: { SESSION_START: 100, RANDOMNESS: 0, SESSION_TRANSFER: 100, LAP_GAIN: 1 },
    Fast: { SESSION_START: 98, RANDOMNESS: 2, SESSION_TRANSFER: 80, LAP_GAIN: 700 },
    Green: { SESSION_START: 95, RANDOMNESS: 2, SESSION_TRANSFER: 90, LAP_GAIN: 132 },
    Slow: { SESSION_START: 96, RANDOMNESS: 1, SESSION_TRANSFER: 80, LAP_GAIN: 300 },
    Old: { SESSION_START: 89, RANDOMNESS: 3, SESSION_TRANSFER: 80, LAP_GAIN: 50 },
    Dusty: { SESSION_START: 86, RANDOMNESS: 1, SESSION_TRANSFER: 50, LAP_GAIN: 30 },
  },
  sess: {
    Freeroam: { 'PRACTICE.@': 'on', 'PRACTICE.TIME': 600, 'PRACTICE.IS_OPEN': 1, 'QUALIFY.@': 'off', 'RACE.@': 'off', LOOP_MODE: 1, PICKUP_MODE_ENABLED: 1 },
    'Practice + race': { 'PRACTICE.@': 'on', 'PRACTICE.TIME': 20, 'PRACTICE.IS_OPEN': 1, 'QUALIFY.@': 'off', 'RACE.@': 'on', 'RACE.LAPS': 10, 'RACE.WAIT_TIME': 60, 'RACE.IS_OPEN': 2, LOOP_MODE: 1, PICKUP_MODE_ENABLED: 1 },
    'Race weekend': { 'PRACTICE.@': 'on', 'PRACTICE.TIME': 30, 'PRACTICE.IS_OPEN': 1, 'QUALIFY.@': 'on', 'QUALIFY.TIME': 15, 'QUALIFY.IS_OPEN': 1, 'RACE.@': 'on', 'RACE.LAPS': 15, 'RACE.WAIT_TIME': 60, 'RACE.IS_OPEN': 2, LOOP_MODE: 1, PICKUP_MODE_ENABLED: 1 },
  },
};
const SESSION_DEFAULTS = {
  PRACTICE: { NAME: 'Practice', TIME: 60, IS_OPEN: 1 },
  QUALIFY: { NAME: 'Qualify', TIME: 15, IS_OPEN: 1 },
  RACE: { NAME: 'Race', LAPS: 10, TIME: 0, WAIT_TIME: 60, IS_OPEN: 2 },
};

const id = r => `${r.s}.${r.k}`;
const byId = Object.fromEntries(RULES.map(r => [id(r), r]));

// Keep only known rules with valid values; empty = not set
function sanitizeRules(input) {
  const out = {};
  for (const [key, raw] of Object.entries(input || {})) {
    const r = byId[key];
    if (!r || raw === '' || raw == null) continue;
    if (r.type === 'session') { if (raw === 'on' || raw === 'off') out[key] = raw; continue; }
    if (r.type === 'text') { const v = String(raw).replace(/[\r\n\[\]=]/g, '').trim().slice(0, r.max || 200); if (v) out[key] = v; continue; }
    const n = Number(raw);
    if (!Number.isFinite(n)) continue;
    if (r.type === 'select') { if (r.options.some(([v]) => v === n)) out[key] = n; continue; }
    out[key] = Math.min(r.max ?? Infinity, Math.max(r.min ?? -Infinity, n));
  }
  return out;
}

// Write the rules into parsed server_cfg sections (mutates). Returns warnings.
function applyRules(ini, rules) {
  const warnings = [];
  const state = {}; // session -> on/off
  for (const s of Object.keys(SESSION_DEFAULTS)) if (rules[`${s}.@`]) state[s] = rules[`${s}.@`];
  for (const [s, st] of Object.entries(state)) {
    const i = ini.findIndex(x => x.name && x.name.toUpperCase() === s);
    if (st === 'off' && i >= 0) ini.splice(i, 1);
    if (st === 'on' && i < 0) for (const [k, v] of Object.entries(SESSION_DEFAULTS[s])) iniSet(ini, s, k, v);
  }
  for (const [key, v] of Object.entries(rules)) {
    const r = byId[key];
    if (!r || r.type === 'session') continue;
    if (state[r.s] === 'off') continue; // fields of a session that is switched off
    if (SESSION_DEFAULTS[r.s] && !ini.some(x => x.name && x.name.toUpperCase() === r.s)) continue; // session not in the file
    iniSet(ini, r.s, r.k, v);
  }
  if (!Object.keys(SESSION_DEFAULTS).some(s => ini.some(x => x.name && x.name.toUpperCase() === s))) {
    iniSet(ini, 'PRACTICE', 'NAME', 'Practice'); iniSet(ini, 'PRACTICE', 'TIME', 600); iniSet(ini, 'PRACTICE', 'IS_OPEN', 1);
    warnings.push('All sessions were off: kept a Practice session (the server needs one)');
  }
  return warnings;
}

// What server_cfg.ini has now, shown as placeholders in the editor
function currentRules(ini) {
  const out = {};
  for (const r of RULES) {
    if (r.type === 'session') out[id(r)] = ini.some(x => x.name && x.name.toUpperCase() === r.s) ? 'on' : 'off';
    else { const v = iniGet(ini, r.s, r.k); if (v !== undefined && v !== '') out[id(r)] = v; }
  }
  return out;
}

module.exports = { RULES: RULES.map(r => ({ ...r, id: id(r) })), GROUPS, PRESETS, sanitizeRules, applyRules, currentRules };
