// components/ReclamationsGmail.js
// Réclamations clients repérées automatiquement dans Gmail (demandes de
// remboursement, clients mécontents, litiges, avis négatifs), affichées dans
// la liste unique de l'onglet Sinistres (pages/sinistres.js).
//
// Alimentation : une routine Claude quotidienne lit la boîte Gmail et crée un
// document par fil dans la collection Firestore "reclamations_gmail"
// (doc ID = "gmail_<threadId>", création seulement : elle ne réécrit jamais un
// document existant, donc le traitement du réceptionniste n'est jamais écrasé).
//
// Champs écrits par la routine : threadId, gmailUrl, dateRecu (AAAA-MM-JJ), client,
// logement, reservation, plateforme, type, resume, citation, montantDemande,
// motifSuggere, detectedAt, source.
// Champs remplis par le réceptionniste : rembourse ("oui" | "non"), montantRembourse,
// plateformeRemboursement, motif, note (ReclamationInfos ci-dessous) ; le suivi
// (journal, prochaine étape, clôture : components/suivi/FicheDossier.js) tient à jour
// traite, traiteLe, traitePar et ignoree (true = « pas une réclamation »).
// sinistreId : ancien lien vers un sinistre créé depuis la réclamation (avant le suivi).

import { useState } from "react";

export const RECLAMATIONS_COLLECTION = "reclamations_gmail";

export const PLATEFORMES = [
  { value: "booking", label: "Booking" },
  { value: "airbnb", label: "Airbnb" },
  { value: "expedia", label: "Expedia" },
  { value: "direct", label: "En direct" },
  { value: "autre", label: "Autre" },
];
export const PLATEFORME_LABEL = Object.fromEntries(PLATEFORMES.map(p => [p.value, p.label]));

const TYPE_LABEL = {
  remboursement: "Remboursement",
  mecontentement: "Mécontent",
  litige: "Litige",
  avis_negatif: "Avis négatif",
};

// Libellé lisible pour une valeur inconnue (« reclamation_inconnue » → « Reclamation inconnue »).
export function humanize(v) {
  if (!v) return "";
  const s = String(v).replace(/[_-]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
export function typeLabel(t) { return TYPE_LABEL[t] || humanize(t); }
export function plateformeLabel(p) { return PLATEFORME_LABEL[p] || humanize(p) || "—"; }

export function fmtFr(d) {
  if (!d) return "";
  const x = new Date(d.length === 10 ? d + "T12:00:00" : d);
  return isNaN(x) ? d : x.toLocaleDateString("fr-FR");
}
export function euros(n) {
  if (n == null || n === "") return "—";
  return Number(n).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}
// "12,5" ou "12.5" → 12.5 ; vide → null ; invalide → NaN
export function parseMontant(s) {
  const t = String(s ?? "").replace(/\s|€/g, "").replace(",", ".");
  if (t === "") return null;
  return Number(t);
}
// Nombre de jours entiers depuis une date AAAA-MM-JJ.
export function joursDepuis(d) {
  if (!d) return null;
  const x = new Date(d.length === 10 ? d + "T12:00:00" : d);
  if (isNaN(x)) return null;
  return Math.max(0, Math.floor((Date.now() - x.getTime()) / 86400000));
}

function plateformeInitiale(r) {
  const p = r.plateformeRemboursement || r.plateforme;
  return PLATEFORME_LABEL[p] ? p : "autre";
}

// ---- Remboursement et infos d'une réclamation ----
// Enregistre seulement ces champs : répondre, relancer et clore se font dans le suivi.
// La fiche est remontée à chaque changement de réclamation (key), donc la saisie d'une
// réclamation n'en écrase jamais une autre.
export function ReclamationInfos({ r, onSave, onOpenSinistre }) {
  const init = () => ({
    rembourse: r.rembourse || "",
    montant: r.montantRembourse ?? r.montantDemande ?? "",
    plateforme: plateformeInitiale(r),
    motif: r.motif ?? r.motifSuggere ?? "",
    note: r.note || "",
  });
  const [f, setF] = useState(init);
  const [errs, setErrs] = useState({});
  const [errSave, setErrSave] = useState("");
  const [busy, setBusy] = useState(false);
  const set = patch => { setF(x => ({ ...x, ...patch })); setErrs({}); };
  const avant = init();
  const dirty = Object.keys(avant).some(k => String(avant[k] ?? "") !== String(f[k] ?? ""));

  async function enregistrer() {
    const e = {};
    const m = parseMontant(f.montant);
    if (f.rembourse === "oui" && !(m > 0)) e.montant = "Indique le montant remboursé.";
    setErrs(e);
    if (Object.keys(e).length) return;
    setBusy(true); setErrSave("");
    const res = await onSave({
      rembourse: f.rembourse || null,
      montantRembourse: f.rembourse === "oui" ? m : null,
      plateformeRemboursement: f.plateforme,
      motif: f.motif.trim(),
      note: f.note.trim(),
    }, "Remboursement et infos enregistrés.");
    setBusy(false);
    if (res !== true) setErrSave(res || "Enregistrement impossible.");
  }

  return (
    <div className="sx-form">
      <div className="sx-fld">
        <div className="sx-lbl" id={`rb-${r.id}`}>Le client a-t-il été remboursé ?</div>
        <div className="sx-yn" role="group" aria-labelledby={`rb-${r.id}`}>
          <button type="button" className={`sx-btn ${f.rembourse === "oui" ? "on-ok" : ""}`} aria-pressed={f.rembourse === "oui"} onClick={() => set({ rembourse: "oui" })}>Oui</button>
          <button type="button" className={`sx-btn ${f.rembourse === "non" ? "on" : ""}`} aria-pressed={f.rembourse === "non"} onClick={() => set({ rembourse: "non" })}>Non</button>
        </div>
      </div>
      {f.rembourse === "oui" && (
        <>
          <div className="sx-fld">
            <label className="sx-lbl" htmlFor={`mt-${r.id}`}>Montant remboursé (€)</label>
            <input id={`mt-${r.id}`} inputMode="decimal" value={f.montant} onChange={e => set({ montant: e.target.value })} aria-invalid={Boolean(errs.montant)} />
            {r.montantDemande != null && <div className="sx-hint">Pré-rempli avec le montant demandé.</div>}
            {errs.montant && <div className="sx-err" role="alert">{errs.montant}</div>}
          </div>
          <div className="sx-fld">
            <div className="sx-lbl">Remboursé via</div>
            <div className="sx-chips">
              {PLATEFORMES.map(p => (
                <button type="button" key={p.value} className={`sx-chip ${f.plateforme === p.value ? "on" : ""}`} aria-pressed={f.plateforme === p.value} onClick={() => set({ plateforme: p.value })}>{p.label}</button>
              ))}
            </div>
          </div>
        </>
      )}
      <div className="sx-fld">
        <label className="sx-lbl" htmlFor={`mo-${r.id}`}>Motif</label>
        <input id={`mo-${r.id}`} value={f.motif} onChange={e => set({ motif: e.target.value })} />
        {r.motifSuggere && <div className="sx-hint">Proposé par la détection, modifiable.</div>}
      </div>
      <div className="sx-fld">
        <label className="sx-lbl" htmlFor={`no-${r.id}`}>Note <span className="sx-opt">(facultatif)</span></label>
        <input id={`no-${r.id}`} value={f.note} onChange={e => set({ note: e.target.value })} />
      </div>
      {r.sinistreId && onOpenSinistre && (
        <p className="sx-d-link"><button type="button" className="sx-linkbtn" onClick={() => onOpenSinistre(r.sinistreId)}>Voir l&apos;ancien sinistre lié ›</button></p>
      )}
      {errSave && <div className="sx-err" role="alert">{errSave}</div>}
      {dirty && (
        <div className="sx-foot">
          <button type="button" className="sx-btn" onClick={() => { setF(init()); setErrs({}); }} disabled={busy}>Annuler</button>
          <button type="button" className="sx-btn pri" onClick={enregistrer} disabled={busy}>{busy ? "Enregistrement…" : "Enregistrer"}</button>
        </div>
      )}
    </div>
  );
}
