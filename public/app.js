// Shared helpers for the Admin Panel (SRT-B&W: no emoji, no decorative colour).
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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

function toast(msg, err) {
  let t = document.querySelector('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.textContent = msg; t.classList.toggle('err', !!err); t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3500);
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

// Theme: dark by default, light on request (remembered per browser)
function getTheme() { try { return localStorage.getItem('srtbw-theme') || 'dark'; } catch { return 'dark'; } }
function setTheme(t) { document.documentElement.setAttribute('data-theme', t); try { localStorage.setItem('srtbw-theme', t); } catch { /* storage unavailable */ } }
