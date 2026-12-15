// pages/api/point-reception.js
// Point réception (lecture seule) pour les points vocaux de mikhael : sinistres et réclamations
// récents du Hotel Desk, messages clients du jour et ceux qui attendent une réponse.
// GET /api/point-reception[?depuis=AAAA-MM-JJ] avec « Authorization: Bearer <DISPO_CLE> ».
// 404 sans la bonne clé. Voir lib/pointReception.js.
import { isDispoConfigured, verifierCle, cleDeLaRequete } from "../../lib/disponibilites";
import { pointReception } from "../../lib/pointReception";

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!isDispoConfigured() || !verifierCle(cleDeLaRequete(req))) return res.status(404).json({ error: "Introuvable." });
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Méthode non permise." }); }
  try {
    const out = await pointReception({ depuis: String((req.query || {}).depuis || "") || undefined });
    return res.status(200).json({ ok: true, ...out });
  } catch (e) {
    const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 502;
    return res.status(status).json({ ok: false, error: e.message });
  }
}
