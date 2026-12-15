'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { proxify, rewriteSrcset, rewriteCSS, rewriteHTML } = require('../lib/rewrite');
const P = '/p/KEY/';
const page = new URL('https://ex.com/dir/page.html');

test('proxify resolves relative URLs and leaves special schemes', () => {
  assert.equal(proxify('/a?b=1', page, P), P + 'https://ex.com/a?b=1');
  assert.equal(proxify('img.png', page, P), P + 'https://ex.com/dir/img.png');
  assert.equal(proxify('//cdn.net/x.js', page, P), P + 'https://cdn.net/x.js');
  for (const v of ['#top', 'javascript:void(0)', 'data:image/png;base64,AA', 'mailto:a@b.c', 'blob:x', '']) assert.equal(proxify(v, page, P), v);
});
test('srcset with commas inside URLs', () => {
  assert.equal(rewriteSrcset('a.jpg 1x, https://cdn.x/w_1,h_2/b.jpg 2x', page, P), P + 'https://ex.com/dir/a.jpg 1x, ' + P + 'https://cdn.x/w_1,h_2/b.jpg 2x');
});
test('CSS url() and @import', () => {
  const out = rewriteCSS('@import "x.css";a{b:url(data:image/png;base64,A)}c{d:url( \'../f.woff2\' )}e{f:url(g.png)}', new URL('https://ex.com/css/m.css'), P);
  assert.match(out, /@import "\/p\/KEY\/https:\/\/ex.com\/css\/x.css"/);
  assert.match(out, /url\(data:image\/png;base64,A\)/);
  assert.match(out, /url\("\/p\/KEY\/https:\/\/ex.com\/f.woff2"\)/);
  assert.match(out, /url\("\/p\/KEY\/https:\/\/ex.com\/css\/g.png"\)/);
});
test('HTML rewrite: links, base, forms, CSP meta, integrity, injection', () => {
  const src = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src none"><meta charset=iso-8859-1>'
    + '<base href="/b/"><script src="app.js" integrity="sha384-x" nonce="n"></script></head><body><p>a &amp; b<a href="x?y=1&amp;z=2" target=_top>l</a>'
    + '<form action="/search" method=get><input name=q></form><svg><use href="#i"/></svg><div style="background:url(k.png)">t</div></body></html>';
  const out = rewriteHTML(src, page, { prefix: P, inject: '<script>SHIM</script>' });
  assert.ok(out.startsWith('<!doctype html><html><head><script>SHIM</script>'));
  assert.doesNotMatch(out, /Content-Security-Policy|integrity|nonce/);
  assert.match(out, /<meta charset="utf-8">/);
  assert.match(out, /<base href="\/p\/KEY\/https:\/\/ex.com\/b\/">/);
  assert.match(out, /<script src="\/p\/KEY\/https:\/\/ex.com\/b\/app.js">/);
  assert.match(out, /<a href="\/p\/KEY\/https:\/\/ex.com\/b\/x\?y=1&amp;z=2" target="_self">/);
  assert.match(out, /action="\/p\/KEY\/https:\/\/ex.com\/search"/);
  assert.match(out, /<use href="#i"\/>/);
  assert.match(out, /<p>a &amp; b/);
  assert.match(out, /style="background:url\(&quot;\/p\/KEY\/https:\/\/ex.com\/b\/k.png&quot;\)"/);
});
test('HTML rewrite keeps quotes safe and injects without head', () => {
  const out = rewriteHTML('<img src=i.png alt=\'say "hi" <b>\'>', page, { prefix: P, inject: '<i>X</i>' });
  assert.equal(out, '<i>X</i><img src="/p/KEY/https://ex.com/dir/i.png" alt="say &quot;hi&quot; <b>">');
});
