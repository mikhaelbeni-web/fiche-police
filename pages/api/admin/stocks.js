// pages/api/admin/stocks.js
// Modifications réservées à l'admin dans l'onglet Gestion des stocks (404 sinon,
// comme toutes les routes /api/admin/*) : lignes de commande, articles en stock,
// suppression d'un comptage ou d'une réception. Une opération par appel.
import { requireAdminApi } from "../../../lib/adminAuth";
import { modifierStocks } from "../../../lib/stocksStore";
import { journaliser } from "../../../lib/journalStore";
import { changementsEntre } from "../../../lib/journal";

const CHAMPS = ["op", "id", "article", "produit", "date", "par", "quantites", "produitId", "quantite"];

export default async function handler(req, res) {
  if (!requireAdminApi(req, res)) return;
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Méthode non autorisée." });
  }
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const op = Object.fromEntries(CHAMPS.filter(k => body[k] !== undefined).map(k => [k, body[k]]));
  try {
    const d = await modifierStocks(op, { admin: true });
    const { op: nomOp, ...reste } = op;
    await journaliser(req, { type: "modification", collection: "stocks", docId: String(nomOp || ""), page: "/stocks", changements: changementsEntre(null, reste, { partiel: true }) });
    return res.status(200).json({ ok: true, ...d, admin: true });
  } catch (e) {
    return res.status(e.status || 502).json({ ok: false, error: e.message || "Enregistrement impossible.", etape: e.step });
  }
}
