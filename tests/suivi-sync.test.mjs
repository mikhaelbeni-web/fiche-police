// tests/suivi-sync.test.mjs
// Partie automatique du suivi (lib/suiviSync.js, pages/api/suivi/sync.js) :
//   - rattrapage : dates de suivi AJOUTÉES aux dossiers d'avant le suivi, rien d'autre ;
//   - Hostaway en lecture seule : lien automatique sans doute seulement, messages du client et
//     réponses humaines ajoutés au journal, messages automatiques (codes) ignorés ;
//   - le dossier remonte quand le client a écrit, jamais clos ni repoussé ;
//   - route : session ou CRON_SECRET exigés, un passage au plus toutes les 10 minutes.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { SESSION_SECRET, accessCookie, req, res } from "./helpers.mjs";

const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
process.env.SESSION_SECRET = SESSION_SECRET;
process.env.FIREBASE_PROJECT_ID = "projet-test";
process.env.FIREBASE_CLIENT_EMAIL = "sa@projet-test.iam.gserviceaccount.com";
process.env.FIREBASE_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).replace(/\n/g, "\\n");
process.env.CRON_SECRET = "secret-cron-de-test-123456";

const store = await import("../lib/adminStore.js");
const { synchroniserSuivi, activiteConversation, reservationConnue } = await import("../lib/suiviSync.js");
const { versFirestore, champsFirestore, champsJs } = await import("../lib/firestoreValeurs.js");
const route = (await import("../pages/api/suivi/sync.js")).default;

const MAINTENANT = new Date("2026-12-14T10:00:00Z");
const T = "2026-12-14";

function docRest(coll, id, data) {
  return { name: `projects/projet-test/databases/(default)/documents/${coll}/${id}`, fields: champsFirestore(data) };
}

// Faux Google (jeton), faux Firestore (liste + batchWrite) et faux Hostaway.
function monde({ sinistres = {}, reclamations = {}, hostaway = {} } = {}) {
  const ecritures = [];
  const appels = [];
  const coll = { sinistres, reclamations_gmail: reclamations };
  const admin = new Map();
  const fn = async (url, opts = {}) => {
    const u = new URL(url);
    const m = opts.method || "GET";
    appels.push(`${m} ${u.host}${u.pathname}${u.search}`);
    if (u.host === "oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "jeton-google", expires_in: 3600 }), { status: 200 });
    if (u.host === "firestore.googleapis.com") {
      const chemin = decodeURIComponent(u.pathname).replace(/^.*\/documents/, "");
      if (chemin === ":batchWrite") {
        const body = JSON.parse(opts.body);
        ecritures.push(...body.writes);
        return new Response(JSON.stringify({ status: body.writes.map(() => ({})) }), { status: 200 });
      }
      if (chemin.startsWith("/admin_prive/")) {
        if (m === "PATCH") { admin.set(chemin, JSON.parse(opts.body)); return new Response(opts.body, { status: 200 }); }
        return admin.has(chemin) ? new Response(JSON.stringify(admin.get(chemin)), { status: 200 }) : new Response("{}", { status: 404 });
      }
      const c = chemin.slice(1);
      if (coll[c]) {
        return new Response(JSON.stringify({ documents: Object.entries(coll[c]).map(([id, d]) => docRest(c, id, d)) }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }
    if (u.host === "api.hostaway.com") {
      if (m !== "GET" && u.pathname !== "/v1/accessTokens") return new Response("{}", { status: 405 });
      if (u.pathname === "/v1/accessTokens") return new Response(JSON.stringify({ access_token: "jeton-hostaway", expires_in: 86400 }), { status: 200 });
      const p = u.pathname.replace(/^\/v1/, "");
      if (p === "/reservations") return new Response(JSON.stringify({ result: (hostaway.match || {})[u.searchParams.get("match")] || [] }), { status: 200 });
      if (p === "/conversations") {
        const rid = u.searchParams.get("reservationId");
        const liste = hostaway.conversations || [];
        return new Response(JSON.stringify({ result: rid ? liste.filter(c => String(c.reservationId) === rid) : liste }), { status: 200 });
      }
      const mm = p.match(/^\/conversations\/(\d+)\/messages$/);
      if (mm) return new Response(JSON.stringify({ result: (hostaway.messages || {})[mm[1]] || [] }), { status: 200 });
      return new Response("{}", { status: 404 });
    }
    return new Response("{}", { status: 599 });
  };
  fn.ecritures = ecritures; fn.appels = appels; fn.admin = admin;
  return fn;
}

const ecriturePour = (f, id) => f.ecritures.find(w => w.update.name.endsWith("/" + id));
const champs = w => champsJs(w.update.fields);

test("valeurs Firestore : aller-retour", () => {
  const v = { a: "x", n: 3, d: 1.5, b: true, z: null, l: [{ id: "m1", auto: true }], m: { k: "v" } };
  assert.deepEqual(champsJs(champsFirestore(v)), v);
  assert.deepEqual(versFirestore(2), { integerValue: "2" });
});

test("rattrapage seul (sans Hostaway) : champs ajoutés, rien d'existant modifié", async () => {
  store._resetStoreForTests();
  const f = monde({
    sinistres: {
      s1: { date: "2026-11-20", client: "Client A", motif: "Fuite", problemeRegle: false },
      s2: { date: "2026-11-02", client: "Client B", problemeRegle: true },
      s3: { date: "2026-12-01", client: "Client C", suiviLe: "2026-12-20" },
    },
    reclamations: {
      gmail_1: { dateRecu: "2026-12-13", client: "Client D" },
      gmail_2: { dateRecu: "2026-12-01", client: "Client E", traite: true, traiteLe: "2026-12-02T09:00:00Z" },
      gmail_3: { dateRecu: "2026-09-01", client: "Client F", traite: true, traiteLe: "2026-09-02T09:00:00Z" },
    },
  });
  const r = await synchroniserSuivi({ fetchImpl: f, maintenant: MAINTENANT });
  assert.equal(r.rattrapes, 3);
  assert.equal(r.ecrits, 3);
  assert.equal(r.appelsHostaway, 0);
  const w1 = ecriturePour(f, "s1");
  assert.deepEqual(w1.updateMask.fieldPaths.sort(), ["etape", "suiviLe"]);
  assert.equal(champs(w1).suiviLe, T);
  assert.deepEqual(w1.currentDocument, { exists: true });
  assert.deepEqual(champs(ecriturePour(f, "gmail_1")), { suiviLe: "2026-12-13", etape: { quoi: "Première réponse au client", attente: "nous" } });
  assert.deepEqual(champs(ecriturePour(f, "gmail_2")), { suiviLe: T, aConfirmer: true });
  for (const id of ["s2", "s3", "gmail_3"]) assert.equal(ecriturePour(f, id), undefined, id);
  // Jamais de champ de clôture ni d'ancien drapeau touché.
  for (const w of f.ecritures) for (const k of w.updateMask.fieldPaths) assert.ok(!["clos", "traite", "problemeRegle", "statutPlateforme"].includes(k), k);
});

test("Hostaway : lien sans doute, messages ajoutés, codes ignorés, dossier remonté", async () => {
  store._resetStoreForTests();
  const f = monde({
    sinistres: {
      // Créé depuis la recherche Hostaway : la réservation est connue.
      s1: { date: "2026-12-10", client: "Famille Test", clientMode: "hostaway", reservation: "71000001", canal: "booking",
        createdAt: "2026-12-10T08:00:00Z", suiviLe: "2026-12-16", etape: { quoi: "Vérifier le radiateur", attente: "nous" },
        journal: [{ id: "m_1", le: "2026-12-10T09:00:00Z", par: "Inès", sens: "nous", type: "reponse", texte: "Technicien demandé" }] },
    },
    reclamations: {
      // Réclamation Gmail : réservation retrouvée par le nom, une seule autour de la date.
      gmail_a: { dateRecu: "2026-12-12", client: "Jean Essai", logement: "Villiers", detectedAt: "2026-12-12T06:30:00Z", traite: true,
        traiteLe: "2026-12-12T09:00:00Z", suiviLe: "2026-12-18", journal: [{ id: "m_2", le: "2026-12-12T09:00:00Z", sens: "nous", type: "reponse", texte: "Excuses" }] },
      // Deux réservations possibles : pas de lien automatique.
      gmail_b: { dateRecu: "2026-12-11", client: "Homonyme", detectedAt: "2026-12-11T06:30:00Z" },
      // Client inconnu : pas de recherche.
      gmail_c: { dateRecu: "2026-12-11", client: "Client inconnu" },
    },
    hostaway: {
      match: {
        "Jean Essai": [
          { id: 72000002, arrivalDate: "2026-12-08", departureDate: "2026-12-11", channelName: "airbnbOfficial", listingName: "Villiers Studio" },
          { id: 61000000, arrivalDate: "2026-02-01", departureDate: "2026-02-03", channelName: "airbnbOfficial" },
        ],
        Homonyme: [
          { id: 1, arrivalDate: "2026-12-05", departureDate: "2026-12-09" },
          { id: 2, arrivalDate: "2026-12-06", departureDate: "2026-12-10" },
        ],
      },
      conversations: [
        { id: 900, reservationId: 71000001, messageReceivedOn: "2026-12-14 09:30:00", messageSentOn: "2026-12-14 08:00:00" },
        { id: 901, reservationId: 72000002, messageReceivedOn: "2026-12-12 07:00:00", messageSentOn: "2026-12-13 10:00:00" },
      ],
      messages: {
        900: [
          { id: 3, isIncoming: 1, date: "2026-12-14 09:30:00", body: "Il fait toujours froid. Mon numéro 0612345678", communicationType: "channel" },
          { id: 2, isIncoming: 0, date: "2026-12-14 08:00:00", body: "Code de la porte : 4821", communicationId: 5, communicationEvent: "arrival", userId: null },
          { id: 1, isIncoming: 1, date: "2026-12-10 08:30:00", body: "Le radiateur ne chauffe pas" },
        ],
        901: [
          { id: 11, isIncoming: 0, date: "2026-12-13 10:00:00", body: "Nous avons transmis au technicien.", userId: 7 },
          { id: 10, isIncoming: 1, date: "2026-12-12 07:00:00", body: "Douche froide tout le séjour" },
        ],
      },
    },
  });
  const r = await synchroniserSuivi({ fetchImpl: f, token: "jeton-hostaway", maintenant: MAINTENANT });
  assert.deepEqual(r.erreurs, []);
  assert.equal(r.lies, 1);
  assert.equal(r.remontes, 1);
  // Aucune écriture vers Hostaway.
  assert.ok(f.appels.filter(a => a.includes("api.hostaway.com")).every(a => a.startsWith("GET ")));

  // s1 : le message du client de ce matin (après la dernière action notée) fait remonter le dossier.
  const w1 = ecriturePour(f, "s1");
  const c1 = champs(w1);
  assert.equal(c1.suiviLe, T);
  assert.equal(c1.nouveauMessage, true);
  assert.equal(c1.hostaway.conversationId, 900);
  assert.equal(c1.hostaway.vuJusquA, "2026-12-14T09:30:00.000Z");
  const e1 = w1.updateTransforms[0].appendMissingElements.values.map(v => champsJs(v.mapValue.fields));
  assert.deepEqual(e1.map(e => e.id), ["h_1", "h_3"]); // le message automatique (code) est ignoré
  assert.equal(e1[1].texte, "Il fait toujours froid. Mon numéro ••••••••••");
  assert.ok(e1.every(e => e.auto === true && e.canal === "booking"));
  assert.ok(!JSON.stringify(f.ecritures).includes("4821"));
  // Jamais : clôture, ancien drapeau, étape déjà fixée changée.
  for (const w of f.ecritures) for (const k of w.updateMask.fieldPaths) assert.ok(!["clos", "traite", "problemeRegle"].includes(k), k);
  assert.ok(!w1.updateMask.fieldPaths.includes("etape"));

  // gmail_a : lié automatiquement (une seule réservation autour de la date) ; le client avait écrit
  // avant notre réponse : historique ajouté, pas d'alerte.
  const wa = ecriturePour(f, "gmail_a");
  const ca = champs(wa);
  assert.equal(ca.hostaway.reservationId, "72000002");
  assert.equal(ca.hostaway.lienPar, "auto");
  assert.equal(ca.hostaway.canal, "airbnb");
  assert.equal(ca.nouveauMessage, undefined);
  assert.equal(ca.suiviLe, undefined);
  assert.deepEqual(wa.updateTransforms[0].appendMissingElements.values.map(v => champsJs(v.mapValue.fields).id), ["h_10", "h_11"]);

  // gmail_b : deux réservations possibles → seulement le rattrapage, pas de lien.
  const cb = champs(ecriturePour(f, "gmail_b"));
  assert.equal(cb.hostaway, undefined);
  assert.equal(cb.suiviLe, "2026-12-11");
  // gmail_c : client inconnu, pas de recherche Hostaway.
  assert.ok(!f.appels.some(a => a.includes("match=Client")));
  assert.deepEqual(Object.keys(r.essais).sort(), ["reclamations_gmail/gmail_a", "reclamations_gmail/gmail_b"]);

  // Deuxième passage le même jour : plus de recherche par nom, rien de neuf, rien d'écrit en double.
  const f2 = monde({
    sinistres: { s1: { ...champsJs(champsFirestore({})), date: "2026-12-10", clientMode: "hostaway", reservation: "71000001", suiviLe: T, nouveauMessage: true,
      hostaway: c1.hostaway, journal: e1 } },
    reclamations: { gmail_b: { dateRecu: "2026-12-11", client: "Homonyme", suiviLe: "2026-12-11" } },
    hostaway: { conversations: [{ id: 900, reservationId: 71000001, messageReceivedOn: "2026-12-14 09:30:00" }] },
  });
  const r2 = await synchroniserSuivi({ fetchImpl: f2, token: "jeton-hostaway", maintenant: MAINTENANT, essais: r.essais });
  assert.equal(r2.ecrits, 0);
  assert.ok(!f2.appels.some(a => a.includes("/reservations?")));
  assert.ok(!f2.appels.some(a => a.includes("/messages")));
});

test("première lecture d'un ancien dossier : l'historique n'alerte pas", async () => {
  store._resetStoreForTests();
  const f = monde({
    sinistres: { s9: { date: "2026-11-20", clientMode: "hostaway", reservation: "70000009", problemeRegle: false, createdAt: "2026-11-20T08:00:00Z" } },
    hostaway: {
      conversations: [{ id: 909, reservationId: 70000009, messageReceivedOn: "2026-11-21 10:00:00" }],
      messages: { 909: [{ id: 91, isIncoming: 1, date: "2026-11-21 10:00:00", body: "Merci pour le geste" }] },
    },
  });
  const r = await synchroniserSuivi({ fetchImpl: f, token: "jeton-hostaway", maintenant: MAINTENANT });
  const c = champs(ecriturePour(f, "s9"));
  assert.equal(r.remontes, 0);
  assert.equal(c.nouveauMessage, undefined);
  assert.equal(c.suiviLe, T); // rattrapage seulement
  assert.equal(c.hostaway.vuJusquA, "2026-11-21T10:00:00.000Z");
});

test("réservation connue et activité des conversations", () => {
  assert.equal(reservationConnue({ hostaway: { reservationId: 5 } }, "gmail"), "5");
  assert.equal(reservationConnue({ clientMode: "hostaway", reservation: "71000001" }, "sinistre"), "71000001");
  assert.equal(reservationConnue({ clientMode: "manuel", reservation: "71000001" }, "sinistre"), "");
  assert.equal(reservationConnue({ reservation: "5487120369" }, "gmail"), "");
  assert.equal(activiteConversation({ messageReceivedOn: "2026-12-14 09:00:00", messageSentOn: "2026-12-14 10:00:00" }), "2026-12-14T10:00:00.000Z");
  assert.equal(activiteConversation({ messageReceivedOn: null, messageSentOn: null }), "");
});

test("route : session ou CRON_SECRET exigés, un passage au plus toutes les 10 minutes", async () => {
  store._resetStoreForTests();
  const f = monde({ sinistres: { s1: { date: "2026-12-01", problemeRegle: false } } });
  const avant = globalThis.fetch;
  globalThis.fetch = f;
  delete process.env.HOSTAWAY_ACCOUNT_ID;
  delete process.env.HOSTAWAY_API_KEY;
  try {
    let r = res();
    await route(req({ method: "POST" }), r);
    assert.equal(r.statusCode, 401);

    r = res();
    await route({ ...req({ method: "GET" }), headers: { authorization: "Bearer faux" } }, r);
    assert.equal(r.statusCode, 405); // GET sans le bon secret : ce n'est pas la tâche planifiée

    r = res();
    await route(req({ method: "POST", cookies: [accessCookie()] }), r);
    assert.equal(r.statusCode, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.resultat.rattrapes, 1);
    assert.match(r.body.resultat.erreurs[0], /Hostaway absents/);
    assert.ok(!JSON.stringify(r.body).includes("s1"));

    r = res();
    await route(req({ method: "POST", cookies: [accessCookie()] }), r);
    assert.equal(r.body.saute, true);
    r = res();
    await route(req({ method: "POST", cookies: [accessCookie()], body: { force: true } }), r);
    assert.equal(r.body.saute, true); // moins d'une minute

    // La tâche planifiée passe toujours.
    r = res();
    await route({ ...req({ method: "GET" }), headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }, r);
    assert.equal(r.statusCode, 200);
    assert.equal(r.body.saute, undefined);
    assert.equal(r.body.resultat.declencheur, "planifie");
    // L'état gardé dans admin_prive est chiffré.
    const meta = [...f.admin.values()].pop();
    assert.ok(!JSON.stringify(meta).includes("rattrapes"));
  } finally {
    globalThis.fetch = avant;
  }
});
