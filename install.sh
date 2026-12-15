#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
trap 'printf "Installation interrompue (ligne %s). La configuration existante n’a pas été écrasée.\n" "$LINENO" >&2' ERR
if [[ $# -gt 1 || "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  printf '%s\n' 'Usage : bash install.sh https://browser.example.com' 'Mise à jour : bash install.sh (conserve .env)' 'Prérequis : application cPanel déjà créée et environnement Node.js activé.'
  exit 0
fi
if [[ "$(id -u)" -eq 0 ]]; then echo "Ne pas exécuter en root." >&2; exit 1; fi
cd -- "$(dirname -- "$0")"
ROOT="$(pwd -P)"
case "$ROOT/" in */public_html/*|*/www/*) echo "Utiliser un dossier applicatif privé, hors racine web." >&2; exit 1;; esac
for cmd in node npm; do command -v "$cmd" >/dev/null || { echo "Activer l’environnement Node.js cPanel : $cmd absent." >&2; exit 1; }; done
node -e 'if(Number(process.versions.node.split(".")[0])<22) { console.error("Node.js 22+ requis");process.exit(1) }'
[[ -f app.js && -f package.json && -f package-lock.json && -f lib/server.js && -f lib/config.js && -f test/reader.test.js ]] || { echo "Archive NodeBrowser incomplète." >&2; exit 1; }
printf '\nNodeBrowser %s — installation dans %s\n' "$(node -p "require('./package.json').version")" "$ROOT"
# CloudLinux may manage node_modules via a virtualenv symlink; npm ci can remove it.
if [[ -f package-lock.json && ! -L node_modules ]]; then
  npm ci --omit=dev --ignore-scripts --no-audit --no-fund
else
  npm install --omit=dev --ignore-scripts --no-audit --no-fund
fi
npm run check
npm test
npm audit --omit=dev --audit-level=high
node scripts/install-config.js "${1:-}"
printf '\nInstallation applicative réussie.\n'
printf '%s\n' 'Dans cPanel > Setup Node.js App, cliquez Restart, puis vérifiez https://VOTRE-DOMAINE/health.' 'Nouvelle installation : moteur désactivé ; activez-le dans Réglages > Moteur NodeBrowser.' 'Mises à jour suivantes : Réglages > Mises à jour (en un clic ou automatiques).'
