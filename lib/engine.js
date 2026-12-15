'use strict';
// Browser engine: forwards a request from the sandboxed tab to the remote
// site, then rewrites HTML/CSS (or streams other content unchanged).
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream');
const { UserError, validateURL, createResolver, pinnedLookup } = require('./net');
const { rewriteHTML, rewriteCSS } = require('./rewrite');

const MAX_REWRITE = 8 * 1024 * 1024; // HTML or CSS kept in memory to be rewritten
const MAX_STREAM = 512 * 1024 * 1024; // images, scripts, video, downloads
const MAX_UPLOAD = 16 * 1024 * 1024; // form posts and uploads
const TIMEOUT = 30000;
const DEFAULT_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

// Sandboxed: a proxied page can never run with NodeBrowser's own origin,
// even when its address is opened directly.
const SANDBOX = 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock allow-presentation allow-orientation-lock';

const DROP_REQUEST = new Set(['host', 'cookie', 'origin', 'referer', 'connection', 'keep-alive', 'te', 'trailer', 'transfer-encoding',
  'upgrade', 'accept-encoding', 'forwarded', 'via', 'x-real-ip', 'true-client-ip', 'cdn-loop', 'proxy-authorization', 'proxy-connection',
  'dnt', 'priority', 'http2-settings', 'expect']);
const DROP_REQUEST_PREFIX = /^(sec-fetch-|x-forwarded-|cf-|proxy-|x-passenger|!~)/;
const PASS_RESPONSE = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'last-modified',
  'expires', 'content-disposition', 'content-encoding', 'content-language', 'date', 'age', 'retry-after', 'vary'];

function decoder(res) {
  const enc = String(res.headers['content-encoding'] || 'identity').toLowerCase().trim();
  if (enc === 'identity' || enc === '') return res;
  let z;
  if (enc === 'gzip' || enc === 'x-gzip') z = zlib.createGunzip();
  else if (enc === 'deflate') z = zlib.createInflate();
  else if (enc === 'br') z = zlib.createBrotliDecompress();
  else return null;
  pipeline(res, z, () => {});
  return z;
}

function readLimited(stream, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    stream.on('data', (c) => {
      size += c.length;
      if (size > max) { stream.destroy(new UserError('Page trop volumineuse.')); return; }
      chunks.push(c);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

function charsetOf(type, buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return 'utf-8';
  if (buf[0] === 0xfe && buf[1] === 0xff) return 'utf-16be';
  if (buf[0] === 0xff && buf[1] === 0xfe) return 'utf-16le';
  const fromType = /charset\s*=\s*["']?([\w.:-]+)/i.exec(type);
  if (fromType) return fromType[1];
  const head = buf.subarray(0, 4096).toString('latin1');
  const meta = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head) || /@charset\s+"([\w.:-]+)"/i.exec(head);
  return meta ? meta[1] : 'utf-8';
}

function decodeText(buf, type) {
  try { return new TextDecoder(charsetOf(type, buf)).decode(buf); } catch { return new TextDecoder('utf-8').decode(buf); }
}

const escapeHTML = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const scriptJSON = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16));

function createEngine({ getHosts, resolvePublic = createResolver(), ports = [], shim, jars, userAgent }) {
  if (/<\/script/i.test(shim)) throw Error('shim.js ne doit pas contenir </script>.');
  const lookup = pinnedLookup(resolvePublic);
  const agents = {
    'http:': new http.Agent({ keepAlive: true, maxSockets: 8, maxTotalSockets: 128, timeout: TIMEOUT, lookup }),
    'https:': new https.Agent({ keepAlive: true, maxSockets: 8, maxTotalSockets: 128, timeout: TIMEOUT, lookup }),
  };
  const check = (value) => validateURL(value, getHosts(), { ports });

  function wantsDocument(req) {
    const dest = req.headers['sec-fetch-dest'];
    if (dest) return dest === 'document' || dest === 'iframe' || dest === 'frame';
    return /text\/html/.test(String(req.headers.accept || ''));
  }

  function baseHeaders(req) {
    const origin = req.headers.origin;
    const h = {
      'content-security-policy': SANDBOX,
      'referrer-policy': 'no-referrer',
      'access-control-allow-origin': origin === 'null' ? 'null' : '*',
      'access-control-expose-headers': '*',
      'cross-origin-resource-policy': 'cross-origin',
      'cache-control': 'private, no-store',
      vary: 'Origin',
    };
    if (origin === 'null') h['access-control-allow-credentials'] = 'true';
    return h;
  }

  function fail(req, res, status, message, url) {
    if (res.headersSent) { res.destroy(); return; }
    const headers = baseHeaders(req);
    if (!wantsDocument(req)) {
      headers['content-type'] = 'text/plain; charset=utf-8';
      res.writeHead(status, headers);
      res.end(message);
      return;
    }
    headers['content-type'] = 'text/html; charset=utf-8';
    res.writeHead(status, headers);
    const info = scriptJSON({ nb: 1, type: 'nav', kind: 'load', url: url || '', title: 'Page indisponible', error: message });
    res.end('<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Page indisponible</title>'
      + '<style>body{font:16px/1.5 system-ui,sans-serif;background:#f6f7fb;color:#1d2433;display:grid;place-items:center;min-height:90vh;margin:0}'
      + 'main{max-width:560px;padding:32px;background:#fff;border-radius:16px;box-shadow:0 10px 30px #0001}h1{font-size:22px;margin:0 0 8px}'
      + 'code{word-break:break-all;color:#5a6478}</style></head><body><main><h1>Impossible d’afficher la page</h1><p>'
      + escapeHTML(message) + '</p>' + (url ? '<p><code>' + escapeHTML(url) + '</code></p>' : '')
      + '</main><script>try{parent.postMessage(' + info + ',"*")}catch(e){}</script></body></html>');
  }

  function shimTag(prefix, url, jar) {
    const config = { prefix, url: url.href, cookies: jar.header(url, { includeHttpOnly: false }) };
    return '<script>(' + shim + ')(' + scriptJSON(config) + ');</script>';
  }

  async function internal(req, res, { sid, rest }) {
    if (rest === '__nb/cookie' && req.method === 'POST') {
      const body = await readLimited(req, 8192).catch(() => null);
      let data = null;
      try { data = JSON.parse(body.toString('utf8')); } catch { /* invalid */ }
      try {
        if (data && typeof data.cookie === 'string') jars.get(sid).set(data.cookie, check(String(data.url)), { fromScript: true });
      } catch { /* refused */ }
      res.writeHead(204, baseHeaders(req));
      return res.end();
    }
    return fail(req, res, 404, 'Ressource interne inconnue.');
  }

  async function handle(req, res, { sid, prefix, rest }) {
    if (rest.startsWith('__nb/')) return internal(req, res, { sid, rest });
    if (req.method === 'OPTIONS') {
      const h = baseHeaders(req);
      h['access-control-allow-methods'] = 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS';
      h['access-control-allow-headers'] = String(req.headers['access-control-request-headers'] || '*').slice(0, 2000);
      h['access-control-max-age'] = '600';
      res.writeHead(204, h);
      return res.end();
    }
    const target = rest.replace(/^(https?:)\/(?!\/)/i, '$1//');
    let url;
    try { url = check(target); } catch (err) { return fail(req, res, 400, err.message, target); }
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return fail(req, res, 405, 'Méthode non prise en charge.', url.href);

    const jar = jars.get(sid);
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!DROP_REQUEST.has(k) && !DROP_REQUEST_PREFIX.test(k)) headers[k] = v;
    }
    headers['user-agent'] = userAgent || req.headers['user-agent'] || DEFAULT_UA;
    headers['accept-encoding'] = 'gzip, deflate, br';
    headers.referer = url.origin + '/';
    if (req.method !== 'GET' && req.method !== 'HEAD') headers.origin = url.origin;
    const cookie = jar.header(url);
    if (cookie) headers.cookie = cookie;
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > MAX_UPLOAD) return fail(req, res, 413, 'Envoi trop volumineux.', url.href);

    await new Promise((done) => {
      const transport = url.protocol === 'https:' ? https : http;
      const up = transport.request(url, { method: req.method, headers, agent: agents[url.protocol], lookup, timeout: TIMEOUT }, (upRes) => {
        respond(req, res, upRes, { url, prefix, jar }).catch((err) => fail(req, res, 502, err instanceof UserError ? err.message : 'Réponse illisible du site distant.', url.href)).finally(done);
      });
      up.on('timeout', () => up.destroy(new UserError('Le site distant ne répond pas (délai dépassé).')));
      up.on('error', (err) => {
        fail(req, res, 502, err instanceof UserError ? err.message : 'Site distant injoignable (' + (err.code || 'erreur réseau') + ').', url.href);
        done();
      });
      res.on('close', () => { if (!res.writableFinished) up.destroy(); });
      if (req.method === 'GET' || req.method === 'HEAD') { up.end(); return; }
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_UPLOAD) { up.destroy(new UserError('Envoi trop volumineux.')); req.destroy(); }
      });
      req.pipe(up);
    });
  }

  async function respond(req, res, upRes, { url, prefix, jar }) {
    const status = upRes.statusCode || 502;
    const h = upRes.headers;
    if (h['set-cookie']) jar.setAll(h['set-cookie'], url);
    const out = baseHeaders(req);

    if ([301, 302, 303, 307, 308].includes(status) && h.location) {
      upRes.resume();
      let next;
      try { next = check(new URL(h.location, url).href); } catch (err) { return fail(req, res, 502, 'Redirection refusée : ' + err.message, url.href); }
      out.location = prefix + next.href;
      res.writeHead(status, out);
      return res.end();
    }

    const type = String(h['content-type'] || '').toLowerCase();
    const html = /^(text\/html|application\/xhtml\+xml)/.test(type);
    const css = /^text\/css/.test(type);
    const empty = req.method === 'HEAD' || status === 204 || status === 304;
    const stream = (html || css) && !empty ? decoder(upRes) : null;
    if (stream) {
      const buf = await readLimited(stream, MAX_REWRITE);
      const text = decodeText(buf, type);
      const body = html
        ? rewriteHTML(text, url, { prefix, inject: shimTag(prefix, url, jar) })
        : rewriteCSS(text, url, prefix);
      for (const k of ['content-language', 'retry-after', 'date']) if (h[k]) out[k] = h[k];
      out['content-type'] = (html ? 'text/html' : 'text/css') + '; charset=utf-8';
      res.writeHead(status, out);
      return res.end(body);
    }

    for (const k of PASS_RESPONSE) if (h[k] !== undefined) out[k] = h[k];
    // Cacheable resources stay cacheable, but only in the user's browser (addresses carry the session key).
    out['cache-control'] = h['cache-control'] || h.etag || h['last-modified']
      ? String(h['cache-control'] || 'private, no-cache').replace(/\bpublic\b/gi, 'private') : 'private, no-store';
    out.vary = ['Origin', h.vary].filter(Boolean).join(', ');
    res.writeHead(status, out);
    if (empty) { upRes.resume(); return res.end(); }
    let size = 0;
    await new Promise((resolve) => {
      upRes.on('data', (c) => { size += c.length; if (size > MAX_STREAM) upRes.destroy(new UserError('Fichier trop volumineux.')); });
      pipeline(upRes, res, () => resolve());
    });
  }

  return { handle, close: () => { agents['http:'].destroy(); agents['https:'].destroy(); } };
}

module.exports = { createEngine, charsetOf, SANDBOX };
