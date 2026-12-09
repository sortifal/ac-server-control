'use strict';
// acconfig.js: the INI/YAML patchers and the scenario -> config rendering.
// The promise is "patch, don't replace": anything the app doesn't manage survives.
const { test } = require('node:test');
const assert = require('node:assert');
const ac = require('../lib/acconfig');

const SERVER_CFG = [
  '[SERVER]',
  'NAME=Test Server',
  'TRACK=kuat_professional',
  'CONFIG_TRACK=layout_a',
  'SUN_ANGLE=16',
  'MAX_CLIENTS=2',
  'ADMIN_PASSWORD=secret',
  '',
  '[WEATHER_0]',
  'GRAPHICS=3_clear_type=17_time=43200',
  '',
].join('\n');

test('parseIni/iniGet/iniSet round-trip, case-insensitive', () => {
  const ini = ac.parseIni('[SERVER]\r\nName=My Server\r\nTrack=kuat\r\n\r\n[WEATHER_0]\r\nGRAPHICS=3_clear\r\n');
  assert.strictEqual(ac.iniGet(ini, 'server', 'NAME'), 'My Server');
  ac.iniSet(ini, 'SERVER', 'name', 'Renamed');   // existing key, different casing
  ac.iniSet(ini, 'SERVER', 'MAX_CLIENTS', 20);   // new key
  assert.strictEqual(ac.iniGet(ini, 'SERVER', 'Name'), 'Renamed');
  assert.strictEqual(ac.iniGet(ini, 'SERVER', 'max_clients'), '20');
  const text = ac.stringifyIni(ini);
  assert.match(text, /\[SERVER\]\nName=Renamed/);
  assert.strictEqual(ac.iniGet(ac.parseIni(text), 'server', 'MAX_CLIENTS'), '20');
});

test('parseIni keeps comments and blank lines as raw lines', () => {
  const ini = ac.parseIni('; top comment\n[A]\n; inner\nkey=1');
  assert.strictEqual(ini[0].name, null);
  assert.strictEqual(ini[0].lines[0].raw, '; top comment');
  assert.strictEqual(ini[1].name, 'A');
  assert.deepStrictEqual(ini[1].lines, [{ raw: '; inner' }, { key: 'key', value: '1' }]);
});

test('yamlSet updates and inserts top-level keys, preserving comments', () => {
  let y = 'EnableAi: false\n# comment\nAiParams:\n  MaxAiTargetCount: 5\n';
  y = ac.yamlSet(y, 'EnableAi', true);
  assert.match(y, /^EnableAi: true$/m);
  y = ac.yamlSet(y, 'NewKey', 'value with spaces');
  assert.match(y, /^NewKey: value with spaces$/m); // plain scalar: valid unquoted
  assert.ok(y.includes('# comment'));
  y = ac.yamlSet(y, 'Plain', 'simple_word-1.2');
  assert.match(y, /^Plain: simple_word-1.2$/m); // no quoting needed
  y = ac.yamlSet(y, 'Quoted', 'has: colon');
  assert.match(y, /^Quoted: "has: colon"$/m); // colon forces JSON quoting
});

test('yamlSet nested keys, onlyIfExists, and multi-document safety', () => {
  let y = 'AiParams:\n  MaxAiTargetCount: 5\n';
  y = ac.yamlSet(y, 'AiParams.MaxAiTargetCount', 200);
  assert.match(y, /^  MaxAiTargetCount: 200$/m);
  y = ac.yamlSet(y, 'AiParams.TwoWayTraffic', true, { onlyIfExists: true });
  assert.ok(!y.includes('TwoWayTraffic')); // key absent: left alone
  y = ac.yamlSet(y, 'Missing', 1, { onlyIfExists: true });
  assert.ok(!/^Missing:/m.test(y));

  const y0 = 'EnableAi: false\n---\nSomePlugin:\n  EnableAi: false\n';
  const y1 = ac.yamlSet(y0, 'EnableAi', true);
  assert.match(y1, /^EnableAi: true$/m);
  assert.match(y1, /---\nSomePlugin:\n  EnableAi: false\n/); // plugin document untouched
});

test('parseGraphics/buildGraphics keep the prefix, drop time params', () => {
  const g = ac.parseGraphics('3_clear_type=17_time=43200_mult=2');
  assert.strictEqual(g.prefix, '3_clear');
  assert.deepStrictEqual(g.params, [['type', '17'], ['time', '43200'], ['mult', '2']]);
  // time/mult/start are dropped (AssettoServer: time comes from SUN_ANGLE), type is set
  assert.strictEqual(ac.buildGraphics('3_clear_type=17_time=43200_mult=2', 7), '3_clear_type=7');
  assert.strictEqual(ac.buildGraphics('', 15), '3_clear_type=15');
});

test('sunAngle maps clock time to SUN_ANGLE', () => {
  assert.strictEqual(ac.sunAngle('13:00'), 0);
  assert.strictEqual(ac.sunAngle('23:30'), 168);
  assert.strictEqual(ac.sunAngle('05:45'), -116);
});

test('buildEntryList writes player and traffic slots with cycling skins', () => {
  const sc = {
    playerCars: [{ model: 'car_a', count: 2, skin: 'red, blue' }],
    traffic: { enabled: true },
    trafficCars: [{ model: 'car_b', count: 2 }],
  };
  const { text, playerSlots, total } = ac.buildEntryList(sc, { car_b: ['s1', 's2'] }, {});
  assert.strictEqual(playerSlots, 2);
  assert.strictEqual(total, 4);
  assert.match(text, /\[CAR_0\][\s\S]*?MODEL=car_a[\s\S]*?SKIN=red[\s\S]*?AI=none/);
  assert.match(text, /\[CAR_1\][\s\S]*?SKIN=blue/);
  assert.match(text, /\[CAR_2\][\s\S]*?MODEL=car_b[\s\S]*?SKIN=s1[\s\S]*?DRIVERNAME=Traffic[\s\S]*?AI=fixed/);
  assert.match(text, /\[CAR_3\][\s\S]*?SKIN=s2/);
});

test('importScenario reads the current server config', () => {
  const sc = ac.importScenario({ serverCfg: SERVER_CFG, extraCfg: 'EnableAi: true\n  MaxAiTargetCount: 10\n', entryList: '' });
  assert.strictEqual(sc.track, 'kuat_professional');
  assert.strictEqual(sc.trackCsp, false);
  assert.strictEqual(sc.layout, 'layout_a');
  assert.strictEqual(sc.weatherType, 17);
  assert.strictEqual(sc.time, '12:00'); // GRAPHICS time=43200 wins over SUN_ANGLE
  assert.strictEqual(sc.traffic.enabled, true);
  assert.strictEqual(sc.traffic.maxAiTargetCount, 10);
});

test('importScenario detects the csp/<version>/../track form', () => {
  const cfg = SERVER_CFG.replace('TRACK=kuat_professional', 'TRACK=csp/2144/../shutoko_revival_project_094_ptb1');
  const sc = ac.importScenario({ serverCfg: cfg, extraCfg: '', entryList: '' });
  assert.strictEqual(sc.trackCsp, true);
  assert.strictEqual(sc.cspVersion, '2144');
  assert.strictEqual(sc.track, 'shutoko_revival_project_094_ptb1');
});

test('importScenario groups entry_list cars by AI mode', () => {
  const entryList = '[CAR_0]\nMODEL=car_a\nSKIN=red\nAI=none\n\n[CAR_1]\nMODEL=car_a\nSKIN=blue\nAI=none\n\n[CAR_2]\nMODEL=traffic_b\nSKIN=\nAI=fixed\n';
  const sc = ac.importScenario({ serverCfg: SERVER_CFG, extraCfg: '', entryList });
  assert.deepStrictEqual(sc.playerCars, [{ model: 'car_a', count: 2, skin: 'red, blue' }]);
  assert.deepStrictEqual(sc.trafficCars, [{ model: 'traffic_b', count: 1, skin: '' }]);
});

test('renderScenario patches server_cfg and regenerates entry_list', () => {
  const files = { serverCfg: SERVER_CFG, extraCfg: 'EnableAi: false\n', entryList: '', trackParams: '' };
  const sc = {
    name: 'Test', track: 'kuat_professional', layout: 'layout_a', time: '20:00', timeMult: 1,
    weatherType: 7, traffic: { enabled: true, maxAiTargetCount: 50 },
    playerCars: [{ model: 'car_a', count: 2 }], trafficCars: [{ model: 'traffic_b', count: 1 }],
    rules: {},
  };
  const r = ac.renderScenario(sc, files, {});
  const ini = ac.parseIni(r.serverCfg);
  assert.strictEqual(ac.iniGet(ini, 'SERVER', 'TRACK'), 'kuat_professional');
  assert.strictEqual(ac.iniGet(ini, 'SERVER', 'MAX_CLIENTS'), '3'); // players + AI
  assert.strictEqual(ac.iniGet(ini, 'SERVER', 'SUN_ANGLE'), String(ac.sunAngle('20:00')));
  assert.strictEqual(ac.iniGet(ini, 'SERVER', 'ADMIN_PASSWORD'), 'secret'); // untouched
  assert.strictEqual(ac.iniGet(ini, 'WEATHER_0', 'GRAPHICS'), '3_clear_type=7');
  assert.match(r.entryList, /\[CAR_2\][\s\S]*?MODEL=traffic_b[\s\S]*?AI=fixed/);
  assert.match(r.extraCfg, /^EnableAi: true$/m);
  assert.match(r.extraCfg, /^  MaxAiTargetCount: 50$/m);
  assert.strictEqual(r.summary.playerSlots, 2);
  assert.strictEqual(r.summary.aiSlots, 1);
  assert.strictEqual(r.summary.trackParams, 'missing'); // unknown track, empty file: never created
});

test('trackValue writes the CSP version-gate form', () => {
  assert.strictEqual(ac.trackValue({ track: 'srp', trackCsp: false }, '', '2144'), 'srp');
  assert.strictEqual(ac.trackValue({ track: 'srp', trackCsp: true, cspVersion: '2144' }, '', '2144'), 'csp/2144/../srp');
  assert.strictEqual(ac.trackValue({ track: 'srp', trackCsp: true }, 'csp/2048/../old', '2144'), 'csp/2048/../srp');
});

test('maskSecrets hides passwords only', () => {
  assert.strictEqual(ac.maskSecrets('ADMIN_PASSWORD=abc\nPASSWORD=xyz\nNAME=keep'),
    'ADMIN_PASSWORD=********\nPASSWORD=********\nNAME=keep');
});

test('ensureTrackParams adds known tracks, never creates the file', () => {
  assert.strictEqual(ac.ensureTrackParams('[gt_sainte_croix]\nNAME=x', 'gt_sainte_croix').status, 'present');
  const added = ac.ensureTrackParams('[other_track]\nNAME=x', 'gt_sainte_croix');
  assert.strictEqual(added.status, 'added');
  assert.match(added.text, /\[gt_sainte_croix\]\nNAME=Sainte-Croix\nLATITUDE=43.7600/);
  assert.strictEqual(ac.ensureTrackParams('', 'gt_sainte_croix').status, 'missing'); // would stop the shared download
  assert.strictEqual(ac.ensureTrackParams('existing', 'unknown_track').status, 'missing');
});

test('parseOverrides converts types and skips junk lines', () => {
  assert.deepStrictEqual(ac.parseOverrides('A: true\nB = 12\nC: "hello world"\nD: 1.5\n# comment\nbad line'), [
    ['A', true], ['B', 12], ['C', 'hello world'], ['D', 1.5],
  ]);
});

test('validateScenario reports what is missing', () => {
  const content = { tracks: [{ id: 'trk', layouts: [{ id: 'a', aiSpline: true }] }], cars: ['car_x'] };
  const base = { name: 'S', track: 'trk', layout: 'a', playerCars: [{ model: 'car_x', count: 1 }], time: '13:00' };
  assert.deepStrictEqual(ac.validateScenario(base, content).errors, []);
  const v = ac.validateScenario({ ...base, track: 'nope', time: 'bad' }, content);
  assert.ok(v.errors.some(e => e.includes('not in content/tracks')));
  assert.ok(v.errors.some(e => e.includes('HH:MM')));
  assert.ok(ac.validateScenario({ ...base, playerCars: [] }, content).errors.length > 0);
  assert.ok(ac.validateScenario({ ...base, playerCars: [{ model: 'ghost', count: 1 }] }, content).errors.some(e => e.includes('ghost')));
  assert.ok(ac.validateScenario({ ...base, traffic: { enabled: true }, trafficCars: [] }, content).errors.length > 0);
  // no AI spline: traffic would silently not spawn
  const w = ac.validateScenario({ ...base, traffic: { enabled: true }, trafficCars: [{ model: 'car_x', count: 1 }] },
    { tracks: [{ id: 'trk', layouts: [{ id: 'a', aiSpline: false }] }], cars: ['car_x'] });
  assert.ok(w.warnings.some(x => x.includes('AI spline')));
});