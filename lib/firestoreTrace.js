// lib/firestoreTrace.js
// NAVIGATEUR. Remplace « firebase/firestore » dans toutes les pages : mêmes fonctions,
// mais chaque écriture (setDoc, addDoc, updateDoc, deleteDoc, writeBatch) est aussi
// notée au journal d'activité « qui a fait quoi » (Espace admin > Journal).
//
// La page n'envoie QUE l'action (quelle donnée, quels champs, valeur avant / après) à
// /api/journal ; c'est le serveur qui ajoute QUI l'a faite, d'après le code saisi au
// verrou d'entrée. L'écriture elle-même se fait comme avant : si le journal est
// injoignable, l'action n'est pas bloquée, elle est gardée et renvoyée plus tard.
//
// Règle pour tout nouveau code : importer Firestore depuis ce fichier, jamais
// directement depuis « firebase/firestore », sinon l'action échappe au journal.
import * as fs from "firebase/firestore";
import { changementsEntre } from "./journal";
import { getCurrentStaff } from "./staff";

export * from "firebase/firestore";

const ATTENTE_KEY = "journal_en_attente";
const DELAI_ENVOI_MS = 4000;
const MAX_ATTENTE = 200;
const DELAI_LECTURE_MS = 2500;

// ---------- Mise en forme des valeurs Firestore ----------

function ser(v, prof = 0) {
  if (v === undefined || v === null) return v;
  if (typeof v !== "object") return typeof v === "function" ? undefined : v;
  if (prof > 6) return "(…)";
  if (v instanceof Date) return v.toISOString();
  if (typeof v.toDate === "function" && typeof v.seconds === "number") { try { return v.toDate().toISOString(); } catch { return String(v); } }
  if (typeof v._methodName === "string") return `(${v._methodName.replace(/^FieldValue\./, "")})`;
  if (typeof v.path === "string" && v.firestore) return `(réf. ${v.path})`;
  if (typeof v.toBase64 === "function") return "(données binaires)";
  if (typeof v.latitude === "number" && typeof v.longitude === "number") return `${v.latitude},${v.longitude}`;
  if (Array.isArray(v)) return v.map(x => ser(x, prof + 1));
  const out = {};
  for (const k of Object.keys(v)) out[k] = ser(v[k], prof + 1);
  return out;
}

// updateDoc(ref, { a: 1 }) ou updateDoc(ref, "a", 1, "b", 2)
function donneesUpdate(args) {
  if (args.length === 1 && args[0] && typeof args[0] === "object") return args[0];
  const o = {};
  for (let i = 0; i + 1 < args.length; i += 2) o[String(args[i])] = args[i + 1];
  return o;
}

function pageCourante() {
  return typeof window === "undefined" ? "" : window.location.pathname;
}

// Valeur actuelle du document (null s'il n'existe pas, undefined si illisible à temps).
async function lireAvant(ref) {
  try {
    const snap = await Promise.race([
      fs.getDoc(ref),
      new Promise(r => setTimeout(() => r(undefined), DELAI_LECTURE_MS)),
    ]);
    if (snap === undefined) return undefined;
    return snap.exists() ? snap.data() : null;
  } catch { return undefined; }
}

// ---------- File d'envoi ----------

let file = [];
let minuteur = null;

function lireAttente() {
  try { return JSON.parse(window.localStorage.getItem(ATTENTE_KEY) || "[]"); } catch { return []; }
}
function garderAttente(liste) {
  try { window.localStorage.setItem(ATTENTE_KEY, JSON.stringify(liste.slice(-MAX_ATTENTE))); } catch { /* stockage plein */ }
}

function noter(type, chemin, avant, apres, partiel) {
  if (typeof window === "undefined" || !chemin) return;
  const entree = {
    type, chemin, page: pageCourante(), heure: Date.now(),
    // Prénom au moment de l'action (simple déclaration : le serveur prend l'auteur dans la session).
    nom: getCurrentStaff() || "",
    changements: changementsEntre(ser(avant), ser(apres), { partiel }),
  };
  // Saisie continue (notes de l'équipe…) : une seule entrée par document tant qu'elle n'est pas partie.
  const prec = file.find(e => e.chemin === chemin && e.type === "modification" && type === "modification" && e.nom === entree.nom);
  if (prec) {
    const debut = new Map(prec.changements.map(c => [c.champ, c.avant]));
    prec.changements = entree.changements.map(c => (debut.has(c.champ) ? { ...c, avant: debut.get(c.champ) } : c));
    prec.heure = entree.heure;
  } else {
    file.push(entree);
  }
  if (!minuteur) minuteur = setTimeout(() => envoyer(false), DELAI_ENVOI_MS);
}

async function envoyer(enPartant) {
  if (minuteur) { clearTimeout(minuteur); minuteur = null; }
  const lot = [...lireAttente(), ...file];
  file = [];
  if (!lot.length) return;
  garderAttente([]);
  for (let i = 0; i < lot.length; i += 30) {
    const morceau = lot.slice(i, i + 30);
    let ok = false;
    try {
      const r = await fetch("/api/journal", {
        method: "POST", keepalive: enPartant, credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        // envoi : même horloge que « heure » de chaque entrée ; le serveur en déduit l'heure
        // réelle de l'action, et repère une action faite avant la session en cours.
        body: JSON.stringify({ entrees: morceau, declare: getCurrentStaff() || "", envoi: Date.now() }),
      });
      ok = r.ok;
    } catch { ok = false; }
    if (!ok) { garderAttente([...lireAttente(), ...lot.slice(i)]); return; }
  }
}

// Envoi immédiat de tout ce qui attend, AVANT « Se déconnecter » (components/Gate.js) :
// sinon une action faite juste avant partirait avec la session de la personne suivante.
// Exposé sur window pour que le verrou d'entrée n'importe pas Firestore dans toutes les pages.
export function viderJournal() {
  return envoyer(false);
}

if (typeof window !== "undefined") {
  window.__viderJournal = viderJournal;
  const partir = () => { if (file.length) envoyer(true); };
  window.addEventListener("pagehide", partir);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") partir(); });
  // Reste d'une visite précédente (réseau coupé) : renvoyé au prochain chargement.
  setTimeout(() => { if (lireAttente().length) envoyer(false); }, 5000);
}

// ---------- Écritures journalisées ----------

export async function setDoc(ref, data, options) {
  const avant = await lireAvant(ref);
  const r = await fs.setDoc(ref, data, options);
  const fusion = Boolean(options && (options.merge || options.mergeFields));
  noter(avant ? "modification" : "ajout", ref && ref.path, avant, data, fusion);
  return r;
}

export async function addDoc(coll, data) {
  const ref = await fs.addDoc(coll, data);
  noter("ajout", ref && ref.path, null, data, false);
  return ref;
}

export async function updateDoc(ref, ...args) {
  const avant = await lireAvant(ref);
  const r = await fs.updateDoc(ref, ...args);
  noter("modification", ref && ref.path, avant, donneesUpdate(args), true);
  return r;
}

export async function deleteDoc(ref) {
  const avant = await lireAvant(ref);
  const r = await fs.deleteDoc(ref);
  noter("suppression", ref && ref.path, avant, null, false);
  return r;
}

export function writeBatch(db) {
  const lot = fs.writeBatch(db);
  const ops = [];
  const enveloppe = {
    set(ref, data, options) { ops.push({ ref, data, partiel: Boolean(options && (options.merge || options.mergeFields)), genre: "set" }); lot.set(ref, data, options); return enveloppe; },
    update(ref, ...args) { ops.push({ ref, data: donneesUpdate(args), partiel: true, genre: "update" }); lot.update(ref, ...args); return enveloppe; },
    delete(ref) { ops.push({ ref, data: null, partiel: false, genre: "delete" }); lot.delete(ref); return enveloppe; },
    async commit() {
      const avants = await Promise.all(ops.slice(0, 100).map(o => lireAvant(o.ref)));
      const r = await lot.commit();
      ops.forEach((o, i) => {
        const avant = avants[i];
        const type = o.genre === "delete" ? "suppression" : (o.genre === "set" && !avant ? "ajout" : "modification");
        noter(type, o.ref && o.ref.path, avant, o.data, o.partiel);
      });
      return r;
    },
  };
  return enveloppe;
}
