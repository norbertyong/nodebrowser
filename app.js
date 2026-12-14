'use strict';
const http=require('node:http');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {readPage}=require('./lib/reader');
const origin=process.env.NODEBROWSER_ORIGIN;
const password=process.env.NODEBROWSER_PASSWORD || '';
const secret=process.env.NODEBROWSER_SESSION_SECRET || '';
const enabled=process.env.NODEBROWSER_PROXY_ENABLED==='1';
const hosts=new Set((process.env.NODEBROWSER_ALLOWED_HOSTS || '').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean));
if(!origin || new URL(origin).origin!==origin || !origin.startsWith('https://') || password.length<16 || secret.length<32 || password===secret) {
  throw Error('Configuration requise : origine HTTPS sans slash final, mot de passe >=16 caractères et secret indépendant >=32 caractères.');
}
if(enabled && !hosts.size) throw Error('Liste de domaines obligatoire.');
const COOKIE='__Host-nodebrowser';
const duration=8*3600;
const digest=s=>crypto.createHash('sha256').update(s).digest();
const equal=(a,b)=>crypto.timingSafeEqual(digest(a),digest(b));
const sign=s=>crypto.createHmac('sha256',secret).update(s).digest('hex');
function token(){
  const payload=crypto.randomBytes(24).toString('hex')+'.'+(Math.floor(Date.now()/1000)+duration);
  return payload+'.'+sign(payload);
}
function session(req){
  const raw=(req.headers.cookie || '').split(';').map(s=>s.trim()).find(s=>s.startsWith(COOKIE+'='));
  if(!raw) return null;
  const t=raw.slice(COOKIE.length+1), parts=t.split('.');
  if(!/^[a-f0-9]{48}$/.test(parts[0]) || !/^\d{10}$/.test(parts[1] || '') || !/^[a-f0-9]{64}$/.test(parts[2] || '') || parts.length!==3) return null;
  if(Number(parts[1])<=Date.now()/1000 || !equal(parts[2],sign(parts[0]+'.'+parts[1]))) return null;
  return parts[0];
}
const limits=new Map();
function limit(key,max,interval){
  const now=Date.now();
  for(const [k,v] of limits) if(v.end<=now) limits.delete(k);
  if(!limits.has(key)){
    if(limits.size>=1000) return false;
    limits.set(key,{count:0,end:now+interval});
  }
  const v=limits.get(key); return ++v.count<=max;
}
function json(res,status,value){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));}
async function body(req){
  if((req.headers['content-type'] || '').split(';')[0]!=='application/json') throw Error('JSON requis.');
  let size=0;const chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>4096) throw Error('Requête trop grande.');chunks.push(chunk);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
const staticFiles={
  '/':['index.html','text/html'],
  '/app.js':['app.js','application/javascript'],
  '/style.css':['style.css','text/css']
};
let active=0;
const server=http.createServer(async(req,res)=>{
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'");
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  res.setHeader('Cache-Control','no-store');
  const route=(req.url || '').split('?')[0];
  try{
    if(req.method==='GET' && Object.hasOwn(staticFiles,route)){
      const [file,type]=staticFiles[route];
      res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});
      return res.end(fs.readFileSync(path.join(__dirname,'public',file)));
    }
    if(req.method==='GET' && route==='/health') return json(res,200,{status:'ok'});
    if(req.method==='GET' && route==='/api/session') return json(res,200,{authenticated:!!session(req),enabled});
    if(req.method!=='POST' || req.headers.origin!==origin) return json(res,403,{error:'Requête refusée.'});
    if(route==='/api/login'){
      if(!limit('login',10,60000)) return json(res,429,{error:'Trop de tentatives. Réessayez plus tard.'});
      const data=await body(req);
      if(typeof data.password!=='string' || !equal(data.password,password)) return json(res,401,{error:'Identifiants invalides.'});
      res.setHeader('Set-Cookie',COOKIE+'='+token()+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+duration);
      return json(res,200,{authenticated:true,enabled});
    }
    if(route==='/api/logout'){
      res.setHeader('Set-Cookie',COOKIE+'=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
      return json(res,200,{ok:true});
    }
    const sid=session(req);
    if(!sid) return json(res,401,{error:'Authentification requise.'});
    if(route!=='/api/browse') return json(res,404,{error:'Route inconnue.'});
    if(!enabled) return json(res,503,{error:'Moteur désactivé : accord de l’hébergeur et configuration requis.'});
    if(!limit('browse-global',40,60000) || !limit('browse:'+sid,20,60000) || active>=2) return json(res,429,{error:'Quota de navigation atteint.'});
    const data=await body(req);
    active++;
    try{const result=await readPage(data.url,hosts);return json(res,200,result);}
    catch(err){return json(res,502,{error:err instanceof Error && !err.code ? err.message : 'Site distant indisponible.'});}
    finally{active--;}
  } catch {if(!res.headersSent) json(res,400,{error:'Requête invalide.'});else res.end();}
});
server.requestTimeout=15000;
server.headersTimeout=10000;
server.listen(process.env.PORT || 3000);
