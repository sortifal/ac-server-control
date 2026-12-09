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
function asciiModeFor(type) {
  type = Number(type);
  if (type <= 14) return 'rain';                        // drizzle, rain, storms, snow, sleet
  if ((type >= 16 && type <= 25) || type === 32) return 'noise'; // clouds, fog, haze, dust, hail
  if (type === 31 || type >= 26) return 'wave';          // wind, squalls
  return 'wave';                                         // clear
}
