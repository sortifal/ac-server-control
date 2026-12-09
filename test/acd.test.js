'use strict';
// Golden vectors from the upstream acd-py test suite (github.com/philippkosarev/acd.py,
// test_library.py). new_crypt_key() keys off the file's base name, except when that
// starts with "data" (e.g. data.acd), where it uses the parent folder instead. Our port
// receives that folder/name directly, so these are the exact inputs that produce the
// upstream keys -- including multi-byte (emoji) names and negative intermediate values.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const acd = require('../lib/acd');

const KEY_VECTORS = [
  ['testing', '254-7-113-249-206-21-55-104'],           // a/testing
  ['test', '192-45-0-55-66-241-55-117'],                // ./bc/test
  ['t', '116-0-0-131-66-101-171-171'],                  // ../def/t
  ['\u{1F3CE}\uFE0F', '226-151-245-145-58-247-28-144'], // /ghij/🏎️ (multi-byte utf8)
  ['klmno', '33-150-122-205-66-141-64-112'],            // klmno/data
  ['pqrstu', '175-71-117-68-22-131-59-118'],            // pqrstu/data.acd
  ['vwxyz', '88-191-111-161-66-119-53-123'],            // vwxyz/DAtAbaNAnA$ (lower-cased starts with "data")
];

test('cryptKey matches the acd-py golden vectors', () => {
  for (const [name, key] of KEY_VECTORS) {
    assert.strictEqual(acd.cryptKey(name).toString(), key, `key for "${name}"`);
  }
});

test('cryptKey lower-cases the car id', () => {
  assert.strictEqual(acd.cryptKey('My_Car').toString(), acd.cryptKey('my_car').toString());
});

// Upstream example: {'example-file': b'example file contents'} encrypted with the
// key 192-45-0-55-66-241-55-117 (i.e. derived from "test" above).
const EXAMPLE_ENCRYPTED = Buffer.from(
  '0c000000' + '6578616d706c652d66696c65' + '15000000' +
  '96000000b1000000930000009a000000a4000000a100000092000000' +
  '50000000930000009e000000a10000009200000056000000990000009c000000' +
  'a0000000a8000000960000009b000000a9000000a8000000', 'hex');

test('pack matches the upstream golden example', () => {
  const packed = acd.pack([['example-file', Buffer.from('example file contents')]], 'test');
  assert.ok(packed.equals(EXAMPLE_ENCRYPTED), 'packed bytes differ from acd-py output');
});

test('unpack reads the upstream golden example', () => {
  const data = acd.unpack(EXAMPLE_ENCRYPTED, 'test');
  assert.deepStrictEqual(Object.keys(data), ['example-file']);
  assert.strictEqual(data['example-file'].toString(), 'example file contents');
});

test('pack/unpack round-trips text and binary, with a key shorter than the data', () => {
  const entries = [
    ['car.ini', Buffer.from('NAME=test car\n[CONTROLS]', 'utf8')],
    ['suspensions.ini', Buffer.from([0, 1, 2, 253, 254, 255, 128, 64])],
  ];
  const out = acd.unpack(acd.pack(entries, 'short'), 'short');
  assert.strictEqual(out['car.ini'].toString(), 'NAME=test car\n[CONTROLS]');
  assert.deepStrictEqual([...out['suspensions.ini']], [0, 1, 2, 253, 254, 255, 128, 64]);
});

test('unpack skips the 0xFFFFBBA9 (-1111) header of real data.acd files', () => {
  const packed = acd.pack([['car.ini', Buffer.from('X=1')]], 'hdr');
  const head = Buffer.alloc(8); head.writeInt32LE(-1111, 0); // marker + 4 unknown bytes
  const withHeader = Buffer.concat([head, packed]);
  assert.deepStrictEqual(acd.unpack(withHeader, 'hdr'), acd.unpack(packed, 'hdr'));
});

test('packDir packs sorted top-level files and ignores subdirectories', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acd-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'b.ini'), 'B=2');
  fs.writeFileSync(path.join(dir, 'a.ini'), 'A=1');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'ignored.ini'), 'nope');
  const out = acd.unpack(acd.packDir(dir, 'My_Car'), 'my_car'); // id lower-cased
  assert.deepStrictEqual(Object.keys(out), ['a.ini', 'b.ini']); // sorted, like acd-py
  assert.strictEqual(out['a.ini'].toString(), 'A=1');
});