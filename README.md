# NodeBrowser — v0.1.1

Navigateur web privé en mode lecture distant, conçu pour o2switch/cPanel. Node.js 22+, HTTP natif, HTML assaini, interface responsive sans framework ni compilation. Aucun Docker, VPS, Chromium, binaire système, base externe ou API payante.

## Fonctionnalités

- Barre d’adresse HTTP(S), onglets (8), précédent/suivant, actualisation, favoris locaux et historique en mémoire.
- Authentification privée par mot de passe, cookie signé, HttpOnly/Secure/SameSite Strict.
- Navigation distante GET uniquement, filtrage HTML, liens relatifs réécrits, aucune ressource distante exécutée.
- Protection SSRF : domaines exacts autorisés, IPv4 publics uniquement, résolution DNS et adresse épinglée, validation de chaque redirection, ports standards, pas de credentials URL.
- Limites par processus : 2 lectures simultanées, 20/min/session, 40/min global, 1 Mio par page, 3 redirections, budget 10 secondes.

## Déploiement

Après création de l'application cPanel et activation du virtualenv Node.js, extraire le ZIP de release dans le dossier applicatif privé et lancer `bash install.sh https://browser.norbertyong.fr`. Redémarrer dans cPanel. Pour une mise à jour, sauvegarder l'application et .env, extraire la nouvelle archive puis relancer `bash install.sh` : les secrets existants sont conservés. Voir [docs/DEPLOY-O2SWITCH.md](docs/DEPLOY-O2SWITCH.md). Le moteur est désactivé par défaut. Ne pas l’activer avant accord explicite de l’hébergeur et validation des tests.

## Limites assumées

Ce n’est pas Chrome : aucun JavaScript distant, iframe, image, CSS du site, authentification distante, envoi de formulaire, cookie distant, vidéo, WebGL, téléchargement ou API de streaming. Le rendu HTML est simplifié et certains sites n’afficheront aucun contenu utile. UTF-8 uniquement ; IPv6-only non supporté. Pas d’anonymat garanti. Les URLs consultées peuvent contenir des informations privées : ne pas saisir de secrets dans les adresses. Historique en RAM côté interface, favoris persistés dans le navigateur local, effaçables ; le serveur n’enregistre pas volontairement l’historique, mais les infrastructures peuvent journaliser les requêtes. Les limites sont par worker Passenger, pas distribuées. La déconnexion retire le cookie local, mais un jeton volé reste valable jusqu’à expiration (8 h) ou rotation du secret. Cette version est expérimentale et non auditée.

## Roadmap

0.2 : tests sur o2switch et audit sécurité, verrouillage des dépendances, quotas partagés et sessions révocables.
0.3 : étude des médias via proxy sécurisé et isolé, stockage optionnel, ergonomie.
Chromium : hors périmètre, pas prévu sur mutualisé sans autorisation et preuve de faisabilité.
