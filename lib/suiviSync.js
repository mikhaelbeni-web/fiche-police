// lib/suiviSync.js
// SERVEUR UNIQUEMENT. Partie automatique du suivi des sinistres (pages/api/suivi/sync.js).
//
// 1) Rattrapage : un dossier d'avant le suivi reçoit sa date de prochaine étape (champs
//    AJOUTÉS, rien d'existant n'est modifié), voir rattrapage() dans lib/suivi.js.
// 2) Hostaway, en LECTURE SEULE : pour chaque dossier suivi, retrouve la réservation (lien
//    automatique seulement quand il n'y a aucun doute), puis les nouveaux messages de sa
//    conversation. Les messages du client et les réponses écrites par une personne entrent
//    dans le journal du dossier, marqués « détectés automatiquement ». Si le client a écrit
//    depuis la dernière action notée, le dossier remonte à aujourd'hui.
//
// RÈGLE DU MIX (mikhael, 14/12/2026) : l'automatisme ne clôt jamais, ne repousse jamais une
// date et ne marque rien comme fait. Aucune écriture vers Hostaway.
//
// 3) Gmail (script du matin, scripts/suivi-gmail.mjs, voir synchroniserGmail) : mêmes règles,
//    pour les réponses aux réclamations reçues par mail.
//
// Les dossiers sont lus et écrits avec un compte de service (firestoreRest).
// Rien de ce qui est renvoyé ou journalisé ne contient de nom de client.
import { firestoreRest, nomDocument } from "./adminStore";
import { resolveApartments } from "./apartments";
import * as S from "./suivi";
import { champsFirestore, versFirestore, documentJs } from "./firestoreValeurs";
import { entreesGmail, adresseClient, requeteNouveauxFils } from "./suiviGmail";

export const COLLECTIONS = [
  { coll: "sinistres", kind: "sinistre" },
  { coll: "reclamations_gmail", kind: "gmail" },
];

const HOSTAWAY = "https://api.hostaway.com/v1";
const PAGE_CONVERSATIONS = 100;
const MAX_PAGES_CONVERSATIONS = 3;
const MESSAGES_PAR_CONVERSATION = 50;

class Arret extends Error {}

// Document tel qu'il sera après ce passage (changements compris).
const etat = x => ({ ...x.doc, ...x.patch, id: x.id });

async function lireCollection(coll, fetchImpl) {
  const out = [];
  let jeton = "";
  do {
    const data = await firestoreRest(`/${coll}?pageSize=300${jeton ? `&pageToken=${encodeURIComponent(jeton)}` : ""}`, {}, fetchImpl);
    for (const d of data.documents || []) out.push(documentJs(d));
    jeton = data.nextPageToken || "";
  } while (jeton && out.length < 5000);
  return out;
}

// Dernière activité d'une conversation (message reçu ou envoyé), en ISO.
export function activiteConversation(c) {
  const a = c && c.messageReceivedOn ? S.isoHostaway(c.messageReceivedOn) : "";
  const b = c && c.messageSentOn ? S.isoHostaway(c.messageSentOn) : "";
  return a > b ? a : b;
}

function lieuxReservation(rv) {
  const lid = String(rv.listingMapId ?? rv.listingId ?? "");
  let infos = [];
  try { infos = resolveApartments(rv, lid); } catch { infos = []; }
  return [rv.listingName, ...infos.flatMap(i => [i.residence, i.appartement])].filter(Boolean);
}

function nomClientUtilisable(n) {
  const s = String(n || "").trim();
  return s.length >= 3 && !/inconnu/i.test(s);
}

// Réservation déjà connue : lien fait (à la main ou automatiquement), ou sinistre créé depuis
// la recherche Hostaway (son champ « reservation » est alors l'identifiant Hostaway).
export function reservationConnue(doc, kind) {
  if (doc.hostaway && doc.hostaway.reservationId) return String(doc.hostaway.reservationId);
  if (kind === "sinistre" && doc.clientMode === "hostaway" && /^\d{5,}$/.test(String(doc.reservation || "").trim())) {
    return String(doc.reservation).trim();
  }
  return "";
}

// Instant à partir duquel on lit la conversation la première fois : la veille du début du dossier.
function premierDepuis(doc, kind, today) {
  const debut = S.debutDossier(doc, kind) || S.ajouterJours(today, -6);
  return `${S.ajouterJours(debut, -1)}T00:00:00.000Z`;
}

// Un message du client postérieur à cet instant fait remonter le dossier : dernière action notée
// à la main, ou création / détection du dossier, ou ancienne date « traitée ».
export function seuilAlerte(doc) {
  const c = [S.derniereEntreeHumaine(doc), doc.createdAt, doc.detectedAt, doc.traiteLe]
    .map(v => (v ? String(v) : ""))
    .filter(v => /^\d{4}-\d{2}-\d{2}/.test(v))
    .map(v => (v.length === 10 ? `${v}T00:00:00.000Z` : v));
  return c.reduce((m, v) => (v > m ? v : m), "");
}

function client(token, fetchImpl, budget, res) {
  return async function get(chemin) {
    if (res.appelsHostaway >= budget.maxAppels || Date.now() > budget.fin) { res.incomplet = true; throw new Arret(); }
    res.appelsHostaway += 1;
    let r;
    try {
      r = await fetchImpl(HOSTAWAY + chemin, {
        headers: { Authorization: "Bearer " + token, "Cache-control": "no-cache" },
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new Error("Hostaway injoignable.");
    }
    if (r.status === 429) { res.incomplet = true; res.erreurs.push("Hostaway : trop de requêtes, suite au prochain passage."); throw new Arret(); }
    if (!r.ok) throw new Error(`Hostaway a refusé (HTTP ${r.status}).`);
    const d = await r.json().catch(() => ({}));
    return Array.isArray(d.result) ? d.result : [];
  };
}

async function passeHostaway(suivis, { get, today, maintenant, essais, nouveauxEssais, res }) {
  // a) Lien dossier → réservation.
  for (const x of suivis) {
    x.rid = reservationConnue(x.doc, x.kind);
    // « Pas de réservation » choisi à la main : on ne cherche plus.
    if (x.rid || (x.doc.hostaway && x.doc.hostaway.aucun) || !nomClientUtilisable(x.doc.client)) continue;
    const cle = `${x.coll}/${x.id}`;
    if (essais[cle] === today) { nouveauxEssais[cle] = today; continue; } // une recherche par jour
    nouveauxEssais[cle] = today;
    let candidats;
    try {
      candidats = await get(`/reservations?match=${encodeURIComponent(String(x.doc.client).trim())}&limit=20`);
    } catch (e) {
      if (e instanceof Arret) throw e;
      res.erreurs.push(e.message);
      continue;
    }
    const choix = S.choisirReservation(candidats.map(rv => ({ ...rv, _lieux: lieuxReservation(rv) })), {
      numero: x.doc.reservation,
      dateRecu: S.debutDossier(x.doc, x.kind),
      logement: [x.doc.logement, x.doc.residence, x.doc.appartement].filter(Boolean).join(" "),
    });
    if (!choix) continue;
    x.rid = String(choix.id);
    x.patch.hostaway = {
      ...(x.doc.hostaway || {}),
      reservationId: x.rid,
      canal: S.canalHostaway(choix.channelName),
      lienPar: "auto",
      lieLe: maintenant.toISOString(),
    };
    res.lies += 1;
  }

  const lies = suivis.filter(x => x.rid);
  if (!lies.length) return;

  // b) Conversations récentes (triées par dernière activité, la plus récente d'abord).
  for (const x of lies) x.depuis = (x.doc.hostaway && x.doc.hostaway.vuJusquA) || premierDepuis(x.doc, x.kind, today);
  const plusAncien = lies.reduce((m, x) => (x.depuis < m ? x.depuis : m), lies[0].depuis);
  const conversations = new Map();
  let couvertDepuis = ""; // "" = toutes les conversations ont été vues
  for (let page = 0; page < MAX_PAGES_CONVERSATIONS; page++) {
    const liste = await get(`/conversations?limit=${PAGE_CONVERSATIONS}&offset=${page * PAGE_CONVERSATIONS}`);
    for (const c of liste) {
      const rid = c.reservationId == null ? "" : String(c.reservationId);
      if (rid && !conversations.has(rid)) conversations.set(rid, c);
    }
    if (liste.length < PAGE_CONVERSATIONS) { couvertDepuis = ""; break; }
    couvertDepuis = activiteConversation(liste[liste.length - 1]);
    if (couvertDepuis && couvertDepuis <= plusAncien) break;
  }

  // c) Nouveaux messages de chaque dossier lié.
  for (const x of lies) {
    try {
      let conv = conversations.get(x.rid);
      if (!conv && couvertDepuis && x.depuis < couvertDepuis) {
        conv = (await get(`/conversations?reservationId=${encodeURIComponent(x.rid)}&limit=1`))[0];
      }
      if (!conv || !conv.id) continue;
      if (activiteConversation(conv) <= x.depuis) continue;
      const messages = await get(`/conversations/${encodeURIComponent(conv.id)}/messages?limit=${MESSAGES_PAR_CONVERSATION}`);
      const base = x.patch.hostaway || x.doc.hostaway || {};
      // Première lecture : l'historique entre dans le journal, mais seul un message des deux
      // derniers jours peut faire remonter le dossier.
      let alerte = seuilAlerte(x.doc);
      if (!(x.doc.hostaway && x.doc.hostaway.vuJusquA)) {
        const recent = new Date(maintenant.getTime() - 2 * 86400000).toISOString();
        if (recent > alerte) alerte = recent;
      }
      const r = S.entreesHostaway(messages, {
        depuis: x.depuis,
        alerteApres: alerte,
        channelName: base.canal || x.doc.plateforme || x.doc.canal || "",
      });
      const deja = new Set((Array.isArray(x.doc.journal) ? x.doc.journal : []).map(e => e && e.id));
      const nouvelles = r.entrees.filter(e => !deja.has(e.id));
      x.entrees.push(...nouvelles);
      res.entrees += nouvelles.length;
      x.patch.hostaway = { ...base, reservationId: x.rid, conversationId: conv.id, vuJusquA: r.vuJusquA > x.depuis ? r.vuJusquA : x.depuis };
      if (r.nouveauClient && nouvelles.some(e => e.sens === "client")) {
        Object.assign(x.patch, S.remonter({ ...x.doc, ...x.patch }, today));
        res.remontes += 1;
      }
    } catch (e) {
      if (e instanceof Arret) throw e;
      res.erreurs.push(e.message);
    }
  }
}

// Passage complet. token : jeton Hostaway (vide = rattrapage seulement).
// essais : { "<collection>/<id>": "AAAA-MM-JJ" } des recherches de réservation déjà faites.
export async function synchroniserSuivi({
  token = "", fetchImpl = fetch, maintenant = new Date(), essais = {}, maxAppels = 60, budgetMs = 40000,
} = {}) {
  const today = S.aujourdhui(maintenant);
  const res = { rattrapes: 0, regroupes: 0, lies: 0, entrees: 0, remontes: 0, appelsHostaway: 0, ecrits: 0, incomplet: false, erreurs: [] };
  const nouveauxEssais = {};

  const dossiers = await lireDossiers(fetchImpl);
  rattraper(dossiers, today, res);
  regrouper(dossiers, today, res, maintenant);

  if (token) {
    // Une réclamation rattachée est suivie par son dossier principal (même client, même séjour).
    const suivis = dossiers
      .filter(x => !etat(x).rattacheA && S.estSuivi(etat(x), x.kind, today))
      .sort((a, b) => (Boolean(a.doc.clos) - Boolean(b.doc.clos))
        || S.debutDossier(b.doc, b.kind).localeCompare(S.debutDossier(a.doc, a.kind)));
    const get = client(token, fetchImpl, { maxAppels, fin: Date.now() + budgetMs }, res);
    try {
      await passeHostaway(suivis, { get, today, maintenant, essais, nouveauxEssais, res });
    } catch (e) {
      if (!(e instanceof Arret)) res.erreurs.push(e.message);
    }
  }

  await ecrireDossiers(dossiers, fetchImpl, res);
  res.erreurs = [...new Set(res.erreurs)].slice(0, 10);
  return { ...res, essais: nouveauxEssais };
}

// ---------- Lecture, rattrapage, écriture (communs à Hostaway et Gmail) ----------

export async function lireDossiers(fetchImpl = fetch, collections = COLLECTIONS) {
  const dossiers = [];
  for (const { coll, kind } of collections) {
    for (const d of await lireCollection(coll, fetchImpl)) {
      dossiers.push({ coll, kind, id: d.id, doc: d.data, patch: {}, entrees: [] });
    }
  }
  return dossiers;
}

function rattraper(dossiers, today, res) {
  for (const x of dossiers) {
    const p = S.rattrapage(x.doc, x.kind, today);
    if (p) { Object.assign(x.patch, p); res.rattrapes += 1; }
  }
}

// Réclamations d'un même client : rattachées au dossier principal (voir rattachementsAFaire dans
// lib/suivi.js). La rattachée garde son contenu ; sa date de suivi part (gardée dans
// suiviLeAvant pour « Séparer »), le principal reçoit une entrée « détectée automatiquement ».
// Si la rattachée attendait une réponse, le principal remonte à aujourd'hui (RÈGLE DU MIX :
// rien n'est clos ni repoussé) ; sinon il prend sa date si elle est plus proche.
// Une rattachée dont le principal a disparu ou n'est « pas une réclamation » est d'abord
// remise dans le suivi avec sa date d'avant (elle peut ensuite être regroupée autrement).
export function regrouper(dossiers, today, res, maintenant = new Date()) {
  const gm = dossiers.filter(x => x.kind === "gmail");
  const orph = new Set(S.orphelines(gm.map(etat)).map(d => d.id));
  for (const x of gm) {
    if (!orph.has(x.id)) continue;
    const d = etat(x);
    x.patch.rattacheA = null;
    if (!d.suiviLe) x.patch.suiviLe = d.suiviLeAvant || today;
    res.detaches = (res.detaches || 0) + 1;
  }
  const items = gm.map(x => ({ x, kind: "gmail", doc: etat(x) }));
  const liens = S.rattachementsAFaire(items, today);
  const tailles = new Map();
  for (const { principal, membre } of liens) {
    const p = principal.x;
    const m = membre.x;
    const md = membre.doc;
    const urgent = S.attendUneReponse(md, today);
    m.patch.rattacheA = p.id;
    m.patch.rattacheLe = maintenant.toISOString();
    if (md.suiviLe) m.patch.suiviLeAvant = md.suiviLe;
    m.patch.suiviLe = null;
    if (md.nouveauMessage) m.patch.nouveauMessage = false;
    p.entrees.push(S.entreeRegroupement(md, { urgent, maintenant }));
    const pd = etat(p);
    const le = pd.suiviLe || "";
    // Principal lui-même encore sans réponse : il est déjà en tête de liste, il garde la date la
    // plus ancienne sans passer en « nouveau message ».
    if (urgent && S.groupeDossier(pd, "gmail", today) !== "nouveau") Object.assign(p.patch, S.remonter(pd, today));
    else if (md.suiviLe && (!le || md.suiviLe < le)) p.patch.suiviLe = md.suiviLe;
    tailles.set(p.id, (tailles.get(p.id) || 1) + 1);
    res.regroupes = (res.regroupes || 0) + 1;
  }
  // Taille des regroupements faits ce passage (aucun nom) : contrôle de l'essai à blanc.
  if (tailles.size) res.groupes = [...tailles.values()].sort((a, b) => b - a);
}

// Dossier qui porte le suivi d'une réclamation : son principal si elle est rattachée.
function porteur(x, parId) {
  const p = etat(x).rattacheA;
  const y = p ? parId.get(p) : null;
  return y && y !== x ? y : x;
}

// Champs AJOUTÉS ou remplacés un par un (updateMask), entrées ajoutées au journal sans doublon
// (appendMissingElements), et seulement sur un document qui existe encore.
async function ecrireDossiers(dossiers, fetchImpl, res) {
  const ecritures = [];
  for (const x of dossiers) {
    const champs = Object.keys(x.patch);
    if (!champs.length && !x.entrees.length) continue;
    const w = {
      update: { name: nomDocument(`${x.coll}/${x.id}`), fields: champsFirestore(x.patch) },
      updateMask: { fieldPaths: champs },
      currentDocument: { exists: true },
    };
    if (x.entrees.length) {
      w.updateTransforms = [{ fieldPath: "journal", appendMissingElements: { values: x.entrees.map(versFirestore) } }];
    }
    ecritures.push(w);
  }
  for (let i = 0; i < ecritures.length; i += 100) {
    const lot = ecritures.slice(i, i + 100);
    const r = await firestoreRest(":batchWrite", { method: "POST", body: { writes: lot } }, fetchImpl);
    const statuts = Array.isArray(r && r.status) ? r.status : [];
    lot.forEach((_, j) => {
      const st = statuts[j];
      if (st && st.code) res.erreurs.push(`Écriture refusée (code ${st.code}).`);
      else res.ecrits += 1;
    });
  }
}

// ---------- Gmail (script du matin) ----------

// gmail : { fil(threadId) -> messages (format=full), chercher(q) -> [threadId] } ; chaque appel
// compte dans le budget. nous : adresses de l'hôtel (minuscules).
// Réclamations suivies seulement (ouvertes, ou closes depuis moins de 30 jours).
// ecrire = false : essai à blanc, rien n'est écrit (aEcrire = nombre de dossiers qui changeraient).
export async function synchroniserGmail({ gmail, nous = new Set(), fetchImpl = fetch, maintenant = new Date(), maxAppels = 150, ecrire = true } = {}) {
  const today = S.aujourdhui(maintenant);
  const res = { rattrapes: 0, regroupes: 0, suivis: 0, entrees: 0, remontes: 0, appelsGmail: 0, ecrits: 0, incomplet: false, erreurs: [] };
  const dossiers = await lireDossiers(fetchImpl);
  rattraper(dossiers, today, res);
  regrouper(dossiers, today, res, maintenant);
  // Le fil d'une réclamation rattachée est toujours lu, mais ce qu'on y trouve va au dossier principal.
  const parId = new Map(dossiers.filter(x => x.kind === "gmail").map(x => [x.id, x]));

  const appel = async f => {
    if (res.appelsGmail >= maxAppels) { res.incomplet = true; throw new Arret(); }
    res.appelsGmail += 1;
    return f();
  };
  const suivis = dossiers
    .filter(x => x.kind === "gmail" && x.doc.threadId && S.estSuivi(etat(porteur(x, parId)), x.kind, today))
    .sort((a, b) => (Boolean(a.doc.clos) - Boolean(b.doc.clos)) || S.debutDossier(b.doc, b.kind).localeCompare(S.debutDossier(a.doc, a.kind)));
  res.suivis = suivis.length;

  try {
    for (const x of suivis) {
      try {
        const g = x.doc.gmail || {};
        const fil = (await appel(() => gmail.fil(String(x.doc.threadId)))) || [];
        const tries = [...fil].sort((a, b) => Number(a.internalDate) - Number(b.internalDate));
        // Première lecture : le mail de la réclamation elle-même est déjà au début du dossier.
        const premier = tries.length ? new Date(Number(tries[0].internalDate)).toISOString() : "";
        const depuis = g.vuJusquA || premier || `${S.ajouterJours(S.debutDossier(x.doc, x.kind) || today, -1)}T00:00:00.000Z`;
        const client = g.adresseClient || adresseClient(tries, nous);
        let messages = tries;
        const q = requeteNouveauxFils(client, depuis);
        if (q) {
          const autres = ((await appel(() => gmail.chercher(q))) || []).filter(id => id && id !== String(x.doc.threadId)).slice(0, 3);
          for (const id of autres) messages = messages.concat((await appel(() => gmail.fil(id))) || []);
        }
        const cible = porteur(x, parId);
        let alerte = seuilAlerte(cible.doc);
        if (!g.vuJusquA) {
          const recent = new Date(maintenant.getTime() - 2 * 86400000).toISOString();
          if (recent > alerte) alerte = recent;
        }
        const r = entreesGmail(messages, { depuis, alerteApres: alerte, nous });
        const deja = new Set([...(Array.isArray(cible.doc.journal) ? cible.doc.journal : []), ...cible.entrees].map(e => e && e.id));
        const nouvelles = r.entrees.filter(e => !deja.has(e.id));
        cible.entrees.push(...nouvelles);
        res.entrees += nouvelles.length;
        const vu = r.vuJusquA > depuis ? r.vuJusquA : depuis;
        if (vu !== g.vuJusquA || (client && client !== g.adresseClient)) {
          x.patch.gmail = { ...g, vuJusquA: vu, ...(client ? { adresseClient: client } : {}) };
        }
        if (r.nouveauClient && nouvelles.some(e => e.sens === "client")) {
          Object.assign(cible.patch, S.remonter(etat(cible), today));
          res.remontes += 1;
        }
      } catch (e) {
        if (e instanceof Arret) throw e;
        res.erreurs.push(e.message);
      }
    }
  } catch (e) {
    if (!(e instanceof Arret)) res.erreurs.push(e.message);
  }

  if (ecrire) await ecrireDossiers(dossiers, fetchImpl, res);
  else res.aEcrire = dossiers.filter(x => Object.keys(x.patch).length || x.entrees.length).length;
  res.erreurs = [...new Set(res.erreurs)].slice(0, 10);
  return res;
}
