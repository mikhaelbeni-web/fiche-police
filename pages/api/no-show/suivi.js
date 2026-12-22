// pages/api/no-show/suivi.js
// Déclarations du réceptionniste pour les codes non activés (arrivées de la veille d'abord).
//   GET  ?jours=14 : lignes non activées des N derniers jours (résultats enregistrés par la
//        vérification du matin), avec la déclaration en cours et son historique ; « veille »
//        = date des arrivées d'hier ; historique complet des déclarations et compte par personne.
//   POST { cle, statut: "present" | "no-show" | "", note, par } : ajoute une déclaration
//        (ou l'annule). Chaque déclaration est gardée dans l'historique, jamais effacée.
// QUI déclare : la personne connectée avec son code personnel (le « par » envoyé par la page
// est alors ignoré) ; avec l'ancien code commun, le prénom choisi dans la page, noté comme tel.
// Session ordinaire (code d'accès). Rien n'est écrit chez Hostaway, Nuki ou igloohome :
// seulement notre propre suivi, chiffré dans admin_prive/noshow-suivi, et le journal d'activité.
import { sessionActive } from "../../../lib/utilisateursStore";
import { readDoc, writeDoc, isStoreConfigured } from "../../../lib/adminStore";
import { addDays } from "../../../lib/croisement";
import { identiteSession } from "../../../lib/utilisateursStore";
import { journaliser } from "../../../lib/journalStore";
import { changementsEntre } from "../../../lib/journal";
import { appliquerDecisionNS, lignesASuivre, historiqueDeclarations, cleLigne, validerCle, parisToday, hier } from "../../../lib/noShow";
import { docNom } from "./index";
import { repondreErreur } from "../../../lib/erreurApi";

const DOC_SUIVI = "noshow-suivi";
const MAX_HISTORIQUE_RENVOYE = 500;

export default async function handler(req, res) {
  if (!(await sessionActive(req))) return res.status(401).json({ error: "Session invalide. Reconnecte-toi." });
  if (!isStoreConfigured()) return res.status(503).json({ error: "Stockage non configuré." });
  try {
    if (req.method === "GET") {
      const jours = Math.min(60, Math.max(1, parseInt(req.query.jours, 10) || 14));
      const aujourdhui = parisToday();
      const veille = hier();
      const dates = Array.from({ length: jours }, (_, i) => addDays(aujourdhui, -(i + 1)));
      const [suivi, ...docs] = await Promise.all([readDoc(DOC_SUIVI), ...dates.map(d => readDoc(docNom(d)).catch(() => null))]);
      const parDate = {};
      dates.forEach((d, i) => { if (docs[i]) parDate[d] = docs[i]; });
      const lignes = lignesASuivre(parDate, suivi?.decisions || {}, suivi?.historique || []);
      const { historique, personnes } = historiqueDeclarations(suivi);
      const nonDeclarees = lignes.filter(l => !l.decision);
      return res.status(200).json({
        jours, veille, veilleVerifiee: Boolean(parDate[veille]), joursVerifies: Object.keys(parDate).sort(), lignes,
        aTraiter: nonDeclarees.length,
        aTraiterVeille: nonDeclarees.filter(l => l.date === veille).length,
        aTraiterAvant: nonDeclarees.filter(l => l.date !== veille).length,
        historique: historique.slice(0, MAX_HISTORIQUE_RENVOYE), historiqueTotal: historique.length, personnes,
      });
    }
    if (req.method === "POST") {
      const b = { ...(req.body || {}) };
      if (!validerCle(b.cle)) return res.status(400).json({ error: "Ligne inconnue." });
      // Connecté avec son code personnel : c'est son prénom qui signe la déclaration.
      let id = {};
      try { id = await identiteSession(req); } catch { /* hors ligne : prénom choisi */ }
      if (id && id.nom) { b.par = id.nom; b.via = "perso"; } else { b.via = "commun"; }
      // La ligne doit exister dans la vérification enregistrée de ce jour-là.
      const date = String(b.cle).slice(0, 10);
      const verif = await readDoc(docNom(date)).catch(() => null);
      const ligne = ((verif && verif.resultats) || []).find(r => cleLigne(date, r) === b.cle);
      if (!ligne) return res.status(400).json({ error: "Ligne introuvable dans la vérification de ce jour : revérifie la date." });
      b.ligne = ligne;
      const precedent = (await readDoc(DOC_SUIVI)) || {};
      const avant = (precedent.decisions && precedent.decisions[b.cle]) || null;
      let suivi;
      try { suivi = appliquerDecisionNS(precedent, b); }
      catch (e) { return res.status(400).json({ error: e.message }); }
      await writeDoc(DOC_SUIVI, suivi);
      await journaliser(req, { type: "modification", collection: "noshow", docId: String(b.cle), page: "/no-show",
        changements: changementsEntre(avant, suivi.decisions[b.cle] || null) });
      return res.status(200).json({ ok: true, decision: suivi.decisions[b.cle] || null });
    }
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Méthode non autorisée." });
  } catch (e) {
    return repondreErreur(res, e, "Suivi No show indisponible pour le moment.");
  }
}
