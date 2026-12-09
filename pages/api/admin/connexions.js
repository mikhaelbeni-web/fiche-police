// pages/api/admin/connexions.js
// Espace admin > Connexions (404 pour tout non-admin, comme toutes les routes /api/admin/*).
//   GET  -> { alertes, sessions, personnes, plageDefaut, sidCourant }
//           alertes   : 100 dernières alertes (hors horaires, nouvel appareil, codes faux)
//           sessions  : appareils connectés en ce moment (session de 5 h en cours)
//           personnes : utilisateurs avec leurs horaires et leurs appareils connus
//   POST { op: "vu", ids: [...] | "tout" }        -> alertes marquées comme vues
//   POST { op: "deconnecter", sid }               -> coupe la session de cet appareil
//        (l'écran se verrouille au plus tard 2 min après ; ses appels au serveur sont refusés)
//   POST { op: "oublier", uid, appareilId }       -> retire un appareil des « connus »
// Les horaires se modifient par /api/admin/utilisateurs (op « modifier », champ plage).
import { requireAdminApi } from "../../../lib/adminAuth";
import { sessionInfo } from "../../../lib/hostaway";
import { lireUtilisateurs } from "../../../lib/utilisateursStore";
import { listerAlertes, sessionsOuvertes, appareilsConnus, marquerAlertesVues, deconnecterSession, oublierAppareil } from "../../../lib/connexionsStore";
import { plageEffective, PLAGE_DEFAUT } from "../../../lib/connexions";
import { journaliser } from "../../../lib/journalStore";

export default async function handler(req, res) {
  if (!requireAdminApi(req, res)) return;
  try {
    if (req.method === "GET") {
      const doc = await lireUtilisateurs(fetch, { frais: true });
      const [alertes, sessions, appareils] = await Promise.all([
        listerAlertes(),
        sessionsOuvertes(),
        appareilsConnus(doc.utilisateurs.map(u => u.id)),
      ]);
      const personnes = doc.utilisateurs
        .map(u => ({ id: u.id, nom: u.nom, enPoste: u.enPoste, plage: u.plage || null, plageEffective: plageEffective(u), appareils: appareils[u.id] || [] }))
        .sort((a, b) => (b.enPoste - a.enPoste) || a.nom.localeCompare(b.nom, "fr"));
      const info = sessionInfo(req);
      return res.status(200).json({ ok: true, alertes, sessions, personnes, plageDefaut: PLAGE_DEFAUT, sidCourant: (info && info.sid) || "" });
    }
    if (req.method === "POST") {
      const b = req.body && typeof req.body === "object" ? req.body : {};
      if (b.op === "vu") {
        const n = await marquerAlertesVues(b.ids === "tout" ? "tout" : b.ids);
        return res.status(200).json({ ok: true, marquees: n });
      }
      if (b.op === "deconnecter") {
        const s = await deconnecterSession(b.sid);
        await journaliser(req, { type: "action", collection: "session", docId: String(b.sid), page: "/codes/admin",
          changements: [{ champ: "Appareil déconnecté par l'admin", avant: [s.nom, s.appareil, s.ip].filter(Boolean).join(" · "), apres: "déconnecté" }] });
        return res.status(200).json({ ok: true, nom: s.nom || "", appareil: s.appareil || "" });
      }
      if (b.op === "oublier") {
        const a = await oublierAppareil(String(b.uid || ""), String(b.appareilId || ""));
        await journaliser(req, { type: "action", collection: "session", docId: String(b.uid), page: "/codes/admin",
          changements: [{ champ: "Appareil oublié", avant: a ? a.libelle : "", apres: "retiré des appareils connus" }] });
        return res.status(200).json({ ok: true });
      }
      return res.status(400).json({ ok: false, error: "Opération inconnue." });
    }
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Méthode non autorisée." });
  } catch (e) {
    return res.status(e.status || 502).json({ ok: false, error: e.message || "Lecture impossible.", etape: e.step });
  }
}
