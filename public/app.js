'use strict';
// NodeBrowser — interface (onglets, historique, favoris, réglages, mises à jour).
// Each tab shows the remote page in a sandboxed iframe served by the engine
// (/p/<key>/<URL>); pages talk to this window only through postMessage.
const $ = (id) => document.getElementById(id);
const MAX_TABS = 12;
const SEARCH = {
  'ddg-html': 'https://html.duckduckgo.com/html/?q=',
  ddg: 'https://duckduckgo.com/?q=',
  google: 'https://www.google.com/search?q=',
  bing: 'https://www.bing.com/search?q=',
  qwant: 'https://www.qwant.com/?q=',
  startpage: 'https://www.startpage.com/do/search?q=',
  brave: 'https://search.brave.com/search?q=',
};
const store = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem('nodebrowser-' + k)); return v ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('nodebrowser-' + k, JSON.stringify(v)); } catch { /* full or disabled */ } },
};
const S = { key: null, enabled: false, version: '', tabs: [], current: null, history: [], bookmarks: [], serial: 0, prefs: { engine: 'ddg-html', bar: true }, editing: false };

// ---------- Helpers
function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c !== null && c !== undefined) e.append(c);
  return e;
}
function svg(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + name);
  s.append(u);
  return s;
}
function isWeb(u) { try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:'; } catch { return false; } }
const proxify = (url) => '/p/' + S.key + '/' + url;
function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } }
function favicon(url, icon) {
  const src = icon && isWeb(icon) ? icon : (isWeb(url) ? new URL('/favicon.ico', url).href : null);
  if (!src || !S.key || !S.enabled) return null;
  const img = el('img', { alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => img.replaceWith(Object.assign(svg('globe'), { classList: 'fav' })), { once: true });
  img.src = proxify(src);
  return img;
}
function toURL(input) {
  const v = String(input || '').trim();
  if (!v) return null;
  if (/^https?:\/\//i.test(v)) { try { return new URL(v).href; } catch { return null; } }
  if (!/\s/.test(v) && /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/.test(v)) { try { return new URL('https://' + v).href; } catch { /* search */ } }
  return (SEARCH[S.prefs.engine] || SEARCH['ddg-html']) + encodeURIComponent(v);
}
let toastTimer;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}
async function api(url, data) {
  const res = await fetch(url, data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  let out = {};
  try { out = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && url !== '/api/login') { setAuth(null); throw Error('Session expirée : reconnectez-vous.'); }
  if (!res.ok) throw Error(out.error || 'Erreur serveur (' + res.status + ').');
  return out;
}

// ---------- Authentication
function setAuth(info) {
  const ok = Boolean(info && info.authenticated);
  $('login').hidden = ok; $('browser').hidden = !ok;
  if (!ok) {
    for (const t of S.tabs) t.view.remove();
    S.tabs = []; S.current = null; S.key = null;
    $('password').focus();
    return;
  }
  S.key = info.key; S.enabled = info.enabled; S.version = info.version;
  $('version').textContent = 'NodeBrowser v' + info.version;
  setBadge(Boolean(info.updateAvailable));
  S.bookmarks = loadBookmarks();
  S.prefs = { ...S.prefs, ...store.get('prefs', {}) };
  if (!S.tabs.length) restoreTabs();
  render();
}
function setBadge(on) { $('badge').hidden = !on; $('badge2').hidden = !on; }
function loadBookmarks() {
  const raw = store.get('bookmarks', []);
  return (Array.isArray(raw) ? raw : []).map((b) => (typeof b === 'string' ? { url: b, title: hostOf(b) } : b))
    .filter((b) => b && isWeb(b.url)).slice(0, 200);
}

// ---------- Tabs
function newTab(url, { activate = true } = {}) {
  if (S.tabs.length >= MAX_TABS) { toast('Maximum de ' + MAX_TABS + ' onglets.'); return null; }
  const t = { id: ++S.serial, stack: [], index: -1, title: '', icon: '', busy: false, pending: false, reader: false, frame: null, view: el('div', { class: 'view' }), loadTimer: null };
  $('views').append(t.view);
  S.tabs.push(t);
  if (activate || !S.current) S.current = t;
  if (url) navigate(t, url); else showStart(t);
  render();
  if (!url && activate) setTimeout(() => $('address').focus(), 0);
  return t;
}
function closeTab(t) {
  const i = S.tabs.indexOf(t);
  if (i === -1) return;
  t.view.remove();
  S.tabs.splice(i, 1);
  if (S.current === t) S.current = S.tabs[i] || S.tabs[i - 1] || null;
  if (!S.current) newTab();
  render();
}
function activate(t) { S.current = t; S.editing = false; render(); }
function saveTabs() {
  try { sessionStorage.setItem('nodebrowser-tabs', JSON.stringify({ urls: S.tabs.map((t) => t.stack[t.index] || ''), current: S.tabs.indexOf(S.current) })); } catch { /* ignore */ }
}
function restoreTabs() {
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem('nodebrowser-tabs')); } catch { /* none */ }
  const urls = saved && Array.isArray(saved.urls) ? saved.urls.filter((u) => u === '' || isWeb(u)).slice(0, MAX_TABS) : [];
  if (!urls.length) { newTab(); return; }
  for (const u of urls) newTab(u || undefined, { activate: false });
  S.current = S.tabs[saved.current] || S.tabs[0];
}

// ---------- Views
function showStart(t) {
  t.frame = null; t.reader = false;
  const node = $('start-template').content.firstElementChild.cloneNode(true);
  const input = node.querySelector('input');
  node.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); if (input.value.trim()) navigate(t, input.value); });
  node.querySelector('.engine-off').hidden = S.enabled;
  node.querySelector('.open-settings').addEventListener('click', () => openPanel('settings'));
  const tiles = node.querySelector('.tiles');
  const seen = new Set();
  const items = [...S.bookmarks, ...S.history].filter((b) => !seen.has(b.url) && seen.add(b.url)).slice(0, 12);
  for (const b of items) {
    const ico = el('span', { class: 'ico' });
    const img = favicon(b.url, b.icon);
    if (img) ico.append(img); else ico.textContent = (hostOf(b.url)[0] || '?').toUpperCase();
    tiles.append(el('button', { class: 'tile', title: b.url, onclick: () => navigate(t, b.url) }, ico, el('span', {}, b.title || hostOf(b.url))));
  }
  t.view.replaceChildren(node);
}
function ensureFrame(t) {
  if (t.frame && t.view.contains(t.frame)) return null;
  const f = el('iframe', {
    sandbox: 'allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock allow-presentation',
    allow: 'fullscreen; autoplay; clipboard-write; picture-in-picture', referrerpolicy: 'no-referrer', title: 'Page web',
  });
  f.addEventListener('load', () => {
    if (t.frame !== f) return;
    t.busy = false; t.pending = false; clearTimeout(t.loadTimer);
    if (!t.title) t.title = hostOf(t.stack[t.index]);
    render();
  });
  t.frame = f;
  return f;
}
function load(t) {
  const url = t.stack[t.index];
  if (!url) return showStart(t);
  if (!S.enabled) { showStart(t); toast('Moteur désactivé : activez-le dans Réglages.'); return; }
  t.busy = true; t.pending = true;
  clearTimeout(t.loadTimer);
  t.loadTimer = setTimeout(() => { t.busy = false; render(); }, 45000);
  if (t.reader) return loadReader(t, url);
  const fresh = ensureFrame(t);
  if (fresh) {
    fresh.src = proxify(url);
    t.view.replaceChildren(fresh);
  } else {
    try { t.frame.contentWindow.location.replace(proxify(url)); } catch { t.frame.src = proxify(url); }
  }
}
async function loadReader(t, url) {
  t.frame = null;
  const box = el('div', { class: 'reader' });
  t.view.replaceChildren(box);
  render();
  try {
    const r = await api('/api/read', { url });
    if (t.stack[t.index] !== url || !t.reader) return;
    const article = el('article');
    article.append(el('p', { class: 'source' }, r.url));
    if (r.text !== null && r.text !== undefined) article.append(el('pre', {}, r.text));
    else {
      const content = el('div');
      content.innerHTML = r.html; // sanitized by the server (lib/reader.js): no script, style, form or remote URL
      for (const img of content.querySelectorAll('img[data-src]')) { if (isWeb(img.dataset.src)) img.src = proxify(img.dataset.src); }
      content.addEventListener('click', (e) => {
        const a = e.target.closest('a[data-url]');
        if (!a) return;
        e.preventDefault();
        if (e.ctrlKey || e.metaKey || e.button === 1) newTab(a.dataset.url, { activate: false }); else navigate(t, a.dataset.url);
      });
      article.append(content);
    }
    box.replaceChildren(article);
    t.title = r.title || hostOf(r.url);
    t.stack[t.index] = r.url;
    addHistory(r.url, t.title, '');
  } catch (err) {
    if (t.stack[t.index] !== url) return;
    box.replaceChildren(el('div', { class: 'error-box' }, el('h2', {}, 'Mode lecture indisponible'), el('p', {}, err.message),
      el('button', { class: 'btn', onclick: () => { t.reader = false; load(t); render(); } }, 'Afficher la page normale')));
  } finally {
    if (t.stack[t.index] === url) { t.busy = false; t.pending = false; clearTimeout(t.loadTimer); render(); }
  }
}
function navigate(t, input, { push = true } = {}) {
  const url = toURL(input);
  if (!url) { toast('Adresse invalide.'); return; }
  if (push) {
    t.stack = t.stack.slice(0, t.index + 1);
    t.stack.push(url);
    if (t.stack.length > 100) t.stack.shift();
    t.index = t.stack.length - 1;
  } else t.stack[t.index] = url;
  t.title = hostOf(url); t.icon = '';
  if (t === S.current) S.editing = false;
  load(t);
  render();
}
function go(t, delta) {
  const i = t.index + delta;
  if (i < 0 || i >= t.stack.length) return;
  t.index = i; t.title = hostOf(t.stack[i]); t.icon = '';
  load(t); render();
}
function addHistory(url, title, icon) {
  if (!isWeb(url)) return;
  S.history = [{ url, title: title || hostOf(url), icon, at: Date.now() }, ...S.history.filter((h) => h.url !== url)].slice(0, 300);
}

// ---------- Messages from pages (sandboxed, untrusted: display only)
window.addEventListener('message', (e) => {
  const t = S.tabs.find((x) => x.frame && x.frame.contentWindow === e.source);
  const m = e.data;
  if (!t || !m || m.nb !== 1 || typeof m.type !== 'string') return;
  const url = typeof m.url === 'string' && isWeb(m.url) && m.url.length < 8192 ? m.url : null;
  if (m.type === 'nav' && url) {
    if (m.kind === 'load') {
      if (t.pending || url === t.stack[t.index]) t.stack[t.index] = url;
      else { t.stack = t.stack.slice(0, t.index + 1); t.stack.push(url); t.index = t.stack.length - 1; }
      t.pending = false;
    } else if (m.kind === 'push' && url !== t.stack[t.index]) {
      t.stack = t.stack.slice(0, t.index + 1); t.stack.push(url); t.index = t.stack.length - 1;
    } else if (m.kind === 'replace' || m.kind === 'title') t.stack[t.index] = url;
    t.title = String(m.title || '').slice(0, 300) || hostOf(url);
    t.icon = typeof m.icon === 'string' && isWeb(m.icon) ? m.icon : '';
    if (m.kind !== 'title' && !m.error) addHistory(url, t.title, t.icon);
    else if (m.kind === 'title') { const h = S.history.find((x) => x.url === url); if (h) h.title = t.title; }
    render();
  } else if (m.type === 'go' && url) navigate(t, url);
  else if (m.type === 'open' && url) { const n = newTab(url, { activate: true }); if (n) render(); }
  else if (m.type === 'leave') { t.busy = true; clearTimeout(t.loadTimer); t.loadTimer = setTimeout(() => { t.busy = false; render(); }, 45000); render(); }
  else if (m.type === 'lost' && typeof m.path === 'string' && m.path.startsWith('/')) {
    const base = t.stack[t.index];
    if (base) { try { navigate(t, new URL(m.path, base).href); } catch { /* ignore */ } }
  }
});

// ---------- Rendering
function render() {
  const t = S.current;
  if (!t) return;
  for (const x of S.tabs) x.view.hidden = x !== t;
  $('tabs').replaceChildren(...S.tabs.map((x) => {
    const icon = x.stack[x.index] ? favicon(x.stack[x.index], x.icon) : null;
    const tab = el('div', { class: 'tab' + (x === t ? ' active' : '') + (x.busy ? ' busy' : ''), role: 'tab', 'aria-selected': String(x === t), title: x.title || 'Nouvel onglet' },
      icon || Object.assign(svg(x.busy ? 'reload' : 'globe'), { classList: 'fav' }),
      el('span', { class: 'title' }, x.title || (x.stack[x.index] ? hostOf(x.stack[x.index]) : 'Nouvel onglet')),
      el('button', { class: 'x', 'aria-label': 'Fermer l’onglet', title: 'Fermer (Alt+W)', onclick: (e) => { e.stopPropagation(); closeTab(x); } }, svg('close')));
    tab.addEventListener('click', () => activate(x));
    tab.addEventListener('auxclick', (e) => { if (e.button === 1) closeTab(x); });
    return tab;
  }));
  const url = t.stack[t.index] || '';
  if (!S.editing) $('address').value = url;
  const secure = url.startsWith('https://');
  $('secure').firstElementChild.setAttribute('href', url ? (secure ? '#i-lock' : '#i-globe') : '#i-search');
  $('secure').classList.toggle('secure', secure);
  $('back').disabled = t.index < 1;
  $('forward').disabled = t.index >= t.stack.length - 1;
  $('reload-icon').setAttribute('href', t.busy ? '#i-stop' : '#i-reload');
  $('reload').disabled = !url;
  $('progress').hidden = !t.busy;
  $('reader').setAttribute('aria-pressed', String(t.reader));
  $('reader').disabled = !url;
  const marked = S.bookmarks.some((b) => b.url === url);
  $('bookmark').classList.toggle('on', marked);
  $('bookmark').disabled = !url;
  $('bookmark').title = marked ? 'Retirer des favoris' : 'Ajouter aux favoris';
  document.title = (t.title ? t.title + ' — ' : '') + 'NodeBrowser';
  renderBar();
  saveTabs();
}
function renderBar() {
  const bar = $('bookmarks-bar');
  bar.hidden = !S.prefs.bar || !S.bookmarks.length;
  bar.replaceChildren(...S.bookmarks.slice(0, 30).map((b) => el('button', { title: b.url, onclick: (e) => (e.ctrlKey || e.metaKey ? newTab(b.url) : navigate(S.current, b.url)) },
    favicon(b.url, b.icon) || svg('globe'), b.title || hostOf(b.url))));
}
function listItem(entry, onOpen, onRemove) {
  return el('div', { class: 'item', title: entry.url, onclick: onOpen },
    favicon(entry.url, entry.icon) || Object.assign(svg('globe'), { classList: 'fav' }),
    el('div', { class: 'txt' }, el('div', { class: 't' }, entry.title || hostOf(entry.url)), el('div', { class: 'u' }, entry.url)),
    onRemove ? el('button', { class: 'icon-btn small x', 'aria-label': 'Supprimer', onclick: (e) => { e.stopPropagation(); onRemove(); } }, svg('close')) : null);
}
function renderPanel(pane) {
  if (pane === 'bookmarks') {
    $('bookmark-list').replaceChildren(...(S.bookmarks.length ? S.bookmarks.map((b) => listItem(b, () => { navigate(S.current, b.url); closePanel(); },
      () => { S.bookmarks = S.bookmarks.filter((x) => x !== b); store.set('bookmarks', S.bookmarks); renderPanel('bookmarks'); render(); }))
      : [el('div', { class: 'empty' }, 'Aucun favori. Cliquez sur l’étoile de la barre d’adresse pour en ajouter.')]));
  } else if (pane === 'history') {
    $('history-list').replaceChildren(...(S.history.length ? S.history.slice(0, 150).map((h) => listItem(h, () => { navigate(S.current, h.url); closePanel(); },
      () => { S.history = S.history.filter((x) => x !== h); renderPanel('history'); }))
      : [el('div', { class: 'empty' }, 'Historique vide (il n’est conservé que pendant cette session).')]));
  } else if (pane === 'settings') loadSettings();
}

// ---------- Panel
function openPanel(pane = 'bookmarks') {
  $('panel').hidden = false;
  for (const b of document.querySelectorAll('.seg button')) b.classList.toggle('active', b.dataset.pane === pane);
  for (const p of document.querySelectorAll('.pane')) p.hidden = p.dataset.pane !== pane;
  renderPanel(pane);
}
function closePanel() { $('panel').hidden = true; stopUpdatePolling(); }

// ---------- Settings, engine, updates
async function loadSettings() {
  $('search-engine').value = S.prefs.engine;
  $('show-bar').checked = S.prefs.bar;
  try {
    const s = await api('/api/settings');
    renderEngine(s.engine);
    renderUpdate(s.update);
  } catch (err) { $('engine-msg').textContent = err.message; }
}
function renderEngine(e) {
  S.enabled = e.enabled;
  $('engine-state').replaceChildren(el('span', { class: 'pill ' + (e.enabled ? 'ok' : 'off') }, e.enabled ? 'Actif' : 'Désactivé'),
    ' ', e.enabled ? 'Les pages sont chargées par votre serveur NodeBrowser.' : 'Aucune page distante ne peut être ouverte.');
  if (document.activeElement !== $('engine-hosts')) $('engine-hosts').value = e.hosts || '*';
  $('engine-toggle').textContent = e.enabled ? 'Désactiver' : 'Activer';
  $('engine-toggle').classList.toggle('primary', !e.enabled);
  for (const id of ['engine-toggle', 'engine-save', 'engine-hosts']) $(id).disabled = e.locked;
  $('engine-msg').textContent = e.locked ? 'Réglage défini par les variables d’environnement de cPanel (Setup Node.js App).'
    : 'Vérifiez que l’usage d’un proxy web est permis par votre hébergeur. « * » autorise tous les sites publics.';
  for (const t of S.tabs) if (!t.stack.length) showStart(t);
}
async function saveEngine(enabled) {
  try {
    const s = await api('/api/settings/engine', { enabled, hosts: $('engine-hosts').value });
    renderEngine(s.engine);
    toast(s.engine.enabled ? 'Moteur actif.' : 'Moteur désactivé.');
  } catch (err) { $('engine-msg').textContent = err.message; }
}
let updatePoll = null;
function stopUpdatePolling() { clearInterval(updatePoll); updatePoll = null; }
const STATUS = { running: 'En cours…', restarting: 'Redémarrage…', success: 'Réussie', aborted: 'Interrompue (rien n’a été modifié)', rolled_back: 'Annulée automatiquement', failed: 'Échec', undone: 'Annulée' };
function renderUpdate(u) {
  const l = u.latest;
  const latest = l && l.ok ? 'v' + l.latest : '—';
  $('update-versions').textContent = 'Installée : v' + u.current + ' · Dernière publiée : ' + latest
    + (l && l.checkedAt ? ' · vérifié le ' + new Date(l.checkedAt).toLocaleString('fr-FR') : '');
  $('update-auto').checked = Boolean(u.settings && u.settings.auto);
  const st = u.state;
  const busy = u.running || (st && (st.status === 'running' || st.status === 'restarting'));
  $('update-start').hidden = !u.updateAvailable || busy;
  if (u.updateAvailable) $('update-start').textContent = 'Mettre à jour vers v' + u.updateAvailable;
  $('update-undo').hidden = !(st && st.status === 'success' && st.codeBackup) || busy;
  setBadge(Boolean(u.updateAvailable));
  const problems = (u.requirements || []).filter((r) => !r.ok || r.warn).map((r) => r.label + ' : ' + r.detail);
  $('update-msg').textContent = [l && l.error, st && st.message && (STATUS[st.status] || st.status) + ' — ' + st.message, ...problems]
    .filter(Boolean).join(' · ') || (u.updateAvailable ? 'Une nouvelle version est disponible.' : 'NodeBrowser est à jour.');
  $('update-steps').replaceChildren(...(st && busy ? st.steps : []).map((s) => el('li', { class: s.status }, s.label + (s.detail ? ' — ' + s.detail : ''))));
  $('update-notes-box').hidden = !(l && l.notes);
  $('update-notes').textContent = (l && l.notes) || '';
  if (busy && !updatePoll) updatePoll = setInterval(pollUpdate, 2000);
  if (!busy) stopUpdatePolling();
}
async function pollUpdate() {
  try {
    const health = await fetch('/health').then((r) => r.json());
    if (health.version && health.version !== S.version) { toast('Mise à jour installée : rechargement…'); setTimeout(() => location.reload(), 800); return; }
    renderUpdate(await api('/api/update'));
  } catch { /* server restarting */ }
}

// ---------- Events
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').textContent = '';
  try {
    const info = await api('/api/login', { password: $('password').value });
    $('password').value = '';
    setAuth(info);
  } catch (err) { $('login-error').textContent = err.message; }
});
$('new-tab').addEventListener('click', () => newTab());
$('home').addEventListener('click', () => { const t = S.current; t.stack = t.stack.slice(0, t.index + 1); t.stack.push(''); t.index = t.stack.length - 1; t.title = ''; t.busy = false; showStart(t); render(); });
$('address-form').addEventListener('submit', (e) => { e.preventDefault(); navigate(S.current, $('address').value); $('address').blur(); });
$('address').addEventListener('focus', () => { S.editing = true; setTimeout(() => $('address').select(), 0); });
$('address').addEventListener('blur', () => { S.editing = false; setTimeout(render, 150); });
$('address').addEventListener('keydown', (e) => { if (e.key === 'Escape') { S.editing = false; render(); $('address').blur(); } });
$('back').addEventListener('click', () => go(S.current, -1));
$('forward').addEventListener('click', () => go(S.current, 1));
$('reload').addEventListener('click', () => {
  const t = S.current;
  if (t.busy && t.frame) { t.busy = false; try { t.frame.contentWindow.location.replace('about:blank'); } catch { /* ignore */ } render(); return; }
  load(t); render();
});
$('reader').addEventListener('click', () => { const t = S.current; t.reader = !t.reader; t.frame = null; load(t); render(); });
$('bookmark').addEventListener('click', () => {
  const t = S.current, url = t.stack[t.index];
  if (!url) return;
  if (S.bookmarks.some((b) => b.url === url)) { S.bookmarks = S.bookmarks.filter((b) => b.url !== url); toast('Favori supprimé.'); }
  else { S.bookmarks = [{ url, title: t.title || hostOf(url), icon: t.icon }, ...S.bookmarks].slice(0, 200); toast('Ajouté aux favoris.'); }
  store.set('bookmarks', S.bookmarks);
  render();
});
$('menu').addEventListener('click', () => ($('panel').hidden ? openPanel($('badge').hidden ? 'bookmarks' : 'settings') : closePanel()));
$('panel-close').addEventListener('click', closePanel);
for (const b of document.querySelectorAll('.seg button')) b.addEventListener('click', () => openPanel(b.dataset.pane));
$('clear-history').addEventListener('click', () => { S.history = []; renderPanel('history'); toast('Historique effacé.'); });
$('search-engine').addEventListener('change', () => { S.prefs.engine = $('search-engine').value; store.set('prefs', S.prefs); });
$('show-bar').addEventListener('change', () => { S.prefs.bar = $('show-bar').checked; store.set('prefs', S.prefs); renderBar(); });
$('engine-toggle').addEventListener('click', () => saveEngine(!S.enabled));
$('engine-save').addEventListener('click', () => saveEngine(S.enabled));
$('update-check').addEventListener('click', async () => {
  $('update-msg').textContent = 'Recherche…';
  try { renderUpdate(await api('/api/update/check', {})); } catch (err) { $('update-msg').textContent = err.message; }
});
$('update-start').addEventListener('click', async () => {
  const target = $('update-start').textContent.replace(/^.*v/, '');
  if (!confirm('Installer NodeBrowser v' + target + ' ? L’application redémarre : les pages ouvertes seront rechargées.')) return;
  try { await api('/api/update/start', { version: target }); renderUpdate(await api('/api/update')); } catch (err) { $('update-msg').textContent = err.message; }
});
$('update-undo').addEventListener('click', async () => {
  if (!confirm('Revenir à la version précédente ?')) return;
  try { await api('/api/update/undo', {}); toast('Retour à la version précédente…'); updatePoll = setInterval(pollUpdate, 2000); } catch (err) { $('update-msg').textContent = err.message; }
});
$('update-auto').addEventListener('change', async () => {
  try { renderUpdate(await api('/api/update/auto', { enabled: $('update-auto').checked })); toast($('update-auto').checked ? 'Mise à jour automatique activée.' : 'Mise à jour automatique désactivée.'); }
  catch (err) { $('update-msg').textContent = err.message; }
});
$('clear-all').addEventListener('click', () => {
  if (!confirm('Effacer favoris, historique et onglets de ce navigateur ?')) return;
  S.bookmarks = []; S.history = []; store.set('bookmarks', []);
  for (const t of [...S.tabs]) { t.view.remove(); }
  S.tabs = []; S.current = null; newTab(); closePanel(); toast('Données locales effacées.');
});
$('logout').addEventListener('click', async () => {
  try { await api('/api/logout', {}); } catch { /* ignore */ }
  try { sessionStorage.removeItem('nodebrowser-tabs'); } catch { /* ignore */ }
  closePanel(); setAuth(null);
});
document.addEventListener('keydown', (e) => {
  if (!S.current || $('browser').hidden) return;
  if (e.altKey && !e.ctrlKey && !e.metaKey) {
    const k = e.key.toLowerCase();
    if (e.key === 'ArrowLeft') go(S.current, -1);
    else if (e.key === 'ArrowRight') go(S.current, 1);
    else if (k === 't') newTab();
    else if (k === 'w') closeTab(S.current);
    else if (k === 'r') load(S.current);
    else if (k === 'l') $('address').focus();
    else return;
    e.preventDefault();
  } else if (e.key === 'Escape' && !$('panel').hidden) closePanel();
});

api('/api/session').then(setAuth).catch(() => { $('login').hidden = false; $('login-error').textContent = 'Serveur indisponible.'; });
