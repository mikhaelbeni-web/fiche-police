// tests/no-show.test.mjs
// Onglet No show (lib/noShow.js, pages/api/no-show.js) :
//   - une ligne par appartement arrivé le jour demandé, clients seulement ;
//   - Nuki : code retrouvé par sa valeur, utilisé / jamais utilisé / absent / partagé ;
//   - igloohome : PIN de la résa dans l'historique de la serrure de l'appartement ;
//   - la valeur des codes ne sort jamais (ni code de résa, ni PIN d'événement) ;
//   - route : session exigée, GET seulement.
import test from "node:test";
import assert from "node:assert/strict";
import { SESSION_SECRET, req, res } from "./helpers.mjs";

process.env.SESSION_SECRET = SESSION_SECRET;
const ns = await import("../lib/noShow.js");

const D = "2026-12-04";
const resa = o => ({ status: "new", arrivalDate: D, departureDate: "2026-12-06", channelName: "bookingcom", ...o });
const RAW = [
  resa({ id: 1, guestName: "Client Villiers", listingMapId: 446874, doorCode: "345678" }),          // Studio V3
  resa({ id: 2, guestName: "Client Lantiez", listingMapId: 372378, doorCode: "456789", channelName: "airbnbOfficial" }), // A3
  resa({ id: 3, guestName: "Client Cosy", listingMapId: 567565, reservationUnit: [{ listingUnitId: 80082 }], doorCode: "4821" }),
  resa({ id: 4, guestName: "Client Zen", listingMapId: 567568, doorCode: "7777" }),
  resa({ id: 5, guestName: "Annulé", listingMapId: 567568, status: "cancelled", doorCode: "1111" }),
  resa({ id: 6, guestName: "Proprio", listingMapId: 567569, status: "ownerStay" }),
  resa({ id: 7, guestName: "Autre jour", listingMapId: 567570, arrivalDate: "2026-12-03" }),
  resa({ id: 8, guestName: "Sans code", listingMapId: 372407 }),                                      // A4
  resa({ id: 9, guestName: "Deep", listingMapId: 567560, doorCode: "567891" }),
];

test("dates de Paris", () => {
  assert.equal(new Date(ns.parisMidnightMs("2026-12-04")).toISOString(), "2026-12-03T23:00:00.000Z");
  assert.equal(new Date(ns.parisMidnightMs("2026-07-04")).toISOString(), "2026-07-03T22:00:00.000Z");
  assert.equal(ns.hier(Date.parse("2026-12-05T00:30:00+01:00")), "2026-12-04");
});

test("lignes : clients confirmés arrivés le jour demandé, une par appartement", () => {
  const l = ns.lignesArrivees(RAW, D);
  assert.deepEqual(l.map(x => x.reservationId).sort(), ["1", "2", "3", "4", "8", "9"]);
  const cosy = l.find(x => x.reservationId === "3");
  assert.equal(cosy.appartement, "COSY 10");
  assert.equal(ns.systemeDe(cosy), "igloohome");
  assert.equal(ns.systemeDe(l.find(x => x.reservationId === "9")), "Nuki");
  assert.equal(ns.systemeDe(l.find(x => x.reservationId === "1")), "Nuki");
  assert.equal(l.find(x => x.reservationId === "2").ota, "Airbnb");
});

test("serrure Nuki de l'appartement d'après son nom", () => {
  const v3 = { residence: "Villiers", unitNumber: "V3", appartementId: "446874" };
  assert.ok(ns.serrureDeLAppartement("Villiers III", v3));
  assert.ok(!ns.serrureDeLAppartement("Villiers II", v3));
  assert.ok(!ns.serrureDeLAppartement("Villiers V7/V8 INTER", v3));
  assert.ok(ns.serrureDeLAppartement("Villiers 8 new", { residence: "Villiers", unitNumber: "V8" }));
  assert.ok(ns.serrureDeLAppartement("A3", { residence: "Lantiez", unitNumber: "A3" }));
  assert.ok(ns.serrureDeLAppartement("bureau LRLB", { residence: "Belleville", appartementId: "567560" }));
});

const MATIN = Date.parse("2026-12-05T09:00:00+01:00");

const SERRURES = [
  { smartlockId: 11, name: "Villiers III", serverState: 0 },
  { smartlockId: 21, name: "A3", serverState: 0 },
  { smartlockId: 22, name: "A4", serverState: 0 },
  { smartlockId: 31, name: "bureau LRLB", serverState: 4 },
];
const AUTHS = [
  { id: "aa01", smartlockId: 11, type: 13, name: "booking-1", code: 345678, enabled: true, lastActiveDate: "2026-12-04T19:42:00.000Z" },
  { id: "aa02", smartlockId: 21, type: 13, name: "T-2", code: 456789, enabled: true, lastActiveDate: null },
  { id: "aa03", smartlockId: 31, type: 13, name: "Deep", code: 567891, enabled: true, lastActiveDate: "2026-11-01T10:00:00.000Z" },
];

function brut(o) { return JSON.stringify(o); }

test("vérification complète : statuts et aucune valeur de code dans le résultat", async () => {
  const lignes = ns.lignesArrivees(RAW, D);
  const journaux = [];
  const nuki = { serrures: SERRURES, auths: AUTHS, lireJournal: async (s, a, from, to) => { journaux.push([s, a, from, to]); return []; } };
  const IGL = {
    IGL_COSY: [
      { activityTimeAt: "2026-12-04T16:10:00.000Z", activityType: "CREATE_NEW_PIN_VIA_BLUETOOTH", pin: "4821" },
      { activityTimeAt: "2026-12-04T21:05:00.000Z", activityType: "UNLOCK_BY_PIN", pin: "4821" },
    ],
    IGL_ZEN: [
      { activityTimeAt: "2026-12-04T22:00:00.000Z", activityType: "UNLOCK_BY_PIN_FAILED", pin: "7777" },
      { activityTimeAt: "2026-12-04T22:01:00.000Z", activityType: "UNLOCK_BY_PIN", pin: "999999" },
    ],
  };
  const lus = [];
  const igloo = {
    deviceParAppart: ns.inverserCorrespondance({ IGL_COSY: { cible: "80082", nom: "Cosy 10" }, IGL_ZEN: { cible: "567568", nom: "Zen 62" }, IGL_X: { cible: "ignorer" } }),
    lireActivite: async (id, from) => { lus.push(id); return { evenements: IGL[id] || [], pageSuivanteRestante: false, debutAtteint: true }; },
  };
  const out = await ns.verifierNoShow({ lignes, date: D, nuki, igloo, nowMs: MATIN });
  const par = Object.fromEntries(out.map(r => [r.reservationId, r]));
  assert.equal(par["1"].statut, "ok");
  assert.match(par["1"].detail, /04\/12 20h42/);
  assert.equal(par["1"].codeSurLaPorte, true);
  assert.equal(par["2"].statut, "alerte", "code présent mais jamais utilisé");
  const parCode = journaux.filter(j => j[1] !== null);
  assert.deepEqual(parCode.map(j => j.slice(0, 2)).sort(), [["21", "aa02"], ["31", "aa03"]]);
  assert.equal(parCode[0][2], "2026-12-03T23:00:00.000Z");
  assert.equal(parCode[0][3], new Date(MATIN).toISOString(), "séjour en cours : jusqu'à maintenant");
  assert.ok(journaux.some(j => j[0] === "21" && j[1] === null), "journal de la porte A3 lu pour le rapprochement");
  assert.equal(par["3"].statut, "ok", "PIN utilisé, la création du PIN ne compte pas");
  assert.match(par["3"].detail, /ouverture par code/);
  assert.equal(par["4"].statut, "autre-code", "code refusé, puis un autre code a ouvert la porte");
  assert.match(par["4"].detail, /04\/12 23h01/);
  assert.match(par["4"].detail, /refusé/);
  assert.equal(par["8"].statut, "sans-code");
  assert.equal(par["9"].statut, "a-verifier", "serrure hors ligne : on ne conclut pas");
  // Code activé : aucune valeur de code. Non activé : seulement le code donné au client.
  const okRows = brut(out.filter(r => r.statut === "ok"));
  for (const c of ["345678", "4821"]) assert.ok(!okRows.includes(c), `fuite du code ${c}`);
  assert.ok(out.every(r => !("code" in r)));
  assert.equal(par["2"].codeDonne, "456789");
  assert.equal(par["1"].codeDonne, undefined);
  assert.ok(!brut(out).includes("999999"), "jamais le PIN d'un autre événement");
});

test("Nuki : code absent des serrures, code partagé", async () => {
  const l = { reservationId: "x", residence: "Lantiez", unitNumber: "A1", appartementId: "371952", code: "222222" };
  const debutMs = ns.parisMidnightMs(D);
  let r = await ns.verifierNuki(l, { serrures: SERRURES, auths: AUTHS, debutMs });
  assert.equal(r.statut, "introuvable");
  r = await ns.verifierNuki({ ...l, code: "333333" }, {
    serrures: SERRURES, debutMs,
    auths: [{ id: "bb", smartlockId: 21, type: 13, name: "Code d'entrée", code: 333333, lastActiveDate: "2026-12-04T20:00:00Z" }],
  });
  assert.equal(r.statut, "a-verifier");
});

test("Nuki : le journal prouve l'utilisation quand lastActiveDate manque", async () => {
  const l = { reservationId: "x", residence: "Lantiez", unitNumber: "A3", appartementId: "372378", code: "456789" };
  const r = await ns.verifierNuki(l, {
    serrures: SERRURES, auths: AUTHS, debutMs: ns.parisMidnightMs(D),
    lireJournal: async () => [
      { authId: "autre", action: 1, state: 0, date: "2026-12-04T18:00:00Z" },
      { authId: "aa02", action: 1, state: 224, date: "2026-12-04T18:01:00Z" },
      { authId: "aa02", action: 1, state: 0, date: "2026-12-04T18:02:00Z" },
    ],
  });
  assert.equal(r.statut, "ok");
  assert.match(r.detail, /19h02/);
});

test("igloohome : appartement sans serrure attribuée, historique partiel", async () => {
  const l = { reservationId: "x", residence: "Belleville", appartementId: "80083", code: "1234" };
  const debutMs = ns.parisMidnightMs(D);
  assert.equal((await ns.verifierIgloo(l, { deviceParAppart: {}, lireActivite: async () => ({}), debutMs })).statut, "erreur");
  const r = await ns.verifierIgloo(l, { deviceParAppart: { 80083: { id: "I", nom: "Cosy 20" } }, debutMs,
    lireActivite: async () => ({ evenements: [], pageSuivanteRestante: true, debutAtteint: false }) });
  assert.equal(r.statut, "a-verifier");
});

test("route : session exigée, GET seulement", async () => {
  const { default: handler } = await import("../pages/api/no-show/index.js");
  let r = res(); await handler(req({ method: "POST" }), r);
  assert.equal(r.statusCode, 405);
  r = res(); await handler(req(), r);
  assert.equal(r.statusCode, 401);
});

test("tâche automatique : 404 sans le bon secret Vercel", async () => {
  const { default: sync, autorise } = await import("../pages/api/no-show/sync.js");
  delete process.env.CRON_SECRET;
  let r = res(); await sync(req(), r);
  assert.equal(r.statusCode, 404, "sans CRON_SECRET configuré, la route n'existe pas");
  process.env.CRON_SECRET = "secret-cron-de-test";
  const avec = h => ({ ...req(), headers: { ...req().headers, authorization: h } });
  assert.equal(autorise(avec("Bearer mauvais")), false);
  assert.equal(autorise(avec("Bearer secret-cron-de-test")), true);
  r = res(); await sync(avec("Bearer mauvais"), r);
  assert.equal(r.statusCode, 404);
  delete process.env.HOSTAWAY_ACCOUNT_ID; delete process.env.HOSTAWAY_API_KEY;
  r = res(); await sync(avec("Bearer secret-cron-de-test"), r);
  assert.equal(r.statusCode, 500, "variables Hostaway absentes : erreur claire, aucun appel");
  delete process.env.CRON_SECRET;
});

test("suivi : décisions du réceptionniste et lignes à traiter", () => {
  const parDate = { "2026-12-04": { resultats: [
    { reservationId: "1", appartementId: "446874", statut: "ok", unitNumber: "V3" },
    { reservationId: "2", appartementId: "372378", statut: "alerte", unitNumber: "A3" },
    { reservationId: "8", appartementId: "372407", statut: "sans-code", unitNumber: "A4" },
  ] } };
  let l = ns.lignesASuivre(parDate, {});
  assert.deepEqual(l.map(x => x.reservationId), ["2", "8"]);
  const cle = l[0].cle;
  assert.equal(cle, "2026-12-04:2:372378");
  assert.throws(() => ns.appliquerDecisionNS({}, { cle, statut: "present", par: "" }), /prénom/);
  assert.throws(() => ns.appliquerDecisionNS({}, { cle: "x:y", statut: "present", par: "Thomas" }), /inconnue/);
  assert.throws(() => ns.appliquerDecisionNS({}, { cle, statut: "autre", par: "Thomas" }), /inconnue/);
  let s = ns.appliquerDecisionNS({}, { cle, statut: "present", note: "code inversé", par: "Thomas" }, "2026-12-05T09:00:00.000Z");
  l = ns.lignesASuivre(parDate, s.decisions);
  assert.equal(l[0].reservationId, "8", "les lignes non traitées d'abord");
  assert.equal(l[1].decision.par, "Thomas");
  s = ns.appliquerDecisionNS(s, { cle, statut: "", par: "Thomas" });
  assert.deepEqual(s.decisions, {});
  assert.equal(s.historique.length, 2, "l'annulation est gardée dans l'historique");
  assert.equal(s.historique[1].statut, "annule");
  assert.equal(s.historique[1].annule, "present");
});

test("suivi : chaque déclaration est gardée, avec la personne et son mode de connexion", () => {
  const cle = "2026-12-07:42:372378";
  const ligne = { client: "Marie Dupont", appartement: "A3", residence: "Lantiez", codeDonne: "456789" };
  let s = ns.appliquerDecisionNS({}, { cle, statut: "no-show", par: "Thomas", via: "perso", ligne }, "2026-12-08T09:00:00.000Z");
  s = ns.appliquerDecisionNS(s, { cle, statut: "present", note: "arrivé à 23h, code inversé", par: "Sarah", via: "commun", ligne }, "2026-12-08T10:30:00.000Z");
  assert.deepEqual(s.decisions[cle], { statut: "present", note: "arrivé à 23h, code inversé", par: "Sarah", via: "commun", le: "2026-12-08T10:30:00.000Z" });
  assert.deepEqual(s.historique.map(h => [h.statut, h.par, h.via]), [["no-show", "Thomas", "perso"], ["present", "Sarah", "commun"]]);
  assert.equal(s.historique[0].client, "Marie Dupont");
  assert.equal(s.historique[0].arrivee, "2026-12-07");
  assert.ok(!JSON.stringify(s).includes("456789"), "jamais le code dans l'historique");
  const { historique, personnes } = ns.historiqueDeclarations(s);
  assert.equal(historique[0].par, "Sarah", "plus récente d'abord");
  assert.deepEqual(personnes.map(p => [p.par, p.total, p["no-show"] || 0, p.present || 0, p.codePerso]),
    [["Sarah", 1, 0, 1, false], ["Thomas", 1, 1, 0, true]]);
  const l = ns.lignesASuivre({ "2026-12-07": { resultats: [{ reservationId: "42", appartementId: "372378", statut: "alerte" }] } }, s.decisions, s.historique);
  assert.equal(l[0].historique.length, 2);
  assert.equal(l[0].decision.par, "Sarah");
  // 120 jours gardés.
  s = ns.appliquerDecisionNS(s, { cle: "2027-04-30:43:372378", statut: "present", par: "Thomas", ligne }, "2027-05-01T09:00:00.000Z");
  assert.deepEqual(s.historique.map(h => h.cle), ["2027-04-30:43:372378"]);
  assert.deepEqual(Object.keys(s.decisions), ["2027-04-30:43:372378"]);
});

test("route suivi : session exigée", async () => {
  const { default: h } = await import("../pages/api/no-show/suivi.js");
  const r = res(); await h(req(), r);
  assert.equal(r.statusCode, 401);
});

// ---------- Codes créés à la main (mikhael, 2026-12-05) ----------

test("rapprochement par nom : même nom, nom proche, sans rapport", () => {
  assert.equal(ns.rapprocherNom("Marie Dupont", "dupont marie").qualite, "meme-nom");
  assert.equal(ns.rapprocherNom("Hélène Lefèvre", "HELENE LEFEVRE").qualite, "meme-nom");
  assert.equal(ns.rapprocherNom("Jean-Pierre Dupont", "Dupon JP").qualite, "proche");
  assert.equal(ns.rapprocherNom("Anna Schmidt", "Mme Schmitt").qualite, "proche");
  assert.equal(ns.rapprocherNom("Mohammed Al Rashid", "rashid").qualite, "proche");
  assert.equal(ns.rapprocherNom("Jean Dupont", "jeandupont").qualite, "proche");
  assert.equal(ns.rapprocherNom("Marie Dupont", "Paul Martin"), null);
  assert.equal(ns.rapprocherNom("Marie Dupont", "Code d'entrée"), null);
  assert.equal(ns.rapprocherNom("Li Wu", "Li"), null, "deux lettres seules : trop faible");
  assert.equal(ns.rapprocherNom("Client Lantiez", "booking-12345"), null);
});

const F = { debutMs: ns.parisMidnightMs(D), finMs: MATIN };
const A3 = { reservationId: "m", client: "Marie Dupont", residence: "Lantiez", unitNumber: "A3", appartementId: "372378", code: "456789", arrivee: D, depart: "2026-12-06" };

test("Nuki : code de la résa absent, code au nom proche créé à la main et utilisé", async () => {
  const auths = [
    { id: "m1", smartlockId: 21, type: 13, name: "Dupon Marie", code: 654321, lastActiveDate: "2026-12-04T19:30:00Z", allowedUntilDate: "2026-12-06T10:00:00Z" },
    { id: "m2", smartlockId: 11, type: 13, name: "Marie Dupont", code: 111222, lastActiveDate: "2026-12-04T19:00:00Z" }, // autre résidence (Villiers)
  ];
  const r = await ns.verifierNuki(A3, { serrures: SERRURES, auths, ...F, lireJournal: async () => [] });
  assert.equal(r.statut, "nom-proche");
  assert.equal(r.libelle, "Code au nom proche utilisé");
  assert.match(r.detail, /« Dupon Marie » utilisé le 04\/12 20h30 sur A3/);
  assert.match(r.detail, /Code de la réservation : aucun code clavier/);
  assert.equal(r.codeDonne, "456789", "le code donné reste visible pour la vérification");
  assert.ok(!brut(r).includes("654321"), "jamais la valeur du code créé à la main");
  assert.ok(!ns.STATUTS_ALERTE.has(r.statut), "à vérifier, pas une alerte rouge");
});

test("Nuki : code au nom proche jamais utilisé, porte non ouverte : aucun code utilisé", async () => {
  const auths = [
    { id: "aa02", smartlockId: 21, type: 13, name: "T-2", code: 456789, lastActiveDate: null },
    { id: "m1", smartlockId: 22, type: 13, name: "M Dupont", code: 654321, lastActiveDate: "2026-11-20T10:00:00Z" },
  ];
  const r = await ns.verifierNuki(A3, { serrures: SERRURES, auths, ...F, lireJournal: async () => [] });
  assert.equal(r.statut, "alerte");
  assert.equal(r.libelle, "Aucun code utilisé");
  assert.match(r.detail, /« M Dupont », A4\) mais n'a pas servi/);
  assert.match(r.detail, /Aucun autre code temporaire/);
});

test("Nuki : journal de la porte, code au nom proche supprimé depuis, ou autre code temporaire", async () => {
  const auths = [
    { id: "aa02", smartlockId: 21, type: 13, name: "T-2", code: 456789, lastActiveDate: null },
    { id: "t9", smartlockId: 21, type: 13, name: "T-999", code: 987654, allowedUntilDate: "2026-12-06T10:00:00Z" },
    { id: "p1", smartlockId: 21, type: 13, name: "Paul", code: 112233 },
  ];
  const porte = entrees => async (s, authId) => (authId === null && s === "21" ? entrees : []);
  let r = await ns.verifierNuki(A3, { serrures: SERRURES, auths, ...F, lireJournal: porte([
    { authId: "zz", name: "dupont", action: 1, state: 0, date: "2026-12-04T17:00:00Z" },
  ]) });
  assert.equal(r.statut, "nom-proche", "code supprimé depuis : le nom reste dans le journal");
  r = await ns.verifierNuki(A3, { serrures: SERRURES, auths, ...F, lireJournal: porte([
    { authId: "p1", name: "Paul", action: 1, state: 0, date: "2026-12-04T16:00:00Z" },
    { authId: "t9", name: "T-999", action: 1, state: 0, date: "2026-12-04T18:00:00Z" },
    { authId: "t9", name: "T-999", action: 1, state: 0, date: "2026-12-04T20:00:00Z" },
    { authId: "t9", name: "T-999", action: 2, state: 0, date: "2026-12-04T18:05:00Z" },
  ]) });
  assert.equal(r.statut, "autre-code");
  assert.match(r.detail, /Le code « T-999 » a ouvert la porte de l'appartement le 04\/12 19h00/);
  r = await ns.verifierNuki(A3, { serrures: SERRURES, auths, ...F, lireJournal: porte([
    { authId: "p1", name: "Paul", action: 1, state: 0, date: "2026-12-04T16:00:00Z" },
  ]) });
  assert.equal(r.statut, "alerte", "un code permanent (personnel) ne vaut pas le client");
  assert.match(r.detail, /Autres ouvertures de la porte : « Paul » \(04\/12 17h00\)/);
});

test("Nuki : fenêtre du séjour, utilisation après le départ ignorée", async () => {
  const l = { ...A3, code: "456789", depart: "2026-12-05" };
  const f = ns.fenetreSejour(l, D, Date.parse("2026-12-10T12:00:00Z"));
  assert.equal(new Date(f.finMs).toISOString(), "2026-12-05T23:00:00.000Z", "fin du jour de départ");
  assert.equal(new Date(f.autreDebutMs).toISOString(), "2026-12-04T11:00:00.000Z", "midi le jour d'arrivée");
  const auths = [{ id: "aa02", smartlockId: 21, type: 13, name: "T-2", code: 456789, lastActiveDate: "2026-12-08T10:00:00Z" }];
  const r = await ns.verifierNuki(l, { serrures: SERRURES, auths, ...f, lireJournal: async () => [] });
  assert.equal(r.statut, "alerte");
});

test("Nuki : sans code dans Hostaway, mais code au nom du client utilisé", async () => {
  const auths = [{ id: "m1", smartlockId: 21, type: 13, name: "marie dupont", code: 654321, lastActiveDate: "2026-12-04T19:30:00Z" }];
  const r = await ns.verifierNuki({ ...A3, code: "" }, { serrures: SERRURES, auths, ...F, lireJournal: async () => [] });
  assert.equal(r.statut, "nom-proche");
  assert.match(r.detail, /même nom que le client/);
  assert.match(r.detail, /Code de la réservation : la réservation n'a pas de code/);
});

test("igloohome : autre code temporaire sur la porte, codes permanents et client précédent ignorés", async () => {
  const l = { reservationId: "z", client: "Marie Dupont", residence: "Belleville", appartementId: "567568", code: "7777", arrivee: D, depart: "2026-12-06" };
  const dev = { 567568: { id: "IGL_ZEN", nom: "Zen 62" } };
  const lire = evs => async () => ({ evenements: evs, pageSuivanteRestante: false, debutAtteint: true });
  const f = ns.fenetreSejour(l, D, MATIN);
  const precedent = { activityTimeAt: "2026-12-04T08:30:00.000Z", activityType: "UNLOCK_WITH_GENERATED_PIN", pin: "5555" };
  const menage = { activityTimeAt: "2026-12-04T13:00:00.000Z", activityType: "UNLOCK_WITH_PIN", pin: "121212", pinType: "PERMANENT" };
  let r = await ns.verifierIgloo(l, { deviceParAppart: dev, lireActivite: lire([precedent, menage]), ...f });
  assert.equal(r.statut, "alerte");
  assert.match(r.detail, /Aucun autre code temporaire/);
  const manuel = [
    { activityTimeAt: "2026-12-04T18:15:00.000Z", activityType: "UNLOCK_WITH_GENERATED_PIN", pin: "246810", pinType: "DURATION" },
    { activityTimeAt: "2026-12-04T22:40:00.000Z", activityType: "UNLOCK_WITH_GENERATED_PIN", pin: "246810", pinType: "DURATION" },
  ];
  r = await ns.verifierIgloo(l, { deviceParAppart: dev, lireActivite: lire([precedent, menage, ...manuel]), ...f });
  assert.equal(r.statut, "autre-code");
  assert.match(r.detail, /Un autre code \(à durée limitée\) a ouvert la porte de l'appartement le 04\/12 19h15/);
  assert.ok(!brut(r).includes("246810") && !brut(r).includes("121212") && !brut(r).includes("5555"), "jamais le PIN d'un événement");
  r = await ns.verifierIgloo({ ...l, code: "" }, { deviceParAppart: dev, lireActivite: lire(manuel), ...f });
  assert.equal(r.statut, "autre-code", "sans code Hostaway : l'autre code sur la porte compte aussi");
});
