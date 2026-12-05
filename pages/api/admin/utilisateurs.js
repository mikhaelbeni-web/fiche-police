// pages/api/admin/utilisateurs.js
// Espace admin > Utilisateurs (404 pour tout non-admin, comme toutes les routes /api/admin/*).
//   GET                 -> { utilisateurs: [{ id, nom, enPoste, aUnCode, creeLe, codeChangeLe, majLe }], codePartage }
//   GET ?proposer=1     -> { code } : 6 chiffres libres, proposés pour un nouveau code
//   POST { op, ... }    -> creer / modifier / supprimer / codePartage (voir lib/utilisateurs.js)
// Les codes ne sont jamais renvoyés : seule leur empreinte est stockée.
import { requireAdminApi } from "../../../lib/adminAuth";
import { lireUtilisateurs, modifierUtilisateurs, proposerCode, vueAdmin } from "../../../lib/utilisateursStore";
import { journaliser } from "../../../lib/journalStore";
import { changementsEntre } from "../../../lib/journal";

const CHAMPS = ["op", "id", "nom", "code", "enPoste", "valeur"];

export default async function handler(req, res) {
  if (!requireAdminApi(req, res)) return;
  try {
    if (req.method === "GET") {
      if (req.query && req.query.proposer) return res.status(200).json({ ok: true, code: await proposerCode() });
      return res.status(200).json({ ok: true, ...vueAdmin(await lireUtilisateurs(fetch, { frais: true })) });
    }
    if (req.method === "POST") {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const op = Object.fromEntries(CHAMPS.filter(k => body[k] !== undefined).map(k => [k, body[k]]));
      const doc = await modifierUtilisateurs(op);
      // Jamais le code lui-même : seulement le fait qu'il a changé.
      const { op: nomOp, code, ...reste } = op;
      if (code) reste.code = "(nouveau code)";
      await journaliser(req, { type: nomOp === "supprimer" ? "suppression" : nomOp === "creer" ? "ajout" : "modification",
        collection: "utilisateurs", docId: String(op.id || op.nom || nomOp || ""), page: "/codes/admin", changements: changementsEntre(null, reste, { partiel: true }) });
      return res.status(200).json({ ok: true, ...vueAdmin(doc) });
    }
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Méthode non autorisée." });
  } catch (e) {
    return res.status(e.status || 502).json({ ok: false, error: e.message || "Enregistrement impossible.", etape: e.step });
  }
}
