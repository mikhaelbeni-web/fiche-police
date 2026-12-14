// lib/suiviEcriture.js
// NAVIGATEUR. Ce que chaque geste du suivi écrit dans un dossier (sinistres ou
// reclamations_gmail). Fonctions pures : la page passe fv = { arrayUnion, arrayRemove,
// deleteField } de Firestore (lib/firestoreTrace), les tests un faux.
//
// Les anciens champs restent tenus à jour pour ce qui les lit encore : traite / traiteLe /
// traitePar (réclamations), problemeRegle (sinistres), ignoree (« pas une réclamation »).
import { ATTENTE_TEXTE, ISSUE_LABEL, VERIFS, dateCourte } from "./suivi";

export function texteEtape(etape, suiviLe) {
  if (!etape) return "";
  const quand = suiviLe ? ` le ${dateCourte(suiviLe)}` : "";
  return `${etape.quoi}${quand}, ${ATTENTE_TEXTE[etape.attente] || ""}`.replace(/, $/, "");
}

function marquerPrisEnCharge(p, kind, doc, par, maintenant) {
  if (kind !== "gmail") return;
  if (!doc.traite) p.traite = true;
  if (!doc.traiteLe) { p.traiteLe = maintenant.toISOString(); p.traitePar = par || ""; }
}

// Noter un échange (ou une relance) et fixer la prochaine étape. Sur un dossier clos, noter
// un échange le rouvre.
export function patchNoter({ kind, doc, entree, etape, suiviLe, par, maintenant = new Date() }, fv) {
  const p = { journal: fv.arrayUnion(entree), etape, suiviLe, nouveauMessage: false, aConfirmer: false };
  if (doc.clos) { p.clos = fv.deleteField(); if (kind === "sinistre") p.problemeRegle = false; }
  if (kind === "gmail" && doc.ignoree) p.ignoree = false;
  marquerPrisEnCharge(p, kind, doc, par, maintenant);
  return p;
}

// Changer la prochaine étape sans échange (report, autre action) : la trace va au journal.
export function patchReplanifier({ kind, doc, entree, etape, suiviLe, par, maintenant = new Date() }, fv) {
  const p = { journal: fv.arrayUnion(entree), etape, suiviLe, aConfirmer: false };
  if (doc.clos) { p.clos = fv.deleteField(); if (kind === "sinistre") p.problemeRegle = false; }
  marquerPrisEnCharge(p, kind, doc, par, maintenant);
  return p;
}

// Nouveau message du client vu, rien à faire : le signal disparaît (et la date, si clos).
export function patchVu({ doc, entree }, fv) {
  const p = { nouveauMessage: false, journal: fv.arrayUnion(entree) };
  if (doc.clos) p.suiviLe = fv.deleteField();
  return p;
}

export function texteCloture(clos) {
  const verifs = VERIFS.map(v => `${v.label.toLowerCase()} : ${({ fait: "fait", sans_objet: "sans objet" })[clos.verifs[v.key]] || "?"}`).join(" ; ");
  return [`Clos : ${(ISSUE_LABEL[clos.issue] || clos.issue).toLowerCase()}.`, clos.comment, `(${verifs})`].filter(Boolean).join(" ");
}

export function patchClore({ kind, doc, clos, entree, pasUneReclamation = false }, fv) {
  const p = {
    clos, journal: fv.arrayUnion(entree),
    suiviLe: fv.deleteField(), etape: fv.deleteField(), nouveauMessage: false, aConfirmer: false,
  };
  if (kind === "sinistre") p.problemeRegle = true;
  if (kind === "gmail") {
    p.traite = true;
    if (!doc.traiteLe) { p.traiteLe = clos.le; p.traitePar = clos.par || ""; }
    if (pasUneReclamation) p.ignoree = true;
  }
  return p;
}

// Annuler une clôture : remet exactement les champs d'avant.
export function patchAnnulerCloture({ kind, doc, entree }, fv) {
  const remettre = (k, absent) => (doc[k] === undefined ? absent : doc[k]);
  const p = {
    clos: doc.clos === undefined ? fv.deleteField() : doc.clos,
    journal: fv.arrayRemove(entree),
    suiviLe: remettre("suiviLe", fv.deleteField()),
    etape: remettre("etape", fv.deleteField()),
    nouveauMessage: remettre("nouveauMessage", fv.deleteField()),
    aConfirmer: remettre("aConfirmer", fv.deleteField()),
  };
  if (kind === "sinistre") p.problemeRegle = remettre("problemeRegle", fv.deleteField());
  if (kind === "gmail") {
    p.traite = remettre("traite", fv.deleteField());
    p.traiteLe = remettre("traiteLe", fv.deleteField());
    p.traitePar = remettre("traitePar", fv.deleteField());
    p.ignoree = remettre("ignoree", fv.deleteField());
  }
  return p;
}

// Lien (ou absence de lien) avec une réservation Hostaway, fait à la main.
export function patchLier({ reservation, par, maintenant = new Date() }) {
  if (!reservation) return { hostaway: { aucun: true, par: par || "", lieLe: maintenant.toISOString() } };
  return {
    hostaway: {
      reservationId: String(reservation.reservation),
      canal: reservation.canal || "",
      lienPar: "manuel",
      par: par || "",
      lieLe: maintenant.toISOString(),
    },
  };
}

// « Séparer » : une réclamation regroupée par erreur avec le dossier d'un même client redevient
// un dossier à part, avec sa date de suivi d'avant, et n'est plus jamais regroupée
// automatiquement (separe). La trace va à son propre journal.
export function patchSeparer({ doc, entree, par, today }, fv) {
  return {
    rattacheA: fv.deleteField(), rattacheLe: fv.deleteField(), suiviLeAvant: fv.deleteField(),
    suiviLe: doc.suiviLeAvant || today, separe: true, separeLe: entree.le, separePar: par || "",
    journal: fv.arrayUnion(entree),
  };
}

// Annuler « Séparer » : la réclamation retourne dans le dossier principal.
export function patchAnnulerSeparer({ doc, principalId, entree, today }, fv) {
  return {
    rattacheA: principalId, rattacheLe: doc.rattacheLe || entree.le, suiviLeAvant: doc.suiviLeAvant || today, suiviLe: null,
    separe: fv.deleteField(), separeLe: fv.deleteField(), separePar: fv.deleteField(),
    journal: fv.arrayRemove(entree),
  };
}
