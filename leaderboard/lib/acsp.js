'use strict';
// Assetto Corsa server UDP plugin protocol (acServer and compatible servers).
// The server sends events to UDP_PLUGIN_ADDRESS; requests go to UDP_PLUGIN_LOCAL_PORT.
// Numbers are little-endian. "str" = u8 length + bytes, "wstr" = u8 length + UTF-32LE chars.

const MSG = {
  NEW_SESSION: 50, NEW_CONNECTION: 51, CONNECTION_CLOSED: 52, CAR_UPDATE: 53, CAR_INFO: 54,
  END_SESSION: 55, VERSION: 56, CHAT: 57, CLIENT_LOADED: 58, SESSION_INFO: 59, ERROR: 60,
  LAP_COMPLETED: 73, CLIENT_EVENT: 130,
  // requests
  GET_CAR_INFO: 201, GET_SESSION_INFO: 204,
};
const SESSION_TYPES = { 1: 'practice', 2: 'qualifying', 3: 'race' };

class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  need(n) { if (this.o + n > this.b.length) throw new Error('packet too short'); }
  u8() { this.need(1); return this.b.readUInt8(this.o++); }
  u16() { this.need(2); const v = this.b.readUInt16LE(this.o); this.o += 2; return v; }
  u32() { this.need(4); const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  i32() { this.need(4); const v = this.b.readInt32LE(this.o); this.o += 4; return v; }
  f32() { this.need(4); const v = this.b.readFloatLE(this.o); this.o += 4; return v; }
  str() { const n = this.u8(); this.need(n); const v = this.b.toString('latin1', this.o, this.o + n); this.o += n; return v; }
  wstr() {
    const n = this.u8(); this.need(n * 4);
    let s = '';
    for (let i = 0; i < n; i++) { const cp = this.b.readUInt32LE(this.o + i * 4); s += cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''; }
    this.o += n * 4;
    return s;
  }
}

function parse(buf) {
  const r = new Reader(buf);
  const type = r.u8();
  switch (type) {
    case MSG.NEW_SESSION: case MSG.SESSION_INFO: {
      const s = { type: type === MSG.NEW_SESSION ? 'new_session' : 'session_info' };
      s.version = r.u8(); s.sessionIndex = r.u8(); s.currentSessionIndex = r.u8(); s.sessionCount = r.u8();
      s.serverName = r.wstr(); s.track = r.str(); s.layout = r.str(); s.name = r.str();
      s.sessionType = SESSION_TYPES[r.u8()] || 'other';
      s.minutes = r.u16(); s.laps = r.u16(); s.waitTime = r.u16();
      s.ambientTemp = r.u8(); s.roadTemp = r.u8(); s.weather = r.str(); s.elapsedMs = r.i32();
      return s;
    }
    case MSG.NEW_CONNECTION: case MSG.CONNECTION_CLOSED:
      return { type: type === MSG.NEW_CONNECTION ? 'new_connection' : 'connection_closed',
        name: r.wstr(), guid: r.wstr(), carId: r.u8(), car: r.str(), skin: r.str() };
    case MSG.CAR_INFO:
      return { type: 'car_info', carId: r.u8(), connected: r.u8() !== 0, car: r.wstr(), skin: r.wstr(),
        name: r.wstr(), team: r.wstr(), guid: r.wstr() };
    case MSG.LAP_COMPLETED: {
      const l = { type: 'lap_completed', carId: r.u8(), ms: r.u32(), cuts: r.u8(), standings: [] };
      const n = r.u8();
      for (let i = 0; i < n; i++) l.standings.push({ carId: r.u8(), ms: r.u32(), laps: r.u16(), finished: r.u8() !== 0 });
      try { l.grip = r.f32(); } catch { /* some servers omit it */ }
      return l;
    }
    case MSG.CLIENT_LOADED: return { type: 'client_loaded', carId: r.u8() };
    case MSG.END_SESSION: return { type: 'end_session', file: r.wstr() };
    case MSG.VERSION: return { type: 'version', version: r.u8() };
    case MSG.ERROR: return { type: 'error', message: r.wstr() };
    case MSG.CHAT: return { type: 'chat', carId: r.u8(), message: r.wstr() };
    default: return { type: 'other', id: type };
  }
}

const getCarInfo = carId => Buffer.from([MSG.GET_CAR_INFO, carId & 0xff]);
function getSessionInfo(index = -1) { const b = Buffer.alloc(3); b.writeUInt8(MSG.GET_SESSION_INFO, 0); b.writeInt16LE(index, 1); return b; }

// "csp/2144/../shutoko_x" -> "shutoko_x"
const cleanTrack = t => String(t || '').replace(/^csp\/\d+\/\.\.\//, '');

module.exports = { MSG, parse, getCarInfo, getSessionInfo, cleanTrack };
