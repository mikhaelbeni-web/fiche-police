// pages/api/journal.js
// Reçoit les actions faites dans les pages (ajout, modification, suppression d'une donnée,
// voir lib/firestoreTrace.js) et les écrit au journal d'activité. L'auteur est tiré de la
// session (code saisi au verrou d'entrée) par le serveur, jamais du corps de la requête.
//   POST { entrees: [{ type, chemin, page, changements, heure }], declare }
import { verifySession } from "../../lib/hostaway";
import { nettoyerEntree } from "../../lib/journal";
import { journaliser } from "../../lib/journalStore";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Méthode non autorisée." }); }
  if (!verifySession(req)) return res.status(401).json({ error: "Session terminée." });
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  const brutes = Array.isArray(body && body.entrees) ? body.entrees.slice(0, 30) : [];
  const declare = typeof (body && body.declare) === "string" ? body.declare.slice(0, 40) : "";
  const entrees = brutes.map(nettoyerEntree).filter(Boolean).map(e => (declare ? { ...e, declare } : e));
  if (!entrees.length) return res.status(200).json({ ok: true, ecrites: 0 });
  const ok = await journaliser(req, entrees);
  return res.status(ok ? 200 : 503).json({ ok, ecrites: ok ? entrees.length : 0 });
}
