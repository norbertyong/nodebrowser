'use strict';
// Rewrites remote JavaScript so that page scripts see the remote site's
// address instead of NodeBrowser's:
//   location, window.location, document.location  -> __nb$.g(...)/__nb$.v(...)
//   window.top, window.parent, top, parent         -> the page itself (no frame busting)
//   x.location = url, location = url               -> __nb$.s(...) (navigation stays proxied)
//   import '/a.js', import('/b.js')                -> NodeBrowser addresses
// The helpers are defined by public/shim.js (pages) or by WORKER_PRELUDE
// (workers). Anything that cannot be parsed is returned unchanged.
const crypto = require('node:crypto');
const acorn = require('acorn');

const WATCH = /\b(location|top|parent|import|postMessage)\b/;
const NAMES = new Set(['location', 'top', 'parent']);
const WINDOWISH = new Set(['window', 'self', 'globalThis', 'frames']);
// Fallback when the shim is not there (unexpected context): behaves like the original code.
const PRELUDE = 'var __nb$=globalThis.__nb$||{g:function(o,k){return o==null?void 0:o[k]},v:function(k){return globalThis[k]},'
  + 's:function(o,v){return o==null?(globalThis.location=v):(o.location=v)},u:function(x){return x},'
  + 'pm:function(o){return o.postMessage.apply(o,[].slice.call(arguments,1))}};\n';

function parse(src, kind) {
  const opts = { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: kind === 'handler', allowAwaitOutsideFunction: false };
  if (kind === 'module') return acorn.parse(src, { ...opts, sourceType: 'module' });
  try { return acorn.parse(src, { ...opts, sourceType: 'script' }); } catch (err) {
    if (kind === 'handler') throw err;
    return acorn.parse(src, { ...opts, sourceType: 'module', allowAwaitOutsideFunction: true });
  }
}

function proxify(spec, base, prefix) {
  if (typeof spec !== 'string') return null;
  if (!/^(\/|https?:)/i.test(spec)) return null; // relative or bare specifiers resolve correctly as they are
  try {
    const abs = new URL(spec, base);
    if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return null;
    return prefix + abs.href;
  } catch { return null; }
}

function bindings(pattern, out) {
  if (!pattern) return;
  if (pattern.type === 'Identifier') out.add(pattern.name);
  else if (pattern.type === 'ObjectPattern') for (const p of pattern.properties) bindings(p.type === 'RestElement' ? p.argument : p.value, out);
  else if (pattern.type === 'ArrayPattern') for (const e of pattern.elements) bindings(e, out);
  else if (pattern.type === 'RestElement') bindings(pattern.argument, out);
  else if (pattern.type === 'AssignmentPattern') bindings(pattern.left, out);
}

// Names declared somewhere in the file: a local "location" must not be replaced.
function declared(ast) {
  const out = new Set();
  (function visit(node) {
    if (!node || typeof node.type !== 'string') return;
    switch (node.type) {
      case 'VariableDeclarator': bindings(node.id, out); break;
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression':
        if (node.id) out.add(node.id.name);
        for (const p of node.params) bindings(p, out);
        break;
      case 'ClassDeclaration': case 'ClassExpression': if (node.id) out.add(node.id.name); break;
      case 'CatchClause': bindings(node.param, out); break;
      case 'ImportSpecifier': case 'ImportDefaultSpecifier': case 'ImportNamespaceSpecifier': out.add(node.local.name); break;
      default: break;
    }
    for (const k in node) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      const v = node[k];
      if (Array.isArray(v)) v.forEach(visit); else if (v && typeof v === 'object') visit(v);
    }
  })(ast);
  return out;
}

function transform(src, { kind = 'script', base = null, prefix = null } = {}) {
  const ast = parse(src, kind);
  const shadow = declared(ast);
  const edits = [];
  const add = (start, end, build) => edits.push({ start, end, build });
  const isWindow = (n) => n.type === 'Identifier' && WINDOWISH.has(n.name) && !shadow.has(n.name);
  let text; // defined below (needs sorted edits)

  function visit(node, parent, key, pattern) {
    if (!node || typeof node.type !== 'string') return;
    const t = node.type;

    if (t === 'Identifier') {
      if (pattern || !NAMES.has(node.name) || shadow.has(node.name) || !parent) return;
      const pt = parent.type;
      if ((pt === 'MemberExpression' && key === 'property' && !parent.computed)
        || ((pt === 'Property' || pt === 'MethodDefinition' || pt === 'PropertyDefinition') && key === 'key' && !parent.computed)
        || pt === 'LabeledStatement' || pt === 'BreakStatement' || pt === 'ContinueStatement'
        || pt === 'ExportSpecifier' || pt === 'MetaProperty' || pt === 'UpdateExpression' || (pt === 'AssignmentExpression' && key === 'left')
        || (pt === 'UnaryExpression' && parent.operator === 'delete')) return;
      if (pt === 'Property' && parent.shorthand && key === 'value') {
        add(parent.start, parent.end, () => node.name + ':__nb$.v("' + node.name + '")');
        return;
      }
      add(node.start, node.end, () => '(__nb$.v("' + node.name + '"))');
      return;
    }

    if (t === 'AssignmentExpression' && node.operator === '=' && !pattern) {
      const l = node.left;
      const target = l.type === 'Identifier' && l.name === 'location' && !shadow.has('location') ? 'null'
        : l.type === 'MemberExpression' && !l.computed && !l.optional && l.property.name === 'location' && l.object.type !== 'Super' ? l.object : null;
      if (target) {
        add(node.start, node.end, () => '(__nb$.s(' + (target === 'null' ? 'null' : '(' + text(target.start, target.end) + ')') + ',(' + text(node.right.start, node.right.end) + ')))');
        if (target !== 'null') visit(target, l, 'object', false);
        visit(node.right, node, 'right', false);
        return;
      }
      if (l.type !== 'MemberExpression') {
        visit(l, node, 'left', true);
        visit(node.right, node, 'right', false);
        return;
      }
    }

    // x.postMessage(data, "https://site") from an opaque origin never arrives: __nb$.pm relaxes the target origin.
    if (t === 'CallExpression' && !node.optional && node.callee.type === 'MemberExpression' && !node.callee.computed && !node.callee.optional
      && node.callee.property.name === 'postMessage' && node.callee.object.type !== 'Super' && node.arguments.length >= 2) {
      const args = node.arguments;
      add(node.start, node.end, () => '(__nb$.pm((' + text(node.callee.object.start, node.callee.object.end) + '),' + text(args[0].start, args[args.length - 1].end) + '))');
      visit(node.callee.object, node.callee, 'object', false);
      for (const arg of args) visit(arg, node, 'arguments', false);
      return;
    }

    if (t === 'MemberExpression' && !node.computed && !node.optional && NAMES.has(node.property.name) && node.object.type !== 'Super') {
      const name = node.property.name;
      const writes = pattern
        || (parent && ((parent.type === 'AssignmentExpression' && key === 'left') || parent.type === 'UpdateExpression'
          || (parent.type === 'UnaryExpression' && parent.operator === 'delete')
          || ((parent.type === 'ForInStatement' || parent.type === 'ForOfStatement') && key === 'left')))
        || (parent && (parent.type === 'CallExpression' || parent.type === 'NewExpression') && key === 'callee')
        || (parent && parent.type === 'TaggedTemplateExpression' && key === 'tag');
      // top/parent are common property names (rect.top, $(el).parent()): only window-like objects.
      const relevant = name === 'location' || isWindow(node.object)
        || (node.object.type === 'MemberExpression' && !node.object.computed && (NAMES.has(node.object.property.name) || WINDOWISH.has(node.object.property.name)));
      if (!writes && relevant) {
        add(node.start, node.end, () => '(__nb$.g((' + text(node.object.start, node.object.end) + '),"' + name + '"))');
      }
      visit(node.object, node, 'object', false);
      return;
    }

    if (prefix && base && (t === 'ImportDeclaration' || t === 'ExportAllDeclaration' || t === 'ExportNamedDeclaration') && node.source) {
      const next = proxify(node.source.value, base, prefix);
      if (next) add(node.source.start, node.source.end, () => JSON.stringify(next));
    }
    if (t === 'ImportExpression') {
      const s = node.source;
      if (s.type === 'Literal' && typeof s.value === 'string') {
        const next = prefix && base ? proxify(s.value, base, prefix) : null;
        if (next) add(s.start, s.end, () => JSON.stringify(next));
      } else {
        // Same range as the expression it wraps: skip itself when writing the inner text.
        add(s.start, s.end, (self) => '__nb$.u((' + text(s.start, s.end, self) + ')' + (base ? ',' + JSON.stringify(String(base)) : '') + ')');
        visit(s, node, 'source', false);
      }
      return;
    }

    // Pattern positions: identifiers there are bindings or assignment targets.
    for (const k in node) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      const v = node[k];
      let p = pattern;
      if (t === 'VariableDeclarator' && k === 'id') p = true;
      else if ((t === 'FunctionDeclaration' || t === 'FunctionExpression' || t === 'ArrowFunctionExpression') && (k === 'params' || k === 'id')) p = true;
      else if ((t === 'ClassDeclaration' || t === 'ClassExpression') && k === 'id') p = true;
      else if (t === 'CatchClause' && k === 'param') p = true;
      else if ((t === 'ForInStatement' || t === 'ForOfStatement') && k === 'left') p = v.type !== 'VariableDeclaration';
      else if (t === 'AssignmentPattern') p = k === 'left' ? true : false;
      else if (t === 'Property' && pattern && k === 'key') p = false;
      else if (t === 'ImportSpecifier' || t === 'ImportDefaultSpecifier' || t === 'ImportNamespaceSpecifier' || t === 'ExportSpecifier') p = true;
      else if (t === 'MemberExpression') p = false;
      else if (!(t === 'ObjectPattern' || t === 'ArrayPattern' || t === 'RestElement' || (t === 'Property' && pattern))) p = false;
      if (t === 'Property' && node.computed && k === 'key') p = false;
      if (Array.isArray(v)) { for (const c of v) visit(c, node, k, p); } else if (v && typeof v === 'object') visit(v, node, k, p);
    }
  }
  visit(ast, null, null, false);
  if (!edits.length) return { code: src, changed: false, ast };

  edits.sort((a, b) => a.start - b.start || b.end - a.end);
  const starts = edits.map((e) => e.start);
  text = function (s, e, skip) {
    let lo = 0, hi = starts.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (starts[mid] < s) lo = mid + 1; else hi = mid; }
    let out = '', pos = s;
    for (let i = lo; i < edits.length && edits[i].start < e; i++) {
      const ed = edits[i];
      if (ed === skip || ed.start < pos || ed.end > e) continue; // nested in an edit already written (or overlapping)
      out += src.slice(pos, ed.start) + ed.build(ed);
      pos = ed.end;
    }
    return out + src.slice(pos, e);
  };
  return { code: text(0, src.length), changed: true, ast };
}

// Where the fallback helpers can go: after a hashbang and the directive prologue ("use strict").
function preludeAt(src, ast) {
  let at = 0;
  for (const st of ast.body) {
    if (st.type === 'ExpressionStatement' && typeof st.directive === 'string') at = st.end; else break;
  }
  if (at === 0 && src.startsWith('#!')) { const nl = src.indexOf('\n'); at = nl === -1 ? src.length : nl + 1; }
  return at;
}

const cache = new Map();
let cacheSize = 0;
const CACHE_MAX = 48 * 1024 * 1024;

// kind: 'script' (external or inline, classic or module), 'module', 'handler' (onclick="…").
// header: code that must run first (worker helpers); it is inserted even when nothing else changes.
function rewriteJS(src, { kind = 'script', base = null, prefix = null, prelude = kind !== 'handler', header = '' } = {}) {
  src = String(src);
  if (!header && !WATCH.test(src)) return src;
  const id = crypto.createHash('sha1').update(kind + '|' + (prefix || '') + '|' + (base ? String(base) : '') + '|' + prelude + '|' + header + '|').update(src).digest('base64');
  const hit = cache.get(id);
  if (hit !== undefined) { cache.delete(id); cache.set(id, hit); return hit; }
  let out = src;
  try {
    // Root-relative imports resolve against the script's own address: the base matters only for them.
    const r = WATCH.test(src) ? transform(src, { kind, base, prefix }) : { code: src, changed: false, ast: parse(src, kind) };
    const add = (r.changed && prelude ? PRELUDE : '');
    if (r.changed || header) {
      // Edits never touch the directive prologue: its position is the same in the output.
      const at = preludeAt(src, r.ast);
      out = r.code.slice(0, at) + (at ? '\n' : '') + header + add + r.code.slice(at);
    }
  } catch { out = header ? header + src : src; }
  if (src.length < 4 * 1024 * 1024) {
    cache.set(id, out);
    cacheSize += out.length;
    for (const [k, v] of cache) { if (cacheSize <= CACHE_MAX) break; cache.delete(k); cacheSize -= v.length; }
  }
  return out;
}

module.exports = { rewriteJS, transform, PRELUDE };
