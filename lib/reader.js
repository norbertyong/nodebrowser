'use strict';
const http = require('node:http');
const https = require('node:https');
const { Resolver } = require('node:dns').promises;
const net = require('node:net');
const ipaddr = require('ipaddr.js');
const sanitize = require('sanitize-html');

const MAX_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 3;
const extraBlocked = ['192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','198.18.0.0/15','198.51.100.0/24','203.0.113.0/24'].map(x => ipaddr.parseCIDR(x));
function publicIPv4(value) {
  if (net.isIP(value) !== 4) return false;
  const ip = ipaddr.parse(value);
  return ip.range() === 'unicast' && !extraBlocked.some(([base, bits]) => ip.match(base, bits));
}
function validateURL(value, hosts) {
  if (typeof value !== 'string' || value.length > 2048) throw Error('URL invalide.');
  let url;
  try { url = new URL(value); } catch { throw Error('URL invalide.'); }
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.port) throw Error('Seuls HTTP et HTTPS sur les ports standards sont autorisés.');
  const host = url.hostname.toLowerCase();
  if (!host.includes('.') || host.endsWith('.') || net.isIP(host) || host.startsWith('[') || /\.(localhost|local|internal|lan|home|test|invalid|onion|arpa)$/.test(host)) throw Error('Nom de domaine non autorisé.');
  if (!hosts.has('*') && !hosts.has(host)) throw Error('Domaine absent de la liste autorisée.');
  url.hash = '';
  return url;
}
async function resolvePublic(host) {
  const resolver = new Resolver({timeout:1500, tries:1});
  const addresses = await resolver.resolve4(host);
  if (!addresses.length || addresses.some(a => !publicIPv4(a))) throw Error('Destination réseau interdite.');
  return addresses[0];
}
function fetchPinned(url, ip, timeout) {
  return new Promise((resolve,reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    let timer;
    const req = transport.request(url, {
      method:'GET', agent:false, family:4, autoSelectFamily:false,
      lookup:(_hostname, options, cb) => options.all ? cb(null,[{address:ip,family:4}]) : cb(null,ip,4),
      headers:{'User-Agent':'NodeBrowser/0.1 (private HTML reader)','Accept':'text/html, text/plain;q=0.9','Accept-Encoding':'identity','Connection':'close'}
    }, res => {
      res.on('error', reject);
      if ([301,302,303,307,308].includes(res.statusCode)) {
        res.destroy(); return resolve({location:res.headers.location || ''});
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.destroy(); return reject(Error('Le site distant a refusé la requête (HTTP '+res.statusCode+').'));
      }
      const type = String(res.headers['content-type'] || '').toLowerCase();
      if (!/^(text\/html|text\/plain|application\/xhtml\+xml)(?:;|$)/.test(type) ||
          (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')) {
        res.destroy(); return reject(Error('Type de contenu non pris en charge.'));
      }
      if (Number(res.headers['content-length']) > MAX_BYTES) {
        res.destroy(); return reject(Error('Page trop volumineuse.'));
      }
      let size=0; const chunks=[];
      res.on('data', chunk => {
        size+=chunk.length;
        if(size>MAX_BYTES) { req.destroy(Error('Page trop volumineuse.')); res.destroy(); return; }
        chunks.push(chunk);
      });
      res.on('aborted',()=>reject(Error('Réponse interrompue.')));
      res.on('end',()=>resolve({body:Buffer.concat(chunks).toString('utf8'),type}));
    });
    timer=setTimeout(()=>req.destroy(Error('Délai de réponse dépassé.')),timeout);
    req.on('error',reject); req.on('close',()=>clearTimeout(timer)); req.end();
  });
}
function cleanHTML(html, base) {
  const allowedTags=['article','main','section','header','footer','div','span','p','h1','h2','h3','h4','h5','h6','ul','ol','li','dl','dt','dd','blockquote','pre','code','strong','em','b','i','small','br','hr','table','thead','tbody','tr','th','td','caption','a'];
  return sanitize(html, {
    allowedTags, allowedAttributes:{a:['data-url','href']},
    allowedSchemes:[], allowProtocolRelative:false,
    nonTextTags:['script','style','textarea','option','noscript','iframe','object','embed','template','svg','math','head','form'],
    transformTags:{a:(_tag, attrs)=>{
      try {
        const u=new URL(attrs.href || '',base);
        if (!attrs.href || !['http:','https:'].includes(u.protocol) || u.username || u.password || u.href.length>2048) return {tagName:'span',attribs:{}};
        return {tagName:'a',attribs:{href:'#','data-url':u.href}};
      } catch { return {tagName:'span',attribs:{}}; }
    }}
  });
}
async function readPage(value,hosts) {
  let url=validateURL(value,hosts);
  const end=Date.now()+10000;
  for(let n=0;n<=MAX_REDIRECTS;n++){
    const ip=await resolvePublic(url.hostname);
    const remaining=end-Date.now();
    if(remaining<=0) throw Error('Délai de navigation dépassé.');
    const data=await fetchPinned(url,ip,remaining);
    if(Object.hasOwn(data,'location')){
      if(!data.location || n===MAX_REDIRECTS) throw Error('Redirection non prise en charge.');
      url=validateURL(new URL(data.location,url).href,hosts); continue;
    }
    const plain=data.type.startsWith('text/plain');
    return {url:url.href,html:plain?'':cleanHTML(data.body,url),text:plain?data.body:null};
  }
  throw Error('Navigation impossible.');
}
module.exports={publicIPv4,validateURL,cleanHTML,readPage};
