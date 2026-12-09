'use strict';
// public/srtbw/core.js is the shared front-end helper file (admin panel + leaderboard).
// It's plain browser JS, so we run it in a vm with tiny DOM/localStorage stubs and
// check the helpers the two pages rely on.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadCore(savedTheme) {
  const store = new Map(savedTheme ? [['srtbw-theme', savedTheme]] : []);
  const attrs = {};
  const timeouts = [];
  const document = {
    documentElement: { setAttribute: (k, v) => { attrs[k] = v; } },
    querySelector: () => null,
    createElement: () => ({ className: '', textContent: '', setAttribute() {}, classList: { toggle() {}, add() {}, remove() {} } }),
    body: { appendChild() {} },
    getElementById: id => ({ id }),
  };
  const sandbox = {
    document,
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    setTimeout: fn => { timeouts.push(fn); return timeouts.length; },
    clearTimeout: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'srtbw', 'core.js'), 'utf8'), sandbox, { filename: 'core.js' });
  return { sandbox, store, attrs, timeouts };
}

test('core: the saved theme is applied on load', () => {
  assert.strictEqual(loadCore().attrs['data-theme'], 'dark'); // default
  assert.strictEqual(loadCore('light').attrs['data-theme'], 'light');
});

test('core: setTheme persists and applies', () => {
  const { sandbox, store, attrs } = loadCore();
  sandbox.setTheme('light');
  assert.strictEqual(attrs['data-theme'], 'light');
  assert.strictEqual(store.get('srtbw-theme'), 'light');
});

test('core: esc neutralises HTML', () => {
  const { sandbox } = loadCore();
  assert.strictEqual(sandbox.esc('<img src=x onerror=1>'), '&lt;img src=x onerror=1&gt;');
  assert.strictEqual(sandbox.esc(`quote " and ' tick`), 'quote &quot; and &#39; tick');
  assert.strictEqual(sandbox.esc(String(null) === 'null' ? null : undefined), ''); // null/undefined -> ''
});

test('core: when() words ages and falls back to the date', () => {
  const { sandbox } = loadCore();
  const now = Date.now();
  assert.strictEqual(sandbox.when(now - 5000), 'just now');
  assert.strictEqual(sandbox.when(now - 5 * 60000), '5m ago');
  assert.strictEqual(sandbox.when(now - 3 * 3600000), '3h ago');
  assert.strictEqual(sandbox.when(now - 2 * 86400000), '2d ago');
  assert.strictEqual(sandbox.when(now - 30 * 86400000), new Date(now - 30 * 86400000).toLocaleDateString());
});

test('core: $ finds elements by id', () => {
  const { sandbox } = loadCore();
  assert.deepStrictEqual(sandbox.$('nav'), { id: 'nav' });
});

test('core: toast shows a message and flags errors', () => {
  const { sandbox, timeouts } = loadCore();
  // like the real DOM: the first toast creates the .toast node, later ones reuse it
  let toastEl = null;
  sandbox.document.querySelector = sel => (sel === '.toast' ? toastEl : null);
  sandbox.document.createElement = () => {
    const el = {
      className: '', textContent: '', classes: new Set(), attrs: {},
      setAttribute(k, v) { el.attrs[k] = v; },
      classList: { toggle: (c, on) => (on ? el.classes.add(c) : el.classes.delete(c)), add: c => el.classes.add(c), remove: c => el.classes.delete(c) },
    };
    toastEl = el;
    return el;
  };
  sandbox.toast('lap removed');
  assert.strictEqual(toastEl.attrs.role, 'status'); // normal messages wait their turn
  sandbox.toast('bad thing', true);
  assert.strictEqual(toastEl.attrs.role, 'alert'); // errors interrupt
  assert.strictEqual(toastEl.textContent, 'bad thing');
  assert.ok(toastEl.classes.has('err') && toastEl.classes.has('show'));
  assert.strictEqual(timeouts.length, 2); // auto-hide scheduled each time
});

test('core: drawerSetup focuses in, traps Tab, closes on Escape and restores focus', () => {
  const { sandbox } = loadCore();
  const handlers = {};
  sandbox.document.addEventListener = (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); };
  let focused = null;
  const mkEl = id => ({ id, disabled: false, getClientRects: () => [{}], focus() { focused = this; sandbox.document.activeElement = this; } });
  const trigger = mkEl('trigger'), first = mkEl('first'), last = mkEl('last');
  sandbox.document.activeElement = trigger;
  const drawer = {
    id: 'drawer', classes: new Set(),
    classList: { add: c => drawer.classes.add(c), remove: c => drawer.classes.delete(c), contains: c => drawer.classes.has(c) },
    querySelectorAll: () => [first, last],
    focus() { focused = this; },
  };
  sandbox.document.getElementById = id => (id === 'drawer' ? drawer : { id });
  const dr = sandbox.drawerSetup('drawer');

  dr.open();
  assert.ok(drawer.classes.has('on'));
  assert.strictEqual(focused, first); // focus moves into the drawer

  sandbox.document.activeElement = last; // Tab from the last element wraps to the first
  let prevented = false;
  handlers.keydown[0]({ key: 'Tab', shiftKey: false, preventDefault: () => { prevented = true; } });
  assert.ok(prevented);
  assert.strictEqual(focused, first);

  sandbox.document.activeElement = first; // Shift+Tab from the first wraps to the last
  prevented = false;
  handlers.keydown[0]({ key: 'Tab', shiftKey: true, preventDefault: () => { prevented = true; } });
  assert.ok(prevented);
  assert.strictEqual(focused, last);

  handlers.keydown[0]({ key: 'Escape', preventDefault() {} });
  assert.ok(!drawer.classes.has('on'));
  assert.strictEqual(focused, trigger); // focus returns to whatever opened it

  dr.close(); // closing a closed drawer is a no-op, no focus stolen
  assert.strictEqual(focused, trigger);
});