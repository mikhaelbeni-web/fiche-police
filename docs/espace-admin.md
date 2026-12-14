# Espace admin (Codes d'accès > Espace admin)

Espace réservé à l'administrateur, invisible pour le réceptionniste. Il sert à
construire et tester le croisement de l'historique des serrures igloohome avec les
réservations Hostaway avant toute mise en production.

## Principe

- Le code d'accès de la réception (`ACCESS_CODE`, cookie `fp_session`) ne distingue
  personne. L'espace admin exige **en plus** un mot de passe admin.
- Le mot de passe n'est stocké nulle part en clair : seul son hash PBKDF2-SHA256
  (600 000 itérations) est enregistré dans la variable Vercel `ADMIN_PASSWORD_HASH`.
- Une connexion réussie pose le cookie `fp_admin` (HttpOnly, Secure, SameSite=Strict),
  signé avec une clé dérivée de `SESSION_SECRET` et du hash, valable **8 h**.
  Changer le mot de passe déconnecte immédiatement toutes les sessions admin.
- Contrôle côté serveur (`lib/adminAuth.js`) :
  - `/codes/admin` : `getServerSideProps` renvoie 404 à tout non-admin ;
  - `/api/admin/*` : 404 à tout non-admin ;
  - `/codes` : le serveur transmet `isAdmin` ; le sous-onglet n'est rendu que si
    `isAdmin === true` (`components/CodesTabs.js` renvoie `null` sinon).
- Sans `ADMIN_PASSWORD_HASH` (ou sans `SESSION_SECRET`), l'espace admin est fermé : 404 partout.
- 5 mauvais mots de passe depuis la même adresse bloquent la connexion 15 minutes
  (mémoire de l'instance serveur : frein, pas une garantie absolue).

## Mise en place

1. Calculer le hash du mot de passe avec l'outil hors ligne `generer-hash-admin.html`
   (fichier du projet, calcul dans le navigateur, rien n'est envoyé).
2. Vercel → fiche-police → Settings → Environment Variables : créer `ADMIN_PASSWORD_HASH`
   (Sensitive, Production et Preview) avec le hash, puis redéployer.
3. Se connecter à l'adresse **/codes/admin/connexion** (adresse non liée dans l'application ;
   l'ajouter en favori). Le sous-onglet « Espace admin » apparaît ensuite dans Codes d'accès.

## Limite connue

Le fichier JavaScript de l'interface admin reste téléchargeable par qui devine son
nom (fonctionnement normal de Next.js). Il ne contient que l'interface : aucune
donnée, aucun secret. Les données ne sont servies que par les routes `/api/admin/*`,
protégées côté serveur.

## Tests

- `node --import ./tests/loader.mjs --test 'tests/*.test.mjs'` : tests unitaires
  (aucune dépendance pour `admin-auth`, `react` requis pour `codes-tabs`).
- `.github/workflows/tests-admin.yml` : tests unitaires, `next build`, puis contrôles de
  bout en bout (`tests/e2e-admin.mjs`) contre l'application lancée.

## igloohome (phase 2, lecture seule)

- Variables Vercel : `IGLOOHOME_CLIENT_ID`, `IGLOOHOME_CLIENT_SECRET` (Secret). Facultatives pour
  ajuster les adresses sans toucher au code : `IGLOOHOME_AUTH_URL`
  (défaut `https://auth.igloohome.co/oauth2/token`), `IGLOOHOME_API_BASE`
  (défaut `https://api.igloohome.co/home`).
- `lib/igloohome.js` : jeton demandé avec les seuls scopes `igloohomeapi/get-devices` et
  `igloohomeapi/get-device-activity` ; liste blanche `GET /devices` et
  `GET /devices/{id}/activity` ; aucun autre appel réseau. L'historique utilise un jeton
  à part, demandé avec le SEUL scope `igloohomeapi/get-device-activity` : avec les deux
  scopes, igloohome répond 403 « Forbidden » (support igloohome, ticket #232544, 12/11/2026).
- Routes (admin seulement, 404 sinon) : `/api/admin/igloohome/devices`,
  `/api/admin/igloohome/activity?deviceId=…&days=7`. Elles renvoient toujours le JSON brut.
- Historique : lu page par page (`nextCursor`, 10 pages max), filtré sur 7 jours d'après
  `activityTimeAt` ; aucun paramètre de date n'est envoyé (noms non confirmés par la doc).

## Croisement igloohome × Hostaway (phase 3, Belleville)

- Périmètre : les 19 appartements de Belleville équipés igloohome (Deep 02 est chez Nuki,
  donc exclu). Les appareils nommés par étage ou de type bridge sont ignorés.
- **Règle d'alerte** : une ouverture entre **19 h et 8 h le lendemain** (heure de Paris), une
  nuit où aucune réservation de client ne couvre l'appartement (un séjour propriétaire ou
  un blocage de calendrier ne couvre rien : appartement vérifié). Une nuit D est couverte si
  arrivée ≤ D < départ. Les heures sont réglables dans « Réglages du croisement ».
- « Serrure activée » = toute action d'une personne : ouverture par code, ouverture
  manuelle ou depuis l'intérieur, verrouillage au bouton (pas le verrouillage automatique).
  La nuit sans client, une ouverture depuis l'intérieur est aussi une ALERTE.
- Autres classes : OK (nuit couverte, ou journée pendant le séjour ± marge de 2 h),
  Personnel (code du personnel en journée ; la nuit sans réservation reste une ALERTE),
  Journée sans réservation (information), Depuis l'intérieur (ignoré), Autre événement.
  Si l'événement porte un code de réservation utilisé hors de son séjour ou sur une autre
  porte : ALERTE.
- **Visites hors réservation** (mikhael, 13/11) : l'onglet Croisement n'affiche plus que les
  périodes sans réservation de client, du départ (11 h) à l'arrivée suivante (15 h), heures
  réglables. Les événements y sont regroupés en visites : entrée (ouverture depuis l'extérieur),
  sortie (ouverture depuis l'intérieur), durée. Visite touchant la plage 19 h → 8 h : ALERTE ;
  en journée : information. Chaque type d'action igloohome (`activityType`) reçoit une
  interprétation proposée, que l'admin valide ou corrige (`config.interpretations`) ; une
  visite fondée sur un type non validé est « à confirmer ». Le code PIN présent en clair dans
  l'historique n'est jamais affiché.
- Lecture longue : au-delà de 40 s, la route d'historique renvoie `suite` (curseur) et le
  navigateur la rappelle avec `&cursor=`. « Profondeur de l'historique lu » donne, par serrure,
  le plus ancien événement lu.
- Onglets de l'Espace admin (refonte du 13/11, ordinateur d'abord) :
  - **Surveillance** (`components/admin/Croisement.js`) : période en raccourcis, résumé chiffré,
    barre de progression, une ligne par visite (entrée, sortie, durée, frise des réservations
    autour), décision « Normal » / « À vérifier » + note ;
  - **Réglages** (`components/admin/Reglages.js`) : horaires, interprétation des types d'action
    (un clic choisit et valide), serrures (correspondance, « Valider les propositions sûres »),
    codes du personnel ;
  - **Technique** : webhook et test de connexion.
- Suivi (`/api/admin/igloohome/suivi`, document chiffré `admin_prive/igloohome_suivi`) :
  décisions par visite (clé `serrure:horodatage`) et dernier résultat (visites et résumés,
  jamais d'événement brut ni de PIN). Chaque enregistrement de configuration relit la
  configuration juste avant d'écrire, pour ne rien écraser.
- Moteur : `lib/croisement.js` (pur, testé par `tests/croisement.test.mjs`). Il tourne dans le
  navigateur de l'admin : une lecture d'historique par serrure, pour éviter les délais
  maximum des fonctions Vercel.
- Stockage : `lib/adminStore.js`, Firestore collection `admin_prive`, écrit par le serveur
  seul avec le compte de service (`FIREBASE_*`), contenu chiffré AES-256-GCM avec une clé
  dérivée de `SESSION_SECRET` (changer `SESSION_SECRET` rend la configuration illisible :
  il faudrait la ressaisir).
- Routes : `/api/admin/igloohome/config` (GET/PUT), `/api/admin/hostaway/reservations`
  (GET, identifiants Hostaway du poste), `/api/admin/igloohome/activity?from=&to=`.
- Coût igloohome : 2 $ par serrure lue dans le mois (facturé au premier appel du mois).

## Webhook igloohome (test du 2026-11-09)

L'historique (GET /devices/{id}/activity) répond 403 « Forbidden » malgré le droit
`get-device-activity`. Test parallèle : igloohome peut ENVOYER les événements à une adresse
(portail igloohome > API Access > Add a new webhook).

- Adresse : `/api/igloohome/webhook/<jeton>`, affichée dans Espace admin > Webhook (test).
  Le jeton est dérivé de `SESSION_SECRET` ; sans le bon jeton, 404.
- La route ne fait qu'enregistrer l'envoi (corps + quelques en-têtes, jamais cookies ni
  autorisation) dans le document chiffré `admin_prive/igloohome_webhook` (300 derniers).
  Aucun appel vers igloohome.

## Serrures Nuki (Villiers, Lantiez, Deep 02) — onglet « Serrures Nuki »

- Variable Vercel : `NUKI_API_TOKEN` (Sensitive, Production et Preview) = jeton API de
  web.nuki.io (Menu → API → jeton). Jamais dans le dépôt ni dans Firestore.
- `lib/nuki.js` : liste blanche des appels. Lecture des serrures, des codes clavier (type 13)
  et de l'historique ; écriture limitée aux codes clavier (créer, modifier, supprimer).
  `/smartlock/{id}/action` n'est pas dans la liste : la page ne peut ouvrir aucune porte.
- Résidence déduite du nom de la serrure : « Villiers… » = Villiers, « A1 » à « A8 » =
  Lantiez, « Deep » = Belleville.
- Les valeurs des codes ne quittent pas le serveur avec la liste ; le serveur indique
  seulement si un même nom porte la même valeur partout (lettres A, B…). Bouton « Afficher »
  = lecture d'un seul code (`/api/admin/nuki/code`), masqué au bout de 20 s, jamais journalisé.
- Actions en masse (`/api/admin/nuki/masse`, paquets de 25 au plus, `confirme: true` exigé) :
  changer le code, renommer, désactiver, réactiver, supprimer. Saisie → récapitulatif serrure
  par serrure → confirmation → compte rendu par serrure. Contrôles avant envoi : règles du
  clavier (6 chiffres de 1 à 9, pas « 12… »), code déjà porté par un autre nom sur la même
  serrure, deux codes de la même serrure dans la sélection.
- Nuki applique les changements de façon asynchrone : 204 = accepté par le cloud Nuki ; une
  serrure hors ligne (serverState 4) le reçoit à sa reconnexion. « Relire » montre ensuite
  « synchro en cours » ou « erreur Nuki » sur les codes concernés.
- Création (`/api/admin/nuki/creer`) : même code sur plusieurs serrures, permanent ou avec
  début et fin. Historique : `/api/admin/nuki/historique?jours=7[&smartlockId=…]`.

## Utilisateurs (un code par personne)

Onglet **Utilisateurs** de l'Espace admin (`components/admin/Utilisateurs.js`,
route `/api/admin/utilisateurs`, règles `lib/utilisateurs.js`).

- Une personne = un prénom + un code personnel de 4 à 8 chiffres. Le code **seul**
  ouvre le logiciel au verrou d'entrée et dit qui est connecté : pas d'identifiant.
- Le code n'est jamais stocké en clair : empreinte HMAC-SHA256 (clé dérivée de
  `SESSION_SECRET`), dans le document chiffré `admin_prive/utilisateurs`. Il s'affiche
  une seule fois, à la création ; un code oublié se remplace, il ne se relit pas.
- Deux personnes ne peuvent pas avoir le même code ; le code commun ne peut pas
  devenir un code personnel.
- **En poste / Plus en poste** : seuls les utilisateurs en poste peuvent entrer et
  apparaissent dans les listes de prénoms (Check-list, No show, Espèces, Stocks…).
  Retirer quelqu'un du poste ou le supprimer ferme sa session ouverte (vérifiée au
  retour sur l'onglet et toutes les 2 min).
- Session personnelle : cookie `fp_session` `v3.<exp>.<uid>.<HMAC>`, mêmes 5 h sans
  prolongation que le code commun. Le prénom signe côté serveur les décisions no show
  et les comptages de stock (le prénom envoyé par la page est ignoré).
- **Transition** : tant que l'admin ne l'a pas coupé, l'ancien code commun
  (`ACCESS_CODE`) ouvre encore le logiciel, sans prénom ; la personne choisit alors
  son prénom dans la liste des utilisateurs en poste. Le couper exige au moins un
  utilisateur en poste ; l'admin doit avoir **son propre** utilisateur, puisque
  l'Espace admin s'ouvre après le verrou d'entrée.
- Tant qu'aucun utilisateur n'est créé, les pages gardent l'ancienne liste
  `staff_members`.
- Frein aux essais : 10 codes faux depuis la même adresse bloquent 10 minutes
  (mémoire de l'instance serveur).

## Journal « qui a fait quoi »

Onglet **Journal** de l'Espace admin (`components/admin/Journal.js`, route
`/api/admin/journal?jour=AAAA-MM-JJ`).

- Toutes les écritures Firestore des pages passent par `lib/firestoreTrace.js`
  (mêmes fonctions que `firebase/firestore`) : chaque ajout, modification ou suppression
  envoie à `/api/journal` la donnée touchée et les champs changés (avant → après).
  Un test refuse tout import direct de `firebase/firestore` hors de ce fichier.
- L'auteur est ajouté par le **serveur** d'après la session (code personnel) ; avec
  l'ancien code commun : « Code commun », et le prénom choisi dans la page est noté à part
  (déclaration non vérifiée).
- Notés aussi côté serveur : connexions, codes refusés (jamais le code tapé),
  « Changer de personne », connexion admin, no show, stocks, utilisateurs (jamais le
  code), Nuki, réglages igloohome.
- Stockage : `journal_activite` (une entrée par document, contenu chiffré) et
  `journal_compteurs/<jour>` (compteur incrémenté par Firestore). Chaque entrée porte son
  numéro et une signature HMAC : numéro manquant = entrée supprimée, signature fausse =
  entrée modifiée ; l'onglet les signale.
- Limites tant que Firestore reste ouvert au navigateur : quelqu'un d'un peu technique
  peut encore écrire directement dans la base sans passer par le logiciel (et donc sans
  journal), ou supprimer des entrées (repérées, mais perdues). Les fichiers envoyés vers
  Storage (Sécurité incendie) ne sont pas journalisés.

## Connexions (alertes et déconnexion à distance, 9/12/2026)

- Onglet « Connexions » (`components/admin/Connexions.js`, route `/api/admin/connexions`).
- Chaque connexion par code personnel reçoit un numéro de session (`sid`, jeton
  `v3.<exp>.<uid>.<sid>.<HMAC>`) enregistré sous `admin_prive/connexions/sessions/<sid>`
  (chiffré, serveur seul). « Déconnecter » passe `revoquee` à vrai : `GET /api/auth`
  (vérifié toutes les 2 min par le verrou) et toutes les routes `/api/*` (via
  `sessionActive`) refusent alors ce cookie.
- Alertes (`admin_prive/connexions/alertes`) : hors des horaires de la personne
  (`plage` dans admin_prive/utilisateurs, défaut 7h-22h, plage de nuit possible),
  appareil nouveau pour elle (cookie `fp_appareil`, 400 jours ; le premier appareil est
  appris sans alerte), 5 codes faux à la suite depuis la même IP. Pastille sur le lien
  « Admin » de la barre (`alertes` renvoyé par `GET /api/auth` aux admins).
- Limite : le jeton Firebase déjà délivré à un appareil déconnecté n'est pas révoqué
  (uid commun « reception-gate ») ; le verrou l'efface côté page.
