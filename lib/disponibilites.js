// lib/disponibilites.js
// SERVEUR UNIQUEMENT. Jours libres d'un appartement, pour placer une intervention
// technique (Polo) un jour où personne n'occupe le logement.
//
// Utilisé par Claude (projet « AGENT IA PERSO ET PRO ») via GET /api/disponibilites,
// avec une clé partagée (DISPO_CLE, en-tête Authorization: Bearer …). Sans la bonne
// clé, la route répond 404. Lecture seule stricte : seuls des GET partent vers Hostaway
// (réservations, calendrier). Aucun nom de voyageur, aucun montant, aucun code ne sort :
// uniquement, jour par jour, si la nuit est occupée, bloquée ou libre.
//
// Règle « journée libre » : le jour J est libre pour une intervention si la nuit J-1→J
// et la nuit J→J+1 sont libres toutes les deux (personne ne part le matin, personne
// n'arrive l'après-midi). Un jour de départ seul (nuit J-1 occupée, nuit J libre) est
// signalé à part : l'intervention y reste possible après le départ du voyageur.

import crypto from "crypto";
import { APARTMENTS, resolveApartments } from "./apartments";
import { getAccessToken, fetchReservations, isActive } from "./hostaway";

export const CLE_LONGUEUR_MIN = 24;
export const JOURS_MAX = 90;
export const JOURS_DEFAUT = 30;

export class DispoError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ---------- Clé partagée ----------

function cleConfig() { return (process.env.DISPO_CLE || "").trim(); }

export function isDispoConfigured() {
  return cleConfig().length >= CLE_LONGUEUR_MIN
    && Boolean(process.env.HOSTAWAY_ACCOUNT_ID) && Boolean(process.env.HOSTAWAY_API_KEY);
}

export function verifierCle(cle) {
  if (!isDispoConfigured() || typeof cle !== "string" || cle.length < CLE_LONGUEUR_MIN || cle.length > 200) return false;
  const a = crypto.createHash("sha256").update(cle).digest();
  const b = crypto.createHash("sha256").update(cleConfig()).digest();
  return crypto.timingSafeEqual(a, b);
}

export function cleDeLaRequete(req) {
  const h = String((req.headers && req.headers.authorization) || "");
  const m = /^Bearer\s+(\S+)$/i.exec(h.trim());
  return m ? m[1] : "";
}

// ---------- Appartement demandé ----------

function norm(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// Accepte l'identifiant Hostaway (« 80092 »), le nom (« CHIC 12 », « chic12 »),
// ou résidence + numéro (« Villiers V3 », « Lantiez A7 »). Refuse l'ambiguïté.
export function trouverAppartement(demande) {
  const brut = String(demande || "").trim();
  if (!brut) throw new DispoError("Paramètre « logement » manquant.");
  if (APARTMENTS[brut]) return { id: brut, ...APARTMENTS[brut] };

  const d = norm(brut);
  const dCompact = d.replace(/ /g, "");
  const candidats = Object.entries(APARTMENTS).filter(([, a]) => {
    const noms = [
      a.appartement,
      `${a.residence} ${a.appartement}`,
      `${a.residence} ${a.unitNumber}`,
      a.unitNumber.length > 2 || /[a-z]/i.test(a.unitNumber) ? a.unitNumber : null,
    ].filter(Boolean).map(norm);
    return noms.some(n => n === d || n.replace(/ /g, "") === dCompact);
  });
  if (candidats.length === 1) return { id: candidats[0][0], ...candidats[0][1] };
  if (candidats.length > 1) {
    throw new DispoError(`Plusieurs appartements correspondent à « ${brut} » : ${candidats.map(([, a]) => `${a.residence} ${a.appartement}`).join(", ")}.`);
  }
  throw new DispoError(`Appartement « ${brut} » introuvable.`, 404);
}

// ---------- Dates ----------

export function ajouterJours(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function aujourdhuiParis(nowMs = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date(nowMs));
}

// ---------- Calcul ----------

// Une réservation concerne-t-elle cet appartement ? (multi-unit : sous-unité réelle)
export function reservationConcerne(rv, aptId) {
  const lid = String(rv.listingMapId ?? rv.listingId ?? "");
  if (lid === String(aptId)) return true;
  const ru = Array.isArray(rv.reservationUnit) ? rv.reservationUnit : [];
  if (ru.some(u => String(u.listingUnitId) === String(aptId))) return true;
  return false;
}

// nuits : Map date -> "occupee" | "bloquee". Une nuit absente = libre.
export function calculerJours(debut, nbJours, nuits) {
  const jours = [];
  for (let i = 0; i < nbJours; i++) {
    const date = ajouterJours(debut, i);
    const veille = nuits.get(ajouterJours(date, -1)) || "libre";
    const nuit = nuits.get(date) || "libre";
    const journeeLibre = veille === "libre" && nuit === "libre";
    let note = "";
    if (!journeeLibre) {
      if (veille === "occupee" && nuit === "libre") note = "départ du voyageur ce jour-là";
      else if (veille === "libre" && nuit === "occupee") note = "arrivée d'un voyageur ce jour-là";
      else if (veille === "bloquee" || nuit === "bloquee") note = "bloqué dans Hostaway";
      else note = "occupé";
    }
    jours.push({ date, journeeLibre, nuitPrecedente: veille, nuit, ...(note ? { note } : {}) });
  }
  return jours;
}

async function hostawayGet(path, token, fetchImpl) {
  const r = await fetchImpl("https://api.hostaway.com" + path, {
    method: "GET",
    headers: { Authorization: "Bearer " + token, "Cache-control": "no-cache" },
  });
  if (!r.ok) {
    const err = new Error(`Hostaway HTTP ${r.status}`);
    err.status = r.status;
    throw err;
  }
  const data = await r.json();
  return data.result || [];
}

// Lit les nuits occupées (réservations confirmées) et bloquées (calendrier Hostaway).
export async function disponibilites({ logement, debut, jours = JOURS_DEFAUT, fetchImpl = fetch, nowMs = Date.now() } = {}) {
  const apt = trouverAppartement(logement);
  const nb = Math.max(1, Math.min(JOURS_MAX, parseInt(jours, 10) || JOURS_DEFAUT));
  const start = /^\d{4}-\d{2}-\d{2}$/.test(String(debut || "")) ? debut : aujourdhuiParis(nowMs);
  const fin = ajouterJours(start, nb);

  const token = await getAccessToken(process.env.HOSTAWAY_ACCOUNT_ID, process.env.HOSTAWAY_API_KEY);
  const nuits = new Map();

  // 1) Réservations qui chevauchent la période (veille incluse).
  const params = new URLSearchParams({
    departureStartDate: start, arrivalEndDate: fin, limit: "500", includeResources: "1",
  });
  const resas = await hostawayGet("/v1/reservations?" + params.toString(), token, fetchImpl);
  for (const rv of resas) {
    if (!isActive(rv) || !reservationConcerne(rv, apt.id)) continue;
    const arr = String(rv.arrivalDate || "").slice(0, 10);
    const dep = String(rv.departureDate || "").slice(0, 10);
    if (!arr || !dep) continue;
    for (let d = arr; d < dep; d = ajouterJours(d, 1)) nuits.set(d, "occupee");
  }

  // 2) Blocages manuels : calendrier du logement. Pour une sous-unité multi-unit,
  //    Hostaway peut ne pas exposer de calendrier propre : on le signale sans échouer.
  let blocagesLus = true;
  try {
    const cal = await hostawayGet(
      `/v1/listings/${encodeURIComponent(apt.id)}/calendar?startDate=${ajouterJours(start, -1)}&endDate=${fin}`,
      token, fetchImpl,
    );
    for (const j of cal) {
      const date = String(j.date || "").slice(0, 10);
      if (!date || nuits.has(date)) continue;
      const statut = String(j.status || "").toLowerCase();
      const dispo = j.isAvailable === 1 || j.isAvailable === true;
      if (!dispo && statut !== "reserved" && statut !== "booked") nuits.set(date, "bloquee");
      else if (!dispo) nuits.set(date, "occupee");
    }
  } catch {
    blocagesLus = false;
  }

  const liste = calculerJours(start, nb, nuits);
  const premier = liste.find(j => j.journeeLibre) || null;
  return {
    logement: { id: apt.id, residence: apt.residence, appartement: apt.appartement },
    debut: start,
    jours: liste,
    premierJourLibre: premier ? premier.date : null,
    blocagesLus,
  };
}
