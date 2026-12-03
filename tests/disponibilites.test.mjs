// tests/disponibilites.test.mjs
// Jours libres d'un appartement (lib/disponibilites.js, route /api/disponibilites) :
//   - sans la clé partagée : 404 ; seulement GET ;
//   - appartement trouvé par id, nom ou résidence + numéro ; ambiguïté refusée ;
//   - une journée est libre si la nuit d'avant et la nuit du jour sont libres ;
//   - réservations annulées ignorées ; sous-unités multi-unit reconnues ; blocages lus ;
//   - rien d'autre que des GET vers Hostaway ; aucun nom de voyageur dans la réponse.
import test from "node:test";
import assert from "node:assert/strict";
import { req, res } from "./helpers.mjs";

process.env.DISPO_CLE = "cle-dispo-de-test-0123456789abcdef";
process.env.HOSTAWAY_ACCOUNT_ID = "1234";
process.env.HOSTAWAY_API_KEY = "cle-hostaway-de-test";
const dispo = await import("../lib/disponibilites.js");
const handler = (await import("../pages/api/disponibilites.js")).default;

const RESAS = [
  // CHIC 12 (sous-unité 80092 du parent 567563) : nuits du 10 et 11
  { id: 1, status: "new", listingMapId: 567563, reservationUnit: [{ listingUnitId: 80092 }], arrivalDate: "2026-12-10", departureDate: "2026-12-12", guestName: "Voyageur Secret" },
  // annulée : ignorée
  { id: 2, status: "cancelled", listingMapId: 567563, reservationUnit: [{ listingUnitId: 80092 }], arrivalDate: "2026-12-13", departureDate: "2026-12-15", guestName: "Annulé" },
  // autre appartement : ignorée
  { id: 3, status: "new", listingMapId: 567563, reservationUnit: [{ listingUnitId: 80093 }], arrivalDate: "2026-12-08", departureDate: "2026-12-20", guestName: "Autre" },
];

function fakeHostaway({ calendrierEnErreur = false, calendrier = [] } = {}) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, method: opts.method || "GET" });
    if (u.pathname === "/v1/accessTokens") return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
    if (u.pathname === "/v1/reservations") return new Response(JSON.stringify({ result: RESAS }), { status: 200 });
    if (/\/calendar$/.test(u.pathname)) {
      if (calendrierEnErreur) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify({ result: calendrier }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

const AUTH = `Bearer ${process.env.DISPO_CLE}`;
function reqDispo({ method = "GET", query = {}, cle = AUTH } = {}) {
  const r = req({ method });
  r.query = query;
  if (cle) r.headers.authorization = cle;
  return r;
}

test("sans la bonne clé : 404, comme si la route n'existait pas", async () => {
  for (const cle of [null, "Bearer mauvaise-cle-mais-assez-longue-xxxx", "Basic abc"]) {
    const r = res();
    await handler(reqDispo({ cle, query: { logement: "CHIC 12" } }), r);
    assert.equal(r.statusCode, 404);
  }
});

test("seulement GET", async () => {
  const r = res();
  await handler(reqDispo({ method: "POST", query: { logement: "CHIC 12" } }), r);
  assert.equal(r.statusCode, 405);
});

test("appartement trouvé par id, nom, nom collé, résidence + numéro ; inconnu et ambigu refusés", () => {
  assert.equal(dispo.trouverAppartement("80092").id, "80092");
  assert.equal(dispo.trouverAppartement("CHIC 12").id, "80092");
  assert.equal(dispo.trouverAppartement("chic12").id, "80092");
  assert.equal(dispo.trouverAppartement("Belleville 12").id, "80092");
  assert.equal(dispo.trouverAppartement("Lantiez A7").id, "372417");
  assert.equal(dispo.trouverAppartement("v3").id, "446874");
  assert.throws(() => dispo.trouverAppartement("Chambre 999"), /introuvable/);
  assert.throws(() => dispo.trouverAppartement(""), /manquant/);
});

test("journée libre = nuit d'avant et nuit du jour libres ; départ et arrivée signalés", () => {
  const nuits = new Map([["2026-12-10", "occupee"], ["2026-12-11", "occupee"]]);
  const j = dispo.calculerJours("2026-12-09", 5, nuits);
  assert.deepEqual(j.map(x => [x.date, x.journeeLibre]), [
    ["2026-12-09", true], ["2026-12-10", false], ["2026-12-11", false], ["2026-12-12", false], ["2026-12-13", true],
  ]);
  assert.match(j[1].note, /arrivée/);
  assert.match(j[3].note, /départ/);
});

test("calcul complet : réservations de la sous-unité, annulées ignorées, blocage lu, rien que des GET", async () => {
  const f = fakeHostaway({ calendrier: [{ date: "2026-12-13", isAvailable: 0, status: "blocked" }] });
  globalThis.fetch = f;
  const out = await dispo.disponibilites({ logement: "CHIC 12", debut: "2026-12-10", jours: 6, fetchImpl: f });
  assert.equal(out.logement.id, "80092");
  const libres = out.jours.filter(j => j.journeeLibre).map(j => j.date);
  // nuits occupées 10 et 11, nuit 13 bloquée -> 12 = départ, 13/14 touchés par le blocage, 15 libre
  assert.deepEqual(libres, ["2026-12-15"]);
  assert.equal(out.premierJourLibre, "2026-12-15");
  assert.equal(out.blocagesLus, true);
  assert.ok(f.calls.filter(c => c.path !== "/v1/accessTokens").every(c => c.method === "GET"));
  assert.ok(!JSON.stringify(out).includes("Voyageur Secret"));
});

test("calendrier illisible (sous-unité) : réponse quand même, blocagesLus = false", async () => {
  const f = fakeHostaway({ calendrierEnErreur: true });
  globalThis.fetch = f;
  const out = await dispo.disponibilites({ logement: "CHIC 12", debut: "2026-12-12", jours: 3, fetchImpl: f });
  assert.equal(out.blocagesLus, false);
  assert.equal(out.premierJourLibre, "2026-12-13");
});
