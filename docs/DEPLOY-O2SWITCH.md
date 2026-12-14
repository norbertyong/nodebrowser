# Déployer sur o2switch sans VPS ni Docker

1. Demander au support une autorisation explicite pour un lecteur HTML distant privé, à faible volume, effectuant des requêtes HTTP(S) sortantes vers une liste de domaines. Garder NODEBROWSER_PROXY_ENABLED=0 en attendant.
2. Créer le sous-domaine browser.norbertyong.fr dans cPanel et configurer son DNS Cloudflare vers l'hébergement. Activer HTTPS (certificat valide côté origine, mode Full (strict) côté Cloudflare). Ne pas toucher aux MX.
3. Dans cPanel > Setup Node.js App, sélectionner Node 22 ou plus récent, mode Production, Application root : nodebrowser (hors public_html), URL : le sous-domaine à sa racine, startup file : app.js. Aucun processus permanent ni port entrant supplémentaire.
4. Copier les fichiers du dépôt dans le dossier application root, via Git cPanel/SSH ou archive. Dépôt privé : utiliser un moyen d'accès Git autorisé, jamais un token dans un fichier versionné.
5. Activer l'environnement Node.js avec la commande affichée par cPanel. Dans le dossier de l'application : npm install, npm run check, npm test, puis npm audit --omit=dev. Corriger les alertes et versionner le package-lock.json généré avant mise en production.
6. Dans les variables cPanel, définir NODE_ENV=production, NODEBROWSER_ORIGIN=https://browser.norbertyong.fr, NODEBROWSER_PASSWORD (16 caractères aléatoires minimum), NODEBROWSER_SESSION_SECRET (32 caractères minimum, différent du mot de passe), NODEBROWSER_PROXY_ENABLED=0, NODEBROWSER_ALLOWED_HOSTS=example.com,example.org. Générer chaque secret séparément avec node -e "console.log(require('crypto').randomBytes(32).toString('hex'))". Passenger gère le port ; ne pas forcer PORT si fourni.
7. Redémarrer via cPanel. Tester /health, la connexion, la déconnexion et le refus de /api/browse lorsque désactivé. Ajouter Cloudflare Access comme seconde barrière, et un rate limit adapté. Vérifier que l'origine n'est pas accessible sans la protection attendue.
8. Après accord, passer NODEBROWSER_PROXY_ENABLED=1, limiter les hôtes à ceux autorisés, redémarrer. Tester example.com, une URL privée (doit échouer), une redirection vers domaine non autorisé (doit échouer), et les limites de taille/temps. Ne pas mettre * sans validation de l'hébergeur et audit indépendant.
9. Surveiller CPU/RAM, erreurs Passenger et quotas cPanel. Désactiver le moteur si anomalie. Ne pas utiliser pour des identifiants, données confidentielles ou contournements de restrictions.

Référence officielle : https://faq.o2switch.fr/cpanel/logiciels/hebergement-nodejs-multi-version/
Conditions : https://www.o2switch.fr/cgv/

Compatibilité du runtime confirmée par la documentation, mais trafic sortant, limites et comportement Passenger restent à valider sur le compte réel.
