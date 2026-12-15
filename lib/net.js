'use strict';
// Network guard shared by the browser engine and the reader mode:
// strict URL validation, host allowlist, public IPv4 only, DNS pinning.
const net = require('node:net');
const { Resolver } = require('node:dns').promises;
const ipaddr = require('ipaddr.js');

class UserError extends Error {}

const extraBlocked = ['192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24']
  .map((x) => ipaddr.parseCIDR(x));

function publicIPv4(value) {
  if (net.isIP(value) !== 4) return false;
  const ip = ipaddr.parse(value);
  return ip.range() === 'unicast' && !extraBlocked.some(([base, bits]) => ip.match(base, bits));
}

// Allowlist entries: exact host, "*.example.com" (domain and subdomains) or "*" (everything).
function parseHosts(value) {
  return new Set(String(value || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
}

function hostAllowed(host, hosts) {
  if (hosts.has('*') || hosts.has(host)) return true;
  const parts = host.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    if (hosts.has('*.' + parts.slice(i).join('.'))) return true;
  }
  return false;
}

function validateURL(value, hosts, { ports = [] } = {}) {
  if (typeof value !== 'string' || value.length > 4096) throw new UserError('URL invalide.');
  let url;
  try { url = new URL(value); } catch { throw new UserError('URL invalide.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new UserError('Seuls HTTP et HTTPS sans identifiants dans l’adresse sont autorisés.');
  }
  if (url.port && !ports.includes(Number(url.port))) throw new UserError('Seuls les ports standards (80 et 443) sont autorisés.');
  const host = url.hostname.toLowerCase();
  if (!host.includes('.') || host.endsWith('.') || net.isIP(host) || host.startsWith('[')
    || /\.(localhost|local|internal|lan|home|test|invalid|onion|arpa|localdomain|intranet|corp)$/.test(host)) {
    throw new UserError('Nom de domaine non autorisé.');
  }
  if (!hostAllowed(host, hosts)) throw new UserError('Domaine absent de la liste autorisée (' + host + ').');
  url.hash = '';
  return url;
}

// Resolves a host to a verified public IPv4, with a short cache (one page loads
// dozens of resources from the same hosts).
function createResolver({ resolve4, ttl = 60000 } = {}) {
  const resolver = new Resolver({ timeout: 2500, tries: 2 });
  const lookup4 = resolve4 || ((host) => resolver.resolve4(host));
  const cache = new Map();
  return async function resolvePublic(host) {
    const hit = cache.get(host);
    if (hit && hit.end > Date.now()) return hit.ip;
    let addresses;
    try { addresses = await lookup4(host); } catch { throw new UserError('Adresse introuvable : ' + host + '.'); }
    if (!addresses.length || addresses.some((a) => !publicIPv4(a))) throw new UserError('Destination réseau interdite.');
    if (cache.size > 1000) cache.clear();
    cache.set(host, { ip: addresses[0], end: Date.now() + ttl });
    return addresses[0];
  };
}

// lookup() for http(s).request / Agent: every new connection uses the verified address.
function pinnedLookup(resolvePublic) {
  return (hostname, options, cb) => {
    resolvePublic(hostname).then(
      (ip) => (options && options.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4)),
      (err) => cb(err),
    );
  };
}

module.exports = { UserError, publicIPv4, parseHosts, hostAllowed, validateURL, createResolver, pinnedLookup };
