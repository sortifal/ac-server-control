'use strict';
// Assetto Corsa data.acd packer: the same thing as Content Manager's "Pack data".
// Format and key derivation follow acd-py (github.com/philippkosarev/acd).
// The key comes from the car folder name, so a data.acd only works in a folder of that name.

const fs = require('fs');
const path = require('path');

// Python semantics: arbitrary-size ints (BigInt) and floor modulo
const pymod = (a, n) => ((a % n) + n) % n;

function cryptKey(carId) {
  const b = [...Buffer.from(String(carId).toLowerCase(), 'utf8')];
  const L = b.length;
  const parts = [];
  parts.push(b.reduce((a, x) => a + x, 0));                                       // 1
  let big = 0n;
  for (let i = 0; i < L - 1; i += 2) big = big * BigInt(b[i]) - BigInt(b[i + 1]); // 2
  parts.push(Number(((big % 256n) + 256n) % 256n));
  let n = 0;
  for (let i = 1; i < L - 3; i += 3) { n *= b[i]; n = Math.trunc(n / (b[i + 1] + 27)); n -= 27 + b[i - 1]; } // 3
  parts.push(n);
  n = 131; for (let i = 1; i < L; i++) n -= b[i]; parts.push(n);                    // 4
  big = 66n;
  for (let i = 1; i < L - 4; i += 4) big = big * BigInt(b[i] + 15) * BigInt(b[i - 1] + 15) + 22n; // 5
  parts.push(Number(big % 256n));
  n = 101; for (let i = 0; i < L - 2; i += 2) n -= b[i]; parts.push(n);             // 6
  n = 171; for (let i = 0; i < L - 2; i += 2) n = n % b[i]; parts.push(n);          // 7
  n = 171; for (let i = 0; i < L - 1; i++) n = Math.trunc(n / b[i]) + b[i + 1]; parts.push(n); // 8
  return Buffer.from(parts.map(p => pymod(p, 256)).join('-'), 'utf8');
}

// entries: [[name, Buffer]] in the order to write (acd-py packs sorted file names)
function pack(entries, carId) {
  const key = cryptKey(carId);
  const out = [];
  for (const [name, data] of entries) {
    const nb = Buffer.from(name, 'utf8');
    const head = Buffer.alloc(4); head.writeUInt32LE(nb.length);
    const len = Buffer.alloc(4); len.writeUInt32LE(data.length);
    const enc = Buffer.alloc(data.length * 4);
    for (let i = 0; i < data.length; i++) enc[i * 4] = (data[i] + key[i % key.length]) & 255;
    out.push(head, nb, len, enc);
  }
  return Buffer.concat(out);
}

// Packs the top-level files of a car's data folder
function packDir(dataDir, carId) {
  const names = fs.readdirSync(dataDir, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return pack(names.map(n => [n, fs.readFileSync(path.join(dataDir, n))]), carId);
}

function unpack(buf, carId) {
  const key = cryptKey(carId);
  let o = 0; const out = {};
  if (buf.length >= 4 && buf.readInt32LE(0) === -1111) o = 8;
  while (o < buf.length) {
    const kl = buf.readUInt32LE(o); o += 4;
    const name = buf.toString('utf8', o, o + kl); o += kl;
    const vl = buf.readUInt32LE(o); o += 4;
    const v = Buffer.alloc(vl);
    for (let i = 0; i < vl; i++) v[i] = (buf[o + i * 4] - key[i % key.length] + 256) & 255;
    o += vl * 4; out[name] = v;
  }
  return out;
}

module.exports = { cryptKey, pack, packDir, unpack };
