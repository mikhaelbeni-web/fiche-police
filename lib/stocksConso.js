// lib/stocksConso.js
// Analyse de consommation des consommables (onglet Gestion des stocks).
// Code commun navigateur / serveur, sans dépendance.
//
// Règle de l'hôtel (mikhael, 05/12/2026) : la dotation se fait PAR RÉSERVATION ET
// PAR PERSONNE, pas par nuit. Une réservation de 3 personnes reçoit 3 capsules,
// 3 sucrettes, 3 thés, qu'elle reste 1 ou 10 nuits.
//
// Un « suivi » = un consommable d'une résidence, avec sa dose par personne.
// À chaque commande, l'admin enregistre un « point » : le stock compté ce jour-là
// et la quantité commandée. Entre deux points A puis B :
//   réel    = stock(A) + commandé(A) − stock(B)       (la commande de A est arrivée avant B)
//   prévu   = personnes arrivées entre A (inclus) et B (exclu) × dose
//   écart   = réel − prévu
// Les arrivées du jour B ne comptent pas encore : le stock de B est compté avant
// qu'elles aient consommé quoi que ce soit (arrivées à partir de 15 h).

export const SEUIL_ECART = 0.10; // ±10 % : « conforme »
export const JOURS_PREVISION = 30;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[a-z0-9_-]{1,40}$/i;

function texte(v, max) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
}
function nombre(v, { min = 0, max = 1e7, entier = false } = {}) {
  if (v === "" || v == null) return null;
  const n = Number(String(v).replace(",", "."));
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return entier ? Math.round(n) : Math.round(n * 1000) / 1000;
}

export function normaliserPoint(p) {
  const src = p && typeof p === "object" ? p : {};
  return {
    id: ID.test(String(src.id || "")) ? String(src.id) : "",
    date: DAY.test(String(src.date || "")) ? String(src.date) : "",
    stock: nombre(src.stock, { entier: true }),
    commande: nombre(src.commande, { entier: true }) || 0,
    note: texte(src.note, 200),
  };
}

export function normaliserSuivi(s, residences) {
  const src = s && typeof s === "object" ? s : {};
  const points = (Array.isArray(src.points) ? src.points : [])
    .map(normaliserPoint).filter(p => p.id && p.date && p.stock != null)
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    id: ID.test(String(src.id || "")) ? String(src.id) : "",
    residence: residences.includes(src.residence) ? src.residence : residences[0],
    nom: texte(src.nom, 80),
    unite: texte(src.unite, 30) || "unité",
    dose: nombre(src.dose, { min: 0, max: 100 }) ?? 1,
    parColis: nombre(src.parColis, { min: 1, max: 100000, entier: true }),
    points,
  };
}

// Personnes arrivées dans une résidence sur [debut ; fin[ (dates AAAA-MM-JJ).
// sejours : [{ residence, arrivee, personnes }], une ligne par réservation.
export function personnesEntre(sejours, residence, debut, fin) {
  let personnes = 0, reservations = 0;
  for (const s of sejours) {
    if (s.residence !== residence || s.arrivee < debut || s.arrivee >= fin) continue;
    personnes += s.personnes;
    reservations += 1;
  }
  return { personnes, reservations };
}

export function verdict(ecartRatio) {
  if (ecartRatio == null) return "inconnu";
  if (ecartRatio > SEUIL_ECART) return "plus";
  if (ecartRatio < -SEUIL_ECART) return "moins";
  return "conforme";
}

function addDays(date, n) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Analyse complète d'un suivi. aujourdhui : AAAA-MM-JJ.
export function analyserSuivi(suivi, sejours, aujourdhui, jours = JOURS_PREVISION) {
  const pts = suivi.points;
  const periodes = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const { personnes, reservations } = personnesEntre(sejours, suivi.residence, a.date, b.date);
    const prevu = Math.round(personnes * suivi.dose * 100) / 100;
    const reel = a.stock + a.commande - b.stock;
    const ecart = Math.round((reel - prevu) * 100) / 100;
    const ecartRatio = prevu > 0 ? ecart / prevu : null;
    periodes.push({
      du: a.date, au: b.date, reservations, personnes, prevu, reel, ecart, ecartRatio,
      parPersonne: personnes > 0 ? Math.round((reel / personnes) * 100) / 100 : null,
      verdict: prevu > 0 ? verdict(ecartRatio) : (reel > 0 ? "plus" : "inconnu"),
    });
  }
  const totPers = periodes.reduce((t, p) => t + p.personnes, 0);
  const totReel = periodes.reduce((t, p) => t + p.reel, 0);
  // Moyenne réelle par personne, sur toutes les périodes ; à défaut la dose prévue.
  const moyenneReelle = totPers > 0 ? Math.round((totReel / totPers) * 100) / 100 : null;

  const dernier = pts[pts.length - 1] || null;
  let prevision = null;
  if (dernier) {
    // Consommation depuis le dernier point, estimée avec la dose prévue.
    const depuis = personnesEntre(sejours, suivi.residence, dernier.date, aujourdhui);
    const stockEstime = Math.round(dernier.stock + dernier.commande - depuis.personnes * suivi.dose);
    const fin = addDays(aujourdhui, jours);
    const avenir = personnesEntre(sejours, suivi.residence, aujourdhui, fin);
    const parPers = moyenneReelle != null && moyenneReelle > 0 ? Math.max(moyenneReelle, suivi.dose) : suivi.dose;
    const besoin = Math.ceil(avenir.personnes * parPers);
    const manque = Math.max(0, besoin - stockEstime);
    prevision = {
      jusquau: fin, jours, personnes: avenir.personnes, reservations: avenir.reservations,
      parPersonne: parPers, besoin, stockEstime, aCommander: manque,
      colis: suivi.parColis ? Math.ceil(manque / suivi.parColis) : null,
    };
  }
  return { periodes, moyenneReelle, prevision };
}

// Date du plus ancien point (pour savoir quelles réservations lire).
export function premiereDate(suivis) {
  let d = null;
  for (const s of suivis) for (const p of s.points) if (!d || p.date < d) d = p.date;
  return d;
}

// Suivis proposés au départ (règle donnée par mikhael le 05/12/2026), sans point.
export const SUIVIS_DEPART = [
  { id: "c-bel-cafe", residence: "Belleville", nom: "Capsule café", unite: "capsule", dose: 1 },
  { id: "c-bel-sucre", residence: "Belleville", nom: "Sucrette", unite: "sucrette", dose: 1 },
  { id: "c-bel-the", residence: "Belleville", nom: "Sachet de thé", unite: "sachet", dose: 1 },
];

function nouvelId(prefixe, pris) {
  let id;
  do { id = prefixe + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); } while (pris.has(id));
  return id;
}

// Opérations admin sur les suivis. Renvoie une NOUVELLE liste.
// Erreur : objet { message, status } levé via la classe fournie.
export function appliquerSuivi(suivis, op, residences, Err) {
  const trouve = id => {
    const i = suivis.findIndex(s => s.id === id);
    if (i < 0) throw new Err("Consommable introuvable (déjà supprimé ?).", 409);
    return i;
  };
  switch (op.op) {
    case "suivi_ajouter": {
      const s = normaliserSuivi({ ...(op.suivi || {}), id: "x", points: [] }, residences);
      if (!s.nom) throw new Err("Indique le nom du consommable.");
      return [...suivis, { ...s, id: nouvelId("c", new Set(suivis.map(x => x.id))) }];
    }
    case "suivi_modifier": {
      const i = trouve(op.id);
      const s = normaliserSuivi({ ...suivis[i], ...(op.suivi || {}), id: suivis[i].id, points: suivis[i].points }, residences);
      if (!s.nom) throw new Err("Indique le nom du consommable.");
      return suivis.map((x, j) => (j === i ? s : x));
    }
    case "suivi_supprimer": {
      const i = trouve(op.id);
      return suivis.filter((_, j) => j !== i);
    }
    case "point_ajouter": {
      const i = trouve(op.id);
      const p = normaliserPoint({ ...(op.point || {}), id: "x" });
      if (!p.date) throw new Err("Date du point invalide.");
      if (p.stock == null) throw new Err("Indique le stock compté.");
      const pris = new Set(suivis[i].points.map(x => x.id));
      const s = normaliserSuivi({ ...suivis[i], points: [...suivis[i].points, { ...p, id: nouvelId("p", pris) }] }, residences);
      return suivis.map((x, j) => (j === i ? s : x));
    }
    case "point_supprimer": {
      const i = trouve(op.id);
      const points = suivis[i].points.filter(p => p.id !== op.pointId);
      if (points.length === suivis[i].points.length) throw new Err("Point introuvable.", 409);
      return suivis.map((x, j) => (j === i ? { ...x, points } : x));
    }
    default:
      throw new Err("Opération inconnue.");
  }
}
