// pages/api/no-show/index.js
// Onglet « No show » : pour chaque client arrivé le jour demandé (la veille par défaut),
// le code de la réservation a-t-il été activé sur la serrure ? Sinon, un code créé à la main
// (nom proche du client, ou autre code temporaire sur la porte) ? Voir lib/noShow.js.
// Par défaut, renvoie le résultat enregistré par la vérification automatique du matin
// (sync.js) ; « refresh=1 » relit tout maintenant.
//
// LECTURE SEULE : GET Hostaway, GET Nuki (liste blanche lib/nuki.js), GET igloohome
// (liste blanche et scopes de lecture lib/igloohome.js). Seule écriture : notre propre
// résultat, chiffré, dans admin_prive (lib/adminStore.js).
// Session ordinaire (code d'accès) exigée. La réponse ne contient jamais la valeur d'un code.
import { getAccessToken, fetchReservations } from "../../../lib/hostaway";
import { sessionActive } from "../../../lib/utilisateursStore";
import { nukiFetch, isNukiConfigured, TYPE_CODE_CLAVIER } from "../../../lib/nuki";
import { readActivity, isIgloohomeConfigured } from "../../../lib/igloohome";
import { readDoc, writeDoc, isStoreConfigured } from "../../../lib/adminStore";
import { lignesArrivees, verifierNoShow, inverserCorrespondance, hier, parisToday, STATUTS_ALERTE } from "../../../lib/noShow";
import { repondreErreur } from "../../../lib/erreurApi";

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
      // authId null : tout le journal de la serrure (porte de l'appartement) pendant le séjour.
      lireJournal: async (smartlockId, authId, fromIso, toIso) => {
        const q = new URLSearchParams({ fromDate: fromIso, limit: "50" });
        if (authId) q.set("authId", authId);
        if (toIso) q.set("toDate", toIso);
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

// Calcule la vérification d'un jour (Hostaway + serrures) et l'enregistre (chiffrée, admin_prive/noshow-AAAA-MM-JJ).
// Partagé avec la tâche automatique du matin (pages/api/no-show/sync.js).
export async function executerNoShow({ date, accountId, apiKey, source }) {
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
  const out = {
    date,
    journeeEnCours: date === parisToday(),
    verifieLe: new Date().toISOString(),
    source,
    total: resultats.length,
    alertes: resultats.filter(r => STATUTS_ALERTE.has(r.statut)).length,
    resultats,
  };
  if (isStoreConfigured()) {
    try { await writeDoc(docNom(date), out); } catch (e) { out.nonEnregistre = e.message; }
  }
  return out;
}

export function docNom(date) {
  return `noshow-${date}`;
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Lecture seule." });
  }
  if (!(await sessionActive(req))) return res.status(401).json({ error: "Session invalide. Reconnecte-toi." });

  const date = req.query.date ? String(req.query.date) : hier();
  if (!DAY.test(date)) return res.status(400).json({ error: "Date attendue au format AAAA-MM-JJ." });
  if (date > parisToday()) return res.status(400).json({ error: "Date dans le futur : rien à vérifier." });

  // Sans « refresh=1 » : dernier résultat enregistré (tâche automatique du matin ou vérification précédente).
  if (req.query.refresh !== "1" && date !== parisToday() && isStoreConfigured()) {
    try {
      const enr = await readDoc(docNom(date));
      if (enr) return res.status(200).json({ ...enr, enregistre: true });
    } catch { /* on recalcule */ }
  }

  // Mêmes jetons que le serveur (variables Vercel), ou ceux du poste s'ils sont envoyés.
  const accountId = process.env.HOSTAWAY_ACCOUNT_ID;
  const apiKey = process.env.HOSTAWAY_API_KEY;
  if (!accountId || !apiKey) return res.status(401).json({ error: "Identifiants Hostaway absents (variables Vercel HOSTAWAY_ACCOUNT_ID / HOSTAWAY_API_KEY)." });

  try {
    return res.status(200).json(await executerNoShow({ date, accountId, apiKey, source: "manuelle" }));
  } catch (e) {
    return repondreErreur(res, e, "Vérification No show impossible pour le moment.");
  }
}
