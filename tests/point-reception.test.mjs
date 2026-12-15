// tests/point-reception.test.mjs
// Point réception (lib/pointReception.js, route /api/point-reception) :
//   - sans la clé partagée : 404 ; seulement GET ;
//   - un client qui a écrit aujourd'hui sans réponse écrite par une personne est « en attente » ;
//     une réponse automatique ne compte pas ; une réponse humaine après lui le retire ;
//   - conversations d'hier ignorées ; seuls des GET vers Hostaway ; aucun nom de voyageur ;
//   - chiffres (codes, téléphones) masqués dans les extraits.
import test from "node:test";
import assert from "node:assert/strict";
import { req, res } from "./helpers.mjs";

process.env.DISPO_CLE = "cle-dispo-de-test-0123456789abcdef";
process.env.HOSTAWAY_ACCOUNT_ID = "1234";
process.env.HOSTAWAY_API_KEY = "cle-hostaway-de-test";
const P = await import("../lib/pointReception.js");
const handler = (await import("../pages/api/point-reception.js")).default;

const MAINTENANT = new Date("2026-12-15T13:00:00Z"); // 14 h à Paris

test("début du jour de Paris en hiver", () => {
  assert.equal(P.debutJourParis("2026-12-15"), "2026-12-14T23:00:00.000Z");
  assert.equal(P.debutJourParis("2026-07-15"), "2026-07-14T22:00:00.000Z");
});

test("sans clé : 404 ; mauvaise méthode : 405", async () => {
  const r1 = res();
  await handler({ ...req(), query: {} }, r1);
  assert.equal(r1.statusCode, 404);
  const r2 = res();
  await handler({ ...req({ method: "POST" }), headers: { authorization: "Bearer " + process.env.DISPO_CLE }, query: {} }, r2);
  assert.equal(r2.statusCode, 405);
});

test("analyse : réponse automatique ignorée, réponse humaine prise", () => {
  const debut = "2026-12-14T23:00:00.000Z";
  const a = P.analyserMessages([
    { id: 1, date: "2026-12-15 09:00:00", isIncoming: 1, body: "Le chauffage ne marche pas, code 4512" },
    { id: 2, date: "2026-12-15 09:01:00", isIncoming: 0, userId: null, body: "Message automatique" },
  ], debut);
  assert.equal(a.enAttente, true);
  assert.match(a.messagesClient[0].texte, /••••/);
  const b = P.analyserMessages([
    { id: 1, date: "2026-12-15 09:00:00", isIncoming: 1, body: "Le chauffage ne marche pas" },
    { id: 3, date: "2026-12-15 09:20:00", isIncoming: 0, userId: 55, body: "On passe dans 10 min" },
  ], debut);
  assert.equal(b.enAttente, false);
});

test("route : conversations du jour, en attente d'abord, rien d'hier, GET seulement, aucun nom", async () => {
  const appels = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    appels.push({ u, m: opts.method || "GET" });
    if (u.endsWith("/accessTokens")) return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
    if (u.includes("/conversations?")) {
      return new Response(JSON.stringify({ result: [
        { id: 11, messageReceivedOn: "2026-12-15 08:00:00", messageSentOn: "2026-12-15 08:30:00", Reservation: { listingName: "CHIC 12", guestName: "Voyageur Secret", channelName: "Booking.com", arrivalDate: "2026-12-14", departureDate: "2026-12-16" } },
        { id: 12, messageReceivedOn: "2026-12-15 10:00:00", messageSentOn: "2026-12-14 10:00:00", Reservation: { listingName: "COSY 3", guestName: "Autre Secret", channelName: "Airbnb" } },
        { id: 13, messageReceivedOn: "2026-12-14 10:00:00", messageSentOn: "2026-12-14 11:00:00", Reservation: { listingName: "CONFORT 41" } },
      ] }), { status: 200 });
    }
    if (u.includes("/conversations/11/messages")) {
      return new Response(JSON.stringify({ result: [
        { id: 1, date: "2026-12-15 08:00:00", isIncoming: 1, body: "Il y a du bruit" },
        { id: 2, date: "2026-12-15 08:30:00", isIncoming: 0, userId: 7, body: "Désolés, on s'en occupe" },
      ] }), { status: 200 });
    }
    if (u.includes("/conversations/12/messages")) {
      return new Response(JSON.stringify({ result: [
        { id: 3, date: "2026-12-15 10:00:00", isIncoming: 1, body: "Pas de serviettes, inadmissible" },
      ] }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  const out = await P.pointReception({ maintenant: MAINTENANT });
  assert.equal(out.conversationsDuJour.length, 2);
  assert.equal(out.conversationsDuJour[0].logement, "COSY 3");
  assert.equal(out.conversationsDuJour[0].enAttente, true);
  assert.equal(out.conversationsDuJour[0].attenteMinutes, 180);
  assert.equal(out.conversationsDuJour[1].enAttente, false);
  assert.equal(out.enAttenteReception, 1);
  assert.ok(!appels.some(a => a.u.includes("/conversations/13/")));
  assert.ok(appels.filter(a => a.u.includes("hostaway") && !a.u.endsWith("/accessTokens")).every(a => a.m === "GET"));
  assert.ok(!JSON.stringify(out).includes("Secret"));
  // Firestore non configuré dans le test : erreur signalée, le reste répond quand même.
  assert.equal(out.dossiers.length, 0);
  assert.ok(out.erreurs.some(e => /Dossiers/.test(e)));
});

test("ligne de dossier : sans nom de client", () => {
  const l = P.ligneDossier({ client: "Voyageur Secret", residence: "Belleville", appartement: "CHIC 12", probleme: "Fuite salle de bain", date: "2026-12-15", plateforme: "booking" }, "sinistre", "2026-12-15");
  assert.equal(l.logement, "Belleville CHIC 12");
  assert.ok(!JSON.stringify(l).includes("Secret"));
});
