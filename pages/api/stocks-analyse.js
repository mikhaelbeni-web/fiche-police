// pages/api/stocks-analyse.js
// État des stocks calculé : stock estimé, besoin des 30 prochains jours, quantité à
// commander, écart de consommation. Les réservations Hostaway (LECTURE SEULE) ne sont
// lues que pour les articles avec une dose par personne et par réservation.
// Tout le personnel (code d'accès). Identifiants Hostaway : ceux du poste.
import { getAccessToken, getListingMap, isActive, fetchReservations } from "../../lib/hostaway";
import { sessionActive } from "../../lib/utilisateursStore";
import { resolveApartments } from "../../lib/apartments";
import { lireStocks, jourParis } from "../../lib/stocksStore";
import { analyserProduit, premiereDateDose, addDays, JOURS_PREVISION } from "../../lib/stocksConso";
import { repondreErreur } from "../../lib/erreurApi";

// Une ligne par réservation confirmée : { residence, arrivee, personnes }.
export function sejoursDe(raw, listingMap = {}) {
  const out = [];
  for (const rv of raw) {
    if (!isActive(rv)) continue;
    const arrivee = String(rv.arrivalDate || rv.checkInDate || "").slice(0, 10);
    if (!arrivee) continue;
    const lid = String(rv.listingMapId ?? rv.listingId ?? "");
    const infos = resolveApartments(rv, lid);
    const residence = infos[0]?.residence || listingMap[lid]?.residence || "";
    const personnes = Number(rv.numberOfGuests ?? rv.adults ?? 1) || 1;
    out.push({ residence, arrivee, personnes });
  }
  return out;
}

async function lireSejours(req, debut, fin) {
  const accountId = process.env.HOSTAWAY_ACCOUNT_ID;
  const apiKey = process.env.HOSTAWAY_API_KEY;
  if (!accountId || !apiKey) throw new Error("identifiants Hostaway absents du serveur (variables Vercel HOSTAWAY_ACCOUNT_ID / HOSTAWAY_API_KEY)");
  const token = await getAccessToken(accountId, apiKey);
  const raw = [];
  for (let offset = 0; offset < 10000; offset += 500) {
    const page = await fetchReservations(token, {
      arrivalStartDate: debut, arrivalEndDate: fin, limit: "500", offset: String(offset), includeResources: "1",
    });
    raw.push(...page);
    if (page.length < 500) break;
  }
  let listingMap = {};
  try { listingMap = await getListingMap(token, accountId); } catch { /* repli facultatif */ }
  return sejoursDe(raw, listingMap);
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Lecture seule." });
  }
  if (!(await sessionActive(req))) return res.status(401).json({ error: "Session terminée : ressaisis le code d'accès." });
  res.setHeader("Cache-Control", "no-store");
  try {
    const etat = await lireStocks();
    const aujourdhui = jourParis();
    const debut = premiereDateDose(etat.produits, etat.comptages);
    let sejours = [], avertissement = "";
    if (debut) {
      try { sejours = await lireSejours(req, debut, addDays(aujourdhui, JOURS_PREVISION)); }
      catch (e) { console.error("Analyse stocks : réservations non lues :", e); avertissement = "Réservations Hostaway non lues : besoins et écarts non calculés."; }
    }
    const analyses = Object.fromEntries(etat.produits.map(p => [p.id, analyserProduit(p, etat, avertissement ? [] : sejours, aujourdhui)]));
    if (avertissement) for (const p of etat.produits) if (p.dose && analyses[p.id].compte) { analyses[p.id].prevision = null; analyses[p.id].periodes.forEach(x => { x.verdict = "inconnu"; }); }
    return res.status(200).json({ aujourdhui, analyses, avertissement });
  } catch (e) {
    return repondreErreur(res, e, "Analyse impossible.");
  }
}
