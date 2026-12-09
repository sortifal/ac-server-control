'use strict';
// Turns a scenario into AssettoServer config changes.
// Existing files are *patched*, not replaced: anything the app doesn't manage
// (server name, ports, passwords, plugins, your own tuning) is left untouched.
// entry_list.ini is the exception: it is fully generated from the scenario.

const SAFE_NAME = /^[A-Za-z0-9_.\-]+$/;

// WeatherFX types (assettoserver.org/docs/misc/wfx-types)
const WEATHER_TYPES = {
  15: 'Clear', 16: 'Few clouds', 17: 'Scattered clouds', 18: 'Broken clouds', 19: 'Overcast clouds',
  20: 'Fog', 21: 'Mist', 22: 'Smoke', 23: 'Haze', 24: 'Sand', 25: 'Dust',
  3: 'Light drizzle', 4: 'Drizzle', 5: 'Heavy drizzle', 6: 'Light rain', 7: 'Rain', 8: 'Heavy rain',
  0: 'Light thunderstorm', 1: 'Thunderstorm', 2: 'Heavy thunderstorm',
  9: 'Light snow', 10: 'Snow', 11: 'Heavy snow', 12: 'Light sleet', 13: 'Sleet', 14: 'Heavy sleet',
  26: 'Squalls', 27: 'Tornado', 28: 'Hurricane', 29: 'Cold', 30: 'Hot', 31: 'Windy', 32: 'Hail',
};

// ---------- INI ----------
function parseIni(text) {
  const sections = [{ name: null, lines: [] }];
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    const m = raw.match(/^\s*\[([^\]]+)\]\s*$/);
    if (m) { sections.push({ name: m[1].trim(), lines: [] }); continue; }
    const kv = raw.match(/^\s*([^=;#\s][^=]*?)\s*=(.*)$/);
    sections[sections.length - 1].lines.push(kv ? { key: kv[1].trim(), value: kv[2].trim() } : { raw });
  }
  return sections;
}
function stringifyIni(sections) {
  const out = [];
  for (const s of sections) {
    if (s.name !== null) out.push(`[${s.name}]`);
    for (const l of s.lines) out.push(l.raw !== undefined ? l.raw : `${l.key}=${l.value}`);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '\n');
}
function iniSection(sections, name) {
  let s = sections.find(x => x.name && x.name.toUpperCase() === name.toUpperCase());
  if (!s) {
    const last = sections[sections.length - 1];
    if (last.lines.length && last.lines[last.lines.length - 1].raw !== '') last.lines.push({ raw: '' });
    s = { name, lines: [] }; sections.push(s);
  }
  return s;
}
function iniGet(sections, section, key) {
  const s = sections.find(x => x.name && x.name.toUpperCase() === section.toUpperCase());
  const l = s && s.lines.find(x => x.key && x.key.toUpperCase() === key.toUpperCase());
  return l ? l.value : undefined;
}
function iniSet(sections, section, key, value) {
  const s = iniSection(sections, section);
  const l = s.lines.find(x => x.key && x.key.toUpperCase() === key.toUpperCase());
  if (l) l.value = String(value);
  else {
    // insert before trailing blank lines so sections stay tidy
    let i = s.lines.length; while (i > 0 && s.lines[i - 1].raw === '') i--;
    s.lines.splice(i, 0, { key, value: String(value) });
  }
}

// ---------- YAML (minimal, line-based, comment-preserving) ----------
// extra_cfg.yml is one main document followed by plugin documents separated by '---'.
// We only touch the main document, top-level keys and one level of nesting (e.g. AiParams.X).
function yamlValue(v) {
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  if (v === null) return 'null';
  const s = String(v);
  if (/^(true|false|null|-?\d+(\.\d+)?)$/i.test(s)) return s;
  return /^[A-Za-z0-9_.\/ -]*$/.test(s) && s.trim() === s && s !== '' ? s : JSON.stringify(s);
}
function yamlSet(text, keyPath, value, { onlyIfExists = false } = {}) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  let docEnd = lines.findIndex((l, i) => i > 0 && /^---\s*$/.test(l));
  if (docEnd === -1) docEnd = lines.length;
  const parts = keyPath.split('.');
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const val = yamlValue(value);

  if (parts.length === 1) {
    const re = new RegExp('^' + esc(parts[0]) + ':(\\s|$)');
    const i = lines.slice(0, docEnd).findIndex(l => re.test(l));
    if (i >= 0) lines[i] = `${parts[0]}: ${val}`;
    else if (!onlyIfExists) lines.splice(trimInsertPoint(lines, docEnd), 0, `${parts[0]}: ${val}`);
    return lines.join('\n');
  }
  if (parts.length !== 2) throw new Error('Only one level of nesting is supported: ' + keyPath);
  const [parent, child] = parts;
  const pre = new RegExp('^' + esc(parent) + ':\\s*(#.*)?$');
  const pi = lines.slice(0, docEnd).findIndex(l => pre.test(l));
  if (pi === -1) {
    if (!onlyIfExists) lines.splice(trimInsertPoint(lines, docEnd), 0, `${parent}:`, `  ${child}: ${val}`);
    return lines.join('\n');
  }
  let end = pi + 1, indent = null;
  while (end < docEnd) {
    const l = lines[end];
    if (/^\s*(#.*)?$/.test(l)) { end++; continue; }
    const m = l.match(/^(\s+)\S/);
    if (!m) break;
    if (indent === null) indent = m[1];
    end++;
  }
  indent = indent || '  ';
  const cre = new RegExp('^\\s+' + esc(child) + ':(\\s|$)');
  for (let i = pi + 1; i < end; i++) {
    if (cre.test(lines[i]) && lines[i].match(/^(\s+)/)[1] === indent) { lines[i] = `${indent}${child}: ${val}`; return lines.join('\n'); }
  }
  if (!onlyIfExists) lines.splice(pi + 1, 0, `${indent}${child}: ${val}`);
  return lines.join('\n');
}
function trimInsertPoint(lines, docEnd) {
  let i = docEnd; while (i > 0 && lines[i - 1].trim() === '') i--; return i;
}

// ---------- WeatherFX GRAPHICS ----------
// Format used by Content Manager / AssettoServer with WeatherFX:
//   GRAPHICS=3_clear_type=17_time=43200        (type = WFX weather id, time = seconds since midnight)
// We keep whatever prefix and extra params are already there and only set type and time.
function parseGraphics(g) {
  const str = String(g || '');
  const i = str.search(/_[a-z]+=/i);
  const prefix = i === -1 ? str : str.slice(0, i);
  const params = [];
  if (i !== -1) for (const m of str.slice(i).matchAll(/_([a-z]+)=([^_]*)/gi)) params.push([m[1], m[2]]);
  return { prefix: prefix || '3_clear', params };
}
// AssettoServer: "Do not use WeatherFX start times or time multipliers. Use the original
// config values instead" -> keep only the weather type here; time comes from SUN_ANGLE.
function buildGraphics(existing, type) {
  const g = parseGraphics(existing);
  g.params = g.params.filter(([k]) => !['time', 'mult', 'start'].includes(k.toLowerCase()));
  const p = g.params.find(x => x[0].toLowerCase() === 'type');
  if (p) p[1] = String(type); else g.params.push(['type', String(type)]);
  return g.prefix + g.params.map(([k, v]) => `_${k}=${v}`).join('');
}
const timeToSec = hhmm => { const [h, m] = String(hhmm || '12:00').split(':').map(Number); return h * 3600 + (m || 0) * 60; };
const secToTime = s => `${String(Math.floor(s / 3600) % 24).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}`;

// ---------- Track params (cfg/data_track_params.ini) ----------
// WeatherFX needs each track's real-world location. AssettoServer downloads a shared
// data_track_params.ini; mod tracks missing from it stop the server. Known ones are added here.
// gt_* tracks are fictional (Gran Turismo): they get the region they're modelled on.
const TRACK_PARAMS = {
  abu_dhabi_2021_chq: { NAME: 'Yas Marina', LATITUDE: '24.4672', LONGITUDE: '54.6031', TIMEZONE: 'Asia/Dubai' },
  acf_portimao: { NAME: 'Portimao', LATITUDE: '37.2270', LONGITUDE: '-8.6267', TIMEZONE: 'Europe/Lisbon' },
  rt_bathurst: { NAME: 'Mount Panorama', LATITUDE: '-33.4480', LONGITUDE: '149.5544', TIMEZONE: 'Australia/Sydney' },
  gt_sainte_croix: { NAME: 'Sainte-Croix', LATITUDE: '43.7600', LONGITUDE: '6.1500', TIMEZONE: 'Europe/Paris' },
  gt_dragontrail: { NAME: 'Dragon Trail', LATITUDE: '43.5081', LONGITUDE: '16.4402', TIMEZONE: 'Europe/Zagreb' },
};
function hasTrackParams(iniText, track) {
  const re = new RegExp('^\\s*\\[' + track.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\]\\s*$', 'im');
  return re.test(String(iniText || ''));
}
// Returns { text (new file or null if unchanged), status: 'present' | 'added' | 'missing' }
function ensureTrackParams(iniText, track) {
  if (hasTrackParams(iniText, track)) return { text: null, status: 'present' };
  const p = TRACK_PARAMS[track];
  // Only append to the real (downloaded) file; never create it, or AssettoServer
  // would stop downloading the shared one and lose every other track.
  if (!p || !String(iniText || '').trim()) return { text: null, status: 'missing' };
  const block = `[${track}]\n` + Object.entries(p).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  return { text: String(iniText).replace(/\s*$/, '\n\n') + block, status: 'added' };
}

// ---------- Scenario helpers ----------
function sunAngle(hhmm) {
  const [h, m] = String(hhmm || '13:00').split(':').map(Number);
  return Math.round(16 * ((h + (m || 0) / 60) - 13));
}

function validateScenario(sc, content) {
  const errors = [], warnings = [];
  if (!sc.name) errors.push('Name is required');
  if (!sc.track || !SAFE_NAME.test(sc.track)) errors.push('Pick a track');
  if (sc.layout && !SAFE_NAME.test(sc.layout)) errors.push('Invalid layout name');
  const players = (sc.playerCars || []).filter(c => c.count > 0);
  if (!players.length) errors.push('Add at least one player car');
  for (const c of [...(sc.playerCars || []), ...(sc.trafficCars || [])]) {
    if (!SAFE_NAME.test(c.model || '')) errors.push('Invalid car model: ' + c.model);
  }
  if (!/^\d{1,2}:\d{2}$/.test(sc.time || '')) errors.push('Time must be HH:MM');
  if (sc.traffic && sc.traffic.enabled && !(sc.trafficCars || []).some(c => c.count > 0))
    errors.push('Traffic is on but no traffic cars are listed');
  if (content && content.tracks && content.tracks.length) {
    const t = content.tracks.find(x => x.id === sc.track);
    if (!t) errors.push(`Track "${sc.track}" is not in content/tracks on the server`);
    else {
      const lay = t.layouts.find(l => l.id === (sc.layout || ''));
      if (t.layouts.length && !lay) errors.push(`Layout "${sc.layout || '(default)'}" not found for ${sc.track}`);
      if (sc.traffic && sc.traffic.enabled && lay && !lay.aiSpline)
        warnings.push('No AI spline (ai/fast_lane.ai or .aip) found for this track/layout: traffic will not spawn');
    }
    const cars = new Set(content.cars || []);
    for (const c of [...(sc.playerCars || []), ...(sc.trafficCars || [])])
      if (c.model && !cars.has(c.model)) errors.push(`Car "${c.model}" is not in content/cars on the server`);
  }
  return { errors, warnings };
}

// skins: { model: [skin, ...] } from content/cars/<model>/skins (often empty on servers)
// knownSkins: { model: [skin, ...] } taken from the current entry_list.ini
function buildEntryList(sc, skins = {}, knownSkins = {}) {
  const lines = []; let idx = 0;
  const skinFor = (row, n) => {
    const own = String(row.skin || '').split(',').map(x => x.trim()).filter(Boolean);
    const list = own.length ? own : (skins[row.model] && skins[row.model].length ? skins[row.model] : (knownSkins[row.model] || []));
    return list.length ? list[n % list.length] : '';
  };
  const add = (row, n, ai) => {
    lines.push(`[CAR_${idx++}]`, `MODEL=${row.model}`, `SKIN=${skinFor(row, n)}`, 'SPECTATOR_MODE=0',
      `DRIVERNAME=${ai === 'fixed' ? 'Traffic' : ''}`, 'TEAM=', 'GUID=', 'BALLAST=0', 'RESTRICTOR=0', `AI=${ai}`, '');
  };
  for (const c of sc.playerCars || []) for (let n = 0; n < c.count; n++) add(c, n, 'none');
  if (sc.traffic && sc.traffic.enabled)
    for (const c of sc.trafficCars || []) for (let n = 0; n < c.count; n++) add(c, n, 'fixed');
  return { text: lines.join('\n'), playerSlots: (sc.playerCars || []).reduce((a, c) => a + c.count, 0), total: idx };
}

// Read the skins currently used per model in entry_list.ini
function skinsFromEntryList(text) {
  const out = {};
  for (const s of parseIni(text)) {
    if (!s.name || !/^CAR_\d+$/i.test(s.name)) continue;
    const model = (s.lines.find(l => l.key && l.key.toUpperCase() === 'MODEL') || {}).value;
    const skin = (s.lines.find(l => l.key && l.key.toUpperCase() === 'SKIN') || {}).value;
    if (model && skin) { out[model] = out[model] || []; if (!out[model].includes(skin)) out[model].push(skin); }
  }
  return out;
}

// Build a scenario from the server's current config files
function importScenario(files, name) {
  const ini = parseIni(files.serverCfg);
  const rawTrack = iniGet(ini, 'SERVER', 'TRACK') || '';
  const csp = rawTrack.match(/^csp\/(\d+)\/\.\.\/(.+)$/);
  const g = parseGraphics(iniGet(ini, 'WEATHER_0', 'GRAPHICS'));
  const typeP = g.params.find(p => p[0].toLowerCase() === 'type');
  const timeP = g.params.find(p => p[0].toLowerCase() === 'time');
  const sun = Number(iniGet(ini, 'SERVER', 'SUN_ANGLE') || 0);
  const time = timeP ? secToTime(Number(timeP[1])) : secToTime(Math.round((sun / 16 + 13) * 3600));
  const groups = { none: new Map(), fixed: new Map() };
  for (const s of parseIni(files.entryList)) {
    if (!s.name || !/^CAR_\d+$/i.test(s.name)) continue;
    const get = k => (s.lines.find(l => l.key && l.key.toUpperCase() === k) || {}).value || '';
    const ai = /fixed|auto/i.test(get('AI')) ? 'fixed' : 'none';
    const model = get('MODEL'); if (!model) continue;
    const r = groups[ai].get(model) || { model, count: 0, skins: [] };
    r.count++; const sk = get('SKIN'); if (sk) r.skins.push(sk);
    groups[ai].set(model, r);
  }
  const rows = m => [...m.values()].map(r => ({ model: r.model, count: r.count, skin: r.skins.join(', ') }));
  const y = String(files.extraCfg || '');
  const num = re => { const m = y.match(re); return m ? Number(m[1]) : null; };
  return {
    name: name || 'Imported from server', description: '', color: '#e6e6e6',
    track: csp ? csp[2] : rawTrack, trackCsp: !!csp, cspVersion: csp ? csp[1] : '',
    layout: iniGet(ini, 'SERVER', 'CONFIG_TRACK') || '',
    time, timeMult: Number(iniGet(ini, 'SERVER', 'TIME_OF_DAY_MULT') || 1),
    weatherType: typeP ? Number(typeP[1]) : 15,
    ambientTemp: iniGet(ini, 'WEATHER_0', 'BASE_TEMPERATURE_AMBIENT') ?? null,
    traffic: {
      enabled: /^EnableAi:\s*true/mi.test(y) || groups.fixed.size > 0,
      maxAiTargetCount: num(/^\s+MaxAiTargetCount:\s*([\d.]+)/m),
      aiPerPlayerTargetCount: num(/^\s+AiPerPlayerTargetCount:\s*([\d.]+)/m),
      twoWayTraffic: /^\s+TwoWayTraffic:\s*true/mi.test(y), density: num(/^\s+TrafficDensity:\s*([\d.]+)/m),
    },
    playerCars: rows(groups.none), trafficCars: rows(groups.fixed), extraOverrides: '',
  };
}

// Hide secrets when showing files in the browser
function maskSecrets(iniText) {
  return String(iniText).replace(/^((?:ADMIN_)?PASSWORD\s*=).+$/gim, '$1********');
}

// Value written to TRACK. Tracks living in content/tracks/csp/<name> use the CSP
// version-gate form "csp/<version>/../<name>" (as used by Shutoko Revival Project).
function trackValue(sc, currentTrack, defaultCsp) {
  if (!sc.trackCsp) return sc.track;
  const m = String(currentTrack || '').match(/^csp\/(\d+)\/\.\.\//);
  const ver = sc.cspVersion || (m && m[1]) || defaultCsp || '2144';
  return `csp/${ver}/../${sc.track}`;
}

function parseOverrides(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)?)\s*[:=]\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if (/^(true|false)$/i.test(v)) v = v.toLowerCase() === 'true';
    else if (/^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
    else v = v.replace(/^"(.*)"$/, '$1');
    out.push([m[1], v]);
  }
  return out;
}

/**
 * Produce the new contents of the three config files.
 * @returns {{serverCfg, extraCfg, entryList, summary}}
 */
function renderScenario(sc, files, opts = {}) {
  const ini = parseIni(files.serverCfg);
  const entry = buildEntryList(sc, opts.skins, skinsFromEntryList(files.entryList));
  const models = [...new Set([...(sc.playerCars || []), ...((sc.traffic && sc.traffic.enabled) ? sc.trafficCars || [] : [])]
    .filter(c => c.count > 0).map(c => c.model))];

  iniSet(ini, 'SERVER', 'TRACK', trackValue(sc, iniGet(ini, 'SERVER', 'TRACK'), opts.defaultCspVersion));
  iniSet(ini, 'SERVER', 'CONFIG_TRACK', sc.layout || '');
  iniSet(ini, 'SERVER', 'CARS', models.join(';'));
  // MAX_CLIENTS = all slots (players + AI=fixed), as in a standard AssettoServer traffic setup
  iniSet(ini, 'SERVER', 'MAX_CLIENTS', entry.total);
  iniSet(ini, 'SERVER', 'SUN_ANGLE', sunAngle(sc.time));
  iniSet(ini, 'SERVER', 'TIME_OF_DAY_MULT', sc.timeMult ?? 1);
  // Send lap data to the leaderboard through the official (Kunos) UDP plugin interface.
  // AssettoServer only enables it with EnableLegacyPluginInterface (set below) and a real
  // local port: 0 or empty switches the plugin off, so 11000 is used by default.
  const pluginOn = !!opts.udpPluginAddress;
  if (pluginOn) {
    const lp = Number(opts.udpPluginLocalPort) > 0 ? Number(opts.udpPluginLocalPort) : 11000;
    iniSet(ini, 'SERVER', 'UDP_PLUGIN_ADDRESS', opts.udpPluginAddress);
    iniSet(ini, 'SERVER', 'UDP_PLUGIN_LOCAL_PORT', lp);
  }

  // weather: keep exactly one weather slot
  for (let i = ini.length - 1; i >= 0; i--) if (ini[i].name && /^WEATHER_[1-9]\d*$/i.test(ini[i].name)) ini.splice(i, 1);
  const wt = Number(sc.weatherType ?? 15);
  iniSet(ini, 'WEATHER_0', 'GRAPHICS', buildGraphics(iniGet(ini, 'WEATHER_0', 'GRAPHICS'), wt));
  if (sc.ambientTemp != null && sc.ambientTemp !== '') iniSet(ini, 'WEATHER_0', 'BASE_TEMPERATURE_AMBIENT', sc.ambientTemp);
  // difficulty, realism, grip, wind, sessions... (empty rules keep the file's values)
  const ruleWarnings = require('./rules').applyRules(ini, sc.rules || {});

  let y = files.extraCfg || '';
  if (pluginOn) y = yamlSet(y, 'EnableLegacyPluginInterface', true);
  const t = sc.traffic || {};
  y = yamlSet(y, 'EnableWeatherFx', true);
  y = yamlSet(y, 'EnableAi', !!t.enabled);
  if (t.enabled) {
    if (t.maxAiTargetCount != null) y = yamlSet(y, 'AiParams.MaxAiTargetCount', Number(t.maxAiTargetCount));
    if (t.aiPerPlayerTargetCount != null) y = yamlSet(y, 'AiParams.AiPerPlayerTargetCount', Number(t.aiPerPlayerTargetCount));
    // write 'true' always; write 'false' only where the key already exists (false is the default)
    if (t.twoWayTraffic != null) y = yamlSet(y, 'AiParams.TwoWayTraffic', !!t.twoWayTraffic, { onlyIfExists: !t.twoWayTraffic });
    // Only touched if your AssettoServer version already has the key in its generated file
    if (t.density != null && t.density !== '') y = yamlSet(y, 'AiParams.TrafficDensity', Number(t.density), { onlyIfExists: true });
  }
  const tp = ensureTrackParams(files.trackParams, sc.track);
  if (tp.status === 'added') y = yamlSet(y, 'ForceServerTrackParams', true);
  if (tp.status === 'missing') y = yamlSet(y, 'IgnoreConfigurationErrors.MissingTrackParams', true);
  for (const [k, v] of parseOverrides(sc.extraOverrides)) y = yamlSet(y, k, v);

  return {
    serverCfg: stringifyIni(ini),
    extraCfg: y.replace(/\s*$/, '\n'),
    entryList: entry.text,
    trackParams: tp.text,
    summary: { playerSlots: entry.playerSlots, aiSlots: entry.total - entry.playerSlots, cars: models, trackParams: tp.status, rules: Object.keys(sc.rules || {}).length, warnings: ruleWarnings },
  };
}

module.exports = {
  WEATHER_TYPES, SAFE_NAME, parseIni, stringifyIni, iniGet, iniSet, yamlSet, sunAngle,
  validateScenario, buildEntryList, renderScenario, parseOverrides, trackValue,
  parseGraphics, buildGraphics, importScenario, skinsFromEntryList, maskSecrets, ensureTrackParams, TRACK_PARAMS,
};
