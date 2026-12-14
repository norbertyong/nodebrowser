'use strict';
const $=id=>document.getElementById(id);
let tabs=[], current=null, history=[], bookmarks=[], serial=0, enabled=false;
const startPage='<div class="welcome"><div class="eyebrow">VOTRE INTERNET, AUTREMENT</div><h1>Explorez le web.</h1><p>Un espace de lecture privé, léger et conçu pour l’hébergement mutualisé.</p></div>';
function loadBookmarks(){try{const data=JSON.parse(localStorage.getItem('nodebrowser-bookmarks')||'[]');return Array.isArray(data)?data.filter(v=>typeof v==='string').slice(0,50):[];}catch{return [];}}
function saveBookmarks(){try{localStorage.setItem('nodebrowser-bookmarks',JSON.stringify(bookmarks));}catch{}}
async function api(url,data){
  const response=await fetch(url,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const result=await response.json();if(!response.ok)throw Error(result.error||'Erreur serveur.');return result;
}
function setAuth(ok,state){
  enabled=state; $('login').hidden=ok;$('workspace').hidden=!ok;$('logout').hidden=!ok;
  $('status').textContent=ok?(enabled?'Moteur actif':'Moteur désactivé'):'Accès privé';
  if(ok){bookmarks=loadBookmarks();if(!tabs.length)newTab();else draw();}
  else{tabs=[];current=null;history=[];bookmarks=[];$('page').replaceChildren();$('address').value='';}
}
function newTab(){if(tabs.length>=8){$('notice').textContent='Maximum de 8 onglets.';return;}const t={id:++serial,stack:[],index:-1,result:null,error:'',busy:false,request:0};tabs.push(t);current=t;draw();}
function button(label,fn){const b=document.createElement('button');b.textContent=label;b.title=label;b.addEventListener('click',fn);return b;}
function draw(){
  if(!current)return;
  $('tab-list').replaceChildren(...tabs.map(t=>{
    const row=document.createElement('div');row.className='tab'+(current===t?' active':'');
    const label=button(t.stack[t.index]?new URL(t.stack[t.index]).hostname:'Nouvel onglet',()=>{current=t;draw();});
    label.setAttribute('role','tab');label.setAttribute('aria-selected',String(current===t));
    const close=button('×',()=>{tabs=tabs.filter(x=>x!==t);if(current===t){current=tabs.at(-1)||null;if(!current){newTab();return;}}draw();});close.setAttribute('aria-label','Fermer onglet');row.append(label,close);return row;
  }));
  $('address').value=current.stack[current.index]||'';
  $('page-title').textContent=current.result?.url||current.stack[current.index]||'Nouvel onglet';
  $('notice').textContent=current.busy?'Chargement…':current.error||(!enabled?'Moteur désactivé par configuration.':'');
  $('back').disabled=current.index<1||current.busy;$('forward').disabled=current.index>=current.stack.length-1||current.busy;
  $('reload').disabled=current.index<0||current.busy;
  const page=$('page');page.replaceChildren();
  if(current.result?.text!==null && current.result?.text!==undefined){const pre=document.createElement('pre');pre.textContent=current.result.text;page.append(pre);}
  else if(current.result)page.innerHTML=current.result.html;
  else if(!current.busy)page.innerHTML=startPage;
  $('bookmarks').replaceChildren(...bookmarks.map(url=>button(url,()=>navigate(url))));
  $('history').replaceChildren(...history.slice(0,30).map(url=>button(url,()=>navigate(url))));
  $('bookmark').disabled=current.index<0;$('bookmark').textContent=bookmarks.includes(current.stack[current.index])?'★':'☆';
}
async function navigate(value,mode='push'){
  const t=current;if(!t)return;
  let url;
  try{const input=value.trim();url=new URL(/^https?:\/\//i.test(input)?input:'https://'+input);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error();}
  catch{t.error='Adresse HTTP(S) invalide.';draw();return;}
  if(mode==='push'){t.stack=t.stack.slice(0,t.index+1);t.stack.push(url.href);t.index=t.stack.length-1;if(t.stack.length>50){t.stack.shift();t.index--;}}
  const request=++t.request;t.busy=true;t.error='';t.result=null;draw();
  try{const result=await api('/api/browse',{url:url.href});if(request!==t.request||!tabs.includes(t))return;t.result=result;t.stack[t.index]=result.url;history=[result.url,...history.filter(x=>x!==result.url)].slice(0,50);}
  catch(err){if(request===t.request)t.error=err.message;}
  finally{if(request===t.request){t.busy=false;if(current===t)draw();}}
}
$('login-form').addEventListener('submit',async e=>{e.preventDefault();$('login-error').textContent='';try{const result=await api('/api/login',{password:$('password').value});$('password').value='';setAuth(true,result.enabled);}catch(err){$('login-error').textContent=err.message;}});
$('logout').addEventListener('click',async()=>{try{await api('/api/logout',{});setAuth(false,false);}catch(err){$('notice').textContent=err.message;}});
$('new-tab').onclick=newTab;$('home').onclick=newTab;
$('address-form').onsubmit=e=>{e.preventDefault();navigate($('address').value);};
$('back').onclick=()=>{if(current.index>0){current.index--;navigate(current.stack[current.index],'replace');}};
$('forward').onclick=()=>{if(current.index<current.stack.length-1){current.index++;navigate(current.stack[current.index],'replace');}};
$('reload').onclick=()=>navigate(current.stack[current.index],'replace');
$('bookmark').onclick=()=>{const url=current.stack[current.index];if(!url)return;bookmarks=bookmarks.includes(url)?bookmarks.filter(x=>x!==url):[url,...bookmarks].slice(0,50);saveBookmarks();draw();};
$('clear').onclick=()=>{bookmarks=[];history=[];tabs=[];current=null;saveBookmarks();newTab();};
$('page').addEventListener('click',e=>{const a=e.target.closest('a');if(a){e.preventDefault();if(a.dataset.url)navigate(a.dataset.url);}});
api('/api/session').then(r=>setAuth(r.authenticated,r.enabled)).catch(()=>{$('status').textContent='Serveur indisponible';$('login').hidden=false;});
