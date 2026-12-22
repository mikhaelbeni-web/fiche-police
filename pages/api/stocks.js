// pages/api/stocks.js
// Onglet Gestion des stocks.
//   GET  : lecture, tout le personnel (code d'accès).
//   POST : saisie de l'état des stocks (comptage) ou d'une livraison (réception),
//          tout le personnel. Date imposée = aujourd'hui (sauf admin).
// Le reste (articles, commandes, suppressions) passe par /api/admin/stocks.
import { sessionActive } from "../../lib/utilisateursStore";
import { isAdminRequest } from "../../lib/adminAuth";
import { lireStocks, modifierStocks } from "../../lib/stocksStore";
import { nomConnecte } from "../../lib/utilisateursStore";
import { journaliser } from "../../lib/journalStore";
import { changementsEntre } from "../../lib/journal";
import { repondreErreur } from "../../lib/erreurApi";

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Méthode non autorisée." });
  }
  if (!(await sessionActive(req))) return res.status(401).json({ error: "Session terminée : ressaisis le code d'accès." });
  res.setHeader("Cache-Control", "no-store");
  const admin = isAdminRequest(req);
  try {
    if (req.method === "GET") return res.status(200).json({ ...(await lireStocks()), admin });
    const b = req.body && typeof req.body === "object" ? req.body : {};
    // Connecté avec son code personnel : c'est son prénom qui signe, pas celui envoyé par la page.
    const par = (await nomConnecte(req)) || b.par;
    const d = await modifierStocks({ op: b.op, date: b.date, par, quantites: b.quantites, produitId: b.produitId, quantite: b.quantite }, { admin });
    const { op, ...reste } = { op: b.op, date: b.date, quantites: b.quantites, produitId: b.produitId, quantite: b.quantite };
    await journaliser(req, { type: "modification", collection: "stocks", docId: String(op || ""), page: "/stocks", changements: changementsEntre(null, reste, { partiel: true }) });
    return res.status(200).json({ ok: true, ...d, admin });
  } catch (e) {
    return repondreErreur(res, e, "Opération impossible.", { ok: false });
  }
}
