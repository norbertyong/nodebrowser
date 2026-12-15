'use strict';
// Browser engine: forwards a request from the sandboxed tab to the remote
// site, then rewrites HTML/CSS (or streams other content unchanged).
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream');
const { UserError, validateURL, createResolver, pinnedLookup } = require('./net');
const { rewriteHTML, rewriteCSS } = require('./rewrite');
const { rewriteJS } = require('./jsrewrite');

const MAX_REWRITE = 8 * 1024 * 1024; // HTML or CSS kept in memory to be rewritten
const MAX_STREAM = 512 * 1024 * 1024; // images, scripts, video, downloads
const MAX_UPLOAD = 16 * 1024 * 1024; // form posts and uploads
const TIMEOUT = 30000;
const MAX_SOCKETS = 64; // open WebSocket connections per process
const MAX_SOCKETS_SESSION = 24;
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

// Other response headers of the site (X-Request-Id, X-Total-Count, custom
// application headers…) are passed through, except the ones that would act on
// NodeBrowser itself, carry addresses, or that the engine sets on its own.
const KEEP_OUT = new Set(['set-cookie', 'set-cookie2', 'location', 'content-location', 'refresh', 'link', 'x-frame-options',
  'content-security-policy', 'content-security-policy-report-only', 'x-content-security-policy', 'x-webkit-csp',
  'strict-transport-security', 'public-key-pins', 'public-key-pins-report-only', 'expect-ct', 'alt-svc', 'clear-site-data',
  'connection', 'keep-alive', 'transfer-encoding', 'trailer', 'upgrade', 'te', 'www-authenticate', 'origin-agent-cluster',
  'permissions-policy', 'feature-policy', 'document-policy', 'referrer-policy', 'report-to', 'reporting-endpoints', 'nel',
  'service-worker-allowed', 'sourcemap', 'x-sourcemap', 'x-xss-protection', 'x-dns-prefetch-control', 'accept-ch', 'critical-ch',
  'speculation-rules', 'set-login', 'supports-loading-mode', 'timing-allow-origin', 'server', 'x-powered-by', ...PASS_RESPONSE]);
const KEEP_OUT_PREFIX = /^(access-control-|cross-origin-|proxy-|x-passenger|x-runtime|cf-|:)/;
function siteHeaders(h, out) {
  for (const k of Object.keys(h)) {
    if (KEEP_OUT.has(k) || KEEP_OUT_PREFIX.test(k) || out[k] !== undefined) continue;
    out[k] = h[k];
  }
  // Scripts may read them, also with credentials: '*' alone does not cover that case.
  const exposed = Object.keys(out).filter((k) => !/^(content-security-policy|referrer-policy|access-control-|cross-origin-|vary$)/.test(k));
  out['access-control-expose-headers'] = [...exposed, '*'].join(', ');
}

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

// Runs first in every proxied worker script: keeps the worker's own requests in NodeBrowser.
function workerHeader(prefix) {
  return '(function(P){var O=location.origin,F=O+P;'
    + 'function rb(){var h=location.href;return h.indexOf(F)===0?h.slice(F.length).replace(/^(https?:)\\/(?!\\/)/i,"$1//"):null}'
    + 'function w(u){try{u=String(u);if(/^(data|blob):/i.test(u))return u;var a=new URL(u,location.href);'
    + 'if(a.origin===O){if(a.pathname.indexOf(P)===0)return a.href;a=new URL(a.pathname+a.search+a.hash,rb())}'
    + 'if(a.protocol!=="http:"&&a.protocol!=="https:")return u;return F+a.href}catch(e){return u}}'
    + 'var f=self.fetch;if(f)self.fetch=function(i,o){try{if(i&&typeof i==="object"&&"url"in i&&!(i instanceof URL)){var t=w(i.url);if(t!==i.url)i=new Request(t,i)}else i=w(i)}catch(e){}return f.call(this,i,o)};'
    + 'var X=self.XMLHttpRequest&&XMLHttpRequest.prototype.open;if(X)XMLHttpRequest.prototype.open=function(m,u){var a=[].slice.call(arguments);a[1]=w(u);return X.apply(this,a)};'
    + 'var I=self.importScripts;if(I)self.importScripts=function(){return I.apply(self,[].map.call(arguments,w))};'
    + 'if(!self.__nb$)Object.defineProperty(self,"__nb$",{writable:true,value:{g:function(o,k){return o==null?void 0:o[k]},v:function(k){return self[k]},'
    + 's:function(o,v){return o==null?(self.location=v):(o.location=v)},u:function(x){return/^\\//.test(String(x))&&!/^\\/\\//.test(String(x))?w(x):x},'
    + 'pm:function(o){return o.postMessage.apply(o,[].slice.call(arguments,1))}}})'
    + '})(' + JSON.stringify(prefix) + ');\n';
}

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
    const dest = String(req.headers['sec-fetch-dest'] || '');
    const html = /^(text\/html|application\/xhtml\+xml)/.test(type) && dest !== 'script' && dest !== 'worker' && dest !== 'sharedworker';
    const css = /^text\/css/.test(type);
    const worker = dest === 'worker' || dest === 'sharedworker';
    const js = !html && !css && (/(java|ecma)script/.test(type) || (worker && !/^(text\/html|application\/json)/.test(type)));
    const empty = req.method === 'HEAD' || status === 204 || status === 304;
    const large = Number(h['content-length'] || 0) > MAX_REWRITE;
    const stream = (html || css || (js && !large)) && !empty ? decoder(upRes) : null;
    if (stream) {
      const buf = await readLimited(stream, MAX_REWRITE);
      const text = decodeText(buf, type);
      let body;
      if (html) body = rewriteHTML(text, url, { prefix, inject: shimTag(prefix, url, jar) });
      else if (css) body = rewriteCSS(text, url, prefix);
      else body = rewriteJS(text, { kind: 'script', base: url.href, prefix, header: worker ? workerHeader(prefix) : '' });
      for (const k of ['content-language', 'retry-after', 'date']) if (h[k]) out[k] = h[k];
      if (js) {
        // Rewritten scripts can be cached by the user's browser like the originals.
        for (const k of ['etag', 'last-modified', 'expires']) if (h[k]) out[k] = h[k];
        out['cache-control'] = h['cache-control'] ? String(h['cache-control']).replace(/\bpublic\b/gi, 'private') : 'private, no-cache';
      }
      out['content-type'] = (html ? 'text/html' : css ? 'text/css' : 'text/javascript') + '; charset=utf-8';
      siteHeaders(h, out);
      res.writeHead(status, out);
      return res.end(body);
    }

    for (const k of PASS_RESPONSE) if (h[k] !== undefined) out[k] = h[k];
    // Cacheable resources stay cacheable, but only in the user's browser (addresses carry the session key).
    out['cache-control'] = h['cache-control'] || h.etag || h['last-modified']
      ? String(h['cache-control'] || 'private, no-cache').replace(/\bpublic\b/gi, 'private') : 'private, no-store';
    out.vary = ['Origin', h.vary].filter(Boolean).join(', ');
    siteHeaders(h, out);
    // Live streams (EventSource) may stay quiet longer than a normal response.
    if (/^text\/event-stream/.test(type) && upRes.socket) upRes.socket.setTimeout(10 * 60000);
    res.writeHead(status, out);
    if (empty) { upRes.resume(); return res.end(); }
    let size = 0;
    await new Promise((resolve) => {
      upRes.on('data', (c) => { size += c.length; if (size > MAX_STREAM) upRes.destroy(new UserError('Fichier trop volumineux.')); });
      pipeline(upRes, res, () => resolve());
    });
  }

  // ---- WebSocket (/p/<key>/wss://host/path): the tunnel is checked like any request, then piped.
  const sockets = new Map(); // sid -> open count
  let socketCount = 0;
  function refuse(socket, code) {
    if (socket.destroyed) return;
    socket.end('HTTP/1.1 ' + code + ' ' + (http.STATUS_CODES[code] || '') + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  }
  function upgrade(req, socket, head, { sid, rest }) {
    socket.on('error', () => socket.destroy());
    const target = rest.replace(/^(wss?:)\/(?!\/)/i, '$1//');
    if (!/^wss?:\/\//i.test(target) || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') return refuse(socket, 400);
    let url;
    try { url = check(target.replace(/^ws/i, 'http')); } catch { return refuse(socket, 403); }
    if (socketCount >= MAX_SOCKETS || (sockets.get(sid) || 0) >= MAX_SOCKETS_SESSION) return refuse(socket, 429);
    const jar = jars.get(sid);
    const headers = {};
    for (const k of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-protocol', 'accept-language', 'pragma', 'cache-control']) {
      if (req.headers[k] !== undefined) headers[k] = req.headers[k];
    }
    headers.connection = 'Upgrade';
    headers.upgrade = 'websocket';
    headers.origin = url.origin;
    headers['user-agent'] = userAgent || req.headers['user-agent'] || DEFAULT_UA;
    const cookie = jar.header(url);
    if (cookie) headers.cookie = cookie;
    const transport = url.protocol === 'https:' ? https : http;
    const up = transport.request(url, { method: 'GET', headers, agent: false, lookup, timeout: TIMEOUT });
    let open = false;
    const release = () => {
      if (!open) return;
      open = false;
      socketCount--;
      const n = (sockets.get(sid) || 1) - 1;
      if (n > 0) sockets.set(sid, n); else sockets.delete(sid);
    };
    up.on('timeout', () => up.destroy());
    up.on('error', () => refuse(socket, 502));
    up.on('response', (r) => { r.resume(); refuse(socket, r.statusCode === 101 ? 502 : r.statusCode || 502); });
    up.on('upgrade', (upRes, upSocket, upHead) => {
      if (socket.destroyed) { upSocket.destroy(); return; }
      if (upRes.headers['set-cookie']) jar.setAll(upRes.headers['set-cookie'], url);
      const lines = ['HTTP/1.1 101 Switching Protocols'];
      for (let i = 0; i < upRes.rawHeaders.length; i += 2) {
        const k = upRes.rawHeaders[i].toLowerCase();
        if (k === 'set-cookie' || k === 'content-security-policy') continue;
        lines.push(upRes.rawHeaders[i] + ': ' + String(upRes.rawHeaders[i + 1]).replace(/[\r\n]/g, ''));
      }
      socket.write(lines.join('\r\n') + '\r\n\r\n');
      if (upHead && upHead.length) socket.write(upHead);
      if (head && head.length) upSocket.write(head);
      open = true;
      socketCount++;
      sockets.set(sid, (sockets.get(sid) || 0) + 1);
      upSocket.setTimeout(0);
      socket.setTimeout(0);
      upSocket.setKeepAlive(true, 30000);
      upSocket.on('error', () => socket.destroy());
      // HTTP sockets allow half-open connections: an end on either side closes the tunnel.
      const shut = () => { release(); socket.destroy(); upSocket.destroy(); };
      upSocket.on('close', shut);
      socket.on('close', shut);
      upSocket.on('end', () => socket.end(shut));
      socket.on('end', () => upSocket.end(shut));
      upSocket.pipe(socket);
      socket.pipe(upSocket);
    });
    up.end();
  }

  return { handle, upgrade, close: () => { agents['http:'].destroy(); agents['https:'].destroy(); } };
}

module.exports = { createEngine, charsetOf, workerHeader, SANDBOX };
