// lib/stocksStore.js
// SERVEUR UNIQUEMENT. Lecture / écriture de la liste des stocks dans le stockage
// chiffré de l'espace admin (Firestore admin_prive/stocks, voir lib/adminStore.js).
// Chiffré : même avec les règles Firestore encore ouvertes, personne ne peut
// modifier la liste depuis le navigateur sans passer par /api/admin/stocks.
import { readDoc, writeDoc } from "./adminStore";
import { listeDepart, normaliser, appliquer } from "./stocks";

const DOC = "stocks";

// Tant que l'admin n'a rien enregistré, la liste = données de départ (Excel).
export async function lireStocks(fetchImpl = fetch) {
  const d = await readDoc(DOC, fetchImpl);
  if (!d || !Array.isArray(d.articles)) return { articles: listeDepart(), majLe: null };
  return { articles: d.articles.map(normaliser), majLe: d.majLe || null };
}

export async function modifierStocks(operation, fetchImpl = fetch) {
  const { articles } = await lireStocks(fetchImpl);
  const majLe = new Date().toISOString();
  const suivants = appliquer(articles, operation, majLe);
  await writeDoc(DOC, { articles: suivants, majLe }, fetchImpl);
  return { articles: suivants, majLe };
}
