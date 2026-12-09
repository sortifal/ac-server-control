/* SRT-B&W — helpers shared by the admin panel and the leaderboard: $(id), esc(), toast(),
   when(), the dark/light theme and drawerSetup(). No dependencies. Loaded from <head> on both
   pages, so the saved theme is applied before the first paint. Plain function declarations on purpose. */
function $(id) { return document.getElementById(id); }

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function toast(msg, err) {
  let t = document.querySelector('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
  t.setAttribute('role', err ? 'alert' : 'status'); // errors interrupt, everything else waits its turn
  t.textContent = msg; t.classList.toggle('err', !!err); t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3500);
}

// "just now", "5m ago", "3h ago", "2d ago", then the date itself
function when(t) {
  const d = (Date.now() - t) / 1000;
  return d < 60 ? 'just now' : d < 3600 ? Math.floor(d / 60) + 'm ago' : d < 86400 ? Math.floor(d / 3600) + 'h ago'
    : d < 86400 * 7 ? Math.floor(d / 86400) + 'd ago' : new Date(t).toLocaleDateString();
}

function getTheme() { try { return localStorage.getItem('srtbw-theme') || 'dark'; } catch { return 'dark'; } }
function setTheme(t) { document.documentElement.setAttribute('data-theme', t); try { localStorage.setItem('srtbw-theme', t); } catch { /* storage unavailable */ } }

// Modal drawer (scenario editor, admin login): focus moves in on open(), Tab cycles inside,
// Escape closes, and close() hands focus back to whatever opened it. The page still wires up
// its own backdrop click — close() is idempotent.
function drawerSetup(id) {
  const d = $(id);
  let ret = null;
  const focusables = () => [...d.querySelectorAll('button,input,select,textarea,a[href]')].filter(x => !x.disabled && x.getClientRects().length);
  const open = () => { ret = document.activeElement; d.classList.add('on'); const f = focusables(); (f[0] || d).focus(); };
  const close = () => {
    if (!d.classList.contains('on')) return;
    d.classList.remove('on');
    if (ret && typeof ret.focus === 'function') ret.focus();
    ret = null;
  };
  document.addEventListener('keydown', e => {
    if (!d.classList.contains('on')) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key !== 'Tab') return;
    const f = focusables(); if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  return { open, close };
}

setTheme(getTheme()); // applied right away: this file is loaded from <head>