// lib/connexionsStore.js
// SERVEUR UNIQUEMENT. Sessions ouvertes, appareils connus et alertes de connexion.
//
// Où : Firestore, SOUS admin_prive (fermé au navigateur par firestore.rules, lu et écrit
// seulement par le serveur avec le compte de service) :
//   admin_prive/connexions/sessions/<sid>   une session ouverte avec un code personnel
//   admin_prive/connexions/appareils/<uid>  appareils déjà utilisés par la personne
//   admin_prive/connexions/alertes/<id>     alertes pour l'admin
// Le contenu (prénom, IP, appareil) est chiffré comme le reste des données admin
// (lib/adminStore.js) ; seuls restent en clair les champs qui servent aux requêtes
// (expiration, révoquée, vue, date).
//
// Rien ici ne doit empêcher quelqu'un de se connecter : une panne Google, une écriture
// ratée, et la connexion se fait quand même (sans surveillance pour cette fois).
import crypto from "crypto";
import { firestoreRest, nomDocument, encrypt, decrypt, isStoreConfigured } from "./adminStore";
import { motifsConnexion, plageEffective, libellePlage, heureParis, decrireAppareil, SEUIL_CODES_REFUSES } from "./connexions";

const BASE = "admin_prive/connexions";
const CACHE_MS = 30000;
const DELAI_MS = 5000;
const MAX_APPAREILS = 20;
const VU_TOUTES_MS = 10 * 60 * 1000;

const cacheEtat = new Map(); // sid -> { etat, at }
export function _resetConnexionsCacheForTests() { cacheEtat.clear(); }

export function ipDe(req) {
  return ((req && req.headers && req.headers["x-forwarded-for"]) || "").toString().split(",")[0].trim()
    || (req && req.socket && req.socket.remoteAddress) || "";
}

export function uaDe(req) {
  return ((req && req.headers && req.headers["user-agent"]) || "").toString().slice(0, 400);
}

// ---------- Cookie « appareil » ----------
// Identifiant tiré au hasard la première fois qu'un navigateur se connecte, gardé
// 400 jours (HttpOnly). Il permet de reconnaître un appareil déjà utilisé.
export const APPAREIL_COOKIE = "fp_appareil";
const APPAREIL_RE = /^[0-9a-f]{24}$/;

export function appareilDuCookie(req) {
  const raw = (req && req.headers && req.headers.cookie) || "";
  for (const p of raw.split(";")) {
    const i = p.indexOf("=");
    if (i > -1 && p.slice(0, i).trim() === APPAREIL_COOKIE) {
      const v = p.slice(i + 1).trim();
      return APPAREIL_RE.test(v) ? v : "";
    }
  }
  return "";
}

export function nouvelAppareilId() { return crypto.randomBytes(12).toString("hex"); }

export function appareilCookieHeader(id) {
  return `${APPAREIL_COOKIE}=${id}; Path=/; Max-Age=${400 * 24 * 3600}; HttpOnly; Secure; SameSite=Lax`;
}

// ---------- Accès Firestore ----------

const ts = d => ({ timestampValue: (d instanceof Date ? d : new Date(d)).toISOString() });

async function lireBrut(chemin, fetchImpl) {
  try { return await firestoreRest(`/${chemin}`, {}, fetchImpl); }
  catch (e) { if (/HTTP 404/.test(e.message)) return null; throw e; }
}

async function requete(collectionId, structuredQuery, fetchImpl) {
  const rows = await firestoreRest(`/${BASE}:runQuery`, { method: "POST", body: { structuredQuery: { from: [{ collectionId }], ...structuredQuery } } }, fetchImpl);
  return (Array.isArray(rows) ? rows : []).map(r => r && r.document).filter(Boolean);
}

function maj(chemin, fields, { masque, creer } = {}) {
  const w = { update: { name: nomDocument(chemin), fields } };
  if (masque) w.updateMask = { fieldPaths: masque };
  if (creer) w.currentDocument = { exists: false };
  return w;
}

async function commit(writes, fetchImpl) {
  if (!writes.length) return;
  await firestoreRest(":commit", { method: "POST", body: { writes } }, fetchImpl);
}

function contenu(doc) {
  const enc = doc && doc.fields && doc.fields.data && doc.fields.data.stringValue;
  if (!enc) return null;
  try { return decrypt(enc); } catch { return null; }
}

const idDe = doc => String(doc.name || "").split("/").pop();
const bool = (doc, k) => Boolean(doc && doc.fields && doc.fields[k] && doc.fields[k].booleanValue);
const date = (doc, k) => (doc && doc.fields && doc.fields[k] && doc.fields[k].timestampValue) || null;

function avecDelai(p) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("délai dépassé")), DELAI_MS))]);
}

// ---------- Connexion réussie ----------

// Enregistre la session, met à jour les appareils connus de la personne et crée
// l'alerte si besoin. Ne lève jamais d'erreur. Renvoie { motifs } (ou null si rien n'a pu
// être écrit).
export async function enregistrerConnexion(req, { utilisateur, sid, exp, appareilId, maintenant = new Date(), fetchImpl = fetch }) {
  try {
    if (!isStoreConfigured() || !utilisateur || !sid) return null;
    return await avecDelai((async () => {
      const ip = ipDe(req);
      const ua = uaDe(req);
      const app = decrireAppareil(ua);
      const iso = maintenant.toISOString();
      const cheminApp = `${BASE}/appareils/${utilisateur.id}`;
      const docApp = await lireBrut(cheminApp, fetchImpl);
      const liste = ((contenu(docApp) || {}).liste || []).filter(a => a && a.id);
      const connu = liste.find(a => a.id === appareilId) || null;
      const plage = plageEffective(utilisateur);
      const motifs = motifsConnexion({ plage, date: maintenant, appareilConnu: Boolean(connu), premier: liste.length === 0 });

      const suivante = connu
        ? liste.map(a => (a.id === appareilId ? { ...a, libelle: app.libelle, type: app.type, ip, derniere: iso, n: (a.n || 0) + 1 } : a))
        : [...liste, { id: appareilId, libelle: app.libelle, type: app.type, ip, premiere: iso, derniere: iso, n: 1 }];
      suivante.sort((a, b) => String(b.derniere).localeCompare(String(a.derniere)));

      const writes = [
        maj(`${BASE}/sessions/${sid}`, {
          data: { stringValue: encrypt({ uid: utilisateur.id, nom: utilisateur.nom, admin: utilisateur.admin === true, debut: iso, ip, appareil: app.libelle, type: app.type, ua, appareilId, nouvelAppareil: !connu }) },
          exp: ts(exp * 1000), revoquee: { booleanValue: false }, vuLe: ts(maintenant), debut: ts(maintenant),
        }, { creer: true }),
        maj(cheminApp, { data: { stringValue: encrypt({ liste: suivante.slice(0, MAX_APPAREILS) }) }, majLe: ts(maintenant) }),
      ];
      if (motifs.length) {
        writes.push(nouvelleAlerte({
          motifs, uid: utilisateur.id, nom: utilisateur.nom, ip, appareil: app.libelle, type: app.type,
          heure: heureParis(maintenant), plage: libellePlage(plage), sid,
        }, maintenant));
      }
      await commit(writes, fetchImpl);
      nettoyer(maintenant, fetchImpl).catch(() => {});
      return { motifs };
    })());
  } catch (e) {
    console.error(`[connexions] connexion non enregistrée : ${e.message}`);
    return null;
  }
}

function nouvelleAlerte(info, maintenant) {
  const id = `${maintenant.getTime()}-${crypto.randomBytes(3).toString("hex")}`;
  return maj(`${BASE}/alertes/${id}`, { data: { stringValue: encrypt({ ...info, le: maintenant.toISOString() }) }, ts: ts(maintenant), vue: { booleanValue: false } }, { creer: true });
}

// Codes faux en série depuis la même adresse : une alerte (pas une par essai).
export async function alerterCodesRefuses(req, n, { maintenant = new Date(), fetchImpl = fetch } = {}) {
  try {
    if (!isStoreConfigured() || n !== SEUIL_CODES_REFUSES) return false;
    const app = decrireAppareil(uaDe(req));
    await avecDelai(commit([nouvelleAlerte({ motifs: ["codes-refuses"], nom: "", uid: null, ip: ipDe(req), appareil: app.libelle, type: app.type, heure: heureParis(maintenant), essais: n }, maintenant)], fetchImpl));
    return true;
  } catch (e) {
    console.error(`[connexions] alerte non écrite : ${e.message}`);
    return false;
  }
}

// Sessions expirées depuis plus d'un jour : supprimées (20 au plus par passage).
async function nettoyer(maintenant, fetchImpl) {
  const vieilles = await requete("sessions", {
    where: { fieldFilter: { field: { fieldPath: "exp" }, op: "LESS_THAN", value: ts(maintenant.getTime() - 24 * 3600 * 1000) } },
    limit: 20,
  }, fetchImpl);
  await commit(vieilles.map(d => ({ delete: d.name })), fetchImpl);
}

// ---------- Vérification d'une session ----------

// { revoquee, vuLe } ou null (session inconnue : ouverte avant cette fonction, ou
// écriture ratée à la connexion ; elle reste alors valable jusqu'à ses 5 h).
// Cache de 30 s par instance ; frais = true pour relire Firestore.
export async function etatSession(sid, { frais = false, fetchImpl = fetch } = {}) {
  if (!sid || !isStoreConfigured()) return null;
  const c = cacheEtat.get(sid);
  if (!frais && c && Date.now() - c.at < CACHE_MS) return c.etat;
  const doc = await lireBrut(`${BASE}/sessions/${sid}`, fetchImpl);
  const etat = doc ? { revoquee: bool(doc, "revoquee"), vuLe: date(doc, "vuLe") } : null;
  cacheEtat.set(sid, { etat, at: Date.now() });
  if (cacheEtat.size > 500) cacheEtat.delete(cacheEtat.keys().next().value);
  return etat;
}

// Dernière activité de l'appareil (au plus une écriture toutes les 10 min).
export async function noterActivite(sid, etat, { maintenant = new Date(), fetchImpl = fetch } = {}) {
  try {
    if (!sid || !etat || etat.revoquee) return;
    if (etat.vuLe && maintenant.getTime() - Date.parse(etat.vuLe) < VU_TOUTES_MS) return;
    await avecDelai(commit([maj(`${BASE}/sessions/${sid}`, { vuLe: ts(maintenant) }, { masque: ["vuLe"] })], fetchImpl));
    const c = cacheEtat.get(sid);
    if (c && c.etat) c.etat = { ...c.etat, vuLe: maintenant.toISOString() };
  } catch { /* simple information */ }
}

// ---------- Espace admin ----------

export async function sessionsOuvertes({ maintenant = new Date(), fetchImpl = fetch } = {}) {
  const docs = await requete("sessions", {
    where: { fieldFilter: { field: { fieldPath: "exp" }, op: "GREATER_THAN", value: ts(maintenant) } },
    limit: 300,
  }, fetchImpl);
  return docs.map(d => {
    const c = contenu(d);
    if (!c) return null;
    const { ua, ...reste } = c;
    return { sid: idDe(d), ...reste, exp: date(d, "exp"), vuLe: date(d, "vuLe"), revoquee: bool(d, "revoquee") };
  }).filter(s => s && !s.revoquee).sort((a, b) => String(b.debut).localeCompare(String(a.debut)));
}

export async function deconnecterSession(sid, { maintenant = new Date(), fetchImpl = fetch } = {}) {
  if (!/^[0-9a-f]{16}$/.test(String(sid || ""))) throw Object.assign(new Error("Session inconnue."), { status: 400 });
  const doc = await lireBrut(`${BASE}/sessions/${sid}`, fetchImpl);
  if (!doc) throw Object.assign(new Error("Session introuvable (déjà terminée ?)."), { status: 404 });
  await commit([maj(`${BASE}/sessions/${sid}`, { revoquee: { booleanValue: true }, revoqueeLe: ts(maintenant) }, { masque: ["revoquee", "revoqueeLe"] })], fetchImpl);
  cacheEtat.set(sid, { etat: { revoquee: true, vuLe: date(doc, "vuLe") }, at: Date.now() });
  return contenu(doc) || {};
}

export async function appareilsConnus(uids, { fetchImpl = fetch } = {}) {
  const out = {};
  await Promise.all(uids.map(async uid => {
    try { out[uid] = ((contenu(await lireBrut(`${BASE}/appareils/${uid}`, fetchImpl)) || {}).liste || []); }
    catch { out[uid] = []; }
  }));
  return out;
}

// Retire un appareil de la liste « connus » d'une personne : sa prochaine connexion
// depuis cet appareil redonnera l'alerte « nouvel appareil ».
export async function oublierAppareil(uid, appareilId, { fetchImpl = fetch } = {}) {
  if (!/^[a-z0-9]{6,32}$/.test(uid)) throw Object.assign(new Error("Personne inconnue."), { status: 400 });
  const chemin = `${BASE}/appareils/${uid}`;
  const liste = ((contenu(await lireBrut(chemin, fetchImpl)) || {}).liste || []);
  const suivante = liste.filter(a => a.id !== appareilId);
  if (suivante.length === liste.length) throw Object.assign(new Error("Appareil introuvable."), { status: 404 });
  await commit([maj(chemin, { data: { stringValue: encrypt({ liste: suivante }) }, majLe: ts(new Date()) })], fetchImpl);
  return liste.find(a => a.id === appareilId);
}

export async function listerAlertes({ limite = 100, fetchImpl = fetch } = {}) {
  const docs = await requete("alertes", { orderBy: [{ field: { fieldPath: "ts" }, direction: "DESCENDING" }], limit: limite }, fetchImpl);
  return docs.map(d => {
    const c = contenu(d);
    return c ? { id: idDe(d), ...c, vue: bool(d, "vue") } : null;
  }).filter(Boolean);
}

async function nonVues(fetchImpl) {
  return requete("alertes", {
    where: { fieldFilter: { field: { fieldPath: "vue" }, op: "EQUAL", value: { booleanValue: false } } },
    select: { fields: [{ fieldPath: "vue" }] },
    limit: 200,
  }, fetchImpl);
}

export async function compterAlertesNonVues({ fetchImpl = fetch } = {}) {
  if (!isStoreConfigured()) return 0;
  return (await nonVues(fetchImpl)).length;
}

const ALERTE_RE = /^\d{10,15}-[0-9a-f]{6}$/;

// ids : liste d'identifiants, ou "tout".
export async function marquerAlertesVues(ids, { fetchImpl = fetch } = {}) {
  const liste = ids === "tout"
    ? (await nonVues(fetchImpl)).map(idDe)
    : (Array.isArray(ids) ? ids : []).filter(i => ALERTE_RE.test(String(i))).slice(0, 200);
  await commit(liste.map(id => maj(`${BASE}/alertes/${id}`, { vue: { booleanValue: true } }, { masque: ["vue"] })), fetchImpl);
  return liste.length;
}
