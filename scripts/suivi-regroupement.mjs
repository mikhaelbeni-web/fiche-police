// scripts/suivi-regroupement.mjs
// Contrôle À BLANC du regroupement des réclamations d'un même client (lib/suivi.js) : lit les
// réclamations dans Firestore (compte de service, comme scripts/suivi-gmail.mjs), calcule ce que
// l'automatisme regrouperait, et N'ÉCRIT RIEN.
//
// Sortie : une ligne JSON par dossier regroupé (prénom et résidence servant de clé, nombre de
// réclamations, dates, plateformes, états, noms réduits au prénom + initiales), puis un résumé.
// Elle contient des prénoms : à lancer seulement dans une session privée du projet, jamais à
// recopier dans le dépôt ni sur GitHub.
//
// Usage : node --import ./tests/loader.mjs scripts/suivi-regroupement.mjs
import { lireDossiers } from "../lib/suiviSync";
import * as S from "../lib/suivi";

function quitter(message) {
  console.log(JSON.stringify({ ok: false, erreur: message }));
  process.exit(1);
}

const sa64 = process.env.FIRESTORE_SA_B64;
if (!sa64) quitter("FIRESTORE_SA_B64 absente : les dossiers ne peuvent pas être lus.");
let sa;
try { sa = JSON.parse(Buffer.from(sa64, "base64").toString("utf8")); } catch { quitter("FIRESTORE_SA_B64 illisible."); }
if (!sa.project_id || !sa.client_email || !sa.private_key) quitter("FIRESTORE_SA_B64 : clé incomplète.");
process.env.FIREBASE_PROJECT_ID = sa.project_id;
process.env.FIREBASE_CLIENT_EMAIL = sa.client_email;
process.env.FIREBASE_PRIVATE_KEY = sa.private_key;
if (!process.env.SESSION_SECRET) process.env.SESSION_SECRET = "script-suivi-regroupement-sans-donnees-admin";

const today = S.aujourdhui();
const dossiers = await lireDossiers(fetch, [{ coll: "reclamations_gmail", kind: "gmail" }]);

// Même enchaînement que le passage de l'automatisme : rattrapage, rattachées orphelines remises
// dans le suivi, puis regroupement.
const items = dossiers.map(x => ({ kind: "gmail", doc: { ...x.doc, ...(S.rattrapage(x.doc, "gmail", today) || {}), id: x.id } }));
const orph = new Set(S.orphelines(items.map(i => i.doc)).map(d => d.id));
for (const i of items) {
  if (orph.has(i.doc.id)) i.doc = { ...i.doc, rattacheA: null, suiviLe: i.doc.suiviLe || i.doc.suiviLeAvant || today };
}
const deja = S.rattachesParPrincipal(items.map(i => i.doc));
const groupes = new Map();
for (const [pid, membres] of deja) groupes.set(pid, { principal: items.find(i => i.doc.id === pid).doc, anciens: membres, nouveaux: [] });
for (const { principal, membre } of S.rattachementsAFaire(items, today)) {
  if (!groupes.has(principal.doc.id)) groupes.set(principal.doc.id, { principal: principal.doc, anciens: [], nouveaux: [] });
  groupes.get(principal.doc.id).nouveaux.push(membre.doc);
}

const court = nom => {
  const mots = S.sansAccents(nom).split(/[^a-z]+/).filter(Boolean);
  return mots.map((w, i) => (i === 0 ? w : w[0])).join(" ");
};
let total = 0;
for (const g of [...groupes.values()].sort((a, b) => (b.anciens.length + b.nouveaux.length) - (a.anciens.length + a.nouveaux.length))) {
  const tous = [g.principal, ...g.anciens, ...g.nouveaux];
  const dates = tous.map(d => String(d.dateRecu || "")).filter(Boolean).sort();
  const etats = {};
  for (const d of tous) { const e = S.groupeDossier(d, "gmail", today); etats[e] = (etats[e] || 0) + 1; }
  total += g.nouveaux.length;
  console.log(JSON.stringify({
    cle: `${S.cleClient(g.principal.client)}|${S.cleLieu(g.principal.logement || g.principal.residence)}`,
    n: tous.length,
    nouveaux: g.nouveaux.length,
    du: dates[0] || "",
    au: dates[dates.length - 1] || "",
    plateformes: [...new Set(tous.map(d => d.plateforme || "autre"))],
    types: [...new Set(tous.map(d => d.type || "?"))],
    etats,
    noms: [...new Set(tous.map(d => court(d.client)))],
  }));
}
console.log(JSON.stringify({ ok: true, essai: true, reclamations: dossiers.length, dossiersRegroupes: groupes.size, aRattacher: total, orphelines: orph.size }));
