// lib/noShow.js
// Onglet « No show » : le lendemain, vérifier que chaque client arrivé la veille a bien
// ACTIVÉ son code (le code de la réservation, doorCode Hostaway) sur la serrure.
//
//   - Villiers, Lantiez et Deep 02 (Belleville) : serrures Nuki. Le code de la résa est un
//     code clavier (type 13). On cherche, sur toutes les serrures Nuki, le ou les codes
//     clavier qui portent cette valeur ; le code est « activé » si Nuki indique une
//     utilisation depuis le jour d'arrivée (lastActiveDate), ou si le journal de la serrure
//     contient une ouverture réussie avec ce code.
//   - Belleville (hors Deep 02) : serrures igloohome. Le code de la résa est un PIN
//     temporaire. On lit l'historique de la serrure de l'appartement (correspondance de
//     l'Espace admin) depuis le jour d'arrivée et on cherche un événement portant ce PIN.
//
// Rapprochement (mikhael, 2026-12-05) : le réceptionniste crée parfois le code à la main,
// sous un nom approchant celui du client. Si le code de la résa n'a pas servi, on cherche,
// du jour d'arrivée au jour de départ :
//   - Nuki : un code clavier dont le NOM ressemble au client, utilisé pendant le séjour
//     (« Code au nom proche utilisé », à vérifier) ;
//   - Nuki et igloohome : un autre code temporaire qui a ouvert la porte de l'appartement
//     (« Autre code utilisé », à vérifier). igloohome ne donne pas le nom des codes dans
//     son historique : c'est le seul rapprochement possible là-bas.
//   - Rien du tout : « Aucun code utilisé » (alerte).
//
// LECTURE SEULE partout (Hostaway, Nuki, igloohome). La valeur des codes ne sort JAMAIS
// de ce module : le résultat ne contient ni le code de la résa, ni le PIN des événements.
//
// Ce module est pur (aucun appel réseau direct) : les lectures sont injectées, ce qui
// permet de le tester sans réseau.

import { APARTMENTS } from "./apartments";
import { apartmentIdsOf, isConfirmed, parisParts, addDays, CIBLE_COMMUN, CIBLE_IGNORER, libelleType } from "./croisement";
import { otaOf } from "./ota";
import { residenceDe } from "./nuki";

export const DEEP_ID = "567560"; // Deep 02 : serrure Nuki à Belleville

// ---------- Dates (heure de Paris) ----------

// Instant (ms UTC) de minuit, heure de Paris, au jour donné.
export function parisMidnightMs(date) {
  const [y, m, d] = date.split("-").map(Number);
  const asUtc = Date.UTC(y, m - 1, d);
  // Décalage Paris à cet instant (1 h ou 2 h) : on corrige une fois, puis on revérifie.
  let t = asUtc - 3600000;
  for (let i = 0; i < 2; i++) {
    const p = parisParts(t);
    const [py, pm, pd] = p.date.split("-").map(Number);
    const wall = Date.UTC(py, pm - 1, pd, p.hour, p.minute, p.second);
    t += asUtc - wall;
  }
  return t;
}

export function parisToday(nowMs = Date.now()) {
  return parisParts(nowMs).date;
}

export function hier(nowMs = Date.now()) {
  return addDays(parisToday(nowMs), -1);
}

export function heureParis(ms) {
  if (!Number.isFinite(ms)) return "";
  const p = parisParts(ms);
  const [, mo, d] = p.date.split("-");
  return `${d}/${mo} ${String(p.hour).padStart(2, "0")}h${String(p.minute).padStart(2, "0")}`;
}

// ---------- Réservations ----------

function normCode(v) {
  return String(v ?? "").replace(/\s+/g, "").trim();
}

// Une ligne par appartement arrivé le jour donné (une résa multi-unité donne plusieurs lignes).
// Seuls les clients (statut new/modified) : un séjour propriétaire n'a pas de code à vérifier.
export function lignesArrivees(raw, date) {
  const out = [];
  for (const rv of raw) {
    if (!isConfirmed(rv)) continue;
    if (String(rv.arrivalDate || "").slice(0, 10) !== date) continue;
    const ids = apartmentIdsOf(rv);
    const base = {
      reservationId: String(rv.id ?? ""),
      client: rv.guestName || [rv.guestFirstName, rv.guestLastName].filter(Boolean).join(" ") || "—",
      ota: otaOf(rv),
      arrivee: String(rv.arrivalDate || "").slice(0, 10),
      depart: String(rv.departureDate || "").slice(0, 10),
      code: normCode(rv.doorCode),
    };
    if (!ids.length) {
      out.push({ ...base, appartementId: "", appartement: rv.listingName || "Appartement non résolu", unitNumber: "", residence: "Autre" });
      continue;
    }
    for (const id of ids) {
      const a = APARTMENTS[id];
      out.push({ ...base, appartementId: id, appartement: a.appartement, unitNumber: a.unitNumber, residence: a.residence });
    }
  }
  const ordre = { Belleville: 0, Villiers: 1, Lantiez: 2 };
  return out.sort((a, b) => ((ordre[a.residence] ?? 9) - (ordre[b.residence] ?? 9))
    || String(a.unitNumber).localeCompare(String(b.unitNumber), undefined, { numeric: true }));
}

// Quel système de serrure pour cette ligne ?
export function systemeDe(l) {
  if (l.residence === "Belleville" && l.appartementId !== DEEP_ID) return "igloohome";
  if (["Villiers", "Lantiez"].includes(l.residence) || l.appartementId === DEEP_ID) return "Nuki";
  return null;
}

// ---------- Statuts ----------

export const STATUTS = {
  ok: "Code activé",
  "nom-proche": "Code au nom proche utilisé",
  "autre-code": "Autre code utilisé",
  alerte: "Aucun code utilisé",
  introuvable: "Code absent de la serrure",
  tentative: "Code refusé par la serrure",
  "a-verifier": "À vérifier",
  "sans-code": "Pas de code dans Hostaway",
  erreur: "Lecture impossible",
};
// Statuts qui demandent une action (affichés en rouge).
export const STATUTS_ALERTE = new Set(["alerte", "introuvable", "tentative"]);

function resultat(l, systeme, statut, detail, extra = {}) {
  // Code activé : jamais la valeur du code dans le résultat. Sinon le réceptionniste voit le
  // code donné au client (le même que dans Arrivées) pour vérifier une erreur de code.
  const { code, ...rest } = l;
  return { ...rest, systeme: systeme || "—", statut, libelle: STATUTS[statut], detail, aCode: Boolean(code),
    ...(statut !== "ok" && code ? { codeDonne: code } : {}), ...extra };
}

// ---------- Fenêtre du séjour ----------

const HEURE = 3600000;
const SANS_CODE = "La réservation n'a pas de code d'entrée dans Hostaway : vérifier comment le client est entré.";

// Du jour d'arrivée (minuit) à la fin du jour de départ, sans dépasser maintenant. Pour un
// « autre code » sur la porte, de midi le jour d'arrivée (le client précédent est parti) à
// midi le jour du départ.
export function fenetreSejour(l, date, nowMs = Date.now()) {
  const arrivee = l.arrivee || date;
  const depart = l.depart && l.depart > arrivee ? l.depart : addDays(arrivee, 1);
  const debutMs = parisMidnightMs(arrivee);
  return {
    debutMs,
    finMs: Math.min(nowMs, parisMidnightMs(addDays(depart, 1))),
    autreDebutMs: debutMs + 12 * HEURE,
    autreFinMs: Math.min(nowMs, parisMidnightMs(depart) + 12 * HEURE),
  };
}

function fenetrePar(o) {
  const debutMs = o.debutMs;
  const finMs = Number.isFinite(o.finMs) ? o.finMs : Infinity;
  return { debutMs, finMs, autreDebutMs: o.autreDebutMs ?? debutMs + 12 * HEURE, autreFinMs: o.autreFinMs ?? finMs };
}

function dateMs(v) {
  if (v === undefined || v === null || v === "") return null;
  const t = typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

function isoOuVide(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

// ---------- Rapprochement par nom ----------

// Mots qui ne disent rien du client (civilités, particules, mots techniques des noms de codes).
const MOTS_VIDES = new Set(("mr mrs ms mme mlle mle monsieur madame mademoiselle miss dr de du des la le les van der den von da di del dos el al et and the "
  + "code codes client cliente clients resa reservation booking airbnb expedia hotels com chambre appart appartement studio villiers lantiez belleville "
  + "deep lrlb guest invite test new inter porte entree temp temporaire provisoire nuit jour checkin check in out late early famille family groupe "
  + "sans secours menage admin staff personnel bureau").split(" "));

export function motsDuNom(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z]+/g, " ").trim().split(/\s+/).filter(w => w.length >= 2 && !MOTS_VIDES.has(w));
}

// Distance d'édition, arrêtée dès qu'elle dépasse max.
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let minLigne = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < minLigne) minLigne = cur[j];
    }
    if (minLigne > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

// 2 = mot identique, 1 = mot proche (faute de frappe, abréviation d'au moins 4 lettres), 0 = différent.
function motsProches(a, b) {
  if (a === b) return 2;
  const min = Math.min(a.length, b.length);
  if (min < 4) return 0;
  if (a.startsWith(b) || b.startsWith(a)) return 1;
  const tol = min >= 7 ? 2 : 1;
  return distance(a, b, tol) <= tol ? 1 : 0;
}

// Le nom d'un code ressemble-t-il au nom du client ? null, ou { qualite: "meme-nom" | "proche" }.
// Il faut au moins un mot de 3 lettres ou plus en commun (« Dupont », « Dupon », « jeandupont »).
export function rapprocherNom(client, nomCode) {
  const c = [...new Set(motsDuNom(client))];
  const n = motsDuNom(nomCode);
  if (!c.length || !n.length) return null;
  const colle = n.join("");
  let identiques = 0;
  let fort = false;
  for (const w of c) {
    let best = 0;
    for (const x of n) best = Math.max(best, w.length <= 2 ? (w === x ? 2 : 0) : motsProches(w, x));
    if (!best && w.length >= 4 && colle.includes(w)) best = 1;
    if (best === 2) identiques++;
    if (best && w.length >= 3) fort = true;
  }
  if (!fort) return null;
  return { qualite: identiques === c.length && n.length <= c.length ? "meme-nom" : "proche" };
}

function premiereMinuscule(s) {
  const t = String(s || "");
  return t ? t[0].toLowerCase() + t.slice(1) : t;
}

// Ajoute au résultat (code de la résa non activé) ce que le rapprochement a trouvé.
// r : { trouves, inutilises, autres, autresNoms, nbCodes, nomsLisibles, porteLue, journalIncomplet }
function avecRapprochement(base, r, client) {
  const trouves = [...(r.trouves || [])].sort((a, b) => a.quand - b.quand);
  const autres = [...(r.autres || [])].sort((a, b) => a.quand - b.quand);
  const rappel = ` Code de la réservation : ${premiereMinuscule(base.detail)}`;
  if (trouves.length) {
    const p = trouves[0];
    const lien = p.qualite === "meme-nom" ? "même nom que le client" : `nom proche de « ${client} »`;
    return { ...base, statut: "nom-proche", libelle: STATUTS["nom-proche"],
      detail: `Code « ${p.nom} » utilisé le ${heureParis(p.quand)} sur ${p.serrure} (${lien}) : sans doute créé à la main pour le client, à vérifier.${rappel}`,
      rapprochement: { type: "nom", nom: p.nom, serrure: p.serrure, qualite: p.qualite, utiliseLe: isoOuVide(p.quand) } };
  }
  if (autres.length) {
    const p = autres[0];
    const n = r.nbCodes || new Set(autres.map(a => a.nom || "?")).size;
    const qui = p.nom ? `Le code « ${p.nom} »` : `Un autre code${p.typePin ? ` (${p.typePin})` : ""}`;
    return { ...base, statut: "autre-code", libelle: STATUTS["autre-code"],
      detail: `${qui} a ouvert la porte de l'appartement le ${heureParis(p.quand)} : sans doute un code créé à la main pour le client, à vérifier.`
        + (n > 1 ? ` ${n} codes différents ont servi pendant le séjour.` : "") + rappel,
      rapprochement: { type: "autre-code", nom: p.nom || "", serrure: p.serrure || base.serrure || "", utiliseLe: isoOuVide(p.quand) } };
  }
  let suite = "";
  const inutilises = r.inutilises || [];
  if (inutilises.length) suite += ` Un code au nom proche existe (« ${inutilises[0].nom} », ${inutilises[0].serrure}) mais n'a pas servi pendant le séjour.`;
  else if (r.nomsLisibles) suite += " Aucun code au nom du client.";
  if (r.porteLue) suite += " Aucun autre code temporaire n'a ouvert la porte de l'appartement.";
  const autresNoms = r.autresNoms || [];
  if (autresNoms.length) {
    suite += ` Autres ouvertures de la porte : ${autresNoms.slice(0, 3).map(x => `« ${x.nom} » (${heureParis(x.quand)})`).join(", ")}${autresNoms.length > 3 ? "…" : ""}.`;
  }
  if (r.journalIncomplet) suite += " Journal de la serrure en partie illisible.";
  return suite ? { ...base, detail: base.detail + suite } : base;
}

// ---------- Nuki ----------

const ROMAINS = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 };

// Serrure Nuki de l'appartement, d'après son nom (A3 = Lantiez A3 ; « Villiers III » ou
// « Villiers 8 new » = V3 / V8). Une porte commune (« INTER ») n'est pas celle de l'appartement.
export function serrureDeLAppartement(nomSerrure, l) {
  const n = String(nomSerrure || "").trim();
  if (l.appartementId === DEEP_ID) return /deep|lrlb/i.test(n);
  if (/inter/i.test(n)) return false;
  const unit = String(l.unitNumber || "").toUpperCase();
  if (l.residence === "Lantiez") return n.toUpperCase().replace(/\s+/g, "") === unit;
  if (l.residence === "Villiers") {
    const m = /^villiers\s+(.*)$/i.exec(n);
    if (!m) return false;
    const reste = m[1].trim();
    const rom = /^([IVX]+)\b/.exec(reste);
    const num = rom && ROMAINS[rom[1].toUpperCase()] ? ROMAINS[rom[1].toUpperCase()] : Number((/(\d+)/.exec(reste) || [])[1]);
    return Number.isFinite(num) && `V${num}` === unit;
  }
  return false;
}

// Codes partagés (code d'entrée de l'immeuble, secours, ménage) : leur utilisation ne
// prouve pas que le client est venu.
const NOM_PARTAGE = /code d.?entr|secours|m[ée]nage|admin|staff|personnel/i;

// Ouverture réussie dans le journal Nuki (state 0 ; action 1 déverrouiller, 3 ouvrir, 5 lock'n'go avec ouverture).
function ouvertureNuki(x) {
  return x && Number(x.state) === 0 && [1, 3, 5].includes(Number(x.action));
}

// Code de la réservation (doorCode) sur les serrures Nuki.
async function verifierCodeNuki(l, { serrures, auths, lireJournal }, f) {
  const parId = new Map((serrures || []).map(s => [String(s.smartlockId), s]));
  const candidats = (auths || []).filter(a => a.type === 13 && normCode(a.code) === l.code);
  if (!candidats.length) {
    return resultat(l, "Nuki", "introuvable", "Aucun code clavier Nuki ne porte le code de la réservation : le client n'a pas pu l'utiliser (code non créé, supprimé ou différent).");
  }
  const nomSerrure = a => String(parId.get(String(a.smartlockId))?.name || a.smartlockId).trim();
  const partage = candidats.some(a => NOM_PARTAGE.test(String(a.name || ""))) || new Set(candidats.map(a => a.smartlockId)).size > 3;
  const surAppart = candidats.filter(a => serrureDeLAppartement(nomSerrure(a), l));
  const serrureTexte = [...new Set(candidats.map(nomSerrure))].join(", ");
  const desactive = candidats.every(a => a.enabled === false);
  const dansSejour = t => t !== null && t >= f.debutMs && t <= f.finMs;

  // 1) Date de dernière utilisation donnée par Nuki.
  const utilises = candidats
    .map(a => ({ a, t: dateMs(a.lastActiveDate) }))
    .filter(x => dansSejour(x.t))
    .sort((x, y) => x.t - y.t);
  let preuve = utilises.length ? { quand: utilises[0].t, ou: nomSerrure(utilises[0].a), source: "dernière utilisation Nuki" } : null;

  // 2) Sinon, journal de chaque serrure qui porte le code (ouverture réussie avec ce code).
  let journalIncomplet = false;
  if (!preuve && lireJournal) {
    for (const a of candidats) {
      try {
        const logs = await lireJournal(String(a.smartlockId), String(a.id), new Date(f.debutMs).toISOString(), isoOuVide(f.finMs));
        const ok = (logs || []).filter(x => String(x.authId || "") === String(a.id) && ouvertureNuki(x))
          .map(x => dateMs(x.date)).filter(dansSejour).sort((p, q) => p - q);
        if (ok.length) { preuve = { quand: ok[0], ou: nomSerrure(a), source: "journal de la serrure" }; break; }
      } catch { journalIncomplet = true; }
    }
  }

  const extra = { serrure: serrureTexte, codeSurLaPorte: surAppart.length > 0 };
  if (partage) {
    return resultat(l, "Nuki", "a-verifier", `Le code de la réservation est aussi un code partagé (${candidats.map(a => String(a.name || "").trim()).filter(Boolean).join(", ")}) : son utilisation ne prouve pas l'arrivée du client.`
      + (preuve ? ` Dernière utilisation : ${heureParis(preuve.quand)} (${preuve.ou}).` : ""), extra);
  }
  if (preuve) {
    return resultat(l, "Nuki", "ok", `Utilisé le ${heureParis(preuve.quand)} sur ${preuve.ou}.`
      + (surAppart.length ? "" : " Attention : le code n'est pas sur la serrure de l'appartement."), { ...extra, utiliseLe: new Date(preuve.quand).toISOString() });
  }
  const horsLigne = candidats.map(a => parId.get(String(a.smartlockId))).filter(s => s && s.serverState !== 0).map(s => String(s.name || "").trim());
  if (horsLigne.length) {
    return resultat(l, "Nuki", "a-verifier", `Aucune utilisation remontée, mais serrure hors ligne (${[...new Set(horsLigne)].join(", ")}) : son journal n'est peut-être pas à jour.`, extra);
  }
  if (journalIncomplet) {
    return resultat(l, "Nuki", "a-verifier", "Aucune utilisation indiquée par Nuki, et le journal de la serrure n'a pas pu être lu.", extra);
  }
  return resultat(l, "Nuki", "alerte", `Code présent sur ${serrureTexte}${desactive ? " (désactivé)" : ""}, jamais utilisé pendant le séjour.`
    + (surAppart.length ? "" : " Le code n'est pas sur la serrure de l'appartement."), extra);
}

// Codes créés à la main : codes clavier au nom proche du client (serrures de la même
// résidence), puis journal de la porte de l'appartement pendant le séjour.
async function rapprocherNuki(l, { serrures, auths, lireJournal }, f) {
  const parId = new Map((serrures || []).map(s => [String(s.smartlockId), s]));
  const nomSerrure = id => String(parId.get(String(id))?.name || id).trim();
  const memeResidence = id => { const r = residenceDe(nomSerrure(id)); return r === l.residence || r === "Autre"; };
  const dansSejour = t => t !== null && t >= f.debutMs && t <= f.finMs;
  const estCodeResa = a => Boolean(l.code) && normCode(a?.code) === l.code;
  const trouves = [];
  const inutilises = [];
  const autres = [];
  const autresNoms = [];
  let journalIncomplet = false;

  const candidats = (auths || [])
    .filter(a => a.type === 13 && !estCodeResa(a) && !NOM_PARTAGE.test(String(a.name || "")) && memeResidence(a.smartlockId))
    .filter(a => { const fin = dateMs(a.allowedUntilDate); const deb = dateMs(a.allowedFromDate); return (fin === null || fin >= f.debutMs) && (deb === null || deb <= f.finMs); })
    .map(a => ({ a, m: rapprocherNom(l.client, a.name), surPorte: serrureDeLAppartement(nomSerrure(a.smartlockId), l) }))
    .filter(x => x.m)
    .sort((x, y) => Number(y.surPorte) - Number(x.surPorte) || Number(y.m.qualite === "meme-nom") - Number(x.m.qualite === "meme-nom"))
    .slice(0, 6);
  for (const { a, m } of candidats) {
    let quand = dateMs(a.lastActiveDate);
    if (!dansSejour(quand)) {
      quand = null;
      // Dernière utilisation avant l'arrivée : le code n'a pas servi depuis. Sinon, on lit le journal.
      const avant = dateMs(a.lastActiveDate) !== null && dateMs(a.lastActiveDate) < f.debutMs;
      if (!avant && lireJournal) {
        try {
          const logs = await lireJournal(String(a.smartlockId), String(a.id), new Date(f.debutMs).toISOString(), isoOuVide(f.finMs));
          quand = (logs || []).filter(x => String(x.authId || "") === String(a.id) && ouvertureNuki(x))
            .map(x => dateMs(x.date)).filter(dansSejour).sort((p, q) => p - q)[0] ?? null;
        } catch { journalIncomplet = true; }
      }
    }
    const item = { nom: String(a.name || "").trim(), serrure: nomSerrure(a.smartlockId), qualite: m.qualite, quand };
    (quand !== null ? trouves : inutilises).push(item);
  }

  // Journal de la porte de l'appartement : code au nom proche (même supprimé depuis), ou autre
  // code temporaire (avec date de fin) qui a ouvert la porte.
  const portes = (serrures || []).filter(s => serrureDeLAppartement(s.name, l)).slice(0, 2);
  let porteLue = false;
  if (!trouves.length && lireJournal && portes.length) {
    const authParId = new Map((auths || []).map(a => [String(a.id), a]));
    for (const s of portes) {
      try {
        const logs = await lireJournal(String(s.smartlockId), null, new Date(f.debutMs).toISOString(), isoOuVide(f.finMs));
        porteLue = true;
        for (const x of logs || []) {
          const t = dateMs(x.date);
          if (!ouvertureNuki(x) || !dansSejour(t)) continue;
          const auth = authParId.get(String(x.authId || ""));
          if (estCodeResa(auth)) continue;
          const nom = String(x.name || auth?.name || "").trim();
          if (!nom || NOM_PARTAGE.test(nom)) continue;
          const m = rapprocherNom(l.client, nom);
          if (m) { trouves.push({ nom, serrure: String(s.name || "").trim(), qualite: m.qualite, quand: t }); continue; }
          if (t < f.autreDebutMs || t > f.autreFinMs) continue;
          const item = { nom, serrure: String(s.name || "").trim(), quand: t };
          (auth && auth.type === 13 && auth.allowedUntilDate ? autres : autresNoms).push(item);
        }
      } catch { journalIncomplet = true; }
    }
  }
  // Un même code vu deux fois (liste des codes et journal) : on garde sa première utilisation.
  const dedoublonner = list => [...new Map([...list].sort((a, b) => b.quand - a.quand).map(x => [`${x.nom}|${x.serrure}`, x])).values()]
    .sort((a, b) => a.quand - b.quand);
  return {
    trouves: dedoublonner(trouves),
    inutilises,
    autres: dedoublonner(autres),
    autresNoms: dedoublonner(autresNoms),
    nomsLisibles: true,
    porteLue: porteLue && !journalIncomplet,
    journalIncomplet,
  };
}

// serrures : réponse GET /smartlock ; auths : GET /smartlock/auth?types=13 (avec code) ;
// lireJournal(smartlockId, authId | null, fromIso, toIso) -> entrées du journal (best-effort).
export async function verifierNuki(l, { serrures, auths, lireJournal, ...fenetre }) {
  const f = fenetrePar(fenetre);
  const base = l.code
    ? await verifierCodeNuki(l, { serrures, auths, lireJournal }, f)
    : resultat(l, "Nuki", "sans-code", SANS_CODE);
  if (base.statut === "ok") return base;
  const r = await rapprocherNuki(l, { serrures, auths, lireJournal }, f);
  return avecRapprochement(base, r, l.client);
}

// ---------- igloohome ----------

const NON_OUVERTURE = /CREATE|DELETE|EDIT|UPDATE|SET_|SYNC|ADD_|REMOVE/i;
const ECHEC = /FAIL|INVALID|WRONG|ERROR|DENIED|REJECT|INCORRECT/i;

function eventMsIgloo(e) {
  for (const k of ["activityTimeAt", "localActionAt", "activityTime", "timestamp", "time", "createdAt"]) {
    const v = e?.[k];
    if (v === undefined || v === null || v === "") continue;
    const t = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  return null;
}

function echecIgloo(e) {
  const x = e && typeof e.extra === "object" && e.extra ? e.extra : {};
  const res = (Array.isArray(x.unlockResult) ? x.unlockResult : [x.unlockResult]).filter(v => v !== undefined && v !== null);
  return ECHEC.test(String(e?.activityType || "")) || res.some(v => ECHEC.test(String(v)) || v === false);
}

// Codes permanents (personnel, ménage) : ils ouvrent la porte pendant le séjour sans rien dire
// du client. igloohome n'indique pas le nom des codes dans l'historique, seulement leur type.
const PIN_PERMANENT = /PERMANENT|MASTER|STAFF|ADMIN|OWNER/i;
const TYPES_PIN = { ONETIME: "à usage unique", ONE_TIME: "à usage unique", DURATION: "à durée limitée", HOURLY: "à l'heure", DAILY: "à la journée", RECURRING: "récurrent", CUSTOM: "personnalisé" };

function typePin(v) {
  const t = String(v || "").toUpperCase();
  return TYPES_PIN[t] || (t ? t.toLowerCase().replace(/_/g, " ") : "");
}

// Autres codes temporaires qui ont ouvert la porte de l'appartement pendant le séjour. Le PIN
// sert seulement à compter les codes différents ; il ne sort jamais de cette fonction.
function autresCodesIgloo(l, evs, f, serrure) {
  const vus = [];
  for (const e of evs) {
    const pin = normCode(e?.pin);
    if (!pin || (l.code && pin === l.code)) continue;
    const type = String(e.activityType || "");
    if (NON_OUVERTURE.test(type) || echecIgloo(e) || (/LOCK/i.test(type) && !/UNLOCK/i.test(type))) continue;
    if (PIN_PERMANENT.test(String(e.pinType || "")) || PIN_PERMANENT.test(type)) continue;
    const t = eventMsIgloo(e);
    if (t === null || t < f.autreDebutMs || t > f.autreFinMs) continue;
    vus.push({ t, pin, typePin: typePin(e.pinType) });
  }
  vus.sort((a, b) => a.t - b.t);
  return {
    autres: vus.map(v => ({ nom: "", serrure, quand: v.t, typePin: v.typePin })),
    nbCodes: new Set(vus.map(v => v.pin)).size,
  };
}

// deviceParAppart : { [appartementId]: { id, nom } } (correspondance de l'Espace admin) ;
// lireActivite(deviceId, fromMs) -> { evenements, pageSuivanteRestante, debutAtteint }.
export async function verifierIgloo(l, { deviceParAppart, lireActivite, ...fenetre }) {
  const f = fenetrePar(fenetre);
  const dev = deviceParAppart?.[l.appartementId];
  if (!dev) {
    if (!l.code) return resultat(l, "igloohome", "sans-code", SANS_CODE);
    return resultat(l, "igloohome", "erreur", "Aucune serrure igloohome attribuée à cet appartement (Espace admin > Réglages > Correspondance).");
  }
  const extra = { serrure: dev.nom || dev.id };
  let act;
  try {
    act = await lireActivite(dev.id, f.debutMs);
  } catch (e) {
    if (!l.code) return resultat(l, "igloohome", "sans-code", SANS_CODE, extra);
    return resultat(l, "igloohome", "erreur", `Historique illisible : ${e.message}`, extra);
  }
  const evs = (act?.evenements || []).filter(e => { const t = eventMsIgloo(e); return t === null || (t >= f.debutMs && t <= f.finMs); });
  const partiel = Boolean(act?.pageSuivanteRestante && !act?.debutAtteint);
  let base;
  if (!l.code) {
    base = resultat(l, "igloohome", "sans-code", SANS_CODE, extra);
  } else {
    const avecPin = evs.filter(e => normCode(e?.pin) && normCode(e.pin) === l.code && !NON_OUVERTURE.test(String(e.activityType || "")));
    const reussis = avecPin.filter(e => !echecIgloo(e)).map(e => ({ e, t: eventMsIgloo(e) })).sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
    if (reussis.length) {
      const p = reussis[0];
      return resultat(l, "igloohome", "ok", `Utilisé le ${heureParis(p.t)} (${libelleType(p.e.activityType).toLowerCase()}).`,
        { ...extra, utiliseLe: Number.isFinite(p.t) ? new Date(p.t).toISOString() : null, typeEvenement: String(p.e.activityType || "") });
    }
    if (avecPin.length) {
      const t = eventMsIgloo(avecPin[0]);
      base = resultat(l, "igloohome", "tentative", `Le code a été tapé (${heureParis(t)}) mais la serrure l'a refusé (${libelleType(avecPin[0].activityType).toLowerCase()}).`,
        { ...extra, typeEvenement: String(avecPin[0].activityType || "") });
    } else if (partiel) {
      base = resultat(l, "igloohome", "a-verifier", "Code non trouvé dans la partie lue de l'historique, mais l'historique n'a pas pu être lu jusqu'au jour d'arrivée.", extra);
    } else {
      base = resultat(l, "igloohome", "alerte", `Aucune utilisation du code sur ${dev.nom || dev.id} pendant le séjour (${evs.length} événement(s) lus).`, extra);
    }
  }
  const r = autresCodesIgloo(l, evs, f, dev.nom || dev.id);
  return avecRapprochement(base, { ...r, nomsLisibles: false, porteLue: !partiel }, l.client);
}

// Appartement -> serrure igloohome, d'après la correspondance de l'Espace admin.
export function inverserCorrespondance(mapping) {
  const out = {};
  for (const [id, m] of Object.entries(mapping || {})) {
    if (!m || !m.cible || m.cible === CIBLE_IGNORER || m.cible === CIBLE_COMMUN) continue;
    out[String(m.cible)] = { id, nom: m.nom || id };
  }
  return out;
}

// ---------- Orchestration ----------

async function parPaquets(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  });
  await Promise.all(workers);
  return out;
}

// lignes : lignesArrivees(...) ; nuki : { serrures, auths, lireJournal } | { erreur } ;
// igloo : { deviceParAppart, lireActivite } | { erreur }. Chaque ligne est vérifiée sur son
// séjour : du jour d'arrivée au jour de départ, sans dépasser maintenant.
export async function verifierNoShow({ lignes, date, nuki, igloo, nowMs = Date.now() }) {
  // Une lecture d'historique igloohome par serrure, partagée entre les lignes.
  const cacheIgloo = new Map();
  const iglooPartage = igloo && !igloo.erreur ? {
    ...igloo,
    lireActivite: (id, from) => {
      const k = `${id}:${from}`;
      if (!cacheIgloo.has(k)) cacheIgloo.set(k, igloo.lireActivite(id, from));
      return cacheIgloo.get(k);
    },
  } : igloo;
  return parPaquets(lignes, 4, async l => {
    const sys = systemeDe(l);
    if (!sys) return resultat(l, null, "erreur", "Logement hors Belleville, Villiers et Lantiez, ou appartement non résolu dans Hostaway.");
    const f = fenetreSejour(l, date, nowMs);
    if (sys === "Nuki") {
      if (!nuki || nuki.erreur) return l.code ? resultat(l, sys, "erreur", `Nuki illisible : ${nuki?.erreur || "non configuré"}`) : resultat(l, sys, "sans-code", SANS_CODE);
      return verifierNuki(l, { ...nuki, ...f });
    }
    if (!iglooPartage || iglooPartage.erreur) return l.code ? resultat(l, sys, "erreur", `igloohome illisible : ${iglooPartage?.erreur || "non configuré"}`) : resultat(l, sys, "sans-code", SANS_CODE);
    return verifierIgloo(l, { ...iglooPartage, ...f });
  });
}

// ---------- Suivi par le réceptionniste (mikhael, 2026-12-05 et 2026-12-08) ----------
//
// Chaque matin, pour les arrivées de la VEILLE dont le code n'a pas été activé (tout statut
// autre que « Code activé »), le réceptionniste en poste déclare : client arrivé (erreur de
// code, autre accès) ou pas arrivé (no show). Une ligne reste « à déclarer » tant que
// personne n'a tranché.
//
// Chaque déclaration est GARDÉE (historique jamais réécrit) avec la personne qui l'a faite :
// prénom tiré de son code personnel (via « perso »), ou, avec l'ancien code commun, prénom
// choisi dans la page (via « commun », simple déclaration). Changer d'avis ajoute une ligne
// à l'historique, sans effacer la précédente.

export const DECISIONS_NS = {
  present: "Client arrivé",
  "no-show": "Pas arrivé (no show)",
};
export const VIA_NS = { perso: "code personnel", commun: "code commun, prénom choisi" };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,30}$/;
const GARDE_JOURS = 120;
const MAX_HISTORIQUE = 3000;

export function cleLigne(date, r) {
  return `${date}:${r.reservationId}:${r.appartementId || "x"}`;
}

export function validerCle(cle) {
  const [d, id, apt, ...reste] = String(cle || "").split(":");
  return !reste.length && DATE_RE.test(d) && ID_RE.test(id || "") && ID_RE.test(apt || "");
}

// suivi : {
//   decisions:  { [cle]: { statut, note, par, via, le } }           déclaration en cours
//   historique: [ { cle, statut | "annule", note, par, via, le,       toutes les déclarations,
//                   client, appartement, residence, arrivee } ]      dans l'ordre
// }
// ligne : la ligne vérifiée (client, appartement…), copiée dans l'historique.
export function appliquerDecisionNS(suivi, { cle, statut, note, par, via, ligne }, nowIso = new Date().toISOString()) {
  if (!validerCle(cle)) throw new Error("Ligne inconnue.");
  if (statut && !DECISIONS_NS[statut]) throw new Error("Décision inconnue.");
  const qui = String(par || "").trim().slice(0, 40);
  if (!qui) throw new Error("Indique qui déclare (prénom).");
  const out = { decisions: { ...((suivi && suivi.decisions) || {}) }, historique: [...((suivi && suivi.historique) || [])] };
  const avant = out.decisions[cle] || null;
  if (!statut && !avant) return out;
  const mode = via === "perso" ? "perso" : "commun";
  const texte = String(note || "").trim().slice(0, 300);
  if (statut) out.decisions[cle] = { statut, note: texte, par: qui, via: mode, le: nowIso };
  else delete out.decisions[cle];
  const l = ligne || {};
  out.historique.push({
    cle, statut: statut || "annule", note: texte, par: qui, via: mode, le: nowIso,
    ...(statut ? {} : { annule: avant.statut }),
    client: String(l.client || "").slice(0, 80), appartement: String(l.appartement || "").slice(0, 60),
    residence: String(l.residence || "").slice(0, 30), arrivee: cle.slice(0, 10),
  });
  // On ne garde que 120 jours d'arrivées (décisions et historique).
  const limite = new Date(Date.parse(nowIso) - GARDE_JOURS * 86400000).toISOString().slice(0, 10);
  for (const k of Object.keys(out.decisions)) if (k.slice(0, 10) < limite) delete out.decisions[k];
  out.historique = out.historique.filter(h => String(h.cle || "").slice(0, 10) >= limite).slice(-MAX_HISTORIQUE);
  return out;
}

// parDate : { [date]: résultat enregistré } ; renvoie les lignes non activées, avec leur
// déclaration en cours et l'historique de leurs déclarations (plus ancienne d'abord).
export function lignesASuivre(parDate, decisions = {}, historique = []) {
  const parCle = new Map();
  for (const h of historique || []) {
    if (!parCle.has(h.cle)) parCle.set(h.cle, []);
    parCle.get(h.cle).push(h);
  }
  const out = [];
  for (const [date, res] of Object.entries(parDate || {})) {
    for (const r of (res && res.resultats) || []) {
      if (r.statut === "ok") continue;
      const cle = cleLigne(date, r);
      out.push({ ...r, date, cle, decision: decisions[cle] || null, historique: parCle.get(cle) || [] });
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || (a.decision ? 1 : 0) - (b.decision ? 1 : 0)
    || String(a.unitNumber).localeCompare(String(b.unitNumber), undefined, { numeric: true }));
}

// Historique de toutes les déclarations, la plus récente d'abord, et le compte par personne.
export function historiqueDeclarations(suivi) {
  const liste = [...((suivi && suivi.historique) || [])].sort((a, b) => String(b.le).localeCompare(String(a.le)));
  const parPersonne = new Map();
  for (const h of liste) {
    const p = parPersonne.get(h.par) || { par: h.par, total: 0, present: 0, "no-show": 0, annule: 0, codePerso: false, dernier: h.le };
    p.total++;
    p[h.statut] = (p[h.statut] || 0) + 1;
    if (h.via === "perso") p.codePerso = true;
    parPersonne.set(h.par, p);
  }
  return { historique: liste, personnes: [...parPersonne.values()].sort((a, b) => b.total - a.total || a.par.localeCompare(b.par)) };
}
