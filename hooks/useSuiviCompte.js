// hooks/useSuiviCompte.js
// Nombre de dossiers clients à suivre aujourd'hui (dont en retard), pour la pastille du menu
// et la ligne de la Check-list. Même règle que la page Sinistres (lib/suivi.js) : un dossier
// est à faire dès que sa date de suivi (suiviLe) est aujourd'hui ou passée ; l'automatisme
// remet cette date à aujourd'hui quand un client a écrit.
//
// Quatre comptages Firestore légers (count), partagés par tout l'onglet, gardés 5 minutes.
// Le menu (pilote) relance aussi l'automatisme toutes les 10 minutes quand l'onglet est
// visible, et recompte dès qu'un dossier change (événement « suivi:maj »).
import { useEffect, useState } from "react";
import { aujourdhui } from "../lib/suivi";
import { declencherSync } from "../lib/suiviClient";

const CLE = "suivi_compte_v1";
const FRAIS_MS = 5 * 60 * 1000;
const PERIODE_MS = 10 * 60 * 1000;
const COLLECTIONS = ["reclamations_gmail", "sinistres"];

let partage = null;
let enCours = null;
let refaire = false;
const abonnes = new Set();

function lireCache(today) {
  try {
    const c = JSON.parse(sessionStorage.getItem(CLE) || "null");
    if (c && c.jour === today && Number.isFinite(c.aFaire)) return c;
  } catch { /* cache illisible */ }
  return null;
}

function publier(c) {
  partage = c;
  try { sessionStorage.setItem(CLE, JSON.stringify(c)); } catch { /* navigation privée */ }
  abonnes.forEach(f => f(c));
}

async function compter() {
  const today = aujourdhui();
  const { loadFs } = await import("../lib/firestoreClient");
  const api = await loadFs();
  const m = await import("../lib/firestoreTrace");
  const n = async (coll, op) => {
    const snap = await m.getCountFromServer(m.query(m.collection(api.db, coll), m.where("suiviLe", op, today)));
    return snap.data().count;
  };
  const [a, b, c, d] = await Promise.all([
    n(COLLECTIONS[0], "<="), n(COLLECTIONS[1], "<="), n(COLLECTIONS[0], "<"), n(COLLECTIONS[1], "<"),
  ]);
  return { jour: today, le: Date.now(), aFaire: a + b, enRetard: c + d };
}

export function rafraichirCompte({ force = false } = {}) {
  if (typeof window === "undefined") return Promise.resolve(null);
  const today = aujourdhui();
  const connu = partage && partage.jour === today ? partage : lireCache(today);
  if (!force && connu && Date.now() - connu.le < FRAIS_MS) {
    if (connu !== partage) publier(connu);
    return Promise.resolve(connu);
  }
  if (enCours) { if (force) refaire = true; return enCours; }
  enCours = compter()
    .then(r => { publier(r); return r; })
    .catch(() => connu || null)
    .finally(() => {
      enCours = null;
      if (refaire) { refaire = false; rafraichirCompte({ force: true }); }
    });
  return enCours;
}

// pilote : une seule instance (le menu) fait tourner l'automatisme et écoute les changements.
export function useSuiviCompte({ pilote = false } = {}) {
  const [compte, setCompte] = useState(partage);

  useEffect(() => {
    abonnes.add(setCompte);
    if (!pilote) {
      rafraichirCompte();
      return () => { abonnes.delete(setCompte); };
    }
    let attente = null;
    const tour = () => {
      if (document.visibilityState === "hidden") return;
      rafraichirCompte();
      declencherSync().catch(() => null);
    };
    const surMaj = () => {
      clearTimeout(attente);
      attente = setTimeout(() => rafraichirCompte({ force: true }), 400);
    };
    const surVisible = () => { if (document.visibilityState === "visible") tour(); };
    // La page en cours se charge d'abord.
    const debut = setTimeout(tour, 1500);
    const periode = setInterval(tour, PERIODE_MS);
    window.addEventListener("suivi:maj", surMaj);
    document.addEventListener("visibilitychange", surVisible);
    return () => {
      abonnes.delete(setCompte);
      clearTimeout(debut); clearTimeout(attente); clearInterval(periode);
      window.removeEventListener("suivi:maj", surMaj);
      document.removeEventListener("visibilitychange", surVisible);
    };
  }, [pilote]);

  return compte && compte.jour === aujourdhui() ? compte : null;
}

// Texte lu par les lecteurs d'écran et affiché au survol (jamais un nombre seul).
export function texteCompte(c) {
  if (!c || !c.aFaire) return "";
  const s = c.aFaire > 1 ? "s" : "";
  return `${c.aFaire} suivi${s} client${s} à faire aujourd'hui${c.enRetard ? `, dont ${c.enRetard} en retard` : ""}`;
}
