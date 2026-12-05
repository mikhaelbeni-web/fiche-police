// pages/api/no-show.js
// Onglet « No show » : pour chaque client arrivé le jour demandé (la veille par défaut),
// le code de la réservation a-t-il été activé sur la serrure ? Voir lib/noShow.js.
//
// LECTURE SEULE : GET Hostaway, GET Nuki (liste blanche lib/nuki.js), GET igloohome
// (liste blanche et scopes de lecture lib/igloohome.js). Aucune écriture nulle part.
// Session ordinaire (code d'accès) exigée. La réponse ne contient jamais la valeur d'un code.
import { verifySession, getAccessToken, fetchReservations } from "../../lib/hostaway";
import { nukiFetch, isNukiConfigured, TYPE_CODE_CLAVIER } from "../../lib/nuki";
import { readActivity, isIgloohomeConfigured } from "../../lib/igloohome";
import { readDoc, isStoreConfigured } from "../../lib/adminStore";
import { lignesArrivees, verifierNoShow, inverserCorrespondance, hier, parisToday, STATUTS_ALERTE } from "../../lib/noShow";

export const config = { maxDuration: 60 };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

async function preparerNuki() {
  if (!isNukiConfigured()) return { erreur: "jeton NUKI_API_TOKEN absent" };
  try {
    const [serrures, auths] = await Promise.all([
      nukiFetch("GET", "/smartlock"),
      nukiFetch("GET", `/smartlock/auth?types=${TYPE_CODE_CLAVIER}`),
    ]);
    return {
      serrures: Array.isArray(serrures) ? serrures : [],
      auths: Array.isArray(auths) ? auths : [],
      lireJournal: async (smartlockId, authId, fromIso) => {
        const q = `authId=${encodeURIComponent(authId)}&fromDate=${encodeURIComponent(fromIso)}&limit=50`;
        const list = await nukiFetch("GET", `/smartlock/${smartlockId}/log?${q}`);
        return Array.isArray(list) ? list : [];
      },
    };
  } catch (e) {
    return { erreur: e.message };
  }
}

async function preparerIgloo() {
  if (!isIgloohomeConfigured()) return { erreur: "identifiants IGLOOHOME_* absents" };
  if (!isStoreConfigured()) return { erreur: "correspondance serrures illisible (stockage admin non configuré)" };
  try {
    const cfg = await readDoc("igloohome_croisement");
    return {
      deviceParAppart: inverserCorrespondance(cfg?.mapping),
      lireActivite: async (deviceId, fromMs) => {
        const r = await readActivity(deviceId, { fromMs, maxPages: 8, budgetMs: 15000, keepRaw: false });
        return { evenements: r.evenements, pageSuivanteRestante: r.pageSuivanteRestante, debutAtteint: r.debutAtteint };
      },
    };
  } catch (e) {
    return { erreur: e.message };
  }
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Lecture seule." });
  }
  if (!verifySession(req)) return res.status(401).json({ error: "Session invalide. Reconnecte-toi." });

  const accountId = req.headers["x-hostaway-account"] || process.env.HOSTAWAY_ACCOUNT_ID;
  const apiKey = req.headers["x-hostaway-key"] || process.env.HOSTAWAY_API_KEY;
  if (!accountId || !apiKey) return res.status(401).json({ error: "Identifiants Hostaway absents sur ce poste (à saisir une fois sur la page Fiches)." });

  const date = req.query.date ? String(req.query.date) : hier();
  if (!DAY.test(date)) return res.status(400).json({ error: "Date attendue au format AAAA-MM-JJ." });
  if (date > parisToday()) return res.status(400).json({ error: "Date dans le futur : rien à vérifier." });

  try {
    const token = await getAccessToken(accountId, apiKey);
    const raw = await fetchReservations(token, { arrivalStartDate: date, arrivalEndDate: date, limit: "500", includeResources: "1" });
    const lignes = lignesArrivees(raw, date);
    const besoinNuki = lignes.some(l => l.residence !== "Belleville" || l.appartementId === "567560");
    const besoinIgloo = lignes.some(l => l.residence === "Belleville" && l.appartementId !== "567560");
    const [nuki, igloo] = await Promise.all([
      besoinNuki ? preparerNuki() : null,
      besoinIgloo ? preparerIgloo() : null,
    ]);
    const resultats = await verifierNoShow({ lignes, date, nuki, igloo });
    return res.status(200).json({
      date,
      journeeEnCours: date === parisToday(),
      verifieLe: new Date().toISOString(),
      total: resultats.length,
      alertes: resultats.filter(r => STATUTS_ALERTE.has(r.statut)).length,
      resultats,
    });
  } catch (e) {
    return res.status(e.status && e.status < 600 ? 502 : 500).json({ error: e.message });
  }
}
