// tests/connexions.test.mjs
// Surveillance des connexions : alerte hors des horaires de CHAQUE personne (veilleur de
// nuit compris), alerte « nouvel appareil », codes faux en série, liste des appareils
// connectés et déconnexion à distance par l'admin.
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
const C = await import("../lib/connexions.js");
const CS = await import("../lib/connexionsStore.js");
const store = await import("../lib/utilisateursStore.js");
const h = await import("../lib/hostaway.js");
const authMod = await import("../pages/api/auth.js");
const auth = authMod.default;
const login = (await import("../pages/api/admin/login.js")).default;
const utilisateursRoute = (await import("../pages/api/admin/utilisateurs.js")).default;
const connexionsRoute = (await import("../pages/api/admin/connexions.js")).default;
const stocksRoute = (await import("../pages/api/utilisateurs.js")).default;

// ---------- Faux Firestore : documents, :commit, :runQuery (sous-collections) ----------
const docs = new Map(); // chemin relatif -> fields
const BASE = "/v1/projects/projet-test/databases/(default)/documents";
const relatif = name => name.split("/documents/")[1];
const valeur = v => v && ("booleanValue" in v ? v.booleanValue : "timestampValue" in v ? Date.parse(v.timestampValue) : v.stringValue ?? v.integerValue);
function passe(f, filtre) {
  if (!filtre) return true;
  const a = valeur(f[filtre.field.fieldPath]);
  const b = valeur(filtre.value);
  return { EQUAL: a === b, LESS_THAN: a < b, GREATER_THAN: a > b }[filtre.op];
}
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
  if (u.host === "oauth2.googleapis.com") return json({ access_token: "jeton-google", expires_in: 3600 });
  if (u.host !== "firestore.googleapis.com") throw new Error("Appel inattendu : " + url);
  const path = decodeURIComponent(u.pathname);
  const method = opts.method || "GET";
  if (path === `${BASE}:commit`) {
    const { writes } = JSON.parse(opts.body);
    for (const w of writes) if (w.update && w.currentDocument?.exists === false && docs.has(relatif(w.update.name))) return json({ error: { message: "existe déjà" } }, 409);
    for (const w of writes) {
      if (w.delete) { docs.delete(relatif(w.delete)); continue; }
      const k = relatif(w.update.name);
      const cur = { ...(docs.get(k) || {}) };
      if (w.updateMask) for (const f of w.updateMask.fieldPaths) cur[f] = w.update.fields[f];
      else { Object.keys(cur).forEach(f => delete cur[f]); Object.assign(cur, w.update.fields); }
      for (const t of w.updateTransforms || []) cur[t.fieldPath] = { integerValue: String(Number(cur[t.fieldPath]?.integerValue || 0) + Number(t.increment.integerValue)) };
      docs.set(k, cur);
    }
    return json({ writeResults: writes.map(() => ({ transformResults: [{ integerValue: "1" }] })) });
  }
  if (path.endsWith(":runQuery")) {
    const parent = path.slice(BASE.length + 1, -":runQuery".length);
    const q = JSON.parse(opts.body).structuredQuery;
    const prefixe = (parent ? parent + "/" : "") + q.from[0].collectionId + "/";
    let out = [...docs.entries()].filter(([k, f]) => k.startsWith(prefixe) && !k.slice(prefixe.length).includes("/") && passe(f, q.where && q.where.fieldFilter));
    if (q.orderBy) { const c = q.orderBy[0].field.fieldPath; out.sort((a, b) => valeur(b[1][c]) - valeur(a[1][c])); }
    out = out.slice(0, q.limit || 1000).map(([k, f]) => ({ document: { name: `projects/projet-test/databases/(default)/documents/${k}`, fields: f } }));
    return json(out.length ? out : [{ readTime: "x" }]);
  }
  const k = path.slice(BASE.length + 1);
  if (method === "PATCH") { docs.set(k, JSON.parse(opts.body).fields); return json({}); }
  return docs.has(k) ? json({ fields: docs.get(k) }) : json({ error: { message: "absent" } }, 404);
};

function reset() { docs.clear(); store._resetUtilisateursCacheForTests(); authMod._resetEssaisForTests(); CS._resetConnexionsCacheForTests(); }

async function cookieAdmin() {
  const r = res();
  await login(req({ method: "POST", cookies: [accessCookie()], body: { password: ADMIN_PASSWORD } }), r);
  return `fp_admin=${encodeURIComponent(setCookieValue(r, "fp_admin"))}`;
}
async function admin(route, { method = "GET", body } = {}) {
  const r = res();
  const rq = req({ method, cookies: [accessCookie(), await cookieAdmin()], body });
  rq.query = {};
  await route(rq, r);
  return r;
}
const UA_PC = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const UA_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const UA_ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

async function entrer(code, { ua = UA_PC, appareil, ip } = {}) {
  const r = res();
  const rq = req({ method: "POST", body: { code }, ip, cookies: appareil ? [`fp_appareil=${appareil}`] : [] });
  rq.headers["user-agent"] = ua;
  await auth(rq, r);
  return r;
}
const cookieDe = r => `fp_session=${encodeURIComponent(setCookieValue(r, "fp_session"))}`;

async function creer(nom, code, extra = {}) {
  const r = await admin(utilisateursRoute, { method: "POST", body: { op: "creer", nom, code, ...extra } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  return r.body.utilisateurs.find(u => u.nom === nom);
}
const alertes = () => [...docs.keys()].filter(k => k.startsWith("admin_prive/connexions/alertes/"));

// Heure de Paris donnée → Date (décembre : UTC+1).
const aParis = (hhmm, jour = "2026-12-09") => new Date(`${jour}T${hhmm}:00+01:00`);

// ---------- Règles pures ----------

test("horaires : plage de jour, plage de nuit (veilleur), toutes heures", () => {
  const jour = { debut: "07:00", fin: "22:00" };
  assert.equal(C.dansPlage(jour, aParis("08:30")), true);
  assert.equal(C.dansPlage(jour, aParis("03:12")), false);
  assert.equal(C.dansPlage(jour, aParis("22:00")), false, "fin exclue");
  const nuit = { debut: "20:00", fin: "08:00" };
  assert.equal(C.dansPlage(nuit, aParis("03:12")), true);
  assert.equal(C.dansPlage(nuit, aParis("21:00")), true);
  assert.equal(C.dansPlage(nuit, aParis("14:00")), false);
  assert.equal(C.dansPlage({ libre: true }, aParis("03:00")), true);
  // Heure d'été : 1er juillet 03:00 à Paris = 01:00 UTC.
  assert.equal(C.minutesParis(new Date("2026-07-01T01:00:00Z")), 180);
  assert.deepEqual(C.plageEffective({}), { ...C.PLAGE_DEFAUT, defaut: true });
  assert.throws(() => C.plagePropre({ debut: "25:00", fin: "08:00" }), /HH:MM/);
  assert.throws(() => C.plagePropre({ debut: "08:00", fin: "08:00" }), /identiques/);
  assert.equal(C.plagePropre(null), null);
});

test("type d'appareil lisible : PC Windows, iPhone, Android avec modèle", () => {
  assert.equal(C.decrireAppareil(UA_PC).libelle, "PC Windows, Chrome");
  assert.equal(C.decrireAppareil(UA_IPHONE).libelle, "iPhone (iOS 17), Safari");
  assert.equal(C.decrireAppareil(UA_IPHONE).type, "Téléphone");
  assert.equal(C.decrireAppareil(UA_ANDROID).libelle, "Android 14 · SM-S911B, Chrome");
  assert.equal(C.decrireAppareil("").libelle, "Appareil inconnu");
});

// ---------- Connexions réelles (route /api/auth) ----------

test("1re connexion = appareil appris sans alerte ; autre appareil = alerte « nouvel appareil »", async () => {
  reset();
  await creer("Fatou", "123456", { plage: undefined });
  // Toutes heures pour isoler l'alerte d'appareil.
  const f = (await admin(utilisateursRoute)).body.utilisateurs.find(u => u.nom === "Fatou");
  await admin(utilisateursRoute, { method: "POST", body: { op: "modifier", id: f.id, plage: { libre: true } } });

  const r1 = await entrer("123456", { ua: UA_PC });
  assert.equal(r1.statusCode, 200);
  const appareil = String(r1.headers["set-cookie"].find(c => c.startsWith("fp_appareil="))).split(";")[0].split("=")[1];
  assert.match(appareil, /^[0-9a-f]{24}$/);
  assert.equal(alertes().length, 0, "premier appareil : pas d'alerte");

  // Même appareil (cookie gardé) : rien, et le cookie n'est pas reposé.
  const r2 = await entrer("123456", { ua: UA_PC, appareil });
  assert.equal(alertes().length, 0);
  assert.ok(!r2.headers["set-cookie"].some(c => c.startsWith("fp_appareil=")));

  // Autre téléphone : alerte.
  await entrer("123456", { ua: UA_IPHONE, ip: "203.0.113.9" });
  assert.equal(alertes().length, 1);
  const vue = await admin(connexionsRoute);
  const a = vue.body.alertes[0];
  assert.deepEqual(a.motifs, ["nouvel-appareil"]);
  assert.equal(a.nom, "Fatou");
  assert.equal(a.appareil, "iPhone (iOS 17), Safari");
  assert.equal(a.ip, "203.0.113.9");
  assert.equal(a.vue, false);
  // Rien en clair dans Firestore : ni prénom ni IP.
  const brut = JSON.stringify(docs.get(alertes()[0]));
  assert.ok(!brut.includes("Fatou") && !brut.includes("203.0.113.9"));
});

test("hors horaires : alerte selon la plage PROPRE à chaque personne (veilleur de nuit)", async () => {
  reset();
  const zack = await creer("Zack", "111111");
  const fatou = await creer("Fatou", "222222");
  await admin(utilisateursRoute, { method: "POST", body: { op: "modifier", id: zack.id, plage: { debut: "20:00", fin: "08:00" } } });
  const doc = await store.lireUtilisateurs(fetch, { frais: true });
  const z = doc.utilisateurs.find(u => u.id === zack.id);
  const fa = doc.utilisateurs.find(u => u.id === fatou.id);
  const rq = req({ method: "POST" }); rq.headers["user-agent"] = UA_PC;
  // 03h12 : normal pour Zack, inhabituel pour Fatou (plage par défaut 7h-22h).
  const rz = await CS.enregistrerConnexion(rq, { utilisateur: z, sid: h.nouveauSid(), exp: Math.floor(Date.now() / 1000) + 3600, appareilId: "a".repeat(24), maintenant: aParis("03:12") });
  assert.deepEqual(rz.motifs, []);
  const rf = await CS.enregistrerConnexion(rq, { utilisateur: fa, sid: h.nouveauSid(), exp: Math.floor(Date.now() / 1000) + 3600, appareilId: "b".repeat(24), maintenant: aParis("03:12") });
  assert.deepEqual(rf.motifs, ["hors-horaires"]);
  const liste = (await admin(connexionsRoute)).body.alertes;
  assert.equal(liste.length, 1);
  assert.equal(liste[0].nom, "Fatou");
  assert.equal(liste[0].heure, "03:12");
  assert.equal(liste[0].plage, "07h00 – 22h00");
});

test("5 codes faux à la suite : une seule alerte « codes faux en série »", async () => {
  reset();
  await creer("Fatou", "123456");
  for (let i = 0; i < 7; i++) await entrer("000000", { ip: "198.51.100.7" });
  const liste = (await admin(connexionsRoute)).body.alertes;
  assert.equal(liste.length, 1);
  assert.deepEqual(liste[0].motifs, ["codes-refuses"]);
  assert.equal(liste[0].ip, "198.51.100.7");
  assert.equal(liste[0].essais, 5);
});

test("appareils connectés : visibles par l'admin, déconnexion à distance effective", async () => {
  reset();
  await creer("Fatou", "123456");
  const r = await entrer("123456", { ua: UA_ANDROID, ip: "192.0.2.44" });
  const cookie = cookieDe(r);
  const info = h.sessionTokenInfo(setCookieValue(r, "fp_session"));
  assert.match(info.sid, /^[0-9a-f]{16}$/);

  const vue = await admin(connexionsRoute);
  assert.equal(vue.statusCode, 200);
  const s = vue.body.sessions.find(x => x.sid === info.sid);
  assert.equal(s.nom, "Fatou");
  assert.equal(s.appareil, "Android 14 · SM-S911B, Chrome");
  assert.equal(s.type, "Téléphone");
  assert.equal(s.ip, "192.0.2.44");
  assert.equal(s.ua, undefined, "l'en-tête brut n'est pas renvoyé");

  // Avant : la session marche (route protégée et vérification du verrou).
  let rr = res(); await stocksRoute(req({ cookies: [cookie] }), rr);
  assert.equal(rr.statusCode, 200);

  const d = await admin(connexionsRoute, { method: "POST", body: { op: "deconnecter", sid: info.sid } });
  assert.equal(d.statusCode, 200, JSON.stringify(d.body));

  // Le verrou (vérification toutes les 2 min) met dehors, avec la raison, et efface le cookie.
  const g = res(); await auth(req({ cookies: [cookie] }), g);
  assert.equal(g.body.authenticated, false);
  assert.match(g.body.raison, /déconnecté par l'admin/);
  // Les routes du serveur refusent aussi ce cookie.
  rr = res(); await stocksRoute(req({ cookies: [cookie] }), rr);
  assert.equal(rr.statusCode, 401);
  // Il disparaît de la liste ; une nouvelle connexion avec le code marche.
  assert.ok(!(await admin(connexionsRoute)).body.sessions.some(x => x.sid === info.sid));
  assert.equal((await entrer("123456")).body.authenticated, true);
});

test("alertes : pastille pour l'admin, marquer comme vues", async () => {
  reset();
  const ad = await creer("Mikhael", "909090", { admin: true });
  await admin(utilisateursRoute, { method: "POST", body: { op: "modifier", id: ad.id, plage: { libre: true } } });
  await creer("Fatou", "123456", { });
  const fa = (await admin(utilisateursRoute)).body.utilisateurs.find(u => u.nom === "Fatou");
  await admin(utilisateursRoute, { method: "POST", body: { op: "modifier", id: fa.id, plage: { libre: true } } });
  for (let i = 0; i < 5; i++) await entrer("000000", { ip: "198.51.100.8" });
  // L'admin se connecte avec son code : GET /api/auth donne le nombre d'alertes non vues.
  const ra = await entrer("909090");
  const cookies = [cookieDe(ra), `fp_admin=${encodeURIComponent(setCookieValue(ra, "fp_admin"))}`];
  let g = res(); await auth(req({ cookies }), g);
  assert.equal(g.body.alertes, 1);
  // Un non-admin ne reçoit pas ce nombre.
  const rf = await entrer("123456");
  const gf = res(); await auth(req({ cookies: [cookieDe(rf)] }), gf);
  assert.equal(gf.body.alertes, undefined);

  const r = await admin(connexionsRoute, { method: "POST", body: { op: "vu", ids: "tout" } });
  assert.equal(r.body.marquees, 1);
  g = res(); await auth(req({ cookies }), g);
  assert.equal(g.body.alertes, 0);
  assert.equal((await admin(connexionsRoute)).body.alertes[0].vue, true);
});

test("routes réservées à l'admin ; horaires invalides refusés", async () => {
  reset();
  const u = await creer("Fatou", "123456");
  const r = res(); const rq = req({ cookies: [accessCookie()] }); rq.query = {};
  await connexionsRoute(rq, r);
  assert.equal(r.statusCode, 404);
  const bad = await admin(utilisateursRoute, { method: "POST", body: { op: "modifier", id: u.id, plage: { debut: "9h", fin: "18h" } } });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.body.error, /HH:MM/);
});

test("ancien jeton sans numéro de session : toujours valable jusqu'à ses 5 h", () => {
  const { token } = h.makeSessionToken(Date.now(), "abcdef12");
  assert.deepEqual({ ...h.sessionTokenInfo(token), exp: 0 }, { exp: 0, uid: "abcdef12", sid: "" });
  const neuf = h.makeSessionToken(Date.now(), "abcdef12", "0123456789abcdef").token;
  assert.equal(h.sessionTokenInfo(neuf).sid, "0123456789abcdef");
  // Numéro de session modifié : signature fausse.
  assert.equal(h.sessionTokenInfo(neuf.replace("0123456789abcdef", "fedcba9876543210")), null);
});
