// pages/api/taches.js
// Tâches créées par l'équipe dans Hostaway (lecture seule), pour en faire des interventions de Polo.
// GET /api/taches[?champs=1] avec « Authorization: Bearer <DISPO_CLE> ». 404 sans la bonne clé.
// Voir lib/taches.js.
import { isDispoConfigured, verifierCle, cleDeLaRequete } from "../../lib/disponibilites";
import { taches } from "../../lib/taches";

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!isDispoConfigured() || !verifierCle(cleDeLaRequete(req))) return res.status(404).json({ error: "Introuvable." });
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Méthode non permise." }); }
  try {
    const out = await taches({ champs: (req.query || {}).champs === "1" });
    return res.status(200).json({ ok: true, ...out });
  } catch (e) {
    const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 502;
    return res.status(status).json({ ok: false, error: e.message });
  }
}
