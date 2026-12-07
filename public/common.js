// Shared helpers for both pages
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
  if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.classList.toggle('err', !!err); t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3500);
}
// Sky gradient for a time of day: night / dawn / day / dusk
function skyFor(time) {
  const [h, m] = String(time || '12:00').split(':').map(Number); const x = h + (m || 0) / 60;
  if (x < 5 || x >= 20.5) return 'linear-gradient(160deg,#0a0f2c 0%,#141a4a 55%,#2a1f55 100%)';
  if (x < 7.5) return 'linear-gradient(160deg,#2b2d6e 0%,#d86a6a 70%,#ffb27a 100%)';
  if (x < 17) return 'linear-gradient(160deg,#2a7bd4 0%,#5fb2f0 60%,#bfe3ff 100%)';
  if (x < 19) return 'linear-gradient(160deg,#3b2a6e 0%,#e0604a 65%,#ffb347 100%)';
  return 'linear-gradient(160deg,#151a45 0%,#4a2a6e 60%,#c2516a 100%)';
}
function weatherIcon(type, time) {
  type = Number(type);
  if (time && isNight(time) && [15, 16, 17].includes(type)) return type === 15 ? '🌙' : '☁️';
  if ([0, 1, 2].includes(type)) return '⛈️';
  if ([3, 4, 5, 6, 7, 8].includes(type)) return '🌧️';
  if ([9, 10, 11, 12, 13, 14].includes(type)) return '🌨️';
  if ([20, 21, 22, 23].includes(type)) return '🌫️';
  if (type === 15) return '☀️';
  if (type === 16 || type === 17) return '🌤️';
  if (type === 31) return '💨';
  return '☁️';
}
function isNight(time) { const h = Number(String(time).split(':')[0]); return h < 6 || h >= 20; }
function trafficLabel(n, on) { if (!on || !n) return 'No traffic'; if (n <= 120) return 'Light traffic'; if (n <= 250) return 'Medium traffic'; return 'Heavy traffic'; }
function trafficBars(n, on) { const lvl = !on || !n ? 0 : n <= 120 ? 1 : n <= 250 ? 2 : 3; return [1, 2, 3].map(i => `<b class="tb ${i <= lvl ? 'on' : ''}"></b>`).join(''); }
function prettyTrack(id) { return String(id || '').replace(/^ks_/, '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()); }
