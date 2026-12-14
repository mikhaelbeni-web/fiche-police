// tests/suivi-gmail.test.mjs
// Réponses Gmail des réclamations suivies (lib/suiviGmail.js, synchroniserGmail dans
// lib/suiviSync.js) :
//   - seul le texte écrit dans le message entre au journal (citation coupée, chiffres masqués) ;
//   - réponses de l'hôtel marquées « nous », brouillons et robots ignorés ;
//   - première lecture : le mail de la réclamation n'est pas recopié, l'historique n'alerte pas ;
//   - le dossier remonte quand le client a écrit, jamais clos ni repoussé ; pas de doublon.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { SESSION_SECRET } from "./helpers.mjs";

const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
process.env.SESSION_SECRET = SESSION_SECRET;
process.env.FIREBASE_PROJECT_ID = "projet-test";
process.env.FIREBASE_CLIENT_EMAIL = "sa@projet-test.iam.gserviceaccount.com";
process.env.FIREBASE_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).replace(/\n/g, "\\n");

const store = await import("../lib/adminStore.js");
const G = await import("../lib/suiviGmail.js");
const { synchroniserGmail } = await import("../lib/suiviSync.js");
const { champsFirestore, champsJs, depuisFirestore } = await import("../lib/firestoreValeurs.js");

const NOUS = new Set(["hotel@exemple.fr"]);
const MAINTENANT = new Date("2026-12-14T10:00:00Z");

const b64 = t => Buffer.from(t, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function mail({ id, quand, de, texte, html, labels = ["INBOX"], sujet = "Re: Votre séjour", replyTo }) {
  const headers = [{ name: "From", value: de }, { name: "Subject", value: sujet }];
  if (replyTo) headers.push({ name: "Reply-To", value: replyTo });
  const payload = html
    ? { mimeType: "multipart/alternative", headers, parts: [{ mimeType: "text/html", body: { data: b64(html) } }] }
    : { mimeType: "multipart/alternative", headers, parts: [{ mimeType: "text/plain", body: { data: b64(texte) } }, { mimeType: "text/html", body: { data: b64("<p>x</p>") } }] };
  return { id, threadId: "t", labelIds: labels, internalDate: String(Date.parse(quand)), snippet: "", payload };
}

test("texte d'un message : citation coupée, chiffres longs masqués, montants gardés", () => {
  const m = mail({
    id: "1", quand: "2026-12-13T10:00:00Z", de: "Client <c@exemple.fr>",
    texte: "Bonjour,\nLe chauffage ne marche toujours pas. Rappelez-moi au 06 12 34 56 78.\nOn m'a promis 40 € de geste.\n\nLe sam. 12 déc. 2026 à 09:00, Hôtel <hotel@exemple.fr> a écrit :\n> Nous envoyons un technicien.\n> Code 4821",
  });
  const t = G.texteMessage(m);
  assert.match(t, /chauffage ne marche toujours pas/);
  assert.match(t, /40 €/);
  assert.doesNotMatch(t, /06 12/);
  assert.doesNotMatch(t, /technicien|4821/);
  const h = mail({ id: "2", quand: "2026-12-13T10:00:00Z", de: "c@exemple.fr", html: "<div>Merci <b>beaucoup</b>&nbsp;!</div><blockquote>ancien message</blockquote>" });
  assert.equal(G.texteMessage(h), "Merci beaucoup !");
  const outlook = mail({ id: "3", quand: "2026-12-13T10:00:00Z", de: "c@exemple.fr", texte: "D'accord.\n\nDe : Hôtel\nEnvoyé : samedi\nÀ : moi\nObjet : séjour\nTexte ancien" });
  assert.equal(G.texteMessage(outlook), "D'accord.");
});

test("entrées : client / nous, brouillons et robots ignorés, seuil d'alerte", () => {
  const msgs = [
    mail({ id: "a", quand: "2026-12-12T09:00:00Z", de: "Client <c@exemple.fr>", texte: "Il fait froid." }),
    mail({ id: "b", quand: "2026-12-12T11:00:00Z", de: "Hôtel <hotel@exemple.fr>", texte: "Technicien demain.", labels: ["SENT"] }),
    mail({ id: "c", quand: "2026-12-13T08:00:00Z", de: "hotel@exemple.fr", texte: "brouillon", labels: ["DRAFT"] }),
    mail({ id: "d", quand: "2026-12-13T09:00:00Z", de: "noreply@plateforme.example", texte: "Votre facture", sujet: "Facture" }),
    mail({ id: "e", quand: "2026-12-14T08:00:00Z", de: "Client <c@exemple.fr>", texte: "Toujours froid ce matin." }),
  ];
  const r = G.entreesGmail(msgs, { depuis: "2026-12-12T09:00:00.000Z", alerteApres: "2026-12-13T00:00:00.000Z", nous: NOUS });
  assert.deepEqual(r.entrees.map(e => [e.id, e.sens, e.type, e.par]), [
    ["g_b", "nous", "reponse", "Réception (Gmail)"],
    ["g_e", "client", "client", "Client"],
  ]);
  assert.ok(r.entrees.every(e => e.auto === true && e.source === "gmail" && e.canal === "mail"));
  assert.equal(r.vuJusquA, "2026-12-14T08:00:00.000Z");
  assert.equal(r.nouveauClient, true);
  const calme = G.entreesGmail(msgs.slice(0, 2), { depuis: "", alerteApres: "2026-12-13T00:00:00.000Z", nous: NOUS });
  assert.equal(calme.nouveauClient, false, "message du client plus ancien que la dernière action : pas d'alerte");
  assert.equal(G.adresseClient(msgs, NOUS), "c@exemple.fr");
  assert.equal(G.adresseClient([mail({ id: "f", quand: "2026-12-12T09:00:00Z", de: "noreply@booking.example", replyTo: "Client <x123@guest.booking.example>", texte: "x" })], NOUS), "x123@guest.booking.example");
  assert.equal(G.requeteNouveauxFils("c@exemple.fr", "2026-12-12T09:00:00.000Z"), "from:c@exemple.fr after:2026/12/12");
});

// Faux Google (jeton) + faux Firestore (liste + batchWrite).
function firestore(reclamations) {
  const ecritures = [];
  const fn = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.host === "oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "jeton", expires_in: 3600 }), { status: 200 });
    const chemin = decodeURIComponent(u.pathname).replace(/^.*\/documents/, "");
    if (chemin === ":batchWrite") {
      const body = JSON.parse(opts.body);
      ecritures.push(...body.writes);
      return new Response(JSON.stringify({ status: body.writes.map(() => ({})) }), { status: 200 });
    }
    const docs = { sinistres: {}, reclamations_gmail: reclamations }[chemin.slice(1)];
    if (!docs) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify({ documents: Object.entries(docs).map(([id, d]) => ({ name: `projects/projet-test/databases/(default)/documents${chemin}/${id}`, fields: champsFirestore(d) })) }), { status: 200 });
  };
  fn.ecritures = ecritures;
  return fn;
}

function boiteGmail(fils, recherches = {}) {
  const appels = [];
  return {
    appels,
    fil: async id => { appels.push("fil " + id); return fils[id] || []; },
    chercher: async q => { appels.push("chercher " + q); return recherches[q] || []; },
  };
}

test("passage Gmail : première lecture, réponse du client, nouveau fil, pas de doublon", async () => {
  store._resetStoreForTests();
  const reclamations = {
    gmail_t1: { threadId: "t1", dateRecu: "2026-12-12", client: "Client A", detectedAt: "2026-12-12T06:30:00Z", traite: true,
      traiteLe: "2026-12-12T09:30:00Z", suiviLe: "2026-12-16", etape: { quoi: "Vérifier le chauffage", attente: "nous" },
      journal: [{ id: "m_1", le: "2026-12-12T09:30:00Z", par: "Léa", sens: "nous", type: "reponse", texte: "Technicien demandé" }] },
    gmail_t2: { threadId: "t2", dateRecu: "2026-11-30", client: "Client B", detectedAt: "2026-11-30T06:30:00Z" },
    gmail_vieux: { threadId: "t3", dateRecu: "2026-06-01", client: "Client C", traite: true, traiteLe: "2026-06-02T09:00:00Z" },
  };
  const fils = {
    t1: [
      mail({ id: "o1", quand: "2026-12-12T06:00:00Z", de: "Client A <a@exemple.fr>", texte: "Plainte : chauffage en panne." }),
      mail({ id: "r1", quand: "2026-12-12T09:31:00Z", de: "hotel@exemple.fr", texte: "Technicien demandé.", labels: ["SENT"] }),
      mail({ id: "c1", quand: "2026-12-14T07:45:00Z", de: "Client A <a@exemple.fr>", texte: "Toujours en panne ce matin." }),
    ],
    t2: [
      mail({ id: "o2", quand: "2026-11-30T05:00:00Z", de: "b@exemple.fr", texte: "Plainte : bruit." }),
      mail({ id: "c2", quand: "2026-12-01T08:00:00Z", de: "b@exemple.fr", texte: "Ancienne précision." }),
    ],
    t9: [mail({ id: "n1", quand: "2026-12-13T20:00:00Z", de: "Client A <a@exemple.fr>", texte: "Je vous écris aussi ici.", sujet: "Chambre froide" })],
  };
  const gmail = boiteGmail(fils, { "from:a@exemple.fr after:2026/12/12": ["t1", "t9"] });
  const f = firestore(reclamations);
  const r = await synchroniserGmail({ gmail, nous: NOUS, fetchImpl: f, maintenant: MAINTENANT });

  assert.equal(r.suivis, 2, "la réclamation de juin n'est plus suivie");
  const w1 = f.ecritures.find(w => w.update.name.endsWith("/gmail_t1"));
  const ajout1 = w1.updateTransforms[0].appendMissingElements.values.map(depuisFirestore);
  assert.deepEqual(ajout1.map(e => e.id), ["g_r1", "g_n1", "g_c1"], "la plainte d'origine n'est pas recopiée");
  const p1 = champsJs(w1.update.fields);
  assert.equal(p1.nouveauMessage, true);
  assert.equal(p1.suiviLe, "2026-12-14", "remonté à aujourd'hui, jamais repoussé");
  assert.equal(p1.gmail.vuJusquA, "2026-12-14T07:45:00.000Z");
  assert.equal(p1.gmail.adresseClient, "a@exemple.fr");
  for (const k of w1.updateMask.fieldPaths) assert.ok(!["clos", "traite", "etape", "problemeRegle"].includes(k), k);

  // Réclamation sans réponse, vieux message du client : journal, rattrapage, mais pas d'alerte.
  const w2 = f.ecritures.find(w => w.update.name.endsWith("/gmail_t2"));
  const p2 = champsJs(w2.update.fields);
  assert.equal(p2.nouveauMessage, undefined);
  assert.equal(p2.suiviLe, "2026-11-30", "rattrapage : due le jour de la réception");
  assert.deepEqual(w2.updateTransforms[0].appendMissingElements.values.map(depuisFirestore).map(e => e.id), ["g_c2"]);

  // Second passage avec ce qui a été écrit : rien de nouveau.
  store._resetStoreForTests();
  const apres = {
    ...reclamations,
    gmail_t1: { ...reclamations.gmail_t1, ...p1, journal: [...reclamations.gmail_t1.journal, ...ajout1] },
    gmail_t2: { ...reclamations.gmail_t2, ...p2, journal: w2.updateTransforms[0].appendMissingElements.values.map(depuisFirestore) },
  };
  const f2 = firestore(apres);
  const r2 = await synchroniserGmail({ gmail: boiteGmail(fils, { "from:a@exemple.fr after:2026/12/14": ["t1"] }), nous: NOUS, fetchImpl: f2, maintenant: MAINTENANT });
  assert.equal(r2.entrees, 0);
  assert.equal(r2.remontes, 0);
});

test("budget d'appels Gmail : arrêt propre, résultat incomplet", async () => {
  store._resetStoreForTests();
  const reclamations = {};
  for (let i = 0; i < 5; i++) reclamations[`gmail_${i}`] = { threadId: `t${i}`, dateRecu: "2026-12-13", client: `Client ${i}` };
  const r = await synchroniserGmail({ gmail: boiteGmail({}), nous: NOUS, fetchImpl: firestore(reclamations), maintenant: MAINTENANT, maxAppels: 3 });
  assert.equal(r.incomplet, true);
  assert.equal(r.appelsGmail, 3);
  assert.equal(r.rattrapes, 5, "le rattrapage est écrit quand même");
});
