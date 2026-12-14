// lib/utilisateurs.js
// SERVEUR UNIQUEMENT. Utilisateurs du logiciel, chacun avec son code personnel.
//
// Le code seul identifie la personne : saisi au verrou d'entrée (Gate), il ouvre la
// session de 5 h ET dit qui est connecté (son prénom remplit « Qui es-tu ? », le
// réceptionniste des espèces, etc.). L'admin crée, renomme, met « en poste » ou
// « plus en poste », change le code, supprime. Seuls les utilisateurs en poste
// peuvent se connecter et apparaissent dans les listes de prénoms.
//
// Le code n'est JAMAIS stocké en clair : on garde seulement son empreinte HMAC-SHA256
// (clé dérivée de SESSION_SECRET, qui n'existe que sur le serveur), dans un document
// lui-même chiffré (admin_prive/utilisateurs, voir lib/adminStore.js). L'empreinte est
// déterministe : elle permet de retrouver la personne à partir du code et d'interdire
// deux fois le même code. Un code oublié ne se relit pas : l'admin en donne un nouveau.
//
// Un utilisateur « admin » a l'accès complet avec son seul code : l'Espace admin s'ouvre
// sans mot de passe et les codes de confirmation (2305) ne lui sont pas demandés.
//
// L'ancien code d'accès commun n'ouvre plus rien dès qu'il existe un utilisateur en
// poste (secours seulement si la liste est vide). Pour ne jamais fermer la porte à
// tout le monde, le dernier utilisateur en poste ne peut être ni supprimé ni retiré.
import crypto from "crypto";
import { plagePropre } from "./connexions";

export const CODE_RE = /^\d{4,8}$/;
const NOM_MAX = 40;

export class UtilisateurError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function cleCode() {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new UtilisateurError("SESSION_SECRET absent.", 503);
  return crypto.createHmac("sha256", secret).update("fp_user_code:v1").digest();
}

export function empreinteCode(code) {
  return crypto.createHmac("sha256", cleCode()).update(String(code)).digest("hex");
}

export function nouvelId() {
  return crypto.randomBytes(8).toString("hex");
}

// Code proposé par le logiciel : 6 chiffres au hasard, absent de la liste.
export function codeAuHasard(utilisateurs = [], interdits = []) {
  for (let i = 0; i < 50; i++) {
    const c = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    if (interdits.includes(c)) continue;
    const e = empreinteCode(c);
    if (!utilisateurs.some(u => u.empreinte === e)) return c;
  }
  throw new UtilisateurError("Impossible de proposer un code libre.", 500);
}

export function normaliserDoc(d) {
  const liste = d && Array.isArray(d.utilisateurs) ? d.utilisateurs : [];
  return {
    utilisateurs: liste
      .filter(u => u && typeof u.id === "string" && typeof u.nom === "string")
      .map(u => ({
        id: u.id,
        nom: u.nom,
        enPoste: u.enPoste !== false,
        admin: u.admin === true,
        plage: u.plage && (u.plage.libre || (u.plage.debut && u.plage.fin)) ? u.plage : null,
        empreinte: typeof u.empreinte === "string" ? u.empreinte : "",
        creeLe: u.creeLe || null,
        codeChangeLe: u.codeChangeLe || null,
        majLe: u.majLe || null,
      })),
  };
}

// Vue sans empreinte, pour l'écran admin.
export function vueAdmin(doc) {
  return {
    utilisateurs: doc.utilisateurs
      .map(({ empreinte, ...u }) => ({ ...u, aUnCode: Boolean(empreinte) }))
      .sort((a, b) => a.nom.localeCompare(b.nom, "fr")),
  };
}

export function nomsEnPoste(doc) {
  return doc.utilisateurs.filter(u => u.enPoste && u.empreinte).map(u => u.nom).sort((a, b) => a.localeCompare(b, "fr"));
}

export function trouverParCode(doc, code) {
  if (!CODE_RE.test(String(code || ""))) return null;
  const e = Buffer.from(empreinteCode(code), "hex");
  let trouve = null;
  for (const u of doc.utilisateurs) {
    if (!u.empreinte) continue;
    const f = Buffer.from(u.empreinte, "hex");
    if (f.length === e.length && crypto.timingSafeEqual(f, e)) trouve = u;
  }
  return trouve && trouve.enPoste ? trouve : null;
}

function nomPropre(nom) {
  const n = String(nom || "").replace(/\s+/g, " ").trim();
  if (!n) throw new UtilisateurError("Le prénom est obligatoire.");
  if (n.length > NOM_MAX) throw new UtilisateurError(`Prénom trop long (${NOM_MAX} caractères au plus).`);
  return n;
}

// interdits : codes qui ne peuvent pas devenir personnels (code d'accès commun…).
function verifierCode(doc, code, { saufId = "", interdits = [] } = {}) {
  const c = String(code == null ? "" : code).trim();
  if (!CODE_RE.test(c)) throw new UtilisateurError("Le code doit faire 4 à 8 chiffres.");
  if (interdits.includes(c)) throw new UtilisateurError("Ce code est déjà utilisé ailleurs dans le logiciel : choisis-en un autre.");
  const e = empreinteCode(c);
  if (doc.utilisateurs.some(u => u.id !== saufId && u.empreinte === e)) {
    throw new UtilisateurError("Ce code est déjà celui d'un autre utilisateur : choisis-en un autre.");
  }
  return e;
}

function verifierNomLibre(doc, nom, saufId = "") {
  const k = nom.toLocaleLowerCase("fr");
  if (doc.utilisateurs.some(u => u.id !== saufId && u.nom.toLocaleLowerCase("fr") === k)) {
    throw new UtilisateurError(`« ${nom} » existe déjà.`);
  }
}

// Le dernier utilisateur en poste ne peut pas partir : sinon plus personne n'entre.
function verifierPasLeDernier(doc, id) {
  if (!doc.utilisateurs.some(x => x.id !== id && x.enPoste && x.empreinte)) {
    throw new UtilisateurError("C'est le dernier utilisateur en poste : crée ou remets quelqu'un en poste d'abord, sinon plus personne ne pourrait entrer.");
  }
}

// Applique une opération de l'admin. Renvoie le document suivant (sans muter l'entrée).
//   { op: "creer", nom, code, enPoste?, admin? }
//   { op: "modifier", id, nom?, enPoste?, admin?, code?, plage? }
//     plage : horaires habituels (voir lib/connexions.js) ; null = horaires par défaut
//   { op: "supprimer", id }
export function appliquer(doc, operation, { maintenant = new Date().toISOString(), interdits = [], id = nouvelId() } = {}) {
  const o = operation || {};
  const suivant = { ...doc, utilisateurs: doc.utilisateurs.map(u => ({ ...u })) };
  switch (o.op) {
    case "creer": {
      const nom = nomPropre(o.nom);
      verifierNomLibre(suivant, nom);
      const empreinte = verifierCode(suivant, o.code, { interdits });
      suivant.utilisateurs.push({ id, nom, enPoste: o.enPoste !== false, admin: o.admin === true, empreinte, creeLe: maintenant, codeChangeLe: maintenant, majLe: maintenant });
      return suivant;
    }
    case "modifier": {
      const u = suivant.utilisateurs.find(x => x.id === o.id);
      if (!u) throw new UtilisateurError("Utilisateur introuvable.", 404);
      if (o.nom !== undefined) { const nom = nomPropre(o.nom); verifierNomLibre(suivant, nom, u.id); u.nom = nom; }
      if (o.enPoste !== undefined) {
        if (!o.enPoste && u.enPoste && u.empreinte) verifierPasLeDernier(suivant, u.id);
        u.enPoste = Boolean(o.enPoste);
      }
      if (o.admin !== undefined) u.admin = Boolean(o.admin);
      if (o.plage !== undefined) {
        try { u.plage = plagePropre(o.plage); } catch (e) { throw new UtilisateurError(e.message); }
      }
      if (o.code !== undefined && o.code !== "") { u.empreinte = verifierCode(suivant, o.code, { saufId: u.id, interdits }); u.codeChangeLe = maintenant; }
      u.majLe = maintenant;
      return suivant;
    }
    case "supprimer": {
      const u = suivant.utilisateurs.find(x => x.id === o.id);
      if (!u) throw new UtilisateurError("Utilisateur introuvable.", 404);
      if (u.enPoste && u.empreinte) verifierPasLeDernier(suivant, u.id);
      suivant.utilisateurs = suivant.utilisateurs.filter(x => x.id !== o.id);
      return suivant;
    }
    default:
      throw new UtilisateurError("Opération inconnue.");
  }
}
