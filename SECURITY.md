# Sécurité

Projet privé et expérimental. Aucun déploiement public avant revue indépendante. Signaler les problèmes au propriétaire en privé, sans publier de secrets.

## Modèle de menace

SSRF, DNS rebinding, XSS et exécution de scripts distants, vol de session, abus de bande passante, accès non autorisé, mise à jour compromise.

## Mesures

- **Isolation des pages** : chaque page distante est servie avec `Content-Security-Policy: sandbox …` (sans `allow-same-origin`) et affichée dans une iframe `sandbox` : son origine est opaque, elle ne peut lire ni le DOM, ni le stockage, ni les cookies de NodeBrowser, ni naviguer la fenêtre principale, et ses requêtes vers l'API de NodeBrowser n'emportent pas le cookie de session (SameSite Strict, origine `null` refusée). Les messages `postMessage` des pages vers l'interface ne servent qu'à l'affichage (adresse, titre, lien survolé), à ouvrir ou fermer des onglets et à relayer les messages entre une page et la fenêtre qu'elle a ouverte ; les adresses sont revalidées.
- **Clé de navigation** : les adresses `/p/<clé>/…` portent une capacité signée (HMAC, 8 h) qui n'ouvre que le moteur ; elle est révoquée avec la session à la déconnexion, pour tous les workers (`.data/revoked.json`). Une page peut la lire : elle ne donne accès qu'au moteur, avec les mêmes quotas et listes.
- **SSRF** : domaines autorisés, IPv4 publiques uniquement (plages réservées, documentation et CGNAT refusées), DNS vérifié et épinglé à chaque nouvelle connexion, chaque redirection revalidée et renvoyée au navigateur, ports 80/443, pas d'identifiants dans l'URL.
- **Cookies des sites** : conservés côté serveur, jamais envoyés au navigateur ; les scripts ne voient que les cookies non HttpOnly. Ils sont enregistrés chiffrés (AES-256-GCM, clé dérivée de `NODEBROWSER_SESSION_SECRET`) dans `.data/cookies.bin` (dossier 0700, fichier 0600), communs à toutes les sessions du propriétaire, et effaçables depuis Réglages.
- **Scripts réécrits** : les scripts des sites passent par un analyseur (acorn) qui redirige `location`, `top`, `parent`, `import()` et `postMessage` vers des fonctions de NodeBrowser exécutées dans le cadre isolé ; un script illisible est servi tel quel (il reste dans la sandbox). Pour que les connexions par popup fonctionnent, l'origine cible de `postMessage` n'est pas vérifiée entre cadres d'une même page ni entre une page et sa popup (toutes ont la même origine opaque) ; les sites ne peuvent donc pas compter sur ce filtre.
- **WebSocket** : tunnels ouverts seulement avec une clé de navigation valide, vers des hôtes autorisés et validés comme toute requête (DNS épinglé), 64 tunnels au plus (24 par session).
- **En-têtes** : les en-têtes d'identification du client (X-Forwarded-For, CF-*, Forwarded…) ne sont pas transmis aux sites ; CSP stricte sur l'interface (`script-src 'self'`, `frame-ancestors 'none'`).
- **Mise à jour** : release GitHub uniquement, archive vérifiée par SHA-256 (refusée sans empreinte), chemins contrôlés (aucun fichier hors du dossier, aucun lien), version annoncée contrôlée, `.env` jamais remplacé, sauvegarde et retour arrière automatique.

## Risques résiduels

La sandbox du navigateur est la barrière principale : une faille du navigateur de l'utilisateur reste exploitable par un site malveillant comme dans tout navigateur. Une page peut abuser du moteur pendant qu'elle est ouverte (dans les quotas). Les quotas sont par worker Passenger. Quiconque lit `.data/` et `.env` sur le serveur peut utiliser les connexions aux sites. `*` autorise tous les sites publics : restreindre la liste si besoin. Le compte GitHub de publication est un point de confiance pour les mises à jour. Compléter par Cloudflare Access et un filtrage egress si disponible. Aucun audit externe effectué.
