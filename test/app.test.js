'use strict';
// public/app.js holds the admin helpers; its pure functions run in a vm, no DOM needed.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadApp() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8'), sandbox, { filename: 'app.js' });
  return sandbox;
}

test('app: asciiModeFor maps each weather band to a field mode', () => {
  const { asciiModeFor } = loadApp();
  assert.strictEqual(asciiModeFor(15), 'sun');      // clear
  assert.strictEqual(asciiModeFor(16), 'clouds');   // few clouds
  assert.strictEqual(asciiModeFor(19), 'clouds');   // overcast
  assert.strictEqual(asciiModeFor(20), 'noise');    // fog
  assert.strictEqual(asciiModeFor(25), 'noise');    // dust
  assert.strictEqual(asciiModeFor(0), 'rain');      // thunderstorm
  assert.strictEqual(asciiModeFor(7), 'rain');      // rain
  assert.strictEqual(asciiModeFor(10), 'rain');     // snow
  assert.strictEqual(asciiModeFor(32), 'rain');     // hail (falls, like rain)
  assert.strictEqual(asciiModeFor(26), 'wave');     // squalls
  assert.strictEqual(asciiModeFor(31), 'wave');     // windy
  assert.strictEqual(asciiModeFor(999), 'wave');    // unknown
});

test('app: asciiModeFor splits clear scenarios into sun by day and moon at night', () => {
  const { asciiModeFor } = loadApp();
  assert.strictEqual(asciiModeFor(15), 'sun');                 // single-arg keeps old behaviour
  assert.strictEqual(asciiModeFor(15, '12:00'), 'sun');
  assert.strictEqual(asciiModeFor(15, '20:59'), 'sun');        // just before night
  assert.strictEqual(asciiModeFor(15, '06:00'), 'sun');        // night ends at 6
  assert.strictEqual(asciiModeFor(15, '21:00'), 'moon');       // night starts at 21
  assert.strictEqual(asciiModeFor(15, '23:30'), 'moon');
  assert.strictEqual(asciiModeFor(15, '05:59'), 'moon');
  assert.strictEqual(asciiModeFor(15, '00:30'), 'moon');       // Midnight Cruise
  assert.strictEqual(asciiModeFor(15, 'nonsense'), 'sun');     // bad time falls back to day
  assert.strictEqual(asciiModeFor(15, ''), 'sun');
  assert.strictEqual(asciiModeFor(15, 12345), 'sun');          // numeric time must not throw (String() coercion)
  // non-clear weather ignores time entirely
  assert.strictEqual(asciiModeFor(16, '23:00'), 'clouds');
  assert.strictEqual(asciiModeFor(20, '02:00'), 'noise');
  assert.strictEqual(asciiModeFor(7, '03:00'), 'rain');
  assert.strictEqual(asciiModeFor(31, '22:00'), 'wave');
});