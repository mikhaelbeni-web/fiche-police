// tests/taches.test.mjs
// Tâches Hostaway de l'équipe (lib/taches.js, route /api/taches) :
//   - sans la clé partagée : 404 ; seulement GET ;
//   - tâches annulées ou supprimées écartées ; appartement résolu ; tâche faite repérée ;
//   - pagination ; rien d'autre que des GET vers Hostaway ;
//   - ?champs=1 : noms des champs seulement, aucune valeur.
import test from "node:test";
import assert from "node:assert/strict";
import { req, res } from "./helpers.mjs";

process.env.DISPO_CLE = "cle-dispo-de-test-0123456789abcdef";
process.env.HOSTAWAY_ACCOUNT_ID = "1234";
process.env.HOSTAWAY_API_KEY = "cle-hostaway-de-test";
const lib = await import("../lib/taches.js");
const handler = (await import("../pages/api/taches.js")).default;

const TACHES = [
  { id: 11, listingMapId: 80092, title: "Fuite sous l'évier", description: "Signalée par le ménage", status: "pending", insertedOn: "2026-12-01 10:00:00", shouldEndBy: "2026-12-05" },
  { id: 12, listingMapId: 80092, title: "Ampoule salle de bain", status: "completed", insertedOn: "2026-11-20 09:00:00", completedAt: "2026-11-21 15:00:00" },
  { id: 13, listingMapId: 372417, title: "Ancienne demande", status: "cancelled", insertedOn: "2026-11-10" },
  { id: 14, listingMapId: 372417, title: "Supprimée", status: "pending", isDeleted: 1 },
  { id: 15, listingMapId: 999999, listingName: "Logement inconnu", title: "Porte qui frotte", status: "inProgress", insertedOn: "2026-12-02 08:00:00", reservationId: 777, guestName: "Voyageur Secret" },
];

function fakeHostaway(pages = [TACHES]) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, method: opts.method || "GET", offset: u.searchParams.get("offset") });
    if (u.pathname === "/v1/accessTokens") return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
    if (u.pathname === "/v1/tasks") {
      const i = Number(u.searchParams.get("offset") || 0) / lib.PAGE;
      return new Response(JSON.stringify({ result: pages[i] || [] }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

const AUTH = `Bearer ${process.env.DISPO_CLE}`;
function reqT({ method = "GET", query = {}, cle = AUTH } = {}) {
  const r = req({ method });
  r.query = query;
  if (cle) r.headers.authorization = cle;
  return r;
}

test("sans la bonne clé : 404 ; seulement GET", async () => {
  for (const cle of [null, "Bearer mauvaise-cle-mais-assez-longue-xxxx"]) {
    const r = res();
    await handler(reqT({ cle }), r);
    assert.equal(r.statusCode, 404);
  }
  const r = res();
  await handler(reqT({ method: "POST" }), r);
  assert.equal(r.statusCode, 405);
});

test("annulées et supprimées écartées, appartement résolu, faite repérée, plus récentes d'abord", async () => {
  const f = fakeHostaway();
  globalThis.fetch = f;
  const out = await lib.taches({ fetchImpl: f });
  assert.deepEqual(out.taches.map(t => t.id), ["15", "11", "12"]);
  const fuite = out.taches.find(t => t.id === "11");
  assert.equal(fuite.appartement, "CHIC 12");
  assert.equal(fuite.creeLe, "2026-12-01");
  assert.equal(fuite.finPrevue, "2026-12-05");
  assert.equal(fuite.faite, false);
  assert.equal(out.taches.find(t => t.id === "12").faite, true);
  assert.equal(out.taches.find(t => t.id === "15").appartement, "Logement inconnu");
  assert.ok(!JSON.stringify(out).includes("Voyageur Secret"));
  assert.ok(f.calls.filter(c => c.path !== "/v1/accessTokens").every(c => c.method === "GET"));
});

test("pagination : page pleine -> page suivante lue", async () => {
  const pleine = Array.from({ length: lib.PAGE }, (_, i) => ({ id: 1000 + i, listingMapId: 80092, title: "T" + i, status: "pending" }));
  const f = fakeHostaway([pleine, [TACHES[0]]]);
  globalThis.fetch = f;
  const out = await lib.taches({ fetchImpl: f });
  assert.equal(out.total, lib.PAGE + 1);
  assert.deepEqual(f.calls.filter(c => c.path === "/v1/tasks").map(c => c.offset), ["0", String(lib.PAGE)]);
});

test("?champs=1 : noms des champs seulement", async () => {
  const f = fakeHostaway();
  globalThis.fetch = f;
  const out = await lib.taches({ fetchImpl: f, champs: true });
  assert.ok(out.champs.includes("listingMapId"));
  assert.ok(!JSON.stringify(out).includes("Fuite"));
});
