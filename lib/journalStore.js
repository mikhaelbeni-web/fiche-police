// lib/journalStore.js
// SERVEUR UNIQUEMENT. Journal d'activité « qui a fait quoi ».
//
// Où : Firestore, collection « journal_activite », une entrée par document, écrite par le
// serveur avec le compte de service. Le contenu (qui, quoi, avant/après, adresse IP)
// est chiffré comme le reste des données admin (lib/adminStore.js) : depuis le
// navigateur, une entrée est illisible.
//
// Qui : TOUJOURS déterminé ici, à partir du cookie de session (code personnel saisi
// au verrou d'entrée), jamais à partir de ce qu'envoie la page. Avec l'ancien code
// commun, l'auteur est « Code commun » (et le prénom choisi dans la page est noté
// à part, comme simple déclaration).
//
// Intégrité : chaque jour a un compteur (journal_compteurs/<jour>) incrémenté par
// Firestore lui-même ; chaque entrée porte son numéro et une signature HMAC (clé dérivée
// de SESSION_SECRET). À la lecture : numéro manquant = entrée supprimée (ou écriture
// interrompue), signature fausse = entrée modifiée ou fabriquée.
import crypto from "crypto";
import { firestoreRest, nomDocument, encrypt, decrypt, isStoreConfigured } from "./adminStore";
import { identiteSession } from "./utilisateursStore";
import { isAdminRequest } from "./adminAuth";
import { sessionInfo } from "./hostaway";

const COLL = "journal_activite";
const COMPTEURS = "journal_compteurs";
const MAX_PAR_APPEL = 30;
const DELAI_MS = 5000;

export function jourParis(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function cleSignature() {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET absent.");
  return crypto.createHmac("sha256", secret).update("fp_journal:v1").digest();
}

function signer(jour, n, data) {
  return crypto.createHmac("sha256", cleSignature()).update(`${jour}|${n}|${data}`).digest("hex");
}

function ipDe(req) {
  return ((req && req.headers && req.headers["x-forwarded-for"]) || "").toString().split(",")[0].trim()
    || (req && req.socket && req.socket.remoteAddress) || "";
}

function appareilDe(req) {
  const ua = ((req && req.headers && req.headers["user-agent"]) || "").toString();
  const os = /iPhone|iPad/.test(ua) ? "iPhone/iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  const nav = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return [nav, os].filter(Boolean).join(" · ") || ua.slice(0, 60);
}

// Auteur d'une requête, d'après sa session (jamais d'après le corps de la requête).
// Session ouverte avec un code personnel mais liste des utilisateurs illisible à cet
// instant : l'identifiant suffit, le Journal affiche le prénom actuel de la personne.
export async function auteurDe(req, { nom } = {}) {
  let id = { valide: false };
  if (nom === undefined) { try { id = await identiteSession(req); } catch { /* hors ligne */ } }
  let uid = id.uid || null;
  if (!uid && nom === undefined) { const info = sessionInfo(req); uid = (info && info.uid) || null; }
  const qui = nom !== undefined ? (nom || "Code commun")
    : (id.nom || (uid ? "Utilisateur (nom non lu)" : id.valide ? "Code commun" : "Session inconnue"));
  return { qui, uid, admin: isAdminRequest(req), ip: ipDe(req), appareil: appareilDe(req) };
}

// Ajoute des entrées (déjà complètes : auteur + action). Renvoie les numéros attribués.
export async function ajouterAuJournal(entrees, fetchImpl = fetch, maintenant = new Date()) {
  const liste = (entrees || []).slice(0, MAX_PAR_APPEL);
  if (!liste.length) return [];
  const jour = jourParis(maintenant);
  const ts = maintenant.toISOString();
  const k = liste.length;
  // 1) Réserver k numéros : incrément atomique fait par Firestore.
  const c = await firestoreRest(":commit", { method: "POST", body: { writes: [{
    update: { name: nomDocument(`${COMPTEURS}/${jour}`), fields: { majLe: { timestampValue: ts } } },
    updateMask: { fieldPaths: ["majLe"] },
    updateTransforms: [{ fieldPath: "n", increment: { integerValue: String(k) } }],
  }] } }, fetchImpl);
  const fin = Number(c && c.writeResults && c.writeResults[0] && c.writeResults[0].transformResults && c.writeResults[0].transformResults[0] && c.writeResults[0].transformResults[0].integerValue);
  if (!Number.isInteger(fin) || fin < k) throw new Error("Compteur du journal illisible.");
  const debut = fin - k + 1;
  // 2) Écrire les entrées (jamais par-dessus une entrée existante).
  const writes = liste.map((e, i) => {
    const n = debut + i;
    const data = encrypt({ ...e, ts });
    return {
      update: { name: nomDocument(`${COLL}/${jour}-${String(n).padStart(6, "0")}`), fields: {
        jour: { stringValue: jour }, n: { integerValue: String(n) }, ts: { timestampValue: ts },
        data: { stringValue: data }, sig: { stringValue: signer(jour, n, data) },
      } },
      currentDocument: { exists: false },
    };
  });
  await firestoreRest(":commit", { method: "POST", body: { writes } }, fetchImpl);
  return liste.map((_, i) => debut + i);
}

// Journalise depuis une route : n'échoue JAMAIS (l'action elle-même a déjà eu lieu),
// et n'attend pas plus de 5 s.
export async function journaliser(req, actions, { nom, fetchImpl = fetch } = {}) {
  try {
    if (!isStoreConfigured()) return false;
    const auteur = await auteurDe(req, { nom });
    const liste = (Array.isArray(actions) ? actions : [actions]).filter(Boolean).map(a => ({ ...auteur, ...a }));
    await Promise.race([
      ajouterAuJournal(liste, fetchImpl),
      new Promise((_, rej) => setTimeout(() => rej(new Error("délai dépassé")), DELAI_MS)),
    ]);
    return true;
  } catch (e) {
    console.error(`[journal] entrée non écrite : ${e.message}`);
    return false;
  }
}

// Lecture d'une journée, avec contrôle d'intégrité.
export async function lireJournal(jour, fetchImpl = fetch) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(jour)) throw Object.assign(new Error("Date invalide."), { status: 400 });
  const rows = await firestoreRest(":runQuery", { method: "POST", body: { structuredQuery: {
    from: [{ collectionId: COLL }],
    where: { fieldFilter: { field: { fieldPath: "jour" }, op: "EQUAL", value: { stringValue: jour } } },
    limit: 10000,
  } } }, fetchImpl);
  let max = 0;
  try {
    const cpt = await firestoreRest(`/${COMPTEURS}/${jour}`, {}, fetchImpl);
    max = Number(cpt && cpt.fields && cpt.fields.n && cpt.fields.n.integerValue) || 0;
  } catch { /* pas de compteur : aucune entrée ce jour-là */ }
  const entrees = [];
  const falsifiees = [];
  const vus = new Set();
  for (const r of Array.isArray(rows) ? rows : []) {
    const f = r && r.document && r.document.fields;
    if (!f) continue;
    const n = Number(f.n && f.n.integerValue);
    const data = (f.data && f.data.stringValue) || "";
    const sig = (f.sig && f.sig.stringValue) || "";
    const attendu = signer(jour, n, data);
    const ok = sig.length === attendu.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(attendu));
    let contenu = null;
    if (ok) { try { contenu = decrypt(data); } catch { contenu = null; } }
    if (Number.isInteger(n)) vus.add(n); // présente : pas « manquante », même si invalide
    if (!ok || !contenu) { falsifiees.push(n || r.document.name.split("/").pop()); continue; }
    entrees.push({ n, ...contenu });
  }
  entrees.sort((a, b) => a.n - b.n);
  const manquants = [];
  for (let i = 1; i <= max; i++) if (!vus.has(i)) manquants.push(i);
  return { jour, entrees, manquants, falsifiees, total: max };
}
