// lib/stocksConso.js
// État des stocks et analyse de consommation (onglet Gestion des stocks).
// Code commun navigateur / serveur, sans dépendance.
//
// Déroulé voulu par mikhael (05/12/2026) :
//   1. on saisit l'état actuel des stocks de toutes les résidences (le réceptionniste
//      peut le faire) : c'est un « comptage » daté ;
//   2. ensuite seulement on gère les commandes : la page déduit du stock ce qu'il faut
//      commander ; les livraisons sont enregistrées comme « réceptions ».
//
// Dotation (mikhael, 05/12/2026) : PAR RÉSERVATION ET PAR PERSONNE, pas par nuit
// (1 capsule, 1 sucrette, 1 thé par personne et par réservation). Seuls les articles
// qui ont une « dose » sont comparés aux réservations ; les autres (gel douche en
// bidons de 10 L…) n'ont qu'un stock et un seuil d'alerte facultatif.
//
// Entre deux comptages A puis B d'un article :
//   réel  = stock(A) + reçu sur [A ; B[ − stock(B)
//   prévu = personnes arrivées sur [A ; B[ × dose
// Les arrivées et livraisons du jour B ne sont pas comptées dans la période : le stock
// de B est compté avant elles.

// Version du format enregistré (voir normaliserStock).
export const VERSION_STOCK = 2;
export const SEUIL_ECART = 0.10; // ±10 % : « conforme »
export const JOURS_PREVISION = 30;
export const MAX_PRODUITS = 300;
export const MAX_COMPTAGES = 1000;
export const MAX_RECEPTIONS = 5000;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[a-z0-9_-]{1,40}$/i;

function texte(v, max) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
}
export function nombre(v, { min = 0, max = 1e7, entier = false } = {}) {
  if (v === "" || v == null) return null;
  const n = Number(String(v).replace(",", "."));
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return entier ? Math.round(n) : Math.round(n * 1000) / 1000;
}

export class SaisieError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ---------- Normalisation ----------

export function normaliserProduit(p, residences) {
  const src = p && typeof p === "object" ? p : {};
  const dose = nombre(src.dose, { min: 0, max: 100 });
  return {
    id: ID.test(String(src.id || "")) ? String(src.id) : "",
    residence: residences.includes(src.residence) ? src.residence : residences[0],
    nom: texte(src.nom, 80),
    unite: texte(src.unite, 30) || "unité",
    dose: dose && dose > 0 ? dose : null,
    parColis: nombre(src.parColis, { min: 1, max: 100000, entier: true }),
    seuil: nombre(src.seuil, { min: 0, max: 1e6, entier: true }),
  };
}

export function normaliserComptage(c, idsProduits) {
  const src = c && typeof c === "object" ? c : {};
  const quantites = {};
  const q = src.quantites && typeof src.quantites === "object" ? src.quantites : {};
  for (const [pid, v] of Object.entries(q)) {
    if (!idsProduits.has(pid)) continue;
    const n = nombre(v, { max: 1e6, entier: true });
    if (n != null) quantites[pid] = n;
  }
  return {
    id: ID.test(String(src.id || "")) ? String(src.id) : "",
    date: DAY.test(String(src.date || "")) ? String(src.date) : "",
    par: texte(src.par, 40),
    quantites,
  };
}

export function normaliserReception(r, idsProduits) {
  const src = r && typeof r === "object" ? r : {};
  return {
    id: ID.test(String(src.id || "")) ? String(src.id) : "",
    date: DAY.test(String(src.date || "")) ? String(src.date) : "",
    produitId: idsProduits.has(String(src.produitId)) ? String(src.produitId) : "",
    quantite: nombre(src.quantite, { min: 1, max: 1e6, entier: true }),
    par: texte(src.par, 40),
  };
}

// Données complètes et sûres. Accepte aussi l'ancien format (suivis + points, PR #91).
export function normaliserStock(d, residences) {
  const src = d && typeof d === "object" ? d : {};
  let produits = Array.isArray(src.produits) ? src.produits : null;
  let comptages = Array.isArray(src.comptages) ? src.comptages : [];
  const receptions = Array.isArray(src.receptions) ? [...src.receptions] : [];
  if (!produits && Array.isArray(src.suivis)) {
    // Ancien format (PR #91) : il ne contenait que café, sucrette et thé. On garde la
    // liste complète proposée au départ, complétée / remplacée par ces suivis (même id).
    // Un point = comptage du jour + quantité commandée, comptée reçue ce jour-là.
    const parId = new Map(PRODUITS_DEPART.map(p => [p.id, p]));
    for (const s of src.suivis) if (s && s.id) parId.set(String(s.id), { ...(parId.get(String(s.id)) || {}), ...s });
    produits = [...parId.values()];
    const parDate = {};
    for (const s of src.suivis) for (const p of s.points || []) {
      if (!DAY.test(p.date || "")) continue;
      (parDate[p.date] = parDate[p.date] || {})[s.id] = p.stock;
      if (Number(p.commande) > 0) receptions.push({ id: "r" + p.id, date: p.date, produitId: s.id, quantite: p.commande, par: "admin" });
    }
    comptages = Object.entries(parDate).map(([date, quantites]) => ({ id: "m" + date.replace(/-/g, ""), date, par: "admin", quantites }));
  }
  if (!produits) produits = PRODUITS_DEPART;
  else if (src.v !== VERSION_STOCK) {
    // Écrit avant la version 2 (PR #91 / #93) : la liste n'avait que 3 articles par erreur.
    // On y remet les articles proposés au départ qui manquent ; ensuite seul l'admin décide.
    const presents = new Set(produits.map(p => p && String(p.id)));
    produits = [...produits, ...PRODUITS_DEPART.filter(p => !presents.has(p.id))];
  }
  const ps = produits.map(p => normaliserProduit(p, residences)).filter(p => p.id && p.nom);
  const ids = new Set(ps.map(p => p.id));
  return {
    produits: ps,
    comptages: comptages.map(c => normaliserComptage(c, ids)).filter(c => c.id && c.date).sort((a, b) => a.date.localeCompare(b.date)),
    receptions: receptions.map(r => normaliserReception(r, ids)).filter(r => r.id && r.date && r.produitId && r.quantite).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

// ---------- Opérations ----------

function nouvelId(prefixe, liste) {
  const pris = new Set(liste.map(x => x.id));
  let id;
  do { id = prefixe + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); } while (pris.has(id));
  return id;
}

// Saisies ouvertes au personnel (code d'accès) : comptage et réception.
export const OPS_PERSONNEL = ["comptage", "reception"];

// Applique une opération ; renvoie un NOUVEL état { produits, comptages, receptions }.
// aujourdhui : AAAA-MM-JJ (Paris). admin : seul l'admin choisit la date, gère les
// articles et supprime une saisie.
export function appliquerStock(etat, op, { residences, aujourdhui, admin }) {
  const { produits, comptages, receptions } = etat;
  const ids = new Set(produits.map(p => p.id));
  const date = admin && DAY.test(String(op.date || "")) && op.date <= aujourdhui ? op.date : aujourdhui;
  switch (op.op) {
    case "comptage": {
      const c = normaliserComptage({ id: "x", date, par: op.par, quantites: op.quantites }, ids);
      if (!Object.keys(c.quantites).length) throw new SaisieError("Aucune quantité saisie.");
      if (!c.par) throw new SaisieError("Indique qui a compté.");
      // Même jour : on complète / corrige le comptage existant.
      const i = comptages.findIndex(x => x.date === c.date);
      if (i >= 0) {
        const fusion = { ...comptages[i], par: c.par, quantites: { ...comptages[i].quantites, ...c.quantites } };
        return { ...etat, comptages: comptages.map((x, j) => (j === i ? fusion : x)) };
      }
      if (comptages.length >= MAX_COMPTAGES) throw new SaisieError("Trop de comptages enregistrés.");
      return { ...etat, comptages: [...comptages, { ...c, id: nouvelId("k", comptages) }].sort((a, b) => a.date.localeCompare(b.date)) };
    }
    case "reception": {
      const r = normaliserReception({ id: "x", date, produitId: op.produitId, quantite: op.quantite, par: op.par }, ids);
      if (!r.produitId) throw new SaisieError("Article inconnu.");
      if (!r.quantite) throw new SaisieError("Indique la quantité reçue.");
      if (!r.par) throw new SaisieError("Indique qui a reçu la livraison.");
      if (receptions.length >= MAX_RECEPTIONS) throw new SaisieError("Trop de réceptions enregistrées.");
      return { ...etat, receptions: [...receptions, { ...r, id: nouvelId("r", receptions) }].sort((a, b) => a.date.localeCompare(b.date)) };
    }
    default:
      break;
  }
  if (!admin) throw new SaisieError("Réservé à l'admin.", 403);
  switch (op.op) {
    case "produit_ajouter": {
      const p = normaliserProduit({ ...(op.produit || {}), id: "x" }, residences);
      if (!p.nom) throw new SaisieError("Indique le nom de l'article.");
      if (produits.length >= MAX_PRODUITS) throw new SaisieError("Trop d'articles.");
      return { ...etat, produits: [...produits, { ...p, id: nouvelId("p", produits) }] };
    }
    case "produit_modifier": {
      const i = produits.findIndex(p => p.id === op.id);
      if (i < 0) throw new SaisieError("Article introuvable (déjà supprimé ?).", 409);
      const p = normaliserProduit({ ...produits[i], ...(op.produit || {}), id: produits[i].id }, residences);
      if (!p.nom) throw new SaisieError("Indique le nom de l'article.");
      return { ...etat, produits: produits.map((x, j) => (j === i ? p : x)) };
    }
    case "produit_supprimer": {
      if (!ids.has(op.id)) throw new SaisieError("Article introuvable (déjà supprimé ?).", 409);
      return {
        produits: produits.filter(p => p.id !== op.id),
        comptages: comptages.map(c => { const q = { ...c.quantites }; delete q[op.id]; return { ...c, quantites: q }; }),
        receptions: receptions.filter(r => r.produitId !== op.id),
      };
    }
    case "comptage_supprimer": {
      if (!comptages.some(c => c.id === op.id)) throw new SaisieError("Comptage introuvable.", 409);
      return { ...etat, comptages: comptages.filter(c => c.id !== op.id) };
    }
    case "reception_supprimer": {
      if (!receptions.some(r => r.id === op.id)) throw new SaisieError("Réception introuvable.", 409);
      return { ...etat, receptions: receptions.filter(r => r.id !== op.id) };
    }
    default:
      throw new SaisieError("Opération inconnue.");
  }
}

// ---------- Calcul ----------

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

export function addDays(date, n) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const recuEntre = (receptions, pid, debut, fin) =>
  receptions.reduce((t, r) => t + (r.produitId === pid && r.date >= debut && (fin == null || r.date < fin) ? r.quantite : 0), 0);

// Analyse d'un article. aujourdhui : AAAA-MM-JJ. sejours : [] si pas de dose.
export function analyserProduit(produit, { comptages, receptions }, sejours, aujourdhui, jours = JOURS_PREVISION) {
  const pts = comptages.filter(c => c.quantites[produit.id] != null).map(c => ({ date: c.date, stock: c.quantites[produit.id], par: c.par }));
  const periodes = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const recu = recuEntre(receptions, produit.id, a.date, b.date);
    const reel = a.stock + recu - b.stock;
    const per = { du: a.date, au: b.date, recu, reel };
    if (produit.dose) {
      const { personnes, reservations } = personnesEntre(sejours, produit.residence, a.date, b.date);
      const prevu = Math.round(personnes * produit.dose * 100) / 100;
      const ecart = Math.round((reel - prevu) * 100) / 100;
      const ecartRatio = prevu > 0 ? ecart / prevu : null;
      Object.assign(per, {
        personnes, reservations, prevu, ecart, ecartRatio,
        parPersonne: personnes > 0 ? Math.round((reel / personnes) * 100) / 100 : null,
        verdict: prevu > 0 ? verdict(ecartRatio) : (reel > 0 ? "plus" : "inconnu"),
      });
    }
    periodes.push(per);
  }
  const dernier = pts[pts.length - 1] || null;
  if (!dernier) return { compte: null, periodes, statut: "inconnu", aCommander: 0 };

  // Stock estimé aujourd'hui : dernier comptage + livraisons depuis − consommation prévue depuis.
  const recuDepuis = recuEntre(receptions, produit.id, dernier.date, null);
  let consoDepuis = 0, prevision = null, moyenneReelle = null;
  if (produit.dose) {
    const avecPers = periodes.filter(p => p.personnes > 0);
    const totPers = avecPers.reduce((t, p) => t + p.personnes, 0);
    moyenneReelle = totPers > 0 ? Math.round((avecPers.reduce((t, p) => t + p.reel, 0) / totPers) * 100) / 100 : null;
    consoDepuis = Math.round(personnesEntre(sejours, produit.residence, dernier.date, aujourdhui).personnes * produit.dose);
  }
  const stockEstime = dernier.stock + recuDepuis - consoDepuis;
  if (produit.dose) {
    const fin = addDays(aujourdhui, jours);
    const avenir = personnesEntre(sejours, produit.residence, aujourdhui, fin);
    const parPers = moyenneReelle != null && moyenneReelle > produit.dose ? moyenneReelle : produit.dose;
    prevision = { jusquau: fin, jours, personnes: avenir.personnes, reservations: avenir.reservations, parPersonne: parPers, besoin: Math.ceil(avenir.personnes * parPers) };
  }
  const manqueBesoin = prevision ? Math.max(0, prevision.besoin - stockEstime) : 0;
  const sousSeuil = produit.seuil != null && stockEstime <= produit.seuil;
  // À commander : couvrir le besoin des 30 jours ; sous le seuil, remonter au double du seuil.
  let aCommander = manqueBesoin;
  if (sousSeuil) aCommander = Math.max(aCommander, produit.seuil * 2 - stockEstime);
  aCommander = Math.max(0, Math.ceil(aCommander));
  return {
    compte: dernier, recuDepuis, consoDepuis, stockEstime, moyenneReelle, prevision, periodes,
    aCommander, colis: aCommander && produit.parColis ? Math.ceil(aCommander / produit.parColis) : null,
    statut: aCommander > 0 ? "a_commander" : "ok",
  };
}

// Date à partir de laquelle lire les réservations (articles avec dose seulement).
export function premiereDateDose(produits, comptages) {
  const avecDose = new Set(produits.filter(p => p.dose).map(p => p.id));
  for (const c of comptages) if (Object.keys(c.quantites).some(id => avecDose.has(id))) return c.date;
  return null;
}

// ---------- Articles proposés au départ ----------
// Belleville, repris des commandes récurrentes de l'Excel. Doses : règle du 05/12
// (café, sucrette, thé). Gel douche et shampoing en bidons muraux de 10 L : pas de dose.
// Lantiez et Villiers : à compléter par l'admin.
export const PRODUITS_DEPART = [
  { id: "c-bel-cafe", residence: "Belleville", nom: "Capsule café", unite: "capsule", dose: 1 },
  { id: "c-bel-sucre", residence: "Belleville", nom: "Sucrette", unite: "sucrette", dose: 1 },
  { id: "c-bel-the", residence: "Belleville", nom: "Sachet de thé", unite: "sachet", dose: 1 },
  { id: "p-bel-pq", residence: "Belleville", nom: "Papier toilette", unite: "rouleau" },
  { id: "p-bel-sac50", residence: "Belleville", nom: "Sac poubelle 50 L", unite: "rouleau" },
  { id: "p-bel-sac20", residence: "Belleville", nom: "Sac poubelle 20 L", unite: "rouleau" },
  { id: "p-bel-vaisselle", residence: "Belleville", nom: "Liquide vaisselle", unite: "bouteille" },
  { id: "p-bel-eponge", residence: "Belleville", nom: "Éponge vaisselle", unite: "éponge" },
  { id: "p-bel-lessive", residence: "Belleville", nom: "Lessive en tablettes", unite: "boîte" },
  { id: "p-bel-deso", residence: "Belleville", nom: "Désodorisant", unite: "bombe" },
  { id: "p-bel-geldouche", residence: "Belleville", nom: "Gel douche", unite: "bidon 10 L" },
  { id: "p-bel-shampoing", residence: "Belleville", nom: "Shampoing", unite: "bidon 10 L" },
  { id: "p-bel-toner", residence: "Belleville", nom: "Toner imprimante HP 1536dnf", unite: "cartouche" },
];
