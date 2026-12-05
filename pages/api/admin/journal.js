// pages/api/admin/journal.js
// Espace admin > Journal : lecture d'une journée du journal d'activité, avec contrôle
// d'intégrité (numéros manquants, signatures fausses). 404 pour tout non-admin.
//   GET ?jour=AAAA-MM-JJ (défaut : aujourd'hui, heure de Paris)
import { requireAdminApi } from "../../../lib/adminAuth";
import { lireJournal, jourParis } from "../../../lib/journalStore";

export default async function handler(req, res) {
  if (!requireAdminApi(req, res)) return;
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ error: "Méthode non autorisée." }); }
  const jour = (req.query && typeof req.query.jour === "string" && req.query.jour) || jourParis();
  try {
    return res.status(200).json({ ok: true, ...(await lireJournal(jour)) });
  } catch (e) {
    return res.status(e.status || 502).json({ ok: false, error: e.message || "Lecture impossible.", etape: e.step });
  }
}
