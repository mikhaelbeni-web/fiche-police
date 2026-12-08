// tests/journal.test.mjs
// Journal « qui a fait quoi » : l'auteur vient TOUJOURS de la session (code saisi), jamais
// de la page ; entrées chiffrées, numérotées et signées ; suppression ou falsification repérées.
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
const J = await import("../lib/journal.js");
const store = await import("../lib/utilisateursStore.js");
const authMod = await import("../pages/api/auth.js");
const auth = authMod.default;
const login = (await import("../pages/api/admin/login.js")).default;
const utilisateurs = (await import("../pages/api/admin/utilisateurs.js")).default;
const journalRoute = (await import("../pages/api/journal.js")).default;
const journalAdmin = (await import("../pages/api/admin/journal.js")).default;

// Faux Firestore : documents simples, :commit (avec incrément et précondition), :runQuery.
const docs = new Map(); // chemin relatif -> fields
const BASE = "/v1/projects/projet-test/databases/(default)/documents";
const relatif = name => name.split("/documents/")[1];
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
  if (u.host === "oauth2.googleapis.com") return json({ access_token: "jeton-google", expires_in: 3600 });
  if (u.host !== "firestore.googleapis.com") throw new Error("Appel inattendu : " + url);
  const path = decodeURIComponent(u.pathname);
  const method = opts.method || "GET";
  if (path === `${BASE}:commit`) {
    const { writes } = JSON.parse(opts.body);
    for (const w of writes) if (w.currentDocument?.exists === false && docs.has(relatif(w.update.name))) return json({ error: { message: "existe déjà" } }, 409);
    const writeResults = writes.map(w => {
      const k = relatif(w.update.name);
      const cur = { ...(docs.get(k) || {}) };
      if (w.updateMask) for (const f of w.updateMask.fieldPaths) cur[f] = w.update.fields[f];
      else Object.assign(cur, w.update.fields);
      Object.keys(cur).forEach(f => { if (!w.updateMask && !(f in w.update.fields)) delete cur[f]; });
      const transformResults = (w.updateTransforms || []).map(t => {
        const v = Number(cur[t.fieldPath]?.integerValue || 0) + Number(t.increment.integerValue);
        cur[t.fieldPath] = { integerValue: String(v) };
        return { integerValue: String(v) };
      });
      docs.set(k, cur);
      return { transformResults };
    });
    return json({ writeResults });
  }
  if (path === `${BASE}:runQuery`) {
    const q = JSON.parse(opts.body).structuredQuery;
    const coll = q.from[0].collectionId;
    const val = q.where.fieldFilter.value.stringValue;
    const out = [...docs.entries()].filter(([k, f]) => k.startsWith(coll + "/") && f.jour?.stringValue === val)
      .map(([k, f]) => ({ document: { name: `projects/projet-test/databases/(default)/documents/${k}`, fields: f } }));
    return json(out.length ? out : [{ readTime: "x" }]);
  }
  const k = path.slice(BASE.length + 1);
  if (method === "PATCH") { docs.set(k, JSON.parse(opts.body).fields); return json({}); }
  return docs.has(k) ? json({ fields: docs.get(k) }) : json({}, 404);
};

function reset() { docs.clear(); store._resetUtilisateursCacheForTests(); authMod._resetEssaisForTests(); }

async function cookieAdmin() {
  const r = res();
  await login(req({ method: "POST", cookies: [accessCookie()], body: { password: ADMIN_PASSWORD } }), r);
  return `fp_admin=${encodeURIComponent(setCookieValue(r, "fp_admin"))}`;
}
const cookieDe = r => `fp_session=${encodeURIComponent(setCookieValue(r, "fp_session"))}`;


async function lireJour() {
  const r = res();
  const rq = req({ cookies: [accessCookie(), await cookieAdmin()] });
  rq.query = {};
  await journalAdmin(rq, r);
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  return r.body;
}

const ENTREE = { type: "suppression", chemin: "cash_entries/abc123", page: "/taxes", heure: Date.now(),
  changements: [{ champ: "montant", avant: "50", apres: "" }] };

test("règles : entrée invalide refusée, changements lisibles", () => {
  assert.equal(J.nettoyerEntree({ type: "pirate", chemin: "a/b" }), null);
  assert.equal(J.nettoyerEntree({ type: "ajout", chemin: "a" }), null);
  assert.equal(J.nettoyerEntree({ type: "ajout", chemin: "a//b/c" }), null);
  const e = J.nettoyerEntree({ ...ENTREE, qui: "Faux nom" });
  assert.equal(e.collection, "cash_entries");
  assert.equal(e.docId, "abc123");
  assert.ok(!("qui" in e), "la page ne peut pas fournir l'auteur");
  assert.deepEqual(J.changementsEntre({ a: 1, b: 2 }, { b: 3 }, { partiel: true }), [{ champ: "b", avant: "2", apres: "3" }]);
  assert.equal(J.libelleZone("cash_entries"), "Espèces : saisies");
});

test("POST /api/journal sans session : 401, rien d'écrit", async () => {
  reset();
  const r = res();
  await journalRoute(req({ method: "POST", body: { entrees: [ENTREE] } }), r);
  assert.equal(r.statusCode, 401);
  assert.equal(docs.size, 0);
});

test("l'auteur vient du code personnel, pas de la page ; contenu chiffré", async () => {
  reset();
  let r = res();
  await utilisateurs(req({ method: "POST", cookies: [accessCookie(), await cookieAdmin()], body: { op: "creer", nom: "Fatou", code: "123456" } }), r);
  assert.equal(r.statusCode, 200);
  r = res();
  await auth(req({ method: "POST", body: { code: "123456" } }), r);
  const c = cookieDe(r);

  r = res();
  await journalRoute(req({ method: "POST", cookies: [c], body: { entrees: [{ ...ENTREE, qui: "Zack" }], declare: "Zack" } }), r);
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.ecrites, 1);

  const brut = JSON.stringify([...docs.entries()].filter(([k]) => k.startsWith("journal_activite/")));
  assert.ok(!brut.includes("Fatou") && !brut.includes("cash_entries"), "rien de lisible dans Firestore");

  const j = await lireJour();
  const sup = j.entrees.find(e => e.type === "suppression");
  assert.equal(sup.qui, "Fatou", "le prénom vient du code, pas de « Zack » envoyé par la page");
  assert.equal(sup.collection, "cash_entries");
  assert.deepEqual(sup.changements, ENTREE.changements);
  const cx = j.entrees.find(e => e.type === "connexion" && e.qui === "Fatou");
  assert.ok(cx, "la connexion avec le code est notée");
  assert.deepEqual(j.manquants, []);
  assert.deepEqual(j.falsifiees, []);
});

test("code commun : auteur « Code commun », prénom choisi gardé comme simple déclaration", async () => {
  reset();
  const r = res();
  await journalRoute(req({ method: "POST", cookies: [accessCookie()], body: { entrees: [ENTREE], declare: "Thomas" } }), r);
  assert.equal(r.statusCode, 200);
  const j = await lireJour();
  const e = j.entrees.find(x => x.type === "suppression");
  assert.equal(e.qui, "Code commun");
  assert.equal(e.declare, "Thomas");
});

test("code refusé : noté sans jamais écrire le code tapé", async () => {
  reset();
  const r = res();
  await auth(req({ method: "POST", body: { code: "987654" } }), r);
  assert.equal(r.statusCode, 401);
  const j = await lireJour();
  const e = j.entrees.find(x => x.type === "echec-connexion");
  assert.ok(e);
  assert.ok(!JSON.stringify(j).includes("987654"));
});

test("le code d'un utilisateur n'apparaît jamais dans le journal", async () => {
  reset();
  const r = res();
  await utilisateurs(req({ method: "POST", cookies: [accessCookie(), await cookieAdmin()], body: { op: "creer", nom: "Karim", code: "246810" } }), r);
  const j = await lireJour();
  assert.ok(j.entrees.some(e => e.collection === "utilisateurs" && e.type === "ajout"));
  assert.ok(!JSON.stringify(j).includes("246810"));
});

test("entrée supprimée ou modifiée dans la base : repérée", async () => {
  reset();
  const r = res();
  await journalRoute(req({ method: "POST", cookies: [accessCookie()], body: { entrees: [ENTREE, { ...ENTREE, chemin: "cash_entries/x2" }, { ...ENTREE, chemin: "cash_entries/x3" }] } }), r);
  assert.equal(r.statusCode, 200);
  const cles = [...docs.keys()].filter(k => k.startsWith("journal_activite/")).sort();
  assert.equal(cles.length, 3);
  docs.delete(cles[1]);
  const f = docs.get(cles[2]);
  f.data = { stringValue: f.data.stringValue.replace(/.$/, c => (c === "A" ? "B" : "A")) };
  const j = await lireJour();
  assert.deepEqual(j.manquants, [2]);
  assert.equal(j.falsifiees.length, 1, JSON.stringify(j.falsifiees) + JSON.stringify(j.entrees.map(e => [e.n, e.type])));
  assert.equal(j.entrees.filter(e => e.type === "suppression").length, 1, "seule l'entrée intacte reste lisible");
});

test("Espace admin > Journal : 404 sans session admin", async () => {
  const r = res();
  const rq = req({ cookies: [accessCookie()] });
  rq.query = {};
  await journalAdmin(rq, r);
  assert.equal(r.statusCode, 404);
});

test("aucune page n'écrit dans Firestore sans passer par le journal", async () => {
  const fsMod = await import("node:fs");
  const pathMod = await import("node:path");
  const fichiers = [];
  const parcourir = d => fsMod.readdirSync(d, { withFileTypes: true }).forEach(e => {
    const p = pathMod.join(d, e.name);
    if (e.isDirectory()) parcourir(p); else if (p.endsWith(".js")) fichiers.push(p);
  });
  ["pages", "components", "hooks", "lib"].forEach(parcourir);
  const fautifs = fichiers.filter(f => !["lib/firestoreTrace.js", "lib/firebase.js"].includes(f.replace(/\\/g, "/")))
    .filter(f => /["']firebase\/firestore["']/.test(fsMod.readFileSync(f, "utf8")));
  assert.deepEqual(fautifs, [], "importer Firestore depuis lib/firestoreTrace.js");
});

test("connexion ou code refusé : pas d'« admin » hérité du cookie de la personne d'avant", async () => {
  reset();
  const admin = await cookieAdmin();
  let r = res();
  await utilisateurs(req({ method: "POST", cookies: [accessCookie(), admin], body: { op: "creer", nom: "Fatou", code: "135790" } }), r);
  assert.equal(r.statusCode, 200);
  r = res();
  await auth(req({ method: "POST", cookies: [accessCookie(), admin], body: { code: "000999" } }), r);
  assert.equal(r.statusCode, 401);
  r = res();
  await auth(req({ method: "POST", cookies: [accessCookie(), admin], body: { code: "135790" } }), r);
  assert.equal(r.statusCode, 200);
  const j = await lireJour();
  const refus = j.entrees.find(e => e.type === "echec-connexion");
  assert.equal(refus.admin, false);
  assert.equal(refus.uid, null);
  const cx = j.entrees.find(e => e.type === "connexion" && e.qui === "Fatou");
  assert.equal(cx.admin, false, "Fatou n'est pas admin, même si le poste avait un accès admin ouvert avant elle");
});

test("action envoyée après coup : heure réelle gardée, et jamais mise au nom de la personne suivante", async () => {
  reset();
  let r = res();
  await utilisateurs(req({ method: "POST", cookies: [accessCookie(), await cookieAdmin()], body: { op: "creer", nom: "Karim", code: "112233" } }), r);
  r = res();
  await auth(req({ method: "POST", body: { code: "112233" } }), r);
  const c = cookieDe(r);
  const envoi = Date.now() + 7 * 60 * 1000; // horloge de l'appareil en avance de 7 min : sans effet
  r = res();
  await journalRoute(req({ method: "POST", cookies: [c], body: { envoi, declare: "Karim", entrees: [
    { ...ENTREE, chemin: "cash_entries/recente", heure: envoi - 20 * 1000, nom: "Karim" },
    { ...ENTREE, chemin: "cash_entries/ancienne", heure: envoi - 3 * 3600 * 1000, nom: "Zack" },
  ] } }), r);
  assert.equal(r.statusCode, 200);
  const j = await lireJour();
  const recente = j.entrees.find(e => e.docId === "recente");
  assert.equal(recente.qui, "Karim");
  assert.ok(!recente.tardive);
  assert.ok(Math.abs(Date.parse(recente.faitA) - (Date.now() - 20000)) < 5000, "heure de l'action, pas de l'envoi");
  const ancienne = j.entrees.find(e => e.docId === "ancienne");
  assert.equal(ancienne.qui, "Non vérifié", "faite avant la connexion de Karim");
  assert.equal(ancienne.uid, null);
  assert.equal(ancienne.tardive, true);
  assert.equal(ancienne.declare, "Zack", "prénom qu'avait le navigateur au moment de l'action");
});
