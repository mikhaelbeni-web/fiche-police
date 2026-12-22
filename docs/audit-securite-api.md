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

## Reste à faire (hors de cette PR)

1. **Mettre Next.js à jour (14.2.5 → 14.2.35)**, priorité haute. Correctifs de sécurité publiés depuis la 14.2.5, dont
   l'empoisonnement de cache du Pages Router (CVE-2024-46982, corrigé en 14.2.10) et le déni de service de
   l'optimisation d'images (CVE-2024-47831, 14.2.7). Les failles du middleware (CVE-2025-29927…) ne concernent
   pas ce projet, qui n'en a pas.
2. **Frein aux essais de code** (`/api/auth`, `/api/admin/login`) : compteur en mémoire de chaque instance,
   donc partiel. Ajouter une règle de limitation Vercel Firewall sur `/api/auth` (ex. 30 requêtes / 10 min par IP).
3. **Messages d'erreur internes** renvoyés tels quels par ~30 routes (toutes derrière session, admin ou clé) :
   à remplacer par un message générique quand l'erreur vient d'un service extérieur.
4. **`/api/debug-multiunit`** : outil de diagnostic encore en production (lecture seule, session exigée) ; à retirer s'il ne sert plus.
