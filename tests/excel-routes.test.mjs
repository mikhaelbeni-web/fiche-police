// tests/excel-routes.test.mjs — routes Excel du linge (/api/bon-ramassage, /api/receptions-mois) :
// session exigée, corps validé. Les tests des routes elles-mêmes demandent exceljs installé
// (npm ci) ; la validation du relevé se teste sans.
import test from "node:test";
import assert from "node:assert/strict";
import { SESSION_SECRET, req, res } from "./helpers.mjs";

process.env.SESSION_SECRET = SESSION_SECRET;
const { nettoyerReleve, monthReceptionReport, emptyQuantities } = await import("../lib/linen.js");

let exceljs = true;
try { await import("exceljs"); } catch { exceljs = false; }
const sansExcel = { skip: exceljs ? false : "exceljs absent (lancer npm ci)" };

const q = o => ({ ...emptyQuantities(), ...o });
const RELEVE = monthReceptionReport(
  [{ id: "r1", date: "2026-10-13", orderId: "o1", quantities: q({ drap: 60 }), commande: q({ drap: 63 }) }],
  [{ id: "o1", date: "2026-10-06", type: "mardi", status: "recue", expectedReception: "2026-10-13", quantities: q({ drap: 63 }) },
   { id: "o2", date: "2026-10-22", type: "jeudi", expectedReception: "2026-10-29", quantities: q({ taie: 4 }) }],
  "2026-10",
);

test("relevé réel accepté et recopié champ par champ", () => {
  const r = nettoyerReleve(JSON.parse(JSON.stringify(RELEVE)));
  assert.ok(r);
  assert.equal(r.month, "2026-10");
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].recu.drap, 60);
  assert.equal(r.rows[0].ecart.drap, -3);
  assert.equal(r.totalRecu.drap, 60);
  assert.equal(r.sansReception[0].quantities.taie, 4);
  assert.equal(r.sansReception[0].id, undefined); // champs inutiles retirés
});

test("relevé piégé ou démesuré refusé", () => {
  const base = () => JSON.parse(JSON.stringify(RELEVE));
  const formule = base(); formule.rows[0].recu.drap = { formula: "HYPERLINK(\"http://x\")" };
  assert.equal(nettoyerReleve(formule), null);
  const enorme = base(); enorme.rows = Array.from({ length: 401 }, () => base().rows[0]);
  assert.equal(nettoyerReleve(enorme), null);
  const date = base(); date.rows[0].date = "13/10/2026";
  assert.equal(nettoyerReleve(date), null);
  const texte = base(); texte.rows[0].orderType = "x".repeat(31);
  assert.equal(nettoyerReleve(texte), null);
  assert.equal(nettoyerReleve({ month: "2026-1", rows: [] }), null);
  assert.equal(nettoyerReleve(null), null);
});

test("routes Excel : 401 sans session, 405 hors POST", sansExcel, async () => {
  for (const nom of ["bon-ramassage", "receptions-mois"]) {
    const route = (await import(`../pages/api/${nom}.js`)).default;
    const r1 = res(); await route(req({ method: "POST", body: {} }), r1);
    assert.equal(r1.statusCode, 401, nom);
    const r2 = res(); await route(req({ method: "GET" }), r2);
    assert.equal(r2.statusCode, 405, nom);
  }
});

test("routes Excel : limite de taille du corps déclarée", sansExcel, async () => {
  const b = await import("../pages/api/bon-ramassage.js");
  const m = await import("../pages/api/receptions-mois.js");
  assert.equal(b.config.api.bodyParser.sizeLimit, "16kb");
  assert.equal(m.config.api.bodyParser.sizeLimit, "256kb");
});
