// lib/journalVue.js
// NAVIGATEUR (Espace admin > Journal). Qui a fait l'action, et menus de filtre cohérents :
// - une personne = un utilisateur (son identifiant), affiché sous son prénom ACTUEL, même
//   si l'admin l'a renommé depuis : une seule ligne par personne dans le menu ;
// - « Code commun », « Code refusé », « Non vérifié »… ne sont pas des personnes : ils vont
//   dans des groupes à part ;
// - chaque option montre combien d'actions elle donne avec les AUTRES filtres en cours,
//   et le choix en cours reste toujours visible dans son menu, même un jour où il ne donne rien.
import { TYPES, libelleZone } from "./journal";

const GENERIQUES = new Set(["Code commun", "Code refusé", "Session inconnue", "Non vérifié", "Utilisateur (nom non lu)", "?", ""]);

export const GROUPES = [
  { id: "personnes", libelle: "Personnes (code personnel)" },
  { id: "commun", libelle: "Ancien code commun (prénom déclaré, non vérifié)" },
  { id: "inconnu", libelle: "Non identifié" },
];

function minuscule(s) {
  return String(s || "").trim().toLocaleLowerCase("fr");
}

// utilisateurs : [{ id, nom, enPoste }] (Espace admin > Utilisateurs).
export function annuaire(utilisateurs = []) {
  const parId = new Map();
  const parNom = new Map();
  for (const u of utilisateurs || []) {
    if (!u || !u.id) continue;
    parId.set(u.id, u);
    if (u.nom && !parNom.has(minuscule(u.nom))) parNom.set(minuscule(u.nom), u);
  }
  return { parId, parNom };
}

// Qui a fait l'action : { cle, nom, groupe, alors, note }.
//   alors : prénom noté au moment de l'action quand l'admin l'a changé depuis
//   note  : précision à afficher sous le nom (déclaration, envoi tardif…)
export function personneDe(e, ann = annuaire()) {
  const qui = (e && e.qui) || "";
  if (e && e.tardive) {
    return { cle: "n:tardive", nom: "Non vérifié", groupe: "inconnu",
      note: `action faite avant la connexion en cours${e.declare ? ` (prénom dans le navigateur : ${e.declare})` : ""}` };
  }
  if (e && e.type === "echec-connexion") return { cle: "n:refus", nom: "Code refusé", groupe: "inconnu", note: "" };
  const u = (e && e.uid && ann.parId.get(e.uid)) || (!GENERIQUES.has(qui) ? ann.parNom.get(minuscule(qui)) : null);
  if (u) return { cle: `u:${u.id}`, nom: u.nom, groupe: "personnes", alors: !GENERIQUES.has(qui) && qui !== u.nom ? qui : "", note: "" };
  if (e && e.uid) return { cle: `u:${e.uid}`, nom: GENERIQUES.has(qui) ? "Utilisateur supprimé" : qui, groupe: "personnes", note: "" };
  if (qui === "Code commun") {
    const d = String((e && e.declare) || "").trim();
    return { cle: `c:${minuscule(d)}`, nom: d ? `Code commun · dit : ${d}` : "Code commun · sans prénom", groupe: "commun", note: "" };
  }
  if (!GENERIQUES.has(qui)) return { cle: `p:${minuscule(qui)}`, nom: qui, groupe: "personnes", note: "" };
  return { cle: `n:${qui || "?"}`, nom: qui || "Inconnu", groupe: "inconnu", note: "" };
}

// Filtres : { qui: clé personne, type, zone: libellé de zone, cherche }.
export function correspond(e, f, ann, sauf = "") {
  if (sauf !== "qui" && f.qui && personneDe(e, ann).cle !== f.qui) return false;
  if (sauf !== "type" && f.type && e.type !== f.type) return false;
  if (sauf !== "zone" && f.zone && libelleZone(e.collection) !== f.zone) return false;
  if (f.cherche) {
    const t = minuscule(f.cherche);
    const p = personneDe(e, ann);
    const tout = [p.nom, p.alors, p.note, e.declare, e.docId, e.page, TYPES[e.type], libelleZone(e.collection),
      ...(e.changements || []).flatMap(c => [c.champ, c.avant, c.apres])].join(" ");
    if (!minuscule(tout).includes(t)) return false;
  }
  return true;
}

export function filtrer(entrees, f, ann) {
  return (entrees || []).filter(e => correspond(e, f, ann));
}

const parNom = (a, b) => a.nom.localeCompare(b.nom, "fr", { sensitivity: "base" });

// Options des trois menus, avec le nombre d'actions de chacune (compte tenu des autres filtres).
//   choisis : libellés déjà vus pour la personne choisie ({ [cle]: nom }), pour la garder
//             visible un jour où elle n'apparaît pas.
export function optionsFiltres(entrees, f, utilisateurs = [], choisis = {}) {
  const ann = annuaire(utilisateurs);
  const liste = entrees || [];

  const pers = new Map();
  for (const u of utilisateurs || []) if (u && u.id && u.enPoste) pers.set(`u:${u.id}`, { cle: `u:${u.id}`, nom: u.nom, groupe: "personnes", n: 0 });
  for (const e of liste) {
    const p = personneDe(e, ann);
    if (!pers.has(p.cle)) pers.set(p.cle, { cle: p.cle, nom: p.nom, groupe: p.groupe, n: 0 });
    if (correspond(e, f, ann, "qui")) pers.get(p.cle).n += 1;
  }
  if (f.qui && !pers.has(f.qui)) {
    const groupe = f.qui.startsWith("c:") ? "commun" : f.qui.startsWith("n:") ? "inconnu" : "personnes";
    pers.set(f.qui, { cle: f.qui, nom: choisis[f.qui] || "Personne choisie", groupe, n: 0 });
  }
  const personnes = GROUPES.map(g => ({ ...g, options: [...pers.values()].filter(p => p.groupe === g.id).sort(parNom) }))
    .filter(g => g.options.length);

  const presents = new Set(liste.map(e => e.type));
  const types = Object.entries(TYPES)
    .filter(([k]) => presents.has(k) || k === f.type)
    .map(([k, nom]) => ({ cle: k, nom, n: liste.filter(e => e.type === k && correspond(e, f, ann, "type")).length }));
  for (const k of presents) if (!TYPES[k]) types.push({ cle: k, nom: k, n: liste.filter(e => e.type === k && correspond(e, f, ann, "type")).length });

  const zonesMap = new Map();
  for (const e of liste) {
    const z = libelleZone(e.collection);
    if (!z) continue;
    if (!zonesMap.has(z)) zonesMap.set(z, { cle: z, nom: z, n: 0 });
    if (correspond(e, f, ann, "zone")) zonesMap.get(z).n += 1;
  }
  if (f.zone && !zonesMap.has(f.zone)) zonesMap.set(f.zone, { cle: f.zone, nom: f.zone, n: 0 });
  const zones = [...zonesMap.values()].sort(parNom);

  const total = cle => liste.filter(e => correspond(e, f, ann, cle)).length;
  return { personnes, types, zones, tous: { qui: total("qui"), type: total("type"), zone: total("zone") } };
}

// Heure de l'action elle-même (une action peut être envoyée au journal un peu plus tard :
// réseau coupé, page fermée). faitA est calculé par le serveur, sans l'horloge de l'appareil.
export function momentAction(e) {
  const ts = e && e.ts ? Date.parse(e.ts) : NaN;
  const fait = e && e.faitA ? Date.parse(e.faitA) : NaN;
  if (!Number.isFinite(fait)) return { fait: e ? e.ts : null, envoye: null };
  return { fait: e.faitA, envoye: Number.isFinite(ts) && Math.abs(ts - fait) > 60000 ? e.ts : null };
}
