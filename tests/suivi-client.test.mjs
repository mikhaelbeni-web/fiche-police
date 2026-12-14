// tests/suivi-client.test.mjs
// Déclenchement de l'automatisme du suivi depuis le navigateur (lib/suiviClient.js) :
// un seul appel à la fois, pas plus d'un toutes les 10 minutes depuis le menu, et
// l'événement « suivi:maj » (source "auto") seulement quand le passage a écrit.
import test from "node:test";
import assert from "node:assert/strict";

const stockage = new Map();
globalThis.window = new EventTarget();
globalThis.localStorage = {
  getItem: k => (stockage.has(k) ? stockage.get(k) : null),
  setItem: (k, v) => { stockage.set(k, String(v)); },
};

let appels = [];
let reponse = { status: 200, body: { ok: true, derniere: "2026-12-14T09:00:00.000Z", resultat: { ecrits: 0 } } };
globalThis.fetch = async (url, opts) => {
  appels.push({ url, body: JSON.parse(opts.body) });
  await new Promise(r => setTimeout(r, 5));
  return { ok: reponse.status < 400, status: reponse.status, json: async () => reponse.body };
};

const { declencherSync } = await import("../lib/suiviClient.js");

function evenements() {
  const vus = [];
  window.addEventListener("suivi:maj", e => vus.push(e.detail));
  return vus;
}

test("un seul appel à la fois, puis pas plus d'un toutes les 10 minutes depuis le menu", async () => {
  stockage.clear(); appels = [];
  const a = declencherSync();
  const b = declencherSync();
  assert.equal(a, b, "le second appel réutilise le premier");
  const r = await a;
  assert.equal(appels.length, 1);
  assert.equal(appels[0].url, "/api/suivi/sync");
  assert.deepEqual(appels[0].body, { force: false });
  assert.equal(r.ok, true);
  assert.equal(r.derniere, "2026-12-14T09:00:00.000Z");
  assert.equal(await declencherSync(), null, "moins de 10 minutes après : rien n'est demandé");
  assert.equal(appels.length, 1);
  // La page Sinistres demande quand même (le serveur répond avec l'heure du dernier passage).
  await declencherSync({ ignorerDelai: true });
  assert.equal(appels.length, 2);
  await declencherSync({ force: true });
  assert.equal(appels.length, 3);
  assert.deepEqual(appels[2].body, { force: true });
  // 11 minutes plus tard, le menu relance.
  stockage.set("suivi_sync_le", String(Date.now() - 11 * 60 * 1000));
  await declencherSync();
  assert.equal(appels.length, 4);
});

test("événement « suivi:maj » seulement quand le passage a écrit", async () => {
  stockage.clear(); appels = [];
  const vus = evenements();
  reponse = { status: 200, body: { ok: true, derniere: "x", resultat: { ecrits: 0 } } };
  await declencherSync({ ignorerDelai: true });
  reponse = { status: 200, body: { ok: true, saute: true, derniere: "x", resultat: { ecrits: 3 } } };
  await declencherSync({ ignorerDelai: true });
  assert.equal(vus.length, 0, "rien d'écrit, ou passage sauté : pas d'événement");
  reponse = { status: 200, body: { ok: true, derniere: "x", resultat: { ecrits: 2 } } };
  await declencherSync({ ignorerDelai: true });
  assert.deepEqual(vus, [{ source: "auto" }]);
});

test("erreur du serveur ou réseau coupé : réponse sans exception", async () => {
  stockage.clear(); appels = [];
  reponse = { status: 401, body: { error: "Session invalide." } };
  const r = await declencherSync({ ignorerDelai: true });
  assert.deepEqual(r, { ok: false, statut: 401, derniere: null });
  const avant = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("hors ligne"); };
  const r2 = await declencherSync({ ignorerDelai: true });
  assert.deepEqual(r2, { ok: false, statut: 0 });
  globalThis.fetch = avant;
});
