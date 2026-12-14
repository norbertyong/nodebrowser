'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {initialize,config}=require('../lib/config');
function temp(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'nodebrowser-config-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
test('fresh install creates private configuration and preserves it on rerun',t=>{
  const root=temp(t);
  const result=initialize(root,'https://browser.example.com',{});
  assert.equal(result.created,true);
  const filename=path.join(root,'.env'), original=fs.readFileSync(filename,'utf8');
  assert.equal(fs.statSync(filename).mode&0o777,0o600);
  const cfg=config(root,{});
  assert.equal(cfg.NODEBROWSER_PROXY_ENABLED,'0');
  assert.equal(cfg.NODEBROWSER_PASSWORD.length,48);
  assert.notEqual(cfg.NODEBROWSER_PASSWORD,cfg.NODEBROWSER_SESSION_SECRET);
  assert.equal(initialize(root,undefined,{}).created,false);
  assert.equal(fs.readFileSync(filename,'utf8'),original);
  assert.throws(()=>initialize(root,'https://other.example.com',{}));
});
test('cPanel variables override local config without being persisted',t=>{
  const root=temp(t), pass='external-password-not-persisted';
  initialize(root,'https://browser.example.com',{NODEBROWSER_PASSWORD:pass});
  assert.equal(config(root,{NODEBROWSER_PASSWORD:pass}).NODEBROWSER_PASSWORD,pass);
  assert.ok(!fs.readFileSync(path.join(root,'.env'),'utf8').includes(pass));
});
test('invalid origin and insecure config rejected',t=>{
  const root=temp(t);
  assert.throws(()=>initialize(root,'http://browser.example.com',{}));
  assert.equal(fs.existsSync(path.join(root,'.env')),false);
  initialize(root,'https://browser.example.com',{});
  fs.chmodSync(path.join(root,'.env'),0o644);
  assert.throws(()=>config(root,{}));
});
test('symlink refused',t=>{
  const root=temp(t), target=path.join(root,'target');
  fs.writeFileSync(target,'untouched',{mode:0o600});fs.symlinkSync(target,path.join(root,'.env'));
  assert.throws(()=>initialize(root,'https://browser.example.com',{}));
  assert.equal(fs.readFileSync(target,'utf8'),'untouched');
});
