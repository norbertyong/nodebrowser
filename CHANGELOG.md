# Changelog

## 0.3.1 — 2026-12-15

### Corrections
- Les en-têtes propres à un site (par exemple `X-Chatnet`, `X-Total-Count`, `X-Request-Id`) sont maintenant transmis à ses scripts. Avant, seule une courte liste d’en-têtes standards passait, et une application qui vérifie ses propres en-têtes affichait « Réponse inattendue du serveur » (c’était le cas de Chatnet).
- Les en-têtes qui agiraient sur NodeBrowser lui-même ou qui contiennent des adresses restent filtrés : `Clear-Site-Data`, `Strict-Transport-Security`, `Link`, `Refresh`, CSP, `X-Frame-Options`, CORS, etc.
- Les flux en direct (`EventSource`) qui restent silencieux plus de 30 s ne sont plus coupés.
- Suppression d’un avertissement inutile dans la console.

## 0.3.0 — 2026-12-15

### Les sites s’affichent mieux
- Les scripts des sites (fichiers et scripts dans la page) sont réécrits avant d’être envoyés : un site qui lit `location`, `document.domain`, `window.origin` ou `document.referrer` voit sa vraie adresse ; les scripts « anti-cadre » (`if (top !== self) top.location = …`) ne cassent plus la page ; les `import` de modules, les *import maps* et les *workers* passent par NodeBrowser.
- **WebSocket** pris en charge (chats, notifications en direct, tableaux de bord), avec les cookies du site.
- `postMessage` entre cadres et fenêtres fonctionne même quand le site précise l’origine attendue.

### Connexion aux comptes
- Les fenêtres de connexion (« Se connecter avec… », paiement, 3-D Secure) s’ouvrent dans un onglet relié à la page : `window.opener`, `postMessage` et `window.close()` fonctionnent, puis on revient sur la page d’origine.
- Les cookies des sites sont **conservés sur le serveur, chiffrés** (AES-256-GCM, fichier `.data/cookies.bin` en 0600) : vous restez connecté à vos sites après un redémarrage, une mise à jour ou une reconnexion à NodeBrowser. Réglages → « Comptes et cookies des sites » pour les effacer.
- La déconnexion de NodeBrowser est appliquée à tous les workers Passenger.

### Interface
- Menu ⋮ : nouvel onglet, rouvrir l’onglet fermé, **zoom** (mémorisé par site), plein écran, **rechercher dans la page**, mode lecture, copier l’adresse, favoris, historique, réglages.
- Barre d’adresse : **suggestions** (historique, favoris, recherche) au clavier ou à la souris, adresse affichée sans `https://`, Alt+Entrée ouvre dans un nouvel onglet.
- Onglets : jusqu’à 30, **déplaçables** par glisser-déposer, **clic droit** (dupliquer, fermer les autres, fermer à droite…), réouverture des onglets fermés (Alt+Maj+T).
- Adresse du lien survolé affichée en bas, comme dans les autres navigateurs.
- **Historique conservé** (1 000 pages, recherche, regroupé par jour) ; la page d’accueil propose les sites les plus visités.
- Raccourcis aussi actifs quand la page a le focus : Alt+←/→, Alt+T, Alt+Maj+T, Alt+W, Alt+R, Alt+L, Alt+F, Alt+D, Alt+= / Alt+− / Alt+0.

### Corrections
- Les tunnels WebSocket fermés côté page ne restaient plus ouverts côté serveur.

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
