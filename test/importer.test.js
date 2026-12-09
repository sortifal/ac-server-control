'use strict';
// plan() decides what an uploaded mod archive/folder contributes to the AC server:
// server files (data.acd, surfaces.ini, models*.ini, AI lines) and client folders.
const { test } = require('node:test');
const assert = require('node:assert');
const { plan, SERVER_FILE, uiVersion } = require('../lib/importer');

test('plan: packed car and single-layout track', () => {
  const p = plan([
    'my_car/data.acd',
    'my_car/ui/ui_car.json',
    'my_track/data/surfaces.ini',
    'my_track/models.ini',
    'my_track/ai/fast_lane.ai',
    '__MACOSX/my_track/._data/surfaces.ini', // resource-fork junk, ignored
  ]);
  assert.strictEqual(p.map.get('my_car/data.acd'), 'content/cars/my_car/data.acd');
  assert.ok(p.cars.my_car && p.cars.my_car.checksum);
  assert.strictEqual(p.map.get('my_track/data/surfaces.ini'), 'content/tracks/my_track/data/surfaces.ini');
  assert.strictEqual(p.map.get('my_track/models.ini'), 'content/tracks/my_track/models.ini');
  assert.strictEqual(p.map.get('my_track/ai/fast_lane.ai'), 'content/tracks/my_track/ai/fast_lane.ai');
  assert.deepStrictEqual(Object.keys(p.tracks.my_track.layouts), ['']);
  assert.strictEqual(p.tracks.my_track.layouts[''].ai, true);
  assert.deepStrictEqual(p.problems, []);
  assert.ok(![...p.map.keys()].some(k => k.includes('__MACOSX')));
});

test('plan: multi-layout track detected via models_<layout>.ini', () => {
  const p = plan([
    'track_x/formula/data/surfaces.ini',
    'track_x/models_formula.ini',
    'track_x/formula/ai/fast_lane.aip',
  ]);
  assert.strictEqual(p.map.get('track_x/formula/data/surfaces.ini'), 'content/tracks/track_x/formula/data/surfaces.ini');
  assert.strictEqual(p.map.get('track_x/models_formula.ini'), 'content/tracks/track_x/models_formula.ini');
  assert.strictEqual(p.map.get('track_x/formula/ai/fast_lane.aip'), 'content/tracks/track_x/formula/ai/fast_lane.aip');
  const t = p.tracks.track_x;
  assert.deepStrictEqual(Object.keys(t.layouts), ['formula']);
  assert.strictEqual(t.layouts.formula.ai, true);
});

test('plan: car with only a data folder is packed from top-level data files', () => {
  const p = plan([
    'other/data/car.ini',
    'other/data/drive.ini',
    'other/data/tyres.ini',
    'other/data/nested/setup.ini', // not top-level: excluded
    'other/livery.png',
  ]);
  const c = p.cars.other;
  assert.ok(c && c.packed, 'car should be flagged for packing');
  // every top-level file of data/ is packed, car.ini included
  assert.deepStrictEqual(c.dataFiles, ['other/data/car.ini', 'other/data/drive.ini', 'other/data/tyres.ini']);
});

test('plan: data.acd wins over a data folder for the same car', () => {
  const p = plan(['dup/data.acd', 'dup/data/car.ini']);
  assert.ok(p.cars.dup && !p.cars.dup.packed);
  assert.strictEqual(p.map.get('dup/data.acd'), 'content/cars/dup/data.acd');
  assert.strictEqual(p.map.has('dup/data/car.ini'), false);
});

test('plan: unsafe folder names are reported, not mapped', () => {
  const p = plan(['my car/data.acd', 'bad name/data/surfaces.ini']);
  assert.strictEqual(p.map.size, 0);
  assert.ok(p.problems.some(x => x.includes('my car')));
  assert.ok(p.problems.some(x => x.includes('bad name')));
});

test('plan: matching is case-insensitive', () => {
  const p = plan(['Car/Data.ACD', 'Track/Data/Surfaces.INI', 'track/ai/Fast_Lane.Ai']);
  assert.strictEqual(p.map.get('Car/Data.ACD'), 'content/cars/Car/data.acd');
  assert.strictEqual(p.map.get('Track/Data/Surfaces.INI'), 'content/tracks/Track/data/surfaces.ini');
  // Fast_Lane.Ai under a different casing of the track folder still counts as AI
  assert.ok([...p.map.keys()].includes('track/ai/Fast_Lane.Ai'));
});

test('plan: members collect the full client folder of each mod', () => {
  const p = plan(['car1/data.acd', 'car1/ui/ui_car.json', 'trk/data/surfaces.ini', 'trk/livery.png', 'unrelated/readme.txt']);
  assert.deepStrictEqual(p.members['cars:car1'], ['car1/data.acd', 'car1/ui/ui_car.json']);
  assert.deepStrictEqual(p.members['tracks:trk'], ['trk/data/surfaces.ini', 'trk/livery.png']);
});

test('SERVER_FILE picks the files a server needs', () => {
  assert.ok(SERVER_FILE.test('my_car/data.acd'));
  assert.ok(SERVER_FILE.test('my_car/data/car.ini'));
  assert.ok(SERVER_FILE.test('my_track/data/surfaces.ini'));
  assert.ok(SERVER_FILE.test('my_track/ai/fast_lane.aip'));
  assert.ok(SERVER_FILE.test('my_track/models_layout.ini'));
  assert.ok(!SERVER_FILE.test('my_car/livery.png'));
  assert.ok(!SERVER_FILE.test('my_track/ui_track.json.bak'));
});

test('uiVersion reads a version string', () => {
  assert.strictEqual(uiVersion('{"name":"x","version":"1.2.3"}'), '1.2.3');
  assert.strictEqual(uiVersion('"version": "v0.9.4"'), 'v0.9.4');
  assert.strictEqual(uiVersion('no version here'), null);
});