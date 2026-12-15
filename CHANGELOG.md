# Changelog

## 0.2.0 — 2026-12-15

### Un vrai navigateur
- Nouveau moteur de navigation : les pages s’affichent comme dans un navigateur classique (mise en page, CSS, images, polices, vidéos, JavaScript), dans un cadre isolé (sandbox, origine opaque) qui n’a aucun accès à NodeBrowser.
- Formulaires (recherche, connexion, envoi de fichiers jusqu’à 16 Mio), redirections, téléchargements, reprise des vidéos (Range), gzip/brotli, pages en ISO-8859-1 et autres encodages.
- Cookies des sites conservés côté serveur pour la session (connexion aux sites possible), jamais transmis au navigateur ; `document.cookie` et `localStorage` émulés.
- Les requêtes faites par les scripts (fetch, XHR, images ajoutées dynamiquement, `location.href = "/…"`, `history.pushState`) restent dans NodeBrowser.
- Barre d’adresse avec recherche (DuckDuckGo, Google, Bing, Qwant, Startpage, Brave), onglets (12) avec titre et icône, `target="_blank"` et clic molette ouvrent un nouvel onglet, précédent/suivant/actualiser, favoris avec barre de favoris, historique de session, restauration des onglets après rechargement, raccourcis Alt+←/→/T/W/R/L, interface responsive.
- Le mode lecture (texte simplifié) reste disponible par onglet, désormais avec les images.

### Mise à jour depuis l’interface
- Réglages → Mises à jour : vérification de la dernière release GitHub, notes de version, **mise à jour en un clic** et option **mise à jour automatique** (vérification toutes les 6 h), comme nodessh.
- Archive `nodebrowser-vX.Y.Z.tar.gz` vérifiée par SHA-256 (obligatoire), sauvegarde du code, `.env` et `node_modules` jamais touchés, `npm install` seulement si les dépendances changent, redémarrage Passenger, retour automatique à l’ancienne version si la nouvelle ne démarre pas, bouton « Annuler la dernière mise à jour ».

### Corrections
- `public/style.css` était vide : l’interface s’affichait sans aucun style.
- `package-lock.json` absent du dépôt alors que l’installateur, la CI et l’archive de release en dépendent : il est maintenant versionné (installations reproductibles avec `npm ci`).
- La déconnexion révoque réellement la session (et ses cookies de sites) au lieu de seulement effacer le cookie local.
- Quotas adaptés à une vraie navigation (une page charge des dizaines de ressources) ; pages jusqu’à 8 Mio, fichiers en streaming.
- Activation du moteur et liste des domaines depuis Réglages (écriture atomique de `.env`, 0600) ; `*.exemple.fr` accepté dans la liste ; nouvelle installation : liste `*` (moteur toujours désactivé par défaut).
- `/health` indique la version.

## 0.1.1 — 2026-12-14

- Installateur SSH/cPanel : vérifications, dépendances, tests, audit et configuration locale privée générée automatiquement.
- Conservation de .env et des secrets lors des mises à jour ; variables cPanel prioritaires.
- Tests de permissions et de non-écrasement ; test d'installation répété en CI.
- ZIP de release incluant install.sh, scripts et tests ; guide de déploiement et de mise à jour.

## 0.1.0 — 2026-12-14

- Première version du lecteur web privé pour cPanel/o2switch.
- Onglets, favoris locaux, historique en mémoire et navigation HTTP(S) en lecture seule.
- Authentification et quotas, protection SSRF avec épinglage DNS, filtrage HTML.
- Documentation d'installation et tests de sécurité unitaires.
- Publication GitHub automatique avec ZIP o2switch et checksum SHA-256.

Version expérimentale. Le moteur est désactivé par défaut ; accord hébergeur et validation sur compte réel requis. Aucun moteur Chromium ni exécution JavaScript distante.

## Politique de publication

Chaque nouvelle version SemVer de package.json fusionnée sur main est publiée automatiquement après vérification syntaxique, tests et audit npm. Incrémenter la version et compléter ce changelog pour chaque livraison : la section `## X.Y.Z — date` sert de notes de release (la publication échoue si elle manque). Un tag existant n'est jamais remplacé. Les versions 0.x et les versions avec suffixe sont des pré-releases. Le ZIP contient les sources de production et le verrou npm, sans node_modules ni secrets ; installer sur cPanel avec npm ci --omit=dev. L’archive `nodebrowser-vX.Y.Z.tar.gz` (et son `.sha256`) sert à la mise à jour depuis l’interface.
