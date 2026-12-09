'use strict';
// scanContent builds the panel's track/car dropdowns from the AC server files.
// A fresh server has no content/ yet, and Pelican answers 500 (not 404) for a
// folder that doesn't exist — the scan must come back empty, not fail.
const { test } = require('node:test');
const assert = require('node:assert');
const { scanContent } = require('../lib/content');

// dirs maps a directory to its listing, or to an Error to throw
function stubBackend(dirs) {
  return {
    kind: 'stub',
    async list(dir) {
      if (!(dir in dirs)) { const e = new Error('Not found: ' + dir); e.code = 'ENOENT'; throw e; }
      const v = dirs[dir];
      if (v instanceof Error) throw v;
      return v;
    },
  };
}

test('scanContent: missing content folders (ENOENT) scan as empty', async () => {
  const r = await scanContent(stubBackend({}));
  assert.deepStrictEqual(r.tracks, []);
  assert.deepStrictEqual(r.cars, []);
  assert.ok(r.scannedAt);
});

test('scanContent: a 500 for a missing top-level folder is treated as empty, not fatal', async () => {
  // no e.code: this is how a Pelican/Wings "folder does not exist" looks
  const e500 = () => new Error('Pelican API GET /files/list -> 500');
  const r = await scanContent(stubBackend({ 'content/tracks': e500(), 'content/cars': e500() }));
  assert.deepStrictEqual(r.tracks, []);
  assert.deepStrictEqual(r.cars, []);
});

test('scanContent: tracks with a root data folder and cars', async () => {
  const r = await scanContent(stubBackend({
    'content/tracks': [{ name: 'ks_ag', isFile: false }, { name: 'readme.txt', isFile: true }],
    'content/tracks/ks_ag': [{ name: 'data', isFile: false }, { name: 'models.ini', isFile: true }],
    'content/cars': [{ name: 'bmw_e30', isFile: false }, { name: 'note.txt', isFile: true }],
  }));
  assert.strictEqual(r.tracks.length, 1);
  assert.strictEqual(r.tracks[0].id, 'ks_ag');
  assert.deepStrictEqual(r.tracks[0].layouts, [{ id: '', aiSpline: false, aiAt: null }]);
  assert.deepStrictEqual(r.cars, ['bmw_e30']);
});

test('scanContent: layout subfolders with an AI spline are listed', async () => {
  const r = await scanContent(stubBackend({
    'content/tracks': [{ name: 'track_x', isFile: false }],
    'content/tracks/track_x': [{ name: 'formula', isFile: false }, { name: 'models_formula.ini', isFile: true }],
    'content/tracks/track_x/formula': [{ name: 'data', isFile: false }, { name: 'ai', isFile: false }],
    'content/tracks/track_x/formula/ai': [{ name: 'fast_lane.ai', isFile: true }],
    'content/cars': [],
  }));
  const t = r.tracks[0];
  assert.deepStrictEqual(t.layouts, [{ id: 'formula', aiSpline: true, aiAt: 'layout' }]);
});