// pages/api/stocks-analyse.js
// Analyse de consommation (onglet Gestion des stocks) : lit les réservations
// Hostaway (LECTURE SEULE) et compare consommation réelle et prévue.
// Tout le personnel (code d'accès). Identifiants Hostaway : ceux du poste.
import { verifySession, getAccessToken, getListingMap, isActive, fetchReservations } from "../../lib/hostaway";
import { resolveApartments } from "../../lib/apartments";
import { lireStocks } from "../../lib/stocksStore";
import { analyserSuivi, premiereDate, JOURS_PREVISION } from "../../lib/stocksConso";

function jourParis(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function addDays(date, n) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Une ligne par réservation : { residence, arrivee, personnes }.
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

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Lecture seule." });
  }
  if (!verifySession(req)) return res.status(401).json({ error: "Session terminée : ressaisis le code d'accès." });
  res.setHeader("Cache-Control", "no-store");
  const accountId = req.headers["x-hostaway-account"] || process.env.HOSTAWAY_ACCOUNT_ID;
  const apiKey = req.headers["x-hostaway-key"] || process.env.HOSTAWAY_API_KEY;
  if (!accountId || !apiKey) return res.status(400).json({ error: "Identifiants Hostaway absents sur ce poste (à saisir une fois sur la page Fiches)." });

  try {
    const { suivis } = await lireStocks();
    const aujourdhui = jourParis();
    const debut = premiereDate(suivis) || aujourdhui;
    const fin = addDays(aujourdhui, JOURS_PREVISION);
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
    const sejours = sejoursDe(raw, listingMap);
    const analyses = Object.fromEntries(suivis.map(s => [s.id, analyserSuivi(s, sejours, aujourdhui)]));
    return res.status(200).json({ aujourdhui, du: debut, au: fin, reservations: sejours.length, analyses });
  } catch (e) {
    return res.status(502).json({ error: "Hostaway : " + (e.message || "lecture impossible") });
  }
}
