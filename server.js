'use strict';
// AC Server admin panel for AssettoServer (AI traffic / Shutoko) on Pelican.
// Zero dependencies, Node 18+.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

loadDotEnv(path.join(process.cwd(), '.env'));
loadDotEnv(path.join(__dirname, '.env'));
const env = process.env;

const { createBackend } = require('./lib/backends');
const { Store } = require('./lib/store');
const { scanContent, carSkins } = require('./lib/content');
const ac = require('./lib/acconfig');
const { Importer } = require('./lib/importer');
const { s3FromEnv } = require('./lib/s3');
const rules = require('./lib/rules');

const PORT = Number(env.PORT || env.SERVER_PORT || 8080); // SERVER_PORT is set by Pelican/Wings
const ADMIN_PASSWORD = env.ADMIN_PASSWORD || '';
const TRUST_PROXY = env.TRUST_PROXY === '1' || env.TRUST_PROXY === 'true';
const AC_HTTP_URL = (env.AC_HTTP_URL || '').replace(/\/+$/, '');
const PUBLIC_IP = env.PUBLIC_SERVER_IP || '';
const PUBLIC_HTTP_PORT = env.PUBLIC_HTTP_PORT || '8081';
const SITE_NAME = env.SITE_NAME || 'Assetto Corsa Server';
const APP_VERSION = env.APP_VERSION || require('./package.json').version;

const sso = new (require('./lib/auth').PelicanSSO)(env);
const { newState } = require('./lib/auth');
const SECURE_COOKIE = /^https:/i.test(sso.publicUrl) ? '; Secure' : '';
if (sso.publicUrlInput && !sso.publicUrl) console.warn(`WARNING: PUBLIC_URL "${sso.publicUrlInput}" is not a valid address. Use e.g. https://ac.example.com`);
else if (sso.publicUrl && sso.publicUrl !== sso.publicUrlInput) console.log(`PUBLIC_URL normalised to ${sso.publicUrl}`);
if (sso.enabled) console.log(`Discord redirect URL (add it in the Discord developer portal): ${sso.redirectUri}`);
if (!sso.enabled && !ADMIN_PASSWORD) console.warn('WARNING: neither Discord login (DISCORD_CLIENT_ID/SECRET, PUBLIC_URL) nor ADMIN_PASSWORD is set; the admin panel is disabled.');
if (sso.enabled && !sso.pelicanCheck && !sso.allowIds.size) console.warn('WARNING: Discord login is on but PELICAN_APP_API_KEY is missing; nobody can be authorised.');

const backend = createBackend(env);
const store = new Store(env.DATA_DIR || path.join(__dirname, 'data'));
// mod uploads are kept next to the data folder until installed (needs disk space for big archives)
let publisher = null, publisherError = null;
try { publisher = s3FromEnv(env); } catch (e) { publisherError = e.message; }
const importer = new Importer({ dir: path.join(env.DATA_DIR || path.join(__dirname, 'data'), 'uploads'), backend, maxMb: Number(env.MAX_UPLOAD_MB || 4096), log: (...a) => log(...a), publisher });
const S = () => store.state;

// ---------------- helpers ----------------
function loadDotEnv(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env */ }
}
const log = (...a) => console.log(new Date().toISOString(), ...a);
// Pages are self-contained; Discord avatars come from https, everything else is same-origin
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
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 1e6) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}
function cookies(req) {
  const out = {};
  for (const p of (req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }
  return out;
}
function clientIp(req) {
  if (TRUST_PROXY && req.headers['x-forwarded-for']) return req.headers['x-forwarded-for'].split(',')[0].trim();
  return req.socket.remoteAddress || '';
}
const hashIp = ip => crypto.createHash('sha256').update('acwebui:' + ip).digest('hex').slice(0, 16);

// ---------------- admin sessions ----------------
// token -> { exp, user: {name, avatar, discordId, role, pelicanUser, method}, checkedAt }
const sessions = new Map();
const RECHECK_MS = Number(env.ADMIN_RECHECK_MINUTES || 10) * 60000;
function createSession(user) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { exp: Date.now() + 12 * 3600e3, user, checkedAt: Date.now() });
  return token;
}
const sessionCookie = token => `acw_admin=${token}; Path=/; Max-Age=43200; SameSite=Lax; HttpOnly${SECURE_COOKIE}`;
async function getAdmin(req) {
  const t = cookies(req).acw_admin; const s = t && sessions.get(t);
  if (!s) return null;
  if (s.exp < Date.now()) { sessions.delete(t); return null; }
  // Pelican stays the source of truth: re-check access regularly
  if (s.user.method === 'discord' && Date.now() - s.checkedAt > RECHECK_MS) {
    try {
      const r = await sso.authorize(s.user);
      if (!r.ok) { sessions.delete(t); log(`Access revoked for ${s.user.name}: ${r.reason}`); return null; }
      s.user.role = r.role; s.checkedAt = Date.now();
    } catch (e) { log('Access re-check failed (keeping session):', e.message); }
  }
  return s.user;
}
const loginAttempts = new Map();
function checkPassword(pw) {
  const a = crypto.createHash('sha256').update(String(pw)).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return ADMIN_PASSWORD && crypto.timingSafeEqual(a, b);
}
function audit(user, action) {
  const st = S();
  st.audit = [{ at: Date.now(), who: user ? `${user.name}${user.pelicanUser ? ' (' + user.pelicanUser.username + ')' : ''}` : 'system', action }, ...(st.audit || [])].slice(0, 200);
  store.save();
  log(`[audit] ${st.audit[0].who}: ${action}`);
}

// ---------------- live server info ----------------
let liveCache = { at: 0, data: null };
async function liveInfo() {
  if (Date.now() - liveCache.at < 10000) return liveCache.data;
  let data = { online: null };
  if (AC_HTTP_URL) {
    try {
      const r = await fetch(AC_HTTP_URL + '/INFO', { signal: AbortSignal.timeout(3000) });
      const j = await r.json();
      data = { online: true, name: j.name, clients: j.clients, maxClients: j.maxclients, track: j.track };
    } catch { data = { online: false }; }
  }
  try { Object.assign(data, await backend.resources()); } catch { data.state = 'unknown'; }
  liveCache = { at: Date.now(), data };
  return data;
}

let applying = false;

// Some AC eggs rewrite server_cfg.ini from startup variables on every start.
// Keep the ones we manage in sync so the egg doesn't undo the scenario.
const MANAGED_VARS = { MAX_CLIENTS: after => after.summary.playerSlots + after.summary.aiSlots };
async function syncStartupVariables(after) {
  let vars = [];
  try { vars = await backend.startupVariables(); } catch (e) { log('Could not read startup variables:', e.message); return; }
  for (const [envName, valueOf] of Object.entries(MANAGED_VARS)) {
    const v = vars.find(x => x.env === envName);
    if (!v) continue;
    const want = String(valueOf(after));
    if (String(v.value) === want) continue;
    try { await backend.setStartupVariable(envName, want); log(`Startup variable ${envName}: ${v.value} -> ${want}`); }
    catch (e) { throw new Error(`The AC egg's ${envName} startup variable is ${v.value}, and it could not be changed to ${want} (${e.message}). Make it editable in the egg, or set it by hand.`); }
  }
}

// ---------------- Content Manager downloads (cfg/cm_content/content.json) ----------------
// Links of the cars and tracks published to the bucket are kept in the state and
// written to content.json. It holds one "track" entry, for the track the server runs,
// so it is rewritten on every apply. Entries written by hand are left alone.
const CM_FILE = 'cfg/cm_content/content.json';
const trackIdOf = v => String(v || '').replace(/^csp\/\d+\/\.\.\//, '').split('/').pop();
async function writeCmContent(trackId, prevTrackId) {
  const st = S();
  const links = st.cmLinks || { cars: {}, tracks: {} };
  if (!Object.keys(links.cars).length && !Object.keys(links.tracks).length) return null;
  if (trackId === undefined) {
    try { trackId = trackIdOf(ac.iniGet(ac.parseIni(await backend.read('cfg/server_cfg.ini')), 'SERVER', 'TRACK')); } catch { trackId = null; }
  }
  let cur = {};
  const raw = await backend.read(CM_FILE).catch(() => '');
  if (raw && raw.trim()) {
    try { cur = JSON.parse(raw.replace(/^\uFEFF/, '')); }
    catch { await backend.write('cfg/webui-backup/content.json', raw); log(`${CM_FILE} was not valid JSON: saved a copy to cfg/webui-backup and started a new one`); cur = {}; }
  }
  const entry = (old, l) => { const e = { ...(old && old.skins ? { skins: old.skins } : {}), url: l.url }; if (l.version) e.version = l.version; return e; };
  cur.cars = cur.cars || {};
  for (const [id, l] of Object.entries(links.cars)) cur.cars[id] = entry(cur.cars[id], l);
  const t = trackId && links.tracks[trackId];
  // a hand-written track link for the track we're leaving: keep it for when that track comes back
  if (t && cur.track && cur.track.url && cur.track.url !== st.cmTrackUrl && prevTrackId && prevTrackId !== trackId && !links.tracks[prevTrackId]) {
    links.tracks[prevTrackId] = { url: cur.track.url, version: cur.track.version || null, manual: true, at: Date.now() };
    st.cmLinks = links;
  }
  if (t) cur.track = entry(t.manual ? null : cur.track, t);
  else if (cur.track && st.cmTrackUrl && cur.track.url === st.cmTrackUrl) delete cur.track; // ours, for another track
  st.cmTrackUrl = t ? t.url : null; store.save();
  await backend.write(CM_FILE, JSON.stringify(cur, null, 2) + '\n');
  return { track: t ? trackId : null, cars: Object.keys(links.cars).length };
}

// ---------------- apply ----------------
async function readCfg() {
  const read = f => backend.read(f).catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
  const [serverCfg, extraCfg, entryList] = await Promise.all([read('cfg/server_cfg.ini'), read('cfg/extra_cfg.yml'), read('cfg/entry_list.ini')]);
  // optional: Pelican answers 500 for a missing file, so any error means "not there"
  const trackParams = await backend.read('cfg/data_track_params.ini').catch(() => '');
  return { serverCfg, extraCfg, entryList, trackParams };
}
async function render(sc) {
  const files = await readCfg();
  const models = [...new Set([...(sc.playerCars || []), ...(sc.trafficCars || [])].map(c => c.model))];
  let skins = {};
  try { skins = await carSkins(backend, models); } catch { /* skins optional */ }
  return { before: files, after: ac.renderScenario(sc, files, { skins, defaultCspVersion: S().settings.defaultCspVersion,
    udpPluginAddress: (env.LEADERBOARD_UDP_ADDRESS || '').trim(), udpPluginLocalPort: (env.AC_PLUGIN_LOCAL_PORT || '').trim() }) };
}
async function applyScenario(id, by) {
  if (applying) throw new Error('Another apply is in progress');
  const sc = S().scenarios.find(s => s.id === id);
  if (!sc) throw new Error('Scenario not found');
  const v = ac.validateScenario(sc, S().content);
  if (v.errors.length) throw new Error('Scenario is not ready: ' + v.errors.join('; '));
  applying = true;
  try {
    const { before, after } = await render(sc);
    // one-level backup of the previous files
    await backend.write('cfg/webui-backup/server_cfg.ini', before.serverCfg);
    await backend.write('cfg/webui-backup/extra_cfg.yml', before.extraCfg);
    await backend.write('cfg/webui-backup/entry_list.ini', before.entryList);
    await backend.write('cfg/server_cfg.ini', after.serverCfg);
    await backend.write('cfg/extra_cfg.yml', after.extraCfg);
    await backend.write('cfg/entry_list.ini', after.entryList);
    if (after.trackParams) {
      await backend.write('cfg/webui-backup/data_track_params.ini', before.trackParams);
      await backend.write('cfg/data_track_params.ini', after.trackParams);
    }
    await syncStartupVariables(after);
    try { await writeCmContent(sc.track, trackIdOf(ac.iniGet(ac.parseIni(before.serverCfg), 'SERVER', 'TRACK'))); } catch (e) { log('Writing content.json failed:', e.message); }
    await backend.power('restart');
    const st = S();
    st.currentScenarioId = id;
    st.lastApply = { at: Date.now(), scenarioId: id, by };
    st.history.unshift({ at: Date.now(), by, scenarioId: id, name: sc.name }); st.history = st.history.slice(0, 100);
    store.save();
    liveCache.at = 0;
    log(`Applied scenario "${sc.name}" (${by})`);
    return after.summary;
  } finally { applying = false; }
}

// ---------------- routing ----------------
// Count scanner probes instead of logging each one
let probes = 0, probeTimer = null;
function probe(req) {
  probes++;
  if (!probeTimer) probeTimer = setTimeout(() => { log(`Blocked ${probes} scanner request(s) (e.g. ${req.url.slice(0, 60)})`); probes = 0; probeTimer = null; }, 60000);
}
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveStatic(req, res, pathname) {
  const file = pathname === '/' || pathname === '/admin' ? 'admin.html' : pathname.slice(1);
  const full = path.join(PUBLIC_DIR, path.normalize(file));
  if (!full.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden');
  fs.readFile(full, (err, buf) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', ...SECURITY_HEADERS });
    res.end(buf);
  });
}

function sanitizeScenario(b, existing = {}) {
  const num = (v, d) => (v === '' || v == null || isNaN(Number(v)) ? d : Number(v));
  const cars = list => (Array.isArray(list) ? list : []).map(c => ({ model: String(c.model || '').trim(), count: Math.max(0, Math.min(200, Math.floor(num(c.count, 0)))), skin: String(c.skin || '').replace(/[\r\n=\[\]]/g, '').slice(0, 500) })).filter(c => c.model);
  const t = b.traffic || {};
  return {
    id: existing.id || crypto.randomUUID(),
    name: String(b.name || '').slice(0, 80),
    description: String(b.description || '').slice(0, 300),
    color: /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '#7c5cff',
    track: String(b.track || '').trim(),
    trackCsp: !!b.trackCsp,
    cspVersion: /^\d*$/.test(String(b.cspVersion || '')) ? String(b.cspVersion || '') : '',
    layout: String(b.layout || '').trim(),
    time: String(b.time || '13:00'),
    timeMult: num(b.timeMult, 1),
    weatherType: num(b.weatherType, 15),
    ambientTemp: b.ambientTemp === '' || b.ambientTemp == null ? null : num(b.ambientTemp, null),
    traffic: {
      enabled: !!t.enabled,
      // empty = don't write it, AssettoServer keeps its own default / your extra_cfg value
      maxAiTargetCount: t.maxAiTargetCount === '' || t.maxAiTargetCount == null ? null : num(t.maxAiTargetCount, null),
      aiPerPlayerTargetCount: t.aiPerPlayerTargetCount === '' || t.aiPerPlayerTargetCount == null ? null : num(t.aiPerPlayerTargetCount, null),
      twoWayTraffic: !!t.twoWayTraffic,
      density: t.density === '' || t.density == null ? null : num(t.density, null),
    },
    playerCars: cars(b.playerCars),
    trafficCars: cars(b.trafficCars),
    extraOverrides: String(b.extraOverrides || '').slice(0, 4000),
    rules: b.rules !== undefined ? rules.sanitizeRules(b.rules) : (existing.rules || {}),
  };
}

async function route(req, res) {
  // Reject malformed or path-traversal requests (internet scanners probe for .env, ../ etc.)
  let url;
  try { url = new URL(req.url.replace(/^\/+/, '/'), 'http://x'); } catch { return send(res, 400, 'Bad request'); }
  const p = url.pathname;
  if (/(^|\/)\.|%2e|%2f|%5c|\\/i.test(p)) { probe(req); return send(res, 404, 'Not found'); }
  const m = req.method;

  // ----- Discord login (same provider as Pelican) -----
  if (p === '/auth/discord' && m === 'GET') {
    if (!sso.enabled) return send(res, 400, 'Discord login is not configured');
    const state = newState();
    res.writeHead(302, { Location: sso.authorizeUrl(state), 'Set-Cookie': `acw_oauth=${state}; Path=/auth; Max-Age=600; SameSite=Lax; HttpOnly${SECURE_COOKIE}` });
    return res.end();
  }
  if (p === '/auth/discord/callback' && m === 'GET') {
    const fail = msg => { res.writeHead(302, { Location: '/?error=' + encodeURIComponent(msg), 'Set-Cookie': `acw_oauth=; Path=/auth; Max-Age=0` }); res.end(); };
    if (!sso.enabled) return fail('Discord login is not configured');
    if (url.searchParams.get('error')) return fail('Discord login was cancelled');
    const state = url.searchParams.get('state'), code = url.searchParams.get('code');
    if (!state || !code || state !== cookies(req).acw_oauth) return fail('Login expired, please try again');
    try {
      const d = await sso.discordUser(code);
      const r = await sso.authorize(d);
      if (!r.ok) { log(`Denied ${d.name} (${d.discordId}): ${r.reason}`); return fail(r.reason); }
      const user = { ...d, email: undefined, role: r.role, pelicanUser: r.pelicanUser, method: 'discord' };
      user.email = d.email; // kept server-side only, used for re-checks
      const token = createSession(user);
      audit(user, `logged in (${r.role})`);
      res.writeHead(302, { Location: '/', 'Set-Cookie': [sessionCookie(token), 'acw_oauth=; Path=/auth; Max-Age=0'] });
      return res.end();
    } catch (e) { log('Discord login error:', e.message); return fail('Login failed: ' + e.message); }
  }

  if (!p.startsWith('/api/')) return serveStatic(req, res, p);

  // ----- admin auth -----
  if (p === '/api/admin/login' && m === 'POST') {
    const ip = clientIp(req); const a = loginAttempts.get(ip) || { n: 0, at: Date.now() };
    if (Date.now() - a.at > 15 * 60000) { a.n = 0; a.at = Date.now(); }
    if (a.n >= 10) return send(res, 429, { error: 'Too many attempts, wait 15 minutes' });
    if (!ADMIN_PASSWORD) return send(res, 403, { error: 'Password login is disabled. Use Discord.' });
    const { password } = await readBody(req);
    if (!checkPassword(password || '')) { a.n++; loginAttempts.set(ip, a); return send(res, 401, { error: 'Wrong password' }); }
    loginAttempts.delete(ip);
    const user = { name: 'Local admin', role: 'password', method: 'password' };
    const token = createSession(user); audit(user, 'logged in with the fallback password');
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token) });
  }
  if (p === '/api/admin/logout' && m === 'POST') {
    sessions.delete(cookies(req).acw_admin);
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'acw_admin=; Path=/; Max-Age=0' });
  }
  if (p === '/api/auth/methods' && m === 'GET') {
    return send(res, 200, { discord: sso.enabled, password: !!ADMIN_PASSWORD });
  }
  let admin = null;
  if (p.startsWith('/api/admin/')) {
    admin = await getAdmin(req);
    if (!admin) return send(res, 401, { error: 'Not logged in' });
    // CSRF guard: state-changing requests must come from our own page
    if (m !== 'GET' && req.headers['x-requested-with'] !== 'acw') return send(res, 403, { error: 'Bad request origin' });
  }

  // ----- admin -----
  const st = S();
  if (p === '/api/admin/overview' && m === 'GET') {
    return send(res, 200, {
      backend: backend.kind, settings: st.settings, scenarios: st.scenarios.map(s => ({ ...s, validation: ac.validateScenario(s, st.content) })),
      currentScenarioId: st.currentScenarioId, lastApply: st.lastApply, history: st.history,
      content: st.content, cmLinks: st.cmLinks, clientPacks: !!publisher, live: await liveInfo(), weatherTypes: ac.WEATHER_TYPES, applying,
      me: { name: admin.name, avatar: admin.avatar || null, role: admin.role, pelican: admin.pelicanUser ? admin.pelicanUser.username : null },
      audit: (st.audit || []).slice(0, 100),
      join: PUBLIC_IP ? { ip: PUBLIC_IP, httpPort: env.PUBLIC_HTTP_PORT || '8081', url: `https://acstuff.club/s/q:race/online/join?ip=${encodeURIComponent(PUBLIC_IP)}&httpPort=${encodeURIComponent(env.PUBLIC_HTTP_PORT || '8081')}` } : null,
      siteName: SITE_NAME,
      version: APP_VERSION,
      leaderboardUrl: (env.LEADERBOARD_URL || '').trim() || null,
    });
  }
  // settings list for the scenario editor, with what server_cfg.ini has now
  if (p === '/api/admin/rules' && m === 'GET') {
    let current = {};
    try { current = rules.currentRules(ac.parseIni(await backend.read('cfg/server_cfg.ini'))); } catch (e) { log('Reading server_cfg.ini for rules:', e.message); }
    return send(res, 200, { rules: rules.RULES, groups: rules.GROUPS, presets: rules.PRESETS, current });
  }
  if (p === '/api/admin/content/scan' && m === 'POST') {
    st.content = await scanContent(backend); store.save();
    return send(res, 200, st.content);
  }
  if (p === '/api/admin/scenarios' && m === 'POST') {
    const b = await readBody(req);
    const existing = b.id ? st.scenarios.find(s => s.id === b.id) : null;
    const sc = sanitizeScenario(b, existing || {});
    if (existing) st.scenarios[st.scenarios.indexOf(existing)] = sc; else st.scenarios.push(sc);
    audit(admin, `${existing ? 'edited' : 'created'} scenario "${sc.name}"`);
    store.save();
    return send(res, 200, { scenario: sc, validation: ac.validateScenario(sc, st.content) });
  }
  let mm;
  // ----- mod uploads -----
  if (p === '/api/admin/uploads' && m === 'GET') return send(res, 200, { uploads: importer.list(), maxMb: Math.round(importer.max / 1048576), clientPacks: !!publisher });
  if (p === '/api/admin/uploads' && m === 'POST') {
    const b = await readBody(req);
    return send(res, 200, importer.create({ kind: b.kind, name: b.name, size: b.size }, admin.name));
  }
  if ((mm = p.match(/^\/api\/admin\/uploads\/([\w-]+)\/chunk$/)) && m === 'PUT') {
    try { return send(res, 200, await importer.appendChunk(mm[1], url.searchParams.get('offset'), req)); }
    catch (e) { return send(res, e.status || 400, { error: e.message, expected: e.expected }); }
  }
  if ((mm = p.match(/^\/api\/admin\/uploads\/([\w-]+)\/file$/)) && m === 'PUT') {
    try { return send(res, 200, await importer.putFile(mm[1], url.searchParams.get('path'), req)); }
    catch (e) { return send(res, e.status || 400, { error: e.message }); }
  }
  if ((mm = p.match(/^\/api\/admin\/uploads\/([\w-]+)\/analyze$/)) && m === 'POST') {
    return send(res, 200, await importer.analyze(mm[1], st.content));
  }
  if ((mm = p.match(/^\/api\/admin\/uploads\/([\w-]+)\/install$/)) && m === 'POST') {
    const u = importer.get(mm[1]);
    return send(res, 200, importer.install(mm[1], async r => {
      const what = [...r.tracks.map(t => `${t.id} (${t.layouts.length} layout${t.layouts.length === 1 ? '' : 's'})`), ...r.cars.map(c => c.id)].join(', ');
      audit(admin, `installed ${u.name}: ${what}` + (r.links.length ? ` (client download${r.links.length > 1 ? 's' : ''} published)` : ''));
      if (r.links.length) {
        const s2 = S(); s2.cmLinks = s2.cmLinks || { cars: {}, tracks: {} };
        for (const l of r.links) s2.cmLinks[l.type === 'car' ? 'cars' : 'tracks'][l.id] = { url: l.url, version: l.version || null, at: Date.now() };
        store.save();
        try { r.cmContent = await writeCmContent(); } catch (e) { r.publishErrors.push('content.json: ' + e.message); }
      }
      try { S().content = await scanContent(backend); store.save(); } catch (e) { log('Rescan after install failed:', e.message); }
    }));
  }
  if ((mm = p.match(/^\/api\/admin\/uploads\/([\w-]+)$/)) && m === 'DELETE') {
    importer.discard(mm[1]); return send(res, 200, { ok: true });
  }

  if (p === '/api/admin/scenarios/import' && m === 'POST') {
    const files = await readCfg();
    if (!files.serverCfg) return send(res, 400, { error: 'cfg/server_cfg.ini not found on the server' });
    const sc = sanitizeScenario(ac.importScenario(files, 'Current server setup'));
    st.scenarios.unshift(sc); store.save();
    return send(res, 200, { scenario: sc, validation: ac.validateScenario(sc, st.content) });
  }
  if ((mm = p.match(/^\/api\/admin\/scenarios\/([\w-]+)$/)) && m === 'DELETE') {
    audit(admin, `deleted scenario "${(st.scenarios.find(x => x.id === mm[1]) || {}).name}"`);
    st.scenarios = st.scenarios.filter(s => s.id !== mm[1]); store.save();
    return send(res, 200, { ok: true });
  }
  if ((mm = p.match(/^\/api\/admin\/scenarios\/([\w-]+)\/preview$/)) && m === 'GET') {
    const sc = st.scenarios.find(s => s.id === mm[1]);
    if (!sc) return send(res, 404, { error: 'Not found' });
    const r = await render(sc);
    r.after.serverCfg = ac.maskSecrets(r.after.serverCfg);
    return send(res, 200, { after: r.after, validation: ac.validateScenario(sc, st.content) });
  }
  if ((mm = p.match(/^\/api\/admin\/scenarios\/([\w-]+)\/apply$/)) && m === 'POST') {
    const summary = await applyScenario(mm[1], admin.name);
    const scn = st.scenarios.find(x => x.id === mm[1]) || {};
    audit(admin, `applied scenario "${scn.name}"` + (summary.trackParams === 'added' ? ` (added ${scn.track} to data_track_params.ini)`
      : summary.trackParams === 'missing' ? ` (no track params for ${scn.track}: time may drift between players)` : ''));
    return send(res, 200, { ok: true, summary });
  }
  if (p === '/api/admin/power' && m === 'POST') {
    const { signal } = await readBody(req);
    if (!['start', 'stop', 'restart', 'kill'].includes(signal)) return send(res, 400, { error: 'Bad signal' });
    await backend.power(signal); liveCache.at = 0; audit(admin, `power ${signal}`);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/admin/settings' && m === 'POST') {
    const b = await readBody(req);
    const s = st.settings;
    if (b.defaultCspVersion !== undefined && /^\d+$/.test(String(b.defaultCspVersion))) s.defaultCspVersion = String(b.defaultCspVersion);
    store.save(); audit(admin, 'changed settings');
    return send(res, 200, { settings: s });
  }
  if (p === '/api/admin/diagnostics' && m === 'GET') {
    const out = { backend: backend.kind, version: APP_VERSION, checks: [] };
    const add = (ok, label, detail) => out.checks.push({ ok, label, detail });
    // Describe the keys without revealing them
    const keyInfo = (k, want) => {
      if (!k) return { ok: false, text: 'not set' };
      const prefix = (k.match(/^[a-z]+_/) || [''])[0];
      const problems = [];
      if (k.length < 40) problems.push(`only ${k.length} characters: looks cut off (the full key is shown only once, right after you create it)`);
      if (want && prefix && !want.includes(prefix)) problems.push(`starts with "${prefix}", expected ${want.join(' or ')}`);
      return { ok: !problems.length, text: `${prefix || '(no prefix)'}•••• (${k.length} characters)` + (problems.length ? '. ' + problems.join('; ') : '') };
    };
    if (backend.kind === 'pelican') {
      const c = keyInfo(backend.apiKey, ['pacc_', 'ptlc_']);
      add(c.ok, 'Client API key', c.text);
    }
    if (sso.appKey) { const a = keyInfo(sso.appKey, ['papp_', 'ptla_']); add(a.ok, 'Application API key', a.text); }
    try { const files = await readCfg();
      add(!!files.serverCfg, 'cfg/server_cfg.ini readable', files.serverCfg ? 'OK' : 'missing or empty');
      add(!!files.extraCfg, 'cfg/extra_cfg.yml readable', files.extraCfg ? 'OK' : 'missing: start the server once so AssettoServer generates it');
      const ini = ac.parseIni(files.serverCfg);
      add(true, 'Current TRACK', ac.iniGet(ini, 'SERVER', 'TRACK') || '(none)');
    } catch (e) { add(false, 'Read config files', e.message); }
    try { add(true, 'Server power state', (await backend.resources()).state); } catch (e) { add(false, 'Server power state', e.message); }
    try {
      const vars = await backend.startupVariables();
      const synced = vars.filter(v => MANAGED_VARS[v.env]);
      const risky = vars.filter(v => !MANAGED_VARS[v.env] && /TRACK|CAR|SUN|TIME|WEATHER|ENTRY/i.test(v.env));
      add(!risky.length, 'Pelican startup variables',
        risky.length ? 'These may overwrite what the web UI writes on each start: ' + risky.map(v => `${v.env}=${v.value}`).join(', ')
          : `${vars.length} variables` + (synced.length ? `; ${synced.map(v => `${v.env} (now ${v.value})`).join(', ')} is updated automatically when a scenario is applied` : ', none overlap with managed settings'));
    } catch (e) { add(false, 'Pelican startup variables', e.message); }
    add(sso.enabled, 'Discord login', sso.enabled ? `on, redirect URL: ${sso.redirectUri}` : (sso.publicUrlInput && !sso.publicUrl ? `PUBLIC_URL "${sso.publicUrlInput}" is not a valid address` : 'not configured (DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET / PUBLIC_URL)'));
    if (sso.pelicanCheck) {
      try { sso.serverCache = null; const srv = await sso.server();
        add(true, 'Pelican Application API', `server found (owner user #${srv.owner}, ${srv.subusers.length} subusers). Subusers need "${sso.permission}"`);
      } catch (e) { add(false, 'Pelican Application API', e.message); }
    } else add(!!sso.allowIds.size, 'Pelican Application API', 'PELICAN_APP_API_KEY not set' + (sso.allowIds.size ? ' (only ADMIN_DISCORD_IDS can log in)' : ''));
    if (AC_HTTP_URL) { liveCache.at = 0; const l = await liveInfo(); add(!!l.online, 'AssettoServer HTTP ' + AC_HTTP_URL, l.online ? `${l.clients}/${l.maxClients} players on ${l.track}` : 'not reachable'); }
    else add(false, 'AC_HTTP_URL', 'not set: player counts will not show');
    if (publisher) {
      try { const c = await publisher.check(); add(c.ok, 'Content Manager downloads (S3)', c.ok ? `bucket writable and public, links look like ${publisher.publicUrl(publisher.key('cars/<car>.zip'))}` : c.detail); }
      catch (e) { add(false, 'Content Manager downloads (S3)', e.message); }
    } else add(!publisherError, 'Content Manager downloads (S3)', publisherError || 'off (S3_ENDPOINT / S3_BUCKET not set)');
    return send(res, 200, out);
  }

  return send(res, 404, { error: 'Not found' });
}

http.createServer((req, res) => {
  route(req, res).catch(e => { log('Error', req.method, req.url, e.message); if (!res.headersSent) send(res, 500, { error: e.message }); });
}).listen(PORT, () => log(`Server control ${APP_VERSION} listening on port ${PORT} (backend: ${backend.kind})`));
