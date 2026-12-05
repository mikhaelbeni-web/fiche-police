// lib/noShow.js
// Onglet « No show » : le lendemain, vérifier que chaque client arrivé la veille a bien
// ACTIVÉ son code (le code de la réservation, doorCode Hostaway) sur la serrure.
//
//   - Villiers, Lantiez et Deep 02 (Belleville) : serrures Nuki. Le code de la résa est un
//     code clavier (type 13). On cherche, sur toutes les serrures Nuki, le ou les codes
//     clavier qui portent cette valeur ; le code est « activé » si Nuki indique une
//     utilisation depuis le jour d'arrivée (lastActiveDate), ou si le journal de la serrure
//     contient une ouverture réussie avec ce code.
//   - Belleville (hors Deep 02) : serrures igloohome. Le code de la résa est un PIN
//     temporaire. On lit l'historique de la serrure de l'appartement (correspondance de
//     l'Espace admin) depuis le jour d'arrivée et on cherche un événement portant ce PIN.
//
// LECTURE SEULE partout (Hostaway, Nuki, igloohome). La valeur des codes ne sort JAMAIS
// de ce module : le résultat ne contient ni le code de la résa, ni le PIN des événements.
//
// Ce module est pur (aucun appel réseau direct) : les lectures sont injectées, ce qui
// permet de le tester sans réseau.

import { APARTMENTS } from "./apartments";
import { apartmentIdsOf, isConfirmed, parisParts, addDays, CIBLE_COMMUN, CIBLE_IGNORER, libelleType } from "./croisement";
import { otaOf } from "./ota";

export const DEEP_ID = "567560"; // Deep 02 : serrure Nuki à Belleville

// ---------- Dates (heure de Paris) ----------

// Instant (ms UTC) de minuit, heure de Paris, au jour donné.
export function parisMidnightMs(date) {
  const [y, m, d] = date.split("-").map(Number);
  const asUtc = Date.UTC(y, m - 1, d);
  // Décalage Paris à cet instant (1 h ou 2 h) : on corrige une fois, puis on revérifie.
  let t = asUtc - 3600000;
  for (let i = 0; i < 2; i++) {
    const p = parisParts(t);
    const [py, pm, pd] = p.date.split("-").map(Number);
    const wall = Date.UTC(py, pm - 1, pd, p.hour, p.minute, p.second);
    t += asUtc - wall;
  }
  return t;
}

export function parisToday(nowMs = Date.now()) {
  return parisParts(nowMs).date;
}

export function hier(nowMs = Date.now()) {
  return addDays(parisToday(nowMs), -1);
}

export function heureParis(ms) {
  if (!Number.isFinite(ms)) return "";
  const p = parisParts(ms);
  const [, mo, d] = p.date.split("-");
  return `${d}/${mo} ${String(p.hour).padStart(2, "0")}h${String(p.minute).padStart(2, "0")}`;
}

// ---------- Réservations ----------

function normCode(v) {
  return String(v ?? "").replace(/\s+/g, "").trim();
}

// Une ligne par appartement arrivé le jour donné (une résa multi-unité donne plusieurs lignes).
// Seuls les clients (statut new/modified) : un séjour propriétaire n'a pas de code à vérifier.
export function lignesArrivees(raw, date) {
  const out = [];
  for (const rv of raw) {
    if (!isConfirmed(rv)) continue;
    if (String(rv.arrivalDate || "").slice(0, 10) !== date) continue;
    const ids = apartmentIdsOf(rv);
    const base = {
      reservationId: String(rv.id ?? ""),
      client: rv.guestName || [rv.guestFirstName, rv.guestLastName].filter(Boolean).join(" ") || "—",
      ota: otaOf(rv),
      arrivee: String(rv.arrivalDate || "").slice(0, 10),
      depart: String(rv.departureDate || "").slice(0, 10),
      code: normCode(rv.doorCode),
    };
    if (!ids.length) {
      out.push({ ...base, appartementId: "", appartement: rv.listingName || "Appartement non résolu", unitNumber: "", residence: "Autre" });
      continue;
    }
    for (const id of ids) {
      const a = APARTMENTS[id];
      out.push({ ...base, appartementId: id, appartement: a.appartement, unitNumber: a.unitNumber, residence: a.residence });
    }
  }
  const ordre = { Belleville: 0, Villiers: 1, Lantiez: 2 };
  return out.sort((a, b) => ((ordre[a.residence] ?? 9) - (ordre[b.residence] ?? 9))
    || String(a.unitNumber).localeCompare(String(b.unitNumber), undefined, { numeric: true }));
}

// Quel système de serrure pour cette ligne ?
export function systemeDe(l) {
  if (l.residence === "Belleville" && l.appartementId !== DEEP_ID) return "igloohome";
  if (["Villiers", "Lantiez"].includes(l.residence) || l.appartementId === DEEP_ID) return "Nuki";
  return null;
}

// ---------- Statuts ----------

export const STATUTS = {
  ok: "Code activé",
  alerte: "Code jamais utilisé",
  introuvable: "Code absent de la serrure",
  tentative: "Code refusé par la serrure",
  "a-verifier": "À vérifier",
  "sans-code": "Pas de code dans Hostaway",
  erreur: "Lecture impossible",
};
// Statuts qui demandent une action (affichés en rouge).
export const STATUTS_ALERTE = new Set(["alerte", "introuvable", "tentative"]);

function resultat(l, systeme, statut, detail, extra = {}) {
  // Code activé : jamais la valeur du code dans le résultat. Sinon le réceptionniste voit le
  // code donné au client (le même que dans Arrivées) pour vérifier une erreur de code.
  const { code, ...rest } = l;
  return { ...rest, systeme: systeme || "—", statut, libelle: STATUTS[statut], detail, aCode: Boolean(code),
    ...(statut !== "ok" && code ? { codeDonne: code } : {}), ...extra };
}

// ---------- Nuki ----------

const ROMAINS = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 };

// Serrure Nuki de l'appartement, d'après son nom (A3 = Lantiez A3 ; « Villiers III » ou
// « Villiers 8 new » = V3 / V8). Une porte commune (« INTER ») n'est pas celle de l'appartement.
export function serrureDeLAppartement(nomSerrure, l) {
  const n = String(nomSerrure || "").trim();
  if (l.appartementId === DEEP_ID) return /deep|lrlb/i.test(n);
  if (/inter/i.test(n)) return false;
  const unit = String(l.unitNumber || "").toUpperCase();
  if (l.residence === "Lantiez") return n.toUpperCase().replace(/\s+/g, "") === unit;
  if (l.residence === "Villiers") {
    const m = /^villiers\s+(.*)$/i.exec(n);
    if (!m) return false;
    const reste = m[1].trim();
    const rom = /^([IVX]+)\b/.exec(reste);
    const num = rom && ROMAINS[rom[1].toUpperCase()] ? ROMAINS[rom[1].toUpperCase()] : Number((/(\d+)/.exec(reste) || [])[1]);
    return Number.isFinite(num) && `V${num}` === unit;
  }
  return false;
}

// Codes partagés (code d'entrée de l'immeuble, secours, ménage) : leur utilisation ne
// prouve pas que le client est venu.
const NOM_PARTAGE = /code d.?entr|secours|m[ée]nage|admin|staff|personnel/i;

// serrures : réponse GET /smartlock ; auths : GET /smartlock/auth?types=13 (avec code) ;
// lireJournal(smartlockId, authId, fromIso) -> entrées du journal (best-effort).
export async function verifierNuki(l, { serrures, auths, lireJournal, debutMs }) {
  const parId = new Map((serrures || []).map(s => [String(s.smartlockId), s]));
  const candidats = (auths || []).filter(a => a.type === 13 && normCode(a.code) === l.code);
  if (!candidats.length) {
    return resultat(l, "Nuki", "introuvable", "Aucun code clavier Nuki ne porte le code de la réservation : le client n'a pas pu l'utiliser (code non créé, supprimé ou différent).");
  }
  const nomSerrure = a => String(parId.get(String(a.smartlockId))?.name || a.smartlockId).trim();
  const partage = candidats.some(a => NOM_PARTAGE.test(String(a.name || ""))) || new Set(candidats.map(a => a.smartlockId)).size > 3;
  const surAppart = candidats.filter(a => serrureDeLAppartement(nomSerrure(a), l));
  const serrureTexte = [...new Set(candidats.map(nomSerrure))].join(", ");
  const desactive = candidats.every(a => a.enabled === false);

  // 1) Date de dernière utilisation donnée par Nuki.
  const utilises = candidats
    .map(a => ({ a, t: Date.parse(a.lastActiveDate || "") }))
    .filter(x => Number.isFinite(x.t) && x.t >= debutMs)
    .sort((x, y) => x.t - y.t);
  let preuve = utilises.length ? { quand: utilises[0].t, ou: nomSerrure(utilises[0].a), source: "dernière utilisation Nuki" } : null;

  // 2) Sinon, journal de chaque serrure qui porte le code (ouverture réussie avec ce code).
  let journalIncomplet = false;
  if (!preuve && lireJournal) {
    for (const a of candidats) {
      try {
        const logs = await lireJournal(String(a.smartlockId), String(a.id), new Date(debutMs).toISOString());
        const ok = (logs || []).filter(x => String(x.authId || "") === String(a.id) && x.state === 0 && [1, 3, 5].includes(Number(x.action)))
          .map(x => Date.parse(x.date)).filter(t => Number.isFinite(t) && t >= debutMs).sort((p, q) => p - q);
        if (ok.length) { preuve = { quand: ok[0], ou: nomSerrure(a), source: "journal de la serrure" }; break; }
      } catch { journalIncomplet = true; }
    }
  }

  const extra = { serrure: serrureTexte, codeSurLaPorte: surAppart.length > 0 };
  if (partage) {
    return resultat(l, "Nuki", "a-verifier", `Le code de la réservation est aussi un code partagé (${candidats.map(a => String(a.name || "").trim()).filter(Boolean).join(", ")}) : son utilisation ne prouve pas l'arrivée du client.`
      + (preuve ? ` Dernière utilisation : ${heureParis(preuve.quand)} (${preuve.ou}).` : ""), extra);
  }
  if (preuve) {
    return resultat(l, "Nuki", "ok", `Utilisé le ${heureParis(preuve.quand)} sur ${preuve.ou}.`
      + (surAppart.length ? "" : " Attention : le code n'est pas sur la serrure de l'appartement."), { ...extra, utiliseLe: new Date(preuve.quand).toISOString() });
  }
  const horsLigne = candidats.map(a => parId.get(String(a.smartlockId))).filter(s => s && s.serverState !== 0).map(s => String(s.name || "").trim());
  if (horsLigne.length) {
    return resultat(l, "Nuki", "a-verifier", `Aucune utilisation remontée, mais serrure hors ligne (${[...new Set(horsLigne)].join(", ")}) : son journal n'est peut-être pas à jour.`, extra);
  }
  if (journalIncomplet) {
    return resultat(l, "Nuki", "a-verifier", "Aucune utilisation indiquée par Nuki, et le journal de la serrure n'a pas pu être lu.", extra);
  }
  return resultat(l, "Nuki", "alerte", `Code présent sur ${serrureTexte}${desactive ? " (désactivé)" : ""}, jamais utilisé depuis le jour d'arrivée.`
    + (surAppart.length ? "" : " Le code n'est pas sur la serrure de l'appartement."), extra);
}

// ---------- igloohome ----------

const NON_OUVERTURE = /CREATE|DELETE|EDIT|UPDATE|SET_|SYNC|ADD_|REMOVE/i;
const ECHEC = /FAIL|INVALID|WRONG|ERROR|DENIED|REJECT|INCORRECT/i;

function eventMsIgloo(e) {
  for (const k of ["activityTimeAt", "localActionAt", "activityTime", "timestamp", "time", "createdAt"]) {
    const v = e?.[k];
    if (v === undefined || v === null || v === "") continue;
    const t = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  return null;
}

function echecIgloo(e) {
  const x = e && typeof e.extra === "object" && e.extra ? e.extra : {};
  const res = (Array.isArray(x.unlockResult) ? x.unlockResult : [x.unlockResult]).filter(v => v !== undefined && v !== null);
  return ECHEC.test(String(e?.activityType || "")) || res.some(v => ECHEC.test(String(v)) || v === false);
}

// deviceParAppart : { [appartementId]: { id, nom } } (correspondance de l'Espace admin) ;
// lireActivite(deviceId, fromMs) -> { evenements, pageSuivanteRestante, debutAtteint }.
export async function verifierIgloo(l, { deviceParAppart, lireActivite, debutMs }) {
  const dev = deviceParAppart?.[l.appartementId];
  if (!dev) {
    return resultat(l, "igloohome", "erreur", "Aucune serrure igloohome attribuée à cet appartement (Espace admin > Réglages > Correspondance).");
  }
  let act;
  try {
    act = await lireActivite(dev.id, debutMs);
  } catch (e) {
    return resultat(l, "igloohome", "erreur", `Historique illisible : ${e.message}`, { serrure: dev.nom || dev.id });
  }
  const evs = (act?.evenements || []).filter(e => { const t = eventMsIgloo(e); return t === null || t >= debutMs; });
  const avecPin = evs.filter(e => normCode(e?.pin) && normCode(e.pin) === l.code && !NON_OUVERTURE.test(String(e.activityType || "")));
  const reussis = avecPin.filter(e => !echecIgloo(e)).map(e => ({ e, t: eventMsIgloo(e) })).sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
  const extra = { serrure: dev.nom || dev.id };
  if (reussis.length) {
    const p = reussis[0];
    return resultat(l, "igloohome", "ok", `Utilisé le ${heureParis(p.t)} (${libelleType(p.e.activityType).toLowerCase()}).`,
      { ...extra, utiliseLe: Number.isFinite(p.t) ? new Date(p.t).toISOString() : null, typeEvenement: String(p.e.activityType || "") });
  }
  if (avecPin.length) {
    const t = eventMsIgloo(avecPin[0]);
    return resultat(l, "igloohome", "tentative", `Le code a été tapé (${heureParis(t)}) mais la serrure l'a refusé (${libelleType(avecPin[0].activityType).toLowerCase()}).`,
      { ...extra, typeEvenement: String(avecPin[0].activityType || "") });
  }
  if (act?.pageSuivanteRestante && !act?.debutAtteint) {
    return resultat(l, "igloohome", "a-verifier", "Code non trouvé dans la partie lue de l'historique, mais l'historique n'a pas pu être lu jusqu'au jour d'arrivée.", extra);
  }
  return resultat(l, "igloohome", "alerte", `Aucune utilisation du code sur ${dev.nom || dev.id} depuis le jour d'arrivée (${evs.length} événement(s) lus).`, extra);
}

// Appartement -> serrure igloohome, d'après la correspondance de l'Espace admin.
export function inverserCorrespondance(mapping) {
  const out = {};
  for (const [id, m] of Object.entries(mapping || {})) {
    if (!m || !m.cible || m.cible === CIBLE_IGNORER || m.cible === CIBLE_COMMUN) continue;
    out[String(m.cible)] = { id, nom: m.nom || id };
  }
  return out;
}

// ---------- Orchestration ----------

async function parPaquets(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  });
  await Promise.all(workers);
  return out;
}

// lignes : lignesArrivees(...) ; nuki : { serrures, auths, lireJournal } | { erreur } ;
// igloo : { deviceParAppart, lireActivite } | { erreur }.
export async function verifierNoShow({ lignes, date, nuki, igloo }) {
  const debutMs = parisMidnightMs(date);
  // Une lecture d'historique igloohome par serrure, partagée entre les lignes.
  const cacheIgloo = new Map();
  const iglooPartage = igloo && !igloo.erreur ? {
    ...igloo,
    lireActivite: (id, from) => {
      if (!cacheIgloo.has(id)) cacheIgloo.set(id, igloo.lireActivite(id, from));
      return cacheIgloo.get(id);
    },
  } : igloo;
  return parPaquets(lignes, 4, async l => {
    const sys = systemeDe(l);
    if (!sys) return resultat(l, null, "erreur", "Logement hors Belleville, Villiers et Lantiez, ou appartement non résolu dans Hostaway.");
    if (!l.code) return resultat(l, sys, "sans-code", "La réservation n'a pas de code d'entrée dans Hostaway : vérifier comment le client est entré.");
    if (sys === "Nuki") {
      if (!nuki || nuki.erreur) return resultat(l, sys, "erreur", `Nuki illisible : ${nuki?.erreur || "non configuré"}`);
      return verifierNuki(l, { ...nuki, debutMs });
    }
    if (!iglooPartage || iglooPartage.erreur) return resultat(l, sys, "erreur", `igloohome illisible : ${iglooPartage?.erreur || "non configuré"}`);
    return verifierIgloo(l, { ...iglooPartage, debutMs });
  });
}

// ---------- Suivi par le réceptionniste (mikhael, 2026-12-05) ----------
//
// Chaque jour, le réceptionniste en poste voit tous les codes non activés (tout statut autre
// que « Code activé ») et tranche : vrai no show, ou client bien présent (erreur de code,
// il est entré autrement). Une ligne reste « à traiter » tant que personne n'a tranché.

export const DECISIONS_NS = {
  "no-show": "No show confirmé",
  present: "Client présent (erreur de code ou autre accès)",
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,30}$/;

export function cleLigne(date, r) {
  return `${date}:${r.reservationId}:${r.appartementId || "x"}`;
}

export function validerCle(cle) {
  const [d, id, apt, ...reste] = String(cle || "").split(":");
  return !reste.length && DATE_RE.test(d) && ID_RE.test(id || "") && ID_RE.test(apt || "");
}

// suivi : { decisions: { [cle]: { statut, note, par, le } } }
export function appliquerDecisionNS(suivi, { cle, statut, note, par }, nowIso = new Date().toISOString()) {
  if (!validerCle(cle)) throw new Error("Ligne inconnue.");
  const out = { decisions: { ...((suivi && suivi.decisions) || {}) } };
  if (!statut) { delete out.decisions[cle]; return out; }
  if (!DECISIONS_NS[statut]) throw new Error("Décision inconnue.");
  const qui = String(par || "").trim().slice(0, 40);
  if (!qui) throw new Error("Indique qui valide (prénom).");
  out.decisions[cle] = { statut, note: String(note || "").trim().slice(0, 300), par: qui, le: nowIso };
  // On ne garde que 120 jours de décisions.
  const limite = new Date(Date.parse(nowIso) - 120 * 86400000).toISOString().slice(0, 10);
  for (const k of Object.keys(out.decisions)) if (k.slice(0, 10) < limite) delete out.decisions[k];
  return out;
}

// parDate : { [date]: résultat enregistré } ; renvoie les lignes non activées, avec leur décision.
export function lignesASuivre(parDate, decisions = {}) {
  const out = [];
  for (const [date, res] of Object.entries(parDate || {})) {
    for (const r of (res && res.resultats) || []) {
      if (r.statut === "ok") continue;
      const cle = cleLigne(date, r);
      out.push({ ...r, date, cle, decision: decisions[cle] || null });
    }
  }
  return out.sort((a, b) => (a.decision ? 1 : 0) - (b.decision ? 1 : 0) || b.date.localeCompare(a.date)
    || String(a.unitNumber).localeCompare(String(b.unitNumber), undefined, { numeric: true }));
}
