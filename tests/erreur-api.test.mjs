// tests/erreur-api.test.mjs — messages d'erreur renvoyés aux pages (lib/erreurApi.js).
import test from "node:test";
import assert from "node:assert/strict";
import { res } from "./helpers.mjs";
const { repondreErreur, messagePublic } = await import("../lib/erreurApi.js");

class SaisieError extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

test("erreur prévue (saisie) : message et statut gardés", () => {
  const r = res();
  repondreErreur(r, new SaisieError("Indique la quantité reçue."), "Défaut");
  assert.equal(r.statusCode, 400);
  assert.equal(r.body.error, "Indique la quantité reçue.");
});

test("erreur Hostaway : ni le texte de sa réponse ni son statut 401 ne passent", () => {
  const e = new Error("Hostaway HTTP 401 — {\"message\":\"token invalide pour le compte 12345\"}");
  e.status = 401;
  const r = res();
  const log = console.error; console.error = () => {};
  try { repondreErreur(r, e, "Arrivées illisibles pour le moment.", { ok: false }); } finally { console.error = log; }
  assert.equal(r.statusCode, 502);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.error, "Arrivées illisibles pour le moment. (service extérieur : HTTP 401)");
  assert.doesNotMatch(r.body.error, /12345|token/);
});

test("erreur interne sans statut : message générique", () => {
  assert.equal(messagePublic(new TypeError("x is undefined"), "Défaut"), "Défaut");
  assert.equal(messagePublic(undefined, "Défaut"), "Défaut");
});
