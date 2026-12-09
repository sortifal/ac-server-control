'use strict';
// Upload mods (archives or extracted folders), find what an AC *server* needs,
// and copy only that onto the AC server: per car data.acd, per track/layout
// data/surfaces.ini, models_<layout>.ini and the AI lines. Same result as
// Content Manager's "Pack".
// With a publisher (S3 bucket), the full client folder of every car and track is
// also zipped and uploaded, so Content Manager can offer it as a download.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const pp = path.posix;

const SAFE_NAME = /^[A-Za-z0-9_.\-]+$/;
// Files worth keeping from a mod. The folder uploader in the browser uses the same rule.
// data/<file>: a car shipped with an unpacked data folder gets its data.acd packed here.
const SERVER_FILE = /(^|\/)(data\.acd|data\/[^/]+|ai\/fast_lane\.aip?|models[^/]*\.ini|ui_track\.json)$/i;
const acd = require('./acd');

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, ...opts }, (err, stdout, stderr) =>
      err ? reject(Object.assign(err, { stderr: String(stderr || '') })) : resolve(String(stdout)));
  });
}
const have = async (cmd) => { try { await run('sh', ['-c', `command -v ${cmd}`]); return true; } catch { return false; } };

// ---------- archive access (format is detected from content, not the extension) ----------
async function listArchive(file) {
  try {
    const out = await run('bsdtar', ['-tf', file]);
    return { tool: 'bsdtar', names: out.split('\n').filter(n => n && !n.endsWith('/')) };
  } catch (e1) {
    if (await have('7zz')) {
      const out = await run('7zz', ['l', '-slt', '-ba', file]);
      const names = [];
      for (const block of out.split(/\n\s*\n/)) {
        const p = block.match(/^Path = (.*)$/m), folder = /^Folder = \+$/m.test(block) || /^Attributes = D/m.test(block);
        if (p && !folder) names.push(p[1].replace(/\\/g, '/'));
      }
      return { tool: '7zz', names };
    }
    throw new Error('cannot open this archive (' + (e1.stderr || e1.message).trim().split('\n')[0] + ')');
  }
}
async function extractMembers(file, tool, members, dir) {
  // in batches to keep command lines short
  for (let i = 0; i < members.length; i += 200) {
    const batch = members.slice(i, i + 200);
    if (tool === 'bsdtar') await run('bsdtar', ['-xf', file, '-C', dir, '--', ...batch]);
    else await run('7zz', ['x', '-y', '-o' + dir, file, '--', ...batch]);
  }
}

// ---------- find cars and tracks in a list of paths ----------
function norm(n) { return String(n).replace(/\\/g, '/').replace(/^\.?\/+/, ''); }

function plan(names) {
  const files = new Map(); // normalized -> original
  for (const n of names) if (!/__MACOSX\//.test(n)) files.set(norm(n), n);
  const lower = new Map([...files.keys()].map(k => [k.toLowerCase(), k]));
  const map = new Map(); // source -> dest
  const cars = {}, tracks = {}, problems = [];
  const roots = { cars: {}, tracks: {} }; // id -> folder in the upload (full client content)

  for (const k of files.keys()) {
    if (/(^|\/)data\.acd$/i.test(k)) {
      const car = pp.basename(pp.dirname(k));
      if (!car || car === '.') continue;
      if (!SAFE_NAME.test(car)) { problems.push(`car folder "${car}" has characters a server can't use`); continue; }
      map.set(files.get(k), `content/cars/${car}/data.acd`);
      cars[car] = { checksum: true };
      roots.cars[car] = pp.dirname(k);
    }
  }
  for (const k of files.keys()) {
    const m = k.match(/(^|.*\/)([^/]+)\/data\/car\.ini$/i);
    if (m && !cars[m[2]] && SAFE_NAME.test(m[2])) {
      // no data.acd: pack one from the data folder (like Content Manager's "Pack data")
      const root = m[1] + m[2], pre = (root + '/data/').toLowerCase();
      const dataFiles = [...files.keys()].filter(f => f.toLowerCase().startsWith(pre) && !f.slice(pre.length).includes('/')).map(f => files.get(f));
      cars[m[2]] = { checksum: true, packed: true, dataFiles };
      roots.cars[m[2]] = root;
    }
  }
  for (const k of files.keys()) {
    if (!/(^|\/)data\/surfaces\.ini$/i.test(k)) continue;
    const layoutDir = pp.dirname(pp.dirname(k));
    if (!layoutDir || layoutDir === '.') continue;
    const parent = pp.dirname(layoutDir) === '.' ? '' : pp.dirname(layoutDir);
    const L = pp.basename(layoutDir);
    const multi = !!parent && (lower.has(`${parent}/models_${L}.ini`.toLowerCase()) || lower.has(`${parent}/ui/${L}/ui_track.json`.toLowerCase()));
    const troot = multi ? parent : layoutDir;
    const track = pp.basename(troot), layout = multi ? L : '';
    if (!track || ['content', 'tracks'].includes(track.toLowerCase())) continue;
    if (!SAFE_NAME.test(track) || (layout && !SAFE_NAME.test(layout))) { problems.push(`track "${track}${layout ? '/' + layout : ''}" has characters a server can't use`); continue; }
    const dst = `content/tracks/${track}`;
    const laySrc = layout ? `${troot}/${layout}` : troot, layDst = layout ? `${dst}/${layout}` : dst;
    map.set(files.get(k), `${layDst}/data/surfaces.ini`);
    let ai = false;
    const cands = [layout ? `${troot}/models_${layout}.ini` : `${troot}/models.ini`,
      `${laySrc}/ai/fast_lane.ai`, `${laySrc}/ai/fast_lane.aip`, `${troot}/ai/fast_lane.ai`, `${troot}/ai/fast_lane.aip`];
    for (const c of cands) {
      const hit = lower.get(c.toLowerCase());
      if (!hit) continue;
      const rel = hit.slice(troot.length + 1);
      map.set(files.get(hit), `${dst}/${rel}`);
      if (/^(.*\/)?ai\//.test(rel)) ai = true;
    }
    const ui = lower.get((layout ? `${troot}/ui/${layout}/ui_track.json` : `${troot}/ui/ui_track.json`).toLowerCase());
    (tracks[track] = tracks[track] || { layouts: {} }).layouts[layout] = { ai, ui: ui ? files.get(ui) : null };
    roots.tracks[track] = troot;
  }
  // every file of each car/track folder, for the client download
  const members = {};
  for (const [type, ids] of Object.entries(roots)) for (const [id, root] of Object.entries(ids)) {
    const pre = root.toLowerCase() + '/';
    members[type + ':' + id] = [...files.keys()].filter(k => k.toLowerCase().startsWith(pre)).map(k => files.get(k));
  }
  return { map, cars, tracks, problems, roots, members };
}

const uiVersion = t => { const m = String(t || '').match(/"version"\s*:\s*"([^"]{1,40})"/i); return m ? m[1].trim() : null; };

function readUi(buf) {
  if (!buf) return {};
  const t = buf.toString('utf8');
  const pits = t.match(/"pitboxes"\s*:\s*"?(\d+)/i), name = t.match(/"name"\s*:\s*"([^"]+)"/i);
  return { pitboxes: pits ? Number(pits[1]) : null, name: name ? name[1] : null };
}

// ---------- upload sessions ----------
class Importer {
  constructor({ dir, backend, maxMb = 4096, log = console.log, publisher = null }) {
    this.dir = dir; this.backend = backend; this.max = maxMb * 1048576; this.log = log;
    this.publisher = publisher; // S3 client, or null when client downloads are off
    this.uploads = new Map();
    fs.mkdirSync(dir, { recursive: true });
    // leftovers from a previous run
    for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
    setInterval(() => this.sweep(), 15 * 60000).unref();
  }
  sweep() {
    for (const [id, u] of this.uploads) if (Date.now() - u.touched > 6 * 3600e3) this.discard(id);
  }
  get(id) {
    const u = this.uploads.get(id);
    if (!u) { const e = new Error('Upload not found (expired or already installed)'); e.status = 404; throw e; }
    u.touched = Date.now();
    return u;
  }
  public(u) {
    const { id, kind, name, size, received, state, result, error, by, step } = u;
    return { id, kind, name, size, received, state, result, error, by, step };
  }
  list() { return [...this.uploads.values()].map(u => this.public(u)); }

  create({ kind, name, size }, by) {
    if (!['archive', 'folder'].includes(kind)) throw new Error('Bad upload kind');
    if (kind === 'archive' && !(size > 0 && size <= this.max)) throw new Error(`Archive must be under ${Math.round(this.max / 1048576)} MB`);
    const id = crypto.randomUUID();
    const p = path.join(this.dir, id);
    fs.mkdirSync(p, { recursive: true });
    const u = { id, kind, name: String(name || 'upload').slice(0, 200), size: Number(size) || 0, received: 0,
      state: 'uploading', path: p, file: path.join(p, 'archive'), by, touched: Date.now() };
    this.uploads.set(id, u);
    return this.public(u);
  }

  // archive: chunks must arrive in order
  async appendChunk(id, offset, req) {
    const u = this.get(id);
    if (u.kind !== 'archive' || u.state !== 'uploading') throw new Error('Upload is not accepting data');
    if (Number(offset) !== u.received) { const e = new Error(`Expected offset ${u.received}`); e.status = 409; e.expected = u.received; throw e; }
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(u.file, { flags: 'a' });
      let n = 0, settled = false;
      // A failed or aborted chunk must leave the file at exactly u.received bytes:
      // the retry rewrites the same offset instead of appending after partial bytes.
      // destroy() drops buffered bytes and refuses further writes, so truncating
      // straight away cannot race with the stream.
      const fail = e => {
        if (settled) return; settled = true;
        req.destroy(); out.destroy();
        try { fs.truncateSync(u.file, u.received); } catch { /* file not created yet */ }
        reject(e);
      };
      req.on('data', c => { n += c.length; if (u.received + n > this.max || n > 64 * 1048576) fail(new Error('Too much data')); });
      req.pipe(out);
      out.on('finish', () => { if (settled) return; settled = true; u.received += n; resolve(); });
      out.on('error', fail); req.on('error', fail);
      // 'close' also fires on a clean finish: only treat it as an abort when the
      // request never ended (client dropped mid-chunk)
      req.on('close', () => { if (!out.writableEnded) fail(new Error('Upload interrupted')); });
    });
    return { received: u.received };
  }

  // folder: one small server file per request, at its relative path
  async putFile(id, rel, req) {
    const u = this.get(id);
    if (u.kind !== 'folder' || u.state !== 'uploading') throw new Error('Upload is not accepting files');
    rel = norm(rel);
    if (!rel || rel.split('/').some(s => s === '..' || s === '')) throw new Error('Bad path: ' + rel);
    if (!this.publisher && !SERVER_FILE.test(rel)) throw new Error('File not needed by the server: ' + rel);
    const dest = path.join(u.path, 'tree', rel);
    if (!dest.startsWith(path.join(u.path, 'tree') + path.sep)) throw new Error('Bad path');
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    let n = 0;
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(dest);
      req.on('data', c => { n += c.length; if (u.received + n > this.max) { req.destroy(); out.destroy(); reject(new Error(`Upload is over ${Math.round(this.max / 1048576)} MB`)); } });
      req.pipe(out);
      out.on('finish', resolve); out.on('error', reject); req.on('error', reject);
    });
    u.received += n;
    return { received: u.received };
  }

  async analyze(id, contentScan) {
    const u = this.get(id);
    u.state = 'analyzing';
    try {
      let names, tool = null;
      if (u.kind === 'archive') {
        if (u.received !== u.size) throw new Error(`Upload incomplete (${u.received} of ${u.size} bytes)`);
        ({ names, tool } = await listArchive(u.file));
      } else {
        names = [];
        const walk = async (d, pre) => { for (const e of await fsp.readdir(d, { withFileTypes: true })) {
          if (e.isDirectory()) await walk(path.join(d, e.name), pre + e.name + '/'); else names.push(pre + e.name);
        } };
        await walk(path.join(u.path, 'tree'), '');
      }
      const p = plan(names);
      if (!p.map.size && !Object.values(p.cars).some(c => c.packed)) throw new Error('No car (data.acd or data/car.ini) or track (data/surfaces.ini) found in this upload');
      // pull the needed files (plus ui_track.json for pit boxes) into one folder
      const src = u.kind === 'archive' ? path.join(u.path, 'x') : path.join(u.path, 'tree');
      const uis = Object.values(p.tracks).flatMap(t => Object.values(t.layouts).map(l => l.ui).filter(Boolean));
      const clientFiles = this.publisher ? Object.values(p.members).flat() : [];
      const dataFiles = Object.values(p.cars).flatMap(c => c.dataFiles || []);
      if (u.kind === 'archive') { await fsp.mkdir(src, { recursive: true }); await extractMembers(u.file, tool, [...new Set([...p.map.keys(), ...uis, ...clientFiles, ...dataFiles])], src); }
      // pack data.acd for cars that only have a data folder; written into the car folder,
      // so the client download carries the same file (same checksum as the server)
      for (const [id, c] of Object.entries(p.cars)) {
        if (!c.packed) continue;
        const dir = path.join(src, p.roots.cars[id]);
        await fsp.writeFile(path.join(dir, 'data.acd'), acd.packDir(path.join(dir, 'data'), id));
        p.map.set(path.join(p.roots.cars[id], 'data.acd'), `content/cars/${id}/data.acd`);
      }
      const files = [];
      for (const [from, to] of p.map) {
        if (/^content\/cars\/[^/]+\/data\//.test(to)) continue;
        const full = path.join(src, norm(from));
        const st = await fsp.stat(full).catch(() => null);
        if (!st) throw new Error('Could not extract ' + from);
        files.push({ from: full, to, size: st.size });
      }
      const onServer = { tracks: new Set((contentScan?.tracks || []).map(t => t.id)), cars: new Set(contentScan?.cars || []) };
      const tracks = [];
      for (const [id, t] of Object.entries(p.tracks)) {
        const layouts = [];
        for (const [lay, info] of Object.entries(t.layouts)) {
          const ui = info.ui ? readUi(await fsp.readFile(path.join(src, norm(info.ui))).catch(() => null)) : {};
          layouts.push({ id: lay, ai: info.ai, pitboxes: ui.pitboxes ?? null, name: ui.name || null });
        }
        layouts.sort((a, b) => a.id.localeCompare(b.id));
        tracks.push({ id, layouts, exists: onServer.tracks.has(id) });
      }
      const cars = Object.entries(p.cars).map(([id, c]) => ({ id, checksum: c.checksum, packed: !!c.packed, exists: onServer.cars.has(id) }));
      // client downloads: one zip per car / track, holding its folder
      const packs = [];
      if (this.publisher) {
        for (const [type, ids] of Object.entries(p.roots)) for (const [id, root] of Object.entries(ids)) {
          const list = p.members[type + ':' + id];
          let bytes = 0;
          for (const f of list) bytes += (await fsp.stat(path.join(src, norm(f))).catch(() => ({ size: 0 }))).size;
          const uiFile = type === 'cars' ? [`${root}/ui/ui_car.json`] : [`${root}/ui/ui_track.json`, ...list.map(norm).filter(f => /\/ui\/[^/]+\/ui_track\.json$/i.test(f)).sort()];
          let version = null;
          for (const f of uiFile) { const t = await fsp.readFile(path.join(src, f)).catch(() => null); if (t && (version = uiVersion(t))) break; }
          // a packed car ships data.acd instead of its data folder, like a released mod
          packs.push({ type: type === 'cars' ? 'car' : 'track', id, dir: path.join(src, root), files: list.length, bytes, version, dropData: type === 'cars' && !!p.cars[id].packed });
        }
      }
      u.files = files; u.packs = packs;
      u.result = { tracks, cars, problems: p.problems, files: files.length, bytes: files.reduce((a, f) => a + f.size, 0),
        packs: packs.map(({ type, id, files, bytes, version }) => ({ type, id, files, bytes, version })) };
      u.state = 'ready';
      // the archive itself is no longer needed
      if (u.kind === 'archive') await fsp.rm(u.file, { force: true });
    } catch (e) {
      u.state = 'failed'; u.error = e.message;
    }
    return this.public(u);
  }

  // Runs in the background (big tracks take minutes to zip and upload); poll list().
  // onDone(result) is awaited before the upload is marked done.
  install(id, onDone) {
    const u = this.get(id);
    if (u.state !== 'ready') throw new Error('Nothing to install yet');
    u.state = 'installing'; u.error = null; u.step = 'copying server files';
    (async () => {
      try {
        let done = 0;
        const queue = [...u.files];
        await Promise.all(Array.from({ length: 3 }, async () => {
          while (queue.length) {
            const f = queue.shift();
            // streamed via the backend, never read whole into this process
            await this.backend.copyFrom(f.from, f.to);
            done++;
            u.step = `copying server files ${done}/${u.files.length}`;
          }
        }));
        const result = { ...u.result, installed: done, links: [], publishErrors: [] };
        for (const pk of u.packs || []) {
          try { result.links.push(await this.publish(u, pk)); }
          catch (e) { result.publishErrors.push(`${pk.id}: ${e.message}`); this.log(`Client download for ${pk.id} failed:`, e.message); }
        }
        u.step = null;
        if (onDone) await onDone(result);
        u.state = 'done'; u.result = result;
        if (result.publishErrors.length) u.error = 'Installed on the server, but the client download failed for ' + result.publishErrors.join('; ');
      } catch (e) {
        u.state = 'ready'; u.step = null; u.error = 'Install failed: ' + e.message;
        return;
      }
      // keep the status for the browser a while, free the disk now
      fs.rm(u.path, { recursive: true, force: true }, () => {});
      setTimeout(() => this.uploads.delete(id), 30 * 60000).unref();
    })();
    return this.public(u);
  }

  async publish(u, pk) {
    const zip = path.join(u.path, 'pack', pk.id + '.zip');
    await fsp.mkdir(path.dirname(zip), { recursive: true });
    await fsp.rm(zip, { force: true });
    u.step = `zipping ${pk.id}`;
    // the archive holds the folder under its id (my_car/..., my_track/...), like a normal mod download
    const parent = path.dirname(pk.dir), base = path.basename(pk.dir);
    const ex = pk.dropData ? ['--exclude', `${base}/data`] : [];
    if (base === pk.id) await run('bsdtar', ['--format', 'zip', ...ex, '-cf', zip, '-C', parent, '--', base]);
    else await run('bsdtar', ['--format', 'zip', ...ex, '-cf', zip, '-s', `|^${base.replace(/[|\\^$.*+?()[\]{}]/g, '\\$&')}|${pk.id}|`, '-C', parent, '--', base]);
    const key = this.publisher.key(`${pk.type}s/${pk.id}.zip`);
    const url = await this.publisher.putFile(key, zip, { onProgress: (s, t) => { u.step = `uploading ${pk.id} ${Math.floor(s / t * 100)}%`; } });
    await fsp.rm(zip, { force: true });
    this.log(`Published ${pk.type} ${pk.id} for Content Manager: ${url}`);
    return { type: pk.type, id: pk.id, url, version: pk.version };
  }

  discard(id) {
    const u = this.uploads.get(id);
    if (!u) return;
    this.uploads.delete(id);
    fs.rm(u.path, { recursive: true, force: true }, () => {});
  }
}

module.exports = { Importer, plan, SERVER_FILE, uiVersion };
