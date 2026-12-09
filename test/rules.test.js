'use strict';
// rules.js: one list drives the editor, validation and server_cfg writing.
// Empty = not written (the server keeps its current value); values are clamped.
const { test } = require('node:test');
const assert = require('node:assert');
const rules = require('../lib/rules');
const ac = require('../lib/acconfig');

test('sanitizeRules clamps numbers and drops junk', () => {
  const out = rules.sanitizeRules({
    'SERVER.DAMAGE_MULTIPLIER': 250,      // above max -> clamped to 100
    'SERVER.FUEL_RATE': -5,               // below min -> clamped to 0
    'SERVER.KICK_QUORUM': '55',           // numeric string kept
    'SERVER.ABS_ALLOWED': 9,              // not a valid option -> dropped
    'SERVER.LEGAL_TYRES': 'SM;M\n=H[',    // ini-breaking chars stripped
    'RACE.@': 'maybe',                    // not on/off -> dropped
    'RACE.@x': 'on',                      // unknown key -> dropped
    'SERVER.WHATEVER': '1',               // unknown key -> dropped
    'SERVER.EMPTY': '',                   // empty = not set
    'SERVER.NOTHING': null,
  });
  assert.strictEqual(out['SERVER.DAMAGE_MULTIPLIER'], 100);
  assert.strictEqual(out['SERVER.FUEL_RATE'], 0);
  assert.strictEqual(out['SERVER.KICK_QUORUM'], 55);
  assert.strictEqual(out['SERVER.ABS_ALLOWED'], undefined);
  assert.strictEqual(out['SERVER.LEGAL_TYRES'], 'SM;MH');
  assert.strictEqual(out['RACE.@'], undefined);
  assert.strictEqual(out['SERVER.WHATEVER'], undefined);
  assert.strictEqual(out['SERVER.EMPTY'], undefined);
  assert.strictEqual(out['SERVER.NOTHING'], undefined);
});

test('sanitizeRules keeps valid session flags and selects', () => {
  const out = rules.sanitizeRules({ 'RACE.@': 'on', 'PRACTICE.@': 'off', 'SERVER.ABS_ALLOWED': 1, 'SERVER.STABILITY_ALLOWED': 0 });
  assert.strictEqual(out['RACE.@'], 'on');
  assert.strictEqual(out['PRACTICE.@'], 'off');
  assert.strictEqual(out['SERVER.ABS_ALLOWED'], 1);
  assert.strictEqual(out['SERVER.STABILITY_ALLOWED'], 0);
});

test('applyRules writes rules and manages session sections', () => {
  const ini = ac.parseIni('[SERVER]\nNAME=x\n\n[PRACTICE]\nNAME=Practice\nTIME=60\n');
  const warnings = rules.applyRules(ini, rules.sanitizeRules({
    'SERVER.ABS_ALLOWED': 0,
    'PRACTICE.@': 'off',
    'RACE.@': 'on',
    'RACE.LAPS': 12,
  }));
  assert.deepStrictEqual(warnings, []);
  assert.strictEqual(ac.iniGet(ini, 'SERVER', 'ABS_ALLOWED'), '0');
  assert.ok(!ini.some(s => s.name && s.name.toUpperCase() === 'PRACTICE'), 'off session removed');
  assert.strictEqual(ac.iniGet(ini, 'RACE', 'NAME'), 'Race'); // defaults added for on
  assert.strictEqual(ac.iniGet(ini, 'RACE', 'LAPS'), '12');
});

test('applyRules keeps a Practice session when everything is off', () => {
  const ini = ac.parseIni('[SERVER]\n');
  const warnings = rules.applyRules(ini, rules.sanitizeRules({ 'PRACTICE.@': 'off', 'RACE.@': 'off', 'QUALIFY.@': 'off' }));
  assert.strictEqual(warnings.length, 1);
  assert.match(warnings[0], /Practice/);
  assert.strictEqual(ac.iniGet(ini, 'PRACTICE', 'TIME'), '600');
});

test('applyRules skips fields of a session that is off', () => {
  const ini = ac.parseIni('[RACE]\nNAME=Race\nLAPS=5\n');
  rules.applyRules(ini, rules.sanitizeRules({ 'RACE.@': 'off', 'RACE.LAPS': 99 }));
  assert.ok(!ini.some(s => s.name && s.name.toUpperCase() === 'RACE'));
  // and does not write RACE.LAPS anywhere
  assert.strictEqual(ac.iniGet(ini, 'RACE', 'LAPS'), undefined);
});

test('currentRules reflects the ini file', () => {
  const cur = rules.currentRules(ac.parseIni('[SERVER]\nABS_ALLOWED=1\n\n[PRACTICE]\nTIME=30\n'));
  assert.strictEqual(cur['SERVER.ABS_ALLOWED'], '1');
  assert.strictEqual(cur['SERVER.FUEL_RATE'], undefined);
  assert.strictEqual(cur['PRACTICE.@'], 'on');
  assert.strictEqual(cur['RACE.@'], 'off');
  assert.strictEqual(cur['PRACTICE.TIME'], '30');
});

test('every preset sanitizes to non-empty, valid rules', () => {
  for (const [group, presets] of Object.entries(rules.PRESETS)) {
    for (const [name, preset] of Object.entries(presets)) {
      // short keys (ABS_ALLOWED) and full ids (PRACTICE.@) both appear in presets
      const full = Object.fromEntries(Object.entries(preset).map(([k, v]) => {
        if (rules.RULES.some(r => r.id === k)) return [k, v];
        const r = rules.RULES.find(x => x.k === k);
        assert.ok(r, `preset ${group}/${name}: unknown rule ${k}`);
        return [`${r.s}.${r.k}`, v];
      }));
      const out = rules.sanitizeRules(full);
      assert.ok(Object.keys(out).length > 0, `preset ${group}/${name} produced no rules`);
      for (const [key, v] of Object.entries(out)) {
        const r = rules.RULES.find(x => x.id === key);
        assert.ok(r, `preset ${group}/${name} has unknown rule ${key}`);
        if (r.type === 'number') assert.ok(v >= (r.min ?? -Infinity) && v <= (r.max ?? Infinity), `${key}=${v} out of range`);
      }
    }
  }
});