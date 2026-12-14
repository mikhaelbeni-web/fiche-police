// lib/utilisateursStore.js
// SERVEUR UNIQUEMENT. Lecture / écriture des utilisateurs (admin_prive/utilisateurs,
// chiffré, voir lib/adminStore.js et lib/utilisateurs.js).
// Petit cache mémoire (30 s par instance serveur) : la vérification de session au
// retour sur un onglet ne relit pas Firestore à chaque fois. Toute écriture le vide.
import { readDoc, writeDoc, isStoreConfigured } from "./adminStore";
import { normaliserDoc, appliquer, vueAdmin, nomsEnPoste, trouverParCode, codeAuHasard } from "./utilisateurs";
import { accessCode, sessionInfo } from "./hostaway";
import { etatSession } from "./connexionsStore";

const DOC = "utilisateurs";
const CACHE_MS = 30000;
let cache = { doc: null, at: 0 };

export function _resetUtilisateursCacheForTests() { cache = { doc: null, at: 0 }; }

export async function lireUtilisateurs(fetchImpl = fetch, { frais = false } = {}) {
  if (!frais && cache.doc && Date.now() - cache.at < CACHE_MS) return cache.doc;
  const doc = normaliserDoc(isStoreConfigured() ? await readDoc(DOC, fetchImpl) : null);
  cache = { doc, at: Date.now() };
  return doc;
}

export async function modifierUtilisateurs(operation, fetchImpl = fetch) {
  const doc = await lireUtilisateurs(fetchImpl, { frais: true });
  const suivant = appliquer(doc, operation, { interdits: [accessCode()] });
  await writeDoc(DOC, { ...suivant, majLe: new Date().toISOString() }, fetchImpl);
  cache = { doc: suivant, at: Date.now() };
  return suivant;
}

export async function proposerCode(fetchImpl = fetch) {
  const doc = await lireUtilisateurs(fetchImpl);
  return codeAuHasard(doc.utilisateurs, [accessCode()]);
}

export { vueAdmin, nomsEnPoste, trouverParCode };

// Qui est connecté sur cette requête ? Renvoie :
//   { valide: false }                         session absente, expirée, ou plus autorisée
//   { valide: true, exp, nom: null }          code commun de secours (liste d'utilisateurs vide)
//   { valide: true, exp, nom, uid, admin }    code personnel d'un utilisateur en poste
// Si Firestore ne répond pas, une session déjà ouverte reste valable (sans prénom pour
// une session personnelle) : une panne Google ne doit pas mettre tout le monde dehors.
export async function identiteSession(req, fetchImpl = fetch, { frais = false } = {}) {
  const info = sessionInfo(req);
  if (!info) return { valide: false };
  let doc;
  try { doc = await lireUtilisateurs(fetchImpl); }
  catch { return { valide: true, exp: info.exp, nom: null, uid: info.uid || null, horsLigne: true }; }
  if (!info.uid) {
    if (nomsEnPoste(doc).length) return { valide: false, raison: "Le code commun n'est plus accepté : utilise ton code personnel." };
    return { valide: true, exp: info.exp, nom: null };
  }
  const u = doc.utilisateurs.find(x => x.id === info.uid);
  if (!u || !u.enPoste || !u.empreinte) return { valide: false, raison: "Ce code n'est plus actif." };
  // Appareil déconnecté à distance par l'admin (Espace admin > Connexions).
  let etat = null;
  if (info.sid) {
    try { etat = await etatSession(info.sid, { frais, fetchImpl }); } catch { /* panne : la session reste valable */ }
    if (etat && etat.revoquee) return { valide: false, raison: "Cet appareil a été déconnecté par l'admin. Retape ton code." };
  }
  return { valide: true, exp: info.exp, nom: u.nom, uid: u.id, admin: u.admin === true, sid: info.sid || "", etat };
}

// Contrôle des routes /api/* : session signée ET toujours autorisée (utilisateur en
// poste, appareil non déconnecté par l'admin).
export async function sessionActive(req, fetchImpl = fetch) {
  try { return (await identiteSession(req, fetchImpl)).valide; }
  catch { return Boolean(sessionInfo(req)); }
}

// Prénom de la personne connectée (ou null), pour signer côté serveur une action
// (no show, comptage de stock…) sans faire confiance au prénom envoyé par la page.
export async function nomConnecte(req, fetchImpl = fetch) {
  try {
    const id = await identiteSession(req, fetchImpl);
    return id.valide && id.nom ? id.nom : null;
  } catch { return null; }
}
