// lib/connexions.js
// Surveillance des connexions : règles pures (sans réseau), communes au serveur et aux tests.
//
// But (demande de mikhael, 9/12/2026) : repérer un code personnel volé. L'admin est
// prévenu, sans que la connexion soit bloquée, quand :
//   - quelqu'un se connecte EN DEHORS DE SES HORAIRES habituels (chaque personne a les
//     siens : le veilleur de nuit travaille la nuit) ;
//   - quelqu'un se connecte depuis un APPAREIL qu'il n'avait jamais utilisé ;
//   - plusieurs codes faux sont tapés à la suite depuis le même endroit (on cherche un code).
// Les heures sont toujours celles de Paris.

export const TZ = "Europe/Paris";

// Horaires appliqués à une personne pour qui l'admin n'a rien réglé.
export const PLAGE_DEFAUT = Object.freeze({ debut: "07:00", fin: "22:00" });

const HEURE_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function minutes(hhmm) {
  const m = HEURE_RE.exec(String(hhmm || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// Minutes écoulées depuis minuit, heure de Paris.
export function minutesParis(date = new Date()) {
  const p = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const h = Number(p.find(x => x.type === "hour").value);
  const mi = Number(p.find(x => x.type === "minute").value);
  return h * 60 + mi;
}

export function heureParis(date = new Date()) {
  const m = minutesParis(date);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

// Plage enregistrée pour une personne :
//   absente / null      -> horaires par défaut (PLAGE_DEFAUT)
//   { libre: true }     -> toutes heures, jamais d'alerte d'horaire
//   { debut, fin }      -> « HH:MM » ; fin < debut = plage de nuit (ex. 20:00 → 08:00)
// Renvoie la plage nettoyée, ou lève une erreur lisible.
export function plagePropre(p) {
  if (p === null || p === undefined || p === "defaut") return null;
  if (typeof p !== "object") throw new Error("Horaires illisibles.");
  if (p.libre === true) return { libre: true };
  const d = minutes(p.debut);
  const f = minutes(p.fin);
  if (d === null || f === null) throw new Error("Horaires au format HH:MM (ex. 08:00).");
  if (d === f) throw new Error("Début et fin identiques : choisis « Toutes heures » à la place.");
  return { debut: p.debut, fin: p.fin };
}

export function plageEffective(u) {
  const p = u && u.plage;
  if (p && p.libre) return { libre: true };
  if (p && minutes(p.debut) !== null && minutes(p.fin) !== null) return { debut: p.debut, fin: p.fin };
  return { ...PLAGE_DEFAUT, defaut: true };
}

export function libellePlage(p) {
  if (!p || p.libre) return "Toutes heures";
  return `${p.debut.replace(":", "h")} – ${p.fin.replace(":", "h")}`;
}

// La date est-elle dans la plage ? (début inclus, fin exclue ; gère le passage de minuit)
export function dansPlage(plage, date = new Date()) {
  if (!plage || plage.libre) return true;
  const d = minutes(plage.debut);
  const f = minutes(plage.fin);
  if (d === null || f === null || d === f) return true;
  const m = minutesParis(date);
  return d < f ? (m >= d && m < f) : (m >= d || m < f);
}

// Type d'appareil lisible, d'après l'en-tête User-Agent du navigateur.
// Attention : cet en-tête est déclaratif (un fraudeur peut le changer) ; l'adresse IP et
// l'alerte « nouvel appareil » complètent l'information.
export function decrireAppareil(uaBrut) {
  const ua = String(uaBrut || "");
  let type = "Ordinateur";
  let systeme = "";
  const ios = /(iPhone|iPad|iPod).*?OS (\d+)[_.]?(\d+)?/.exec(ua);
  const android = /Android (\d+(?:\.\d+)?)(?:;\s*([^;)]+))?/.exec(ua);
  const ipadOS = !ios && /Macintosh/.test(ua) && /Mobile\//.test(ua); // iPad qui se dit Mac
  if (ios) {
    type = ios[1] === "iPad" ? "Tablette" : "Téléphone";
    systeme = `${ios[1] === "iPod" ? "iPod" : ios[1]} (iOS ${ios[2]})`;
  } else if (ipadOS) {
    type = "Tablette"; systeme = "iPad";
  } else if (android) {
    type = /Mobile/.test(ua) ? "Téléphone" : "Tablette";
    const modele = android[2] && !/^(K|wv|Linux|U)$/i.test(android[2].trim()) && !/Build\//.test(android[2]) ? android[2].trim() : "";
    systeme = `Android ${android[1]}${modele ? ` · ${modele}` : ""}`;
  } else if (/Windows NT/.test(ua)) {
    systeme = "Windows";
  } else if (/CrOS/.test(ua)) {
    systeme = "Chromebook";
  } else if (/Mac OS X|Macintosh/.test(ua)) {
    systeme = "Mac";
  } else if (/Linux/.test(ua)) {
    systeme = "Linux";
  }
  const navigateur = /Edg(A|iOS)?\//.test(ua) ? "Edge"
    : /OPR\/|Opera/.test(ua) ? "Opera"
    : /SamsungBrowser\//.test(ua) ? "Samsung Internet"
    : /Firefox\/|FxiOS\//.test(ua) ? "Firefox"
    : /Chrome\/|CriOS\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : "";
  if (!ua) return { type: "Inconnu", systeme: "", navigateur: "", libelle: "Appareil inconnu" };
  const libelle = [type === "Ordinateur" ? `PC ${systeme || ""}`.trim() : systeme || type, navigateur].filter(Boolean).join(", ");
  return { type, systeme, navigateur, libelle: libelle || ua.slice(0, 60) };
}

// Motifs d'alerte d'une connexion réussie.
//   plage        : plage effective de la personne
//   appareilConnu: l'appareil (cookie fp_appareil) a déjà servi à cette personne
//   premier      : la personne n'a encore AUCUN appareil connu (mise en service) :
//                  le premier appareil est appris sans alerte
export function motifsConnexion({ plage, date = new Date(), appareilConnu, premier }) {
  const motifs = [];
  if (!dansPlage(plage, date)) motifs.push("hors-horaires");
  if (!appareilConnu && !premier) motifs.push("nouvel-appareil");
  return motifs;
}

export const MOTIFS = {
  "hors-horaires": "Hors de ses horaires",
  "nouvel-appareil": "Nouvel appareil",
  "codes-refuses": "Codes faux en série",
};

// Seuil de codes faux à la suite (même adresse IP, 10 min) qui déclenche une alerte.
export const SEUIL_CODES_REFUSES = 5;
