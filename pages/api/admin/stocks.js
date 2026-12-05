// pages/api/admin/stocks.js
// Modification de la liste « Gestion des stocks » : admin seulement (404 sinon,
// comme toutes les routes /api/admin/*). Une opération par appel.
import { requireAdminApi } from "../../../lib/adminAuth";
import { modifierStocks } from "../../../lib/stocksStore";

export default async function handler(req, res) {
  if (!requireAdminApi(req, res)) return;
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Méthode non autorisée." });
  }
  const body = req.body && typeof req.body === "object" ? req.body : {};
  try {
    const d = await modifierStocks({ op: body.op, id: body.id, article: body.article, suivi: body.suivi, point: body.point, pointId: body.pointId });
    return res.status(200).json({ ok: true, ...d });
  } catch (e) {
    return res.status(e.status || 502).json({ ok: false, error: e.message || "Enregistrement impossible.", etape: e.step });
  }
}
