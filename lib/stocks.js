// lib/stocks.js
// Onglet « Gestion des stocks » : consommables et petit équipement à commander
// par résidence (le linge Elis a son propre onglet, Commande linge).
// Code commun au navigateur et au serveur : aucune dépendance.
//
// Toute la liste tient dans un seul document chiffré de l'espace admin
// (admin_prive/stocks, voir lib/adminStore.js) : lecture pour tout le personnel
// via /api/stocks, écriture uniquement par l'admin via /api/admin/stocks.
import { STOCKS_DEPART } from "./stocksDepart";

export const RESIDENCES = ["Belleville", "Lantiez", "Villiers"];
export const RESIDENCE_LIBELLE = { Belleville: "Résidence Le Belleville", Lantiez: "Lantiez (LeftLOFT)", Villiers: "Villiers" };

// Ordre = cycle de vie d'un article.
export const STATUTS = [
  { id: "a_commander", libelle: "À commander" },
  { id: "commande", libelle: "Commandé" },
  { id: "recu", libelle: "Reçu" },
  { id: "archive", libelle: "Ancienne liste" },
];
export const STATUT_LIBELLE = Object.fromEntries(STATUTS.map(s => [s.id, s.libelle]));
export const STATUTS_EN_COURS = ["a_commander", "commande"];

const CHAMPS_TEXTE = { article: 120, description: 200, quantite: 80, dateCommande: 20, dateLivraison: 20, note: 200 };
export const MAX_ARTICLES = 2000;

function texte(v, max) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
}

// Ramène un article (saisi ou lu) à sa forme complète et sûre.
export function normaliser(a) {
  const src = a && typeof a === "object" ? a : {};
  const out = {
    id: /^[a-z0-9_-]{1,40}$/i.test(String(src.id || "")) ? String(src.id) : "",
    residence: RESIDENCES.includes(src.residence) ? src.residence : "Belleville",
    statut: STATUT_LIBELLE[src.statut] ? src.statut : "a_commander",
  };
  for (const [k, max] of Object.entries(CHAMPS_TEXTE)) out[k] = texte(src[k], max);
  if (src.majLe) out.majLe = texte(src.majLe, 40);
  return out;
}

export function listeDepart() {
  return STOCKS_DEPART.map(normaliser);
}

function nouvelId(liste) {
  const pris = new Set(liste.map(a => a.id));
  let id;
  do { id = "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); } while (pris.has(id));
  return id;
}

export class StockError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Applique une opération de l'admin à la liste. Renvoie une NOUVELLE liste.
//   { op: "ajouter", article }            -> ajoute (id créé ici)
//   { op: "modifier", id, article }       -> remplace les champs donnés
//   { op: "supprimer", id }               -> retire l'article
export function appliquer(liste, operation, nowIso = new Date().toISOString()) {
  const op = operation && operation.op;
  if (op === "ajouter") {
    const a = normaliser({ ...(operation.article || {}), id: "" });
    if (!a.article) throw new StockError("Indique le nom de l'article.");
    if (liste.length >= MAX_ARTICLES) throw new StockError("Liste pleine : supprime d'anciens articles.");
    return [...liste, { ...a, id: nouvelId(liste), majLe: nowIso }];
  }
  if (op === "modifier" || op === "supprimer") {
    const i = liste.findIndex(a => a.id === operation.id);
    if (i < 0) throw new StockError("Article introuvable (déjà supprimé ?).", 409);
    if (op === "supprimer") return liste.filter((_, j) => j !== i);
    const champs = operation.article || {};
    const a = normaliser({ ...liste[i], ...champs, id: liste[i].id, majLe: nowIso });
    if (!a.article) throw new StockError("Indique le nom de l'article.");
    const copie = [...liste];
    copie[i] = a;
    return copie;
  }
  throw new StockError("Opération inconnue.");
}

// « 2026-12-09 » -> « 09/12/2026 » ; un texte libre (« 10 fev ») reste tel quel.
export function dateFr(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (v || "");
}

// Valeur utilisable par <input type="date"> (vide si la date est un texte libre).
export function dateIso(v) {
  return /^\d{4}-\d{2}-\d{2}$/.test(v || "") ? v : "";
}
