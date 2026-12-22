# Audit de sécurité des routes API (22/12/2026)

44 routes relues une par une (`pages/api/**`). Documentation à jour consultée avec Context7 :
Next.js 14.2 (routes API, `bodyParser.sizeLimit`, `headers`, `poweredByHeader`) et Vercel
(en-tête `x-forwarded-for` réécrit par Vercel, donc les freins par adresse IP ne sont pas contournables
en le falsifiant).

## Corrigé dans cette PR

| Route | Problème | Correction |
|---|---|---|
| `/api/bon-ramassage` | Aucune session exigée ; date recopiée telle quelle dans le nom du fichier (en-tête) ; message d'erreur interne renvoyé | Session exigée (401), corps limité à 16 ko, date AAAA-MM-JJ stricte, quantités entières 0-10 000, erreur générique |
| `/api/receptions-mois` | Aucune session exigée ; relevé envoyé par la page écrit tel quel dans l'Excel (un objet `{formula}` y devient une formule) | Session exigée, corps limité à 256 ko, relevé reconstruit champ par champ (`nettoyerReleve`, lib/linen.js), 400 lignes max |
| `/api/suivi/sync` (POST) | Vérifiait seulement la signature du cookie : un poste déconnecté à distance par l'admin pouvait encore lancer la synchro jusqu'à 5 h | `sessionActive` comme les autres routes |
| Toutes les pages et routes | Aucun en-tête de sécurité, `X-Powered-By: Next.js` annoncé | `next.config.js` : X-Frame-Options + frame-ancestors, nosniff, Referrer-Policy, Permissions-Policy, `poweredByHeader: false` |

## Déjà correct

- 19 routes `/api/admin/*` : `requireAdminApi` (404 sans cookie admin lié à la session).
- 15 routes de l'appli : `sessionActive` (session de 5 h, refus si l'utilisateur est déconnecté ou retiré).
- Clés partagées (`/api/disponibilites`, `/api/taches`, `/api/point-reception`, `/api/porte/*`) et `CRON_SECRET` :
  comparaison à temps constant, 404 sans la bonne clé ; `/api/porte/action` limité en nombre d'actions.
- Webhook igloohome : jeton secret dans l'adresse, corps brut plafonné.
- Cookies `HttpOnly; Secure; SameSite` ; mot de passe admin PBKDF2 ; codes de 6 chiffres comparés à temps constant.

## Suites (PR suivante, 22/12/2026)

- **Next.js 14.2.5 → 14.2.35** (dernière 14.2 ; les binaires `@next/swc-*` restent en 14.2.33, comme le demande
  next 14.2.35 lui-même). Le registre npm marquait la 14.2.5 « This version has a security vulnerability »
  (avis https://nextjs.org/blog/security-update-2025-12-11).
- **Messages d'erreur** (`lib/erreurApi.js`) : les 14 routes de l'appli à session ordinaire ne renvoient plus le texte
  des réponses Hostaway / Google / Firestore ni leur statut (un 401 de Hostaway ne passe plus pour une session
  terminée) ; seulement un message générique et le code HTTP du service. Les erreurs de saisie (4xx du projet)
  gardent leur message. L'Espace admin et les routes à clé gardent leurs diagnostics.

## Reste à faire

1. **Frein aux essais de code** (`/api/auth`, `/api/admin/login`) : compteur en mémoire de chaque instance,
   donc partiel. Règle de limitation Vercel Firewall proposée sur `/api/auth`.
2. **`/api/debug-multiunit`** : sert encore la page `/debug` (diagnostic des multi-logements) ; gardé, session exigée.
