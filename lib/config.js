'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {parseEnv}=require('node:util');
const crypto=require('node:crypto');
const keys=['NODEBROWSER_ORIGIN','NODEBROWSER_PASSWORD','NODEBROWSER_SESSION_SECRET','NODEBROWSER_PROXY_ENABLED','NODEBROWSER_ALLOWED_HOSTS'];
function readLocal(root){
  const filename=path.join(root,'.env');
  let fd;
  try { fd=fs.openSync(filename,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK); }
  catch(e){if(e.code==='ENOENT') return null;throw e;}
  try{
    const stat=fs.fstatSync(fd);
    if(!stat.isFile() || (stat.mode&0o077)!==0 || stat.size>16384) throw Error('.env doit être un fichier privé (chmod 600), non symbolique, de taille raisonnable.');
    return parseEnv(fs.readFileSync(fd,'utf8'));
  }finally{fs.closeSync(fd);}
}
function config(root, env=process.env){
  const local=readLocal(root)||{};
  const out={};
  for(const key of keys) out[key]=env[key]??local[key]??'';
  validate(out);
  return out;
}
function validate(c){
  let origin;
  try {origin=new URL(c.NODEBROWSER_ORIGIN);}catch{throw Error('Origine HTTPS invalide.');}
  if(origin.protocol!=='https:' || origin.origin!==c.NODEBROWSER_ORIGIN || origin.port || !origin.hostname.includes('.')) throw Error('Origine HTTPS requise, sans port ni slash final.');
  if(c.NODEBROWSER_PASSWORD.length<16 || c.NODEBROWSER_SESSION_SECRET.length<32 || c.NODEBROWSER_PASSWORD===c.NODEBROWSER_SESSION_SECRET) throw Error('Secrets distincts requis : mot de passe >=16 et secret de session >=32 caractères.');
  if(!['','0','1'].includes(c.NODEBROWSER_PROXY_ENABLED)) throw Error('NODEBROWSER_PROXY_ENABLED doit être 0 ou 1.');
  const hosts=c.NODEBROWSER_ALLOWED_HOSTS.split(',').map(s=>s.trim()).filter(Boolean);
  if(c.NODEBROWSER_PROXY_ENABLED==='1'&&!hosts.length)throw Error('Liste de domaines autorisés obligatoire.');
}
function initialize(root, origin, env=process.env){
  const existing=readLocal(root);
  if(existing){
    const c=config(root,env);
    if(origin && origin!==c.NODEBROWSER_ORIGIN)throw Error('Origine différente de la configuration existante. Modifier explicitement la configuration avant de relancer.');
    return {created:false,origin:c.NODEBROWSER_ORIGIN,external:keys.some(k=>env[k]!==undefined)};
  }
  // Existing cPanel secrets are authoritative. Never persist or print them.
  const values={
    NODEBROWSER_ORIGIN:origin||env.NODEBROWSER_ORIGIN||'',
    NODEBROWSER_PASSWORD:crypto.randomBytes(24).toString('hex'),
    NODEBROWSER_SESSION_SECRET:crypto.randomBytes(32).toString('hex'),
    NODEBROWSER_PROXY_ENABLED:'0',
    NODEBROWSER_ALLOWED_HOSTS:'example.com,example.org'
  };
  if(origin&&env.NODEBROWSER_ORIGIN&&origin!==env.NODEBROWSER_ORIGIN)throw Error('Origine différente de la variable cPanel.');
  validate(values);
  const merged={...values};for(const k of keys)if(env[k]!==undefined)merged[k]=env[k];
  validate(merged);
  // Exclusive creation, owner-only permissions; existing config is never replaced.
  fs.writeFileSync(path.join(root,'.env'),Object.entries(values).map(([k,v])=>k+'='+v).join('\n')+'\n',{flag:'wx',mode:0o600});
  return {created:true,origin:merged.NODEBROWSER_ORIGIN,external:keys.some(k=>env[k]!==undefined)};
}
module.exports={config,initialize};
