'use strict';
// Rewrites remote HTML and CSS so that every link, resource and form goes
// back through NodeBrowser (/p/<key>/<absolute URL>). Only opening tags that
// need a change are re-serialized; the rest of the document is kept byte for byte.
const { Parser } = require('htmlparser2');
const { decodeHTMLAttribute } = require('entities');
const { rewriteJS } = require('./jsrewrite');

const PASS = /^\s*(#|javascript:|data:|blob:|about:|mailto:|tel:|sms:|geo:|magnet:)/i;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function proxify(raw, base, prefix) {
  const value = String(raw).trim();
  if (!value || PASS.test(value)) return raw;
  let abs;
  try { abs = new URL(value, base); } catch { return raw; }
  if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return raw;
  return prefix + abs.href;
}

// srcset parsing following the HTML candidate rules (URLs may contain commas).
function rewriteSrcset(value, base, prefix) {
  const out = [];
  let i = 0;
  const s = String(value);
  while (i < s.length) {
    while (i < s.length && /[\s,]/.test(s[i])) i++;
    if (i >= s.length) break;
    let j = i;
    while (j < s.length && !/\s/.test(s[j])) j++;
    let url = s.slice(i, j);
    let desc = '';
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      let k = j;
      let depth = 0;
      while (k < s.length) {
        if (s[k] === '(') depth++;
        else if (s[k] === ')') depth = Math.max(0, depth - 1);
        else if (s[k] === ',' && depth === 0) break;
        k++;
      }
      desc = s.slice(j, k).trim();
      j = k + 1;
    }
    out.push(proxify(url, base, prefix) + (desc ? ' ' + desc : ''));
    i = j;
  }
  return out.join(', ');
}

function rewriteCSS(css, base, prefix) {
  return String(css)
    .replace(/url\(\s*(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|([^)\s'"]*))\s*\)/gi, (m, dq, sq, bare) => {
      const raw = dq ?? sq ?? bare ?? '';
      if (!raw || PASS.test(raw)) return m;
      return 'url("' + proxify(raw.replace(/\\(.)/g, '$1'), base, prefix).replace(/["\\\n]/g, (c) => (c === '\n' ? '' : '\\' + c)) + '")';
    })
    .replace(/@import\s+(["'])([^"']+)\1/gi, (m, q, raw) => '@import "' + proxify(raw, base, prefix).replace(/"/g, '\\"') + '"');
}

const JS_TYPES = /^(|text\/javascript|application\/javascript|application\/x-javascript|text\/ecmascript|application\/ecmascript|module|text\/jscript)$/i;

// <script type="importmap">: addresses of modules (values, and scope keys).
function rewriteImportMap(json, base, prefix) {
  let map;
  try { map = JSON.parse(json); } catch { return json; }
  const fix = (v) => (typeof v === 'string' && /^(\/|\.|https?:)/i.test(v) ? proxify(v, base, prefix) : v);
  const fixAll = (o) => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [/^(\/|\.|https?:)/i.test(k) ? fix(k) : k, fix(v)])) : o);
  if (map.imports) map.imports = fixAll(map.imports);
  if (map.scopes && typeof map.scopes === 'object') {
    map.scopes = Object.fromEntries(Object.entries(map.scopes).map(([k, v]) => [fix(k), fixAll(v)]));
  }
  return JSON.stringify(map).replace(/</g, '\\u003c');
}

const escapeAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const keepRaw = (v) => String(v).replace(/"/g, '&quot;');

function rewriteMetaRefresh(content, base, prefix) {
  const m = /^(\s*\d*(?:\.\d+)?\s*[;,]?\s*(?:url\s*=\s*)?)(['"]?)(.*?)\2\s*$/i.exec(content);
  if (!m || !m[3]) return content;
  return m[1] + proxify(m[3], base, prefix);
}

// html: decoded string. page: URL of the document. Returns the rewritten HTML.
function rewriteHTML(html, page, { prefix, inject = '' }) {
  const edits = [];
  let base = page;
  let headEnd = -1, htmlEnd = -1, doctypeEnd = -1;
  let styleStart = -1;
  let script = null; // { start, type } of the open <script>
  let firstScript = -1;

  const parser = new Parser({
    onprocessinginstruction(name) {
      if (name.toLowerCase() === '!doctype' && doctypeEnd === -1) doctypeEnd = parser.endIndex + 1;
    },
    onopentag(name, attribs) {
      const start = parser.startIndex, end = parser.endIndex + 1;
      const tag = name.toLowerCase();
      if (tag === 'head' && headEnd === -1) headEnd = end;
      if (tag === 'html' && htmlEnd === -1) htmlEnd = end;
      if (tag === 'style') styleStart = end;
      if (tag === 'script') {
        if (firstScript === -1) firstScript = start;
        script = { start: end, type: String(attribs.type === undefined ? '' : decodeHTMLAttribute(attribs.type)).trim().toLowerCase() };
      }
      const out = {};
      let changed = false;
      const get = (k) => (attribs[k] === undefined ? undefined : decodeHTMLAttribute(attribs[k]));

      if (tag === 'meta') {
        const equiv = String(get('http-equiv') || '').toLowerCase();
        if (equiv === 'content-security-policy' || equiv === 'content-security-policy-report-only' || equiv === 'x-frame-options') {
          edits.push({ start, end, text: '' });
          return;
        }
      }
      if (tag === 'base' && attribs.href !== undefined) {
        try { base = new URL(get('href'), page); } catch { /* keep page */ }
      }
      for (const [key, raw] of Object.entries(attribs)) {
        const k = key.toLowerCase();
        let value = null; // null = unchanged
        if (k === 'href' || k === 'src' || k === 'action' || k === 'formaction' || k === 'poster' || k === 'background' || k === 'xlink:href'
          || (k === 'data' && tag === 'object') || (k === 'manifest' && tag === 'html')) {
          const v = get(key);
          let next = tag === 'base' ? proxify(v, page, prefix) : proxify(v, base, prefix);
          if (k === 'href' && /^\s*javascript:/i.test(v)) {
            const code = v.replace(/^\s*javascript:/i, '');
            let js = code;
            try { js = decodeURIComponent(code); } catch { /* raw */ }
            const out = rewriteJS(js, { kind: 'handler' });
            if (out !== js) next = 'javascript:' + out;
          }
          if (next !== v) value = next;
        } else if (k === 'srcset' || k === 'imagesrcset') {
          value = rewriteSrcset(get(key), base, prefix);
        } else if (k === 'style') {
          const v = get(key);
          const next = rewriteCSS(v, base, prefix);
          if (next !== v) value = next;
        } else if (k.startsWith('on') && k.length > 2) {
          const v = get(key);
          const next = rewriteJS(v, { kind: 'handler' });
          if (next !== v) value = next;
        } else if (k === 'integrity' || k === 'nonce' || k === 'ping') {
          changed = true;
          continue; // contents are rewritten: subresource integrity cannot match
        } else if (k === 'target' && /^_(top|parent)$/i.test(get(key))) {
          value = '_self';
        } else if (tag === 'meta' && k === 'charset') {
          value = 'utf-8';
        } else if (tag === 'meta' && k === 'content') {
          const equiv = String(get('http-equiv') || '').toLowerCase();
          if (equiv === 'refresh') value = rewriteMetaRefresh(get(key), base, prefix);
          else if (equiv === 'content-type') value = 'text/html; charset=utf-8';
        }
        if (value !== null) { changed = true; out[key] = escapeAttr(value); } else out[key] = keepRaw(raw);
      }
      if (!changed) return;
      const selfClosing = html.slice(start, end).endsWith('/>') && !VOID.has(tag);
      const attrs = Object.entries(out).map(([k, v]) => ' ' + k + '="' + v + '"').join('');
      edits.push({ start, end, text: '<' + name + attrs + (selfClosing ? ' />' : '>') });
    },
    onclosetag(name, implied) {
      if (name.toLowerCase() === 'script' && script) {
        const code = html.slice(script.start, parser.startIndex);
        let next = code;
        if (script.type === 'importmap') next = rewriteImportMap(code, base, prefix);
        else if (JS_TYPES.test(script.type)) next = rewriteJS(code, { kind: script.type === 'module' ? 'module' : 'script', base, prefix, prelude: false }).replace(/<\/script/gi, '<\\/script');
        if (next !== code && !implied) edits.push({ start: script.start, end: parser.startIndex, text: next });
        script = null;
      }
      if (name.toLowerCase() === 'style' && styleStart !== -1 && !implied) {
        const css = html.slice(styleStart, parser.startIndex);
        const next = rewriteCSS(css, base, prefix);
        if (next !== css) edits.push({ start: styleStart, end: parser.startIndex, text: next });
        styleStart = -1;
      }
    },
  }, { decodeEntities: false, lowerCaseTags: false, lowerCaseAttributeNames: true, recognizeSelfClosing: true });
  parser.parseComplete(html);

  let at = headEnd !== -1 ? headEnd : htmlEnd !== -1 ? htmlEnd : Math.max(doctypeEnd, 0);
  if (firstScript !== -1 && firstScript < at) at = firstScript; // the shim must run before every page script
  if (inject) edits.push({ start: at, end: at, text: inject, insert: true });
  edits.sort((a, b) => a.start - b.start || (a.insert ? -1 : 0) - (b.insert ? -1 : 0));
  let result = '';
  let pos = 0;
  for (const e of edits) {
    if (e.start < pos) continue; // overlapping edit (malformed markup): keep the first
    result += html.slice(pos, e.start) + e.text;
    pos = e.end;
  }
  return result + html.slice(pos);
}

module.exports = { proxify, rewriteSrcset, rewriteCSS, rewriteHTML, rewriteImportMap };
