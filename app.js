// Point d'entrée de « Setup Node.js App » (Passenger) sur o2switch/cPanel.
// Passenger intercepte listen() : le port n'a d'importance qu'en local.
'use strict';

if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error(`NodeBrowser nécessite Node.js 22 ou plus (version actuelle : ${process.version}).`);
  process.exit(1);
}

const fs = require('node:fs');
const path = require('node:path');

// Filet de sécurité de la mise à jour : si la version qui vient d'être installée
// ne démarre pas, le code sauvegardé juste avant est remis en place et le
// processus s'arrête ; Passenger relance l'ancienne version à la requête suivante.
// Le module utilisé est celui de la sauvegarde (version précédente) quand il existe.
function loadUpdateFiles() {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(__dirname, '.updates', 'state.json'), 'utf8'));
    const fromBackup = state && state.codeBackup && path.join(__dirname, '.updates', state.codeBackup, 'lib', 'update', 'files.js');
    if (fromBackup && fs.existsSync(fromBackup)) return require(fromBackup);
  } catch { /* pas de mise à jour en cours */ }
  return require('./lib/update/files');
}

let server;
try {
  server = require('./lib/server').createServer({ root: __dirname });
} catch (err) {
  console.error(`${new Date().toISOString()} démarrage impossible : ${err && err.message ? err.message : err}`);
  try {
    if (loadUpdateFiles().rollbackFailedStart(__dirname, err)) console.error('Retour automatique à la version précédente effectué.');
  } catch (rollbackError) {
    console.error('Retour arrière impossible :', rollbackError.message);
  }
  process.exit(1);
}

server.listen(Number(process.env.PORT) || 3000);
module.exports = server;
