// tests/suivi-regroupement.test.mjs
// Regroupement des réclamations d'un même client en UN dossier (lib/suivi.js, regrouper dans
// lib/suiviSync.js, « Séparer » dans lib/suiviEcriture.js) :
//   - même prénom, même résidence, à moins de 45 jours d'écart : un dossier principal, les
//     autres rattachées (hors liste et hors comptes), visibles dans sa fiche ;
//   - jamais : nom vague, autre résidence, autre nom de famille, autre réservation, plateformes
//     différentes, réclamation close, séparée à la main, « pas une réclamation » ;
//   - RÈGLE DU MIX : le principal reçoit une entrée « détectée automatiquement », remonte si une
//     rattachée attendait une réponse, n'est jamais clos ni repoussé ;
//   - principal disparu ou « pas une réclamation » : les rattachées reviennent dans le suivi.
// Tous les noms sont inventés.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { SESSION_SECRET } from "./helpers.mjs";

const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
process.env.SESSION_SECRET = SESSION_SECRET;
process.env.FIREBASE_PROJECT_ID = "projet-test";
process.env.FIREBASE_CLIENT_EMAIL = "sa@projet-test.iam.gserviceaccount.com";
process.env.FIREBASE_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).replace(/\n/g, "\\n");

const s = await import("../lib/suivi.js");
const e = await import("../lib/suiviEcriture.js");
const store = await import("../lib/adminStore.js");
const { synchroniserSuivi, synchroniserGmail } = await import("../lib/suiviSync.js");
const { champsFirestore, champsJs, depuisFirestore } = await import("../lib/firestoreValeurs.js");

const T = "2026-12-14";
const MAINTENANT = new Date("2026-12-14T10:00:00Z");
const VILLIERS = "Résidence Villiers (appartement 2 lits)";

// Réclamation « traitée » avant le suivi, il y a moins de 30 jours : à confirmer.
const aConfirmer = (dateRecu, extra = {}) => ({
  dateRecu, client: "Ophélie", logement: VILLIERS, plateforme: "airbnb", traite: true, traiteLe: `${dateRecu}T12:00:00Z`, ...extra,
});
const items = docs => Object.entries(docs).map(([id, d]) => ({ kind: "gmail", doc: { ...d, id } }));
const liens = (docs, today = T) => s.rattachementsAFaire(items(docs), today).map(l => [l.membre.doc.id, l.principal.doc.id]);

test("clés : prénom sans accents, résidence connue, noms vagues écartés", () => {
  assert.equal(s.cleClient("Ophélie"), "ophelie");
  assert.equal(s.cleClient("OPHÉLIE Essai"), "ophelie");
  assert.equal(s.cleClient("Airbnb - Ophélie"), "ophelie");
  assert.equal(s.cleClient("M. Élodie Exemple"), "elodie");
  for (const vague of ["Client inconnu", "Nom non indiqué", "Signalement anonyme", "Client", "", "Mme", "Client A"]) {
    assert.equal(s.cleClient(vague), "", vague);
  }
  assert.equal(s.cleLieu(VILLIERS), "villiers");
  assert.equal(s.cleLieu("Le Belleville, appart 12"), "belleville");
  assert.equal(s.cleLieu("résidence lantiez"), "lantiez");
  assert.equal(s.cleLieu("The Loft"), s.cleLieu("  the LOFT "));
  assert.equal(s.cleLieu(""), "");
});

test("même client : nom de famille, initiale, réservation, plateforme", () => {
  assert.equal(s.nomsCompatibles("Ophélie", "Ophélie Essai"), true);
  assert.equal(s.nomsCompatibles("Sarah M.", "Sarah Martin-Exemple"), true);
  assert.equal(s.nomsCompatibles("Sarah Dubois", "Sarah Martin"), false);
  assert.equal(s.nomsCompatibles("Ophélie", "Ophélia"), false);
  assert.equal(s.nomsCompatibles("Client inconnu", "Client inconnu"), false);
  assert.equal(s.nomsCompatibles("Ophélie (Airbnb)", "Ophélie Essai"), true, "le nom de la plateforme n'est pas un nom de famille");
  assert.equal(s.memeSejourPossible({ reservation: "HM 12AB" }, { reservation: "hm12ab" }), true);
  assert.equal(s.memeSejourPossible({ reservation: "HM12AB" }, { reservation: "HM99ZZ" }), false);
  assert.equal(s.memeSejourPossible({ reservation: "HM12AB" }, {}), true);
  assert.equal(s.memeSejourPossible({ hostaway: { reservationId: "71000001" } }, { hostaway: { reservationId: "71000002" } }), false);
  assert.equal(s.memeSejourPossible({ hostaway: { reservationId: "71000001" } }, { reservation: "HM12AB" }), true, "identifiants différents ne se comparent pas");
  assert.equal(s.plateformesCompatibles("airbnb", "airbnb"), true);
  assert.equal(s.plateformesCompatibles("airbnb", "autre"), true);
  assert.equal(s.plateformesCompatibles("", "booking"), true);
  assert.equal(s.plateformesCompatibles("airbnb", "booking"), false);
});

test("quatre réclamations de la même cliente : un dossier, la plus ancienne en tête", () => {
  const docs = {
    gmail_4: aConfirmer("2026-12-10"),
    gmail_1: aConfirmer("2026-12-01"),
    gmail_3: aConfirmer("2026-12-05", { logement: "Villiers (2 lits)" }),
    gmail_2: aConfirmer("2026-12-03", { client: "Ophélie Essai", plateforme: "" }),
  };
  assert.deepEqual(liens(docs).sort(), [["gmail_2", "gmail_1"], ["gmail_3", "gmail_1"], ["gmail_4", "gmail_1"]]);
});

test("jamais regroupées", () => {
  const ouvert = (dateRecu, extra = {}) => ({ dateRecu, client: "Ophélie", logement: VILLIERS, plateforme: "airbnb", ...extra });
  const cas = {
    "nom vague": { a: ouvert("2026-12-01", { client: "Client inconnu" }), b: ouvert("2026-12-02", { client: "Client inconnu" }) },
    "autre résidence": { a: ouvert("2026-12-01"), b: ouvert("2026-12-02", { logement: "Le Belleville 12" }) },
    "résidence inconnue": { a: ouvert("2026-12-01", { logement: "" }), b: ouvert("2026-12-02", { logement: "" }) },
    "plus de 45 jours": { a: ouvert("2026-10-01"), b: ouvert("2026-11-20") },
    "autre nom de famille": { a: ouvert("2026-12-01", { client: "Ophélie Dubois" }), b: ouvert("2026-12-02", { client: "Ophélie Martin" }) },
    "autre réservation": { a: ouvert("2026-12-01", { reservation: "HM12AB" }), b: ouvert("2026-12-02", { reservation: "HM99ZZ" }) },
    "autre plateforme": { a: ouvert("2026-12-01"), b: ouvert("2026-12-02", { plateforme: "booking" }) },
    "close": { a: ouvert("2026-12-01"), b: ouvert("2026-12-02", { clos: { le: "2026-12-03T10:00:00Z", issue: "resolu" } }) },
    "ancienne traitée (> 30 j)": { a: ouvert("2026-10-20", { traite: true, traiteLe: "2026-10-21T10:00:00Z" }), b: ouvert("2026-11-02") },
    "séparée à la main": { a: ouvert("2026-12-01"), b: ouvert("2026-12-02", { separe: true }) },
    "pas une réclamation": { a: ouvert("2026-12-01"), b: ouvert("2026-12-02", { ignoree: true }) },
    "déjà liée à un sinistre": { a: ouvert("2026-12-01"), b: ouvert("2026-12-02", { sinistreId: "s1" }) },
  };
  for (const [nom, docs] of Object.entries(cas)) assert.deepEqual(liens(docs), [], nom);
});

test("chaîne de moins de 45 jours, principal déjà existant, suivi déjà commencé", () => {
  const ouvert = (dateRecu, extra = {}) => ({ dateRecu, client: "Ophélie", logement: VILLIERS, plateforme: "airbnb", ...extra });
  // 1er oct., 10 nov., 20 déc. : chaque écart < 45 j, donc un seul dossier.
  assert.deepEqual(liens({ a: ouvert("2026-10-01"), b: ouvert("2026-11-10"), c: ouvert("2026-12-12") }).sort(), [["b", "a"], ["c", "a"]]);
  // Un dossier principal existe déjà : la nouvelle réclamation le rejoint, même si elle est plus ancienne.
  const avecPrincipal = {
    p: ouvert("2026-12-05"), m: ouvert("2026-12-06", { rattacheA: "p", suiviLe: null }), n: ouvert("2026-12-01"),
  };
  assert.deepEqual(liens(avecPrincipal), [["n", "p"]]);
  // La rattachée prolonge la fenêtre : 1er nov. → 12 déc. (rattachée) → 20 janv.
  const fenetre = { p: ouvert("2026-11-01"), m: ouvert("2026-12-12", { rattacheA: "p" }), n: ouvert("2027-01-20") };
  assert.deepEqual(liens(fenetre, "2027-01-21"), [["n", "p"]]);
  // Suivi déjà commencé à la main : c'est lui le principal, pas le plus ancien.
  const humain = { vieux: ouvert("2026-12-01"), suivi: ouvert("2026-12-03", { journal: [{ id: "m1", le: "2026-12-03T10:00:00Z", sens: "nous", type: "reponse" }] }) };
  assert.deepEqual(liens(humain), [["vieux", "suivi"]]);
});

test("rattachées : visibles dans la fiche, orphelines si le principal n'en est plus un", () => {
  const docs = [
    { id: "p", client: "Ophélie" },
    { id: "m2", rattacheA: "p", dateRecu: "2026-12-05" },
    { id: "m1", rattacheA: "p", dateRecu: "2026-12-03" },
    { id: "x", rattacheA: "disparu" },
    { id: "ig", ignoree: true },
    { id: "y", rattacheA: "ig" },
    { id: "z", rattacheA: "m1" }, // chaîne : ne compte pas
  ];
  const map = s.rattachesParPrincipal(docs);
  assert.deepEqual([...map.keys()], ["p"]);
  assert.deepEqual(map.get("p").map(r => r.id), ["m1", "m2"], "triées par date de réception");
  assert.deepEqual([...s.idsRattaches(map)].sort(), ["m1", "m2"]);
  assert.deepEqual(s.orphelines(docs).map(r => r.id).sort(), ["x", "y", "z"]);
});

test("entrée de regroupement : détectée automatiquement, chiffres masqués", () => {
  const m = { id: "gmail_9", dateRecu: "2026-12-05", plateforme: "airbnb", resume: "Code 4821 refusé, chauffage en panne, 40 € demandés" };
  const calme = s.entreeRegroupement(m, { maintenant: MAINTENANT });
  assert.equal(calme.id, "regroupe_gmail_9");
  assert.equal(calme.auto, true);
  assert.equal(calme.source, "regroupement");
  assert.equal(calme.type, "regroupement");
  assert.equal(calme.sens, "interne");
  assert.equal(calme.canal, "airbnb");
  assert.equal(calme.par, "Automatique");
  assert.match(calme.texte, /^Réclamation du .*05\/12.* regroupée ici \(même client\) : Code •••• refusé, chauffage en panne, 40 € demandés$/);
  assert.equal(calme.motif, "Code •••• refusé, chauffage en panne, 40 € demandés");
  assert.equal(s.entreeRegroupement(m, { urgent: true, maintenant: MAINTENANT }).sens, "client");
  const vide = s.entreeRegroupement({ id: "g", plateforme: "inconnue" }, { maintenant: MAINTENANT });
  assert.equal(vide.canal, "mail");
  assert.equal("motif" in vide, false);
  assert.match(vide.texte, /regroupée ici \(même client\)\.$/);
});

test("séparer puis annuler : retour exact au regroupement", () => {
  const fv = { arrayUnion: x => ({ union: x }), arrayRemove: x => ({ remove: x }), deleteField: () => "SUPPRIMER" };
  const doc = { id: "m", rattacheA: "p", rattacheLe: "2026-12-14T06:00:00Z", suiviLeAvant: "2026-12-12", suiviLe: null };
  const entree = { id: "m_x", le: MAINTENANT.toISOString(), type: "separation", sens: "interne", texte: "Séparée" };
  assert.deepEqual(e.patchSeparer({ doc, entree, par: "Inès", today: T }, fv), {
    rattacheA: "SUPPRIMER", rattacheLe: "SUPPRIMER", suiviLeAvant: "SUPPRIMER", suiviLe: "2026-12-12",
    separe: true, separeLe: entree.le, separePar: "Inès", journal: { union: entree },
  });
  assert.equal(e.patchSeparer({ doc: { ...doc, suiviLeAvant: undefined }, entree, par: "", today: T }, fv).suiviLe, T);
  assert.deepEqual(e.patchAnnulerSeparer({ doc, principalId: "p", entree, today: T }, fv), {
    rattacheA: "p", rattacheLe: "2026-12-14T06:00:00Z", suiviLeAvant: "2026-12-12", suiviLe: null,
    separe: "SUPPRIMER", separeLe: "SUPPRIMER", separePar: "SUPPRIMER", journal: { remove: entree },
  });
});

// ---------- Côté serveur (faux Firestore) ----------

function firestore(reclamations, sinistres = {}) {
  const ecritures = [];
  const fn = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.host === "oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "jeton", expires_in: 3600 }), { status: 200 });
    if (u.host !== "firestore.googleapis.com") return new Response("{}", { status: 599 });
    const chemin = decodeURIComponent(u.pathname).replace(/^.*\/documents/, "");
    if (chemin === ":batchWrite") {
      const body = JSON.parse(opts.body);
      ecritures.push(...body.writes);
      return new Response(JSON.stringify({ status: body.writes.map(() => ({})) }), { status: 200 });
    }
    const docs = { sinistres, reclamations_gmail: reclamations }[chemin.slice(1)];
    if (!docs) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify({ documents: Object.entries(docs).map(([id, d]) => ({ name: `projects/projet-test/databases/(default)/documents${chemin}/${id}`, fields: champsFirestore(d) })) }), { status: 200 });
  };
  fn.ecritures = ecritures;
  return fn;
}
const ecriture = (f, id) => f.ecritures.find(w => w.update.name.endsWith("/" + id));
const ajouts = w => (w && w.updateTransforms ? w.updateTransforms[0].appendMissingElements.values.map(depuisFirestore) : []);
// État après le passage : champs écrits + entrées ajoutées (ce que lirait le passage suivant).
function appliquer(docs, f) {
  const out = structuredClone(docs);
  for (const [id, d] of Object.entries(out)) {
    const w = ecriture(f, id);
    if (!w) continue;
    const p = champsJs(w.update.fields);
    for (const k of w.updateMask.fieldPaths) d[k] = p[k] === undefined ? null : p[k];
    d.journal = s.fusionnerJournal(d.journal || [], ajouts(w));
  }
  return out;
}

test("passage serveur : rattachées écrites, principal prévenu, second passage sans effet", async () => {
  store._resetStoreForTests();
  const docs = {
    gmail_1: aConfirmer("2026-12-01"),
    gmail_2: aConfirmer("2026-12-03"),
    gmail_3: aConfirmer("2026-12-05"),
    gmail_4: aConfirmer("2026-12-10"),
    autre: { dateRecu: "2026-12-11", client: "Client inconnu", logement: VILLIERS },
  };
  const f = firestore(docs);
  const r = await synchroniserSuivi({ fetchImpl: f, maintenant: MAINTENANT });
  assert.equal(r.regroupes, 3);
  assert.deepEqual(r.groupes, [4]);
  for (const id of ["gmail_2", "gmail_3", "gmail_4"]) {
    const w = ecriture(f, id);
    const p = champsJs(w.update.fields);
    assert.equal(p.rattacheA, "gmail_1", id);
    assert.equal(p.suiviLe, null, `${id} : hors des comptes (suiviLe <= aujourd'hui)`);
    assert.equal(p.suiviLeAvant, T, `${id} : date gardée pour « Séparer »`);
    assert.equal(p.aConfirmer, true);
    for (const k of w.updateMask.fieldPaths) assert.ok(!["clos", "traite", "traiteLe", "etape", "journal"].includes(k), `${id} : ${k}`);
  }
  const wp = ecriture(f, "gmail_1");
  const pp = champsJs(wp.update.fields);
  assert.equal(pp.suiviLe, T);
  assert.equal(pp.aConfirmer, true);
  assert.equal(pp.nouveauMessage, undefined, "rien n'attendait de réponse : pas d'alerte");
  assert.deepEqual(ajouts(wp).map(x => [x.id, x.sens, x.auto]), [
    ["regroupe_gmail_2", "interne", true], ["regroupe_gmail_3", "interne", true], ["regroupe_gmail_4", "interne", true],
  ]);
  assert.equal(champsJs(ecriture(f, "autre").update.fields).rattacheA, undefined, "nom vague : jamais regroupé");

  // Second passage sur l'état écrit : rien de nouveau.
  store._resetStoreForTests();
  const f2 = firestore(appliquer(docs, f));
  const r2 = await synchroniserSuivi({ fetchImpl: f2, maintenant: MAINTENANT });
  assert.equal(r2.regroupes, 0);
  assert.equal(r2.ecrits, 0);
});

test("passage serveur : une rattachée sans réponse fait remonter le principal", async () => {
  store._resetStoreForTests();
  const repondu = [{ id: "m_1", le: "2026-12-02T09:00:00Z", par: "Inès", sens: "nous", type: "reponse", texte: "Excuses" }];
  const docs = {
    p: { dateRecu: "2026-12-02", client: "Ophélie", logement: VILLIERS, traite: true, traiteLe: "2026-12-02T09:00:00Z",
      suiviLe: "2026-12-18", etape: { quoi: "Vérifier le chauffage", attente: "nous" }, journal: repondu },
    m: { dateRecu: "2026-12-13", client: "Ophélie", logement: VILLIERS, suiviLe: "2026-12-13", etape: { quoi: "Première réponse au client", attente: "nous" } },
  };
  const f = firestore(docs);
  await synchroniserSuivi({ fetchImpl: f, maintenant: MAINTENANT });
  const pp = champsJs(ecriture(f, "p").update.fields);
  assert.equal(pp.nouveauMessage, true);
  assert.equal(pp.suiviLe, T, "remonté à aujourd'hui, jamais repoussé");
  assert.equal(pp.etape, undefined, "l'automatisme n'écrit jamais d'étape");
  assert.deepEqual(ajouts(ecriture(f, "p")).map(x => [x.id, x.sens]), [["regroupe_m", "client"]]);
  assert.equal(champsJs(ecriture(f, "m").update.fields).suiviLeAvant, "2026-12-13");

  // Les deux sans réponse : le principal reste « nouveau », avec la date la plus ancienne.
  store._resetStoreForTests();
  const deuxNouveaux = {
    a: { dateRecu: "2026-12-12", client: "Ophélie", logement: VILLIERS, suiviLe: "2026-12-12" },
    b: { dateRecu: "2026-12-10", client: "Ophélie Essai", logement: VILLIERS, suiviLe: "2026-12-10" },
  };
  const f2 = firestore(deuxNouveaux);
  await synchroniserSuivi({ fetchImpl: f2, maintenant: MAINTENANT });
  const pb = champsJs(ecriture(f2, "b").update.fields);
  assert.equal(champsJs(ecriture(f2, "a").update.fields).rattacheA, "b", "la plus ancienne est le principal");
  assert.equal(pb.nouveauMessage, undefined);
  assert.equal(ecriture(f2, "b").updateMask.fieldPaths.includes("suiviLe"), false, "date du principal déjà la plus ancienne");
});

test("passage serveur : principal classé « pas une réclamation », les rattachées reviennent", async () => {
  store._resetStoreForTests();
  const docs = {
    p: { dateRecu: "2026-12-01", client: "Ophélie", logement: VILLIERS, ignoree: true, traite: true, clos: { le: "2026-12-02T10:00:00Z", issue: "sans_suite" } },
    m: { dateRecu: "2026-12-03", client: "Ophélie", logement: VILLIERS, rattacheA: "p", suiviLe: null, suiviLeAvant: "2026-12-03" },
  };
  const f = firestore(docs);
  const r = await synchroniserSuivi({ fetchImpl: f, maintenant: MAINTENANT });
  assert.equal(r.detaches, 1);
  const pm = champsJs(ecriture(f, "m").update.fields);
  assert.equal(pm.rattacheA, null);
  assert.equal(pm.suiviLe, "2026-12-03");
});

test("passage Gmail : la réponse du client dans le fil d'une rattachée va au dossier principal", async () => {
  store._resetStoreForTests();
  const b64 = t => Buffer.from(t, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const mail = (id, quand, de, texte, labels = ["INBOX"]) => ({
    id, threadId: "t", labelIds: labels, internalDate: String(Date.parse(quand)), snippet: "",
    payload: { mimeType: "text/plain", headers: [{ name: "From", value: de }, { name: "Subject", value: "Re: séjour" }], body: { data: b64(texte) } },
  });
  const docs = {
    p: { threadId: "t1", dateRecu: "2026-12-10", client: "Ophélie", logement: VILLIERS, traite: true, traiteLe: "2026-12-10T09:00:00Z",
      suiviLe: "2026-12-18", etape: { quoi: "Vérifier le chauffage", attente: "nous" },
      journal: [{ id: "m_1", le: "2026-12-10T09:00:00Z", par: "Inès", sens: "nous", type: "reponse", texte: "Technicien demandé" }],
      gmail: { vuJusquA: "2026-12-10T09:00:00.000Z" } },
    m: { threadId: "t2", dateRecu: "2026-12-11", client: "Ophélie", logement: VILLIERS, rattacheA: "p", suiviLe: null, suiviLeAvant: "2026-12-11",
      gmail: { vuJusquA: "2026-12-11T08:00:00.000Z" } },
  };
  const fils = {
    t1: [],
    t2: [
      mail("o2", "2026-12-11T08:00:00Z", "Ophélie <o@exemple.fr>", "Plainte : chauffage."),
      mail("c2", "2026-12-14T07:00:00Z", "Ophélie <o@exemple.fr>", "Toujours froid ce matin."),
    ],
  };
  const gmail = { fil: async id => fils[id] || [], chercher: async () => [] };
  const f = firestore(docs);
  const r = await synchroniserGmail({ gmail, nous: new Set(["hotel@exemple.fr"]), fetchImpl: f, maintenant: MAINTENANT });
  assert.equal(r.erreurs.length, 0, r.erreurs.join());
  const wp = ecriture(f, "p");
  assert.deepEqual(ajouts(wp).map(x => [x.id, x.sens]), [["g_c2", "client"]]);
  const pp = champsJs(wp.update.fields);
  assert.equal(pp.nouveauMessage, true);
  assert.equal(pp.suiviLe, T);
  const wm = ecriture(f, "m");
  assert.deepEqual(wm.updateMask.fieldPaths, ["gmail"], "la rattachée ne garde que son curseur de lecture");
  assert.equal(ajouts(wm).length, 0);
});
