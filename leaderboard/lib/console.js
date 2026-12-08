'use strict';
// Reads the AC server's live console through Pelican (Client API websocket) and turns
// AssettoServer's log lines into events. Works without the UDP plugin interface.
//
//   "NAME (STEAMID - ip:port) is attempting to connect (car_model)"
//   "NAME (STEAMID, CARID (car_model-skin)) has connected"
//   "Lap completed by NAME, N cuts, laptime MS"
//   "AssettoServer x.y.z" / "Starting server" / "Next session: Practice"

const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const strip = s => String(s).replace(ANSI, '').replace(/\r/g, '');

// ---------- minimal websocket client (Node has no client with custom headers) ----------
function wsConnect(url, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const key = crypto.randomBytes(16).toString('base64');
    const lib = u.protocol === 'wss:' ? https : http;
    const req = lib.request({
      host: u.hostname, port: u.port || (u.protocol === 'wss:' ? 443 : 80), path: u.pathname + u.search, method: 'GET',
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key, ...headers },
      timeout: 15000,
    });
    req.on('upgrade', (res, socket) => {
      const ee = new EventEmitter();
      let buf = Buffer.alloc(0), frag = [];
      const sendFrame = (op, payload) => {
        const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '');
        const mask = crypto.randomBytes(4);
        let head;
        if (data.length < 126) head = Buffer.from([0x80 | op, 0x80 | data.length]);
        else if (data.length < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | op; head[1] = 0x80 | 126; head.writeUInt16BE(data.length, 2); }
        else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(data.length), 2); }
        const masked = Buffer.alloc(data.length);
        for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i & 3];
        socket.write(Buffer.concat([head, mask, masked]));
      };
      socket.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        for (;;) {
          if (buf.length < 2) return;
          const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80;
          let len = buf[1] & 0x7f, off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
          const mk = masked ? buf.slice(off, off + 4) : null; if (masked) off += 4;
          if (buf.length < off + len) return;
          let payload = buf.slice(off, off + len);
          if (mk) { payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= mk[i & 3]; }
          buf = buf.slice(off + len);
          if (op === 0x8) { socket.end(); return; }
          if (op === 0x9) { sendFrame(0xA, payload); continue; }
          if (op === 0xA) continue;
          frag.push(payload);
          if (fin) { ee.emit('message', Buffer.concat(frag).toString('utf8')); frag = []; }
        }
      });
      socket.on('close', () => ee.emit('close'));
      socket.on('error', e => ee.emit('error', e));
      ee.send = s => sendFrame(0x1, s);
      ee.close = () => { try { sendFrame(0x8, Buffer.alloc(0)); socket.end(); } catch { /* already closed */ } };
      resolve(ee);
    });
    req.on('response', res => reject(new Error(`websocket refused: HTTP ${res.statusCode}`)));
    req.on('timeout', () => req.destroy(new Error('websocket timeout')));
    req.on('error', reject);
    req.end();
  });
}

// ---------- Pelican console reader ----------
class PelicanConsole extends EventEmitter {
  constructor({ panelUrl, apiKey, serverId, log = console.log }) {
    super();
    this.panel = panelUrl.replace(/\/+$/, ''); this.key = apiKey.trim(); this.id = serverId.trim(); this.log = log;
    this.connected = false; this.lastLineAt = null; this.lines = 0; this.lastError = null;
    this.ws = null; this.retry = 0; this.stopped = false;
  }
  async api(path) {
    const r = await fetch(`${this.panel}/api/client/servers/${encodeURIComponent(this.id)}${path}`, {
      headers: { Authorization: 'Bearer ' + this.key, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`Pelican API ${path} -> ${r.status}`);
    return path.startsWith('/files/contents') ? r.text() : r.json();
  }
  readFile(file) { return this.api('/files/contents?file=' + encodeURIComponent(file)); }
  async start() {
    while (!this.stopped) {
      try {
        const { data } = await this.api('/websocket');
        const ws = await wsConnect(data.socket, { Origin: this.panel });
        this.ws = ws;
        ws.send(JSON.stringify({ event: 'auth', args: [data.token] }));
        await new Promise(resolve => {
          ws.on('message', async raw => {
            let m; try { m = JSON.parse(raw); } catch { return; }
            if (m.event === 'auth success') { this.connected = true; this.retry = 0; this.lastError = null; this.log('Reading the AC server console through Pelican'); this.emit('connected'); }
            else if (m.event === 'console output') for (const line of String(m.args[0]).split('\n')) { const l = strip(line); if (l.trim()) { this.lines++; this.lastLineAt = Date.now(); this.emit('line', l); } }
            else if (m.event === 'status') this.emit('status', m.args[0]);
            else if (m.event === 'token expiring' || m.event === 'token expired') {
              try { const t = await this.api('/websocket'); ws.send(JSON.stringify({ event: 'auth', args: [t.data.token] })); } catch (e) { this.log('Console token refresh failed:', e.message); }
            } else if (m.event === 'jwt error' || m.event === 'daemon error') { this.lastError = m.args && m.args[0]; this.log('Pelican console error:', this.lastError); }
          });
          ws.on('close', resolve); ws.on('error', e => { this.lastError = e.message; resolve(); });
        });
      } catch (e) { this.lastError = e.message; this.log('Pelican console unavailable:', e.message); }
      this.connected = false;
      if (this.stopped) break;
      const wait = Math.min(60000, 2000 * 2 ** Math.min(this.retry++, 5));
      await new Promise(r => setTimeout(r, wait));
    }
  }
}

// ---------- AssettoServer log line parsing ----------
const RX = {
  attempt: /\]\s*(.+?) \((\d{17}) - [^)]*\) is attempting to connect \(([^)]+)\)/,
  connected: /\]\s*(.+?) \((\d{17}), (\d+) \((.*)\)\) has connected/,
  lap: /\]\s*Lap completed by (.+), (\d+) cuts?, laptime (\d+)\s*$/,
  start: /\]\s*(AssettoServer \d|Starting server)/,
  session: /\]\s*Next session: (\w+)/,
};
function parseLine(l) {
  let m;
  if ((m = l.match(RX.lap))) return { type: 'lap', name: m[1], cuts: Number(m[2]), ms: Number(m[3]) };
  if ((m = l.match(RX.attempt))) return { type: 'attempt', name: m[1], guid: m[2], car: m[3] };
  if ((m = l.match(RX.connected))) return { type: 'connected', name: m[1], guid: m[2], carId: Number(m[3]), carSkin: m[4] };
  if ((m = l.match(RX.session))) return { type: 'session', session: m[1].toLowerCase() };
  if (RX.start.test(l)) return { type: 'start' };
  return null;
}

module.exports = { PelicanConsole, parseLine, wsConnect };
