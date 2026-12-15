'use strict';
// Server-side cookie jar: remote cookies never reach the user's browser, so
// sites can keep a login without ever touching NodeBrowser's own cookie.
// ProfileStore keeps one jar for the (single) NodeBrowser user, encrypted on
// disk, so site logins survive restarts, updates and new sessions.
const { StateFile } = require('./store');

const MAX_COOKIES = 600;
const MAX_VALUE = 4096;

function defaultPath(url) {
  const p = url.pathname;
  if (!p.startsWith('/') || p.lastIndexOf('/') === 0) return '/';
  return p.slice(0, p.lastIndexOf('/'));
}

function domainMatch(host, domain) {
  return host === domain || host.endsWith('.' + domain);
}

function pathMatch(reqPath, cookiePath) {
  if (reqPath === cookiePath) return true;
  if (!reqPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || reqPath[cookiePath.length] === '/';
}

class CookieJar {
  constructor() { this.cookies = []; this.onChange = null; }
  changed() { if (this.onChange) this.onChange(); }

  // header: one Set-Cookie value. Returns true if stored.
  set(header, url, { fromScript = false } = {}) {
    const parts = String(header).split(';');
    const first = parts.shift();
    const eq = first.indexOf('=');
    if (eq < 1 && !(eq === 0 && first.length > 1)) return false;
    const name = first.slice(0, Math.max(eq, 0)).trim();
    const value = first.slice(eq + 1).trim();
    if (!name || name.length + value.length > MAX_VALUE || /[\s;,]/.test(name)) return false;
    const host = url.hostname.toLowerCase();
    const c = { name, value, domain: host, hostOnly: true, path: defaultPath(url), secure: false, httpOnly: false, expires: null, created: Date.now() };
    for (const raw of parts) {
      const i = raw.indexOf('=');
      const key = (i === -1 ? raw : raw.slice(0, i)).trim().toLowerCase();
      const val = i === -1 ? '' : raw.slice(i + 1).trim();
      if (key === 'domain' && val) {
        const d = val.replace(/^\./, '').toLowerCase();
        if (!d.includes('.') || !domainMatch(host, d)) return false;
        c.domain = d; c.hostOnly = false;
      } else if (key === 'path' && val.startsWith('/')) c.path = val;
      else if (key === 'secure') c.secure = true;
      else if (key === 'httponly') c.httpOnly = true;
      else if (key === 'max-age' && /^-?\d+$/.test(val)) c.expires = Date.now() + Number(val) * 1000;
      else if (key === 'expires' && c.expires === null) {
        const t = Date.parse(val);
        if (!Number.isNaN(t)) c.expires = t;
      }
    }
    if (fromScript && c.httpOnly) return false;
    if (c.name.startsWith('__Secure-') || c.name.startsWith('__Host-')) {
      if (url.protocol !== 'https:') return false;
      c.secure = true;
    }
    const idx = this.cookies.findIndex((x) => x.name === c.name && x.domain === c.domain && x.path === c.path);
    if (idx !== -1) {
      if (fromScript && this.cookies[idx].httpOnly) return false;
      this.cookies.splice(idx, 1);
    }
    if (c.expires !== null && c.expires <= Date.now()) { if (idx !== -1) this.changed(); return false; } // deletion
    this.cookies.push(c);
    if (this.cookies.length > MAX_COOKIES) this.cookies.splice(0, this.cookies.length - MAX_COOKIES);
    this.changed();
    return true;
  }

  setAll(headers, url) {
    for (const h of [].concat(headers || [])) this.set(h, url);
  }

  matching(url, { includeHttpOnly = true } = {}) {
    const now = Date.now();
    const host = url.hostname.toLowerCase();
    this.cookies = this.cookies.filter((c) => c.expires === null || c.expires > now);
    return this.cookies
      .filter((c) => (c.hostOnly ? host === c.domain : domainMatch(host, c.domain))
        && pathMatch(url.pathname || '/', c.path)
        && (!c.secure || url.protocol === 'https:')
        && (includeHttpOnly || !c.httpOnly))
      .sort((a, b) => b.path.length - a.path.length || a.created - b.created);
  }

  header(url, options) {
    return this.matching(url, options).map((c) => (c.name ? c.name + '=' : '') + c.value).join('; ');
  }

  clear() { this.cookies = []; this.changed(); }

  stats() {
    const now = Date.now();
    const live = this.cookies.filter((c) => c.expires === null || c.expires > now);
    return { cookies: live.length, sites: new Set(live.map((c) => c.domain.split('.').slice(-2).join('.'))).size };
  }
}

const validCookie = (c) => c && typeof c.name === 'string' && typeof c.value === 'string' && typeof c.domain === 'string'
  && typeof c.path === 'string' && (c.expires === null || typeof c.expires === 'number');

// The NodeBrowser user's site cookies, kept in <app>/.data/cookies.bin.
class ProfileStore {
  constructor(root, key) {
    this.file = new StateFile(root, 'cookies.bin', { key, fallback: () => ({ cookies: [] }) });
    this.jar = new CookieJar();
    this.jar.onChange = () => this.schedule();
    this.timer = null;
    this.load(true);
  }
  load(force) {
    if (this.timer) return; // unsaved changes here win over the file
    if (this.file.refresh({ force })) {
      const list = this.file.value && Array.isArray(this.file.value.cookies) ? this.file.value.cookies : [];
      this.jar.cookies = list.filter(validCookie).slice(-MAX_COOKIES);
    }
  }
  get() { this.load(false); return this.jar; }
  schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), 300);
    if (this.timer.unref) this.timer.unref();
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    const now = Date.now();
    try { this.file.save({ cookies: this.jar.cookies.filter((c) => c.expires === null || c.expires > now) }); } catch (err) { console.error('cookies :', err.message); }
  }
  clear() { this.jar.cookies = []; this.flush(); }
  delete() { /* logging out of NodeBrowser keeps site logins (cleared from Réglages) */ }
}

// One jar per session, dropped after inactivity.
class JarStore {
  constructor({ idle = 8 * 3600 * 1000, max = 200 } = {}) { this.map = new Map(); this.idle = idle; this.max = max; }
  get(sid) {
    const now = Date.now();
    let entry = this.map.get(sid);
    if (!entry) {
      for (const [k, v] of this.map) if (v.last + this.idle < now) this.map.delete(k);
      if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
      entry = { jar: new CookieJar(), last: now };
      this.map.set(sid, entry);
    }
    entry.last = now;
    return entry.jar;
  }
  delete(sid) { this.map.delete(sid); }
}

module.exports = { CookieJar, JarStore, ProfileStore };
