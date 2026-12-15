'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

process.env.NODEBROWSER_UPDATE_SKIP_NPM = '1';
process.env.NODEBROWSER_UPDATE_REPO = 'owner/nodebrowser';
const updater = require('../lib/update/updater');
const files = require('../lib/update/files');

function write(root, rel, content) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), content);
}
const pkg = (v) => JSON.stringify({ name: 'nodebrowser', version: v });
const LOCK = JSON.stringify({ name: 'nodebrowser', version: '0', lockfileVersion: 3, packages: { '': { version: '0' } } });

function makeApp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nodebrowser-upd-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', pkg('0.2.0'));
  write(root, 'package-lock.json', LOCK);
  write(root, 'app.js', 'old app');
  write(root, 'lib/server.js', 'old server');
  write(root, 'lib/update/files.js', 'old files');
  write(root, 'lib/obsolete.js', 'stale');
  write(root, '.env', 'SECRET=keep');
  write(root, 'node_modules/dep/index.js', 'dep');
  return root;
}

function makeArchive(t, version, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodebrowser-arc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'nodebrowser');
  write(src, 'package.json', pkg(version));
  write(src, 'package-lock.json', LOCK.replace('"version":"0"', `"version":"${version}"`));
  write(src, 'app.js', 'new app');
  write(src, 'lib/server.js', 'new server');
  write(src, 'lib/update/files.js', 'new files');
  write(src, '.env', 'SECRET=overwritten');
  for (const [k, v] of Object.entries(extra)) write(src, k, v);
  const file = path.join(dir, `nodebrowser-v${version}.tar.gz`);
  execFileSync('tar', ['-czf', file, '-C', dir, 'nodebrowser']);
  return fs.readFileSync(file);
}

async function fakeGitHub(t, archive, version, { checksum } = {}) {
  const sha = checksum || crypto.createHash('sha256').update(archive).digest('hex');
  const server = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    if (req.url.startsWith('/repos/owner/nodebrowser/releases')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([
        { tag_name: 'v0.2.5', draft: false, prerelease: true, assets: [] },
        { tag_name: `v${version}`, draft: false, prerelease: true, html_url: 'x', body: 'Notes', assets: [
          { name: `nodebrowser-v${version}.tar.gz`, url: `${base}/assets/1`, size: archive.length },
          { name: `nodebrowser-v${version}.tar.gz.sha256`, url: `${base}/assets/2` },
        ] },
        { tag_name: 'v9.9.9', draft: true, assets: [] },
      ]));
    }
    if (req.url === '/assets/1') { res.writeHead(200); return res.end(archive); }
    if (req.url === '/assets/2') { res.writeHead(200); return res.end(`${sha}  nodebrowser-v${version}.tar.gz\n`); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  process.env.NODEBROWSER_UPDATE_API = `http://127.0.0.1:${server.address().port}`;
}

test('versions and release selection', () => {
  assert.equal(updater.compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(updater.compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(updater.pickLatest([{ tag_name: 'v0.3.0' }, { tag_name: 'v0.10.1' }, { tag_name: 'v2.0.0', draft: true }, { tag_name: 'nightly' }]).version, '0.10.1');
});

test('one-click update: verified, .env and node_modules kept, rollback available', async (t) => {
  const root = makeApp(t);
  process.env.NODEBROWSER_APP_ROOT = root;
  await fakeGitHub(t, makeArchive(t, '0.3.0'), '0.3.0');
  const latest = await updater.checkLatest({ force: true });
  assert.equal(latest.ok, true, latest.error);
  assert.equal(updater.updateAvailable(), '0.3.0');
  const { done } = updater.startUpdate('test', '0.3.0');
  const state = await done;
  assert.equal(state.status, 'restarting', state.message);
  assert.equal(fs.readFileSync(path.join(root, 'lib/server.js'), 'utf8'), 'new server');
  assert.equal(fs.readFileSync(path.join(root, '.env'), 'utf8'), 'SECRET=keep');
  assert.equal(fs.existsSync(path.join(root, 'lib/obsolete.js')), false);
  assert.equal(fs.existsSync(path.join(root, 'node_modules/dep/index.js')), true);
  // The new version fails to start: app.js puts the previous one back.
  assert.equal(files.rollbackFailedStart(root, new Error('boom')), true);
  assert.equal(fs.readFileSync(path.join(root, 'lib/server.js'), 'utf8'), 'old server');
  assert.equal(fs.readFileSync(path.join(root, 'lib/obsolete.js'), 'utf8'), 'stale');
  assert.equal(files.readState(root).status, 'rolled_back');
});

test('wrong checksum aborts without touching anything', async (t) => {
  const root = makeApp(t);
  process.env.NODEBROWSER_APP_ROOT = root;
  await fakeGitHub(t, makeArchive(t, '0.3.0'), '0.3.0', { checksum: 'a'.repeat(64) });
  await updater.checkLatest({ force: true });
  const state = await updater.startUpdate('test', '0.3.0').done;
  assert.equal(state.status, 'aborted');
  assert.match(state.message, /SHA-256/);
  assert.equal(fs.readFileSync(path.join(root, 'lib/server.js'), 'utf8'), 'old server');
});

test('archive with a path outside the folder is refused', async (t) => {
  const root = makeApp(t);
  process.env.NODEBROWSER_APP_ROOT = root;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodebrowser-evil-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  write(dir, 'nodebrowser/package.json', pkg('0.3.0'));
  const file = path.join(dir, 'evil.tar.gz');
  execFileSync('tar', ['-czf', file, '-C', dir, '-P', '--transform', 's,^nodebrowser/package.json,nodebrowser/../../escape.js,', 'nodebrowser/package.json']);
  await fakeGitHub(t, fs.readFileSync(file), '0.3.0');
  await updater.checkLatest({ force: true });
  const state = await updater.startUpdate('test', '0.3.0').done;
  assert.equal(state.status, 'aborted');
  assert.match(state.message, /Chemin suspect|incomplète|annonce/);
});

test('automatic update option applies a new release on the periodic check', async (t) => {
  const root = makeApp(t);
  process.env.NODEBROWSER_APP_ROOT = root;
  await fakeGitHub(t, makeArchive(t, '0.4.0'), '0.4.0');
  assert.equal(await updater.tick(), null, 'off by default');
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), 'old app');
  assert.equal(updater.setAuto(true).auto, true);
  const started = await updater.tick();
  assert.ok(started, 'update started');
  assert.equal((await started.done).status, 'restarting');
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), 'new app');
  assert.equal(updater.getStatus().settings.auto, true);
});
