'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Seed scenarios match the SRT-Traffic pack (Shutoko Revival Project 0.9.4, Daishi PA)
const TRACK = { track: 'shutoko_revival_project_094_ptb1', trackCsp: false, layout: 'daishi_pa' };
const players = () => ([
  { model: 'nissan_skyline_r34_v-specperformance', count: 1, skin: 'bayside_blue' },
  { model: 'naz_jza80_ridox_modern', count: 1, skin: '01_Soul_Red' },
  { model: 'hsrc_subaru_gc8', count: 1, skin: '00_deep_navy' },
  { model: 'j8_ae86_tuned_coupe', count: 1, skin: '00_white' },
  { model: 'bmw_m3_e92', count: 1, skin: '0_monte_carlo_blue' },
]);
const traffic = () => ([
  { model: 'traffic_aegis_izuzu_npr', count: 2, skin: '1' },
  { model: 'traffic_toyota_prius', count: 1, skin: 'generated' },
  { model: 'traffic_volvo_v70jp', count: 1, skin: 'generated' },
  { model: 'traffic_isuzu_npr', count: 1, skin: 'black' },
  { model: 'rize_traffic_toyota_celica_supra', count: 2, skin: 'black' },
  { model: 'traffic_aegis_toyota_vellfire', count: 1, skin: 'Black' },
  { model: 'traffic_isuzu_flatbed', count: 1, skin: 'black' },
  { model: 'rize_traffic_toyota_fj_cruiser', count: 2, skin: 'Black' },
  { model: 'traffic_aegis_suzuki_alto_works', count: 2, skin: 'Blisk Blue Metallic' },
  { model: 'traffic_aegis_subaru_levorg', count: 3, skin: 'Black' },
  { model: 'traffic_toyota_rav4', count: 1, skin: '00_sepang_blue_pearl_effect_br' },
  { model: 'traffic_toyota_camry', count: 1, skin: 'generated' },
  { model: 'traffic_nissan_leaf', count: 1, skin: 'generated' },
]);
const seedScenarios = () => ([
  {
    id: crypto.randomUUID(), name: 'Shutoko · Midnight Cruise', color: '#7c5cff',
    description: 'Night run from Daishi PA under the city lights.', ...TRACK,
    time: '23:30', timeMult: 1, weatherType: 15, ambientTemp: 14,
    traffic: { enabled: true, maxAiTargetCount: 200, aiPerPlayerTargetCount: 12, twoWayTraffic: false },
    playerCars: players(), trafficCars: traffic(), extraOverrides: '',
  },
  {
    id: crypto.randomUUID(), name: 'Shutoko · Rainy Rush Hour', color: '#2fb6ff',
    description: 'Wet roads at dusk with packed traffic. Watch your braking points.', ...TRACK,
    time: '18:15', timeMult: 1, weatherType: 7, ambientTemp: 12,
    traffic: { enabled: true, maxAiTargetCount: 350, aiPerPlayerTargetCount: 25, twoWayTraffic: false },
    playerCars: players(), trafficCars: traffic(), extraOverrides: '',
  },
  {
    id: crypto.randomUUID(), name: 'Shutoko · Sunday Morning', color: '#ffb02e',
    description: 'Clear skies, light traffic, perfect for a relaxed run.', ...TRACK,
    time: '08:30', timeMult: 1, weatherType: 16, ambientTemp: 18,
    traffic: { enabled: true, maxAiTargetCount: 100, aiPerPlayerTargetCount: 6, twoWayTraffic: false },
    playerCars: players(), trafficCars: traffic(), extraOverrides: '',
  },
  {
    id: crypto.randomUUID(), name: 'Shutoko · Foggy Dawn', color: '#9aa4b8',
    description: 'Thick fog at sunrise. Low visibility, medium traffic.', ...TRACK,
    time: '05:45', timeMult: 1, weatherType: 20, ambientTemp: 10,
    traffic: { enabled: true, maxAiTargetCount: 180, aiPerPlayerTargetCount: 12, twoWayTraffic: false },
    playerCars: players(), trafficCars: traffic(), extraOverrides: '',
  },
]);

const DEFAULT_SETTINGS = { defaultCspVersion: '2144' };

class Store {
  constructor(dir) {
    this.file = path.join(dir, 'state.json');
    fs.mkdirSync(dir, { recursive: true });
    const s = this.read();
    this.state = {
      settings: { ...DEFAULT_SETTINGS, defaultCspVersion: (s.settings || {}).defaultCspVersion || DEFAULT_SETTINGS.defaultCspVersion },
      scenarios: s.scenarios || seedScenarios(),
      currentScenarioId: s.currentScenarioId || null,
      history: (s.history || []).filter(h => h.scenarioId),
      content: s.content || null,
      lastApply: s.lastApply || null,
      audit: s.audit || [],
      cmLinks: s.cmLinks || { cars: {}, tracks: {} }, // Content Manager download links (published to S3)
      cmTrackUrl: s.cmTrackUrl || null,
    };
    this.save();
  }
  // A damaged state file is moved aside (state.json.broken-<timestamp>), never
  // overwritten silently, so scenarios and history can still be recovered by hand.
  read() {
    let raw;
    try { raw = fs.readFileSync(this.file, 'utf8'); }
    catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
    try {
      const s = JSON.parse(raw);
      if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('not a JSON object');
      return s;
    } catch (e) {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const broken = `${this.file}.broken-${stamp}`;
      let kept = false;
      try { fs.renameSync(this.file, broken); kept = true; } catch { /* best effort */ }
      console.warn(`state.json is damaged (${e.message}).` + (kept ? ` Kept a copy as ${path.basename(broken)} and started fresh.` : ' Could not keep a copy; starting fresh.'));
      return {};
    }
  }
  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Store };
