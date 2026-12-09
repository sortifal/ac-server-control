'use strict';
// Two interchangeable backends that give the app access to the AssettoServer
// files and power controls:
//   - PelicanBackend: talks to a Pelican (or Pterodactyl) panel via the Client API
//   - LocalBackend:   reads/writes a folder on disk (server runs on the same machine)

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { Readable } = require('stream');
const { execFile } = require('child_process');

class PelicanBackend {
  constructor({ url, apiKey, serverId, root = '/' }) {
    if (!url || !apiKey || !serverId) throw new Error('PELICAN_URL, PELICAN_API_KEY and PELICAN_SERVER_ID are required');
    this.base = url.replace(/\/+$/, '') + '/api/client/servers/' + encodeURIComponent(serverId);
    this.apiKey = String(apiKey).trim().replace(/^["'`]+|["'`]+$/g, '').trim();
    this.root = ('/' + root.replace(/^\/+|\/+$/g, '')).replace(/\/$/, '');
    this.kind = 'pelican';
  }

  p(rel) { return (this.root + '/' + rel.replace(/^\/+/, '')).replace(/\/+/g, '/'); }

  async req(method, endpoint, { body, raw = false, contentType } = {}) {
    const headers = { Authorization: 'Bearer ' + this.apiKey, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = contentType || 'application/json';
    const res = await fetch(this.base + endpoint, {
      method, headers,
      body: body === undefined ? undefined : (typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)),
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 404) { const e = new Error('Not found: ' + endpoint); e.code = 'ENOENT'; throw e; }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Pelican API ${method} ${endpoint} -> ${res.status} ${text.slice(0, 300)}`);
    }
    if (res.status === 204) return null;
    return raw ? res.text() : res.json();
  }

  async list(dir) {
    const json = await this.req('GET', '/files/list?directory=' + encodeURIComponent(this.p(dir)));
    return (json.data || []).map(d => ({ name: d.attributes.name, isFile: !!d.attributes.is_file }));
  }
  async read(file) { return this.req('GET', '/files/contents?file=' + encodeURIComponent(this.p(file)), { raw: true }); }
  // Stream a local file into the server instead of buffering it here: data.acd
  // files can be hundreds of MB and the panel container has its own memory cap.
  // Wings writes the request body straight to disk.
  async copyFrom(local, rel) {
    const url = new URL(this.base + '/files/write?file=' + encodeURIComponent(this.p(rel)));
    const lib = url.protocol === 'https:' ? require('https') : require('http');
    await new Promise((resolve, reject) => {
      const req = lib.request(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + this.apiKey, 'Content-Type': 'application/octet-stream' },
        timeout: 600000, // big files over slow links need minutes, not the 20s API timeout
      }, res => {
        let text = '';
        res.on('data', c => { text += c; });
        res.on('end', () => {
          if (res.statusCode === 404) { const e = new Error('Not found: ' + rel); e.code = 'ENOENT'; reject(e); }
          else if (res.statusCode >= 300) reject(new Error(`Pelican API POST files/write -> ${res.statusCode} ${text.slice(0, 300)}`));
          else resolve();
        });
      });
      req.on('timeout', () => req.destroy(new Error('Timed out writing ' + rel)));
      req.on('error', reject);
      fs.createReadStream(local).on('error', reject).pipe(req);
    });
  }
  // text or binary (Buffer); Wings creates missing parent folders
  async write(file, content) {
    await this.req('POST', '/files/write?file=' + encodeURIComponent(this.p(file)),
      { body: content, contentType: Buffer.isBuffer(content) ? 'application/octet-stream' : 'text/plain' });
  }
  async power(signal) { await this.req('POST', '/power', { body: { signal } }); }
  async resources() {
    const a = (await this.req('GET', '/resources')).attributes || {};
    const r = a.resources || {};
    return {
      state: a.current_state || 'unknown', cpu: r.cpu_absolute ?? null, memory: r.memory_bytes ?? null,
      disk: r.disk_bytes ?? null, rx: r.network_rx_bytes ?? null, tx: r.network_tx_bytes ?? null, uptime: r.uptime ?? null,
    };
  }
  async status() { return (await this.resources()).state; }
  // Change a Pelican startup variable of the AC server (must be user-editable in its egg)
  async setStartupVariable(key, value) {
    await this.req('PUT', '/startup/variable', { body: { key, value: String(value) } });
  }
  async startupVariables() {
    const json = await this.req('GET', '/startup');
    return (json.data || []).map(v => ({
      name: v.attributes.name, env: v.attributes.env_variable, value: v.attributes.server_value,
    }));
  }
}

class LocalBackend {
  constructor({ dir, restartCmd }) {
    if (!dir) throw new Error('LOCAL_SERVER_DIR is required for local mode');
    this.dir = path.resolve(dir);
    this.restartCmd = restartCmd || '';
    this.kind = 'local';
  }
  p(rel) {
    const full = path.resolve(this.dir, '.' + path.sep + rel);
    if (!full.startsWith(this.dir)) throw new Error('Path escapes server dir');
    return full;
  }
  async list(dir) {
    const entries = await fsp.readdir(this.p(dir), { withFileTypes: true });
    return entries.map(e => ({ name: e.name, isFile: e.isFile() }));
  }
  async read(file) { return fsp.readFile(this.p(file), 'utf8'); }
  async write(file, content) {
    await fsp.mkdir(path.dirname(this.p(file)), { recursive: true });
    await fsp.writeFile(this.p(file), content, Buffer.isBuffer(content) ? undefined : 'utf8');
  }
  // Same machine: hand the file to the OS, nothing goes through our heap
  async copyFrom(local, rel) {
    const dest = this.p(rel); // also guards against path escapes
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.copyFile(local, dest);
  }
  async power(signal) {
    if (!this.restartCmd) { console.log(`[local] power "${signal}" requested (set LOCAL_RESTART_CMD to act on it)`); return; }
    await new Promise((resolve, reject) => {
      execFile('/bin/sh', ['-c', this.restartCmd], { env: { ...process.env, AC_SIGNAL: signal } },
        (err, stdout, stderr) => err ? reject(new Error(stderr || err.message)) : resolve(stdout));
    });
  }
  async resources() { return { state: 'unknown' }; }
  async status() { return 'unknown'; }
  async startupVariables() { return []; }
  async setStartupVariable() { /* nothing to do locally */ }
}

function createBackend(env) {
  if (env.PELICAN_URL) {
    return new PelicanBackend({
      url: env.PELICAN_URL, apiKey: env.PELICAN_API_KEY, serverId: env.PELICAN_SERVER_ID, root: env.SERVER_ROOT || '/',
    });
  }
  if (!env.LOCAL_SERVER_DIR) throw new Error('Set PELICAN_URL, PELICAN_API_KEY and PELICAN_SERVER_ID (Startup tab), or LOCAL_SERVER_DIR for local mode.');
  return new LocalBackend({ dir: env.LOCAL_SERVER_DIR, restartCmd: env.LOCAL_RESTART_CMD });
}

module.exports = { createBackend, PelicanBackend, LocalBackend };
