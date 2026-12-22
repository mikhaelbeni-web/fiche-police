// pages/api/suivi/sync.js
// Partie automatique du suivi des sinistres (lib/suiviSync.js) : rattrapage des dates de suivi
// et lecture des nouveaux messages Hostaway des dossiers suivis. LECTURE SEULE sur Hostaway.
//
// Deux déclencheurs :
//   - POST depuis l'appli (menu, onglet Sinistres), session exigée (et toujours autorisée : un poste déconnecté par l'admin est refusé). Un passage au plus toutes
//     les 10 minutes ; « Vérifier maintenant » (force) au plus une fois par minute.
//   - GET par la tâche planifiée Vercel (vercel.json), avec « Authorization: Bearer <CRON_SECRET> ».
// L'heure du dernier passage et les recherches de réservation déjà faites sont gardées,
// chiffrées, dans admin_prive/suivi_sync. La réponse ne contient aucun nom de client.
import { getAccessToken } from "../../../lib/hostaway";
import { sessionActive } from "../../../lib/utilisateursStore";
import { readDoc, writeDoc, isStoreConfigured } from "../../../lib/adminStore";
import { synchroniserSuivi } from "../../../lib/suiviSync";
import { autorise } from "../no-show/sync";
import { messagePublic } from "../../../lib/erreurApi";

export const config = { maxDuration: 60 };

const META = "suivi_sync";
const INTERVALLE_MS = 10 * 60 * 1000;
const INTERVALLE_FORCE_MS = 60 * 1000;

export default async function handler(req, res) {
  const cron = autorise(req);
  if (cron) {
    if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ error: "GET seulement." }); }
  } else {
    if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "POST seulement." }); }
    if (!(await sessionActive(req))) return res.status(401).json({ error: "Session invalide. Reconnecte-toi." });
  }
  if (!isStoreConfigured()) return res.status(503).json({ error: "Compte de service Firebase absent du serveur." });

  let meta = {};
  try { meta = (await readDoc(META)) || {}; } catch { meta = {}; }
  const maintenant = new Date();
  const force = !cron && Boolean(req.body && req.body.force);
  const ecart = maintenant.getTime() - (Date.parse(meta.derniere || "") || 0);
  if (!cron && ecart < (force ? INTERVALLE_FORCE_MS : INTERVALLE_MS)) {
    return res.status(200).json({ ok: true, saute: true, derniere: meta.derniere || null, resultat: meta.resultat || null });
  }
  const derniere = maintenant.toISOString();
  // Créneau réservé tout de suite : deux postes qui ouvrent l'appli en même temps ne lancent qu'un passage.
  try { await writeDoc(META, { ...meta, derniere }); } catch { /* le passage a lieu quand même */ }

  let token = "";
  const erreurs = [];
  const accountId = process.env.HOSTAWAY_ACCOUNT_ID;
  const apiKey = process.env.HOSTAWAY_API_KEY;
  if (accountId && apiKey) {
    try { token = await getAccessToken(accountId, apiKey); } catch { erreurs.push("Connexion à Hostaway impossible : messages non lus ce passage-ci."); }
  } else {
    erreurs.push("Identifiants Hostaway absents du serveur : messages non lus.");
  }

  try {
    const r = await synchroniserSuivi({ token, essais: meta.essais || {}, maintenant });
    const { essais, ...compte } = r;
    const resultat = { ...compte, erreurs: [...erreurs, ...r.erreurs].slice(0, 10), declencheur: cron ? "planifie" : "appli" };
    try { await writeDoc(META, { derniere, essais, resultat }); } catch { /* prochain passage */ }
    return res.status(200).json({ ok: true, derniere, resultat });
  } catch (e) {
    const resultat = { erreurs: [...erreurs, e.message].slice(0, 10), declencheur: cron ? "planifie" : "appli" };
    try { await writeDoc(META, { ...meta, derniere, resultat }); } catch { /* rien */ }
    console.error("Suivi sync :", e);
    return res.status(502).json({ ok: false, derniere, error: messagePublic(e, "Vérification impossible pour le moment.") });
  }
}
