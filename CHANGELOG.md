# Changelog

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

Chaque nouvelle version SemVer de package.json fusionnée sur main est publiée automatiquement après vérification syntaxique, tests et audit npm. Incrémenter la version et compléter ce changelog pour chaque livraison. Un tag existant n'est jamais remplacé. Les versions 0.x et les versions avec suffixe sont des pré-releases. Le ZIP contient les sources de production et le verrou npm, sans node_modules ni secrets ; installer sur cPanel avec npm ci --omit=dev.
