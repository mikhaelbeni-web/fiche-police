// pages/api/auth.js
// Vérification serveur du code saisi au verrou d'entrée. Seul le code PERSONNEL d'un
// utilisateur en poste (Espace admin > Utilisateurs) ouvre le logiciel : il ouvre la
// session ET dit qui est connecté (prénom renvoyé à la page).
// L'ancien code commun (variable ACCESS_CODE) est refusé dès qu'il existe un
// utilisateur en poste. Il ne sert plus qu'en secours, si la liste des utilisateurs
// est vide (premier démarrage, liste effacée), pour que l'admin puisse en recréer.
// Un utilisateur marqué « Admin » reçoit en plus le cookie fp_admin (Espace admin ouvert,
// codes de confirmation 2305 sautés côté page) : son code suffit pour tout.
// Aucun code n'est envoyé au navigateur. La route pose un cookie de session signé
// HMAC, valable 5 h après la saisie, jamais prolongé (voir lib/hostaway.js).
//   POST { code }  -> vérifie le code, pose le cookie si correct
//   GET            -> indique si la session est valide, quand elle expire, et qui est connecté
//   DELETE         -> ferme la session (changement de personne au poste)
// Surveillance (Espace admin > Connexions, lib/connexionsStore.js) : chaque connexion
// avec un code personnel est enregistrée (appareil, IP) et peut être coupée à distance
// par l'admin ; alerte (sans blocage) hors des horaires de la personne, depuis un
// appareil nouveau pour elle, ou après plusieurs codes faux à la suite.
//   GET ?firebase=1 -> idem, et si la session est valide, ajoute firebaseToken :
//                      jeton Firebase Auth personnalisé (uid « reception-gate »)
//                      qui ouvre Firestore et Storage selon firestore.rules.

import crypto from "crypto";
import { makeSessionToken, nouveauSid, accessCode, ACCESS_COOKIE, ACCESS_TTL_SECONDS } from "../../lib/hostaway";
import { isAdminConfigured, isAdminRequest, makeAdminToken, adminCookieHeader, clearAdminCookieHeader } from "../../lib/adminAuth";
import { lireUtilisateurs, trouverParCode, nomsEnPoste, identiteSession } from "../../lib/utilisateursStore";
import { journaliser } from "../../lib/journalStore";
import { enregistrerConnexion, alerterCodesRefuses, noterActivite, compterAlertesNonVues, appareilDuCookie, nouvelAppareilId, appareilCookieHeader } from "../../lib/connexionsStore";

const effacer = `${ACCESS_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

// Frein aux essais en rafale, propre au verrou d'entrée (la réception partage souvent
// une seule adresse IP : seuil plus large que pour l'admin). Mémoire de l'instance.
const essais = new Map(); // ip -> { n, fin }
const MAX_ESSAIS = 10;
const FENETRE_MS = 10 * 60 * 1000;
function ip(req) {
  return (req.headers["x-forwarded-for"] || "").toString().split(",")[0].trim() || (req.socket && req.socket.remoteAddress) || "?";
}
function bloque(req) { const e = essais.get(ip(req)); return Boolean(e && e.fin > Date.now() && e.n >= MAX_ESSAIS); }
function echec(req) {
  const k = ip(req); const e = essais.get(k);
  if (!e || e.fin <= Date.now()) { essais.set(k, { n: 1, fin: Date.now() + FENETRE_MS }); return 1; }
  e.n += 1;
  return e.n;
}
export function _resetEssaisForTests() { essais.clear(); }

function memeCode(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    // frais : l'état « déconnecté par l'admin » est relu à chaque vérification (toutes les 2 min).
    const id = await identiteSession(req, fetch, { frais: true });
    if (!id.valide) {
      // Cookie encore signé mais plus autorisé (utilisateur supprimé, ancien code commun) : on l'efface.
      if (id.raison) res.setHeader("Set-Cookie", [effacer, clearAdminCookieHeader()]);
      return res.status(200).json({ authenticated: false, raison: id.raison || null, serverNowMs: Date.now() });
    }
    let personnelGere = false;
    try { personnelGere = nomsEnPoste(await lireUtilisateurs()).length > 0; } catch { /* hors ligne */ }
    // Admin = accès admin ouvert sur cette session (code d'un admin, ou mot de passe admin).
    // Un rôle admin retiré prend effet à la prochaine connexion de la personne ;
    // pour couper tout de suite, la retirer du poste (session fermée sous 2 min).
    const admin = isAdminRequest(req);
    if (id.sid) await noterActivite(id.sid, id.etat);
    // Alertes de connexion non vues : pastille sur le lien « Admin » de la barre.
    let alertes;
    if (admin) { try { alertes = await compterAlertesNonVues(); } catch { alertes = undefined; } }
    // Jeton Firebase Auth (uid « reception-gate ») : seule clé qui ouvre Firestore
    // et Storage depuis le navigateur (firestore.rules). Délivré uniquement à une
    // session valide. Import à la demande : le SDK admin ne ralentit pas le reste.
    let firebaseToken;
    if (req.query && req.query.firebase === "1") {
      firebaseToken = null;
      try {
        const { mintAccessToken } = await import("../../lib/firebaseAdmin");
        firebaseToken = await mintAccessToken();
      } catch (e) {
        console.error("mintAccessToken", e && e.message);
      }
    }
    return res.status(200).json({ authenticated: true, expiresAt: id.exp, nom: id.nom || null, personnelGere, admin, alertes, firebaseToken, serverNowMs: Date.now() });
  }

  if (req.method === "DELETE") {
    await journaliser(req, { type: "deconnexion", collection: "session", docId: "" });
    res.setHeader("Set-Cookie", [effacer, clearAdminCookieHeader()]);
    return res.status(200).json({ authenticated: false });
  }

  if (req.method === "POST") {
    if (bloque(req)) {
      return res.status(429).json({ authenticated: false, error: "Trop d'essais. Réessaie dans 10 minutes." });
    }
    let body = req.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
    const code = (body && body.code != null) ? String(body.code).trim() : "";

    let doc = null;
    try { doc = await lireUtilisateurs(); } catch { /* Firestore injoignable : aucun code ne peut être vérifié */ }

    const utilisateur = doc && code ? trouverParCode(doc, code) : null;
    const secours = Boolean(doc) && nomsEnPoste(doc).length === 0;
    const partage = !utilisateur && secours && code && memeCode(code, accessCode());

    if (!utilisateur && !partage) {
      await alerterCodesRefuses(req, echec(req));
      // Jamais le code tapé : seulement le fait qu'un code a été refusé.
      // Personne n'est identifié : ni prénom, ni accès admin (les cookies reçus sont ceux d'avant).
      await journaliser(req, { type: "echec-connexion", collection: "session", docId: "", qui: "Code refusé", uid: null, admin: false }, { nom: "" });
      return res.status(401).json({ authenticated: false, error: "Code incorrect." });
    }
    essais.delete(ip(req));

    const now = Date.now();
    const sid = utilisateur ? nouveauSid() : "";
    const { token, exp } = makeSessionToken(now, utilisateur ? utilisateur.id : "", sid);
    const appareilExistant = appareilDuCookie(req);
    const appareilId = appareilExistant || nouvelAppareilId();
    const admin = Boolean(utilisateur && utilisateur.admin && isAdminConfigured());
    // admin : celui de CETTE connexion, pas celui du cookie de la personne d'avant.
    await journaliser(req, { type: admin ? "connexion-admin" : "connexion", collection: "session", docId: "", uid: utilisateur ? utilisateur.id : null, admin }, { nom: utilisateur ? utilisateur.nom : "" });
    if (utilisateur) await enregistrerConnexion(req, { utilisateur, sid, exp, appareilId, maintenant: new Date(now) });
    // Cookies 5 h, HttpOnly (invisibles au JS), Secure. Toute nouvelle connexion remplace
    // l'accès admin précédent du poste : posé pour un admin, effacé pour les autres.
    res.setHeader("Set-Cookie", [
      `${ACCESS_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${ACCESS_TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`,
      admin ? adminCookieHeader(makeAdminToken(now, utilisateur.id).token) : clearAdminCookieHeader(),
      ...(appareilExistant ? [] : [appareilCookieHeader(appareilId)]),
    ]);
    return res.status(200).json({
      authenticated: true, expiresAt: exp, serverNowMs: now, admin,
      nom: utilisateur ? utilisateur.nom : null,
      personnelGere: doc ? nomsEnPoste(doc).length > 0 : false,
    });
  }

  res.setHeader("Allow", "GET, POST, DELETE");
  return res.status(405).json({ error: "Méthode non autorisée." });
}
