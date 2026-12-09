'use strict';
// Scans content/tracks and content/cars on the AssettoServer to build the
// dropdowns in the admin panel, and checks every layout for an AI spline.

const RESERVED = new Set(['data', 'ai', 'ui', 'skins', 'extension', 'texture', 'textures', 'sfx', 'map', 'csp']);

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

async function safeList(backend, dir, optional = false) {
  try { return await backend.list(dir); }
  catch (first) {
    // one retry: Pelican sometimes fails a listing under load
    if (first.code !== 'ENOENT') {
      await new Promise(r => setTimeout(r, 400));
      try { return await backend.list(dir); } catch { /* fall through */ }
    }
    const e = first;
    // Pelican/Wings answers 500 (not 404) for a folder that doesn't exist, so
    // optional folders (ai/, skins/, layout subfolders) never stop the scan.
    if (e.code === 'ENOENT' || optional) return [];
    throw e;
  }
}
const hasDir = (entries, name) => entries.some(e => !e.isFile && e.name.toLowerCase() === name);

const hasSpline = entries => entries.some(e => e.isFile && /^fast_lane(\.ai|\.aip)$/i.test(e.name));

async function scanTrack(backend, dir, id, csp) {
  const entries = await safeList(backend, dir, true);
  // only open folders we've seen in the listing
  const rootAi = hasDir(entries, 'ai') && hasSpline(await safeList(backend, dir + '/ai', true));
  const candidates = entries.filter(e => !e.isFile && !RESERVED.has(e.name.toLowerCase()));
  const layouts = [];
  await pool(candidates, 4, async (c) => {
    const sub = await safeList(backend, `${dir}/${c.name}`, true);
    const isLayout = hasDir(sub, 'data') || hasDir(sub, 'ai');
    if (!isLayout) return;
    const ai = hasDir(sub, 'ai') && hasSpline(await safeList(backend, `${dir}/${c.name}/ai`, true));
    layouts.push({ id: c.name, aiSpline: ai || rootAi, aiAt: ai ? 'layout' : (rootAi ? 'track root' : null) });
  });
  const hasRootData = entries.some(e => !e.isFile && e.name.toLowerCase() === 'data');
  if (hasRootData || !layouts.length) layouts.unshift({ id: '', aiSpline: rootAi, aiAt: rootAi ? 'track root' : null });
  layouts.sort((a, b) => a.id.localeCompare(b.id));
  return { id, csp, layouts };
}

async function scanContent(backend) {
  // top-level dirs are optional too: a fresh server has no content/ yet, and
  // Pelican/Wings answers 500 (not 404) for a folder that doesn't exist
  const top = await safeList(backend, 'content/tracks', true);
  const jobs = [];
  for (const e of top) {
    if (e.isFile) continue;
    if (e.name.toLowerCase() === 'csp') {
      for (const c of await safeList(backend, 'content/tracks/' + e.name, true))
        if (!c.isFile) jobs.push({ dir: `content/tracks/${e.name}/${c.name}`, id: c.name, csp: true });
    } else jobs.push({ dir: 'content/tracks/' + e.name, id: e.name, csp: false });
  }
  const tracks = (await pool(jobs, 4, j => scanTrack(backend, j.dir, j.id, j.csp))).sort((a, b) => a.id.localeCompare(b.id));
  const cars = (await safeList(backend, 'content/cars', true)).filter(e => !e.isFile).map(e => e.name).sort();
  return { scannedAt: new Date().toISOString(), tracks, cars };
}

async function carSkins(backend, models) {
  const out = {};
  await pool(models, 4, async (m) => {
    const car = await safeList(backend, `content/cars/${m}`, true);
    out[m] = hasDir(car, 'skins') ? (await safeList(backend, `content/cars/${m}/skins`, true)).filter(e => !e.isFile).map(e => e.name).sort() : [];
  });
  return out;
}

module.exports = { scanContent, carSkins };
