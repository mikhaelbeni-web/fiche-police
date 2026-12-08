// tests/journal-vue.test.mjs
// Espace admin > Journal : menus de filtre cohérents (une personne = un utilisateur,
// groupes à part pour ce qui n'est pas une personne, compteurs, choix gardé).
import test from "node:test";
import assert from "node:assert/strict";

const V = await import("../lib/journalVue.js");

const UTIL = [
  { id: "u1aaaaaa", nom: "Zack", enPoste: true },
  { id: "u2bbbbbb", nom: "Fatou", enPoste: true },
  { id: "u3cccccc", nom: "Karim", enPoste: false },
];
const E = [
  { n: 1, type: "connexion", collection: "session", qui: "Zak", uid: "u1aaaaaa" },          // avant renommage
  { n: 2, type: "ajout", collection: "cash_entries", qui: "Zack", uid: "u1aaaaaa" },
  { n: 3, type: "echec-connexion", collection: "session", qui: "Code refusé", uid: null },
  { n: 4, type: "suppression", collection: "cash_entries", qui: "Code commun", declare: "Thomas" },
  { n: 5, type: "modification", collection: "incendie_factures", qui: "Code commun", declare: "thomas " },
  { n: 6, type: "modification", collection: "incendie_documents", qui: "Fatou", uid: "u2bbbbbb" },
  { n: 7, type: "ajout", collection: "cash_entries", qui: "Non vérifié", uid: null, tardive: true, declare: "Fatou" },
  { n: 8, type: "modification", collection: "stocks", qui: "Utilisateur (nom non lu)", uid: "u2bbbbbb" },
];
const SANS = { qui: "", type: "", zone: "", cherche: "" };

test("une personne renommée reste une seule personne, sous son prénom actuel", () => {
  const ann = V.annuaire(UTIL);
  const a = V.personneDe(E[0], ann);
  const b = V.personneDe(E[1], ann);
  assert.equal(a.cle, b.cle);
  assert.equal(a.nom, "Zack");
  assert.equal(a.alors, "Zak");
  assert.equal(V.personneDe(E[7], ann).nom, "Fatou", "nom illisible au moment de l'action : retrouvé par l'identifiant");
});

test("code refusé, code commun, envoi tardif : jamais rangés parmi les personnes", () => {
  const o = V.optionsFiltres(E, SANS, UTIL);
  const groupes = Object.fromEntries(o.personnes.map(g => [g.id, g.options.map(p => `${p.nom} (${p.n})`)]));
  assert.deepEqual(groupes.personnes, ["Fatou (2)", "Zack (2)"], "Karim n'est plus en poste et n'a rien fait : absent");
  assert.deepEqual(groupes.commun, ["Code commun · dit : Thomas (2)"], "« Thomas » et « thomas » : une seule ligne");
  assert.deepEqual(groupes.inconnu, ["Code refusé (1)", "Non vérifié (1)"]);
});

test("compteurs tenant compte des autres filtres, zones regroupées par libellé et triées", () => {
  const ann = V.annuaire(UTIL);
  const fatou = V.personneDe(E[5], ann).cle;
  const o = V.optionsFiltres(E, { ...SANS, qui: fatou }, UTIL);
  assert.equal(o.tous.qui, 8);
  assert.equal(o.tous.type, 2);
  const types = Object.fromEntries(o.types.map(t => [t.cle, t.n]));
  assert.equal(types.modification, 2);
  assert.equal(types.ajout, 0, "présent ce jour-là, mais pas pour Fatou");
  assert.ok(!("action" in types) && !("deconnexion" in types), "seulement les actions qui existent ce jour-là");
  const zones = o.zones.map(z => z.nom);
  assert.deepEqual(zones, [...zones].sort((a, b) => a.localeCompare(b, "fr", { sensitivity: "base" })));
  assert.equal(new Set(zones).size, zones.length, "pas deux fois le même libellé");
  assert.ok(zones.includes("Sécurité incendie : factures") && zones.includes("Sécurité incendie : documents"));
  assert.equal(V.filtrer(E, { ...SANS, zone: "Espèces : saisies" }, ann).length, 3);
});

test("le choix en cours reste dans son menu un jour où il ne donne rien", () => {
  const o = V.optionsFiltres([], { ...SANS, qui: "c:thomas", type: "suppression", zone: "No show" }, UTIL, { "c:thomas": "Code commun · dit : Thomas" });
  const commun = o.personnes.find(g => g.id === "commun");
  assert.deepEqual(commun.options.map(p => [p.nom, p.n]), [["Code commun · dit : Thomas", 0]]);
  assert.deepEqual(o.types.map(t => [t.cle, t.n]), [["suppression", 0]]);
  assert.deepEqual(o.zones.map(z => [z.cle, z.n]), [["No show", 0]]);
});

test("heure de l'action et heure d'arrivée au journal", () => {
  const m = V.momentAction({ ts: "2026-12-08T10:05:00Z", faitA: "2026-12-08T10:00:00Z" });
  assert.equal(m.fait, "2026-12-08T10:00:00Z");
  assert.equal(m.envoye, "2026-12-08T10:05:00Z");
  assert.equal(V.momentAction({ ts: "2026-12-08T10:00:03Z", faitA: "2026-12-08T10:00:00Z" }).envoye, null);
  assert.equal(V.momentAction({ ts: "2026-12-08T10:00:00Z" }).fait, "2026-12-08T10:00:00Z");
});
