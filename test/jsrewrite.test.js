'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { rewriteJS } = require('../lib/jsrewrite');

const opts = { base: 'https://site.example/app/main.js', prefix: '/p/KEY/', prelude: false };
const rw = (src, o = {}) => rewriteJS(src, { ...opts, ...o });
// Runs rewritten code against stand-in helpers and reports what they saw.
function run(src, globals = {}) {
  const seen = [];
  const nb = {
    g: (o, k) => { seen.push('g:' + k); return k === 'location' ? fakeLoc : o[k]; },
    v: (k) => { seen.push('v:' + k); return k === 'location' ? fakeLoc : globals[k]; },
    s: (o, v) => { seen.push('s:' + String(v)); return v; },
    u: (x) => x,
    pm: (o, ...a) => { seen.push('pm:' + a.length); },
  };
  const fakeLoc = { pathname: '/remote/path', href: 'https://site.example/remote/path' };
  const out = new Function('__nb$', ...Object.keys(globals), src)(nb, ...Object.values(globals));
  return { seen, out };
}

test('location reads and writes go through the helpers', () => {
  const { seen, out } = run(rw('location.href = "/next"; return location.pathname;', { kind: 'handler' }));
  assert.deepEqual(seen, ['v:location', 'v:location']);
  assert.equal(out, '/remote/path');
  const w = run(rw('window.location = "/x"; location = "/y";'), { window: {} });
  assert.deepEqual(w.seen, ['s:/x', 's:/y']);
  assert.equal(rw('location += "#a"').includes('__nb$.s('), false); // compound: left untouched, still valid
});

test('frame-busting code sees itself as the top window', () => {
  const src = rw('if (window.top !== window.self) { window.top.location = window.self.location; }');
  assert.match(src, /__nb\$\.g\(\(window\),"top"\)/);
  new Function('__nb$', 'window', src); // valid syntax
});

test('unrelated properties and local names are left alone', () => {
  const src = 'var r = el.getBoundingClientRect().top; $(x).parent(); function f(location) { return location.x; } const top = 3;';
  assert.equal(rw(src), src);
  assert.equal(rw('a.parent.b'), 'a.parent.b');
});

test('postMessage with a target origin is relaxed, one argument is not', () => {
  assert.match(rw('parent.postMessage({a:1}, "https://site.example")'), /__nb\$\.pm\(/);
  assert.equal(rw('worker.postMessage(1)'), 'worker.postMessage(1)');
});

test('module imports are proxied; relative ones resolve naturally', () => {
  const src = rw('import a from "/lib/a.js"; import b from "./b.js"; export * from "https://cdn.example/c.js"; import("/d.js");');
  assert.match(src, /from "\/p\/KEY\/https:\/\/site\.example\/lib\/a\.js"/);
  assert.match(src, /from "\.\/b\.js"/);
  assert.match(src, /from "\/p\/KEY\/https:\/\/cdn\.example\/c\.js"/);
  assert.match(src, /import\("\/p\/KEY\/https:\/\/site\.example\/d\.js"\)/);
  assert.match(rw('import(name)'), /import\(__nb\$\.u\(\(name\),"https:\/\/site\.example\/app\/main\.js"\)\)/);
});

test('prelude goes after directives and hashbang; broken code is returned unchanged', () => {
  const out = rewriteJS('#!/usr/bin/env node\n"use strict";\nlocation.x;', { ...opts, prelude: true });
  assert.match(out, /^#!\/usr\/bin\/env node\n"use strict";\nvar __nb\$=/);
  assert.equal(rw('this is ( not javascript location'), 'this is ( not javascript location');
  assert.equal(rw('var x = 1;'), 'var x = 1;');
});

test('shorthand properties and handlers keep their meaning', () => {
  assert.match(rw('f({location})'), /\{location:__nb\$\.v\("location"\)\}/);
  const h = rw('return top.location.href', { kind: 'handler' });
  assert.match(h, /__nb\$\.g\(\(\(__nb\$\.v\("top"\)\)\),"location"\)/);
});
