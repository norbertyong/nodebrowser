# Installation automatique sur o2switch

## Prérequis manuels (une seule fois)

Vérifier auprès de l’hébergeur que l’usage d’un navigateur/proxy web privé (requêtes HTTP(S) sortantes) est autorisé. Le moteur reste désactivé tant que vous ne l’activez pas.

1. Créer le sous-domaine browser.norbertyong.fr dans cPanel et configurer son DNS Cloudflare. HTTPS côté origine, mode Full (strict) côté Cloudflare. Ne pas modifier les MX.
2. Setup Node.js App : version 22+, Production, Application root : nodebrowser (dossier privé hors racine web), Application URL : sous-domaine à sa racine, startup file : app.js.
3. Télécharger le ZIP o2switch et son checksum depuis https://github.com/norbertyong/nodebrowser/releases. Vérifier le checksum avec sha256sum -c NOM-DU-ZIP.sha256, puis transférer/extrait le ZIP dans le dossier applicatif. Ne jamais placer le ZIP, .env ni le dossier applicatif dans public_html ou une autre racine documentaire.
4. Via SSH, copier la commande d'activation de l'environnement virtuel affichée dans cPanel, puis exécuter :

```bash
cd ~/nodebrowser
bash install.sh https://browser.norbertyong.fr
```

Le script vérifie Node/npm, installe les dépendances, vérifie la syntaxe, lance les tests et l'audit npm, crée .env avec des secrets aléatoires (mode 0600). Aucun mot de passe affiché. Consulter NODEBROWSER_PASSWORD dans le fichier .env depuis un terminal privé ou un éditeur sécurisé ; les variables cPanel existantes sont prioritaires. Ne pas coller le fichier dans un ticket ni le partager. Aucun sudo, Docker, VPS ni daemon.

5. Dans cPanel, cliquer Restart. Vérifier /health puis la connexion. Ajouter Cloudflare Access comme seconde barrière et limiter l'accès à l'origine. Vérifier que le fichier .env n'est pas accessible par HTTP. Passenger gère le port.
6. Activer le moteur : se connecter, ⋮ → Réglages → Moteur NodeBrowser → **Activer**. La liste des domaines autorisés vaut `*` (tous les sites publics) ; elle peut être restreinte (`exemple.fr, *.exemple.org`). Le réglage est écrit dans .env (0600). Si NODEBROWSER_PROXY_ENABLED ou NODEBROWSER_ALLOWED_HOSTS sont définis dans les variables cPanel, ils restent prioritaires et le réglage se fait dans cPanel. Les adresses privées (127.0.0.1, 10.x, 192.168.x, 169.254.x…) sont toujours refusées.

## Mise à jour

### Depuis l'interface (v0.2.0 et suivantes)

⋮ → Réglages → **Mises à jour** :

- **Rechercher** interroge les releases GitHub (aussi automatiquement toutes les 6 h ; une pastille verte apparaît sur ⋮).
- **Mettre à jour vers vX.Y.Z** : téléchargement de `nodebrowser-vX.Y.Z.tar.gz`, empreinte SHA-256 vérifiée (obligatoire), sauvegarde du code dans `.updates/backups/` (3 dernières), remplacement des fichiers, `npm install` seulement si `package-lock.json` change, redémarrage par Passenger (`tmp/restart.txt`). La page se recharge seule sur la nouvelle version.
- **Mise à jour automatique** : la même chose sans clic, dès qu'une nouvelle version est détectée. Une version dont l'installation a échoué n'est pas retentée automatiquement.
- **Annuler la dernière mise à jour** : remet le code sauvegardé juste avant, puis redémarre.

Jamais touchés : `.env`, `node_modules/` (lien CloudLinux), `tmp/`, `.updates/`, `.data/` (cookies des sites chiffrés, révocations de sessions ; 0700/0600). Si la nouvelle version ne démarre pas, `app.js` remet automatiquement l'ancienne et Passenger la relance à la requête suivante. Les étapes sont écrites dans les journaux de l'application (`update.start`, `update.installed`, `update.success`, `update.rolled_back`…).

Si les fichiers de l'application ne sont pas modifiables par le processus Node, ou si Passenger n'est pas détecté, la page Mises à jour l'indique.

### À la main (passage de la v0.1.x à la v0.2.0, ou secours)

Arrêter l'application depuis cPanel et sauvegarder le dossier de l'application et .env dans un emplacement privé. Vérifier le checksum de la nouvelle archive. Extraire par-dessus les fichiers de l'application (le ZIP ne contient ni .env ni node_modules). Réactiver le virtualenv, puis exécuter `bash install.sh` sans URL. La configuration existante est conservée. Redémarrer et vérifier /health (qui affiche la version). Si l'installation échoue, restaurer les fichiers sauvegardés et les dépendances de l'ancienne version, puis redémarrer. Ne pas supprimer le lien node_modules géré par CloudLinux.

## Dépannage

- Node trop ancien : sélectionner Node 22+ dans cPanel et activer le virtualenv.
- EACCES sur .env : vérifier le propriétaire et chmod 600 ; aucun lien symbolique accepté.
- Audit npm en échec : ne pas redémarrer sur cette version avant analyse.
- « Moteur désactivé » : l'activer dans Réglages (ou via les variables cPanel). HTTP 503 sur /health : Passenger n'a pas démarré ; vérifier les logs cPanel.
- Un site s'affiche mal : essayer le mode lecture (icône livre), ou l'ouvrir directement. Certains sites bloquent les adresses IP d'hébergeurs.
- « Session expirée » dans un onglet : recharger NodeBrowser et se reconnecter (sessions de 8 h).
- Un chat ou un site « en direct » ne se met pas à jour (WebSocket) : Passenger les transmet normalement ; derrière Cloudflare, vérifier que l’option WebSockets est activée (Network → WebSockets).
- Rester connecté à un site : ses cookies sont dans `.data/cookies.bin`, chiffrés avec une clé dérivée de NODEBROWSER_SESSION_SECRET (changer ce secret efface de fait les connexions aux sites). Réglages → « Effacer les cookies des sites » pour tout oublier.
- Les limites de ressources et le fonctionnement réel de Passenger restent à valider sur le compte o2switch.

Documentation officielle : https://faq.o2switch.fr/cpanel/logiciels/hebergement-nodejs-multi-version/
Conditions : https://www.o2switch.fr/cgv/
