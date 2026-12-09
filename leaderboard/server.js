'use strict';
// AC Leaderboard: receives lap times from the Assetto Corsa server's UDP plugin
// interface and serves a public leaderboard per track and layout.
// HTTP (TCP) and the plugin listener (UDP) share one port number by default,
// so a single Pelican allocation is enough. Zero dependencies, Node 18+.

const http = require('http');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const acsp = require('./lib/acsp');
const { Laps } = require('./lib/laps');
const { PelicanConsole, parseLine } = require('./lib/console');

const env = process.env;
const PORT = Number(env.PORT || env.SERVER_PORT || 8090);
const UDP_PORT = Number(env.UDP_PORT || PORT);
const DATA_DIR = env.DATA_DIR || path.join(process.cwd(), 'data');
const SITE_NAME = env.SITE_NAME || 'Assetto Corsa';
const ADMIN_PASSWORD = (env.ADMIN_PASSWORD || '').trim();
const VERSION = env.APP_VERSION || 'dev';
// where the AC server listens for plugin requests (its UDP_PLUGIN_LOCAL_PORT), e.g. 86.221.219.158:9700
const AC_PLUGIN = (env.AC_PLUGIN_ADDRESS || '').trim();
const MIN_LAP_MS = Number(env.MIN_LAP_SECONDS || 20) * 1000;

const log = (...a) => console.log(new Date().toISOString(), ...a);
const laps = new Laps(DATA_DIR, { minMs: MIN_LAP_MS });
const statePath = path.join(DATA_DIR, 'live.json');

// ---------------- live state (what's running, who's connected) ----------------
let live = { track: null, layout: '', session: null, serverName: null, updatedAt: null };
try { live = { ...live, ...JSON.parse(fs.readFileSync(statePath, 'utf8')) }; } catch { /* first run */ }
const cars = new Map(); // carId -> { name, guid, car, skin, at }
let lastPacketAt = null, packets = 0, protocolVersion = null;
function saveLive() { try { fs.writeFileSync(statePath, JSON.stringify(live)); } catch (e) { log('Cannot save live state:', e.message); } }

// ---------------- UDP plugin listener ----------------
const udp = dgram.createSocket('udp4');
let acTarget = null;
if (AC_PLUGIN) { const m = AC_PLUGIN.match(/^(.+):(\d+)$/); if (m) acTarget = { host: m[1], port: Number(m[2]) }; else log('AC_PLUGIN_ADDRESS must look like ip:port'); }
const sendToAc = buf => { if (acTarget) udp.send(buf, acTarget.port, acTarget.host, err => err && log('Plugin request failed:', err.message)); };

const pendingLaps = new Map(); // carId -> [lap...] waiting for CAR_INFO
const recentRecorded = []; // {ms, name, at}: the same lap can arrive from UDP and from the console
function recordLap(carId, ms, cuts, who) {
  if (!live.track) { log(`Lap ignored (track unknown yet): ${who.name || 'car ' + carId} ${ms} ms`); return; }
  const now = Date.now();
  while (recentRecorded.length && now - recentRecorded[0].at > 30000) recentRecorded.shift();
  if (recentRecorded.some(r => r.ms === ms && (r.name === who.name || !r.name || !who.name))) return;
  recentRecorded.push({ ms, name: who.name, at: now });
  const lap = laps.add({ track: live.track, layout: live.layout, driver: who.name, guid: who.guid, car: who.car, ms, cuts, session: live.session, unknown: !!who.unknown });
  log(`Lap ${fmt(ms)} by ${lap.driver} (${lap.car}) on ${lap.track}${lap.layout ? '/' + lap.layout : ''}` +
    (lap.valid ? '' : lap.unknown ? ' [driver unknown, not ranked]' : cuts ? ` [${cuts} cut${cuts > 1 ? 's' : ''}, not ranked]` : ' [too short, not ranked]') +
    (lap.record ? ' NEW RECORD' : lap.pb ? ' personal best' : ''));
}

udp.on('message', (buf, from) => {
  if (!packets) log(`Receiving AC server data from ${from.address}:${from.port} (first message id ${buf[0]})`);
  lastPacketAt = Date.now(); packets++;
  let m;
  try { m = acsp.parse(buf); } catch (e) { log('Bad plugin packet:', e.message, 'id', buf[0]); return; }
  switch (m.type) {
    case 'version': protocolVersion = m.version; log('AC server plugin protocol version', m.version); break;
    case 'new_session': case 'session_info': {
      const track = acsp.cleanTrack(m.track);
      const changed = track !== live.track || m.layout !== live.layout;
      live = { track, layout: m.layout || '', session: m.sessionType, serverName: m.serverName, updatedAt: Date.now() };
      saveLive();
      if (changed || m.type === 'new_session') log(`Session: ${m.sessionType} on ${track}${m.layout ? '/' + m.layout : ''} (${m.serverName})`);
      if (m.type === 'new_session') cars.clear();
      break;
    }
    case 'new_connection':
      cars.set(m.carId, { name: m.name, guid: m.guid, car: m.car, skin: m.skin, at: Date.now() });
      log(`${m.name} joined in ${m.car} (car ${m.carId})`);
      break;
    case 'connection_closed': cars.delete(m.carId); log(`${m.name} left`); break;
    case 'car_info': {
      if (m.connected) cars.set(m.carId, { name: m.name, guid: m.guid, car: m.car, skin: m.skin, at: Date.now() });
      const waiting = pendingLaps.get(m.carId);
      if (waiting) { pendingLaps.delete(m.carId); for (const w of waiting) { clearTimeout(w.timer); recordLap(m.carId, w.ms, w.cuts, { name: m.name, guid: m.guid, car: m.car }); } }
      break;
    }
    case 'lap_completed': {
      const who = cars.get(m.carId);
      if (who) { recordLap(m.carId, m.ms, m.cuts, who); break; }
      // driver joined before we started listening: ask the server who it is, then record
      const entry = { ms: m.ms, cuts: m.cuts };
      entry.timer = setTimeout(() => {
        const list = pendingLaps.get(m.carId) || []; const i = list.indexOf(entry);
        if (i >= 0) { list.splice(i, 1); recordLap(m.carId, m.ms, m.cuts, { name: `Car #${m.carId}`, guid: '', car: 'unknown', unknown: true }); }
      }, 4000);
      pendingLaps.set(m.carId, [...(pendingLaps.get(m.carId) || []), entry]);
      sendToAc(acsp.getCarInfo(m.carId));
      break;
    }
    case 'error': log('AC server plugin error:', m.message); break;
    default: break;
  }
});
udp.on('error', e => log('UDP error:', e.message));
udp.bind(UDP_PORT, () => {
  log(`Listening for AC server lap data on UDP ${UDP_PORT}. Set the AC server's UDP_PLUGIN_ADDRESS to <this server's ip>:${UDP_PORT}`);
  setTimeout(() => { if (!packets) log('Nothing received from the AC server yet: check its UDP_PLUGIN_ADDRESS, then restart it (a new session start is sent on every start).'); }, 120000);
  if (acTarget) { sendToAc(acsp.getSessionInfo(-1)); for (let i = 0; i < 64; i++) sendToAc(acsp.getCarInfo(i)); }
});

// ---------------- AC server console through Pelican (no plugin needed) ----------------
const PANEL = (env.PELICAN_URL || '').trim(), PKEY = (env.PELICAN_API_KEY || '').trim().replace(/^["']|["']$/g, ''), PSERVER = (env.PELICAN_SERVER_ID || '').trim();
let ac = null;
const drivers = new Map(); // name -> { guid, car }
async function readTrackFromConfig(reason) {
  try {
    const ini = await ac.readFile('/cfg/server_cfg.ini');
    const get = k => { const m = ini.match(new RegExp('^[ \\t]*' + k + '[ \\t]*=[ \\t]*([^\\r\\n]*?)[ \\t]*$', 'mi')); return m ? m[1] : ''; };
    const track = acsp.cleanTrack(get('TRACK')), layout = get('CONFIG_TRACK');
    if (!track) return;
    const changed = track !== live.track || layout !== live.layout;
    live = { ...live, track, layout, serverName: get('NAME') || live.serverName, updatedAt: Date.now(), source: 'console' };
    saveLive();
    if (changed) log(`Track: ${track}${layout ? '/' + layout : ''} (${reason})`);
  } catch (e) { log('Could not read the AC server config:', e.message); }
}
if (PANEL && PKEY && PSERVER) {
  ac = new PelicanConsole({ panelUrl: PANEL, apiKey: PKEY, serverId: PSERVER, log });
  ac.on('connected', () => readTrackFromConfig('read at connect'));
  ac.on('line', line => {
    const e = parseLine(line); if (!e) return;
    if (e.type === 'start') { drivers.clear(); setTimeout(() => readTrackFromConfig('server started'), 1500); }
    else if (e.type === 'session') { live.session = e.session; saveLive(); }
    else if (e.type === 'attempt') drivers.set(e.name, { guid: e.guid, car: e.car });
    else if (e.type === 'connected') {
      const d = drivers.get(e.name) || {};
      drivers.set(e.name, { guid: e.guid, car: d.car || e.carSkin.replace(/-[^-]*$/, '') });
    } else if (e.type === 'lap') {
      const d = drivers.get(e.name) || {};
      recordLap(null, e.ms, e.cuts, { name: e.name, guid: d.guid || '', car: d.car || 'unknown' });
    }
  });
  ac.start();
} else log('PELICAN_URL / PELICAN_API_KEY / PELICAN_SERVER_ID not set: reading laps from the UDP plugin only');

// ---------------- helpers ----------------
function fmt(ms) { const m = Math.floor(ms / 60000), s = ((ms % 60000) / 1000).toFixed(3); return (m ? m + ':' + s.padStart(6, '0') : s); }
// Pages are self-contained; everything is served from this origin
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
function send(res, code, data, headers = {}) {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  res.writeHead(code, { 'Content-Type': typeof data === 'string' ? 'text/plain; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers });
  res.end(body);
}
function cookies(req) { const o = {}; for (const p of (req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } return o; }
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 1e5) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}
const TRUST_PROXY = env.TRUST_PROXY === '1' || env.TRUST_PROXY === 'true';
const clientIp = req => (TRUST_PROXY && req.headers['x-forwarded-for']) ? req.headers['x-forwarded-for'].split(',')[0].trim() : (req.socket.remoteAddress || '');
const sessions = new Map();
const loginAttempts = new Map();
const isAdmin = req => { const t = cookies(req).acl_admin; const e = t && sessions.get(t); return !!e && e > Date.now(); };
const publicLap = l => ({ id: l.id, at: l.at, track: l.track, layout: l.layout, driver: l.driver, car: l.car, ms: l.ms, cuts: l.cuts, valid: l.valid, unknown: !!l.unknown, record: !!l.record, pb: !!l.pb, session: l.session });

// ---------------- HTTP ----------------
const PUBLIC = path.join(__dirname, 'public');
const SRTBW = fs.existsSync(path.join(PUBLIC, 'srtbw')) ? path.join(PUBLIC, 'srtbw') : path.join(__dirname, '..', 'public', 'srtbw');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
function serveStatic(res, p) {
  let file = p === '/' ? path.join(PUBLIC, 'index.html') : p.startsWith('/srtbw/') ? path.join(SRTBW, p.slice(7)) : path.join(PUBLIC, p.slice(1));
  const root = p.startsWith('/srtbw/') ? SRTBW : PUBLIC;
  if (!path.resolve(file).startsWith(root)) return send(res, 404, 'Not found');
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', ...SECURITY_HEADERS, 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

http.createServer(async (req, res) => {
  try {
    let url; try { url = new URL(req.url.replace(/^\/+/, '/'), 'http://x'); } catch { return send(res, 400, 'Bad request'); }
    const p = url.pathname, m = req.method;
    if (/(^|\/)\.|%2e|%2f|%5c|\\/i.test(p)) return send(res, 404, 'Not found');
    if (!p.startsWith('/api/')) return serveStatic(res, p);

    if (p === '/api/status') {
      return send(res, 200, {
        siteName: SITE_NAME, version: VERSION, live,
        connected: [...cars.entries()].map(([id, c]) => ({ carId: id, name: c.name, car: c.car })),
        receiving: (ac && ac.connected) || (lastPacketAt ? Date.now() - lastPacketAt < 5 * 60000 : false), lastPacketAt, packets, protocolVersion,
        console: ac ? { connected: ac.connected, lines: ac.lines, lastLineAt: ac.lastLineAt, error: ac.lastError } : null,
        udpPort: UDP_PORT, minLapSeconds: MIN_LAP_MS / 1000, admin: isAdmin(req), adminEnabled: !!ADMIN_PASSWORD,
      });
    }
    if (p === '/api/tracks') return send(res, 200, laps.tracks().map(t => ({ ...t, record: t.record && publicLap(t.record) })));
    if (p === '/api/board') {
      const rows = laps.board(url.searchParams.get('track') || '', url.searchParams.get('layout') || '', url.searchParams.get('car') || null);
      return send(res, 200, rows.map(r => ({ ...publicLap(r), rank: r.rank, gap: r.gap, laps: r.laps })));
    }
    if (p === '/api/recent') return send(res, 200, laps.recent(Math.min(100, Number(url.searchParams.get('limit')) || 30)).map(publicLap));

    // ----- admin: remove a bad lap -----
    if (p === '/api/admin/login' && m === 'POST') {
      if (!ADMIN_PASSWORD) return send(res, 403, { error: 'No admin password is set' });
      const ip = clientIp(req), rec = loginAttempts.get(ip) || { n: 0, at: Date.now() };
      if (Date.now() - rec.at > 15 * 60000) { rec.n = 0; rec.at = Date.now(); }
      if (rec.n >= 10) return send(res, 429, { error: 'Too many attempts, wait 15 minutes' });
      const { password } = await readJson(req);
      const a = crypto.createHash('sha256').update(String(password || '')).digest(), b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
      await new Promise(r => setTimeout(r, 400));
      if (!crypto.timingSafeEqual(a, b)) { rec.n++; loginAttempts.set(ip, rec); return send(res, 401, { error: 'Wrong password' }); }
      loginAttempts.delete(ip);
      const t = crypto.randomBytes(24).toString('hex'); sessions.set(t, Date.now() + 8 * 3600e3);
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      return send(res, 200, { ok: true }, { 'Set-Cookie': `acl_admin=${t}; Path=/; Max-Age=28800; SameSite=Strict; HttpOnly${secure}` });
    }
    if (p === '/api/admin/logout' && m === 'POST') { sessions.delete(cookies(req).acl_admin); return send(res, 200, { ok: true }, { 'Set-Cookie': 'acl_admin=; Path=/; Max-Age=0' }); }
    const mm = p.match(/^\/api\/admin\/laps\/([a-f0-9]+)$/);
    if (mm && m === 'DELETE') {
      if (!isAdmin(req) || req.headers['x-requested-with'] !== 'acl') return send(res, 401, { error: 'Not signed in' });
      const lap = laps.laps.get(mm[1]);
      if (!laps.remove(mm[1])) return send(res, 404, { error: 'Lap not found' });
      log(`Admin removed lap ${fmt(lap.ms)} by ${lap.driver} on ${lap.track}`);
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'Not found' });
  } catch (e) { log('Error', req.method, req.url, e.message); if (!res.headersSent) send(res, 500, { error: e.message }); }
}).listen(PORT, () => log(`AC Leaderboard ${VERSION} listening on port ${PORT} (${laps.laps.size} laps stored)`));
