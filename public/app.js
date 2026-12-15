'use strict';
// NodeBrowser — interface (onglets, historique, favoris, réglages, mises à jour).
// Each tab shows the remote page in a sandboxed iframe served by the engine
// (/p/<key>/<URL>); pages talk to this window only through postMessage.
const $ = (id) => document.getElementById(id);
const MAX_TABS = 30;
const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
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
const S = {
  key: null, enabled: false, version: '', tabs: [], current: null, history: [], bookmarks: [], closed: [], serial: 0,
  prefs: { engine: 'ddg-html', bar: true, zoom: {} }, editing: false,
};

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
function svg(name, cls) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + name);
  s.append(u);
  if (cls) s.setAttribute('class', cls);
  return s;
}
function isWeb(u) { try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:'; } catch { return false; } }
const proxify = (url) => '/p/' + S.key + '/' + url;
function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } }
function originOf(u) { try { return new URL(u).origin; } catch { return ''; } }
const urlOf = (t) => (t ? t.stack[t.index] || '' : '');
function favicon(url, icon) {
  const src = icon && isWeb(icon) ? icon : (isWeb(url) ? new URL('/favicon.ico', url).href : null);
  if (!src || !S.key || !S.enabled) return null;
  const img = el('img', { alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', draggable: 'false' });
  img.addEventListener('error', () => img.replaceWith(svg('globe', 'fav')), { once: true });
  img.src = proxify(src);
  return img;
}
function toURL(input) {
  const v = String(input || '').trim();
  if (!v) return null;
  if (/^https?:\/\//i.test(v)) { try { return new URL(v).href; } catch { return null; } }
  if (/^localhost(:\d+)?([/?#].*)?$/i.test(v)) return null;
  if (!/\s/.test(v) && /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/.test(v)) { try { return new URL('https://' + v).href; } catch { /* search */ } }
  return searchURL(v);
}
const searchURL = (q) => (SEARCH[S.prefs.engine] || SEARCH['ddg-html']) + encodeURIComponent(q);
// Address shown when the omnibox is not being edited: like other browsers, without "https://".
function display(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return url;
    return decodeURI(u.host + (u.pathname === '/' && !u.search && !u.hash ? '' : u.pathname) + u.search + u.hash);
  } catch { return url; }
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
function send(t, msg) {
  if (!t || !t.frame || !t.frame.contentWindow) return;
  try { t.frame.contentWindow.postMessage({ nb: 1, ...msg }, '*'); } catch { /* not cloneable */ }
}

// ---------- Authentication
function setAuth(info) {
  const ok = Boolean(info && info.authenticated);
  $('login').hidden = ok; $('browser').hidden = !ok;
  if (!ok) {
    for (const t of S.tabs) t.view.remove();
    S.tabs = []; S.current = null; S.key = null;
    closeMenus();
    $('password').focus();
    return;
  }
  S.key = info.key; S.enabled = info.enabled; S.version = info.version;
  $('version').textContent = 'NodeBrowser v' + info.version;
  setBadge(Boolean(info.updateAvailable));
  S.bookmarks = loadBookmarks();
  S.history = loadHistory();
  S.prefs = { ...S.prefs, ...store.get('prefs', {}) };
  if (!S.prefs.zoom || typeof S.prefs.zoom !== 'object') S.prefs.zoom = {};
  if (!S.tabs.length) restoreTabs();
  render();
}
function setBadge(on) { for (const id of ['badge', 'badge2', 'badge3']) $(id).hidden = !on; }
function loadBookmarks() {
  const raw = store.get('bookmarks', []);
  return (Array.isArray(raw) ? raw : []).map((b) => (typeof b === 'string' ? { url: b, title: hostOf(b) } : b))
    .filter((b) => b && isWeb(b.url)).slice(0, 500);
}
function loadHistory() {
  const raw = store.get('history', []);
  return (Array.isArray(raw) ? raw : []).filter((h) => h && isWeb(h.url)).slice(0, 1000);
}
let historyTimer = null;
function saveHistory() {
  clearTimeout(historyTimer);
  historyTimer = setTimeout(() => store.set('history', S.history.slice(0, 1000)), 400);
}

// ---------- Tabs
function newTab(url, { activate = true, index = S.tabs.length, popup = null, name = '' } = {}) {
  if (S.tabs.length >= MAX_TABS) { toast('Maximum de ' + MAX_TABS + ' onglets.'); return null; }
  const t = {
    id: ++S.serial, stack: [], index: -1, title: '', icon: '', busy: false, pending: false, reader: false,
    frame: null, view: el('div', { class: 'view' }), loadTimer: null, popup, name, ready: false, inbox: [],
  };
  $('views').append(t.view);
  S.tabs.splice(Math.max(0, Math.min(index, S.tabs.length)), 0, t);
  if (activate || !S.current) S.current = t;
  if (url) navigate(t, url);
  else if (popup) { t.title = 'Chargement…'; t.view.replaceChildren(el('div', { class: 'blank' })); }
  else showStart(t);
  render();
  if (!url && !popup && activate) setTimeout(() => $('address').focus(), 0);
  return t;
}
function closeTab(t) {
  const i = S.tabs.indexOf(t);
  if (i === -1) return;
  if (urlOf(t)) S.closed = [{ stack: t.stack.slice(), index: t.index, at: i }, ...S.closed].slice(0, 20);
  t.view.remove();
  S.tabs.splice(i, 1);
  clearTimeout(t.loadTimer);
  // A page that opened this tab is told that its popup is closed.
  if (t.popup && S.tabs.includes(t.popup.opener)) send(t.popup.opener, { cmd: 'closed', ref: t.popup.ref });
  if (S.current === t) {
    const back = t.popup && S.tabs.includes(t.popup.opener) ? t.popup.opener : null;
    S.current = back || S.tabs[i] || S.tabs[i - 1] || null;
  }
  if (!S.current) newTab();
  render();
}
function reopenTab() {
  const c = S.closed.shift();
  if (!c) { toast('Aucun onglet fermé récemment.'); return; }
  const t = newTab(null, { index: c.at });
  if (!t) return;
  t.stack = c.stack; t.index = c.index; t.title = hostOf(urlOf(t));
  load(t); render();
}
function duplicateTab(t) {
  const n = newTab(null, { index: S.tabs.indexOf(t) + 1 });
  if (!n) return;
  n.stack = t.stack.slice(); n.index = t.index; n.title = t.title;
  load(n); render();
}
function activate(t) { S.current = t; S.editing = false; closeFind(); render(); }
function saveTabs() {
  try { sessionStorage.setItem('nodebrowser-tabs', JSON.stringify({ urls: S.tabs.map((t) => urlOf(t)), current: S.tabs.indexOf(S.current) })); } catch { /* ignore */ }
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
function topSites() {
  const seen = new Set();
  const counted = [...S.history].sort((a, b) => (b.visits || 1) - (a.visits || 1) || b.at - a.at);
  return [...S.bookmarks.slice(0, 6), ...counted]
    .filter((b) => { const h = hostOf(b.url); return h && !seen.has(h) && seen.add(h); }).slice(0, 12);
}
function showStart(t) {
  t.frame = null; t.reader = false; t.ready = false;
  const node = $('start-template').content.firstElementChild.cloneNode(true);
  const input = node.querySelector('input');
  node.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); if (input.value.trim()) navigate(t, input.value); });
  node.querySelector('.engine-off').hidden = S.enabled;
  node.querySelector('.open-settings').addEventListener('click', () => openPanel('settings'));
  const tiles = node.querySelector('.tiles');
  for (const b of topSites()) {
    const ico = el('span', { class: 'ico' });
    const img = favicon(b.url, b.icon);
    if (img) ico.append(img); else ico.textContent = (hostOf(b.url)[0] || '?').toUpperCase();
    tiles.append(el('button', { class: 'tile', title: b.url, onclick: (e) => (e.ctrlKey || e.metaKey ? newTab(b.url, { activate: false }) : navigate(t, b.url)) },
      ico, el('span', {}, b.title || hostOf(b.url))));
  }
  t.view.replaceChildren(node);
}
function ensureFrame(t) {
  if (t.frame && t.view.contains(t.frame)) return null;
  const f = el('iframe', {
    sandbox: 'allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock allow-presentation',
    allow: 'fullscreen; autoplay; clipboard-write; picture-in-picture; encrypted-media', referrerpolicy: 'no-referrer', title: 'Page web',
    allowfullscreen: true,
  });
  // A popup keeps this name across its pages: the page script then sees window.opener.
  if (t.popup) f.name = '__nbpopup:' + (t.name || '');
  f.addEventListener('load', () => {
    if (t.frame !== f) return;
    t.busy = false; t.pending = false; clearTimeout(t.loadTimer);
    if (!t.title) t.title = hostOf(urlOf(t));
    render();
  });
  t.frame = f;
  return f;
}
function load(t) {
  const url = urlOf(t);
  if (!url) return showStart(t);
  if (!S.enabled) { showStart(t); toast('Moteur désactivé : activez-le dans Réglages.'); return; }
  t.busy = true; t.pending = true; t.ready = false;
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
    if (urlOf(t) !== url || !t.reader) return;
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
    if (urlOf(t) !== url) return;
    box.replaceChildren(el('div', { class: 'error-box' }, el('h2', {}, 'Mode lecture indisponible'), el('p', {}, err.message),
      el('button', { class: 'btn', onclick: () => { t.reader = false; load(t); render(); } }, 'Afficher la page normale')));
  } finally {
    if (urlOf(t) === url) { t.busy = false; t.pending = false; clearTimeout(t.loadTimer); render(); }
  }
}
function navigate(t, input, { push = true } = {}) {
  const url = toURL(input);
  if (!url) { toast('Adresse invalide.'); return; }
  if (push && urlOf(t) !== '' || push && t.index === -1) {
    t.stack = t.stack.slice(0, t.index + 1);
    t.stack.push(url);
    if (t.stack.length > 100) t.stack.shift();
    t.index = t.stack.length - 1;
  } else t.stack[t.index] = url;
  t.title = hostOf(url); t.icon = '';
  if (t === S.current) { S.editing = false; closeFind(); }
  load(t);
  render();
}
function go(t, delta) {
  const i = t.index + delta;
  if (i < 0 || i >= t.stack.length) return;
  t.index = i; t.title = hostOf(urlOf(t)); t.icon = '';
  load(t); render();
}
function goHome(t) {
  t.stack = t.stack.slice(0, t.index + 1); t.stack.push(''); t.index = t.stack.length - 1;
  t.title = ''; t.busy = false; clearTimeout(t.loadTimer); showStart(t); render();
}
function addHistory(url, title, icon) {
  if (!isWeb(url)) return;
  const old = S.history.find((h) => h.url === url);
  S.history = [{ url, title: title || (old && old.title) || hostOf(url), icon: icon || (old && old.icon) || '', at: Date.now(), visits: (old ? old.visits || 1 : 0) + 1 },
    ...S.history.filter((h) => h !== old)].slice(0, 1000);
  saveHistory();
}

// ---------- Zoom (per site, like other browsers)
function zoomOf(url) { const z = S.prefs.zoom[hostOf(url)]; return typeof z === 'number' && z > 0 ? z : 1; }
function applyZoom(t) { send(t, { cmd: 'zoom', zoom: zoomOf(urlOf(t)) }); }
function setZoom(dir) {
  const t = S.current, url = urlOf(t);
  if (!url || !t.frame) return;
  const z = zoomOf(url);
  let i = ZOOMS.findIndex((x) => x >= z - 0.001);
  if (i === -1) i = ZOOMS.length - 1;
  const next = dir === 0 ? 1 : ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, i + dir))];
  if (next === 1) delete S.prefs.zoom[hostOf(url)]; else S.prefs.zoom[hostOf(url)] = next;
  store.set('prefs', S.prefs);
  for (const x of S.tabs) if (hostOf(urlOf(x)) === hostOf(url)) applyZoom(x);
  render();
}

// ---------- Popups: messages between a page and the window it opened
function popupOf(opener, ref) { return S.tabs.find((x) => x.popup && x.popup.opener === opener && x.popup.ref === ref); }
function deliver(target, msg) {
  if (!target) return;
  if (target.ready) send(target, msg); else if (target.inbox.length < 50) target.inbox.push(msg);
}
function targetOf(t, to) {
  if (to === 'opener') return t.popup && S.tabs.includes(t.popup.opener) ? t.popup.opener : null;
  return typeof to === 'number' ? popupOf(t, to) : null;
}

// ---------- Messages from pages (sandboxed, untrusted: display and navigation only)
window.addEventListener('message', (e) => {
  const t = S.tabs.find((x) => x.frame && x.frame.contentWindow === e.source);
  const m = e.data;
  if (!t || !m || m.nb !== 1 || typeof m.type !== 'string') return;
  const url = typeof m.url === 'string' && isWeb(m.url) && m.url.length < 8192 ? m.url : null;
  if (m.type === 'nav' && url) {
    if (m.kind === 'load') {
      if (t.pending || url === urlOf(t)) t.stack[t.index] = url;
      else { t.stack = t.stack.slice(0, t.index + 1); t.stack.push(url); t.index = t.stack.length - 1; }
      t.pending = false;
      t.ready = true;
      applyZoom(t);
      for (const msg of t.inbox.splice(0)) send(t, msg);
    } else if (m.kind === 'push' && url !== urlOf(t)) {
      t.stack = t.stack.slice(0, t.index + 1); t.stack.push(url); t.index = t.stack.length - 1;
    } else if (m.kind === 'replace' || m.kind === 'title') t.stack[t.index] = url;
    t.title = String(m.title || '').slice(0, 300) || hostOf(url);
    t.icon = typeof m.icon === 'string' && isWeb(m.icon) ? m.icon : '';
    if (m.kind !== 'title' && !m.error) addHistory(url, t.title, t.icon);
    else if (m.kind === 'title') { const h = S.history.find((x) => x.url === url); if (h) { h.title = t.title; saveHistory(); } }
    render();
  } else if (m.type === 'go' && url) navigate(t, url);
  else if (m.type === 'open') {
    const popup = Number.isInteger(m.popup) ? { opener: t, ref: m.popup } : null;
    if (!url && !popup) return;
    newTab(url || undefined, { activate: true, index: S.tabs.indexOf(t) + 1, popup, name: typeof m.name === 'string' ? m.name.slice(0, 200) : '' });
  } else if (m.type === 'relay') {
    const target = targetOf(t, m.to);
    if (target) deliver(target, { cmd: 'relay', from: m.to === 'opener' ? t.popup.ref : 'opener', data: m.data, origin: originOf(urlOf(t)) });
  } else if (m.type === 'win') {
    const target = targetOf(t, m.to);
    if (!target) return;
    if (m.action === 'go' && url) navigate(target, url);
    else if (m.action === 'close' && target.popup) closeTab(target);
    else if (m.action === 'focus') activate(target);
  } else if (m.type === 'close') {
    if (t.popup) closeTab(t); // like other browsers: only windows opened by a script
  } else if (m.type === 'leave') {
    t.busy = true; t.ready = false; clearTimeout(t.loadTimer);
    t.loadTimer = setTimeout(() => { t.busy = false; render(); }, 45000);
    if (t === S.current) setStatus('');
    render();
  } else if (m.type === 'lost' && typeof m.path === 'string' && m.path.startsWith('/')) {
    const base = urlOf(t);
    if (base) { try { navigate(t, new URL(m.path, base).href, { push: false }); } catch { /* ignore */ } }
  } else if (m.type === 'hover' && t === S.current) setStatus(typeof m.url === 'string' && (url || m.url === '') ? m.url : '');
  else if (m.type === 'found' && t === S.current) $('find-input').classList.toggle('miss', !m.ok);
  else if (m.type === 'key' && typeof m.code === 'string') shortcut(m.code, Boolean(m.shift));
});

function setStatus(url) {
  const s = $('status');
  s.textContent = url ? display(url) : '';
  s.hidden = !url;
}

// ---------- Rendering
let dragged = null;
function tabNode(x, t) {
  const icon = urlOf(x) && !x.busy ? favicon(urlOf(x), x.icon) : null;
  const tab = el('div', { class: 'tab' + (x === t ? ' active' : '') + (x.busy ? ' busy' : ''), role: 'tab', 'aria-selected': String(x === t), title: x.title || 'Nouvel onglet', draggable: 'true' },
    icon || svg(x.busy ? 'reload' : 'globe', 'fav'),
    el('span', { class: 'title' }, x.title || (urlOf(x) ? hostOf(urlOf(x)) : 'Nouvel onglet')),
    el('button', { class: 'x', 'aria-label': 'Fermer l’onglet', title: 'Fermer (Alt+W)', onclick: (e) => { e.stopPropagation(); closeTab(x); } }, svg('close')));
  tab.addEventListener('click', () => activate(x));
  tab.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); closeTab(x); } });
  tab.addEventListener('contextmenu', (e) => { e.preventDefault(); tabMenu(x, e.clientX, e.clientY); });
  tab.addEventListener('dragstart', (e) => { dragged = x; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', urlOf(x)); tab.classList.add('dragging'); });
  tab.addEventListener('dragend', () => { dragged = null; render(); });
  tab.addEventListener('dragover', (e) => {
    if (!dragged || dragged === x) return;
    e.preventDefault();
    const r = tab.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    const from = S.tabs.indexOf(dragged);
    S.tabs.splice(from, 1);
    S.tabs.splice(S.tabs.indexOf(x) + (after ? 1 : 0), 0, dragged);
    render();
  });
  return tab;
}
function render() {
  const t = S.current;
  if (!t) return;
  for (const x of S.tabs) x.view.hidden = x !== t;
  $('tabs').replaceChildren(...S.tabs.map((x) => tabNode(x, t)));
  const active = $('tabs').querySelector('.tab.active');
  if (active && active.scrollIntoView && !dragged) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const url = urlOf(t);
  if (!S.editing) $('address').value = display(url);
  const secure = url.startsWith('https://');
  $('secure').firstElementChild.setAttribute('href', url ? (secure ? '#i-lock' : '#i-globe') : '#i-search');
  $('secure').classList.toggle('secure', secure);
  $('secure').setAttribute('aria-label', secure ? 'Connexion sécurisée' : url ? 'Connexion non sécurisée' : 'Recherche');
  $('back').disabled = t.index < 1;
  $('forward').disabled = t.index >= t.stack.length - 1;
  $('reload-icon').setAttribute('href', t.busy ? '#i-stop' : '#i-reload');
  $('reload').title = t.busy ? 'Arrêter le chargement' : 'Actualiser (Alt+R)';
  $('reload').disabled = !url;
  $('progress').hidden = !t.busy;
  $('reader').setAttribute('aria-pressed', String(t.reader));
  $('reader').disabled = !url;
  const marked = S.bookmarks.some((b) => b.url === url);
  $('bookmark').classList.toggle('on', marked);
  $('bookmark').disabled = !url;
  $('bookmark').title = marked ? 'Retirer des favoris' : 'Ajouter aux favoris (Alt+D)';
  const z = url ? zoomOf(url) : 1;
  $('zoom-badge').hidden = z === 1 || t.reader;
  $('zoom-badge').textContent = Math.round(z * 100) + ' %';
  $('zoom-level').textContent = Math.round(z * 100) + ' %';
  document.title = (t.title ? t.title + ' — ' : '') + 'NodeBrowser';
  renderBar();
  saveTabs();
}
function renderBar() {
  const bar = $('bookmarks-bar');
  bar.hidden = !S.prefs.bar || !S.bookmarks.length;
  bar.replaceChildren(...S.bookmarks.slice(0, 40).map((b) => el('button', {
    title: b.title + '\n' + b.url,
    onclick: (e) => (e.ctrlKey || e.metaKey ? newTab(b.url, { activate: false }) : navigate(S.current, b.url)),
    onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); newTab(b.url, { activate: false }); } },
  }, favicon(b.url, b.icon) || svg('globe'), el('span', {}, b.title || hostOf(b.url)))));
}
function listItem(entry, onOpen, onRemove, extra) {
  return el('div', { class: 'item', title: entry.url, onclick: onOpen, onauxclick: (e) => { if (e.button === 1) newTab(entry.url, { activate: false }); } },
    favicon(entry.url, entry.icon) || svg('globe', 'fav'),
    el('div', { class: 'txt' }, el('div', { class: 't' }, entry.title || hostOf(entry.url)), el('div', { class: 'u' }, extra ? extra + ' · ' + display(entry.url) : display(entry.url))),
    onRemove ? el('button', { class: 'icon-btn small x', 'aria-label': 'Supprimer', onclick: (e) => { e.stopPropagation(); onRemove(); } }, svg('close')) : null);
}
function dayLabel(at) {
  const d = new Date(at), today = new Date();
  const days = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 86400000);
  return days === 0 ? 'Aujourd’hui' : days === 1 ? 'Hier' : d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
}
function renderPanel(pane) {
  if (pane === 'bookmarks') {
    $('bookmark-list').replaceChildren(...(S.bookmarks.length ? S.bookmarks.map((b) => listItem(b, () => { navigate(S.current, b.url); closePanel(); },
      () => { S.bookmarks = S.bookmarks.filter((x) => x !== b); store.set('bookmarks', S.bookmarks); renderPanel('bookmarks'); render(); }))
      : [el('div', { class: 'empty' }, 'Aucun favori. Cliquez sur l’étoile de la barre d’adresse pour en ajouter.')]));
  } else if (pane === 'history') {
    const q = $('history-filter').value.trim().toLowerCase();
    const items = S.history.filter((h) => !q || (h.title || '').toLowerCase().includes(q) || h.url.toLowerCase().includes(q)).slice(0, 300);
    const nodes = [];
    let day = '';
    for (const h of items) {
      const label = dayLabel(h.at);
      if (label !== day) { day = label; nodes.push(el('div', { class: 'day' }, label)); }
      nodes.push(listItem(h, () => { navigate(S.current, h.url); closePanel(); },
        () => { S.history = S.history.filter((x) => x !== h); saveHistory(); renderPanel('history'); },
        new Date(h.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })));
    }
    $('history-list').replaceChildren(...(nodes.length ? nodes : [el('div', { class: 'empty' }, q ? 'Aucun résultat.' : 'Historique vide.')]));
  } else if (pane === 'settings') loadSettings();
}

// ---------- Omnibox suggestions (history, favorites, search)
const SUG = { items: [], index: -1 };
function suggestions(q) {
  const v = q.trim().toLowerCase();
  if (!v) return [];
  const score = (e) => {
    const u = e.url.toLowerCase().replace(/^https?:\/\/(www\.)?/, ''), title = (e.title || '').toLowerCase();
    let s = 0;
    if (u.startsWith(v) || u.replace(/^([^/]*):\d+/, '$1').startsWith(v)) s += 100; else if (hostOf(e.url).startsWith(v)) s += 80; else if (u.includes(v)) s += 30;
    if (title.includes(v)) s += 20;
    return s ? s + Math.min(e.visits || 1, 20) + (e.bookmark ? 15 : 0) : 0;
  };
  const seen = new Set();
  const pool = [...S.bookmarks.map((b) => ({ ...b, bookmark: true })), ...S.history]
    .map((e) => ({ e, s: score(e) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s)
    .map((x) => x.e).filter((e) => !seen.has(e.url) && seen.add(e.url)).slice(0, 6);
  const direct = toURL(q);
  const out = [];
  const isAddress = direct && !direct.startsWith(searchURL(''));
  if (isAddress) out.push({ kind: 'go', url: direct, title: display(direct) });
  out.push(...pool.map((e) => ({ kind: e.bookmark ? 'bookmark' : 'history', url: e.url, title: e.title || hostOf(e.url) })));
  out.push({ kind: 'search', url: searchURL(q.trim()), title: q.trim() });
  return out.slice(0, 8);
}
function renderSuggest() {
  const box = $('suggest');
  const q = $('address').value;
  SUG.items = S.editing ? suggestions(q) : [];
  SUG.index = -1;
  box.hidden = !SUG.items.length;
  $('address').setAttribute('aria-expanded', String(!box.hidden));
  box.replaceChildren(...SUG.items.map((s, i) => el('div', {
    class: 'sug', role: 'option', id: 'sug-' + i,
    onmousedown: (e) => { e.preventDefault(); pick(i, e.ctrlKey || e.metaKey); },
  }, svg(s.kind === 'search' ? 'search' : s.kind === 'bookmark' ? 'star' : s.kind === 'history' ? 'history' : 'globe'),
  el('span', { class: 't' }, s.kind === 'search' ? s.title : s.title),
  el('span', { class: 'u' }, s.kind === 'search' ? '— Rechercher' : s.kind === 'go' ? '' : '— ' + display(s.url)))));
}
function moveSuggest(d) {
  if (!SUG.items.length) return;
  const n = SUG.items.length + 1; // -1 is the typed text
  SUG.index = ((SUG.index + 1 + d) % n + n) % n - 1;
  [...$('suggest').children].forEach((c, i) => c.classList.toggle('sel', i === SUG.index));
  if (SUG.index >= 0) $('address').setAttribute('aria-activedescendant', 'sug-' + SUG.index); else $('address').removeAttribute('aria-activedescendant');
}
function pick(i, background) {
  const s = SUG.items[i];
  if (!s) return;
  hideSuggest();
  $('address').blur();
  if (background) newTab(s.url, { activate: false }); else navigate(S.current, s.url);
}
function hideSuggest() { $('suggest').hidden = true; SUG.items = []; $('address').setAttribute('aria-expanded', 'false'); }

// ---------- Menus
function closeMenus() { $('menu-pop').hidden = true; $('ctx').hidden = true; }
function openMenu() {
  closeMenus();
  const t = S.current, url = urlOf(t);
  for (const b of $('menu-pop').querySelectorAll('[data-act]')) {
    const a = b.dataset.act;
    b.disabled = (['find', 'reader', 'copy', 'bookmark', 'zoom-in', 'zoom-out'].includes(a) && !url) || (a === 'reopen' && !S.closed.length)
      || (a === 'find' && (!t.frame || t.reader));
  }
  const marked = S.bookmarks.some((b) => b.url === url);
  $('menu-pop').querySelector('[data-act="bookmark"]').lastChild.previousSibling.textContent = marked ? 'Retirer des favoris' : 'Ajouter aux favoris';
  $('menu-pop').hidden = false;
}
function tabMenu(x, left, top) {
  closeMenus();
  const i = S.tabs.indexOf(x);
  const item = (label, fn, disabled) => el('button', { role: 'menuitem', disabled, onclick: () => { closeMenus(); fn(); } }, label);
  $('ctx').replaceChildren(
    item('Nouvel onglet à droite', () => newTab(null, { index: i + 1 })),
    el('hr'),
    item('Actualiser', () => load(x), !urlOf(x)),
    item('Dupliquer', () => duplicateTab(x), !urlOf(x)),
    item('Ajouter aux favoris', () => { if (!S.bookmarks.some((b) => b.url === urlOf(x))) { S.bookmarks = [{ url: urlOf(x), title: x.title || hostOf(urlOf(x)), icon: x.icon }, ...S.bookmarks]; store.set('bookmarks', S.bookmarks); render(); toast('Ajouté aux favoris.'); } }, !urlOf(x)),
    el('hr'),
    item('Fermer l’onglet', () => closeTab(x)),
    item('Fermer les autres onglets', () => { for (const o of S.tabs.filter((o) => o !== x)) closeTab(o); activate(x); }, S.tabs.length < 2),
    item('Fermer les onglets à droite', () => { for (const o of S.tabs.slice(i + 1)) closeTab(o); }, i === S.tabs.length - 1),
    el('hr'),
    item('Rouvrir l’onglet fermé', reopenTab, !S.closed.length));
  const box = $('ctx');
  box.hidden = false;
  box.style.left = Math.min(left, innerWidth - box.offsetWidth - 8) + 'px';
  box.style.top = Math.min(top, innerHeight - box.offsetHeight - 8) + 'px';
}
function toggleBookmark() {
  const t = S.current, url = urlOf(t);
  if (!url) return;
  if (S.bookmarks.some((b) => b.url === url)) { S.bookmarks = S.bookmarks.filter((b) => b.url !== url); toast('Favori supprimé.'); }
  else { S.bookmarks = [{ url, title: t.title || hostOf(url), icon: t.icon }, ...S.bookmarks].slice(0, 500); toast('Ajouté aux favoris.'); }
  store.set('bookmarks', S.bookmarks);
  render();
}
async function copyAddress() {
  const url = urlOf(S.current);
  if (!url) return;
  try { await navigator.clipboard.writeText(url); toast('Adresse copiée.'); } catch { toast(url); }
}
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else ($('views').requestFullscreen ? $('views').requestFullscreen() : Promise.reject()).catch(() => toast('Plein écran indisponible.'));
}
function toggleReader() {
  const t = S.current;
  if (!urlOf(t)) return;
  t.reader = !t.reader; t.frame = null; load(t); render();
}
function menuAction(a) {
  closeMenus();
  const t = S.current;
  if (a === 'new-tab') newTab();
  else if (a === 'reopen') reopenTab();
  else if (a === 'zoom-in') { setZoom(1); openMenu(); }
  else if (a === 'zoom-out') { setZoom(-1); openMenu(); }
  else if (a === 'fullscreen') toggleFullscreen();
  else if (a === 'find') openFind();
  else if (a === 'reader') toggleReader();
  else if (a === 'copy') copyAddress();
  else if (a === 'bookmark') toggleBookmark();
  else if (a === 'bookmarks' || a === 'history' || a === 'settings') openPanel(a);
  return t;
}

// ---------- Find in page
function openFind() {
  const t = S.current;
  if (!t.frame || t.reader) return;
  $('findbar').hidden = false;
  $('find-input').focus();
  $('find-input').select();
}
function closeFind() { $('findbar').hidden = true; $('find-input').classList.remove('miss'); }
function find(back) {
  const text = $('find-input').value;
  if (!text) { $('find-input').classList.remove('miss'); return; }
  send(S.current, { cmd: 'find', text, back });
}

// ---------- Keyboard shortcuts (also forwarded by pages: public/shim.js)
function shortcut(code, shift) {
  const t = S.current;
  if (!t || $('browser').hidden) return false;
  if (code === 'ArrowLeft') go(t, -1);
  else if (code === 'ArrowRight') go(t, 1);
  else if (code === 'KeyT') { if (shift) reopenTab(); else newTab(); }
  else if (code === 'KeyW') closeTab(t);
  else if (code === 'KeyR') load(t);
  else if (code === 'KeyL') { $('address').focus(); }
  else if (code === 'KeyF') openFind();
  else if (code === 'KeyD') toggleBookmark();
  else if (code === 'Equal' || code === 'NumpadAdd') setZoom(1);
  else if (code === 'Minus' || code === 'NumpadSubtract') setZoom(-1);
  else if (code === 'Digit0') setZoom(0);
  else return false;
  return true;
}

// ---------- Panel
function openPanel(pane = 'bookmarks') {
  closeMenus();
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
    renderCookies(s.cookies);
  } catch (err) { $('engine-msg').textContent = err.message; }
}
function renderCookies(c) {
  if (!c) return;
  $('cookie-stats').textContent = c.cookies ? c.cookies + ' cookie' + (c.cookies > 1 ? 's' : '') + ' pour ' + c.sites + ' site' + (c.sites > 1 ? 's' : '') + '.' : 'Aucun cookie enregistré.';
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
$('tabs').addEventListener('dblclick', (e) => { if (e.target === $('tabs')) newTab(); });
$('home').addEventListener('click', () => goHome(S.current));
$('address-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (SUG.index >= 0) { pick(SUG.index, false); return; }
  const v = $('address').value;
  hideSuggest();
  // The address shown without "https://" is opened as it is.
  navigate(S.current, v === display(urlOf(S.current)) && urlOf(S.current) ? urlOf(S.current) : v);
  $('address').blur();
});
let focusedByClick = false;
$('address').addEventListener('mousedown', () => { focusedByClick = document.activeElement !== $('address'); });
$('address').addEventListener('mouseup', (e) => {
  // The click that focuses the omnibox keeps the whole address selected, like other browsers.
  if (focusedByClick && $('address').selectionStart === $('address').selectionEnd) e.preventDefault();
  focusedByClick = false;
});
$('address').addEventListener('focus', () => {
  S.editing = true;
  const url = urlOf(S.current);
  if (url) $('address').value = url;
  $('address').select();
});
$('address').addEventListener('input', renderSuggest);
$('address').addEventListener('blur', () => { S.editing = false; hideSuggest(); setTimeout(render, 150); });
$('address').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (!$('suggest').hidden) { hideSuggest(); return; } S.editing = false; render(); $('address').blur(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); moveSuggest(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); moveSuggest(-1); }
  else if (e.key === 'Enter' && (e.altKey || e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    const url = SUG.index >= 0 ? SUG.items[SUG.index].url : toURL($('address').value);
    hideSuggest(); $('address').blur();
    if (url) newTab(url, { activate: !e.ctrlKey && !e.metaKey });
  }
});
$('back').addEventListener('click', () => go(S.current, -1));
$('forward').addEventListener('click', () => go(S.current, 1));
$('reload').addEventListener('click', () => {
  const t = S.current;
  if (t.busy && t.frame) { t.busy = false; t.pending = false; try { t.frame.contentWindow.stop(); } catch { /* cross-origin: stop through a new load */ } clearTimeout(t.loadTimer); render(); return; }
  load(t); render();
});
$('reader').addEventListener('click', toggleReader);
$('bookmark').addEventListener('click', toggleBookmark);
$('zoom-badge').addEventListener('click', () => setZoom(0));
$('menu').addEventListener('click', (e) => { e.stopPropagation(); if ($('menu-pop').hidden) openMenu(); else closeMenus(); });
$('menu-pop').addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b && !b.disabled) { e.stopPropagation(); menuAction(b.dataset.act); } });
document.addEventListener('click', (e) => { if (!e.target.closest('.menu-pop')) closeMenus(); });
window.addEventListener('blur', closeMenus);
$('panel-close').addEventListener('click', closePanel);
for (const b of document.querySelectorAll('.seg button')) b.addEventListener('click', () => openPanel(b.dataset.pane));
$('history-filter').addEventListener('input', () => renderPanel('history'));
$('clear-history').addEventListener('click', () => {
  if (!confirm('Effacer tout l’historique ?')) return;
  S.history = []; saveHistory(); renderPanel('history'); toast('Historique effacé.');
});
$('find-input').addEventListener('input', () => find(false));
$('find-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey); }
  else if (e.key === 'Escape') { closeFind(); }
});
$('find-next').addEventListener('click', () => find(false));
$('find-prev').addEventListener('click', () => find(true));
$('find-close').addEventListener('click', closeFind);
$('search-engine').addEventListener('change', () => { S.prefs.engine = $('search-engine').value; store.set('prefs', S.prefs); });
$('show-bar').addEventListener('change', () => { S.prefs.bar = $('show-bar').checked; store.set('prefs', S.prefs); renderBar(); });
$('engine-toggle').addEventListener('click', () => saveEngine(!S.enabled));
$('engine-save').addEventListener('click', () => saveEngine(S.enabled));
$('clear-cookies').addEventListener('click', async () => {
  if (!confirm('Effacer les cookies de tous les sites ? Vous serez déconnecté de vos comptes sur ces sites.')) return;
  try { const s = await api('/api/cookies/clear', {}); renderCookies(s.cookies); toast('Cookies des sites effacés.'); } catch (err) { toast(err.message); }
});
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
  S.bookmarks = []; S.history = []; S.closed = []; store.set('bookmarks', []); store.set('history', []);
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
    if (shortcut(e.code, e.shiftKey)) e.preventDefault();
  } else if (e.key === 'Escape') {
    if (!$('menu-pop').hidden || !$('ctx').hidden) closeMenus();
    else if (!$('findbar').hidden) closeFind();
    else if (!$('panel').hidden) closePanel();
  }
});
document.addEventListener('fullscreenchange', () => document.body.classList.toggle('fullscreen', Boolean(document.fullscreenElement)));

api('/api/session').then(setAuth).catch(() => { $('login').hidden = false; $('login-error').textContent = 'Serveur indisponible.'; });
