// pages/api/no-show/suivi.js
// Suivi des codes non activés par le réceptionniste en poste.
//   GET  ?jours=14 : toutes les lignes non activées des N derniers jours (résultats enregistrés
//        par la vérification du matin), avec la décision déjà prise s'il y en a une.
//   POST { cle, statut: "no-show" | "present" | "", note, par } : enregistre (ou efface) la décision.
// Session ordinaire (code d'accès). Rien n'est écrit chez Hostaway, Nuki ou igloohome :
// seulement notre propre suivi, chiffré dans admin_prive/noshow-suivi.
import { verifySession } from "../../../lib/hostaway";
import { readDoc, writeDoc, isStoreConfigured } from "../../../lib/adminStore";
import { addDays } from "../../../lib/croisement";
import { nomConnecte } from "../../../lib/utilisateursStore";
import { journaliser } from "../../../lib/journalStore";
import { changementsEntre } from "../../../lib/journal";
import { appliquerDecisionNS, lignesASuivre, parisToday } from "../../../lib/noShow";
import { docNom } from "./index";

const DOC_SUIVI = "noshow-suivi";

export default async function handler(req, res) {
  if (!verifySession(req)) return res.status(401).json({ error: "Session invalide. Reconnecte-toi." });
  if (!isStoreConfigured()) return res.status(503).json({ error: "Stockage non configuré." });
  try {
    if (req.method === "GET") {
      const jours = Math.min(60, Math.max(1, parseInt(req.query.jours, 10) || 14));
      const aujourdhui = parisToday();
      const dates = Array.from({ length: jours }, (_, i) => addDays(aujourdhui, -(i + 1)));
      const [suivi, ...docs] = await Promise.all([readDoc(DOC_SUIVI), ...dates.map(d => readDoc(docNom(d)).catch(() => null))]);
      const parDate = {};
      dates.forEach((d, i) => { if (docs[i]) parDate[d] = docs[i]; });
      const lignes = lignesASuivre(parDate, suivi?.decisions || {});
      return res.status(200).json({ jours, joursVerifies: Object.keys(parDate).sort(), lignes, aTraiter: lignes.filter(l => !l.decision).length });
    }
    if (req.method === "POST") {
      const b = { ...(req.body || {}) };
      // Connecté avec son code personnel : c'est son prénom qui signe la décision.
      const moi = await nomConnecte(req);
      if (moi) b.par = moi;
      let suivi;
      const precedent = (await readDoc(DOC_SUIVI)) || {};
      const avant = (precedent.decisions && precedent.decisions[b.cle]) || null;
      try { suivi = appliquerDecisionNS(precedent, b); }
      catch (e) { return res.status(400).json({ error: e.message }); }
      await writeDoc(DOC_SUIVI, suivi);
      await journaliser(req, { type: "modification", collection: "noshow", docId: String(b.cle || ""), page: "/no-show",
        changements: changementsEntre(avant, suivi.decisions[b.cle] || null) });
      return res.status(200).json({ ok: true, decision: suivi.decisions[b.cle] || null });
    }
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Méthode non autorisée." });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
}
