// lib/journal.js
// Journal d'activité « qui a fait quoi » : règles communes au navigateur et au serveur.
// Une entrée = une action : connexion, ajout, modification ou suppression d'une donnée.
// Le PRÉNOM n'est jamais fourni par la page : le serveur le tire du code saisi au verrou
// d'entrée (voir lib/journalStore.js, pages/api/journal.js).

export const TYPES = {
  connexion: "Connexion",
  "echec-connexion": "Code refusé",
  deconnexion: "Déconnexion",
  "connexion-admin": "Connexion admin",
  ajout: "Ajout",
  modification: "Modification",
  suppression: "Suppression",
  action: "Action",
};

// Libellés lisibles des collections Firestore et des zones serveur.
const ZONES = {
  cash_entries: "Espèces : saisies",
  cash_recoveries: "Espèces : récupérations",
  taxes_masquees: "Taxes de séjour : clients masqués",
  daily_checklist: "Check-list du jour",
  checklist_tasks_weekly: "Check-list : tâches de la semaine",
  checklist_tasks_morning: "Check-list : tâches du matin",
  checklist_tasks_afternoon: "Check-list : tâches de l'après-midi",
  staff_members: "Ancienne liste des prénoms",
  sinistres: "Sinistres",
  reclamations_gmail: "Réclamations Gmail",
  access_codes: "Codes d'accès",
  contacts: "Contacts",
  locker_bookings: "Consignes à bagages",
  shared_notes: "Notes de l'équipe",
  shift_reports: "Rapport de transition",
  linen_orders: "Linge : commandes",
  linen_receptions: "Linge : réceptions",
  linen_defects: "Linge : défauts",
  linen_used: "Linge : utilisé",
  linen_stock: "Linge : stock",
  linen_thresholds: "Linge : seuils",
  linen_prices: "Linge : prix",
  linen_settings: "Linge : réglages",
  linen_invoices: "Linge : factures",
  linen_invoice_pdfs: "Linge : factures PDF",
  linen_bordereaux: "Linge : bordereaux",
  extra_menages: "Ménages : ménages en plus",
  menages_masques: "Ménages : ménages masqués",
  factures_menage: "Ménages : factures",
  mapping_logements_facture: "Ménages : correspondance facture",
  notes_arrivees: "Arrivées : notes",
  heures_depart: "Ménages : heures de départ",
  incendie_verifications: "Sécurité incendie : vérifications",
  incendie_factures: "Sécurité incendie : factures",
  incendie_documents: "Sécurité incendie : documents",
  incendie_types: "Sécurité incendie : types de vérification",
  incendie_config: "Sécurité incendie : réglages",
  session: "Connexion au logiciel",
  stocks: "Gestion des stocks",
  noshow: "No show",
  utilisateurs: "Utilisateurs (admin)",
  nuki: "Serrures Nuki (admin)",
  igloohome: "Réglages igloohome (admin)",
};

export function libelleZone(collection) {
  if (!collection) return "";
  if (ZONES[collection]) return ZONES[collection];
  if (collection.startsWith("incendie")) return "Sécurité incendie";
  if (collection.startsWith("linen")) return "Linge";
  return collection;
}

const MAX_VAL = 300;

// Valeur → texte court lisible (déjà sérialisée en JSON simple).
export function texte(v) {
  if (v === undefined) return "";
  if (v === null) return "—";
  let s;
  if (typeof v === "string") s = v;
  else if (typeof v === "number" || typeof v === "boolean") s = String(v);
  else { try { s = JSON.stringify(v); } catch { s = String(v); } }
  return s.length > MAX_VAL ? `${s.slice(0, MAX_VAL)}… (${s.length} caractères)` : s;
}

function memeValeur(a, b) {
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return a === b; }
}

// Valeur d'un champ, y compris un chemin pointé (« tasks.abc.done »).
export function valeurChamp(obj, champ) {
  if (!obj || typeof obj !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, champ)) return obj[champ];
  return champ.split(".").reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), obj);
}

const MAX_CHANGEMENTS = 60;
const CONTEXTE = 40;

// Deux longs textes (notes de l'équipe…) : on ne garde que la partie qui a changé,
// avec un peu de contexte autour.
function extraitsDifferents(a, b) {
  let debut = 0;
  while (debut < a.length && debut < b.length && a[debut] === b[debut]) debut++;
  let fin = 0;
  while (fin < a.length - debut && fin < b.length - debut && a[a.length - 1 - fin] === b[b.length - 1 - fin]) fin++;
  const couper = (t) => {
    const d = Math.max(0, debut - CONTEXTE);
    const f = Math.min(t.length, t.length - fin + CONTEXTE);
    return (d > 0 ? "…" : "") + t.slice(d, f) + (f < t.length ? "…" : "");
  };
  return [texte(couper(a)), texte(couper(b))];
}

// Liste des champs changés. partiel = true : seuls les champs écrits comptent
// (updateDoc, setDoc avec merge) ; sinon tout le document est comparé.
export function changementsEntre(avant, apres, { partiel = false } = {}) {
  const a = avant && typeof avant === "object" ? avant : {};
  const b = apres && typeof apres === "object" ? apres : {};
  const champs = partiel ? Object.keys(b) : [...new Set([...Object.keys(a), ...Object.keys(b)])];
  const out = [];
  for (const champ of champs.sort()) {
    const va = valeurChamp(a, champ);
    const vb = apres ? valeurChamp(b, champ) : undefined;
    if (apres && memeValeur(va, vb)) continue;
    if (typeof va === "string" && typeof vb === "string" && (va.length > MAX_VAL || vb.length > MAX_VAL)) {
      const [ea, eb] = extraitsDifferents(va, vb);
      out.push({ champ, avant: ea, apres: eb });
    } else {
      out.push({ champ, avant: texte(va), apres: texte(vb) });
    }
    if (out.length >= MAX_CHANGEMENTS) { out.push({ champ: "…", avant: "", apres: `${champs.length - MAX_CHANGEMENTS} autre(s) champ(s)` }); break; }
  }
  return out;
}

function chaine(v, max) {
  return typeof v === "string" ? v.slice(0, max) : "";
}

// Entrée envoyée par le navigateur, nettoyée par le serveur. null si invalide.
export function nettoyerEntree(e) {
  if (!e || typeof e !== "object") return null;
  const type = chaine(e.type, 30);
  if (!["ajout", "modification", "suppression"].includes(type)) return null;
  const chemin = chaine(e.chemin, 400);
  const parts = chemin.split("/");
  if (parts.length < 2 || parts.length % 2 !== 0 || parts.some(p => !p)) return null;
  const changements = (Array.isArray(e.changements) ? e.changements : []).slice(0, MAX_CHANGEMENTS + 1).map(c => ({
    champ: chaine(c && c.champ, 120),
    avant: chaine(c && c.avant, MAX_VAL + 40),
    apres: chaine(c && c.apres, MAX_VAL + 40),
  }));
  const heure = Number(e.heure);
  return {
    type,
    collection: parts[parts.length - 2],
    docId: parts[parts.length - 1],
    chemin,
    page: chaine(e.page, 120),
    changements,
    heureAppareil: Number.isFinite(heure) ? new Date(heure).toISOString() : null,
  };
}
