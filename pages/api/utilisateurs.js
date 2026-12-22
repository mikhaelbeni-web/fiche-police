// pages/api/utilisateurs.js
// Prénoms des utilisateurs EN POSTE (Espace admin > Utilisateurs), pour toutes les
// listes « Qui es-tu ? » / « Réceptionniste ». Session ordinaire exigée. Jamais de code.
//   GET -> { gere: bool, noms: [..] }  (gere = false tant qu'aucun utilisateur n'est créé :
//          les pages gardent alors l'ancienne liste staff_members)
import { sessionActive } from "../../lib/utilisateursStore";
import { lireUtilisateurs, nomsEnPoste } from "../../lib/utilisateursStore";
import { repondreErreur } from "../../lib/erreurApi";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!(await sessionActive(req))) return res.status(401).json({ error: "Session terminée : ressaisis ton code." });
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ error: "Méthode non autorisée." }); }
  try {
    const noms = nomsEnPoste(await lireUtilisateurs());
    return res.status(200).json({ gere: noms.length > 0, noms });
  } catch (e) {
    return repondreErreur(res, e, "Lecture impossible.");
  }
}
