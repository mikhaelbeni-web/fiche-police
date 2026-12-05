// lib/staff.js
// Qui est au poste ?
// - Connecté avec son CODE PERSONNEL (Espace admin > Utilisateurs) : le prénom vient
//   du code, posé ici par le verrou d'entrée (Gate) ; on ne choisit plus rien.
// - Connecté avec l'ancien code commun (transition) : chacun choisit son prénom dans
//   la liste. Dès que l'admin a créé des utilisateurs, cette liste = les utilisateurs
//   EN POSTE (route /api/utilisateurs) ; avant, l'ancienne collection staff_members.
// Le champ stocké dans les données reste toujours juste un prénom.

const LS_KEY = "checklist_staff_name";
const LS_PAR_CODE = "checklist_staff_par_code";

// Appelé par Gate à chaque ouverture/vérification de session.
export function setIdentiteSession(nom) {
  if (typeof window === "undefined") return;
  if (nom) {
    window.localStorage.setItem(LS_KEY, nom);
    window.localStorage.setItem(LS_PAR_CODE, "1");
  } else if (window.localStorage.getItem(LS_PAR_CODE)) {
    // Session sans prénom après une session personnelle : ne pas garder le prénom précédent.
    window.localStorage.removeItem(LS_KEY);
    window.localStorage.removeItem(LS_PAR_CODE);
  }
}

export function getCurrentStaff() {
  if (typeof window === "undefined") return "";
  return window.localStorage.getItem(LS_KEY) || "";
}

export function setCurrentStaff(name) {
  if (typeof window === "undefined") return;
  if (name) window.localStorage.setItem(LS_KEY, name);
  else window.localStorage.removeItem(LS_KEY);
}

// Liste partagée des prénoms (collection Firestore "staff_members", doc id = nom).
// Alimentée au fur et à mesure : la première personne qui tape un nouveau prénom
// l'ajoute pour tout le monde.
export async function listStaff(api) {
  try {
    const r = await fetch("/api/utilisateurs", { cache: "no-store" });
    if (r.ok) {
      const d = await r.json();
      if (d.gere) return d.noms;
    }
  } catch { /* hors ligne : ancienne liste */ }
  const { collection, getDocs, query, orderBy } = api;
  const snap = await getDocs(query(collection(api.db, "staff_members"), orderBy("name", "asc")));
  return snap.docs.map(d => d.id);
}

export async function ensureStaff(api, name) {
  const clean = (name || "").trim();
  if (!clean) return;
  const { doc, setDoc } = api;
  await setDoc(doc(api.db, "staff_members", clean), { name: clean }, { merge: true });
}

export async function deleteStaff(api, name) {
  const clean = (name || "").trim();
  if (!clean) return;
  const { doc, deleteDoc } = api;
  await deleteDoc(doc(api.db, "staff_members", clean));
}
