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

test("état des stocks : réel = stock + reçu − stock suivant ; prévu = personnes × dose", () => {
  const R = ["Belleville", "Lantiez", "Villiers"];
  const etat = conso.normaliserStock({
    produits: [{ id: "cafe", residence: "Belleville", nom: "Capsule", unite: "capsule", dose: 1, parColis: 50 }],
    comptages: [
      { id: "k1", date: "2026-12-01", par: "Léa", quantites: { cafe: 100, inconnu: 5 } },
      { id: "k2", date: "2026-12-10", par: "Léa", quantites: { cafe: 220 } },
    ],
    receptions: [
      { id: "r1", date: "2026-12-01", produitId: "cafe", quantite: 200 },
      { id: "r2", date: "2026-12-10", produitId: "cafe", quantite: 50 }, // après le comptage du 10
    ],
  }, R);
  assert.deepEqual(etat.comptages[0].quantites, { cafe: 100 }, "article inconnu ignoré");
  const sejours = [
    { residence: "Belleville", arrivee: "2026-12-01", personnes: 2 },
    { residence: "Belleville", arrivee: "2026-12-05", personnes: 50 },
    { residence: "Belleville", arrivee: "2026-12-10", personnes: 3 },
    { residence: "Lantiez", arrivee: "2026-12-05", personnes: 9 },
    { residence: "Belleville", arrivee: "2026-12-20", personnes: 40 },
  ];
  const a = conso.analyserProduit(etat.produits[0], etat, sejours, "2026-12-12");
  const p = a.periodes[0];
  assert.deepEqual([p.personnes, p.reservations, p.recu, p.prevu, p.reel, p.ecart], [52, 2, 200, 52, 80, 28]);
  assert.equal(p.verdict, "plus");
  assert.equal(a.moyenneReelle, 1.54);
  // 220 + 50 reçus − 3 personnes depuis le 10 = 267 ; besoin 30 j = 40 × 1,54 = 62 -> suffisant.
  assert.deepEqual([a.recuDepuis, a.consoDepuis, a.stockEstime, a.prevision.besoin, a.aCommander, a.statut], [50, 3, 267, 62, 0, "ok"]);
  assert.equal(conso.verdict(0.05), "conforme");
  assert.equal(conso.verdict(-0.3), "moins");
});

test("état des stocks : article sans dose, seuil d'alerte", () => {
  const R = ["Belleville", "Lantiez", "Villiers"];
  const etat = conso.normaliserStock({
    produits: [{ id: "pq", residence: "Belleville", nom: "Papier toilette", unite: "rouleau", seuil: 40, parColis: 80 }],
    comptages: [{ id: "k1", date: "2026-12-05", par: "Léa", quantites: { pq: 30 } }],
  }, R);
  const a = conso.analyserProduit(etat.produits[0], etat, [], "2026-12-05");
  assert.deepEqual([a.stockEstime, a.prevision, a.aCommander, a.colis, a.statut], [30, null, 50, 1, "a_commander"]);
  const vide = conso.analyserProduit(etat.produits[0], { comptages: [], receptions: [] }, [], "2026-12-05");
  assert.equal(vide.statut, "inconnu");
});

test("ancien format (suivis + points) repris en comptages et réceptions", () => {
  const e = conso.normaliserStock({ suivis: [{ id: "c-bel-cafe", residence: "Belleville", nom: "Capsule café", dose: 1,
    points: [{ id: "p1", date: "2026-12-05", stock: 40, commande: 200 }] }] }, ["Belleville", "Lantiez", "Villiers"]);
  assert.deepEqual(e.comptages.map(c => [c.date, c.quantites]), [["2026-12-05", { "c-bel-cafe": 40 }]]);
  // Les autres articles proposés au départ ne disparaissent pas (bug du 05/12 : 3 articles seulement).
  assert.equal(e.produits.length, conso.PRODUITS_DEPART.length);
  assert.ok(e.produits.some(p => p.id === "p-bel-pq"));
  const sansPoint = conso.normaliserStock({ suivis: [{ id: "c-bel-cafe", nom: "Capsule café", dose: 1, points: [] }, { id: "c-bel-sucre", nom: "Sucrette" }, { id: "c-bel-the", nom: "Thé" }] }, ["Belleville", "Lantiez", "Villiers"]);
  assert.equal(sansPoint.produits.length, 13);
  const trois = conso.PRODUITS_DEPART.slice(0, 3);
  assert.equal(conso.normaliserStock({ produits: trois }, ["Belleville", "Lantiez", "Villiers"]).produits.length, 13, "écrit avant la v2 : complété");
  assert.equal(conso.normaliserStock({ produits: trois, v: 2 }, ["Belleville", "Lantiez", "Villiers"]).produits.length, 3, "v2 : choix de l'admin respecté");
  assert.deepEqual(e.receptions.map(r => [r.date, r.quantite]), [["2026-12-05", 200]]);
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

test("réceptionniste : saisit l'état des stocks et une livraison, rien d'autre", async () => {
  const c = [accessCookie()];
  const post = async (body, cookies = c) => { const r = res(); await lecture(req({ method: "POST", cookies, body }), r); return r; };
  let r = await post({ op: "comptage", par: "Léa", quantites: { "c-bel-cafe": "120", "p-bel-pq": 30 }, date: "2020-01-01" });
  assert.equal(r.statusCode, 200);
  const k = r.body.comptages.at(-1);
  assert.equal(k.date, new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date()), "date imposée = aujourd'hui");
  assert.deepEqual(k.quantites, { "c-bel-cafe": 120, "p-bel-pq": 30 });
  // Même jour : le comptage est complété, pas dupliqué.
  r = await post({ op: "comptage", par: "Léa", quantites: { "c-bel-the": 15 } });
  assert.equal(r.body.comptages.length, 1);
  assert.deepEqual(r.body.comptages[0].quantites, { "c-bel-cafe": 120, "p-bel-pq": 30, "c-bel-the": 15 });
  r = await post({ op: "reception", par: "Léa", produitId: "c-bel-cafe", quantite: 250 });
  assert.equal(r.body.receptions.at(-1).quantite, 250);
  assert.equal((await post({ op: "comptage", quantites: { "c-bel-cafe": 1 } })).statusCode, 400, "nom obligatoire");
  for (const body of [{ op: "produit_supprimer", id: "c-bel-cafe" }, { op: "supprimer", id: "x002" }, { op: "comptage_supprimer", id: k.id }]) {
    assert.equal((await post(body)).statusCode, 403, body.op);
  }
  assert.equal((await post({ op: "comptage", par: "x", quantites: { a: 1 } }, [])).statusCode, 401, "sans code d'accès");
});

test("admin : gère les articles et supprime une saisie", async () => {
  let r = res();
  await ecriture(req({ method: "POST", cookies: [accessCookie()], body: { op: "produit_ajouter", produit: { nom: "Sopalin" } } }), r);
  assert.equal(r.statusCode, 404);
  const c = [accessCookie(), await cookieAdmin()];
  r = res();
  await ecriture(req({ method: "POST", cookies: c, body: { op: "produit_ajouter", produit: { residence: "Villiers", nom: "Sopalin", unite: "rouleau", dose: "", seuil: "6" } } }), r);
  assert.equal(r.statusCode, 200);
  const p = r.body.produits.at(-1);
  assert.deepEqual([p.residence, p.nom, p.dose, p.seuil], ["Villiers", "Sopalin", null, 6]);
  r = res();
  await ecriture(req({ method: "POST", cookies: c, body: { op: "comptage", par: "mikhael", date: "2026-11-30", quantites: { [p.id]: 4 } } }), r);
  assert.ok(r.body.comptages.some(k => k.date === "2026-11-30"), "l'admin peut dater");
  const k = r.body.comptages.find(x => x.date === "2026-11-30");
  r = res();
  await ecriture(req({ method: "POST", cookies: c, body: { op: "comptage_supprimer", id: k.id } }), r);
  assert.ok(!r.body.comptages.some(x => x.id === k.id));
  r = res();
  await ecriture(req({ method: "POST", cookies: c, body: { op: "produit_supprimer", id: p.id } }), r);
  assert.ok(!r.body.produits.some(x => x.id === p.id));
});
