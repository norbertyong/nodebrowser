# Sécurité

Projet privé et expérimental. Aucun déploiement public avant revue indépendante et accord de l’hébergeur. Signaler les problèmes au propriétaire en privé, sans publier de secrets.

Modèle de menace : SSRF, DNS rebinding, XSS, abus de bande passante, accès non autorisé, vol de jeton. L'application limite les requêtes HTTP aux hôtes autorisés et épingle une IPv4 publique vérifiée. Le rendu élimine les scripts, attributs actifs, ressources intégrées et formulaires. CSP restrictive. Aucun transfert des cookies d'authentification vers les sites distants.

Risques résiduels : dépendances, vulnérabilités inconnues du parseur HTML, routes réseaux propres à l'hébergeur, quotas par worker, jetons stateless non révocables individuellement, stockage local des favoris. Ne pas utiliser de wildcard en production initiale. Compléter par filtrage egress si disponible et authentification Cloudflare Access. Aucun audit externe effectué.
