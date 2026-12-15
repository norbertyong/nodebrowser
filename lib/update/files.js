'use strict';

// Opérations sur les fichiers de l'application pour la mise à jour en un clic.
//
// Module SANS dépendance (ni npm, ni autre module de NodeBrowser) : app.js le
// charge aussi pour remettre l'ancienne version quand la nouvelle ne démarre
// pas, à un moment où rien d'autre n'est fiable.
//
// Jamais touchés : .env (configuration et secrets), node_modules/ (géré par
// cPanel), tmp/ (Passenger), .git/, .updates/ (état et sauvegardes), .data/ (cookies des sites).

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PROTECTED = new Set(['.env', 'node_modules', 'tmp', '.git', '.updates', '.data']);
// Dossiers dont les fichiers absents de la nouvelle version sont supprimés.
const MANAGED_DIRS = ['lib', 'public', 'scripts', 'docs', 'test'];
const STATE_FILE = 'state.json';

function updatesDir(root) {
  const dir = path.join(root, '.updates');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function readState(root) {
  return readJsonFile(path.join(root, '.updates', STATE_FILE), null);
}

function writeState(root, state) {
  const file = path.join(updatesDir(root), STATE_FILE);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

// Liste récursive des fichiers (chemins relatifs, séparateur '/').
function listFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(abs, base));
    else if (entry.isFile()) out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out;
}

function isProtected(rel) {
  return PROTECTED.has(rel.split('/')[0]);
}

// Fichiers de l'application (hors entrées protégées).
function appFiles(root) {
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (PROTECTED.has(entry.name)) continue;
    const abs = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(abs, root));
    else if (entry.isFile()) out.push(entry.name);
  }
  return out;
}

// Copie une liste de fichiers ; chaque écriture passe par un fichier temporaire
// puis un renommage. Le point d'entrée (app.js) est copié en dernier.
function copyFiles(fromDir, toDir, files) {
  const ordered = [...files].sort((a, b) => (a === 'app.js') - (b === 'app.js'));
  for (const rel of ordered) {
    if (isProtected(rel)) continue;
    const src = path.join(fromDir, rel);
    const dst = path.join(toDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const tmp = `${dst}.maj-tmp`;
    fs.copyFileSync(src, tmp);
    try { fs.chmodSync(tmp, fs.statSync(src).mode); } catch { /* droits au mieux */ }
    fs.renameSync(tmp, dst);
  }
}

// Supprime, dans les dossiers gérés, les fichiers absents de `keep`.
function removeStale(root, keep) {
  const keepSet = new Set(keep);
  let removed = 0;
  for (const dir of MANAGED_DIRS) {
    for (const rel of listFiles(path.join(root, dir), root)) {
      if (!keepSet.has(rel)) {
        fs.rmSync(path.join(root, rel), { force: true });
        removed += 1;
      }
    }
  }
  return removed;
}

// Copie complète du code actuel (hors entrées protégées) dans `dest`.
function backupCode(root, dest) {
  const files = appFiles(root);
  copyFiles(root, dest, files);
  return files.length;
}

// Empreinte des dépendances d'un package-lock.json, sans la version de l'application.
function dependencySignature(lockFile) {
  const lock = readJsonFile(lockFile, null);
  if (!lock) return null;
  delete lock.version;
  if (lock.packages && lock.packages['']) delete lock.packages[''].version;
  return JSON.stringify(lock);
}

function sameDependencies(lockA, lockB) {
  const a = dependencySignature(lockA);
  return a !== null && a === dependencySignature(lockB);
}

// npm de l'environnement Node courant (virtualenv cPanel), sinon celui du PATH.
function npmCommand() {
  const local = path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'npm.cmd' : 'npm');
  return fs.existsSync(local) ? local : 'npm';
}

// Installe les dépendances de production. Sur cPanel, node_modules pointe vers le virtualenv.
function installDependencies(root) {
  if (process.env.NODEBROWSER_UPDATE_SKIP_NPM === '1') return; // tests
  // --ignore-scripts : aucun script d'installation de dépendance n'est exécuté.
  const res = spawnSync(npmCommand(), ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10 * 60 * 1000,
    env: { ...process.env, npm_config_update_notifier: 'false' },
  });
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || String(res.error || '')).trim().split('\n').slice(-3).join(' ');
    throw new Error(`npm install a échoué${detail ? ` : ${detail}` : ''}`);
  }
}

// Remet en place une sauvegarde de code ; réinstalle les dépendances si elles diffèrent.
function restoreCode(root, backupDir, { installDeps = true } = {}) {
  const files = listFiles(backupDir);
  if (!files.includes('package.json')) throw new Error('Sauvegarde de code incomplète');
  const depsChanged = !sameDependencies(path.join(root, 'package-lock.json'), path.join(backupDir, 'package-lock.json'));
  copyFiles(backupDir, root, files);
  removeStale(root, files);
  if (installDeps && depsChanged) installDependencies(root);
  return files.length;
}

// Demande à Passenger de redémarrer l'application à la prochaine requête.
function requestRestart(root) {
  const dir = path.join(root, 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'restart.txt');
  const now = new Date();
  fs.writeFileSync(file, now.toISOString());
  fs.utimesSync(file, now, now);
}

function runningUnderPassenger() {
  return typeof globalThis.PhusionPassenger !== 'undefined' || process.env.PASSENGER_APP_ENV !== undefined;
}

function packageVersion(root) {
  return (readJsonFile(path.join(root, 'package.json'), {}) || {}).version || null;
}

// Appelé par app.js quand l'application ne démarre pas : si une mise à jour
// vient d'être appliquée, restaure le code sauvegardé juste avant.
// Retourne true si un retour arrière a eu lieu.
function rollbackFailedStart(root, error) {
  const state = readState(root);
  if (!state || state.status !== 'restarting' || !state.codeBackup) return false;
  if (packageVersion(root) !== state.to) return false; // ce n'est pas la nouvelle version qui échoue
  const backupDir = path.join(root, '.updates', state.codeBackup);
  if (!fs.existsSync(backupDir)) return false;
  restoreCode(root, backupDir);
  writeState(root, {
    ...state,
    status: 'rolled_back',
    finishedAt: new Date().toISOString(),
    message: `La v${state.to} ne démarre pas : retour automatique à la v${state.from}.`,
    error: String(error && error.message ? error.message : error).slice(0, 2000),
  });
  if (runningUnderPassenger()) requestRestart(root);
  return true;
}

module.exports = {
  PROTECTED,
  MANAGED_DIRS,
  updatesDir,
  readJsonFile,
  readState,
  writeState,
  listFiles,
  appFiles,
  copyFiles,
  removeStale,
  backupCode,
  restoreCode,
  sameDependencies,
  installDependencies,
  requestRestart,
  runningUnderPassenger,
  packageVersion,
  rollbackFailedStart,
};
