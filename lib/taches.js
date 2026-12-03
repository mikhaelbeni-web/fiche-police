// lib/taches.js
// SERVEUR UNIQUEMENT. Tâches créées par l'équipe dans Hostaway (maintenance, réparations…),
// pour que mikhael puisse en transformer une en intervention de Polo à la date qu'il choisit.
//
// Utilisé par Claude (projet « AGENT IA PERSO ET PRO ») via GET /api/taches, avec la même
// clé partagée que /api/disponibilites (DISPO_CLE, en-tête Authorization: Bearer …). Sans la
// bonne clé, la route répond 404. Lecture seule stricte : seuls des GET partent vers Hostaway.
// Rien n'est écrit dans Hostaway ; aucun champ de réservation (voyageur, montant) ne sort.
//
// Le format exact d'une tâche Hostaway n'a pas été vérifié avec de vraies données :
// le mapping lit plusieurs noms possibles par champ, et ?champs=1 renvoie la liste des noms
// de champs présents (sans les valeurs) pour l'ajuster.

import { resolveApartments } from "./apartments";
import { getAccessToken } from "./hostaway";

export const PAGE = 200;
export const PAGES_MAX = 5;

const STATUTS_EXCLUS = new Set(["cancelled", "canceled", "deleted"]);
const STATUTS_FAITS = new Set(["completed", "done", "finished"]);

async function hostawayGet(path, token, fetchImpl) {
  const r = await fetchImpl("https://api.hostaway.com" + path, {
    method: "GET",
    headers: { Authorization: "Bearer " + token, "Cache-control": "no-cache" },
  });
  if (!r.ok) {
    const err = new Error(`Hostaway HTTP ${r.status}`);
    err.status = r.status;
    throw err;
  }
  const data = await r.json();
  return Array.isArray(data.result) ? data.result : [];
}

const jour = (v) => (typeof v === "string" ? v.slice(0, 10) : "");
const texte = (v, max) => (v == null ? "" : String(v).replace(/\s+/g, " ").trim().slice(0, max));

function categorie(t) {
  if (t.categoriesMap && typeof t.categoriesMap === "object") {
    const noms = Object.values(t.categoriesMap).map(c => (c && (c.name || c.title)) || c).filter(x => typeof x === "string");
    if (noms.length) return noms.join(", ");
  }
  return texte(t.category || t.categoryName || t.taskTypeName || t.type, 80);
}

// Une tâche brute Hostaway -> ligne affichable. null si annulée ou supprimée.
export function versLigne(t) {
  if (!t || t.isDeleted || t.isArchived) return null;
  const statut = String(t.status || "").trim();
  if (STATUTS_EXCLUS.has(statut.toLowerCase())) return null;
  const lid = String(t.listingMapId ?? t.listingId ?? "");
  const info = lid ? resolveApartments({ reservationUnit: null, listingMapId: lid, listingName: t.listingName }, lid)[0] : null;
  const titre = texte(t.title || t.taskTypeName || t.description, 160) || "Tâche sans titre";
  const desc = texte(t.description, 600);
  return {
    id: String(t.id ?? ""),
    listingId: lid,
    residence: info?.residence || "",
    appartement: info?.appartement || texte(t.listingName, 80) || (lid ? `logement ${lid}` : "sans logement"),
    titre,
    description: desc && desc !== titre ? desc : "",
    categorie: categorie(t),
    statut,
    faite: STATUTS_FAITS.has(statut.toLowerCase()) || Boolean(t.completedAt || t.completedOn),
    auto: Boolean(t.autoTaskId),
    priorite: texte(t.priority, 20),
    creeLe: jour(t.insertedOn || t.createdAt || t.createdOn || t.created),
    debutPossible: jour(t.canStartFrom || t.startDate),
    finPrevue: jour(t.shouldEndBy || t.dueDate || t.endDate),
    termineeLe: jour(t.completedAt || t.completedOn),
  };
}

// Lit toutes les tâches (pagination limitée), les met à plat, les plus récentes d'abord.
export async function taches({ fetchImpl = fetch, champs = false } = {}) {
  const token = await getAccessToken(process.env.HOSTAWAY_ACCOUNT_ID, process.env.HOSTAWAY_API_KEY);
  const brutes = [];
  for (let p = 0; p < PAGES_MAX; p++) {
    const page = await hostawayGet(`/v1/tasks?limit=${PAGE}&offset=${p * PAGE}`, token, fetchImpl);
    brutes.push(...page);
    if (page.length < PAGE) break;
  }
  if (champs) {
    const noms = new Set();
    brutes.forEach(t => t && typeof t === "object" && Object.keys(t).forEach(k => noms.add(k)));
    return { total: brutes.length, champs: [...noms].sort() };
  }
  const lignes = brutes.map(versLigne).filter(Boolean);
  const cle = (l) => l.creeLe || l.debutPossible || l.finPrevue || "";
  lignes.sort((a, b) => cle(b).localeCompare(cle(a)) || b.id.localeCompare(a.id));
  return { total: lignes.length, taches: lignes };
}
