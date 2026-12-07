'use strict';
// Admin login: "Login with Discord" (the same provider as your Pelican panel),
// then Pelican decides who is allowed in.
//
// 1. Discord OAuth2 gives us the Discord id, name and verified e-mail.
// 2. With a Pelican *Application* API key we find the matching Pelican user
//    (linked Discord id if the API exposes it, otherwise the verified e-mail).
// 3. Access is granted if that user is a Pelican root admin, the owner of the
//    AC server, or a subuser of it with the required permission (default: control.restart).
// Access is re-checked every few minutes, so removing someone in Pelican locks them out.

const crypto = require('crypto');

class PelicanSSO {
  constructor(env) {
    this.clientId = env.DISCORD_CLIENT_ID || '';
    this.clientSecret = env.DISCORD_CLIENT_SECRET || '';
    this.publicUrl = normalizeUrl(env.PUBLIC_URL);
    this.publicUrlInput = (env.PUBLIC_URL || '').trim();
    this.panel = (env.PELICAN_URL || '').replace(/\/+$/, '');
    this.appKey = String(env.PELICAN_APP_API_KEY || '').trim().replace(/^["'`]+|["'`]+$/g, '').trim();
    this.serverId = env.PELICAN_SERVER_ID || '';
    this.permission = env.ADMIN_REQUIRED_PERMISSION || 'control.restart';
    this.allowIds = new Set((env.ADMIN_DISCORD_IDS || '').split(',').map(s => s.trim()).filter(Boolean));
    this.serverCache = null;
  }

  get enabled() { return !!(this.clientId && this.clientSecret && this.publicUrl); }
  get pelicanCheck() { return !!(this.panel && this.appKey && this.serverId); }
  get redirectUri() { return this.publicUrl + '/auth/discord/callback'; }

  authorizeUrl(state) {
    const q = new URLSearchParams({
      client_id: this.clientId, redirect_uri: this.redirectUri, response_type: 'code',
      scope: 'identify email', state, prompt: 'none',
    });
    return 'https://discord.com/oauth2/authorize?' + q;
  }

  async discordUser(code) {
    const tok = await fetch((process.env.DISCORD_API_BASE || 'https://discord.com') + '/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.clientId, client_secret: this.clientSecret, grant_type: 'authorization_code',
        code, redirect_uri: this.redirectUri,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!tok.ok) throw new Error('Discord token exchange failed (' + tok.status + ')');
    const { access_token } = await tok.json();
    const me = await fetch((process.env.DISCORD_API_BASE || 'https://discord.com') + '/api/users/@me', {
      headers: { Authorization: 'Bearer ' + access_token }, signal: AbortSignal.timeout(10000),
    });
    if (!me.ok) throw new Error('Could not read your Discord profile');
    const u = await me.json();
    return {
      discordId: u.id, name: u.global_name || u.username, email: u.verified ? u.email : null,
      avatar: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64` : null,
    };
  }

  async app(path) {
    const r = await fetch(this.panel + '/api/application' + path, {
      headers: { Authorization: 'Bearer ' + this.appKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Pelican Application API ${path} -> ${r.status}`);
    return r.json();
  }

  // Find the AC server's numeric id + owner + subusers
  async server() {
    if (this.serverCache && Date.now() - this.serverCache.at < 60000) return this.serverCache.data;
    let s = null;
    for (const f of ['uuid_short', 'uuidShort', 'identifier', 'uuid']) {
      const j = await this.app(`/servers?filter[${f}]=${encodeURIComponent(this.serverId)}&include=subusers`).catch(() => null);
      s = j && (j.data || []).find(x => [x.attributes.identifier, x.attributes.uuid_short, x.attributes.uuid].includes(this.serverId) || String(x.attributes.uuid || '').startsWith(this.serverId));
      if (s) break;
    }
    if (!s) { // fallback: walk the list
      for (let page = 1; page <= 20 && !s; page++) {
        const j = await this.app(`/servers?include=subusers&per_page=100&page=${page}`);
        if (!j || !j.data.length) break;
        s = j.data.find(x => [x.attributes.identifier, x.attributes.uuid_short].includes(this.serverId) || String(x.attributes.uuid || '').startsWith(this.serverId));
      }
    }
    if (!s) throw new Error(`Server "${this.serverId}" not found with the Application API key`);
    const a = s.attributes;
    const subs = ((a.relationships && a.relationships.subusers && a.relationships.subusers.data) || []).map(x => x.attributes);
    const data = { id: a.id, owner: a.user, subusers: subs };
    this.serverCache = { at: Date.now(), data };
    return data;
  }

  linkedDiscordId(u) {
    const o = u.oauth || u.oauth_providers || null;
    if (!o) return null;
    if (typeof o === 'object' && !Array.isArray(o)) return o.discord ? String(o.discord) : null;
    if (Array.isArray(o)) { const d = o.find(x => x && (x.provider === 'discord' || x.name === 'discord')); return d ? String(d.id || d.identifier || '') : null; }
    return null;
  }

  async findPelicanUser(d) {
    // 1. linked Discord account (if the API exposes it)
    for (let page = 1; page <= 20; page++) {
      const j = await this.app(`/users?per_page=100&page=${page}`);
      if (!j || !j.data.length) break;
      const hit = j.data.find(x => this.linkedDiscordId(x.attributes) === d.discordId);
      if (hit) return { user: hit.attributes, via: 'linked Discord account' };
      const meta = j.meta && j.meta.pagination;
      if (!meta || page >= meta.total_pages) break;
    }
    // 2. verified e-mail
    if (d.email) {
      const j = await this.app(`/users?filter[email]=${encodeURIComponent(d.email)}`);
      const hit = j && (j.data || []).find(x => String(x.attributes.email).toLowerCase() === d.email.toLowerCase());
      if (hit) return { user: hit.attributes, via: 'e-mail' };
    }
    return null;
  }

  // Returns { ok, role, reason, pelicanUser }
  async authorize(d) {
    if (this.allowIds.has(d.discordId)) return { ok: true, role: 'allowlist', pelicanUser: null };
    if (!this.pelicanCheck) return { ok: false, reason: 'Pelican check not configured (PELICAN_APP_API_KEY) and your Discord ID is not in ADMIN_DISCORD_IDS' };
    const found = await this.findPelicanUser(d);
    if (!found) return { ok: false, reason: 'No Pelican account is linked to this Discord account or its e-mail' };
    const u = found.user;
    const pelicanUser = { id: u.id, username: u.username, via: found.via };
    if (u.root_admin) return { ok: true, role: 'Pelican admin', pelicanUser };
    const srv = await this.server();
    if (srv.owner === u.id) return { ok: true, role: 'server owner', pelicanUser };
    const sub = srv.subusers.find(s => s.user_id === u.id);
    if (sub) {
      const perms = sub.permissions || [];
      if (perms.includes(this.permission) || perms.includes('*')) return { ok: true, role: 'subuser', pelicanUser };
      return { ok: false, reason: `You are a subuser of the server but lack the "${this.permission}" permission in Pelican`, pelicanUser };
    }
    return { ok: false, reason: 'Your Pelican account has no access to this Assetto Corsa server', pelicanUser };
  }
}

// Accepts "ac.example.com", " 'https://ac.example.com/' ", "https://ac.example.com/admin"...
// and returns "https://ac.example.com" (origin only), or '' if it can't be parsed.
function normalizeUrl(v) {
  let s = String(v || '').trim().replace(/^["'`]+|["'`]+$/g, '').trim();
  if (!s) return '';
  if (/^https?:(?!\/\/)/i.test(s)) return ''; // e.g. "https:/x"
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s.replace(/^\/+/, '');
  try {
    const u = new URL(s);
    if (!/^https?:$/.test(u.protocol) || !u.hostname) return '';
    return u.origin;
  } catch { return ''; }
}

const newState = () => crypto.randomBytes(16).toString('hex');

module.exports = { PelicanSSO, newState, normalizeUrl };
