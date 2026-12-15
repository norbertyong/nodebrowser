'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { decodeHTML } = require('entities');
const configMod = require('./config');
const { parseHosts, UserError } = require('./net');
const { createEngine } = require('./engine');
const { readPage } = require('./reader');
const { ProfileStore } = require('./cookies');
const { StateFile } = require('./store');
const updater = require('./update/updater');

const COOKIE = '__Host-nodebrowser';
const DURATION = 8 * 3600;
const APP_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; "
  + "base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'";
// Shown inside a tab when a page script navigates to a NodeBrowser path ("/search?q=…"):
// asks the NodeBrowser window to open that path on the current remote site instead.
const LOST_SCRIPT = 'parent.postMessage({nb:1,type:"lost",path:location.pathname+location.search+location.hash},"*")';
const LOST_PAGE = '<!doctype html><meta charset="utf-8"><title>…</title><script>' + LOST_SCRIPT + '</script>';
const LOST_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'sha256-" + crypto.createHash('sha256').update(LOST_SCRIPT).digest('base64') + "'";

const STATIC = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'application/javascript'],
  '/style.css': ['style.css', 'text/css'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
};

function createApp({ root = path.join(__dirname, '..'), env = process.env, engineOptions = {} } = {}) {
  let cfg = configMod.config(root, env);
  const origin = cfg.NODEBROWSER_ORIGIN;
  const password = cfg.NODEBROWSER_PASSWORD;
  const secret = cfg.NODEBROWSER_SESSION_SECRET;
  const engineState = { enabled: cfg.NODEBROWSER_PROXY_ENABLED === '1', hosts: parseHosts(cfg.NODEBROWSER_ALLOWED_HOSTS) };
  const version = updater.currentVersion(root);

  const publicDir = path.join(root, 'public');
  const files = {};
  for (const [route, [file, type]] of Object.entries(STATIC)) {
    files[route] = { body: fs.readFileSync(path.join(publicDir, file)), type };
  }
  const shim = fs.readFileSync(path.join(publicDir, 'shim.js'), 'utf8').replace(/^\s*\/\/.*$/gm, '').trim();
  const cookieKey = crypto.createHmac('sha256', secret).update('nodebrowser-cookies').digest();
  const jars = new ProfileStore(root, cookieKey);
  const engine = createEngine({ getHosts: () => engineState.hosts, shim, jars, ...engineOptions });
  const readerOptions = { resolvePublic: engineOptions.resolvePublic, ports: engineOptions.ports };

  // ---- Sessions (stateless signed tokens, revocable per process at logout)
  const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
  const equal = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));
  const sign = (s) => crypto.createHmac('sha256', secret).update(s).digest('hex');
  // Logouts are shared by every Passenger worker (and survive restarts).
  const revokedFile = new StateFile(root, 'revoked.json', { fallback: () => ({}) });
  revokedFile.refresh({ force: true });
  const isRevoked = (sid) => { revokedFile.refresh(); return Object.hasOwn(revokedFile.value || {}, sid); };
  function token() {
    const payload = crypto.randomBytes(24).toString('hex') + '.' + (Math.floor(Date.now() / 1000) + DURATION);
    return payload + '.' + sign(payload);
  }
  function verify(t, purpose) {
    const parts = String(t || '').split('.');
    if (parts.length !== 3 || !/^[a-f0-9]{48}$/.test(parts[0]) || !/^\d{10}$/.test(parts[1])) return null;
    const expected = purpose ? sign(purpose + '|' + parts[0] + '|' + parts[1]).slice(0, 40) : sign(parts[0] + '.' + parts[1]);
    if (!/^[a-f0-9]+$/.test(parts[2]) || parts[2].length !== expected.length) return null;
    if (Number(parts[1]) <= Date.now() / 1000 || !equal(parts[2], expected) || isRevoked(parts[0])) return null;
    return { sid: parts[0], exp: parts[1] };
  }
  function session(req) {
    const raw = String(req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(COOKIE + '='));
    return raw ? verify(raw.slice(COOKIE.length + 1)) : null;
  }
  // Capability used in tab addresses (/p/<key>/…): sandboxed pages cannot send
  // NodeBrowser's cookie, and this key opens nothing but the engine.
  const proxyKey = (s) => s.sid + '.' + s.exp + '.' + sign('proxy|' + s.sid + '|' + s.exp).slice(0, 40);
  function revoke(sid) {
    const now = Date.now();
    revokedFile.refresh({ force: true });
    const next = {};
    for (const [k, end] of Object.entries(revokedFile.value || {})) if (end > now) next[k] = end;
    if (Object.keys(next).length < 10000) next[sid] = now + DURATION * 1000;
    try { revokedFile.save(next); } catch (err) { console.error('déconnexion :', err.message); }
  }

  // ---- Limits (per Passenger worker)
  const limits = new Map();
  function limit(key, max, interval) {
    const now = Date.now();
    let v = limits.get(key);
    if (!v || v.end <= now) {
      if (limits.size >= 2000) for (const [k, x] of limits) if (x.end <= now) limits.delete(k);
      if (limits.size >= 2000) return false;
      v = { count: 0, end: now + interval };
      limits.set(key, v);
    }
    return ++v.count <= max;
  }
  let active = 0;
  const MAX_ACTIVE = 48;

  function json(res, status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
  }
  async function body(req) {
    if (String(req.headers['content-type'] || '').split(';')[0] !== 'application/json') throw new UserError('JSON requis.');
    let size = 0; const chunks = [];
    for await (const chunk of req) { size += chunk.length; if (size > 16384) throw new UserError('Requête trop grande.'); chunks.push(chunk); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new UserError('JSON invalide.'); }
  }
  const sessionInfo = (s) => ({
    authenticated: Boolean(s), enabled: engineState.enabled, version,
    key: s ? proxyKey(s) : undefined,
    updateAvailable: s ? updater.updateAvailable() : undefined,
  });
  function settings() {
    const ext = configMod.external(env);
    return {
      engine: {
        enabled: engineState.enabled, hosts: [...engineState.hosts].join(','),
        locked: ext.includes('NODEBROWSER_PROXY_ENABLED') || ext.includes('NODEBROWSER_ALLOWED_HOSTS'),
      },
      update: updater.getStatus(),
      cookies: jars.get().stats(),
    };
  }

  async function proxy(req, res, route) {
    const m = /^\/p\/([a-f0-9]{48}\.\d{10}\.[a-f0-9]{40})\/(.*)$/s.exec(req.url || '');
    const key = m && verify(m[1], 'proxy');
    res.removeHeader('X-Frame-Options');
    res.removeHeader('Content-Security-Policy');
    res.removeHeader('X-Content-Type-Options');
    if (!key) {
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Security-Policy': 'sandbox' });
      return res.end('Session expirée : rechargez NodeBrowser et reconnectez-vous.');
    }
    if (!engineState.enabled) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Security-Policy': 'sandbox' });
      return res.end('Moteur désactivé (Réglages > Moteur).');
    }
    if (!limit('engine-global', 6000, 60000) || !limit('engine:' + key.sid, 2400, 60000) || active >= MAX_ACTIVE) {
      res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '5', 'Content-Security-Policy': 'sandbox', 'Access-Control-Allow-Origin': '*' });
      return res.end('Trop de requêtes, réessayez dans un instant.');
    }
    active++;
    try {
      await engine.handle(req, res, { sid: key.sid, prefix: '/p/' + m[1] + '/', rest: m[2], route });
    } finally { active--; }
  }

  async function handler(req, res) {
    res.setHeader('Content-Security-Policy', APP_CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Cache-Control', 'no-store');
    const route = String(req.url || '').split('?')[0];
    try {
      if (route.startsWith('/p/')) return await proxy(req, res, route);
      if (req.method === 'GET' && Object.hasOwn(files, route)) {
        res.writeHead(200, { 'Content-Type': files[route].type + '; charset=utf-8' });
        return res.end(files[route].body);
      }
      if (req.method === 'GET' && route === '/health') return json(res, 200, { status: 'ok', version });
      if (req.method === 'GET' && route === '/api/session') return json(res, 200, sessionInfo(session(req)));
      if (req.method === 'GET' && !route.startsWith('/api/')) {
        const dest = req.headers['sec-fetch-dest'];
        if (dest === 'iframe' || dest === 'frame') {
          res.removeHeader('X-Frame-Options');
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': LOST_CSP });
          return res.end(LOST_PAGE);
        }
        return json(res, 404, { error: 'Page inconnue.' });
      }
      if (req.method === 'GET') {
        const s = session(req);
        if (!s) return json(res, 401, { error: 'Authentification requise.' });
        if (route === '/api/settings') return json(res, 200, settings());
        if (route === '/api/update') return json(res, 200, updater.getStatus());
        return json(res, 404, { error: 'Route inconnue.' });
      }
      if (req.method !== 'POST' || req.headers.origin !== origin) return json(res, 403, { error: 'Requête refusée.' });

      if (route === '/api/login') {
        if (!limit('login', 10, 60000)) return json(res, 429, { error: 'Trop de tentatives. Réessayez plus tard.' });
        const data = await body(req);
        if (typeof data.password !== 'string' || !equal(data.password, password)) return json(res, 401, { error: 'Identifiants invalides.' });
        const t = token();
        res.setHeader('Set-Cookie', COOKIE + '=' + t + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + DURATION);
        return json(res, 200, sessionInfo(verify(t)));
      }
      if (route === '/api/logout') {
        const s = session(req);
        if (s) revoke(s.sid);
        res.setHeader('Set-Cookie', COOKIE + '=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
        return json(res, 200, { ok: true });
      }
      const s = session(req);
      if (!s) return json(res, 401, { error: 'Authentification requise.' });
      const data = await body(req);

      if (route === '/api/read' || route === '/api/browse') {
        if (!engineState.enabled) return json(res, 503, { error: 'Moteur désactivé : activez-le dans Réglages.' });
        if (!limit('read:' + s.sid, 60, 60000) || active >= MAX_ACTIVE) return json(res, 429, { error: 'Quota de lecture atteint.' });
        active++;
        try {
          const result = await readPage(data.url, engineState.hosts, readerOptions);
          result.title = decodeHTML(result.title);
          return json(res, 200, result);
        } catch (err) {
          return json(res, 502, { error: err instanceof UserError ? err.message : 'Site distant indisponible.' });
        } finally { active--; }
      }
      if (route === '/api/cookies/clear') {
        jars.clear();
        return json(res, 200, settings());
      }
      if (route === '/api/settings/engine') {
        try {
          cfg = configMod.setEngine(root, { enabled: data.enabled === true, hosts: typeof data.hosts === 'string' ? data.hosts : undefined }, env);
        } catch (err) { return json(res, 400, { error: err.message }); }
        engineState.enabled = cfg.NODEBROWSER_PROXY_ENABLED === '1';
        engineState.hosts = parseHosts(cfg.NODEBROWSER_ALLOWED_HOSTS);
        return json(res, 200, settings());
      }
      if (route.startsWith('/api/update/')) {
        try {
          if (route === '/api/update/check') { await updater.checkLatest({ force: true }); return json(res, 200, updater.getStatus()); }
          if (route === '/api/update/start') { const { state } = updater.startUpdate('interface', String(data.version || '')); return json(res, 202, { state }); }
          if (route === '/api/update/undo') return json(res, 200, { state: updater.undoLast('interface') });
          if (route === '/api/update/auto') { updater.setAuto(data.enabled === true); return json(res, 200, updater.getStatus()); }
        } catch (err) {
          if (err instanceof updater.UpdateError) return json(res, err.status, { error: err.message });
          throw err;
        }
      }
      return json(res, 404, { error: 'Route inconnue.' });
    } catch (err) {
      if (!res.headersSent) json(res, err instanceof UserError ? 400 : 500, { error: err instanceof UserError ? err.message : 'Erreur interne.' });
      else res.destroy();
      if (!(err instanceof UserError)) console.error(err);
    }
  }

  // WebSocket requests from pages (/p/<key>/wss://…).
  function upgrade(req, socket, head) {
    const m = /^\/p\/([a-f0-9]{48}\.\d{10}\.[a-f0-9]{40})\/(.*)$/s.exec(req.url || '');
    const key = m && verify(m[1], 'proxy');
    if (!key || !engineState.enabled || !limit('engine-global', 6000, 60000) || !limit('engine:' + key.sid, 2400, 60000)) {
      socket.on('error', () => {});
      socket.end('HTTP/1.1 ' + (key ? '429 Too Many Requests' : '401 Unauthorized') + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    engine.upgrade(req, socket, head, { sid: key.sid, rest: m[2] });
  }

  return { handler, upgrade, engine, origin, flush: () => jars.flush() };
}

function createServer(options) {
  const app = createApp(options);
  const server = http.createServer(app.handler);
  server.on('upgrade', app.upgrade);
  server.requestTimeout = 0; // long downloads and video streams are allowed
  server.headersTimeout = 20000;
  server.keepAliveTimeout = 10000;
  server.on('close', () => { app.engine.close(); app.flush(); });
  process.once('exit', () => app.flush());
  try { updater.finalizeOnStartup(); } catch (err) { console.error('mise à jour :', err.message); }
  updater.start();
  return server;
}

module.exports = { createApp, createServer };
