'use strict';
// Reader mode: fetches a page server-side and returns simplified, sanitized
// HTML (text, links, images through the engine), shown inside NodeBrowser.
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const sanitize = require('sanitize-html');
const { UserError, publicIPv4, validateURL, createResolver, pinnedLookup } = require('./net');
const { charsetOf } = require('./engine');

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 5;

function fetchPage(url, { lookup, timeout, userAgent }) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(url, {
      method: 'GET', agent: false, lookup, timeout,
      headers: {
        'User-Agent': userAgent, Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
        'Accept-Encoding': 'gzip, deflate, br', 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.7', Connection: 'close',
      },
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) { res.resume(); return resolve({ location: res.headers.location || '' }); }
      if (res.statusCode < 200 || res.statusCode >= 300) { res.resume(); return reject(new UserError('Le site distant a refusé la requête (HTTP ' + res.statusCode + ').')); }
      const type = String(res.headers['content-type'] || '').toLowerCase();
      if (!/^(text\/html|text\/plain|application\/xhtml\+xml)(?:;|$)/.test(type)) { res.resume(); return reject(new UserError('Type de contenu non pris en charge en mode lecture.')); }
      const enc = String(res.headers['content-encoding'] || 'identity').toLowerCase();
      const z = enc === 'gzip' ? zlib.createGunzip() : enc === 'deflate' ? zlib.createInflate() : enc === 'br' ? zlib.createBrotliDecompress() : null;
      if (!z && enc !== 'identity') { res.resume(); return reject(new UserError('Encodage non pris en charge.')); }
      const stream = z ? res.pipe(z) : res;
      if (z) res.on('error', (e) => z.destroy(e));
      let size = 0; const chunks = [];
      stream.on('data', (c) => {
        size += c.length;
        if (size > MAX_BYTES) { req.destroy(new UserError('Page trop volumineuse.')); stream.destroy(); return; }
        chunks.push(c);
      });
      stream.on('error', reject);
      stream.on('end', () => {
        const buf = Buffer.concat(chunks);
        let text;
        try { text = new TextDecoder(charsetOf(type, buf)).decode(buf); } catch { text = buf.toString('utf8'); }
        resolve({ body: text, type });
      });
    });
    req.on('timeout', () => req.destroy(new UserError('Délai de réponse dépassé.')));
    req.on('error', reject);
    req.end();
  });
}

const allowedTags = ['article', 'main', 'section', 'header', 'footer', 'div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li',
  'dl', 'dt', 'dd', 'blockquote', 'pre', 'code', 'strong', 'em', 'b', 'i', 'small', 'br', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'caption', 'a', 'img', 'figure', 'figcaption'];

function absolute(value, base) {
  try {
    const u = new URL(value || '', base);
    if (!value || !['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.href.length > 2048) return null;
    return u.href;
  } catch { return null; }
}

// Links and images carry the absolute URL in data-* attributes only; the
// NodeBrowser page decides what to do with them (no remote URL is loaded directly).
function cleanHTML(html, base) {
  return sanitize(html, {
    allowedTags,
    allowedAttributes: { a: ['data-url', 'href'], img: ['data-src', 'alt'] },
    allowedSchemes: [], allowProtocolRelative: false,
    nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'iframe', 'object', 'embed', 'template', 'svg', 'math', 'head', 'form', 'nav', 'button', 'select'],
    transformTags: {
      a: (_tag, attrs) => {
        const u = absolute(attrs.href, base);
        return u ? { tagName: 'a', attribs: { href: '#', 'data-url': u } } : { tagName: 'span', attribs: {} };
      },
      img: (_tag, attrs) => {
        const u = absolute(attrs.src || attrs['data-src'], base);
        return u ? { tagName: 'img', attribs: { 'data-src': u, alt: String(attrs.alt || '').slice(0, 200) } } : { tagName: 'span', attribs: {} };
      },
    },
    exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs['data-src'],
  });
}

async function readPage(value, hosts, { resolvePublic = createResolver(), ports = [], userAgent = 'Mozilla/5.0 NodeBrowser' } = {}) {
  let url = validateURL(value, hosts, { ports });
  const lookup = pinnedLookup(resolvePublic);
  const end = Date.now() + 15000;
  for (let n = 0; n <= MAX_REDIRECTS; n++) {
    const remaining = end - Date.now();
    if (remaining <= 0) throw new UserError('Délai de navigation dépassé.');
    const data = await fetchPage(url, { lookup, timeout: remaining, userAgent });
    if (Object.hasOwn(data, 'location')) {
      if (!data.location || n === MAX_REDIRECTS) throw new UserError('Trop de redirections.');
      url = validateURL(new URL(data.location, url).href, hosts, { ports });
      continue;
    }
    const plain = data.type.startsWith('text/plain');
    const title = plain ? '' : (/<title[^>]*>([^<]*)<\/title>/i.exec(data.body) || [])[1] || '';
    return { url: url.href, title: title.trim().slice(0, 300), html: plain ? '' : cleanHTML(data.body, url), text: plain ? data.body : null };
  }
  throw new UserError('Navigation impossible.');
}

module.exports = { publicIPv4, validateURL, cleanHTML, readPage };
