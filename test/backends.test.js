'use strict';
// The backends hand files to the AC server. copyFrom() streams a local file
// across instead of buffering it in the panel process (big data.acd files).
const { test } = require('node:test');
const assert = require('node:assert');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { LocalBackend, PelicanBackend } = require('../lib/backends');

test('LocalBackend.copyFrom writes nested files and blocks path escapes', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'acsb-local-'));
  try {
    const src = path.join(dir, 'data.acd');
    await fsp.writeFile(src, 'hello world');
    const b = new LocalBackend({ dir: path.join(dir, 'srv') });
    await b.copyFrom(src, 'content/cars/my_car/data.acd');
    assert.strictEqual(await fsp.readFile(path.join(dir, 'srv', 'content', 'cars', 'my_car', 'data.acd'), 'utf8'), 'hello world');
    await assert.rejects(b.copyFrom(src, '../evil.txt'), /escapes/);
    await assert.rejects(b.copyFrom(src, 'content/../../evil.txt'), /escapes/);
  } finally { await fsp.rm(dir, { recursive: true, force: true }); }
});

// A stand-in for Wings: captures whatever the backend POSTs to files/write
function fakeWings(statusFor) {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      received.push({ url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], body: Buffer.concat(chunks) });
      const status = statusFor ? statusFor(req.url) : 204;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(status < 300 ? '' : JSON.stringify({ error: 'boom' }));
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, received })));
}

test('PelicanBackend.copyFrom streams the file into files/write', async () => {
  const { server, received } = await fakeWings();
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'acsb-pelican-'));
  try {
    const src = path.join(dir, 'surfaces.ini');
    const payload = 'KEY=1\nANOTHER=2\n';
    await fsp.writeFile(src, payload);
    const b = new PelicanBackend({ url: `http://127.0.0.1:${server.address().port}`, apiKey: 'pacc_test', serverId: 'abc123' });
    await b.copyFrom(src, 'content/tracks/ks_ag/data/surfaces.ini');
    assert.strictEqual(received.length, 1);
    assert.strictEqual(received[0].body.toString(), payload);
    assert.strictEqual(received[0].auth, 'Bearer pacc_test');
    assert.strictEqual(received[0].type, 'application/octet-stream');
    assert.ok(received[0].url.startsWith('/api/client/servers/abc123/files/write?file='));
    assert.ok(decodeURIComponent(received[0].url).endsWith('/content/tracks/ks_ag/data/surfaces.ini'));
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
    server.close();
  }
});

test('PelicanBackend.copyFrom surfaces API errors', async () => {
  const { server } = await fakeWings(url => (url.includes('missing') ? 404 : 500));
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'acsb-pelican-'));
  try {
    const src = path.join(dir, 'f.ini');
    await fsp.writeFile(src, 'x');
    const b = new PelicanBackend({ url: `http://127.0.0.1:${server.address().port}`, apiKey: 'k', serverId: 's' });
    await assert.rejects(b.copyFrom(src, 'missing/file.ini'), e => e.code === 'ENOENT');
    await assert.rejects(b.copyFrom(src, 'other/file.ini'), /-> 500/);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
    server.close();
  }
});