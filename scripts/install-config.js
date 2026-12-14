'use strict';
const path=require('node:path');
const {initialize}=require('../lib/config');
try{
  const result=initialize(path.resolve(__dirname,'..'),process.argv[2]);
  console.log(result.created?'Configuration privée créée (.env, 0600).':'Configuration existante conservée.');
  console.log('URL : '+result.origin);
  if(result.external) console.log('Variables cPanel présentes : elles restent prioritaires sur .env.');
  console.log('Mot de passe : consulter NODEBROWSER_PASSWORD dans .env en privé, sauf si défini dans cPanel. Aucun secret affiché.');
}catch(e){console.error('Configuration refusée : '+e.message);process.exitCode=1;}
