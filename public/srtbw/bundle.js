/* SRT-B&W — ambient ASCII fields. window.SRTBW.ascii(el, {mode, speed, ramp}) · SRTBW.asciiAuto() mounts every [data-ascii]. No dependencies. */
(function () {
  var RAMP = " .:-=+*#%@";
  function hash(x, y) { var s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); }
  function noise(x, y) {
    var xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    var u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    var a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  var FIELDS = {
    wave: function (x, y, t) { return (Math.sin(x * 0.12 + t * 1.1) + Math.sin(y * 0.22 - t * 0.8) + Math.sin((x + y) * 0.07 + t * 0.5)) / 6 + 0.5; },
    noise: function (x, y, t) { var v = noise(x * 0.08 + t * 0.3, y * 0.14 - t * 0.15) * 0.7 + noise(x * 0.2 - t * 0.2, y * 0.35 + t * 0.1) * 0.3; return v * v * 1.5; },
    orbit: function (x, y, t, s) {
      var dx = (x - s.cols / 2) / s.cols * 2, dy = (y - s.rows / 2) / s.rows * 2;
      var r = Math.sqrt(dx * dx + dy * dy), a = Math.atan2(dy, dx);
      return (0.5 + 0.5 * Math.sin(r * 14 - t * 2 + Math.sin(a * 3 + t) * 1.2)) * Math.max(0, 1 - r * 0.85);
    },
    rain: function (x, y, t, s) { var d = s.drops[x] - y, len = s.rows * 0.6; if (d < 0 || d >= len) return 0; var v = 1 - d / len; return v * v; },
    clouds: function (x, y, t) {
      var a = noise(x * 0.22 + t * 0.45, y * 0.9);           // fast, flattened banks
      var b = noise(x * 0.13 - t * 0.22 + 40, y * 0.7 + 7);  // slower layer, offset
      return Math.max(a * a * 2.4 - 1.35, b * b * 2.0 - 1.15); // sparse: only peaks show
    },
    sun: function (x, y, t, s) {
      var dx = (x - s.cols * 0.7) * 0.55, dy = y - s.rows * 0.32; // x squashed: char cells are ~2:1; top-right placement
      var d = Math.sqrt(dx * dx + dy * dy), r = Math.max(1.2, s.rows * 0.24);
      var a = Math.atan2(dy, dx);
      // rays: short reach so they fade before the tile edge (the mask feathers it anyway)
      var v = d <= r ? 1 : Math.pow(Math.max(0, Math.sin(a * 6 + t * 0.35)), 1.5) * Math.max(0, 1 - (d - r) / (r * 0.8)) * 0.85;
      for (var i = 0; i < 2; i++) {                             // two birds, offset phases, above the caption
        var ph = (t * 0.1 + i * 0.5) % 1;
        if (ph >= 0.35) continue;
        var bx = ph / 0.35 * s.cols, by = s.rows * (0.55 + i * 0.13) + Math.sin(t * 3 + i * 2.1);
        if (Math.abs(x - bx) < 0.75 && Math.abs(y - by) < 0.75) v = 1;
        else if (Math.sin(t * 5 + i * 3) > 0 && Math.abs(y - by) < 0.5 && Math.abs(Math.abs(x - bx) - 1) < 0.5) v = Math.max(v, 0.8);
      }
      return v;
    },
    moon: function (x, y, t, s) {
      // fat crescent: a bright disc minus a shadow disc offset to its left, so the
      // lit limb faces right and the horns point into the field
      var dx = (x - s.cols * 0.7) * 0.55, dy = y - s.rows * 0.35; // x squashed like the sun; top-right placement
      var r = Math.max(1.1, s.rows * 0.26);
      var d = Math.sqrt(dx * dx + dy * dy);
      var sx = dx + r * 0.85, sy = dy + r * 0.15;                 // shadow disc, left + a hair up
      var v = d <= r && sx * sx + sy * sy > r * r ? 1 : 0;
      if (v === 0) {
        for (var i = 0; i < 2; i++) {                             // two sparse twinkling stars…
          var ph = t * 2 + i * 2.7;
          if (Math.sin(ph) <= -0.2) continue;                     // on/off blink, not a strobe
          // …kept left of the crescent and above the caption/badges, so none is half-eaten
          var stx = s.cols * (0.08 + 0.35 * hash(i * 13 + 1, 0.5)), sty = s.rows * (0.2 + 0.5 * hash(i * 13 + 5, 2.5));
          if (Math.abs(x - stx) < 0.6 && Math.abs(y - sty) < 0.6) v = 0.4 + 0.6 * Math.max(0, Math.sin(ph));
        }
      }
      return v;
    }
  };

  function ascii(el, o) {
    o = o || {};
    var mode = o.mode || el.getAttribute("data-ascii") || "wave";
    var speed = +(o.speed || el.getAttribute("data-speed") || 1);
    var ramp = o.ramp || el.getAttribute("data-ramp") || RAMP;
    var pre = document.createElement("pre");
    pre.className = "ascii-pre"; pre.setAttribute("aria-hidden", "true");
    el.appendChild(pre);
    var s = { cols: 1, rows: 1, drops: [] }, t = 0, raf = 0, last = 0, visible = true;
    var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;

    function measure() {
      var cs = getComputedStyle(pre), fs = parseFloat(cs.fontSize) || 12;
      var lh = parseFloat(cs.lineHeight) || fs * 1.2;
      // floor, never ceil+1: the pre clips (overflow:hidden), and an overshooting
      // column/row shows a half-sliced glyph at the edge — visible on small tiles.
      s.cols = Math.max(1, Math.floor(el.clientWidth / (fs * 0.6)));
      s.rows = Math.max(1, Math.floor(el.clientHeight / lh));
      s.drops = [];
      for (var i = 0; i < s.cols; i++) s.drops.push(Math.random() * s.rows * 2 - s.rows);
    }
    function draw() {
      var f = FIELDS[mode] || FIELDS.wave, n = ramp.length - 1, out = new Array(s.rows), x, y, v, line;
      for (y = 0; y < s.rows; y++) {
        line = "";
        for (x = 0; x < s.cols; x++) { v = f(x, y, t, s); v = v < 0 ? 0 : v > 1 ? 1 : v; line += ramp.charAt(Math.round(v * n)); }
        out[y] = line;
      }
      pre.textContent = out.join("\n");
    }
    function tick(now) {
      raf = requestAnimationFrame(tick);
      if (now - last < 50) return;               // ~20 fps is plenty for text
      var dt = Math.min((now - last) / 1000, 0.1); last = now;
      t += dt * speed;
      if (mode === "rain") for (var i = 0; i < s.cols; i++) {
        s.drops[i] += dt * speed * (8 + hash(i, 0) * 14);
        if (s.drops[i] - s.rows * 0.6 > s.rows) s.drops[i] = -Math.random() * s.rows;
      }
      draw();
    }
    function start() { if (!raf && !reduce && visible && !document.hidden) { last = performance.now(); raf = requestAnimationFrame(tick); } }
    function stop() { cancelAnimationFrame(raf); raf = 0; }

    measure(); draw();
    var ro = window.ResizeObserver ? new ResizeObserver(function () { measure(); draw(); }) : null;
    if (ro) ro.observe(el);
    var io = window.IntersectionObserver ? new IntersectionObserver(function (e) { visible = e[0].isIntersecting; visible ? start() : stop(); }) : null;
    if (io) io.observe(el);
    function onVis() { document.hidden ? stop() : start(); }
    document.addEventListener("visibilitychange", onVis);
    start();

    return {
      setMode: function (m) { mode = m; measure(); draw(); },
      setSpeed: function (v) { speed = +v; },
      destroy: function () { stop(); if (ro) ro.disconnect(); if (io) io.disconnect(); document.removeEventListener("visibilitychange", onVis); pre.remove(); }
    };
  }
  function asciiAuto(root) {
    var els = (root || document).querySelectorAll("[data-ascii]");
    for (var i = 0; i < els.length; i++) if (!els[i].__ascii) els[i].__ascii = ascii(els[i]);
  }
  window.SRTBW = window.SRTBW || {};
  window.SRTBW.ascii = ascii;
  window.SRTBW.asciiAuto = asciiAuto;
  window.SRTBW.asciiModes = ["wave", "noise", "orbit", "rain", "clouds", "sun", "moon"];
  window.SRTBW.fields = FIELDS;
})();
