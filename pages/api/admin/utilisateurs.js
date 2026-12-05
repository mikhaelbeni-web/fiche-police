// pages/api/admin/utilisateurs.js
// Espace admin > Utilisateurs (404 pour tout non-admin, comme toutes les routes /api/admin/*).
//   GET                 -> { utilisateurs: [{ id, nom, enPoste, aUnCode, creeLe, codeChangeLe, majLe }], codePartage }
//   GET ?proposer=1     -> { code } : 6 chiffres libres, proposés pour un nouveau code
//   POST { op, ... }    -> creer / modifier / supprimer / codePartage (voir lib/utilisateurs.js)
// Les codes ne sont jamais renvoyés : seule leur empreinte est stockée.
import { requireAdminApi } from "../../../lib/adminAuth";
import { lireUtilisateurs, modifierUtilisateurs, proposerCode, vueAdmin } from "../../../lib/utilisateursStore";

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
      return res.status(200).json({ ok: true, ...vueAdmin(doc) });
    }
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Méthode non autorisée." });
  } catch (e) {
    return res.status(e.status || 502).json({ ok: false, error: e.message || "Enregistrement impossible.", etape: e.step });
  }
}
