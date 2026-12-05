// lib/stocksStore.js
// SERVEUR UNIQUEMENT. Lecture / écriture de l'onglet Gestion des stocks dans le stockage
// chiffré de l'espace admin (Firestore admin_prive/stocks, voir lib/adminStore.js).
// Chiffré : même avec les règles Firestore encore ouvertes, personne ne peut modifier
// les données depuis le navigateur sans passer par les routes /api/stocks (comptage,
// réception : tout le personnel) et /api/admin/stocks (le reste : admin seulement).
// Contenu : { articles (lignes de commande), produits, comptages, receptions, majLe }.
import { readDoc, writeDoc } from "./adminStore";
import { listeDepart, normaliser, appliquer, RESIDENCES, StockError } from "./stocks";
import { normaliserStock, appliquerStock, OPS_PERSONNEL, VERSION_STOCK } from "./stocksConso";

const DOC = "stocks";

export function jourParis(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

// Tant que rien n'est enregistré : lignes de l'Excel et articles proposés.
export async function lireStocks(fetchImpl = fetch) {
  const d = await readDoc(DOC, fetchImpl);
  const articles = d && Array.isArray(d.articles) ? d.articles.map(normaliser) : listeDepart();
  return { articles, ...normaliserStock(d, RESIDENCES), majLe: (d && d.majLe) || null };
}

const OPS_ARTICLES = ["ajouter", "modifier", "supprimer"];

export async function modifierStocks(operation, { admin = false } = {}, fetchImpl = fetch) {
  const op = String(operation && operation.op || "");
  if (!admin && !OPS_PERSONNEL.includes(op)) throw new StockError("Réservé à l'admin.", 403);
  const { articles, produits, comptages, receptions } = await lireStocks(fetchImpl);
  const majLe = new Date().toISOString();
  let suivant = { articles, produits, comptages, receptions };
  if (OPS_ARTICLES.includes(op)) suivant.articles = appliquer(articles, operation, majLe);
  else suivant = { articles, ...appliquerStock({ produits, comptages, receptions }, operation, { residences: RESIDENCES, aujourdhui: jourParis(), admin }) };
  await writeDoc(DOC, { ...suivant, majLe, v: VERSION_STOCK }, fetchImpl);
  return { ...suivant, majLe };
}
