// lib/pointReception.js
// SERVEUR UNIQUEMENT. « Point réception » pour les points vocaux quotidiens de mikhael
// (projet « AGENT IA PERSO ET PRO », consigne du 15/12/2026) : clients mécontents, sinistres
// nouveaux, et messages clients auxquels la réception n'a pas encore répondu.
//
// Utilisé par Claude via GET /api/point-reception, avec la même clé partagée que
// /api/disponibilites (DISPO_CLE, en-tête Authorization: Bearer …). Sans la bonne clé : 404.
// LECTURE SEULE stricte : seuls des GET partent vers Hostaway et Firestore. Rien n'est écrit.
// Aucun nom de client ne sort ; les extraits de messages passent par masquerChiffres (codes,
// téléphones, numéros masqués).
//
// Deux parties :
//   1) dossiers : sinistres et réclamations Gmail du Hotel Desk dont le début est >= depuis ;
//   2) hostaway : conversations où un client a écrit aujourd'hui (Paris). Pour chacune, on dit
//      si la réception a répondu après le dernier message du client (réponse écrite par une
//      personne : les messages automatiques ne comptent pas).
import { firestoreRest } from "./adminStore";
import { getAccessToken } from "./hostaway";
import { resolveApartments } from "./apartments";
import * as S from "./suivi";
import { documentJs } from "./firestoreValeurs";

const HOSTAWAY = "https://api.hostaway.com/v1";
export const PAGE_CONVERSATIONS = 100;
export const PAGES_MAX = 3;
export const CONVERSATIONS_MAX = 30;
export const MESSAGES_PAR_CONVERSATION = 20;
export const JOURS_MAX = 60;

const COLLECTIONS = [
  { coll: "sinistres", kind: "sinistre" },
  { coll: "reclamations_gmail", kind: "gmail" },
];

// Début du jour de Paris (instant ISO UTC) pour un jour AAAA-MM-JJ.
export function debutJourParis(jour) {
  // Paris = UTC+1 ou UTC+2 : on prend l'heure locale de minuit en testant les deux décalages.
  for (const h of [-1, -2]) {
    const iso = new Date(Date.parse(jour + "T00:00:00Z") + h * 3600000).toISOString();
    if (S.jourDe(iso) === jour && S.jourDe(new Date(Date.parse(iso) - 1000).toISOString()) !== jour) return iso;
  }
  return jour + "T00:00:00.000Z";
}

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

function texteCourt(t, max = 220) {
  return S.extrait(S.masquerChiffres(t || ""), max);
}

// Un dossier → ligne sans nom de client.
export function ligneDossier(doc, kind, today) {
  const etape = S.etapeAffichee(doc);
  return {
    type: kind === "gmail" ? "reclamation_mail" : "sinistre",
    debut: S.debutDossier(doc, kind),
    logement: [doc.residence, doc.appartement].filter(Boolean).join(" ") || doc.logement || "",
    plateforme: doc.plateforme || doc.canal || "",
    categorie: doc.type || "",
    probleme: texteCourt(doc.probleme || doc.motif || doc.description || ""),
    clos: S.estClos(doc, kind, today),
    nouveauMessageClient: Boolean(doc.nouveauMessage),
    reponduAuClient: S.aReponduAuClient(doc),
    etape: etape ? etape.quoi || "" : "",
    attente: etape ? etape.attente || "" : "",
    suiviLe: doc.suiviLe || "",
  };
}

export async function dossiers({ depuis, today, fetchImpl = fetch }) {
  const out = [];
  for (const { coll, kind } of COLLECTIONS) {
    const docs = await lireCollection(coll, fetchImpl);
    for (const doc of docs) {
      if (doc.ignoree) continue;
      const debut = S.debutDossier(doc, kind);
      if (!debut || debut < depuis) continue;
      out.push(ligneDossier(doc, kind, today));
    }
  }
  return out.sort((a, b) => (a.debut < b.debut ? 1 : a.debut > b.debut ? -1 : 0));
}

function reservationDe(c) {
  return c.Reservation || c.reservation || null;
}

function logementConversation(c) {
  const rv = reservationDe(c);
  if (rv) {
    const lid = String(rv.listingMapId ?? rv.listingId ?? "");
    let infos = [];
    try { infos = resolveApartments(rv, lid); } catch { infos = []; }
    const noms = infos.map(i => [i.residence, i.appartement].filter(Boolean).join(" ")).filter(Boolean);
    if (noms.length) return noms.join(", ");
    if (rv.listingName) return String(rv.listingName);
  }
  return c.listingName ? String(c.listingName) : "";
}

// Analyse les messages d'une conversation à partir de debut (ISO).
//   Rend { messagesClient: [extraits du jour], dernierClient, derniereReponse, enAttente }.
export function analyserMessages(messages = [], debut) {
  let dernierClient = "";
  let derniereReponse = "";
  const client = [];
  for (const m of messages) {
    if (!m || !m.date) continue;
    const le = S.isoHostaway(m.date);
    if (!le) continue;
    const entrant = Number(m.isIncoming) === 1;
    const humain = m.userId != null && !m.communicationEvent;
    if (entrant) {
      if (le > dernierClient) dernierClient = le;
      if (le >= debut) {
        const t = texteCourt(m.body || "");
        if (t) client.push({ le, texte: t });
      }
    } else if (humain && le > derniereReponse) {
      derniereReponse = le;
    }
  }
  client.sort((a, b) => (a.le < b.le ? -1 : 1));
  return {
    messagesClient: client.slice(-3),
    dernierClient,
    derniereReponse,
    enAttente: Boolean(dernierClient) && dernierClient >= debut && !(derniereReponse > dernierClient),
  };
}

function hostawayClient(token, fetchImpl, compteur) {
  return async function get(chemin) {
    compteur.appels += 1;
    const r = await fetchImpl(HOSTAWAY + chemin, {
      method: "GET",
      headers: { Authorization: "Bearer " + token, "Cache-control": "no-cache" },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) {
      const e = new Error(`Hostaway a refusé (HTTP ${r.status}).`);
      e.status = r.status === 429 ? 429 : 502;
      throw e;
    }
    const d = await r.json().catch(() => ({}));
    return Array.isArray(d.result) ? d.result : [];
  };
}

export async function conversationsDuJour({ today, maintenant, fetchImpl = fetch }) {
  const compteur = { appels: 0 };
  const token = await getAccessToken(process.env.HOSTAWAY_ACCOUNT_ID, process.env.HOSTAWAY_API_KEY);
  const get = hostawayClient(token, fetchImpl, compteur);
  const debut = debutJourParis(today);

  const vues = [];
  for (let page = 0; page < PAGES_MAX; page++) {
    const liste = await get(`/conversations?limit=${PAGE_CONVERSATIONS}&offset=${page * PAGE_CONVERSATIONS}&includeResources=1`);
    let fini = liste.length < PAGE_CONVERSATIONS;
    for (const c of liste) {
      const recu = c.messageReceivedOn ? S.isoHostaway(c.messageReceivedOn) : "";
      const envoye = c.messageSentOn ? S.isoHostaway(c.messageSentOn) : "";
      const activite = recu > envoye ? recu : envoye;
      if (activite && activite < debut) { fini = true; continue; }
      if (recu && recu >= debut) vues.push(c);
    }
    if (fini) break;
  }

  const out = [];
  let incomplet = vues.length > CONVERSATIONS_MAX;
  for (const c of vues.slice(0, CONVERSATIONS_MAX)) {
    let messages;
    try {
      messages = await get(`/conversations/${encodeURIComponent(c.id)}/messages?limit=${MESSAGES_PAR_CONVERSATION}`);
    } catch (e) {
      if (e.status === 429) { incomplet = true; break; }
      throw e;
    }
    const a = analyserMessages(messages, debut);
    if (!a.messagesClient.length) continue;
    const rv = reservationDe(c) || {};
    out.push({
      logement: logementConversation(c),
      canal: S.canalHostaway(rv.channelName || c.channelName || ""),
      arrivee: rv.arrivalDate || "",
      depart: rv.departureDate || "",
      enAttente: a.enAttente,
      attenteMinutes: a.enAttente ? Math.max(0, Math.round((maintenant.getTime() - Date.parse(a.dernierClient)) / 60000)) : 0,
      dernierMessageClient: a.dernierClient,
      derniereReponseReception: a.derniereReponse,
      messagesClient: a.messagesClient,
    });
  }
  out.sort((x, y) => (x.enAttente !== y.enAttente ? (x.enAttente ? -1 : 1) : y.attenteMinutes - x.attenteMinutes));
  return { conversations: out, appelsHostaway: compteur.appels, incomplet };
}

export async function pointReception({ depuis, fetchImpl = fetch, maintenant = new Date() } = {}) {
  const today = S.aujourdhui(maintenant);
  let d = depuis || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) { const e = new Error("depuis invalide (AAAA-MM-JJ)."); e.status = 400; throw e; }
  if (d > today) d = today;
  if (S.ecartJours(d, today) > JOURS_MAX) d = S.ajouterJours(today, -JOURS_MAX);
  const erreurs = [];
  let dos = [];
  try { dos = await dossiers({ depuis: d, today, fetchImpl }); } catch (e) { erreurs.push("Dossiers Hotel Desk illisibles : " + e.message); }
  let h = { conversations: [], appelsHostaway: 0, incomplet: false };
  try { h = await conversationsDuJour({ today, maintenant, fetchImpl }); } catch (e) { erreurs.push("Messages Hostaway illisibles : " + e.message); }
  return {
    aujourdhui: today,
    depuis: d,
    genereLe: maintenant.toISOString(),
    dossiers: dos,
    conversationsDuJour: h.conversations,
    enAttenteReception: h.conversations.filter(c => c.enAttente).length,
    appelsHostaway: h.appelsHostaway,
    incomplet: h.incomplet,
    erreurs,
  };
}
