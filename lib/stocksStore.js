// lib/stocksStore.js
// SERVEUR UNIQUEMENT. Lecture / écriture de la liste des stocks dans le stockage
// chiffré de l'espace admin (Firestore admin_prive/stocks, voir lib/adminStore.js).
// Chiffré : même avec les règles Firestore encore ouvertes, personne ne peut
// modifier la liste depuis le navigateur sans passer par /api/admin/stocks.
// Contenu : { articles (à commander), suivis (consommables analysés), majLe }.
import { readDoc, writeDoc } from "./adminStore";
import { listeDepart, normaliser, appliquer, RESIDENCES, StockError } from "./stocks";
import { normaliserSuivi, appliquerSuivi, SUIVIS_DEPART } from "./stocksConso";

const DOC = "stocks";

// Tant que l'admin n'a rien enregistré, données de départ (Excel + suivis proposés).
export async function lireStocks(fetchImpl = fetch) {
  const d = await readDoc(DOC, fetchImpl);
  const articles = d && Array.isArray(d.articles) ? d.articles.map(normaliser) : listeDepart();
  const suivis = (d && Array.isArray(d.suivis) ? d.suivis : SUIVIS_DEPART).map(s => normaliserSuivi(s, RESIDENCES));
  return { articles, suivis, majLe: (d && d.majLe) || null };
}

export async function modifierStocks(operation, fetchImpl = fetch) {
  const actuel = await lireStocks(fetchImpl);
  const majLe = new Date().toISOString();
  let { articles, suivis } = actuel;
  if (/^(suivi|point)_/.test(String(operation.op || ""))) suivis = appliquerSuivi(suivis, operation, RESIDENCES, StockError);
  else articles = appliquer(articles, operation, majLe);
  await writeDoc(DOC, { articles, suivis, majLe }, fetchImpl);
  return { articles, suivis, majLe };
}
