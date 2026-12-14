// lib/suiviGmail.js
// NODE UNIQUEMENT (script du matin, scripts/suivi-gmail.mjs). Réponses Gmail des réclamations
// suivies : décodage des messages de l'API Gmail (format=full), texte écrit dans le message
// (sans la citation du précédent), entrées de journal « détectées automatiquement · Gmail ».
//
// Même règle que pour Hostaway (lib/suiviSync.js) : les messages entrent dans le journal ; si
// le client a écrit depuis la dernière action notée, le dossier remonte à aujourd'hui. Jamais
// de clôture, jamais de date repoussée, rien de marqué fait. Lecture seule sur Gmail.
import { extrait, masquerChiffres, trierJournal } from "./suivi";

// Expéditeurs automatiques : leurs mails ne sont pas « le client a répondu ».
const AUTOMATIQUES = /^(no-?reply|noreply|do-?not-?reply|mailer-daemon|postmaster|notifications?|automated|express|reservations?)@/i;

export function entete(msg, nom) {
  const h = (msg && msg.payload && msg.payload.headers) || [];
  const x = h.find(v => String(v.name || "").toLowerCase() === nom.toLowerCase());
  return x ? String(x.value || "") : "";
}

// Adresse seule, en minuscules : « Marie <m@x.fr> » → « m@x.fr ».
export function adresse(valeur) {
  const v = String(valeur || "");
  const m = v.match(/<([^>]+)>/);
  return (m ? m[1] : v).trim().toLowerCase();
}

function b64url(data) {
  return Buffer.from(String(data || "").replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

function partie(p, type) {
  if (!p) return "";
  if (p.mimeType === type && p.body && p.body.data) return b64url(p.body.data);
  for (const q of p.parts || []) {
    const t = partie(q, type);
    if (t) return t;
  }
  return "";
}

function sansHtml(h) {
  return String(h)
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<blockquote[\s\S]*$/i, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
}

// Où commence la citation du message précédent (ou le bas de mail des plateformes).
const COUPURES = [
  /^[ \t]*(le|on)\b[^\n]{3,160}\b(a écrit|wrote)[ \t]*:?[ \t]*$/im,
  /^[ \t]*-{2,}[ \t]*(original message|message d'origine|forwarded message|message transféré)/im,
  /^[ \t]*(de|from)[ \t]*:[^\n]*\n[ \t]*(envoyé|sent|date)[ \t]*:/im,
  /^[ \t]*##-/m,
  /^[ \t]*_{6,}[ \t]*$/m,
];

// Texte écrit dans CE message, chiffres longs masqués (codes, téléphones), 400 caractères au plus.
export function texteMessage(msg) {
  let t = partie(msg && msg.payload, "text/plain");
  if (!t) {
    const h = partie(msg && msg.payload, "text/html");
    t = h ? sansHtml(h) : "";
  }
  if (!t) t = (msg && msg.snippet) || "";
  t = t.replace(/\r\n?/g, "\n");
  let fin = t.length;
  for (const re of COUPURES) {
    const m = re.exec(t);
    if (m && m.index < fin) fin = m.index;
  }
  t = t.slice(0, fin).split("\n").filter(l => !/^[ \t]*>/.test(l)).join("\n");
  return extrait(masquerChiffres(t), 400);
}

function iso(msg) {
  const n = Number(msg && msg.internalDate);
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : "";
}

export function estDeNous(msg, nous) {
  if (Array.isArray(msg && msg.labelIds) && msg.labelIds.includes("SENT")) return true;
  return nous.has(adresse(entete(msg, "From")));
}

// Adresse du client dans un fil : premier expéditeur qui n'est ni nous ni un robot.
export function adresseClient(messages = [], nous = new Set()) {
  for (const m of [...messages].sort((a, b) => Number(a.internalDate) - Number(b.internalDate))) {
    if (estDeNous(m, nous)) continue;
    const a = adresse(entete(m, "Reply-To") || entete(m, "From"));
    if (a && a.includes("@") && !AUTOMATIQUES.test(a)) return a;
  }
  return "";
}

// messages : messages Gmail (format=full) d'un ou plusieurs fils, dans n'importe quel ordre.
// depuis : ISO, on ne prend que ce qui est plus récent. alerteApres : un message du client
// plus récent fait remonter le dossier. nous : adresses de l'hôtel (minuscules).
export function entreesGmail(messages = [], { depuis = "", alerteApres = "", nous = new Set() } = {}) {
  const entrees = [];
  let vuJusquA = depuis || "";
  let nouveauClient = false;
  for (const m of messages) {
    const le = iso(m);
    if (!le || (depuis && le <= depuis)) continue;
    if (le > vuJusquA) vuJusquA = le;
    if (Array.isArray(m.labelIds) && (m.labelIds.includes("DRAFT") || m.labelIds.includes("SPAM"))) continue;
    const deNous = estDeNous(m, nous);
    if (!deNous && AUTOMATIQUES.test(adresse(entete(m, "From"))) && !/message/i.test(entete(m, "Subject"))) continue;
    const texte = texteMessage(m);
    if (!texte) continue;
    entrees.push({
      id: "g_" + m.id,
      le,
      par: deNous ? "Réception (Gmail)" : "Client",
      canal: "mail",
      sens: deNous ? "nous" : "client",
      type: deNous ? "reponse" : "client",
      texte,
      auto: true,
      source: "gmail",
    });
    if (!deNous && (!alerteApres || le > alerteApres)) nouveauClient = true;
  }
  return { entrees: trierJournal(entrees), vuJusquA, nouveauClient };
}

// Recherche Gmail des nouveaux fils d'un client (ex. : il répond par un autre mail).
export function requeteNouveauxFils(adresseClient, depuisIso) {
  if (!adresseClient || !depuisIso) return "";
  const j = depuisIso.slice(0, 10).replace(/-/g, "/");
  return `from:${adresseClient} after:${j}`;
}
