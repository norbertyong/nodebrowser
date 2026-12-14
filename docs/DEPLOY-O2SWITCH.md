# Installation automatique sur o2switch

## Prérequis manuels (une seule fois)

Demander au support une autorisation explicite pour un lecteur HTML distant privé avec des requêtes HTTP(S) sortantes limitées. Le moteur doit rester désactivé jusque-là.

1. Créer le sous-domaine browser.norbertyong.fr dans cPanel et configurer son DNS Cloudflare. HTTPS côté origine, mode Full (strict) côté Cloudflare. Ne pas modifier les MX.
2. Setup Node.js App : version 22+, Production, Application root : nodebrowser (dossier privé hors racine web), Application URL : sous-domaine à sa racine, startup file : app.js.
3. Télécharger le ZIP o2switch et son checksum depuis https://github.com/norbertyong/nodebrowser/releases (connexion GitHub nécessaire, dépôt privé). Vérifier le checksum avec sha256sum -c NOM-DU-ZIP.sha256, puis transférer/extrait le ZIP dans le dossier applicatif. Ne jamais placer le ZIP, .env ni le dossier applicatif dans public_html ou une autre racine documentaire.
4. Via SSH, copier la commande d'activation de l'environnement virtuel affichée dans cPanel, puis exécuter :

```bash
cd ~/nodebrowser
bash install.sh https://browser.norbertyong.fr
```

Le script vérifie Node/npm, installe les dépendances, vérifie la syntaxe, lance les tests et l'audit npm, crée .env avec des secrets aléatoires (mode 0600). Aucun mot de passe affiché. Consulter NODEBROWSER_PASSWORD dans le fichier .env depuis un terminal privé ou un éditeur sécurisé ; les variables cPanel existantes sont prioritaires. Ne pas coller le fichier dans un ticket ni le partager. Aucun sudo, Docker, VPS ni daemon.

5. Dans cPanel, cliquer Restart. Vérifier /health puis la connexion. Ajouter Cloudflare Access comme seconde barrière et limiter l'accès à l'origine. Vérifier que le fichier .env n'est pas accessible par HTTP. Passenger gère le port.
6. Après accord de l'hébergeur, modifier explicitement NODEBROWSER_PROXY_ENABLED=1 et NODEBROWSER_ALLOWED_HOSTS (liste exacte des domaines autorisés) dans .env ou les variables cPanel, puis redémarrer. Tester les refus d'URLs privées et redirections non autorisées. Ne pas mettre * sans audit et accord.

## Mise à jour

Arrêter l'application depuis cPanel et sauvegarder le dossier de l'application et .env dans un emplacement privé. Vérifier le checksum de la nouvelle archive. Extraire par-dessus les fichiers de l'application (le ZIP ne contient ni .env ni node_modules). Réactiver le virtualenv, puis exécuter `bash install.sh` sans URL. La configuration existante est conservée. Redémarrer et vérifier /health. Si l'installation échoue, restaurer les fichiers sauvegardés et les dépendances de l'ancienne version, puis redémarrer. Pas de rollback automatique. Ne pas supprimer le lien node_modules géré par CloudLinux.

## Dépannage

- Node trop ancien : sélectionner Node 22+ dans cPanel et activer le virtualenv.
- EACCES sur .env : vérifier le propriétaire et chmod 600 ; aucun lien symbolique accepté.
- Audit npm en échec : ne pas redémarrer sur cette version avant analyse.
- HTTP 503 : le moteur est désactivé par défaut, ou Passenger n'a pas démarré ; vérifier /health et les logs cPanel.
- Les limites de ressources et le fonctionnement réel de Passenger restent à valider sur le compte o2switch.

Documentation officielle : https://faq.o2switch.fr/cpanel/logiciels/hebergement-nodejs-multi-version/
Conditions : https://www.o2switch.fr/cgv/
