// tests/stocks.test.mjs
// Gestion des stocks : lecture pour tout le personnel, écriture réservée à l'admin,
// données de départ reprises de l'Excel, liste chiffrée dans Firestore.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { SESSION_SECRET, ADMIN_PASSWORD, accessCookie, req, res, setCookieValue } from "./helpers.mjs";

const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
process.env.SESSION_SECRET = SESSION_SECRET;
process.env.FIREBASE_PROJECT_ID = "projet-test";
process.env.FIREBASE_CLIENT_EMAIL = "sa@projet-test.iam.gserviceaccount.com";
process.env.FIREBASE_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).replace(/\n/g, "\\n");

const auth = await import("../lib/adminAuth.js");
process.env.ADMIN_PASSWORD_HASH = auth.hashPassword(ADMIN_PASSWORD, { iterations: 100000 });
const stocks = await import("../lib/stocks.js");
const { retourAdmin } = await import("../lib/adminRetour.js");
const login = (await import("../pages/api/admin/login.js")).default;
const lecture = (await import("../pages/api/stocks.js")).default;
const ecriture = (await import("../pages/api/admin/stocks.js")).default;

// Faux Google + faux Firestore en mémoire, branché sur fetch global (les routes l'utilisent).
const docs = new Map();
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.host === "oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "jeton-google", expires_in: 3600 }), { status: 200 });
  if (u.host === "firestore.googleapis.com") {
    if ((opts.method || "GET") === "PATCH") { docs.set(u.pathname, JSON.parse(opts.body)); return new Response(opts.body, { status: 200 }); }
    return docs.has(u.pathname) ? new Response(JSON.stringify(docs.get(u.pathname)), { status: 200 }) : new Response("{}", { status: 404 });
  }
  throw new Error("Appel inattendu : " + url);
};

async function cookieAdmin() {
  const r = res();
  await login(req({ method: "POST", cookies: [accessCookie()], body: { password: ADMIN_PASSWORD } }), r);
  assert.equal(r.statusCode, 200);
  return `fp_admin=${encodeURIComponent(setCookieValue(r, "fp_admin"))}`;
}

test("données de départ : listes en cours et anciennes listes de l'Excel", () => {
  const l = stocks.listeDepart();
  assert.equal(l.length, 133);
  assert.equal(new Set(l.map(a => a.id)).size, l.length);
  const cafe = l.find(a => a.id === "x004");
  assert.deepEqual([cafe.article, cafe.description, cafe.quantite, cafe.dateLivraison, cafe.statut], ["Café", "L'OR Expresso", "5 cartons (5 boites X 10)", "2026-12-09", "commande"]);
  assert.equal(l.filter(a => a.residence === "Lantiez" && a.statut === "a_commander").length, 7);
  assert.ok(l.every(a => a.article));
});

test("lecture : code d'accès exigé ; sans enregistrement, les données de départ", async () => {
  let r = res();
  await lecture(req({}), r);
  assert.equal(r.statusCode, 401);
  r = res();
  await lecture(req({ cookies: [accessCookie()] }), r);
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.articles.length, 133);
  assert.equal(r.body.admin, false);
});

test("écriture : 404 sans session admin, même avec le code d'accès", async () => {
  const r = res();
  await ecriture(req({ method: "POST", cookies: [accessCookie()], body: { op: "supprimer", id: "x001" } }), r);
  assert.equal(r.statusCode, 404);
  assert.equal(docs.size, 0);
});

test("admin : ajouter, modifier, supprimer ; liste chiffrée dans Firestore", async () => {
  const c = [accessCookie(), await cookieAdmin()];
  let r = res();
  await ecriture(req({ method: "POST", cookies: c, body: { op: "ajouter", article: { residence: "Villiers", article: "  Éponges ", quantite: "2 paquets", statut: "bidon" } } }), r);
  assert.equal(r.statusCode, 200);
  const ajout = r.body.articles.at(-1);
  assert.deepEqual([ajout.residence, ajout.article, ajout.statut], ["Villiers", "Éponges", "a_commander"]);
  assert.equal(r.body.articles.length, 134);

  r = res();
  await ecriture(req({ method: "POST", cookies: c, body: { op: "modifier", id: ajout.id, article: { statut: "commande", dateCommande: "2026-12-05" } } }), r);
  assert.equal(r.body.articles.at(-1).statut, "commande");
  assert.equal(r.body.articles.at(-1).quantite, "2 paquets");

  r = res();
  await ecriture(req({ method: "POST", cookies: c, body: { op: "supprimer", id: "x001" } }), r);
  assert.equal(r.body.articles.length, 133);
  assert.ok(!r.body.articles.some(a => a.id === "x001"));

  const brut = JSON.stringify([...docs.values()]);
  assert.ok(!brut.includes("Éponges") && !brut.includes("Sac poubelle"), "contenu lisible dans Firestore");

  r = res();
  await lecture(req({ cookies: c }), r);
  assert.equal(r.body.admin, true);
  assert.ok(r.body.articles.some(a => a.article === "Éponges"));
  assert.ok(!r.body.articles.some(a => a.id === "x001"));
});

test("admin : refus des saisies invalides", async () => {
  const c = [accessCookie(), await cookieAdmin()];
  for (const body of [{ op: "ajouter", article: { article: "   " } }, { op: "modifier", id: "inexistant", article: {} }, { op: "vider" }]) {
    const r = res();
    await ecriture(req({ method: "POST", cookies: c, body }), r);
    assert.ok(r.statusCode >= 400 && r.statusCode < 500, JSON.stringify(body));
  }
});

test("retour après connexion admin : seulement vers les pages prévues", () => {
  assert.equal(retourAdmin("/stocks"), "/stocks");
  assert.equal(retourAdmin("https://exemple.com"), "/codes/admin");
  assert.equal(retourAdmin("//exemple.com"), "/codes/admin");
  assert.equal(retourAdmin(undefined), "/codes/admin");
});

const conso = await import("../lib/stocksConso.js");
const { sejoursDe } = await import("../pages/api/stocks-analyse.js");

test("consommation : réel = stock + commandé − stock suivant ; prévu = personnes × dose", () => {
  const suivi = conso.normaliserSuivi({ id: "c1", residence: "Belleville", nom: "Capsule", dose: 1, parColis: 50, points: [
    { id: "p1", date: "2026-12-01", stock: 100, commande: 200 },
    { id: "p2", date: "2026-12-10", stock: 220 },
  ] }, ["Belleville", "Lantiez", "Villiers"]);
  const sejours = [
    { residence: "Belleville", arrivee: "2026-12-01", personnes: 2 }, // compté (jour du 1er point inclus)
    { residence: "Belleville", arrivee: "2026-12-05", personnes: 50 },
    { residence: "Belleville", arrivee: "2026-12-10", personnes: 3 }, // pas encore consommé au 2e point
    { residence: "Lantiez", arrivee: "2026-12-05", personnes: 9 },   // autre résidence
    { residence: "Belleville", arrivee: "2026-12-20", personnes: 40 },
  ];
  const a = conso.analyserSuivi(suivi, sejours, "2026-12-12");
  const p = a.periodes[0];
  assert.deepEqual([p.personnes, p.reservations, p.prevu, p.reel, p.ecart], [52, 2, 52, 80, 28]);
  assert.equal(p.verdict, "plus");
  assert.equal(a.moyenneReelle, 1.54);
  // Depuis le 10/12 : 3 personnes (dose 1) -> stock estimé 217 ; 30 jours : 40 personnes × 1,54 = 62 -> suffisant.
  assert.equal(a.prevision.stockEstime, 217);
  assert.equal(a.prevision.besoin, 62);
  assert.equal(a.prevision.aCommander, 0);
  assert.equal(conso.verdict(0.05), "conforme");
  assert.equal(conso.verdict(-0.3), "moins");
});

test("réservations Hostaway : confirmées seulement, une ligne par réservation, résidence résolue", () => {
  const s = sejoursDe([
    { status: "new", arrivalDate: "2026-12-05", listingMapId: 445498, numberOfGuests: 3 },
    { status: "cancelled", arrivalDate: "2026-12-05", listingMapId: 445498, numberOfGuests: 4 },
    { status: "modified", arrivalDate: "2026-12-06", listingMapId: 999, adults: 2 },
  ], { 999: { residence: "Lantiez" } });
  assert.deepEqual(s, [
    { residence: "Villiers", arrivee: "2026-12-05", personnes: 3 },
    { residence: "Lantiez", arrivee: "2026-12-06", personnes: 2 },
  ]);
});

test("admin : suivre un consommable et enregistrer des points ; refusé sans admin", async () => {
  let r = res();
  await ecriture(req({ method: "POST", cookies: [accessCookie()], body: { op: "suivi_ajouter", suivi: { nom: "Sucrette" } } }), r);
  assert.equal(r.statusCode, 404);
  const c = [accessCookie(), await cookieAdmin()];
  r = res();
  await ecriture(req({ method: "POST", cookies: c, body: { op: "suivi_ajouter", suivi: { residence: "Villiers", nom: "Sucrette", unite: "sucrette", dose: "1", parColis: "100" } } }), r);
  assert.equal(r.statusCode, 200);
  const s = r.body.suivis.at(-1);
  assert.deepEqual([s.residence, s.nom, s.dose, s.parColis], ["Villiers", "Sucrette", 1, 100]);
  assert.ok(r.body.suivis.some(x => x.id === "c-bel-cafe"), "suivis de départ conservés");
  r = res();
  await ecriture(req({ method: "POST", cookies: c, body: { op: "point_ajouter", id: s.id, point: { date: "2026-12-05", stock: "40", commande: "200" } } }), r);
  assert.deepEqual(r.body.suivis.at(-1).points.map(p => [p.date, p.stock, p.commande]), [["2026-12-05", 40, 200]]);
  r = res();
  await ecriture(req({ method: "POST", cookies: c, body: { op: "point_ajouter", id: s.id, point: { date: "2026-12-06" } } }), r);
  assert.equal(r.statusCode, 400);
});
