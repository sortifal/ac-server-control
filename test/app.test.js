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