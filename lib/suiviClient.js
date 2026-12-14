// lib/suiviClient.js
// NAVIGATEUR. Déclenche le passage de l'automatisme du suivi (/api/suivi/sync : dates de suivi
// et messages Hostaway des dossiers). Un seul appel à la fois dans l'onglet ; le menu ne le
// relance pas plus d'une fois toutes les 10 minutes, tous onglets confondus (le serveur
// applique la même limite de son côté).
//
// Quand le passage a écrit dans des dossiers, l'événement « suivi:maj » (detail.source =
// "auto") prévient la page Sinistres (relecture) et la pastille du menu (recomptage).

const CLE = "suivi_sync_le";
const INTERVALLE_MS = 10 * 60 * 1000;

let enCours = null;

function dernierAppel() {
  try { return Number(localStorage.getItem(CLE) || 0); } catch { return 0; }
}

function noterAppel() {
  try { localStorage.setItem(CLE, String(Date.now())); } catch { /* navigation privée */ }
}

export function signalerMajSuivi(source = "appli") {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("suivi:maj", { detail: { source } }));
}

// force : « Vérifier maintenant » (le serveur l'accepte une fois par minute).
// ignorerDelai : demander quand même au serveur, qui répond avec l'heure du dernier passage.
// Renvoie { ok, saute?, derniere, resultat } ou { ok: false, statut }, ou null si rien n'a été demandé.
export function declencherSync({ force = false, ignorerDelai = false } = {}) {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (enCours) return enCours;
  if (!force && !ignorerDelai && Date.now() - dernierAppel() < INTERVALLE_MS) return Promise.resolve(null);
  noterAppel();
  enCours = (async () => {
    try {
      const r = await fetch("/api/suivi/sync", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, statut: r.status, derniere: d.derniere || null };
      if (!d.saute && d.resultat && d.resultat.ecrits > 0) signalerMajSuivi("auto");
      return { ok: true, saute: Boolean(d.saute), derniere: d.derniere || null, resultat: d.resultat || null };
    } catch {
      return { ok: false, statut: 0 };
    }
  })().finally(() => { enCours = null; });
  return enCours;
}
