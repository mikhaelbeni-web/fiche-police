// pages/api/auth.js
// Vérification serveur du code saisi au verrou d'entrée. Seul le code PERSONNEL d'un
// utilisateur en poste (Espace admin > Utilisateurs) ouvre le logiciel : il ouvre la
// session ET dit qui est connecté (prénom renvoyé à la page).
// L'ancien code commun (variable ACCESS_CODE) est refusé dès qu'il existe un
// utilisateur en poste. Il ne sert plus qu'en secours, si la liste des utilisateurs
// est vide (premier démarrage, liste effacée), pour que l'admin puisse en recréer.
// Aucun code n'est envoyé au navigateur. La route pose un cookie de session signé
// HMAC, valable 5 h après la saisie, jamais prolongé (voir lib/hostaway.js).
//   POST { code }  -> vérifie le code, pose le cookie si correct
//   GET            -> indique si la session est valide, quand elle expire, et qui est connecté
//   DELETE         -> ferme la session (changement de personne au poste)

import crypto from "crypto";
import { makeSessionToken, accessCode, ACCESS_COOKIE, ACCESS_TTL_SECONDS } from "../../lib/hostaway";
import { lireUtilisateurs, trouverParCode, nomsEnPoste, identiteSession } from "../../lib/utilisateursStore";
import { journaliser } from "../../lib/journalStore";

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
  if (!e || e.fin <= Date.now()) essais.set(k, { n: 1, fin: Date.now() + FENETRE_MS }); else e.n += 1;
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
    const id = await identiteSession(req);
    if (!id.valide) {
      // Cookie encore signé mais plus autorisé (utilisateur supprimé, ancien code commun) : on l'efface.
      if (id.raison) res.setHeader("Set-Cookie", effacer);
      return res.status(200).json({ authenticated: false, raison: id.raison || null, serverNowMs: Date.now() });
    }
    let personnelGere = false;
    try { personnelGere = nomsEnPoste(await lireUtilisateurs()).length > 0; } catch { /* hors ligne */ }
    return res.status(200).json({ authenticated: true, expiresAt: id.exp, nom: id.nom || null, personnelGere, serverNowMs: Date.now() });
  }

  if (req.method === "DELETE") {
    await journaliser(req, { type: "deconnexion", collection: "session", docId: "" });
    res.setHeader("Set-Cookie", effacer);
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
      echec(req);
      // Jamais le code tapé : seulement le fait qu'un code a été refusé.
      await journaliser(req, { type: "echec-connexion", collection: "session", docId: "", qui: "Code refusé" }, { nom: "" });
      return res.status(401).json({ authenticated: false, error: "Code incorrect." });
    }
    essais.delete(ip(req));

    const { token, exp } = makeSessionToken(Date.now(), utilisateur ? utilisateur.id : "");
    await journaliser(req, { type: "connexion", collection: "session", docId: "", uid: utilisateur ? utilisateur.id : null }, { nom: utilisateur ? utilisateur.nom : "" });
    // Cookie 5 h, HttpOnly (invisible au JS), Secure, SameSite Lax
    res.setHeader("Set-Cookie",
      `${ACCESS_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${ACCESS_TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`
    );
    return res.status(200).json({
      authenticated: true, expiresAt: exp, serverNowMs: Date.now(),
      nom: utilisateur ? utilisateur.nom : null,
      personnelGere: doc ? nomsEnPoste(doc).length > 0 : false,
    });
  }

  res.setHeader("Allow", "GET, POST, DELETE");
  return res.status(405).json({ error: "Méthode non autorisée." });
}
