// scripts/suivi-gmail.mjs
// Tâche du matin (environnement cloud) : réponses Gmail des réclamations suivies, entrées dans
// le journal du suivi (« détecté automatiquement · Gmail »), et dates de suivi des nouvelles
// réclamations. LECTURE SEULE sur Gmail. Jamais de clôture, jamais de date repoussée.
//
// Variables d'environnement (jamais dans le dépôt, jamais affichées) :
//   GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN  (boîte de l'hôtel)
//   FIRESTORE_SA_B64  (clé JSON du compte de service, rôle Cloud Datastore User, en base64)
//
// Usage : node --import ./tests/loader.mjs scripts/suivi-gmail.mjs [--essai]
//   --essai : tout est lu et calculé, rien n'est écrit.
// Sortie : un résumé JSON sans aucun nom de client.
import { synchroniserGmail } from "../lib/suiviSync";

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const essai = process.argv.includes("--essai");

function quitter(message) {
  console.log(JSON.stringify({ ok: false, erreur: message }));
  process.exit(1);
}

// Compte de service → variables lues par lib/adminStore.js (firestoreRest), dans ce processus seulement.
const sa64 = process.env.FIRESTORE_SA_B64;
if (!sa64) quitter("FIRESTORE_SA_B64 absente : les dossiers ne peuvent pas être lus.");
let sa;
try { sa = JSON.parse(Buffer.from(sa64, "base64").toString("utf8")); } catch { quitter("FIRESTORE_SA_B64 illisible (base64 d'un fichier JSON attendu)."); }
if (!sa.project_id || !sa.client_email || !sa.private_key) quitter("FIRESTORE_SA_B64 : clé de compte de service incomplète.");
process.env.FIREBASE_PROJECT_ID = sa.project_id;
process.env.FIREBASE_CLIENT_EMAIL = sa.client_email;
process.env.FIREBASE_PRIVATE_KEY = sa.private_key;
// adminStore exige aussi SESSION_SECRET (chiffrement des documents admin, non utilisés ici).
if (!process.env.SESSION_SECRET) process.env.SESSION_SECRET = "script-suivi-gmail-sans-donnees-admin";

for (const k of ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN"]) {
  if (!process.env[k]) quitter(`${k} absente : Gmail ne peut pas être lu.`);
}

async function jetonGmail() {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: process.env.GMAIL_CLIENT_ID,
      client_secret: process.env.GMAIL_CLIENT_SECRET,
      refresh_token: process.env.GMAIL_REFRESH_TOKEN,
    }).toString(),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) quitter(`Jeton Gmail refusé : ${d.error || r.status}${d.error_description ? ` (${d.error_description})` : ""}.`);
  return d.access_token;
}

const attendre = ms => new Promise(r => setTimeout(r, ms));

function clientGmail(jeton) {
  async function get(chemin, reessai = true) {
    const r = await fetch(GMAIL + chemin, { headers: { Authorization: `Bearer ${jeton}` }, signal: AbortSignal.timeout(20000) });
    if (r.status === 404) return null;
    if ((r.status === 429 || r.status === 403) && reessai) {
      const t = await r.text();
      if (r.status === 429 || /rateLimitExceeded|userRateLimitExceeded/.test(t)) { await attendre(65000); return get(chemin, false); }
      throw new Error(`Gmail a refusé (HTTP ${r.status}).`);
    }
    if (!r.ok) throw new Error(`Gmail a refusé (HTTP ${r.status}).`);
    return r.json();
  }
  return {
    profil: () => get("/profile"),
    fil: async id => ((await get(`/threads/${encodeURIComponent(id)}?format=full`)) || {}).messages || [],
    chercher: async q => (((await get(`/threads?maxResults=5&q=${encodeURIComponent(q)}`)) || {}).threads || []).map(t => t.id),
  };
}

const jeton = await jetonGmail();
const gmail = clientGmail(jeton);
const profil = await gmail.profil().catch(() => null);
const nous = new Set([profil && profil.emailAddress, ...String(process.env.GMAIL_ADRESSES_HOTEL || "").split(",")]
  .map(a => String(a || "").trim().toLowerCase()).filter(Boolean));
if (!nous.size) quitter("Adresse de la boîte de l'hôtel introuvable (profil Gmail illisible).");

try {
  const r = await synchroniserGmail({ gmail, nous, ecrire: !essai });
  console.log(JSON.stringify({ ok: r.erreurs.length === 0, essai, ...r }));
} catch (e) {
  quitter(e.message);
}
