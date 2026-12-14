// tests/suivi.test.mjs
// Suivi des sinistres et réclamations (lib/suivi.js) :
//   - groupes : nouveau message > clos > nouveau > à confirmer > retard / aujourd'hui / plus tard ;
//   - ancien modèle (traite, problemeRegle) lu sans migration ;
//   - relances sans réponse, journal fusionné sans doublon ;
//   - textes importés : chiffres masqués (codes, téléphones), montants et années gardés ;
//   - lien automatique à une réservation seulement quand il n'y a aucun doute.
import test from "node:test";
import assert from "node:assert/strict";
import * as s from "../lib/suivi.js";

const T = "2026-12-14";

test("dates de Paris", () => {
  assert.equal(s.aujourdhui(new Date("2026-12-14T23:30:00Z")), "2026-12-15");
  assert.equal(s.aujourdhui(new Date("2026-07-14T21:59:00Z")), "2026-07-14");
  assert.equal(s.ajouterJours("2026-12-30", 3), "2027-01-02");
  assert.equal(s.ecartJours("2026-12-14", "2026-12-11"), -3);
  assert.equal(s.ecartJours("2026-03-28", "2026-03-30"), 2); // changement d'heure
  assert.equal(s.jourDe("2026-12-14T23:30:00Z"), "2026-12-15");
  assert.equal(s.jourDe("2026-12-14"), "2026-12-14");
  assert.equal(s.quandTexte("2026-12-14", T), "aujourd'hui");
  assert.equal(s.quandTexte("2026-12-15", T), "demain");
  assert.equal(s.quandTexte("2026-12-11", T), "en retard de 3 j");
  assert.match(s.quandTexte("2026-12-16", T), /16\/12/);
});

test("groupes : réclamation Gmail", () => {
  const g = d => s.groupeDossier(d, "gmail", T);
  assert.equal(g({ dateRecu: "2026-12-13" }), "nouveau");
  assert.equal(g({ dateRecu: "2026-12-13", suiviLe: "2026-12-13" }), "nouveau"); // pas encore répondu
  const repondu = { traite: true, journal: [{ id: "a", le: "2026-12-13T10:00:00Z", sens: "nous", type: "reponse" }] };
  assert.equal(g({ ...repondu, suiviLe: "2026-12-12" }), "retard");
  assert.equal(g({ ...repondu, suiviLe: T }), "aujourdhui");
  assert.equal(g({ ...repondu, suiviLe: "2026-12-20" }), "plus_tard");
  assert.equal(g({ ...repondu, suiviLe: "2026-12-20", nouveauMessage: true }), "message");
  // Clos, puis le client réécrit : remonte en « message ».
  const clos = { ...repondu, clos: { le: "2026-12-10T09:00:00Z", issue: "resolu" } };
  assert.equal(g(clos), "clos");
  assert.equal(g({ ...clos, nouveauMessage: true, suiviLe: T }), "message");
  // Une entrée détectée automatiquement ne compte pas comme une réponse.
  assert.equal(g({ journal: [{ id: "b", auto: true, sens: "client", le: "2026-12-13T08:00:00Z" }] }), "nouveau");
});

test("ancien modèle lu sans migration", () => {
  // Réclamation « traitée » récente, jamais revue : à confirmer une fois.
  const recente = { traite: true, traiteLe: "2026-12-01T10:00:00Z" };
  assert.equal(s.groupeDossier(recente, "gmail", T), "confirmer");
  // Ancienne (> 30 j) : close.
  assert.equal(s.groupeDossier({ traite: true, traiteLe: "2026-10-01T10:00:00Z" }, "gmail", T), "clos");
  // Ignorée (pas une réclamation) : close.
  assert.equal(s.groupeDossier({ traite: true, ignoree: true, traiteLe: "2026-12-10T10:00:00Z" }, "gmail", T), "clos");
  // Marquée à confirmer par le serveur, même ancienne.
  assert.equal(s.groupeDossier({ traite: true, aConfirmer: true, traiteLe: "2026-01-01" }, "gmail", T), "confirmer");
  // Sinistre réglé : clos ; non réglé sans date : à planifier aujourd'hui.
  assert.equal(s.groupeDossier({ problemeRegle: true }, "sinistre", T), "clos");
  assert.equal(s.groupeDossier({ date: "2026-11-20" }, "sinistre", T), "aujourdhui");
  // Un suiviLe posé rouvre le suivi même si l'ancien drapeau dit « réglé ».
  assert.equal(s.groupeDossier({ problemeRegle: true, suiviLe: "2026-12-12" }, "sinistre", T), "retard");
});

test("relances sans réponse", () => {
  const j = [
    { id: "1", le: "2026-12-01T10:00:00Z", sens: "nous", type: "reponse" },
    { id: "2", le: "2026-12-03T10:00:00Z", sens: "nous", type: "relance" },
    { id: "3", le: "2026-12-04T10:00:00Z", sens: "client", type: "client" },
    { id: "4", le: "2026-12-06T10:00:00Z", sens: "nous", type: "relance" },
    { id: "5", le: "2026-12-08T10:00:00Z", sens: "nous", type: "relance" },
  ];
  assert.equal(s.relancesSansReponse(j), 2);
  assert.equal(s.relancesSansReponse(j.slice(0, 3)), 0);
  assert.equal(s.relancesSansReponse([...j].reverse()), 2); // ordre d'arrivée indifférent
});

test("journal fusionné sans doublon, dans l'ordre", () => {
  const a = [{ id: "x", le: "2026-12-02T10:00:00Z" }, { id: "y", le: "2026-12-05T10:00:00Z" }];
  const b = [{ id: "y", le: "2026-12-05T10:00:00Z" }, { id: "z", le: "2026-12-03T10:00:00Z" }, null, { le: "sans id" }];
  assert.deepEqual(s.fusionnerJournal(a, b).map(e => e.id), ["x", "z", "y"]);
});

test("nouvelle entrée : sens déduit du type", () => {
  const e = s.nouvelleEntree({ type: "client", canal: "booking", texte: "  merci  ", par: "Thomas", maintenant: new Date("2026-12-14T09:00:00Z") });
  assert.equal(e.sens, "client");
  assert.equal(e.texte, "merci");
  assert.equal(e.le, "2026-12-14T09:00:00.000Z");
  assert.match(e.id, /^m_/);
  assert.equal(s.nouvelleEntree({ type: "reponse" }).sens, "nous");
});

test("chiffres masqués dans les textes importés", () => {
  assert.equal(s.masquerChiffres("Le code est 4821, merci"), "Le code est ••••, merci");
  assert.equal(s.masquerChiffres("Appelez le 06 12 34 56 78"), "Appelez le •• •• •• •• ••");
  assert.equal(s.masquerChiffres("Remboursez 120 € svp"), "Remboursez 120 € svp");
  assert.equal(s.masquerChiffres("Remboursez 1 250 eur"), "Remboursez 1 250 eur");
  assert.equal(s.masquerChiffres("Séjour de décembre 2026"), "Séjour de décembre 2026");
  assert.equal(s.masquerChiffres("Chambre 12, 2 nuits"), "Chambre 12, 2 nuits");
  assert.equal(s.masquerChiffres("Résa 5487120369"), "Résa ••••••••••");
  assert.equal(s.extrait("a  b\n\nc"), "a b c");
  assert.equal(s.extrait("x".repeat(400)).length, 300);
});

test("canal et date d'un message Hostaway", () => {
  assert.equal(s.canalHostaway("bookingcom", "channel"), "booking");
  assert.equal(s.canalHostaway("airbnbOfficial", ""), "airbnb");
  assert.equal(s.canalHostaway("expedia", "channel"), "expedia");
  assert.equal(s.canalHostaway("bookingcom", "email"), "mail");
  assert.equal(s.canalHostaway("direct", ""), "mail");
  assert.equal(s.isoHostaway("2026-12-14 15:19:14"), "2026-12-14T15:19:14.000Z");
  assert.equal(s.isoHostaway(""), "");
});

test("lien automatique à une réservation seulement sans doute", () => {
  const r = (id, a, d, extra = {}) => ({ id, arrivalDate: a, departureDate: d, ...extra });
  const c = [
    r(1, "2026-11-02", "2026-11-05", { channelReservationId: "5487120369", _lieux: ["Belleville", "Cosy"] }),
    r(2, "2026-12-08", "2026-12-10", { _lieux: ["Villiers", "Studio V3"] }),
    r(3, "2026-12-09", "2026-12-12", { _lieux: ["Lantiez", "A3"] }),
  ];
  // Numéro exact donné dans la réclamation.
  assert.equal(s.choisirReservation(c, { numero: "5487 120 369" }).id, 1);
  // Une seule réservation autour de la date : liée.
  assert.equal(s.choisirReservation(c, { dateRecu: "2026-11-20" }).id, 1);
  // Deux réservations possibles : départagées par le logement, sinon rien.
  assert.equal(s.choisirReservation(c, { dateRecu: "2026-12-11" }), null);
  assert.equal(s.choisirReservation(c, { dateRecu: "2026-12-11", logement: "Villiers - Studio V3" }).id, 2);
  // Trop loin du séjour : rien.
  assert.equal(s.choisirReservation(c, { dateRecu: "2027-03-01" }), null);
  assert.equal(s.choisirReservation([], { dateRecu: T }), null);
});

test("texte de relance", () => {
  const t = s.texteRelance({ client: "Mme Martin", probleme: "chauffage en panne." });
  assert.match(t, /^Bonjour Mme Martin,/);
  assert.match(t, /au sujet de votre signalement \(chauffage en panne\)\./);
  assert.match(s.texteRelance({ client: "Client inconnu" }), /^Bonjour,/);
});

test("chiffres de la page", () => {
  const rep = { traite: true, journal: [{ id: "a", le: "2026-12-01T10:00:00Z", sens: "nous" }] };
  const d = [
    { kind: "gmail", doc: { dateRecu: "2026-12-13" } },                                  // nouveau
    { kind: "gmail", doc: { ...rep, suiviLe: "2026-12-10" } },                           // retard
    { kind: "gmail", doc: { ...rep, suiviLe: "2026-12-20" } },                           // plus tard
    { kind: "sinistre", doc: { date: "2026-12-01", clos: { le: "2026-12-05T10:00:00Z" } } }, // clos ce mois, 4 j
    { kind: "gmail", doc: { dateRecu: "2026-12-02", clos: { le: "2026-12-04T10:00:00Z" } } }, // clos ce mois, 2 j
    { kind: "gmail", doc: { dateRecu: "2026-11-02", clos: { le: "2026-11-04T10:00:00Z" } } }, // clos le mois dernier
  ];
  // La réclamation reçue hier et toujours sans réponse compte « en retard », comme la pastille.
  assert.deepEqual(s.chiffresSuivi(d, T), { aFaire: 2, enRetard: 2, ouverts: 3, closMois: 2, delaiMoyen: 3 });
});

test("réponse envoyée depuis Hostaway : plus « nouveau », mais rien n'est clos", () => {
  const doc = { dateRecu: "2026-12-14", suiviLe: "2026-12-14", journal: [
    { id: "h_1", le: "2026-12-14T08:00:00Z", auto: true, sens: "client" },
    { id: "h_2", le: "2026-12-14T08:30:00Z", auto: true, sens: "nous" },
  ] };
  assert.equal(s.aEntreeHumaine(doc), false);
  assert.equal(s.aReponduAuClient(doc), true);
  assert.equal(s.groupeDossier(doc, "gmail", T), "aujourdhui");
});

test("rattrapage : champs ajoutés aux dossiers d'avant le suivi", () => {
  assert.deepEqual(s.rattrapage({ dateRecu: "2026-12-12" }, "gmail", T),
    { suiviLe: "2026-12-12", etape: { quoi: "Première réponse au client", attente: "nous" } });
  assert.deepEqual(s.rattrapage({ traite: true, traiteLe: "2026-12-01T10:00:00Z" }, "gmail", T), { suiviLe: T, aConfirmer: true });
  assert.equal(s.rattrapage({ traite: true, traiteLe: "2026-09-01T10:00:00Z" }, "gmail", T), null);
  assert.equal(s.rattrapage({ traite: true, ignoree: true, traiteLe: "2026-12-10" }, "gmail", T), null);
  assert.deepEqual(s.rattrapage({ date: "2026-11-02" }, "sinistre", T), { suiviLe: T, etape: { quoi: "Fixer la prochaine étape", attente: "nous" } });
  assert.equal(s.rattrapage({ problemeRegle: true }, "sinistre", T), null);
  // Déjà suivi ou clos : on ne touche à rien.
  assert.equal(s.rattrapage({ suiviLe: "2026-12-20" }, "sinistre", T), null);
  assert.equal(s.rattrapage({ clos: { le: "2026-12-01" } }, "gmail", T), null);
});

test("dossiers surveillés par l'automatisme", () => {
  assert.equal(s.estSuivi({ dateRecu: "2026-12-10" }, "gmail", T), true);
  assert.equal(s.estSuivi({ dateRecu: "2026-06-10" }, "gmail", T), false);          // trop ancien
  assert.equal(s.estSuivi({ date: "2026-12-01", clos: { le: "2026-12-05T10:00:00Z" } }, "sinistre", T), true);
  assert.equal(s.estSuivi({ date: "2026-10-01", clos: { le: "2026-10-05T10:00:00Z" } }, "sinistre", T), false);
  assert.equal(s.estSuivi({ traite: true, traiteLe: "2026-09-01" , dateRecu: "2026-09-01" }, "gmail", T), false);
});

test("messages Hostaway : client, réponse humaine, messages automatiques ignorés", () => {
  const msgs = [
    { id: 5, isIncoming: 1, date: "2026-12-14 09:10:00", body: "Toujours froid, code 4821 ?", communicationType: "channel" },
    { id: 4, isIncoming: 0, date: "2026-12-14 08:00:00", body: "Votre code : 1234", communicationId: 99, communicationEvent: "arrival", userId: null },
    { id: 3, isIncoming: 0, date: "2026-12-13 18:00:00", body: "Le technicien passe demain.", userId: 12 },
    { id: 2, isIncoming: 1, date: "2026-12-13 17:00:00", body: "Le radiateur ne chauffe pas" },
    { id: 1, isIncoming: 1, date: "2026-12-10 10:00:00", body: "Bonjour, question avant l'arrivée" },
  ];
  const r = s.entreesHostaway(msgs, { depuis: "2026-12-12T23:00:00.000Z", alerteApres: "2026-12-13T19:00:00.000Z", channelName: "bookingcom" });
  assert.deepEqual(r.entrees.map(e => e.id), ["h_2", "h_3", "h_5"]);
  assert.equal(r.entrees[2].texte, "Toujours froid, code •••• ?");
  assert.equal(r.entrees[2].canal, "booking");
  assert.equal(r.entrees[1].sens, "nous");
  assert.ok(r.entrees.every(e => e.auto && e.source === "hostaway"));
  assert.equal(r.vuJusquA, "2026-12-14T09:10:00.000Z");
  assert.equal(r.nouveauClient, true); // 09:10 est après la dernière action notée à la main
  // Déjà vu : rien de nouveau.
  const r2 = s.entreesHostaway(msgs, { depuis: r.vuJusquA });
  assert.equal(r2.entrees.length, 0);
  assert.equal(r2.nouveauClient, false);
  // Le client a écrit AVANT la dernière action notée à la main : entrée ajoutée, sans alerte.
  const r3 = s.entreesHostaway(msgs.slice(3), { depuis: "2026-12-12T23:00:00.000Z", alerteApres: "2026-12-13T19:00:00.000Z" });
  assert.deepEqual(r3.entrees.map(e => e.id), ["h_2"]);
  assert.equal(r3.nouveauClient, false);
});

test("remonter : jamais plus tard qu'une date déjà prévue", () => {
  assert.deepEqual(s.remonter({ suiviLe: "2026-12-20" }, T), { suiviLe: T, nouveauMessage: true });
  assert.deepEqual(s.remonter({ suiviLe: "2026-12-10" }, T), { suiviLe: "2026-12-10", nouveauMessage: true });
  assert.deepEqual(s.remonter({}, T), { suiviLe: T, nouveauMessage: true });
});

test("ordre dans un groupe", () => {
  const a = { kind: "gmail", doc: { traite: true, suiviLe: "2026-12-10" } };
  const b = { kind: "sinistre", doc: { suiviLe: "2026-12-08" } };
  assert.deepEqual([a, b].sort(s.comparerDossiers("retard", T)).map(x => x.doc.suiviLe), ["2026-12-08", "2026-12-10"]);
  const c1 = { kind: "gmail", doc: { clos: { le: "2026-12-01T10:00:00Z" } } };
  const c2 = { kind: "gmail", doc: { clos: { le: "2026-12-05T10:00:00Z" } } };
  assert.deepEqual([c1, c2].sort(s.comparerDossiers("clos", T)), [c2, c1]);
});

// ---------- Gestes du suivi (lib/suiviEcriture.js) ----------
const e = await import("../lib/suiviEcriture.js");
const fv = {
  arrayUnion: x => ({ union: x }),
  arrayRemove: x => ({ remove: x }),
  deleteField: () => "SUPPRIMER",
};
const M = new Date("2026-12-14T09:00:00Z");
const ENTREE = { id: "m_x", le: M.toISOString(), par: "Inès", sens: "nous", type: "reponse", texte: "Excuses envoyées" };
const ETAPE = { quoi: "Relancer le client si pas de réponse", attente: "client" };

test("noter un échange : étape obligatoire, réclamation prise en charge", () => {
  const p = e.patchNoter({ kind: "gmail", doc: { dateRecu: "2026-12-13" }, entree: ENTREE, etape: ETAPE, suiviLe: "2026-12-16", par: "Inès", maintenant: M }, fv);
  assert.deepEqual(p, {
    journal: { union: ENTREE }, etape: ETAPE, suiviLe: "2026-12-16", nouveauMessage: false, aConfirmer: false,
    traite: true, traiteLe: M.toISOString(), traitePar: "Inès",
  });
  // Déjà prise en charge : la date d'origine est gardée.
  const p2 = e.patchNoter({ kind: "gmail", doc: { traite: true, traiteLe: "2026-12-01T10:00:00Z" }, entree: ENTREE, etape: ETAPE, suiviLe: "2026-12-16" }, fv);
  assert.equal(p2.traiteLe, undefined);
  // Sur un dossier clos : noter rouvre.
  const p3 = e.patchNoter({ kind: "sinistre", doc: { clos: { le: "x" }, problemeRegle: true }, entree: ENTREE, etape: ETAPE, suiviLe: "2026-12-16" }, fv);
  assert.equal(p3.clos, "SUPPRIMER");
  assert.equal(p3.problemeRegle, false);
});

test("clore puis annuler : retour exact à l'état d'avant", () => {
  const doc = { traite: true, traiteLe: "2026-12-10T10:00:00Z", traitePar: "Karim", suiviLe: "2026-12-16", etape: ETAPE };
  const clos = { le: M.toISOString(), par: "Inès", issue: "resolu", verifs: { probleme: "fait", argent: "sans_objet", plateforme: "fait" }, comment: "Client satisfait" };
  const entree = { ...ENTREE, type: "cloture", sens: "interne", texte: e.texteCloture(clos) };
  assert.match(entree.texte, /^Clos : résolu, client satisfait\. Client satisfait \(problème réglé sur place : fait ; remboursement ou geste versé : sans objet ; dossier fermé sur la plateforme : fait\)$/);
  const p = e.patchClore({ kind: "gmail", doc, clos, entree }, fv);
  assert.equal(p.suiviLe, "SUPPRIMER");
  assert.equal(p.etape, "SUPPRIMER");
  assert.equal(p.traiteLe, undefined); // déjà traitée : date d'origine gardée
  const a = e.patchAnnulerCloture({ kind: "gmail", doc, entree }, fv);
  assert.deepEqual(a, {
    clos: "SUPPRIMER", journal: { remove: entree }, suiviLe: "2026-12-16", etape: ETAPE,
    nouveauMessage: "SUPPRIMER", aConfirmer: "SUPPRIMER",
    traite: true, traiteLe: "2026-12-10T10:00:00Z", traitePar: "Karim", ignoree: "SUPPRIMER",
  });
  // Pas une réclamation : close « sans suite » et marquée ignorée.
  const p2 = e.patchClore({ kind: "gmail", doc: {}, clos: { ...clos, issue: "sans_suite" }, entree, pasUneReclamation: true }, fv);
  assert.equal(p2.ignoree, true);
  assert.equal(p2.traiteLe, clos.le);
  // Sinistre : ancien drapeau « réglé » tenu à jour.
  assert.equal(e.patchClore({ kind: "sinistre", doc: {}, clos, entree }, fv).problemeRegle, true);
  assert.equal(e.patchAnnulerCloture({ kind: "sinistre", doc: { problemeRegle: false }, entree }, fv).problemeRegle, false);
});

test("message vu, lien de réservation, texte d'étape", () => {
  assert.deepEqual(e.patchVu({ doc: { suiviLe: "2026-12-14" }, entree: ENTREE }, fv), { nouveauMessage: false, journal: { union: ENTREE } });
  assert.equal(e.patchVu({ doc: { clos: { le: "x" } }, entree: ENTREE }, fv).suiviLe, "SUPPRIMER");
  const l = e.patchLier({ reservation: { reservation: 72000002, canal: "airbnb" }, par: "Inès", maintenant: M });
  assert.deepEqual(l, { hostaway: { reservationId: "72000002", canal: "airbnb", lienPar: "manuel", par: "Inès", lieLe: M.toISOString() } });
  assert.deepEqual(e.patchLier({ reservation: null, par: "Inès", maintenant: M }), { hostaway: { aucun: true, par: "Inès", lieLe: M.toISOString() } });
  assert.match(e.texteEtape(ETAPE, "2026-12-16"), /^Relancer le client si pas de réponse le mer\. 16\/12, en attente du client$/);
});

test("étape affichée : une réponse déjà partie remplace « Première réponse au client »", async () => {
  const S = await import("../lib/suivi.js");
  const base = { etape: { quoi: S.ETAPE_PREMIERE_REPONSE, attente: "nous" }, suiviLe: "2026-12-10" };
  assert.deepEqual(S.etapeAffichee(base), base.etape, "rien envoyé : l'étape reste");
  const detectee = { ...base, journal: [{ id: "h_1", le: "2026-12-11T09:00:00.000Z", auto: true, sens: "nous", type: "reponse" }] };
  assert.equal(S.etapeAffichee(detectee).quoi, "Réponse envoyée : fixer la prochaine étape");
  const clientSeul = { ...base, journal: [{ id: "h_2", le: "2026-12-11T09:00:00.000Z", auto: true, sens: "client", type: "client" }] };
  assert.equal(S.etapeAffichee(clientSeul).quoi, S.ETAPE_PREMIERE_REPONSE, "un message du client n'est pas une réponse");
  const vraie = { etape: { quoi: "Rappeler le client", attente: "nous" }, journal: detectee.journal };
  assert.equal(S.etapeAffichee(vraie).quoi, "Rappeler le client");
  assert.equal(S.etapeAffichee({}), null);
});
