# NodeBrowser — v0.2.0

Navigateur web privé hébergé sur votre propre serveur o2switch/cPanel. Vous ouvrez NodeBrowser dans votre navigateur habituel (ordinateur ou mobile) et vous naviguez sur le web : les pages sont chargées par votre serveur, puis affichées dans un onglet isolé. Node.js 22+, HTTP natif, sans framework ni compilation. Aucun Docker, VPS, Chromium, binaire système, base externe ou API payante.

## Fonctionnalités

- **Navigation complète** : mise en page, CSS, images, polices, vidéos, JavaScript, formulaires (recherche, connexion aux sites, envoi de fichiers), redirections, téléchargements.
- **Comme un navigateur** : barre d’adresse avec recherche (DuckDuckGo, Google, Bing, Qwant, Startpage, Brave), 12 onglets avec titre et icône, précédent/suivant/actualiser, favoris et barre de favoris, historique de session, onglets restaurés après rechargement, liens `target="_blank"` et clic molette dans un nouvel onglet, raccourcis (Alt+← / Alt+→ / Alt+T / Alt+W / Alt+R / Alt+L), interface responsive, installable comme application (manifeste).
- **Mode lecture** par onglet : texte simplifié et images, sans aucun script.
- **Mise à jour depuis l’interface** : Réglages → Mises à jour, en un clic ou automatiquement (option), avec vérification SHA-256, sauvegarde et retour arrière automatique.
- **Sécurité** : mot de passe, cookie signé HttpOnly/Secure/SameSite Strict révoqué à la déconnexion ; chaque page distante s’exécute dans un cadre *sandbox* à origine opaque (en-tête CSP `sandbox` aussi, même si l’adresse est ouverte directement) : elle ne peut ni lire NodeBrowser, ni utiliser votre session ; les cookies des sites restent côté serveur.
- **Protection SSRF** : liste de domaines autorisés (`*`, `exemple.fr`, `*.exemple.fr`), IPv4 publiques uniquement, résolution DNS vérifiée et épinglée à chaque connexion, chaque redirection validée, ports 80/443, pas d’identifiants dans les URLs.

## Installation

Après création de l’application cPanel (Setup Node.js App) et activation de son environnement Node.js, extraire le ZIP de release dans le dossier applicatif privé et lancer `bash install.sh https://browser.norbertyong.fr`, puis Restart dans cPanel. Voir [docs/DEPLOY-O2SWITCH.md](docs/DEPLOY-O2SWITCH.md).

Le moteur est désactivé sur une nouvelle installation. Après connexion : ☰ → Réglages → Moteur NodeBrowser → **Activer** (liste de domaines `*` par défaut, modifiable). Vérifiez que cet usage est conforme aux conditions de votre hébergeur.

## Mise à jour

Depuis la v0.2.0 : ☰ → Réglages → **Mises à jour** → « Mettre à jour vers vX.Y.Z », ou cochez **Mise à jour automatique** (vérification toutes les 6 h ; la nouvelle version s’installe d’elle-même). Le fichier `.env`, `node_modules/` et vos réglages ne sont jamais touchés. Une pastille verte sur le bouton ☰ signale une nouvelle version.

Depuis la v0.1.x, la mise à jour vers la v0.2.0 se fait une dernière fois à la main (voir le guide de déploiement).

Le dépôt est public : aucun jeton n’est nécessaire. S’il devient privé, définir `NODEBROWSER_UPDATE_TOKEN` (jeton GitHub en lecture seule « Contents: Read-only ») dans les variables de l’application cPanel.

## Limites

- Ce n’est pas Chromium : la page est réécrite pour passer par votre serveur. La plupart des sites fonctionnent, mais certains sites très dynamiques peuvent mal s’afficher (WebSocket, Service Workers, `window.open` vers une fenêtre nommée, connexions « Se connecter avec Google » en popup, sites qui détectent les proxys ou exigent un captcha depuis les IP d’hébergeurs).
- Sites en IPv6 uniquement non pris en charge. Pages HTML/CSS jusqu’à 8 Mio, fichiers jusqu’à 512 Mio, envois jusqu’à 16 Mio.
- Les sites voient l’adresse IP de votre serveur, pas la vôtre, mais l’anonymat n’est pas garanti. Les infrastructures (hébergeur, Cloudflare) peuvent journaliser les requêtes.
- Historique en mémoire (perdu à la fermeture), favoris dans le stockage local du navigateur. Cookies des sites en mémoire du serveur, par session (perdus au redémarrage). Quotas et révocations par worker Passenger.
- Version expérimentale, non auditée.

## Développement

```bash
npm ci
npm run check
npm test
```

Architecture : `app.js` (point d’entrée Passenger + retour arrière), `lib/server.js` (routes, sessions, quotas), `lib/engine.js` (moteur de navigation), `lib/rewrite.js` (réécriture HTML/CSS), `public/shim.js` (script injecté dans les pages), `lib/net.js` (protection SSRF), `lib/cookies.js`, `lib/reader.js` (mode lecture), `lib/update/` (mise à jour), `public/` (interface).

## Roadmap

0.3 : WebSocket via le moteur, mémorisation optionnelle de l’historique, recherche dans la page, zoom.
