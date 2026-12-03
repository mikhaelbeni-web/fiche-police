// pages/api/disponibilites.js
// Jours libres d'un appartement (lecture seule Hostaway), pour planifier une intervention.
// GET /api/disponibilites?logement=CHIC%2012&jours=30[&debut=AAAA-MM-JJ]
// avec « Authorization: Bearer <DISPO_CLE> ». 404 sans la bonne clé. Voir lib/disponibilites.js.
import { isDispoConfigured, verifierCle, cleDeLaRequete, disponibilites } from "../../lib/disponibilites";

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!isDispoConfigured() || !verifierCle(cleDeLaRequete(req))) return res.status(404).json({ error: "Introuvable." });
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Méthode non permise." }); }
  try {
    const q = req.query || {};
    const out = await disponibilites({ logement: q.logement, debut: q.debut, jours: q.jours });
    return res.status(200).json({ ok: true, ...out });
  } catch (e) {
    const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 502;
    return res.status(status).json({ ok: false, error: e.message });
  }
}
