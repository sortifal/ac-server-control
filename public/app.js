// Admin-panel-specific helpers. Shared ones ($, esc, toast, when, theme) live in
// /srtbw/core.js, loaded from <head> alongside the rest of the SRT-B&W kit.

async function api(method, url, body) {
  const r = await fetch(url, {
    method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'acw' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || r.statusText); e.status = r.status; throw e; }
  return j;
}

// Weather as a word, and the ASCII field mode that fits it
function weatherWord(names, type) { return String(names[type] ?? 'custom').toLowerCase(); }
function asciiModeFor(type, time) {
  type = Number(type);
  if (type === 15) {
    // clear: the scenario's own time decides — day gets the sun, night a moon
    var h = time ? parseInt(String(time).slice(0, 2), 10) : 12;
    if (h >= 21 || h < 6) return 'moon';
    return 'sun';
  }
  if (type >= 16 && type <= 19) return 'clouds';     // few..overcast clouds
  if (type >= 20 && type <= 25) return 'noise';      // fog, mist, smoke, haze, sand, dust
  if (type <= 14 || type === 32) return 'rain';      // drizzle..sleet, hail
  return 'wave';                                     // squalls..windy, unknown
}
