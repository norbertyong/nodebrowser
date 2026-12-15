'use strict';
// Small state files in <app>/.data (mode 0700), shared by every Passenger
// worker: written atomically, read again when another process changed them.
// Optional AES-256-GCM encryption (site cookies are login secrets).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function dataDir(root) {
  const dir = path.join(root, '.data');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

class StateFile {
  // key: 32-byte Buffer to encrypt the file, or null for plain JSON.
  constructor(root, name, { key = null, fallback = () => ({}), recheck = 1000 } = {}) {
    this.file = path.join(dataDir(root), name);
    this.key = key;
    this.fallback = fallback;
    this.recheck = recheck;
    this.mtime = -1;
    this.checked = 0;
    this.value = fallback();
  }

  decode(buf) {
    if (!this.key) return JSON.parse(buf.toString('utf8'));
    const iv = buf.subarray(0, 12), tag = buf.subarray(12, 28);
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
  }

  encode(value) {
    const json = Buffer.from(JSON.stringify(value));
    if (!this.key) return json;
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([c.update(json), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]);
  }

  // Returns true when the value was (re)loaded from disk.
  refresh({ force = false } = {}) {
    const now = Date.now();
    if (!force && now - this.checked < this.recheck) return false;
    this.checked = now;
    let st;
    try { st = fs.statSync(this.file); } catch { return false; }
    if (st.mtimeMs === this.mtime) return false;
    this.mtime = st.mtimeMs;
    try { this.value = this.decode(fs.readFileSync(this.file)); } catch { this.value = this.fallback(); } // unreadable or other secret
    return true;
  }

  save(value = this.value) {
    this.value = value;
    const tmp = this.file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, this.encode(value), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    try { this.mtime = fs.statSync(this.file).mtimeMs; } catch { /* ignore */ }
    this.checked = Date.now();
  }
}

module.exports = { StateFile, dataDir };
