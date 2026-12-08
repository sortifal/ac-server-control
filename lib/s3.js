'use strict';
// Minimal S3 client (AWS Signature V4, path-style) for S3-compatible storage such
// as RustFS, MinIO or Garage. Used to publish client downloads for Content Manager.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');

const sha256 = d => crypto.createHash('sha256').update(d).digest('hex');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
const encPath = p => p.split('/').map(s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/');

function fileSha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', c => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

class S3 {
  constructor({ endpoint, bucket, accessKey, secretKey, region = 'us-east-1', publicUrl = '', prefix = '' }) {
    if (!endpoint || !bucket || !accessKey || !secretKey) throw new Error('S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY and S3_SECRET_KEY are required');
    let ep = String(endpoint).trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(ep)) ep = 'https://' + ep;
    this.endpoint = new URL(ep);
    this.bucket = String(bucket).trim();
    this.accessKey = String(accessKey).trim();
    this.secretKey = String(secretKey).trim();
    this.region = String(region || 'us-east-1').trim();
    this.prefix = String(prefix || '').trim().replace(/^\/+|\/+$/g, '');
    let pub = String(publicUrl || '').trim().replace(/\/+$/, '');
    if (pub && !/^https?:\/\//i.test(pub)) pub = 'https://' + pub;
    this.publicBase = pub || `${this.endpoint.origin}${this.endpoint.pathname.replace(/\/$/, '')}/${encodeURIComponent(this.bucket)}`;
  }

  key(rel) { return (this.prefix ? this.prefix + '/' : '') + rel.replace(/^\/+/, ''); }
  publicUrl(key) { return this.publicBase + '/' + encPath(key); }

  objectUrl(key) {
    const base = this.endpoint.pathname.replace(/\/$/, '');
    return new URL(`${this.endpoint.origin}${base}/${encPath(this.bucket)}/${encPath(key)}`);
  }

  sign(method, url, headers, payloadHash) {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const date = amzDate.slice(0, 8);
    const h = { ...headers, host: url.host, 'x-amz-date': amzDate, 'x-amz-content-sha256': payloadHash };
    const names = Object.keys(h).map(k => k.toLowerCase()).sort();
    const lower = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
    const canonHeaders = names.map(n => `${n}:${lower[n]}\n`).join('');
    const signed = names.join(';');
    const query = [...url.searchParams].sort().map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
    const creq = [method, url.pathname, query, canonHeaders, signed, payloadHash].join('\n');
    const scope = `${date}/${this.region}/s3/aws4_request`;
    const sts = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(creq)].join('\n');
    let k = hmac('AWS4' + this.secretKey, date);
    k = hmac(k, this.region); k = hmac(k, 's3'); k = hmac(k, 'aws4_request');
    const sig = crypto.createHmac('sha256', k).update(sts).digest('hex');
    return { ...h, Authorization: `AWS4-HMAC-SHA256 Credential=${this.accessKey}/${scope}, SignedHeaders=${signed}, Signature=${sig}` };
  }

  request(method, url, headers, body) { // body: Buffer | ReadStream | undefined
    const lib = url.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
      const req = lib.request(url, { method, headers, timeout: 120000 }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('timeout', () => req.destroy(new Error('S3 request timed out')));
      req.on('error', reject);
      if (body && typeof body.pipe === 'function') { body.on('error', reject); body.pipe(req); }
      else req.end(body);
    });
  }

  static err(what, r) {
    const code = (r.body.match(/<Code>([^<]+)/) || [])[1], msg = (r.body.match(/<Message>([^<]+)/) || [])[1];
    return new Error(`${what}: HTTP ${r.status}${code ? ' ' + code : ''}${msg ? ' (' + msg + ')' : ''}`);
  }

  async putBuffer(key, buf, contentType = 'application/octet-stream') {
    const url = this.objectUrl(key);
    const headers = this.sign('PUT', url, { 'content-type': contentType, 'content-length': buf.length }, sha256(buf));
    const r = await this.request('PUT', url, headers, buf);
    if (r.status >= 300) throw S3.err('Upload ' + key, r);
    return this.publicUrl(key);
  }

  // Streams a file; onProgress(bytesSent, total)
  async putFile(key, file, { contentType = 'application/zip', onProgress } = {}) {
    const size = fs.statSync(file).size;
    if (size > 5 * 1024 ** 3) throw new Error(`${key} is over 5 GB, the limit for a single S3 upload`);
    const hash = await fileSha256(file);
    const url = this.objectUrl(key);
    const headers = this.sign('PUT', url, { 'content-type': contentType, 'content-length': size }, hash);
    const stream = fs.createReadStream(file);
    if (onProgress) { let sent = 0; stream.on('data', c => { sent += c.length; onProgress(sent, size); }); }
    const r = await this.request('PUT', url, headers, stream);
    if (r.status >= 300) throw S3.err('Upload ' + key, r);
    return this.publicUrl(key);
  }

  async del(key) {
    const url = this.objectUrl(key);
    const r = await this.request('DELETE', url, this.sign('DELETE', url, {}, sha256('')));
    if (r.status >= 300 && r.status !== 404) throw S3.err('Delete ' + key, r);
  }

  // Healthcheck: write a small object, read it back anonymously through the public URL, delete it.
  async check() {
    const key = this.key('.ac-panel-check.txt');
    const url = await this.putBuffer(key, Buffer.from('ok ' + Date.now()), 'text/plain');
    let pub;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
      pub = r.ok ? { ok: true } : { ok: false, detail: `public URL answered HTTP ${r.status}: make the bucket publicly readable (anonymous download)` };
    } catch (e) { pub = { ok: false, detail: 'public URL not reachable from the panel: ' + e.message }; }
    await this.del(key).catch(() => {});
    return { url, ...pub };
  }
}

function s3FromEnv(env) {
  if (!env.S3_ENDPOINT && !env.S3_BUCKET) return null;
  return new S3({ endpoint: env.S3_ENDPOINT, bucket: env.S3_BUCKET, accessKey: env.S3_ACCESS_KEY, secretKey: env.S3_SECRET_KEY,
    region: env.S3_REGION, publicUrl: env.S3_PUBLIC_URL, prefix: env.S3_PREFIX });
}

module.exports = { S3, s3FromEnv };
