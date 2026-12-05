// pages/api/no-show/sync.js
// Vérification No show AUTOMATIQUE du matin (tâche planifiée Vercel, vercel.json), au même
// moment que la mise à jour des notes d'arrivée de 8h56 : vérifie les arrivées de la veille et
// enregistre le résultat, que l'onglet No show affiche ensuite sans rien relire.
// Mêmes jetons que le reste du site : variables Vercel HOSTAWAY_*, NUKI_API_TOKEN, IGLOOHOME_*.
// Appelée uniquement par Vercel, avec « Authorization: Bearer <CRON_SECRET> » ; 404 sinon.
// LECTURE SEULE sur Hostaway, Nuki et igloohome (seule écriture : notre propre résultat, chiffré).
import crypto from "crypto";
import { executerNoShow } from "./index";
import { hier } from "../../../lib/noShow";

export const config = { maxDuration: 60 };

export function autorise(req) {
  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret) return false;
  const recu = Buffer.from(String(req.headers?.authorization || ""));
  const attendu = Buffer.from(`Bearer ${secret}`);
  return recu.length === attendu.length && crypto.timingSafeEqual(recu, attendu);
}

export default async function handler(req, res) {
  if (!autorise(req)) return res.status(404).json({ error: "Introuvable." });
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ error: "GET seulement." }); }
  const accountId = process.env.HOSTAWAY_ACCOUNT_ID;
  const apiKey = process.env.HOSTAWAY_API_KEY;
  if (!accountId || !apiKey) return res.status(500).json({ error: "Variables HOSTAWAY_ACCOUNT_ID / HOSTAWAY_API_KEY absentes." });
  try {
    const out = await executerNoShow({ date: hier(), accountId, apiKey, source: "automatique" });
    // Réponse courte : pas de noms de clients dans les journaux Vercel.
    return res.status(200).json({ ok: true, date: out.date, total: out.total, alertes: out.alertes, enregistre: !out.nonEnregistre });
  } catch (e) {
    return res.status(502).json({ ok: false, error: e.message });
  }
}
