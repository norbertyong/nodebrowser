'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CookieJar } = require('../lib/cookies');

test('cookie jar: domain, path, secure, expiry, httpOnly', () => {
  const jar = new CookieJar();
  const u = new URL('https://www.ex.com/app/login');
  jar.setAll(['sid=1; Path=/; HttpOnly; Secure', 'pref=dark; Domain=ex.com; Path=/', 'local=a', 'evil=1; Domain=other.com', 'gone=1; Max-Age=0'], u);
  assert.equal(jar.header(new URL('https://www.ex.com/app/x')), 'local=a; sid=1; pref=dark');
  assert.equal(jar.header(new URL('http://www.ex.com/')), 'pref=dark');
  assert.equal(jar.header(new URL('https://api.ex.com/')), 'pref=dark');
  assert.equal(jar.header(new URL('https://other.com/')), '');
  assert.equal(jar.header(u, { includeHttpOnly: false }), 'local=a; pref=dark');
  assert.equal(jar.set('sid=hacked', u, { fromScript: true }), true); // different path: new cookie
  assert.equal(jar.set('sid=hacked; Path=/', u, { fromScript: true }), false); // cannot overwrite HttpOnly
  jar.set('pref=x; Domain=ex.com; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT', u);
  assert.doesNotMatch(jar.header(u), /pref/);
});
