'use strict';

// Mise à jour depuis l'interface (en un clic, ou automatique si l'option est activée).
// Même principe que nodessh :
//  1. la version visée est la dernière release GitHub et plus récente que celle installée ;
//  2. téléchargement de nodebrowser-vX.Y.Z.tar.gz et contrôle de son empreinte SHA-256 ;
//  3. extraction contrôlée (préfixe, chemins, version annoncée, fichiers indispensables) ;
//  4. sauvegarde du code actuel dans .updates/backups (3 dernières conservées) ;
//  5. remplacement des fichiers (jamais .env, node_modules/, tmp/, .updates/) ;
//  6. npm install si les dépendances ont changé ;
//  7. redémarrage par Passenger (tmp/restart.txt). Au démarrage, la nouvelle version
//     valide la mise à jour ; si elle ne démarre pas, app.js remet l'ancienne.
//
// CONTRAT pour les versions futures : archive préfixée « nodebrowser/ », app.js et
// lib/update/files.js sans dépendance, route GET /health ({ version }).

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const files = require('./files');
const { extractTarGz } = require('./tar');

const PREFIX = 'nodebrowser/';
const CACHE_HOURS = 6;
const KEEP_BACKUPS = 3;
const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
const LOCK_STALE_MS = 30 * 60 * 1000;
const REQUIRED = ['package.json', 'package-lock.json', 'app.js', 'lib/server.js', 'lib/update/files.js'];
const RE_ASSET = /^nodebrowser-v\d+\.\d+\.\d+\.tar\.gz$/;
const RE_VERSION = /^\d+\.\d+\.\d+$/;

class UpdateError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const appRoot = () => path.resolve(process.env.NODEBROWSER_APP_ROOT || path.join(__dirname, '..', '..'));
const repo = () => process.env.NODEBROWSER_UPDATE_REPO || 'norbertyong/nodebrowser';
const apiBase = () => (process.env.NODEBROWSER_UPDATE_API || 'https://api.github.com').replace(/\/$/, '');
const token = () => process.env.NODEBROWSER_UPDATE_TOKEN || null;
const updatesPath = (...p) => path.join(files.updatesDir(appRoot()), ...p);
const log = (event, data) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }));

// Version EN SERVICE dans ce processus (ne change pas quand les fichiers sont remplacés).
const running = new Map();
function currentVersion(root = appRoot()) {
  if (!running.has(root)) running.set(root, files.packageVersion(root));
  return running.get(root);
}

function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

// ---------- Réglages (option « mise à jour automatique ») ----------

function readSettings() {
  const s = files.readJsonFile(updatesPath('settings.json'), {}) || {};
  return { auto: s.auto === true };
}

function setAuto(enabled) {
  const file = updatesPath('settings.json');
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...readSettings(), auto: Boolean(enabled) }, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
  log('update.auto', { enabled: Boolean(enabled) });
  return readSettings();
}

// ---------- Dernière release ----------

function githubHeaders(accept) {
  const headers = { Accept: accept, 'User-Agent': 'nodebrowser-updater', 'X-GitHub-Api-Version': '2022-11-28' };
  if (token()) headers.Authorization = `Bearer ${token()}`;
  return headers;
}

// Les versions 0.x sont publiées en « pré-release » : /releases/latest les ignore,
// on prend donc la plus haute version publiée (hors brouillons).
function pickLatest(list) {
  let best = null;
  for (const rel of Array.isArray(list) ? list : []) {
    const version = String(rel.tag_name || '').replace(/^v/, '');
    if (rel.draft || !RE_VERSION.test(version)) continue;
    if (!best || compareVersions(version, best.version) > 0) best = { version, rel };
  }
  return best;
}

async function checkLatest({ force = false } = {}) {
  const cacheFile = updatesPath('latest.json');
  const cached = files.readJsonFile(cacheFile, null);
  if (!force && cached && Date.now() - cached.checkedAt < CACHE_HOURS * 3600000) return cached;

  const result = { checkedAt: Date.now(), ok: false, latest: null, url: null, notes: '', publishedAt: null, asset: null, checksum: null, error: null };
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo())) {
    result.error = 'Dépôt GitHub invalide (NODEBROWSER_UPDATE_REPO).';
  } else {
    try {
      const res = await fetch(`${apiBase()}/repos/${repo()}/releases?per_page=20`, {
        headers: githubHeaders('application/vnd.github+json'),
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 200) {
        const best = pickLatest(await res.json());
        if (!best) {
          result.error = 'Aucune release publiée.';
        } else {
          const data = best.rel;
          result.ok = true;
          result.latest = best.version;
          result.url = data.html_url || null;
          result.notes = String(data.body || '').slice(0, 8000);
          result.publishedAt = data.published_at || null;
          const assets = data.assets || [];
          const asset = assets.find((a) => RE_ASSET.test(a.name || ''));
          if (asset) {
            result.asset = { name: asset.name, url: asset.url, size: asset.size, digest: asset.digest || null };
            const sum = assets.find((a) => a.name === `${asset.name}.sha256`);
            if (sum) result.checksum = { url: sum.url };
          } else {
            result.error = 'Cette release ne contient pas d’archive nodebrowser-vX.Y.Z.tar.gz (publiée automatiquement depuis la v0.2.0).';
          }
        }
      } else if (res.status === 404) {
        result.error = token() ? 'Dépôt introuvable, ou le jeton n’y a pas accès.' : 'Dépôt introuvable. S’il est privé, définissez NODEBROWSER_UPDATE_TOKEN (jeton en lecture seule).';
      } else if (res.status === 401 || res.status === 403) {
        result.error = 'Accès refusé par GitHub (jeton invalide ou limite de requêtes atteinte).';
      } else {
        result.error = `GitHub a répondu HTTP ${res.status}.`;
      }
    } catch (err) {
      result.error = `GitHub injoignable : ${err.message}`;
    }
  }
  fs.writeFileSync(cacheFile, JSON.stringify(result, null, 2));
  return result;
}

function cachedLatest() {
  return files.readJsonFile(updatesPath('latest.json'), null);
}

function updateAvailable() {
  const l = cachedLatest();
  return Boolean(l && l.ok && l.asset && compareVersions(l.latest, currentVersion()) > 0) ? l.latest : null;
}

// ---------- État ----------

function writable(p) {
  try { fs.accessSync(p, fs.constants.W_OK); return true; } catch { return false; }
}

function requirements() {
  const root = appRoot();
  const passenger = files.runningUnderPassenger();
  return [
    { label: 'Fichiers de l’application modifiables', ok: writable(root) && writable(path.join(root, 'lib')), detail: root },
    { label: 'Dépôt GitHub des releases', ok: /^[\w.-]+\/[\w.-]+$/.test(repo()), detail: repo() },
    { label: 'Redémarrage automatique (Passenger)', ok: true, warn: !passenger, detail: passenger ? 'actif' : 'non détecté : redémarrez l’application après la mise à jour' },
  ];
}

function lockFile() { return updatesPath('update.lock'); }

function isLocked() {
  try { return Date.now() - fs.statSync(lockFile()).mtimeMs < LOCK_STALE_MS; } catch { return false; }
}

function acquireLock() {
  const file = lockFile();
  if (fs.existsSync(file) && !isLocked()) fs.rmSync(file, { force: true }); // verrou abandonné
  try {
    fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

function getStatus() {
  const root = appRoot();
  return {
    current: currentVersion(root),
    installed: files.packageVersion(root),
    repo: repo(),
    latest: cachedLatest(),
    updateAvailable: updateAvailable(),
    state: files.readState(root),
    history: files.readJsonFile(updatesPath('history.json'), []),
    requirements: requirements(),
    settings: readSettings(),
    running: isLocked(),
  };
}

// ---------- Mise à jour ----------

function startUpdate(actor, target) {
  const root = appRoot();
  const from = currentVersion(root);
  if (!RE_VERSION.test(String(target))) throw new UpdateError('Version cible invalide');
  const previous = files.readState(root);
  if (previous && previous.status === 'restarting' && files.packageVersion(root) !== from) {
    throw new UpdateError(`La v${previous.to} est installée mais pas encore démarrée : redémarrez l’application d’abord.`, 409);
  }
  if (!acquireLock()) throw new UpdateError('Une mise à jour est déjà en cours.', 409);
  const state = {
    id: crypto.randomBytes(6).toString('hex'),
    from,
    to: String(target),
    status: 'running',
    startedAt: new Date().toISOString(),
    startedBy: actor || null,
    steps: [],
    message: '',
  };
  files.writeState(root, state);
  log('update.start', { by: actor, from, to: state.to });
  const done = runUpdate(state).finally(() => fs.rmSync(lockFile(), { force: true }));
  return { state, done };
}

async function download(url, dest) {
  // Le jeton éventuel n'est envoyé qu'à l'API GitHub configurée.
  if (!String(url).startsWith(`${apiBase()}/`)) throw new Error('Adresse de l’archive inattendue.');
  const res = await fetch(url, {
    headers: githubHeaders('application/octet-stream'),
    redirect: 'follow', // GitHub redirige vers un lien signé
    signal: AbortSignal.timeout(5 * 60 * 1000),
  });
  if (!res.ok || !res.body) throw new Error(`Téléchargement impossible (HTTP ${res.status}).`);
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > MAX_ARCHIVE_BYTES) throw new Error('Archive anormalement volumineuse.');
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest));
  const size = fs.statSync(dest).size;
  if (size > MAX_ARCHIVE_BYTES) throw new Error(`Archive invalide (${size} octets).`);
  return size;
}

async function expectedSha256(release) {
  if (release.asset.digest && release.asset.digest.startsWith('sha256:')) return release.asset.digest.slice(7).toLowerCase();
  if (!release.checksum) return null;
  const tmp = updatesPath(`${release.asset.name}.sha256`);
  try {
    await download(release.checksum.url, tmp);
    const m = /^([a-f0-9]{64})\b/i.exec(fs.readFileSync(tmp, 'utf8').trim());
    return m ? m[1].toLowerCase() : null;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function rotateBackups() {
  const dir = updatesPath('backups');
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir)
    .filter((n) => n.startsWith('code-v'))
    .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const old of entries.slice(KEEP_BACKUPS)) fs.rmSync(path.join(dir, old.n), { recursive: true, force: true });
}

function appendHistory(entry) {
  const file = updatesPath('history.json');
  const history = files.readJsonFile(file, []);
  history.unshift(entry);
  fs.writeFileSync(file, JSON.stringify(history.slice(0, 30), null, 2));
}

async function runUpdate(state) {
  const root = appRoot();
  const t0 = Date.now();
  const staging = updatesPath(`staging-v${state.to}`);
  const archive = updatesPath(`nodebrowser-v${state.to}.tar.gz`);
  let codeBackup = null;
  let filesChanged = false;

  const step = (label, status = 'ok', detail = '') => {
    state.steps.push({ label, status, detail, t: Math.round((Date.now() - t0) / 100) / 10 });
    files.writeState(root, state);
  };

  try {
    // 1. Release
    const release = await checkLatest({ force: true });
    if (!release.ok) throw new Error(release.error || 'Release introuvable');
    if (release.latest !== state.to || !release.asset) {
      throw new Error(`La v${state.to} n’est pas (ou plus) la dernière release publiée, ou son archive est absente.`);
    }
    if (compareVersions(state.to, state.from) <= 0) throw new Error(`La v${state.to} n’est pas plus récente que la v${state.from} installée.`);
    step(`Release v${state.to} trouvée sur GitHub`);

    // 2. Téléchargement + empreinte (obligatoire)
    const expected = await expectedSha256(release);
    if (!expected) throw new Error('Empreinte SHA-256 de l’archive introuvable : mise à jour refusée.');
    const size = await download(release.asset.url, archive);
    const sha = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
    if (sha !== expected) throw new Error('Empreinte SHA-256 incorrecte : archive corrompue ou modifiée.');
    step('Archive téléchargée', 'ok', `${Math.round(size / 1024)} Ko, empreinte SHA-256 vérifiée`);

    // 3. Extraction contrôlée
    fs.rmSync(staging, { recursive: true, force: true });
    const newFiles = extractTarGz(archive, staging, { prefix: PREFIX, skip: (rel) => files.PROTECTED.has(rel.split('/')[0]) });
    const announced = files.packageVersion(staging);
    if (announced !== state.to) throw new Error(`L’archive annonce la v${announced} au lieu de la v${state.to}.`);
    for (const required of REQUIRED) {
      if (!newFiles.includes(required)) throw new Error(`Archive incomplète : ${required} manquant.`);
    }
    step('Archive contrôlée et décompressée', 'ok', `${newFiles.length} fichiers`);

    // 4. Sauvegarde du code
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
    codeBackup = path.join('backups', `code-v${state.from}-${stamp}`);
    const count = files.backupCode(root, updatesPath(codeBackup));
    state.codeBackup = codeBackup;
    rotateBackups();
    step('Sauvegarde du code créée', 'ok', `${count} fichiers (.env et vos réglages ne sont pas concernés)`);

    // 5. Remplacement des fichiers
    filesChanged = true;
    files.copyFiles(staging, root, newFiles);
    const removed = files.removeStale(root, newFiles);
    step('Fichiers remplacés', 'ok', `${newFiles.length} fichiers${removed ? `, ${removed} obsolète(s) supprimé(s)` : ''}`);

    // 6. Dépendances
    if (!files.sameDependencies(path.join(staging, 'package-lock.json'), path.join(updatesPath(codeBackup), 'package-lock.json'))) {
      files.installDependencies(root);
      step('Dépendances mises à jour (npm install)');
    } else {
      step('Dépendances inchangées');
    }

    // 7. Redémarrage
    const passenger = files.runningUnderPassenger();
    state.status = 'restarting';
    state.restartMode = passenger ? 'passenger' : 'manual';
    state.message = passenger
      ? `Redémarrage sur la v${state.to} en cours…`
      : `Fichiers de la v${state.to} installés : redémarrez l’application pour terminer.`;
    step(passenger ? 'Redémarrage demandé à Passenger' : 'Redémarrage manuel requis', passenger ? 'ok' : 'warn');
    log('update.installed', { by: state.startedBy, from: state.from, to: state.to });
    if (passenger) files.requestRestart(root);
  } catch (err) {
    state.message = err.message;
    step('Erreur', 'bad', err.message);
    if (filesChanged && codeBackup) {
      try {
        files.restoreCode(root, updatesPath(codeBackup));
        state.status = 'rolled_back';
        step(`Retour automatique à la v${state.from}`, 'ok', 'code et dépendances restaurés');
      } catch (rollbackError) {
        state.status = 'failed';
        step('Retour arrière impossible', 'bad', rollbackError.message);
      }
    } else {
      state.status = 'aborted';
    }
    state.finishedAt = new Date().toISOString();
    files.writeState(root, state);
    log(`update.${state.status}`, { by: state.startedBy, from: state.from, to: state.to, error: err.message });
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
    fs.rmSync(archive, { force: true });
  }
  return state;
}

// Au démarrage : valide une mise à jour en attente de redémarrage.
function finalizeOnStartup() {
  const root = appRoot();
  const state = files.readState(root);
  if (!state) return null;
  const version = currentVersion(root);
  if (state.status === 'restarting' && state.to === version) {
    state.status = 'success';
    state.finishedAt = new Date().toISOString();
    state.message = `Mise à jour v${state.from} → v${state.to} réussie.`;
    state.steps.push({ label: `v${state.to} démarrée`, status: 'ok', detail: '', t: null });
    files.writeState(root, state);
    appendHistory({ from: state.from, to: state.to, at: state.finishedAt, by: state.startedBy });
    log('update.success', { by: state.startedBy, from: state.from, to: state.to });
    return state;
  }
  if (state.status === 'rolled_back' && !state.logged) {
    state.logged = true;
    files.writeState(root, state);
    log('update.rolled_back', { by: state.startedBy, from: state.from, to: state.to, error: state.error || null });
  }
  return state;
}

// Annule la dernière mise à jour réussie : remet le code sauvegardé juste avant, puis redémarre.
function undoLast(actor) {
  const root = appRoot();
  const state = files.readState(root);
  if (!state || state.status !== 'success' || !state.codeBackup) throw new UpdateError('Aucune mise à jour à annuler.', 409);
  const backupDir = updatesPath(state.codeBackup);
  if (!fs.existsSync(backupDir)) throw new UpdateError('Sauvegarde du code introuvable.', 409);
  if (!acquireLock()) throw new UpdateError('Une mise à jour est déjà en cours.', 409);
  try {
    files.restoreCode(root, backupDir);
    const passenger = files.runningUnderPassenger();
    const next = {
      ...state,
      status: 'undone',
      finishedAt: new Date().toISOString(),
      message: `Retour à la v${state.from}${passenger ? ' : redémarrage en cours…' : ' : redémarrez l’application.'}`,
    };
    files.writeState(root, next);
    appendHistory({ from: state.to, to: state.from, at: next.finishedAt, by: actor, undo: true });
    log('update.undone', { by: actor, from: state.to, to: state.from });
    if (passenger) files.requestRestart(root);
    return next;
  } finally {
    fs.rmSync(lockFile(), { force: true });
  }
}

// Vérification périodique (toutes les 6 h) ; applique la mise à jour si l'option
// « mise à jour automatique » est activée. Un échec n'est pas réessayé pour la même version.
async function tick() {
  const latest = await checkLatest();
  if (!readSettings().auto) return null;
  const target = updateAvailable();
  if (!target || isLocked()) return null;
  const state = files.readState(appRoot());
  if (state && state.to === target && ['aborted', 'rolled_back', 'failed', 'undone'].includes(state.status)) return null;
  if (!latest.ok) return null;
  return startUpdate('automatique', target);
}

let timer = null;
function start() {
  if (timer || process.env.NODEBROWSER_UPDATE_CHECK === '0') return;
  const run = () => tick().catch((err) => log('update.check_failed', { error: err.message }));
  setTimeout(run, 60 * 1000).unref();
  timer = setInterval(run, CACHE_HOURS * 3600000);
  timer.unref();
}

module.exports = {
  UpdateError,
  currentVersion,
  compareVersions,
  pickLatest,
  checkLatest,
  updateAvailable,
  getStatus,
  readSettings,
  setAuto,
  startUpdate,
  finalizeOnStartup,
  undoLast,
  tick,
  start,
};
