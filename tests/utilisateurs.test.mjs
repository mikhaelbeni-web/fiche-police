// tests/utilisateurs.test.mjs
// Un code par personne : le code seul ouvre le logiciel et dit qui est connecté.
// Codes stockés en empreinte seulement, admin seul à gérer la liste, ancien code
// commun refusé dès qu'un utilisateur est en poste (secours seulement si liste vide).
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { SESSION_SECRET, ADMIN_PASSWORD, accessCookie, req, res, setCookieValue } from "./helpers.mjs";

const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
process.env.SESSION_SECRET = SESSION_SECRET;
process.env.ACCESS_CODE = "4242";
process.env.FIREBASE_PROJECT_ID = "projet-test";
process.env.FIREBASE_CLIENT_EMAIL = "sa@projet-test.iam.gserviceaccount.com";
process.env.FIREBASE_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).replace(/\n/g, "\\n");

const adminAuth = await import("../lib/adminAuth.js");
process.env.ADMIN_PASSWORD_HASH = adminAuth.hashPassword(ADMIN_PASSWORD, { iterations: 100000 });
const U = await import("../lib/utilisateurs.js");
const store = await import("../lib/utilisateursStore.js");
const h = await import("../lib/hostaway.js");
const authMod = await import("../pages/api/auth.js");
const auth = authMod.default;
const login = (await import("../pages/api/admin/login.js")).default;
const adminRoute = (await import("../pages/api/admin/utilisateurs.js")).default;
const listeRoute = (await import("../pages/api/utilisateurs.js")).default;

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

function reset() { docs.clear(); store._resetUtilisateursCacheForTests(); authMod._resetEssaisForTests(); }

async function cookieAdmin() {
  const r = res();
  await login(req({ method: "POST", cookies: [accessCookie()], body: { password: ADMIN_PASSWORD } }), r);
  assert.equal(r.statusCode, 200);
  return `fp_admin=${encodeURIComponent(setCookieValue(r, "fp_admin"))}`;
}

async function adminPost(body) {
  const r = res();
  await adminRoute(req({ method: "POST", cookies: [accessCookie(), await cookieAdmin()], body }), r);
  return r;
}

async function entrer(code) {
  const r = res();
  await auth(req({ method: "POST", body: { code } }), r);
  return r;
}

const cookieDe = r => `fp_session=${encodeURIComponent(setCookieValue(r, "fp_session"))}`;

// ---------- Règles pures ----------

test("création : prénom et code obligatoires, code de 4 à 8 chiffres, jamais en clair", () => {
  let d = U.normaliserDoc(null);
  assert.throws(() => U.appliquer(d, { op: "creer", nom: "", code: "123456" }), /obligatoire/);
  assert.throws(() => U.appliquer(d, { op: "creer", nom: "Fatou", code: "12" }), /4 à 8 chiffres/);
  assert.throws(() => U.appliquer(d, { op: "creer", nom: "Fatou", code: "12ab56" }), /4 à 8 chiffres/);
  d = U.appliquer(d, { op: "creer", nom: "  Fatou ", code: "123456" });
  assert.equal(d.utilisateurs[0].nom, "Fatou");
  assert.ok(!JSON.stringify(d).includes("123456"), "le code n'est stocké qu'en empreinte");
  assert.equal(U.trouverParCode(d, "123456").nom, "Fatou");
  assert.equal(U.trouverParCode(d, "654321"), null);
});

test("deux personnes ne peuvent pas avoir le même code ni le même prénom ; le code commun est interdit", () => {
  let d = U.appliquer(U.normaliserDoc(null), { op: "creer", nom: "Fatou", code: "123456" });
  assert.throws(() => U.appliquer(d, { op: "creer", nom: "Karim", code: "123456" }), /autre utilisateur/);
  assert.throws(() => U.appliquer(d, { op: "creer", nom: "fatou", code: "999999" }), /existe déjà/);
  assert.throws(() => U.appliquer(d, { op: "creer", nom: "Karim", code: "4242" }, { interdits: ["4242"] }), /utilisé ailleurs/);
  d = U.appliquer(d, { op: "creer", nom: "Karim", code: "999999" }, { id: "karim0001" });
  // Changer son propre code pour le même n'est pas un doublon.
  d = U.appliquer(d, { op: "modifier", id: "karim0001", code: "999999" });
  assert.equal(U.trouverParCode(d, "999999").nom, "Karim");
});

test("plus en poste : le code ne marche plus et le prénom sort des listes", () => {
  let d = U.appliquer(U.normaliserDoc(null), { op: "creer", nom: "Zack", code: "111111" }, { id: "zack00001" });
  d = U.appliquer(d, { op: "creer", nom: "Fatou", code: "222222" });
  assert.deepEqual(U.nomsEnPoste(d), ["Fatou", "Zack"]);
  d = U.appliquer(d, { op: "modifier", id: "zack00001", enPoste: false });
  assert.equal(U.trouverParCode(d, "111111"), null);
  assert.deepEqual(U.nomsEnPoste(d), ["Fatou"]);
});

test("le dernier utilisateur en poste ne peut être ni supprimé ni retiré du poste", () => {
  let d = U.appliquer(U.normaliserDoc(null), { op: "creer", nom: "Mikhael", code: "135790" }, { id: "mikh00001" });
  assert.throws(() => U.appliquer(d, { op: "supprimer", id: "mikh00001" }), /dernier utilisateur/);
  assert.throws(() => U.appliquer(d, { op: "modifier", id: "mikh00001", enPoste: false }), /dernier utilisateur/);
  d = U.appliquer(d, { op: "creer", nom: "Fatou", code: "222222" }, { id: "fatou0001" });
  d = U.appliquer(d, { op: "modifier", id: "mikh00001", enPoste: false });
  assert.deepEqual(U.nomsEnPoste(d), ["Fatou"]);
  assert.throws(() => U.appliquer(d, { op: "supprimer", id: "fatou0001" }), /dernier utilisateur/);
  d = U.appliquer(d, { op: "supprimer", id: "mikh00001" }); // hors poste : supprimable
  assert.equal(d.utilisateurs.length, 1);
  assert.throws(() => U.appliquer(d, { op: "codePartage", valeur: true }), /inconnue/, "plus de bouton pour réactiver le code commun");
});

test("jeton de session personnel : signé avec l'identifiant, falsification refusée", () => {
  const { token } = h.makeSessionToken(Date.now(), "abc123def456");
  assert.deepEqual(h.sessionTokenInfo(token).uid, "abc123def456");
  const parts = token.split(".");
  const falsifie = [parts[0], parts[1], "zzz999zzz999", parts[3]].join(".");
  assert.equal(h.sessionTokenInfo(falsifie), null, "changer l'identifiant casse la signature");
  assert.equal(h.verifySession(req({ cookies: [`fp_session=${encodeURIComponent(token)}`] })), true);
});

// ---------- Routes ----------

test("Espace admin > Utilisateurs : 404 sans session admin", async () => {
  reset();
  for (const cookies of [[], [accessCookie()]]) {
    const r = res();
    await adminRoute(req({ method: "POST", cookies, body: { op: "creer", nom: "X", code: "123456" } }), r);
    assert.equal(r.statusCode, 404);
  }
  assert.equal(docs.size, 0);
});

test("parcours complet : l'admin crée, la personne entre avec son code seul, son prénom est connu", async () => {
  reset();
  let r = await adminPost({ op: "creer", nom: "Fatou", code: "123456" });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.utilisateurs[0].nom, "Fatou");
  assert.equal(r.body.utilisateurs[0].aUnCode, true);
  assert.ok(!JSON.stringify(r.body).includes("123456"), "le code n'est jamais renvoyé");
  assert.ok(!("empreinte" in r.body.utilisateurs[0]), "l'empreinte non plus");
  const stocke = JSON.stringify([...docs.values()]);
  assert.ok(!stocke.includes("Fatou") && !stocke.includes("123456"), "document chiffré dans Firestore");

  r = await entrer("123456");
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.nom, "Fatou");
  assert.equal(r.body.personnelGere, true);
  assert.match(String(r.headers["set-cookie"]), /Max-Age=18000/);
  const c = cookieDe(r);

  const g = res();
  await auth(req({ cookies: [c] }), g);
  assert.equal(g.body.authenticated, true);
  assert.equal(g.body.nom, "Fatou");
  assert.equal(g.headers["set-cookie"], undefined, "l'usage ne prolonge pas la session");

  const l = res();
  await listeRoute(req({ cookies: [c] }), l);
  assert.deepEqual(l.body, { gere: true, noms: ["Fatou"] });

  assert.equal(await store.nomConnecte(req({ cookies: [c] })), "Fatou");
  assert.equal(await store.nomConnecte(req({ cookies: [accessCookie()] })), null);
});

test("supprimer ou retirer du poste ferme la session de la personne", async () => {
  reset();
  await adminPost({ op: "creer", nom: "Mikhael", code: "135790" });
  let r = await adminPost({ op: "creer", nom: "Zack", code: "777777" });
  const id = r.body.utilisateurs.find(u => u.nom === "Zack").id;
  const c = cookieDe(await entrer("777777"));

  r = await adminPost({ op: "modifier", id, enPoste: false });
  assert.equal(r.statusCode, 200);
  let g = res();
  await auth(req({ cookies: [c] }), g);
  assert.equal(g.body.authenticated, false);
  assert.match(String(g.headers["set-cookie"]), /Max-Age=0/, "cookie effacé");
  assert.equal((await entrer("777777")).statusCode, 401);

  await adminPost({ op: "modifier", id, enPoste: true });
  assert.equal((await entrer("777777")).statusCode, 200);
  await adminPost({ op: "supprimer", id });
  g = res();
  await auth(req({ cookies: [c] }), g);
  assert.equal(g.body.authenticated, false);
  assert.equal((await entrer("777777")).statusCode, 401);
});

test("code commun : refusé dès qu'un utilisateur est en poste, secours seulement si la liste est vide", async () => {
  reset();
  let r = await entrer("4242");
  assert.equal(r.statusCode, 200, "liste vide : le code commun permet à l'admin d'entrer pour créer les utilisateurs");
  assert.equal(r.body.nom, null);
  const commun = cookieDe(r);

  await adminPost({ op: "creer", nom: "Mikhael", code: "135790" });
  assert.equal((await entrer("4242")).statusCode, 401, "code commun refusé");
  const g = res();
  await auth(req({ cookies: [commun] }), g);
  assert.equal(g.body.authenticated, false, "session ouverte avec le code commun fermée");
  assert.match(g.body.raison, /code personnel/);
  r = await entrer("135790");
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.nom, "Mikhael");
});

test("Firestore injoignable : le code commun n'ouvre plus rien", async () => {
  reset();
  await adminPost({ op: "creer", nom: "Mikhael", code: "135790" });
  store._resetUtilisateursCacheForTests();
  const vraiFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("réseau coupé"); };
  try {
    assert.equal((await entrer("4242")).statusCode, 401);
  } finally { globalThis.fetch = vraiFetch; }
});

test("le code commun ne peut pas devenir un code personnel", async () => {
  reset();
  const r = await adminPost({ op: "creer", nom: "Fatou", code: "4242" });
  assert.equal(r.statusCode, 400);
});

test("verrou d'entrée : trop d'essais ratés depuis la même adresse → 429", async () => {
  reset();
  for (let i = 0; i < 10; i++) {
    const r = res();
    await auth(req({ method: "POST", body: { code: "000000" }, ip: "203.0.113.9" }), r);
    assert.equal(r.statusCode, 401);
  }
  const r = res();
  await auth(req({ method: "POST", body: { code: "4242" }, ip: "203.0.113.9" }), r);
  assert.equal(r.statusCode, 429);
});

test("DELETE /api/auth : « Changer de personne » efface le cookie", async () => {
  const r = res();
  await auth(req({ method: "DELETE", cookies: [accessCookie()] }), r);
  assert.match(String(r.headers["set-cookie"]), /fp_session=;.*Max-Age=0/);
});

// ---------- Utilisateur « Admin » : son code seul donne l'accès complet ----------

test("admin : son code ouvre l'Espace admin sans mot de passe ; un non-admin n'y a pas accès", async () => {
  reset();
  await adminPost({ op: "creer", nom: "Mikhael", code: "135790", admin: true });
  let r = await adminPost({ op: "creer", nom: "Fatou", code: "222222" });
  assert.equal(r.body.utilisateurs.find(u => u.nom === "Mikhael").admin, true);
  assert.equal(r.body.utilisateurs.find(u => u.nom === "Fatou").admin, false);

  const lire = async cookies => { const x = res(); await adminRoute(req({ method: "GET", cookies }), x); return x.statusCode; };

  r = await entrer("135790");
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.admin, true);
  const sessMikhael = cookieDe(r);
  const adminMikhael = `fp_admin=${encodeURIComponent(setCookieValue(r, "fp_admin"))}`;
  assert.ok(setCookieValue(r, "fp_admin"), "cookie admin posé à la connexion");
  assert.equal(await lire([sessMikhael, adminMikhael]), 200, "Espace admin ouvert avec le seul code");
  let g = res();
  await auth(req({ cookies: [sessMikhael, adminMikhael] }), g);
  assert.equal(g.body.admin, true);

  r = await entrer("222222");
  assert.equal(r.body.admin, false);
  assert.match(String(r.headers["set-cookie"]), /fp_admin=;.*Max-Age=0/, "la connexion d'un non-admin efface l'accès admin du poste");
  const sessFatou = cookieDe(r);
  assert.equal(await lire([sessFatou]), 404);
  assert.equal(await lire([sessFatou, adminMikhael]), 404, "le cookie admin de Mikhael ne vaut pas avec la session de Fatou");
  g = res();
  await auth(req({ cookies: [sessFatou] }), g);
  assert.equal(g.body.admin, false);

  const d = res();
  await auth(req({ method: "DELETE", cookies: [sessMikhael, adminMikhael] }), d);
  assert.match(String(d.headers["set-cookie"]), /fp_admin=;.*Max-Age=0/, "Se déconnecter ferme aussi l'accès admin");
});

test("admin : la case se coche et se décoche ; le rôle compte à la connexion suivante", async () => {
  reset();
  await adminPost({ op: "creer", nom: "Mikhael", code: "135790" });
  let r = await adminPost({ op: "creer", nom: "Karim", code: "246802" });
  const id = r.body.utilisateurs.find(u => u.nom === "Karim").id;
  assert.equal((await entrer("246802")).body.admin, false);
  r = await adminPost({ op: "modifier", id, admin: true });
  assert.equal(r.body.utilisateurs.find(u => u.id === id).admin, true);
  assert.equal((await entrer("246802")).body.admin, true);
  await adminPost({ op: "modifier", id, admin: false });
  const e = await entrer("246802");
  assert.equal(e.body.admin, false);
  assert.match(String(e.headers["set-cookie"]), /fp_admin=;.*Max-Age=0/);
});

test("mot de passe admin (secours) : l'accès est lié à la session de la personne qui l'a tapé", async () => {
  reset();
  await adminPost({ op: "creer", nom: "Mikhael", code: "135790" });
  await adminPost({ op: "creer", nom: "Fatou", code: "222222" });
  const sessFatou = cookieDe(await entrer("222222"));
  const sessMikhael = cookieDe(await entrer("135790"));
  const lr = res();
  await login(req({ method: "POST", cookies: [sessFatou], body: { password: ADMIN_PASSWORD } }), lr);
  assert.equal(lr.statusCode, 200);
  const adminFatou = `fp_admin=${encodeURIComponent(setCookieValue(lr, "fp_admin"))}`;
  const lire = async cookies => { const x = res(); await adminRoute(req({ method: "GET", cookies }), x); return x.statusCode; };
  assert.equal(await lire([sessFatou, adminFatou]), 200);
  assert.equal(await lire([sessMikhael, adminFatou]), 404);
});
