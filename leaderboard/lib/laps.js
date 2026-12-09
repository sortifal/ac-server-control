'use strict';
// Lap storage: one JSON line per lap in data/laps.jsonl (append-only, survives restarts
// and track changes). Removals are appended as {"del": id}. Everything is indexed in memory.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class Laps {
  constructor(dir, { minMs = 20000 } = {}) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'laps.jsonl');
    this.minMs = minMs;
    this.laps = new Map();
    if (fs.existsSync(this.file)) {
      for (const line of fs.readFileSync(this.file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { const o = JSON.parse(line); if (o.del) this.laps.delete(o.del); else if (o.id) this.laps.set(o.id, o); } catch { /* skip a damaged line */ }
      }
    }
    this.out = fs.openSync(this.file, 'a');
  }
  append(o) { fs.writeSync(this.out, JSON.stringify(o) + '\n'); }

  // returns the stored lap, plus whether it beat the track record / the driver's best
  add({ track, layout, driver, guid, car, ms, cuts, session, unknown = false }) {
    const lap = { id: crypto.randomBytes(6).toString('hex'), at: Date.now(), track, layout: layout || '',
      driver: driver || 'Unknown driver', guid: guid || '', car: car || 'unknown', ms, cuts: cuts || 0,
      session: session || '', valid: (cuts || 0) === 0 && ms >= this.minMs && !unknown, unknown: !!unknown || undefined };
    const before = lap.valid ? this.board(track, layout) : [];
    const key = lap.guid || lap.driver;
    const mine = before.find(r => (r.guid || r.driver) === key);
    lap.record = lap.valid && (!before.length || ms < before[0].ms);
    lap.pb = lap.valid && !lap.record && (!mine || ms < mine.ms);
    this.laps.set(lap.id, lap); this.append(lap);
    return lap;
  }
  remove(id) { if (!this.laps.has(id)) return false; this.laps.delete(id); this.append({ del: id, at: Date.now() }); return true; }

  all() { return [...this.laps.values()]; }
  // best valid lap per driver (by Steam id, or name) on a track/layout, optionally for one car
  board(track, layout = '', car = null) {
    const best = new Map(), counts = new Map();
    for (const l of this.laps.values()) {
      if (l.track !== track || l.layout !== (layout || '') || !l.valid || (car && l.car !== car)) continue;
      const k = l.guid || l.driver;
      counts.set(k, (counts.get(k) || 0) + 1);
      const cur = best.get(k);
      if (!cur || l.ms < cur.ms || (l.ms === cur.ms && l.at < cur.at)) best.set(k, l);
    }
    const rows = [...best.values()].sort((a, b) => a.ms - b.ms || a.at - b.at);
    return rows.map((l, i) => ({ ...l, rank: i + 1, gap: l.ms - rows[0].ms, laps: counts.get(l.guid || l.driver) }));
  }
  tracks() {
    const m = new Map();
    for (const l of this.laps.values()) {
      const k = l.track + '\u0000' + l.layout;
      const t = m.get(k) || { track: l.track, layout: l.layout, laps: 0, valid: 0, drivers: new Set(), cars: new Set(), record: null, last: 0 };
      t.laps++; t.last = Math.max(t.last, l.at); t.drivers.add(l.guid || l.driver); t.cars.add(l.car);
      if (l.valid) { t.valid++; if (!t.record || l.ms < t.record.ms) t.record = l; }
      m.set(k, t);
    }
    return [...m.values()].map(t => ({ ...t, drivers: t.drivers.size, cars: [...t.cars].sort() }))
      .sort((a, b) => b.last - a.last);
  }
  recent(limit = 30) { return this.all().sort((a, b) => b.at - a.at).slice(0, limit); }
}

module.exports = { Laps };
