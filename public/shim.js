// Injected at the top of every proxied HTML page (sandboxed, opaque origin).
// Keeps script-made requests and navigations inside NodeBrowser and reports
// the current address and title to the NodeBrowser window. It is a helper,
// not a security boundary: isolation comes from the sandbox.
(function (C) {
  'use strict';
  var P = C.prefix, ORIGIN = location.origin, FULL = ORIGIN + P;
  var PASS = /^\s*(#|javascript:|data:|blob:|about:|mailto:|tel:|sms:)/i;
  function remoteOf(href) {
    // NodeBrowser URL -> remote URL (or null).
    if (typeof href !== 'string' || href.indexOf(FULL) !== 0) return null;
    var rest = href.slice(FULL.length).replace(/^(https?:)\/(?!\/)/i, '$1//');
    try { return new URL(rest).href; } catch (e) { return null; }
  }
  function remoteBase() {
    return remoteOf(document.baseURI) || remoteOf(location.href) || C.url;
  }
  function wrap(u) {
    if (u === null || u === undefined) return u;
    if (typeof u === 'object' && 'href' in u) u = u.href;
    u = String(u);
    if (!u || PASS.test(u)) return u;
    var abs;
    try { abs = new URL(u, document.baseURI); } catch (e) { return u; }
    if (abs.origin === ORIGIN) {
      if (abs.pathname.indexOf(P) === 0) return abs.href;
      try { abs = new URL(abs.pathname + abs.search + abs.hash, remoteBase()); } catch (e) { return u; }
    }
    if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return u;
    return FULL + abs.href;
  }
  function wrapSrcset(v) {
    return String(v).split(/,\s+/).map(function (c) {
      var p = c.trim().split(/\s+/);
      p[0] = wrap(p[0]);
      return p.join(' ');
    }).join(', ');
  }
  function post(msg) {
    msg.nb = 1;
    try { parent.postMessage(msg, '*'); } catch (e) { /* detached */ }
  }
  function absRemote(u) {
    var w = wrap(u);
    return remoteOf(w) || null;
  }

  // ---- What page scripts see: the remote address (lib/jsrewrite.js routes
  // location/top/parent through window.__nb$).
  function remoteURL() {
    try { return new URL(remoteOf(location.href) || C.url); } catch (e) { return new URL(C.url); }
  }
  function goTo(u, replace) {
    var w = wrap(String(u));
    if (replace) location.replace(w); else location.assign(w);
  }
  var LOC = {};
  ['href', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash', 'origin'].forEach(function (k) {
    Object.defineProperty(LOC, k, {
      enumerable: true,
      get: function () { return remoteURL()[k]; },
      set: k === 'origin' ? undefined : function (v) {
        if (k === 'href') return goTo(v);
        if (k === 'hash') { location.hash = v; return; }
        var u = remoteURL();
        u[k] = v;
        goTo(u.href);
      },
    });
  });
  LOC.assign = function (u) { goTo(u); };
  LOC.replace = function (u) { goTo(u, true); };
  LOC.reload = function () { location.reload(); };
  LOC.toString = function () { return remoteURL().href; };
  LOC.ancestorOrigins = { length: 0, item: function () { return null; }, contains: function () { return false; } };
  function isWin(o) { try { return o && o.window === o; } catch (e) { return false; } }
  function isStub(o) { return o && o.__nbStub === true; }
  var NB = {
    g: function (o, k) {
      if (o === null || o === undefined) return undefined;
      if (k === 'location') return o === window || o === document ? LOC : o.location;
      if ((k === 'top' || k === 'parent') && o === window) return window; // the page believes it is not framed
      return o[k];
    },
    v: function (k) { return k === 'location' ? LOC : window; },
    s: function (o, v) {
      if (o === null || o === undefined || o === window || o === document) LOC.href = v;
      else o.location = v;
      return v;
    },
    u: function (x, base) {
      var s = String(x);
      try {
        if (/^\/(?!\/)/.test(s)) return FULL + new URL(s, base || remoteBase()).href;
        if (/^https?:/i.test(s)) return wrap(s);
      } catch (e) { /* leave */ }
      return x;
    },
    pm: function (o) {
      var a = Array.prototype.slice.call(arguments, 1);
      // An opaque origin matches no target origin: deliver to the window, whatever it is.
      if (a.length >= 2 && (isWin(o) || isStub(o))) {
        if (typeof a[1] === 'string') a[1] = '*';
        else if (a[1] && typeof a[1] === 'object' && !Array.isArray(a[1]) && typeof a[1].targetOrigin === 'string') {
          var opts = {};
          for (var k in a[1]) opts[k] = a[1][k];
          opts.targetOrigin = '*';
          a[1] = opts;
        }
      }
      return o.postMessage.apply(o, a);
    },
  };
  try { Object.defineProperty(window, '__nb$', { value: NB, writable: true, configurable: false, enumerable: false }); } catch (e) { /* already there */ }
  function getter(obj, prop, get, set) {
    try { Object.defineProperty(obj, prop, { configurable: true, get: get, set: set || function () {} }); } catch (e) { /* not configurable */ }
  }
  getter(document, 'URL', function () { return remoteURL().href; });
  getter(document, 'documentURI', function () { return remoteURL().href; });
  getter(document, 'domain', function () { return remoteURL().hostname; });
  getter(document, 'referrer', function () { return ''; });
  getter(window, 'origin', function () { return remoteURL().origin; });
  // Messages between frames of the page come from opaque origins ("null").
  var originDesc = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'origin');
  if (originDesc && originDesc.get) {
    Object.defineProperty(MessageEvent.prototype, 'origin', {
      configurable: true, enumerable: originDesc.enumerable,
      get: function () {
        var o = originDesc.get.call(this);
        if (o !== 'null') return o;
        var src = this.source;
        if (src === window) return remoteURL().origin;
        try {
          var frames = document.querySelectorAll('iframe,frame');
          for (var i = 0; i < frames.length; i++) {
            if (frames[i].contentWindow === src) { var r = remoteOf(frames[i].src); return r ? new URL(r).origin : o; }
          }
        } catch (e) { /* ignore */ }
        return o;
      },
    });
  }
  // Opaque origins have no service workers (reading navigator.serviceWorker throws).
  var swStub = {
    controller: null, ready: new Promise(function () {}),
    register: function () { return Promise.reject(new Error('Service workers indisponibles dans NodeBrowser.')); },
    getRegistration: function () { return Promise.resolve(undefined); },
    getRegistrations: function () { return Promise.resolve([]); },
    addEventListener: function () {}, removeEventListener: function () {}, startMessages: function () {},
  };
  getter(navigator, 'serviceWorker', function () { return swStub; });

  // ---- Requests made by scripts
  var ofetch = window.fetch;
  if (ofetch) {
    window.fetch = function (input, init) {
      try {
        if (typeof Request !== 'undefined' && input instanceof Request) {
          var target = wrap(input.url);
          if (target !== input.url) input = new Request(target, input);
        } else input = wrap(input);
      } catch (e) { /* leave as is */ }
      return ofetch.call(this, input, init);
    };
  }
  var oopen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var args = Array.prototype.slice.call(arguments);
    args[1] = wrap(url);
    return oopen.apply(this, args);
  };
  if (navigator.sendBeacon) {
    var obeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (url, data) { return obeacon(wrap(url), data); };
  }
  if (window.EventSource) {
    var OES = window.EventSource;
    window.EventSource = function (url, opts) { return new OES(wrap(url), opts); };
    window.EventSource.prototype = OES.prototype;
  }
  if (window.WebSocket) {
    var OWS = window.WebSocket;
    var wsWrap = function (url) {
      try {
        var a = new URL(String(url), remoteBase().replace(/^http/i, 'ws'));
        if (a.host === location.host) {
          if (a.pathname.indexOf(P) === 0) return a.href;
          a = new URL(a.pathname + a.search, remoteBase().replace(/^http/i, 'ws'));
        }
        var href = a.href.replace(/^http/i, 'ws');
        if (!/^wss?:/i.test(href)) return url;
        return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + P + href;
      } catch (e) { return url; }
    };
    var WS = function (url, protocols) { return protocols === undefined ? new OWS(wsWrap(url)) : new OWS(wsWrap(url), protocols); };
    WS.prototype = OWS.prototype;
    ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k) { WS[k] = OWS[k]; });
    window.WebSocket = WS;
  }
  if (window.Worker) {
    var OW = window.Worker;
    window.Worker = function (url, opts) { return new OW(wrap(url), opts); };
    window.Worker.prototype = OW.prototype;
  }

  // ---- URL properties and attributes set by scripts
  function hook(Ctor, prop, fn) {
    if (!Ctor) return;
    var d = Object.getOwnPropertyDescriptor(Ctor.prototype, prop);
    if (!d || !d.set) return;
    Object.defineProperty(Ctor.prototype, prop, {
      configurable: true, enumerable: d.enumerable,
      get: d.get, set: function (v) { d.set.call(this, fn(v)); },
    });
  }
  [[window.HTMLAnchorElement, 'href'], [window.HTMLAreaElement, 'href'], [window.HTMLLinkElement, 'href'],
    [window.HTMLBaseElement, 'href'], [window.HTMLImageElement, 'src'], [window.HTMLScriptElement, 'src'],
    [window.HTMLIFrameElement, 'src'], [window.HTMLFrameElement, 'src'], [window.HTMLSourceElement, 'src'],
    [window.HTMLMediaElement, 'src'], [window.HTMLTrackElement, 'src'], [window.HTMLEmbedElement, 'src'],
    [window.HTMLInputElement, 'src'], [window.HTMLFormElement, 'action'], [window.HTMLButtonElement, 'formAction'],
    [window.HTMLInputElement, 'formAction'], [window.HTMLVideoElement, 'poster'], [window.HTMLObjectElement, 'data'],
  ].forEach(function (x) { hook(x[0], x[1], wrap); });
  hook(window.HTMLImageElement, 'srcset', wrapSrcset);
  hook(window.HTMLSourceElement, 'srcset', wrapSrcset);
  var URL_ATTRS = { href: 1, src: 1, action: 1, formaction: 1, poster: 1, data: 1, background: 1 };
  var osetAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    var n = String(name).toLowerCase();
    if (URL_ATTRS[n] && !(n === 'data' && this.tagName !== 'OBJECT')) value = wrap(value);
    else if (n === 'srcset' || n === 'imagesrcset') value = wrapSrcset(value);
    else if (n === 'target' && /^_(top|parent)$/i.test(value)) value = '_self';
    else if (n === 'integrity') return undefined;
    return osetAttr.call(this, name, value);
  };
  // Markup added through innerHTML or by frameworks.
  function fix(el) {
    if (!el || el.nodeType !== 1) return;
    for (var a in URL_ATTRS) {
      if (a === 'data' && el.tagName !== 'OBJECT') continue;
      var v = el.getAttribute(a);
      if (v !== null) { var w = wrap(v); if (w !== v) osetAttr.call(el, a, w); }
    }
    var s = el.getAttribute('srcset');
    if (s !== null && s.indexOf(FULL) === -1 && s.indexOf(P) === -1) osetAttr.call(el, 'srcset', wrapSrcset(s));
  }
  new MutationObserver(function (list) {
    list.forEach(function (m) {
      if (m.type === 'attributes') fix(m.target);
      else m.addedNodes.forEach(function (n) {
        if (n.nodeType !== 1) return;
        fix(n);
        if (n.querySelectorAll) Array.prototype.forEach.call(n.querySelectorAll('[href],[src],[action],[srcset],[poster]'), fix);
      });
    });
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['href', 'src', 'action', 'srcset', 'poster'] });

  // ---- Storage and cookies (an opaque origin has none: emulate them)
  function memoryStorage() {
    var data = {};
    return {
      get length() { return Object.keys(data).length; },
      key: function (i) { return Object.keys(data)[i] || null; },
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function (k, v) { data[k] = String(v); },
      removeItem: function (k) { delete data[k]; },
      clear: function () { data = {}; },
    };
  }
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    try { window[name].getItem('x'); } catch (e) {
      try { Object.defineProperty(window, name, { configurable: true, value: memoryStorage() }); } catch (e2) { /* ignore */ }
    }
  });
  var jar = {};
  String(C.cookies || '').split(/;\s*/).forEach(function (p) { var i = p.indexOf('='); if (i > 0) jar[p.slice(0, i)] = p.slice(i + 1); });
  try {
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: function () { return Object.keys(jar).map(function (k) { return k + '=' + jar[k]; }).join('; '); },
      set: function (v) {
        v = String(v);
        var first = v.split(';')[0], i = first.indexOf('=');
        if (i < 1) return;
        var name = first.slice(0, i).trim();
        var m = /;\s*(max-age\s*=\s*(-?\d+)|expires\s*=\s*([^;]+))/i.exec(v);
        var gone = m && ((m[2] !== undefined && Number(m[2]) <= 0) || (m[3] && Date.parse(m[3]) < Date.now()));
        if (gone) delete jar[name]; else jar[name] = first.slice(i + 1).trim();
        try { ofetch.call(window, FULL + '__nb/cookie', { method: 'POST', body: JSON.stringify({ url: remoteBase(), cookie: v }) }); } catch (e) { /* ignore */ }
      },
    });
  } catch (e) { /* ignore */ }

  // ---- Navigation
  history.pushState = (function (orig) {
    return function (state, title, url) {
      var r = orig.call(history, state, title, url === undefined || url === null ? url : wrap(url));
      report('push');
      return r;
    };
  })(history.replaceState); // NodeBrowser keeps its own history per tab
  history.replaceState = (function (orig) {
    return function (state, title, url) {
      var r = orig.call(history, state, title, url === undefined || url === null ? url : wrap(url));
      report('replace');
      return r;
    };
  })(history.replaceState);
  // Popups (sign-in windows…): window.open gives a stand-in window; messages
  // between the page and its popup are relayed by the NodeBrowser window.
  var popups = {}, popupSeq = 0;
  function remoteWin(to) {
    var state = { closed: false };
    function nav(v) { var u = absRemote(String(v)); if (u) post({ type: 'win', to: to, action: 'go', url: u }); }
    var loc = { assign: nav, replace: nav, reload: function () {}, toString: function () { return 'about:blank'; } };
    Object.defineProperty(loc, 'href', { get: function () { return 'about:blank'; }, set: nav });
    var w = {
      __nbStub: true,
      postMessage: function (data) { post({ type: 'relay', to: to, data: data }); },
      close: function () { post({ type: 'win', to: to, action: 'close' }); },
      focus: function () { post({ type: 'win', to: to, action: 'focus' }); },
      blur: function () {},
      _state: state,
    };
    Object.defineProperty(w, 'closed', { get: function () { return state.closed; } });
    Object.defineProperty(w, 'location', { get: function () { return loc; }, set: nav });
    w.window = w; w.self = w; w.opener = null;
    return w;
  }
  var realName = '';
  try { realName = String(window.name || ''); } catch (e) { /* ignore */ }
  if (realName.indexOf('__nbpopup:') === 0) {
    var winName = realName.slice(10);
    var openerWin = remoteWin('opener');
    getter(window, 'opener', function () { return openerWin; });
    getter(window, 'name', function () { return winName; }, function (v) { winName = String(v); });
  }
  window.open = function (url, name) {
    var n = name === undefined || name === null ? '' : String(name);
    var target = url ? absRemote(String(url)) : null;
    if (/^_(self|top|parent)$/i.test(n)) { if (target) post({ type: 'go', url: target }); return window; }
    var id = ++popupSeq;
    popups[id] = remoteWin(id);
    post({ type: 'open', url: target || '', popup: id, name: n.slice(0, 200) });
    return popups[id];
  };
  window.close = function () { post({ type: 'close' }); };
  function linkOf(e) {
    var el = e.target;
    while (el && el.nodeType === 1 && !(el.tagName === 'A' || el.tagName === 'AREA')) el = el.parentNode;
    return el && el.nodeType === 1 && el.hasAttribute('href') ? el : null;
  }
  document.addEventListener('click', function (e) {
    var a = linkOf(e);
    if (!a || e.defaultPrevented || e.button !== 0 || a.hasAttribute('download')) return;
    var target = absRemote(a.getAttribute('href'));
    if (!target) return;
    var t = (a.getAttribute('target') || '').toLowerCase();
    var blank = t === '_blank' || e.ctrlKey || e.metaKey || e.shiftKey;
    var now = remoteBase();
    if (!blank && target.split('#')[0] === now.split('#')[0] && target.indexOf('#') !== -1) return; // in-page anchor
    if (t && t !== '_self' && t !== '_blank' && t !== '_top' && t !== '_parent' && !blank) return; // named frame
    e.preventDefault();
    post({ type: blank ? 'open' : 'go', url: target });
  }, false);
  document.addEventListener('auxclick', function (e) {
    var a = linkOf(e);
    if (!a || e.button !== 1) return;
    var target = absRemote(a.getAttribute('href'));
    if (target) { e.preventDefault(); post({ type: 'open', url: target }); }
  }, false);
  // Commands from the NodeBrowser window (never shown to page scripts).
  window.addEventListener('message', function (e) {
    if (e.source !== parent || !e.data || e.data.nb !== 1) return;
    e.stopImmediatePropagation();
    var d = e.data;
    if (d.cmd === 'find' && window.find) {
      var ok = String(d.text || '') !== '' && window.find(String(d.text), false, !!d.back, true);
      post({ type: 'found', ok: !!ok });
    } else if (d.cmd === 'zoom') {
      var z = Number(d.zoom) || 1;
      document.documentElement.style.zoom = z === 1 ? '' : String(z);
    } else if (d.cmd === 'relay') {
      var source = d.from === 'opener' ? window.opener : (popups[d.from] || (popups[d.from] = remoteWin(d.from)));
      var ev = new MessageEvent('message', { data: d.data, origin: String(d.origin || '') });
      try { Object.defineProperty(ev, 'source', { value: source }); } catch (err) { /* ignore */ }
      window.dispatchEvent(ev);
    } else if (d.cmd === 'closed' && popups[d.ref]) popups[d.ref]._state.closed = true;
  }, true);
  // Browser shortcuts still work when the page has the focus.
  var KEYS = { ArrowLeft: 1, ArrowRight: 1, KeyT: 1, KeyW: 1, KeyR: 1, KeyL: 1, KeyF: 1, KeyD: 1, Equal: 1, Minus: 1, Digit0: 1, NumpadAdd: 1, NumpadSubtract: 1 };
  document.addEventListener('keydown', function (e) {
    if (e.altKey && !e.ctrlKey && !e.metaKey && KEYS[e.code]) {
      e.preventDefault();
      post({ type: 'key', code: e.code, shift: e.shiftKey });
    }
  }, true);
  // Address of the link under the pointer (shown at the bottom, like a browser).
  var hovered = '';
  function hover(u) { if (u !== hovered) { hovered = u; post({ type: 'hover', url: u }); } }
  document.addEventListener('mouseover', function (e) {
    var a = linkOf(e);
    hover(a ? absRemote(a.getAttribute('href')) || '' : '');
  }, true);
  document.documentElement.addEventListener('mouseleave', function () { hover(''); });
  window.addEventListener('pagehide', function () { post({ type: 'leave' }); });

  function icon() {
    var l = document.querySelector('link[rel~="icon"][href]');
    var r = l ? remoteOf(l.href) : null;
    if (r) return r;
    try { return new URL('/favicon.ico', remoteBase()).href; } catch (e) { return ''; }
  }
  var last = '';
  function report(kind) {
    var url = remoteOf(location.href) || C.url;
    var key = kind + '|' + url + '|' + document.title;
    if (kind === 'title' && key === last) return;
    last = key;
    post({ type: 'nav', kind: kind, url: url, title: document.title || '', icon: icon() });
  }
  window.addEventListener('hashchange', function () { report('replace'); });
  window.addEventListener('popstate', function () { report('replace'); });
  function ready() {
    report('load');
    var t = document.querySelector('title');
    if (t) new MutationObserver(function () { report('title'); }).observe(t, { childList: true, characterData: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})
