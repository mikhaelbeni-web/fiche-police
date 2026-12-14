// lib/suivi.js
// Suivi des sinistres et réclamations jusqu'à la clôture. Règles communes au navigateur
// (pages/sinistres.js, components/suivi/*) et au serveur (lib/suiviSync.js).
//
// Un dossier = un document de « sinistres » (saisi à la main) ou de « reclamations_gmail »
// (repéré chaque matin dans Gmail). Champs du suivi, AJOUTÉS sans rien renommer ni supprimer :
//   suiviLe         "AAAA-MM-JJ" : date de la prochaine étape. Absent quand le dossier est clos,
//                   sauf si un nouveau message du client est arrivé depuis. Sert au tri, à la
//                   pastille du menu et à la ligne de la Check-list (requête suiviLe <= aujourd'hui).
//   etape           { quoi, attente: nous | client | plateforme | prestataire }
//   journal         [{ id, le (ISO), par, canal, sens: client | nous | interne, type, texte,
//                      auto (true = détecté automatiquement), source (hostaway | gmail) }]
//   clos            { le, par, issue, verifs: { probleme, argent, plateforme }, comment }
//                   absent = dossier ouvert
//   nouveauMessage  true quand l'automatisme a vu un message du client que personne n'a encore traité
//   aConfirmer      true pour une ancienne réclamation « traitée » à confirmer une seule fois
//   hostaway        { reservationId, conversationId, lienPar, lieLe, vuJusquA }
//
// RÈGLE DU MIX (mikhael, 14/12/2026) : Hostaway ne voit pas tous les messages Booking et rien ne
// voit le téléphone ; l'entrée manuelle reste la référence. L'automatisme ajoute seulement des
// entrées « détectées automatiquement » et peut seulement avancer suiviLe à aujourd'hui : il ne
// clôt jamais, ne repousse jamais une date et ne marque rien comme fait.

export const ATTENTES = [
  { value: "nous", label: "Nous" },
  { value: "client", label: "Le client" },
  { value: "plateforme", label: "La plateforme" },
  { value: "prestataire", label: "Un prestataire" },
];
export const ATTENTE_TEXTE = {
  nous: "en attente de nous",
  client: "en attente du client",
  plateforme: "en attente de la plateforme",
  prestataire: "en attente d'un prestataire",
};

export const CANAUX = [
  { value: "mail", label: "Mail" },
  { value: "booking", label: "Booking" },
  { value: "airbnb", label: "Airbnb" },
  { value: "expedia", label: "Expedia" },
  { value: "telephone", label: "Téléphone" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "sur_place", label: "Sur place" },
  { value: "interne", label: "Interne" },
];
export const CANAL_LABEL = Object.fromEntries(CANAUX.map(c => [c.value, c.label]));

// Ce qui s'est passé : chaque type propose le sens de l'échange et qui on attend ensuite.
export const TYPES_ECHANGE = [
  { value: "reponse", label: "J'ai répondu au client", sens: "nous", attente: "client" },
  { value: "client", label: "Le client a répondu", sens: "client", attente: "nous" },
  { value: "action", label: "Action faite chez nous", sens: "interne", attente: "nous" },
  { value: "relance", label: "Relance envoyée", sens: "nous", attente: "client" },
];

export const ISSUES = [
  { value: "resolu", label: "Résolu, client satisfait" },
  { value: "sans_reponse", label: "Résolu, client sans réponse" },
  { value: "refuse", label: "Refusé, client informé" },
  { value: "sans_suite", label: "Sans suite" },
];
export const ISSUE_LABEL = Object.fromEntries(ISSUES.map(i => [i.value, i.label]));

export const VERIFS = [
  { key: "probleme", label: "Problème réglé sur place", hint: "constaté, pas seulement promis" },
  { key: "argent", label: "Remboursement ou geste versé" },
  { key: "plateforme", label: "Dossier fermé sur la plateforme" },
];
export const VERIF_VALEURS = [
  { value: "fait", label: "Fait" },
  { value: "sans_objet", label: "Sans objet" },
  { value: "pas_encore", label: "Pas encore" },
];

// Étapes posées par le rattrapage, à remplacer par une vraie étape dès qu'on agit.
export const ETAPE_PREMIERE_REPONSE = "Première réponse au client";
export const ETAPE_A_FIXER = "Fixer la prochaine étape";
export const ETAPES_GENERIQUES = new Set([ETAPE_PREMIERE_REPONSE, ETAPE_A_FIXER]);

export const ETAPES_SUGGEREES = [
  "Relancer le client si pas de réponse",
  "Vérifier que la réparation tient",
  "Vérifier que le remboursement est versé",
  "Rappeler le client",
];

// Après ce nombre de relances sans réponse, l'appli propose de clore « sans réponse du client ».
export const MAX_RELANCES = 2;
// Une réclamation « traitée » (ancien modèle) depuis moins de ce nombre de jours est à confirmer.
export const JOURS_A_CONFIRMER = 30;

export const GROUPES = [
  { value: "message", label: "Nouveaux messages des clients" },
  { value: "nouveau", label: "Nouveaux, pas encore répondu" },
  { value: "retard", label: "En retard" },
  { value: "aujourdhui", label: "Aujourd'hui" },
  { value: "confirmer", label: "À confirmer : c'est réglé ?" },
  { value: "plus_tard", label: "Plus tard" },
];
// Groupes comptés dans « à faire aujourd'hui » (tout sauf « plus tard » et « clos »).
export const GROUPES_A_FAIRE = new Set(["message", "nouveau", "retard", "aujourdhui", "confirmer"]);

// ---------- Dates (toujours à l'heure de Paris : le serveur Vercel tourne en UTC) ----------

export function aujourdhui(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function utc(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return Date.UTC(y, (m || 1) - 1, d || 1);
}

export function ajouterJours(iso, n) {
  return new Date(utc(iso) + n * 86400000).toISOString().slice(0, 10);
}

// Nombre de jours de a à b (b - a), dates AAAA-MM-JJ.
export function ecartJours(a, b) {
  return Math.round((utc(b) - utc(a)) / 86400000);
}

// Jour de Paris d'un instant ISO (« 2026-12-14T23:30:00Z » → « 2026-12-15 »).
export function jourDe(isoInstant) {
  if (!isoInstant) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoInstant)) return isoInstant;
  const d = new Date(isoInstant);
  return isNaN(d) ? String(isoInstant).slice(0, 10) : aujourdhui(d);
}

// « lun. 14/12 »
export function dateCourte(iso) {
  if (!iso) return "";
  const d = new Date(utc(iso));
  if (isNaN(d)) return iso;
  return d.toLocaleDateString("fr-FR", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "UTC" });
}

// « 14/12 à 16:05 » (heure de Paris)
export function dateHeure(isoInstant) {
  if (!isoInstant) return "";
  const d = new Date(isoInstant);
  if (isNaN(d)) return String(isoInstant);
  const j = d.toLocaleDateString("fr-FR", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "Europe/Paris" });
  const h = d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
  return `${j} ${h}`;
}

// Échéance lisible : « aujourd'hui », « demain », « en retard de 3 j », « mer. 16/12 ».
export function quandTexte(suiviLe, today = aujourdhui()) {
  if (!suiviLe) return "";
  const e = ecartJours(today, suiviLe);
  if (e === 0) return "aujourd'hui";
  if (e === 1) return "demain";
  if (e < 0) return `en retard de ${-e} j`;
  return dateCourte(suiviLe);
}

// ---------- État d'un dossier ----------

function journalDe(doc) {
  return Array.isArray(doc && doc.journal) ? doc.journal : [];
}

export function aEntreeHumaine(doc) {
  return journalDe(doc).some(e => !e.auto);
}

// Quelqu'un de chez nous a déjà répondu ou agi : une entrée saisie à la main, ou une réponse
// envoyée depuis Hostaway et notée automatiquement.
export function aReponduAuClient(doc) {
  return journalDe(doc).some(e => !e.auto || e.sens === "nous");
}

// Étape à afficher. Quand une réponse est déjà partie (notée à la main ou détectée dans
// Hostaway ou Gmail), « Première réponse au client » devient « fixer la prochaine étape » :
// affichage seulement, l'automatisme n'écrit jamais d'étape.
export function etapeAffichee(doc) {
  const e = doc && doc.etape;
  if (e && e.quoi === ETAPE_PREMIERE_REPONSE && aReponduAuClient(doc)) {
    return { quoi: "Réponse envoyée : fixer la prochaine étape", attente: "nous" };
  }
  return e || null;
}

// Heure de la dernière entrée saisie à la main (ISO), ou "".
export function derniereEntreeHumaine(doc) {
  return journalDe(doc).filter(e => !e.auto).reduce((m, e) => (String(e.le || "") > m ? String(e.le) : m), "");
}

// Ancienne réclamation « traitée » (avant le suivi) à confirmer une fois : récente, jamais revue.
export function estAConfirmer(doc, kind, today = aujourdhui()) {
  if (!doc || doc.clos) return false;
  if (doc.aConfirmer) return true;
  if (kind !== "gmail" || !doc.traite || doc.ignoree || doc.suiviLe || aEntreeHumaine(doc)) return false;
  const j = jourDe(doc.traiteLe || "");
  return Boolean(j) && ecartJours(j, today) <= JOURS_A_CONFIRMER;
}

export function estClos(doc, kind, today = aujourdhui()) {
  if (!doc) return false;
  if (doc.clos) return true;
  if (doc.suiviLe || estAConfirmer(doc, kind, today)) return false;
  // Ancien modèle, avant le suivi : « traitée » ou « réglé » voulait dire clos.
  if (kind === "gmail") return Boolean(doc.traite);
  return Boolean(doc.problemeRegle);
}

export function groupeDossier(doc, kind, today = aujourdhui()) {
  if (doc && doc.nouveauMessage) return "message";
  if (estClos(doc, kind, today)) return "clos";
  if (kind === "gmail" && !doc.traite && !aReponduAuClient(doc)) return "nouveau";
  if (estAConfirmer(doc, kind, today)) return "confirmer";
  const le = doc.suiviLe || today; // sans date (ancien sinistre non réglé) : à planifier aujourd'hui
  if (le < today) return "retard";
  if (le === today) return "aujourdhui";
  return "plus_tard";
}

// Date qui fixe l'urgence d'un dossier à faire : la prochaine étape, ou la réception pour une
// réclamation sans réponse, ou aujourd'hui pour un ancien dossier sans date.
export function dateEffective(doc, kind, today = aujourdhui()) {
  if (doc.suiviLe) return doc.suiviLe;
  if (kind === "gmail" && !doc.traite && doc.dateRecu && doc.dateRecu < today) return doc.dateRecu;
  return today;
}

// Ordre d'affichage dans un groupe : le plus urgent d'abord.
export function comparerDossiers(groupe, today = aujourdhui()) {
  const cle = ({ doc, kind }) => {
    if (groupe === "message") return derniereAuto(doc);
    if (groupe === "confirmer") return String(doc.traiteLe || doc.dateRecu || "");
    if (groupe === "clos") return String((doc.clos && doc.clos.le) || doc.traiteLe || debutDossier(doc, kind) || "");
    return dateEffective(doc, kind, today) + "|" + debutDossier(doc, kind);
  };
  const desc = groupe === "message" || groupe === "clos";
  return (a, b) => (desc ? cle(b).localeCompare(cle(a)) : cle(a).localeCompare(cle(b)));
}

function derniereAuto(doc) {
  return journalDe(doc).filter(e => e.auto).reduce((m, e) => (String(e.le || "") > m ? String(e.le) : m), "");
}

// Date de début du dossier (réception de la réclamation ou date du sinistre).
export function debutDossier(doc, kind) {
  return (kind === "gmail" ? doc.dateRecu : doc.date) || jourDe(doc.createdAt || doc.detectedAt || "") || "";
}

// Relances envoyées depuis la dernière réponse du client.
export function relancesSansReponse(journal = []) {
  let n = 0;
  for (const e of trierJournal(journal)) {
    if (e.sens === "client") n = 0;
    else if (e.type === "relance") n += 1;
  }
  return n;
}

export function trierJournal(journal = []) {
  return [...journal].sort((a, b) => String(a.le || "").localeCompare(String(b.le || "")));
}

// Ajoute les entrées absentes (même id) et garde l'ordre chronologique.
export function fusionnerJournal(existant = [], nouvelles = []) {
  const ids = new Set(existant.map(e => e.id));
  return trierJournal([...existant, ...nouvelles.filter(e => e && e.id && !ids.has(e.id))]);
}

export function nouvelleEntree({ type = "action", canal = "interne", texte = "", par = "", maintenant = new Date(), sens } = {}) {
  const t = TYPES_ECHANGE.find(x => x.value === type);
  return {
    id: "m_" + maintenant.getTime().toString(36) + Math.random().toString(36).slice(2, 7),
    le: maintenant.toISOString(),
    par: par || "",
    canal,
    sens: sens || (t ? t.sens : "interne"),
    type,
    texte: String(texte || "").trim(),
  };
}

// ---------- Textes importés automatiquement ----------

// Masque les suites d'au moins 3 chiffres (codes de porte, téléphones, numéros de carte ou de
// réservation), sauf un montant suivi de « € » ou « eur » et une année (19xx, 20xx).
export function masquerChiffres(t) {
  return String(t || "").replace(/\d(?:[\d .-]*\d){2,}/g, (m, off, s) => {
    const apres = s.slice(off + m.length, off + m.length + 5).toLowerCase();
    if (/^\s?(€|eur)/.test(apres)) return m;
    if (/^(19|20)\d\d$/.test(m)) return m;
    return m.replace(/\d/g, "•");
  });
}

export function extrait(t, max = 300) {
  const s = String(t || "").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

// Canal d'un message Hostaway : mail si envoyé par e-mail, sinon la plateforme de la réservation.
export function canalHostaway(channelName = "", communicationType = "") {
  const t = String(communicationType || "").toLowerCase();
  if (t === "email") return "mail";
  if (t === "whatsapp") return "whatsapp";
  if (t === "sms") return "telephone";
  const c = String(channelName || "").toLowerCase();
  if (c.includes("booking")) return "booking";
  if (c.includes("airbnb")) return "airbnb";
  if (c.includes("expedia") || c.includes("hotels")) return "expedia";
  return "mail";
}

// Date Hostaway « 2026-12-14 15:19:14 » (UTC) → ISO.
export function isoHostaway(d) {
  if (!d) return "";
  const s = String(d).trim().replace(" ", "T");
  return /Z$|[+-]\d\d:?\d\d$/.test(s) ? new Date(s).toISOString() : new Date(s + "Z").toISOString();
}

export function sansAccents(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

// Choix de LA réservation Hostaway d'une réclamation, parmi les réservations au nom du client.
// Lien automatique seulement quand il n'y a aucun doute ; sinon null (lien à faire à la main).
// candidats : réservations Hostaway, éventuellement avec _lieux (noms de résidence / logement).
export function choisirReservation(candidats = [], { numero = "", dateRecu = "", logement = "" } = {}) {
  const num = String(numero || "").replace(/\s/g, "").toLowerCase();
  if (num) {
    const exact = candidats.filter(r => [r.channelReservationId, r.confirmationCode, r.hostawayReservationId, r.id]
      .some(v => v != null && v !== "" && String(v).replace(/\s/g, "").toLowerCase() === num));
    if (exact.length === 1) return exact[0];
  }
  if (!dateRecu) return null;
  const proches = candidats.filter(r => {
    const a = String(r.arrivalDate || r.checkInDate || "").slice(0, 10);
    const d = String(r.departureDate || r.checkOutDate || "").slice(0, 10);
    return a && d && ajouterJours(a, -7) <= dateRecu && dateRecu <= ajouterJours(d, 45);
  });
  if (proches.length === 1) return proches[0];
  if (proches.length > 1 && logement) {
    const l = sansAccents(logement);
    const memeLieu = proches.filter(r => (r._lieux || []).some(x => x && l.includes(sansAccents(x))));
    if (memeLieu.length === 1) return memeLieu[0];
  }
  return null;
}

// ---------- Rattrapage des dossiers d'avant le suivi (serveur) ----------

// Champs à AJOUTER à un dossier pour qu'il entre dans le suivi (rien d'existant n'est modifié),
// ou null. Nouvelle réclamation : due le jour de sa réception. Ancien sinistre non réglé : à
// planifier aujourd'hui. Réclamation « traitée » depuis moins de 30 jours : à confirmer une fois.
export function rattrapage(doc, kind, today = aujourdhui()) {
  // Réclamation rattachée à un autre dossier : c'est lui qui porte le suivi.
  if (!doc || doc.clos || doc.suiviLe || doc.rattacheA) return null;
  if (kind === "gmail") {
    if (doc.ignoree) return null;
    if (!doc.traite) {
      const le = doc.dateRecu && doc.dateRecu <= today ? doc.dateRecu : today;
      return { suiviLe: le, etape: { quoi: ETAPE_PREMIERE_REPONSE, attente: "nous" } };
    }
    if (estAConfirmer(doc, kind, today)) return { suiviLe: today, aConfirmer: true };
    return null;
  }
  if (!doc.problemeRegle) return { suiviLe: today, etape: { quoi: ETAPE_A_FIXER, attente: "nous" } };
  return null;
}

// Un dossier dont l'automatisme surveille les réponses : ouvert, ou clos depuis moins de
// 30 jours (le client peut réécrire), et commencé il y a moins de 4 mois.
export function estSuivi(doc, kind, today = aujourdhui()) {
  if (!doc) return false;
  const debut = debutDossier(doc, kind);
  if (debut && ecartJours(debut, today) > 120) return false;
  if (doc.clos) return Boolean(doc.clos.le) && ecartJours(jourDe(doc.clos.le), today) <= JOURS_A_CONFIRMER;
  return !estClos(doc, kind, today);
}

// ---------- Regroupement des réclamations d'un même client ----------
// La tâche du matin crée une réclamation par fil Gmail : un même client peut en avoir plusieurs
// (rappels de la plateforme, échanges séparés). Elles forment UN dossier : la réclamation
// principale porte le suivi ; les autres y sont rattachées (champ rattacheA), sortent de la
// liste et des comptes, et restent visibles dans la fiche du dossier principal.
// Règle : réclamations OUVERTES, même prénom (premier mot du nom, sans accents), même nom de
// famille quand les deux en donnent un, même résidence, plateformes compatibles, pas deux numéros
// de réservation différents, chacune reçue à moins de 45 jours de la précédente. Un nom vague
// (« Inconnu », « nom non indiqué »…) n'est jamais regroupé. « Séparer » (separe: true) sort
// une réclamation du regroupement pour de bon.
export const JOURS_REGROUPEMENT = 45;
const MOTS_VAGUES = new Set([
  "inconnu", "inconnue", "client", "cliente", "clients", "guest", "voyageur", "voyageuse", "anonyme", "nom", "madame",
  "monsieur", "mme", "mlle", "mr", "mrs", "ms", "non", "sans", "signalement", "hote", "personne", "famille", "the", "les",
  "airbnb", "booking", "expedia", "hotels", "com", "vrbo", "abritel", "direct", "reservation", "resa", "via",
  // Jamais des prénoms : expéditeurs de plateforme, services, mots de la tâche du matin.
  "equipe", "team", "support", "service", "services", "customer", "partner", "partenaire", "partenaires", "group",
  "groupe", "host", "proprietaire", "gerant", "reception", "hotel", "notification", "noreply", "info", "contact",
  "admin", "unknown", "anonymous", "user", "utilisateur", "test", "demande", "reclamation", "plainte", "avis",
]);
const LIEUX_VAGUES = /\b(residence|le|la|les|l|appartement|appart|studio|chambre|logement)\b/g;
const RESIDENCES = ["belleville", "villiers", "lantiez"];

// Prénom servant au regroupement, ou "" si le nom ne permet pas de reconnaître le client.
export function cleClient(nom) {
  const n = sansAccents(nom);
  if (!n.trim() || /inconnu|non indiqu|non renseign|signalement|anonyme|sans nom/.test(n)) return "";
  return n.split(/[^a-z0-9]+/).find(w => w.length >= 3 && !MOTS_VAGUES.has(w)) || "";
}

// Résidence servant au regroupement (« Résidence Villiers (appartement 2 lits) » → « villiers »).
export function cleLieu(lieu) {
  const t = sansAccents(lieu).replace(/\([^)]*\)/g, " ");
  const connue = RESIDENCES.find(r => new RegExp(`\\b${r}\\b`).test(t));
  if (connue) return connue;
  return t.replace(LIEUX_VAGUES, " ").replace(/[^a-z0-9]+/g, " ").trim();
}

// Même plateforme, ou l'une des deux inconnue (« autre »).
export function plateformesCompatibles(a, b) {
  const pa = a || "autre";
  const pb = b || "autre";
  return pa === pb || pa === "autre" || pb === "autre";
}

// Même prénom et, quand les deux noms donnent aussi un nom de famille, le même (ou l'initiale :
// « Sarah M. » va avec « Sarah Martin », pas avec « Sarah Dubois »).
export function nomsCompatibles(a, b) {
  const c = cleClient(a);
  if (!c || c !== cleClient(b)) return false;
  const autres = n => sansAccents(n).split(/[^a-z]+/).filter(w => w && w !== c && !MOTS_VAGUES.has(w));
  const ra = autres(a);
  const rb = autres(b);
  if (!ra.length || !rb.length) return true;
  return ra.some(x => rb.some(y => x.startsWith(y) || y.startsWith(x)));
}

// Deux numéros de réservation différents = deux séjours : jamais le même dossier.
export function memeSejourPossible(a = {}, b = {}) {
  const differe = (x, y) => Boolean(x) && Boolean(y) && x !== y;
  const hostaway = d => String((d.hostaway && d.hostaway.reservationId) || "");
  const numero = d => String(d.reservation || "").replace(/\s+/g, "").toLowerCase();
  return !differe(hostaway(a), hostaway(b)) && !differe(numero(a), numero(b));
}

export function regroupables(a, b) {
  return plateformesCompatibles(a.plateforme, b.plateforme) && nomsCompatibles(a.client, b.client) && memeSejourPossible(a, b);
}

// Réclamations rattachées, par dossier principal. Un rattachement ne compte que si le principal
// existe encore, n'est pas « pas une réclamation » et n'est pas lui-même rattaché ; sinon la
// réclamation redevient visible seule (et l'automatisme la détache, voir orphelines).
export function rattachesParPrincipal(reclamations = []) {
  const parId = new Map(reclamations.filter(r => r && r.id).map(r => [r.id, r]));
  const out = new Map();
  for (const r of reclamations) {
    const p = r && r.rattacheA ? parId.get(r.rattacheA) : null;
    if (!p || p === r || p.ignoree || p.rattacheA) continue;
    if (!out.has(p.id)) out.set(p.id, []);
    out.get(p.id).push(r);
  }
  for (const liste of out.values()) liste.sort((a, b) => String(a.dateRecu || "").localeCompare(String(b.dateRecu || "")));
  return out;
}

export function idsRattaches(parPrincipal) {
  return new Set([...parPrincipal.values()].flat().map(r => r.id));
}

// Réclamations marquées rattachées dont le rattachement ne compte plus (principal disparu ou
// classé « pas une réclamation ») : à remettre dans le suivi.
export function orphelines(reclamations = []) {
  const ids = idsRattaches(rattachesParPrincipal(reclamations));
  return reclamations.filter(r => r && r.rattacheA && !ids.has(r.id));
}

// Rattachements NOUVEAUX à enregistrer : [{ principal, membre }] (éléments de items).
// items : [{ kind, doc }] avec doc.id ; côté serveur, doc = document + changements du passage.
export function rattachementsAFaire(items = [], today = aujourdhui()) {
  const gm = items.filter(x => x && x.kind === "gmail" && x.doc && x.doc.id);
  const deja = rattachesParPrincipal(gm.map(x => x.doc));
  const membres = idsRattaches(deja);
  const ouvert = x => !estClos(x.doc, "gmail", today);
  const parCle = new Map();
  for (const x of gm) {
    const d = x.doc;
    if (membres.has(d.id) || d.separe || d.ignoree || d.sinistreId || !ouvert(x)) continue;
    const c = cleClient(d.client);
    const l = cleLieu(d.logement || d.residence);
    if (!c || !l) continue;
    const k = `${c}|${l}`;
    if (!parCle.has(k)) parCle.set(k, []);
    parCle.get(k).push(x);
  }
  const res = [];
  for (const liste of parCle.values()) {
    if (liste.length < 2) continue;
    liste.sort((a, b) => debutDossier(a.doc, "gmail").localeCompare(debutDossier(b.doc, "gmail")) || String(a.doc.id).localeCompare(String(b.doc.id)));
    // Paquets : chaque réclamation reçue à moins de 45 jours de la précédente (rattachées comprises).
    const paquets = [];
    let courant = null;
    for (const x of liste) {
      const d = debutDossier(x.doc, "gmail");
      if (courant && d && courant.fin && ecartJours(courant.fin, d) <= JOURS_REGROUPEMENT) courant.items.push(x);
      else paquets.push(courant = { items: [x], fin: "" });
      const dates = [d, ...(deja.get(x.doc.id) || []).map(r => String(r.dateRecu || ""))].filter(Boolean).sort();
      if (dates.length && dates[dates.length - 1] > courant.fin) courant.fin = dates[dates.length - 1];
    }
    for (const { items: p } of paquets) {
      if (p.length < 2) continue;
      // Principal : déjà principal d'un regroupement, sinon suivi déjà commencé à la main,
      // sinon la plus ancienne.
      const principal = p.find(x => deja.has(x.doc.id)) || p.find(x => aEntreeHumaine(x.doc)) || p[0];
      for (const m of p) {
        if (m === principal || deja.has(m.doc.id)) continue;
        if (!regroupables(m.doc, principal.doc)) continue;
        res.push({ principal, membre: m });
      }
    }
  }
  return res;
}

// Une réclamation qui attend encore une réponse (jamais traitée) ou un nouveau message du
// client : en la rattachant, le dossier principal doit le signaler.
export function attendUneReponse(doc, today = aujourdhui()) {
  if (!doc) return false;
  return Boolean(doc.nouveauMessage) || groupeDossier(doc, "gmail", today) === "nouveau";
}

// Entrée « détectée automatiquement » ajoutée au journal du dossier principal.
export function entreeRegroupement(membre, { urgent = false, maintenant = new Date() } = {}) {
  const recu = membre.dateRecu ? dateCourte(String(membre.dateRecu).slice(0, 10)) : "";
  const motif = extrait(masquerChiffres(membre.resume || membre.motifSuggere || ""), 240);
  const p = membre.plateforme;
  return {
    id: `regroupe_${membre.id}`,
    le: maintenant.toISOString(),
    par: "Automatique",
    canal: CANAL_LABEL[p] ? p : "mail",
    sens: urgent ? "client" : "interne",
    type: "regroupement",
    auto: true,
    source: "regroupement",
    texte: `Réclamation${recu ? ` du ${recu}` : ""} regroupée ici (même client)${motif ? ` : ${motif}` : "."}`,
    // Repris seul par la ligne de la liste et le bandeau, qui l'annoncent comme une nouvelle
    // réclamation et pas comme une phrase écrite par le client.
    ...(motif ? { motif } : {}),
  };
}

// Messages d'une conversation Hostaway → entrées « détectées automatiquement ».
//   messages    : réponse de GET /v1/conversations/{id}/messages (isIncoming, date UTC, body…)
//   depuis      : instant ISO ; seuls les messages postérieurs sont pris
//   alerteApres : instant ISO (dernière action notée à la main, ou création du dossier) ; un
//                 message du client postérieur fait remonter le dossier
// Seuls les messages du client et les réponses écrites par une personne sont gardés : les
// messages automatiques d'Hostaway (arrivée, départ…) contiennent les codes d'accès.
// Rend { entrees, vuJusquA, nouveauClient }.
export function entreesHostaway(messages = [], { depuis = "", alerteApres = "", channelName = "" } = {}) {
  const entrees = [];
  let vuJusquA = depuis || "";
  let nouveauClient = false;
  for (const m of messages) {
    if (!m || !m.date) continue;
    const le = isoHostaway(m.date);
    if (!le || (depuis && le <= depuis)) continue;
    if (le > vuJusquA) vuJusquA = le;
    const texte = extrait(masquerChiffres(m.body || ""));
    if (!texte) continue;
    const entrant = Number(m.isIncoming) === 1;
    const ecritParUnePersonne = m.userId != null && !m.communicationEvent;
    if (!entrant && !ecritParUnePersonne) continue;
    entrees.push({
      id: "h_" + m.id,
      le,
      par: entrant ? "Client" : "Réception (Hostaway)",
      canal: canalHostaway(channelName, m.communicationType),
      sens: entrant ? "client" : "nous",
      type: entrant ? "client" : "reponse",
      texte,
      auto: true,
      source: "hostaway",
    });
    if (entrant && (!alerteApres || le > alerteApres)) nouveauClient = true;
  }
  return { entrees: trierJournal(entrees), vuJusquA, nouveauClient };
}

// Ce que l'automatisme peut changer quand le client a écrit : remonter le dossier à aujourd'hui
// (jamais plus tard qu'une date déjà prévue) et le signaler. Rien d'autre.
export function remonter(doc, today = aujourdhui()) {
  const le = doc.suiviLe && doc.suiviLe < today ? doc.suiviLe : today;
  return { suiviLe: le, nouveauMessage: true };
}

// ---------- Relance ----------

export function texteRelance({ client = "", probleme = "", nous = "La réception" } = {}) {
  const nom = client && !/inconnu/i.test(client) ? ` ${client}` : "";
  const sujet = probleme ? `votre signalement (${probleme.replace(/[.\s]+$/, "")})` : "votre séjour";
  return [
    `Bonjour${nom},`,
    "",
    `Nous revenons vers vous au sujet de ${sujet}.`,
    "Pouvez-vous nous confirmer que tout est réglé de votre côté ?",
    "",
    "Nous restons à votre disposition.",
    "Bien cordialement,",
    nous,
  ].join("\n");
}

// ---------- Chiffres de la page ----------

// « en retard » : à faire et daté d'avant aujourd'hui (comme la pastille du menu, qui compte
// suiviLe < aujourd'hui), y compris une réclamation reçue hier et toujours sans réponse.
export function chiffresSuivi(dossiers = [], today = aujourdhui()) {
  const mois = today.slice(0, 7);
  let aFaire = 0, enRetard = 0, ouverts = 0, closMois = 0, joursClos = 0;
  for (const { kind, doc } of dossiers) {
    const g = groupeDossier(doc, kind, today);
    if (GROUPES_A_FAIRE.has(g)) {
      aFaire += 1;
      if (dateEffective(doc, kind, today) < today) enRetard += 1;
    }
    if (g !== "clos" && !(g === "message" && doc.clos)) ouverts += 1;
    if (doc.clos && String(doc.clos.le || "").slice(0, 7) === mois) {
      closMois += 1;
      const debut = debutDossier(doc, kind);
      if (debut) joursClos += Math.max(0, ecartJours(debut, jourDe(doc.clos.le)));
    }
  }
  return { aFaire, enRetard, ouverts, closMois, delaiMoyen: closMois ? Math.round((joursClos / closMois) * 10) / 10 : null };
}
