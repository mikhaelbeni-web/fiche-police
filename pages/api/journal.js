// pages/api/journal.js
// Reçoit les actions faites dans les pages (ajout, modification, suppression d'une donnée,
// voir lib/firestoreTrace.js) et les écrit au journal d'activité. L'auteur est tiré de la
// session (code saisi au verrou d'entrée) par le serveur, jamais du corps de la requête.
//   POST { entrees: [{ type, chemin, page, changements, heure, nom }], declare, envoi }
//
// Une action peut arriver en retard (réseau coupé, session expirée entre l'action et
// l'envoi) : sans précaution, elle serait mise au nom de la personne connectée au
// moment de l'ENVOI. Le serveur calcule donc l'heure de l'action (envoi − heure, deux
// mesures de la même horloge de l'appareil, puis rapportées à l'heure du serveur) ; une
// action antérieure à l'ouverture de la session en cours est notée « Non vérifié », avec
// le prénom que le navigateur avait à ce moment-là comme simple déclaration.
import { sessionInfo, ACCESS_TTL_SECONDS } from "../../lib/hostaway";
import { sessionActive } from "../../lib/utilisateursStore";
import { nettoyerEntree } from "../../lib/journal";
import { journaliser } from "../../lib/journalStore";

const MARGE_MS = 30 * 1000;
const AGE_MAX_MS = 30 * 24 * 3600 * 1000;

function texteCourt(v) {
  return typeof v === "string" ? v.slice(0, 40) : "";
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Méthode non autorisée." }); }
  if (!(await sessionActive(req))) return res.status(401).json({ error: "Session terminée." });
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  const brutes = Array.isArray(body && body.entrees) ? body.entrees.slice(0, 30) : [];
  const declareLot = texteCourt(body && body.declare);
  const envoi = Number(body && body.envoi);
  const maintenant = Date.now();
  const info = sessionInfo(req, maintenant);
  const debutSession = info ? (info.exp - ACCESS_TTL_SECONDS) * 1000 : maintenant;

  const entrees = [];
  for (const brute of brutes) {
    const e = nettoyerEntree(brute);
    if (!e) continue;
    const declare = texteCourt(brute && brute.nom) || declareLot;
    const heure = Number(brute && brute.heure);
    const age = Number.isFinite(envoi) && Number.isFinite(heure) ? Math.min(Math.max(0, envoi - heure), AGE_MAX_MS) : 0;
    const faitA = maintenant - age;
    const sortie = { ...e, faitA: new Date(faitA).toISOString() };
    if (declare) sortie.declare = declare;
    if (faitA < debutSession - MARGE_MS) Object.assign(sortie, { qui: "Non vérifié", uid: null, admin: false, tardive: true });
    entrees.push(sortie);
  }
  if (!entrees.length) return res.status(200).json({ ok: true, ecrites: 0 });
  const ok = await journaliser(req, entrees);
  return res.status(ok ? 200 : 503).json({ ok, ecrites: ok ? entrees.length : 0 });
}
