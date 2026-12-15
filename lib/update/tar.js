'use strict';

// Décompression contrôlée d'une archive .tar.gz (format produit par `git archive`),
// sans dépendance : fichiers ordinaires et dossiers uniquement, chemins vérifiés.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const BLOCK = 512;
const MAX_UNPACKED = 300 * 1024 * 1024;

function cstr(buf, start, len) {
  const slice = buf.subarray(start, start + len);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
}

function octal(buf, start, len) {
  const s = cstr(buf, start, len).trim();
  if (!s) return 0;
  if (!/^[0-7]+$/.test(s)) throw new Error('En-tête tar invalide');
  return parseInt(s, 8);
}

// Attributs « chemin » d'un en-tête pax (« <long> path=<valeur>\n »).
function paxPath(data) {
  const text = data.toString('utf8');
  let i = 0;
  let found = null;
  while (i < text.length) {
    const sp = text.indexOf(' ', i);
    if (sp === -1) break;
    const len = Number(text.slice(i, sp));
    if (!len) break;
    const record = text.slice(sp + 1, i + len - 1);
    const eq = record.indexOf('=');
    if (eq > 0 && record.slice(0, eq) === 'path') found = record.slice(eq + 1);
    i += len;
  }
  return found;
}

function badPath(rel) {
  return !rel || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')
    || rel.split('/').some((p) => p === '..' || p === '.');
}

// Extrait les fichiers préfixés par `prefix` (ex. « nodebrowser/ ») dans `dest`.
// `skip(rel)` permet d'ignorer certains chemins. Retourne les chemins relatifs.
function extractTarGz(file, dest, { prefix, skip = () => false } = {}) {
  let buf;
  try {
    buf = zlib.gunzipSync(fs.readFileSync(file), { maxOutputLength: MAX_UNPACKED });
  } catch {
    throw new Error('Archive illisible (gzip)');
  }
  const out = [];
  const root = path.resolve(dest);
  let pendingPath = null;
  let off = 0;
  while (off + BLOCK <= buf.length) {
    const header = buf.subarray(off, off + BLOCK);
    if (header.every((b) => b === 0)) break; // fin d'archive
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 48);
    const magic = cstr(header, 257, 6);
    let name = cstr(header, 0, 100);
    const pre = magic.startsWith('ustar') ? cstr(header, 345, 155) : '';
    if (pre) name = `${pre}/${name}`;
    const dataStart = off + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > buf.length) throw new Error('Archive tronquée');
    const data = buf.subarray(dataStart, dataEnd);
    off = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (type === 'g') continue; // en-tête pax global (identifiant du commit)
    if (type === 'x') { pendingPath = paxPath(data); continue; }
    if (pendingPath) { name = pendingPath; pendingPath = null; }
    if (type === '5') continue; // dossier : créé avec les fichiers
    if (type !== '0' && type !== '7') throw new Error(`Élément non pris en charge dans l’archive : ${name}`);
    if (!name.startsWith(prefix)) continue;
    const rel = name.slice(prefix.length);
    if (badPath(rel)) throw new Error(`Chemin suspect dans l’archive : ${name}`);
    if (skip(rel)) continue;
    const target = path.resolve(root, rel);
    if (!target.startsWith(root + path.sep)) throw new Error(`Chemin suspect dans l’archive : ${name}`);
    const mode = octal(header, 100, 8);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data, { mode: mode & 0o111 ? 0o755 : 0o644 });
    out.push(rel);
  }
  return out;
}

module.exports = { extractTarGz };
