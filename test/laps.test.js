'use strict';
// leaderboard/lib/laps.js: append-only lap store, records, personal bests, boards.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Laps } = require('../leaderboard/lib/laps');

function makeLaps(t, opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'laps-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, laps: new Laps(dir, opts) };
}

test('first valid lap is a record; slower lap is neither; faster lap is', (t) => {
  const { laps } = makeLaps(t, { minMs: 20000 });
  const l1 = laps.add({ track: 'trk', layout: '', driver: 'A', guid: 'g1', car: 'c', ms: 60000 });
  assert.strictEqual(l1.record, true);
  assert.strictEqual(l1.pb, false);
  const l2 = laps.add({ track: 'trk', layout: '', driver: 'A', guid: 'g1', car: 'c', ms: 61000 });
  assert.strictEqual(l2.record, false);
  assert.strictEqual(l2.pb, false); // not even a personal best
  const l3 = laps.add({ track: 'trk', layout: '', driver: 'A', guid: 'g1', car: 'c', ms: 59500 });
  assert.strictEqual(l3.record, true);
  const l4 = laps.add({ track: 'trk', layout: '', driver: 'B', guid: 'g2', car: 'c', ms: 60500 });
  assert.strictEqual(l4.record, false); // not the track record
  assert.strictEqual(l4.pb, true);      // but B's first lap
});

test('invalid laps are stored but never ranked', (t) => {
  const { laps } = makeLaps(t, { minMs: 20000 });
  const cut = laps.add({ track: 'trk', driver: 'A', car: 'c', ms: 90000, cuts: 2 });
  assert.strictEqual(cut.valid, false);
  assert.strictEqual(cut.record, false);
  const short = laps.add({ track: 'trk', driver: 'A', car: 'c', ms: 5000 });
  assert.strictEqual(short.valid, false);
  const unk = laps.add({ track: 'trk', driver: 'X', car: 'c', ms: 50000, unknown: true });
  assert.strictEqual(unk.valid, false);
  assert.strictEqual(unk.unknown, true);
  assert.strictEqual(laps.board('trk').length, 0);
  assert.strictEqual(laps.all().length, 3); // still stored for the admin to remove
});

test('board ranks by best valid lap, with gap and lap counts, filterable by car', (t) => {
  const { laps } = makeLaps(t);
  laps.add({ track: 'trk', layout: '', driver: 'A', guid: 'g1', car: 'ferrari', ms: 60000 });
  laps.add({ track: 'trk', layout: '', driver: 'A', guid: 'g1', car: 'ferrari', ms: 58000 });
  laps.add({ track: 'trk', layout: '', driver: 'B', guid: 'g2', car: 'mazda', ms: 59000 });
  laps.add({ track: 'trk', layout: '', driver: 'C', guid: 'g3', car: 'ferrari', ms: 57000 });
  const rows = laps.board('trk').map(r => ({ d: r.driver, ms: r.ms, rank: r.rank, gap: r.gap, laps: r.laps }));
  assert.deepStrictEqual(rows, [
    { d: 'C', ms: 57000, rank: 1, gap: 0, laps: 1 },
    { d: 'A', ms: 58000, rank: 2, gap: 1000, laps: 2 },
    { d: 'B', ms: 59000, rank: 3, gap: 2000, laps: 1 },
  ]);
  assert.deepStrictEqual(laps.board('trk', '', 'ferrari').map(r => r.driver), ['C', 'A']);
  assert.deepStrictEqual(laps.board('trk', 'other'), []);
  assert.deepStrictEqual(laps.board('other'), []);
});

test('guid takes precedence over driver name', (t) => {
  const { laps } = makeLaps(t);
  laps.add({ track: 'trk', driver: 'Old Name', guid: 'g1', car: 'c', ms: 60000 });
  laps.add({ track: 'trk', driver: 'New Name', guid: 'g1', car: 'c', ms: 59000 });
  const rows = laps.board('trk');
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].driver, 'New Name');
  assert.strictEqual(rows[0].ms, 59000);
});

test('remove deletes in memory and on disk, unknown ids are rejected', (t) => {
  const { dir, laps } = makeLaps(t);
  const a = laps.add({ track: 'trk', driver: 'A', car: 'c', ms: 60000 });
  laps.add({ track: 'trk', driver: 'B', car: 'c', ms: 61000 });
  assert.strictEqual(laps.remove(a.id), true);
  assert.strictEqual(laps.remove(a.id), false);
  assert.strictEqual(laps.remove('deadbeef'), false);
  const reloaded = new Laps(dir); // replays laps.jsonl including the {"del": ...} line
  assert.strictEqual(reloaded.laps.size, 1);
  assert.strictEqual(reloaded.board('trk')[0].driver, 'B');
});

test('a damaged line in laps.jsonl is skipped, the rest loads', (t) => {
  const { dir, laps } = makeLaps(t);
  laps.add({ track: 'trk', driver: 'A', car: 'c', ms: 60000 });
  fs.appendFileSync(laps.file, '{broken\n\n');
  const reloaded = new Laps(dir);
  assert.strictEqual(reloaded.laps.size, 1);
  assert.strictEqual(reloaded.board('trk')[0].driver, 'A');
});

test('tracks() aggregates per track/layout', (t) => {
  const { laps } = makeLaps(t);
  laps.add({ track: 't1', layout: 'a', driver: 'A', car: 'c1', ms: 60000 });
  laps.add({ track: 't1', layout: 'a', driver: 'B', car: 'c2', ms: 61000 });
  laps.add({ track: 't2', layout: '', driver: 'A', car: 'c1', ms: 62000, cuts: 1 }); // invalid
  const ts = laps.tracks();
  assert.strictEqual(ts.length, 2);
  const t1 = ts.find(x => x.track === 't1');
  assert.strictEqual(t1.laps, 2);
  assert.strictEqual(t1.valid, 2);
  assert.strictEqual(t1.drivers, 2);
  assert.deepStrictEqual(t1.cars, ['c1', 'c2']);
  assert.strictEqual(t1.record.ms, 60000);
  const t2 = ts.find(x => x.track === 't2');
  assert.strictEqual(t2.valid, 0);
  assert.strictEqual(t2.record, null);
});

test('recent() returns newest first', (t) => {
  const { laps } = makeLaps(t);
  const a = laps.add({ track: 'trk', driver: 'A', car: 'c', ms: 60000 });
  const b = laps.add({ track: 'trk', driver: 'B', car: 'c', ms: 61000 });
  const recent = laps.recent(10);
  assert.strictEqual(recent.length, 2);
  assert.deepStrictEqual(recent.map(l => l.id).sort(), [a.id, b.id].sort());
  assert.ok(recent[0].at >= recent[1].at);
  assert.strictEqual(laps.recent(1).length, 1);
});