'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../lib/server');

const ROOT = path.join(__dirname, '..');
const ORIGIN = 'https://browser.example.com';
const PASSWORD = 'correct-horse-battery-staple';
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

function upstreamServer() {
  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': ['session=abc; Path=/; HttpOnly', 'theme=dark; Path=/'], 'Content-Security-Policy': "default-src 'none'", 'X-Frame-Options': 'DENY' });
      return res.end('<html><head><title>Démo</title></head><body><a href="/next">next</a><img src="/img.png"></body></html>');
    }
    if (u.pathname === '/redir') { res.writeHead(302, { Location: '/target?x=1' }); return res.end(); }
    if (u.pathname === '/evil') { res.writeHead(302, { Location: 'http://127.0.0.1/admin' }); return res.end(); }
    if (u.pathname === '/echo') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      return req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ method: req.method, body: Buffer.concat(chunks).toString(), cookie: req.headers.cookie || '', origin: req.headers.origin || '', fwd: req.headers['x-forwarded-for'] || '', custom: req.headers['x-csrf-token'] || '' })); });
    }
    if (u.pathname === '/style.css') {
      res.writeHead(200, { 'Content-Type': 'text/css', 'Content-Encoding': 'gzip' });
      return res.end(zlib.gzipSync('body{background:url(/bg.png)}'));
    }
    if (u.pathname === '/latin1') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(Buffer.from('<html><head><meta charset="iso-8859-1"></head><body>café</body></html>', 'latin1'));
    }
    if (u.pathname === '/img.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=60' });
      return res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('nope');
  });
}

async function setup(t, { resolvePublic = async () => '127.0.0.1', root = ROOT, extraEnv = {} } = {}) {
  const upstream = upstreamServer();
  const upPort = await listen(upstream);
  const env = { NODEBROWSER_ORIGIN: ORIGIN, NODEBROWSER_PASSWORD: PASSWORD, NODEBROWSER_SESSION_SECRET: 'x'.repeat(40), NODEBROWSER_PROXY_ENABLED: '1', NODEBROWSER_ALLOWED_HOSTS: 'www.demo-site.com', ...extraEnv };
  for (const k of Object.keys(extraEnv)) if (extraEnv[k] === undefined) delete env[k];
  const app = createApp({ root, env, engineOptions: { resolvePublic, ports: [upPort] } });
  const server = http.createServer(app.handler);
  const port = await listen(server);
  t.after(() => { server.close(); upstream.close(); app.engine.close(); server.closeAllConnections(); upstream.closeAllConnections(); });
  const base = 'http://127.0.0.1:' + port;
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const info = await login.json();
  const site = 'http://www.demo-site.com:' + upPort;
  return { base, cookie, key: info.key, site, p: (u) => base + '/p/' + info.key + '/' + u };
}

test('login is required and proxy key is checked', async (t) => {
  const { base, cookie, key } = await setup(t);
  assert.equal((await fetch(base + '/api/settings')).status, 401);
  assert.equal((await fetch(base + '/api/settings', { headers: { cookie } })).status, 200);
  assert.equal((await fetch(base + '/p/' + key.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')) + '/https://www.demo-site.com/')).status, 401);
  const bad = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: '{"password":"wrong"}' });
  assert.equal(bad.status, 401);
  assert.equal((await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.com' }, body: '{}' })).status, 403);
  await fetch(base + '/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, cookie }, body: '{}' });
  assert.equal((await fetch(base + '/api/settings', { headers: { cookie } })).status, 401, 'revoked at logout');
  assert.equal((await fetch(base + '/p/' + key + '/https://www.demo-site.com/')).status, 401, 'proxy key revoked too');
});

test('HTML is rewritten, sandboxed and cookies kept server-side', async (t) => {
  const { p, site, key } = await setup(t);
  const res = await fetch(p(site + '/'));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /^sandbox allow-scripts/);
  assert.equal(res.headers.get('x-frame-options'), null);
  assert.equal(res.headers.get('set-cookie'), null);
  const html = await res.text();
  assert.match(html, new RegExp('href="/p/' + key.replace(/\./g, '\\.') + '/' + site.replace(/[.:/]/g, '\\$&') + '/next"'));
  assert.match(html, /<head><script>\(\(function \(C\)/);
  assert.match(html, /"cookies":"theme=dark"/, 'only non-HttpOnly cookies are visible to scripts');
  const echo = await fetch(p(site + '/echo'), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '1.2.3.4', 'X-CSRF-Token': 't1' }, body: 'q=hello' }).then((r) => r.json());
  assert.deepEqual(echo, { method: 'POST', body: 'q=hello', cookie: 'session=abc; theme=dark', origin: site, fwd: '', custom: 't1' });
});

test('redirects stay in the proxy and are validated', async (t) => {
  const { p, site, key } = await setup(t);
  const r = await fetch(p(site + '/redir'), { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/p/' + key + '/' + site + '/target?x=1');
  const evil = await fetch(p(site + '/evil'), { redirect: 'manual', headers: { 'sec-fetch-dest': 'iframe' } });
  assert.equal(evil.status, 502);
  assert.match(await evil.text(), /Redirection refusée/);
});

test('CSS gzip decoded and rewritten, charset converted, binaries streamed', async (t) => {
  const { p, site } = await setup(t);
  const css = await fetch(p(site + '/style.css'));
  assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
  assert.match(await css.text(), /url\("\/p\/[^"]+\/bg\.png"\)/);
  const latin = await fetch(p(site + '/latin1'));
  assert.match(await latin.text(), /café/);
  const img = await fetch(p(site + '/img.png'));
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal(img.headers.get('cache-control'), 'private, max-age=60');
  assert.deepEqual([...new Uint8Array(await img.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47]);
});

test('hosts outside the allowlist and private addresses are refused', async (t) => {
  const { p } = await setup(t, { resolvePublic: require('../lib/net').createResolver({ resolve4: async () => ['10.0.0.5'] }) });
  const other = await fetch(p('https://www.other-site.com/'));
  assert.equal(other.status, 400);
  assert.match(await other.text(), /liste autorisée/);
  const priv = await fetch(p('https://www.demo-site.com/'));
  assert.equal(priv.status, 502);
  assert.match(await priv.text(), /Destination réseau interdite/);
});

test('script cookies, preflight and lost paths', async (t) => {
  const { p, site, base, key } = await setup(t);
  const set = await fetch(p('__nb/cookie'), { method: 'POST', body: JSON.stringify({ url: site + '/', cookie: 'js=1; path=/' }) });
  assert.equal(set.status, 204);
  const echo = await fetch(p(site + '/echo')).then((r) => r.json());
  assert.match(echo.cookie, /js=1/);
  const pre = await fetch(p(site + '/echo'), { method: 'OPTIONS', headers: { Origin: 'null', 'Access-Control-Request-Headers': 'x-csrf-token' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), 'null');
  assert.equal(pre.headers.get('access-control-allow-headers'), 'x-csrf-token');
  const lost = await fetch(base + '/search?q=1', { headers: { 'sec-fetch-dest': 'iframe' } });
  assert.match(lost.headers.get('content-security-policy'), /^sandbox allow-scripts;/);
  assert.match(await lost.text(), /type:"lost"/);
  assert.ok(key);
});

test('engine can be switched from the settings (written to .env)', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nodebrowser-app-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.symlinkSync(path.join(ROOT, 'public'), path.join(root, 'public'));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(root, 'package.json'));
  require('../lib/config').initialize(root, ORIGIN, {});
  const env = fs.readFileSync(path.join(root, '.env'), 'utf8');
  const password = /NODEBROWSER_PASSWORD=(\w+)/.exec(env)[1];
  const app = createApp({ root, env: {}, engineOptions: { ports: [] } });
  const server = http.createServer(app.handler);
  const port = await listen(server);
  t.after(() => { server.close(); app.engine.close(); });
  const base = 'http://127.0.0.1:' + port;
  const post = (route, data, cookie) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(data) });
  const login = await post('/api/login', { password });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await login.json()).enabled, false);
  assert.equal((await post('/api/settings/engine', { enabled: true, hosts: 'not a host!' }, cookie)).status, 400);
  const r = await post('/api/settings/engine', { enabled: true, hosts: '*' }, cookie).then((x) => x.json());
  assert.equal(r.engine.enabled, true);
  assert.match(fs.readFileSync(path.join(root, '.env'), 'utf8'), /^NODEBROWSER_ALLOWED_HOSTS=\*$[\s\S]*^NODEBROWSER_PROXY_ENABLED=1$/m);
  assert.equal(fs.statSync(path.join(root, '.env')).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(path.join(root, '.env'), 'utf8'), new RegExp('NODEBROWSER_PASSWORD=' + password));
});
