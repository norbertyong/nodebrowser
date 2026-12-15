'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { publicIPv4, validateURL, hostAllowed, parseHosts } = require('../lib/net');
const { cleanHTML } = require('../lib/reader');

test('public IPv4 only', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '192.0.2.1', '198.18.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(publicIPv4(ip), false, ip);
  assert.equal(publicIPv4('8.8.8.8'), true);
});
test('URL validation and host allowlist', () => {
  const hosts = new Set(['example.com']);
  assert.equal(validateURL('https://example.com/a#b', hosts).href, 'https://example.com/a');
  for (const url of ['file:///etc/passwd', 'http://127.0.0.1', 'http://2130706433', 'http://169.254.169.254', 'http://[::1]', 'https://example.com:444/', 'https://user:pass@example.com/', 'https://example.com.evil.org/', 'https://localhost/', 'https://printer.lan/']) assert.throws(() => validateURL(url, hosts), undefined, url);
  assert.equal(validateURL('https://example.com:8080/', hosts, { ports: [8080] }).port, '8080');
});
test('wildcard allowlist entries', () => {
  const hosts = parseHosts(' *.Example.org , exact.net');
  assert.equal(hostAllowed('example.org', hosts), true);
  assert.equal(hostAllowed('a.b.example.org', hosts), true);
  assert.equal(hostAllowed('example.org.evil.com', hosts), false);
  assert.equal(hostAllowed('sub.exact.net', hosts), false);
  assert.equal(hostAllowed('anything.com', parseHosts('*')), true);
});
test('reader mode removes active content and keeps only data-* URLs', () => {
  const out = cleanHTML('<script>alert(1)</script><img src=x onerror=alert(1)><iframe src=x></iframe><form action=x><input></form><svg><script>x</script></svg><a onclick=x href="/hello">OK</a><a href="javascript:alert(1)">bad</a>', new URL('https://example.com/'));
  assert.doesNotMatch(out, /<script|<iframe|<form|<svg|onclick|onerror|javascript:|\ssrc=/i);
  assert.match(out, /data-url="https:\/\/example.com\/hello"/);
  assert.match(out, /<img data-src="https:\/\/example.com\/x"/);
});
test('attacker-supplied data-url is not trusted', () => {
  const out = cleanHTML('<a data-url="http://127.0.0.1" href="/ok">link</a>', new URL('https://example.com/'));
  assert.doesNotMatch(out, /127\.0\.0\.1/); assert.match(out, /example\.com\/ok/);
});
