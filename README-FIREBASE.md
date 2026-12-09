# Configuration Firebase — onglet Commande linge

L'onglet "Commande linge" stocke ses données (stock, commandes, réceptions, linge
utilisé) dans Firebase Firestore. Les autres onglets n'en ont pas besoin.

## 1. Créer un projet Firebase
1. https://console.firebase.google.com → Ajouter un projet
2. Active **Firestore Database** (mode production)
3. Paramètres du projet → Tes applications → Web (</>) → enregistre l'app
4. Copie les valeurs de `firebaseConfig`

## 2. Variables d'environnement Vercel
Dans Vercel → Settings → Environment Variables, ajoute :

    NEXT_PUBLIC_FIREBASE_API_KEY=...
    NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=...
    NEXT_PUBLIC_FIREBASE_PROJECT_ID=...
    NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=...
    NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=...
    NEXT_PUBLIC_FIREBASE_APP_ID=...

Puis redéploie.

## 3. Règles Firestore et Storage (sécurité)
Ne JAMAIS ouvrir la base à tous (`if true`) : la configuration Firebase est visible
dans le navigateur, donc n'importe qui pourrait lire les données clients.
Coller le contenu de `firestore.rules` (Firestore → Règles) et de `storage.rules`
(Storage → Règles), puis « Publier ». Seul un poste qui a saisi un code valide
reçoit la connexion Firebase « reception-gate ». Voir docs/securite-firestore.md.

## Collections créées automatiquement
- `linen_stock/belleville` : stock de base
- `linen_orders` : commandes
- `linen_receptions` : réceptions
- `linen_used` : linge utilisé
- `linen_defects` : linge défectueux (propre arrivé sale)
- `linen_thresholds/belleville` : seuils d'alerte par article
- `cash_entries` : paiements clients en espèces + dépenses hôtel
- `cash_recoveries` : historique des récupérations d'espèces
- `locker_bookings` : réservations des consignes à bagages (Villiers, Lantiez)
- `contacts` : répertoire des contacts fournisseurs/sociétés
- `access_codes` : codes des boîtes à clés statiques par résidence
- `extra_menages` : ménages supplémentaires ajoutés manuellement (répercutés sur les coûts)
- `shift_reports` : rapports de transition quotidiens entre équipes (doc ID = date)
- `reclamations_gmail` : réclamations clients repérées chaque jour dans Gmail par la routine Claude (doc ID = `gmail_<threadId>`), traitées dans l'onglet Sinistres > Réclamations Gmail
