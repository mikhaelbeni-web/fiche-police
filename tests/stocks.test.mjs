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
