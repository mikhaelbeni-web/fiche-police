// pages/api/stocks.js
// Lecture de la liste « Gestion des stocks » : tout le personnel (code d'accès).
// L'écriture est dans /api/admin/stocks (admin seulement).
import { verifySession } from "../../lib/hostaway";
import { isAdminRequest } from "../../lib/adminAuth";
import { lireStocks } from "../../lib/stocksStore";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Méthode non autorisée." });
  }
  if (!verifySession(req)) return res.status(401).json({ error: "Session terminée : ressaisis le code d'accès." });
  res.setHeader("Cache-Control", "no-store");
  try {
    const d = await lireStocks();
    return res.status(200).json({ ...d, admin: isAdminRequest(req) });
  } catch (e) {
    return res.status(e.status || 502).json({ error: e.message || "Lecture impossible." });
  }
}
