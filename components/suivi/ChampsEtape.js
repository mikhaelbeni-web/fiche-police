// components/suivi/ChampsEtape.js
// Prochaine étape d'un dossier : quoi, quand, en attente de qui. Obligatoire tant que le
// dossier est ouvert (rien ne reste ouvert sans date). Raccourcis de date en un geste.
import { ATTENTES, ETAPES_SUGGEREES, ajouterJours, dateCourte } from "../../lib/suivi";

const RACCOURCIS = [
  { jours: 0, label: "Aujourd'hui" },
  { jours: 1, label: "Demain" },
  { jours: 2, label: "Dans 2 jours" },
  { jours: 7, label: "Dans 1 semaine" },
];

export function etapeInitiale({ quoi = "", attente = "client", jours = 2, today }) {
  return { quoi, attente, suiviLe: ajouterJours(today, jours) };
}

// Erreurs de saisie, par champ ({} = valide).
export function erreursEtape(v, today) {
  const e = {};
  if (!String(v.quoi || "").trim()) e.quoi = "Indique la prochaine étape.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.suiviLe || "")) e.suiviLe = "Choisis une date.";
  else if (v.suiviLe < today) e.suiviLe = "La date est passée : choisis aujourd'hui ou plus tard.";
  if (!ATTENTES.some(a => a.value === v.attente)) e.attente = "Choisis qui on attend.";
  return e;
}

export default function ChampsEtape({ id, valeur, onChange, erreurs = {}, today, titre = "Prochaine étape" }) {
  const set = patch => onChange({ ...valeur, ...patch });
  return (
    <fieldset className="sv-etape">
      <legend className="sx-lbl">{titre} <span className="sx-req">(obligatoire)</span></legend>
      <div className="sx-fld sv-fld-tight">
        <label className="sv-sublbl" htmlFor={`${id}-quoi`}>Quoi</label>
        <input id={`${id}-quoi`} value={valeur.quoi} onChange={e => set({ quoi: e.target.value })}
          placeholder="Ex. : vérifier que le radiateur chauffe" aria-invalid={Boolean(erreurs.quoi)}
          aria-describedby={erreurs.quoi ? `${id}-quoi-err` : undefined} />
        <div className="sv-sugg" aria-label="Suggestions">
          {ETAPES_SUGGEREES.map(s => (
            <button type="button" key={s} className={`sv-sugg-b ${valeur.quoi === s ? "on" : ""}`} onClick={() => set({ quoi: s })}>{s}</button>
          ))}
        </div>
        {erreurs.quoi && <div className="sx-err" id={`${id}-quoi-err`} role="alert">{erreurs.quoi}</div>}
      </div>
      <div className="sx-fld sv-fld-tight">
        <span className="sv-sublbl" id={`${id}-quand`}>Quand</span>
        <div className="sx-chips" role="group" aria-labelledby={`${id}-quand`}>
          {RACCOURCIS.map(r => {
            const d = ajouterJours(today, r.jours);
            return (
              <button type="button" key={r.jours} className={`sx-chip ${valeur.suiviLe === d ? "on" : ""}`} aria-pressed={valeur.suiviLe === d}
                onClick={() => set({ suiviLe: d })}>{r.label}</button>
            );
          })}
          <label className="sv-date">
            <span className="sv-vh">Autre date</span>
            <input type="date" min={today} value={valeur.suiviLe || ""} onChange={e => set({ suiviLe: e.target.value })} />
          </label>
        </div>
        {valeur.suiviLe && !erreurs.suiviLe && <div className="sx-hint">Le dossier remontera en haut de la liste le {dateCourte(valeur.suiviLe)}.</div>}
        {erreurs.suiviLe && <div className="sx-err" role="alert">{erreurs.suiviLe}</div>}
      </div>
      <div className="sx-fld sv-fld-tight">
        <span className="sv-sublbl" id={`${id}-att`}>En attente de</span>
        <div className="sx-chips" role="group" aria-labelledby={`${id}-att`}>
          {ATTENTES.map(a => (
            <button type="button" key={a.value} className={`sx-chip ${valeur.attente === a.value ? "on" : ""}`} aria-pressed={valeur.attente === a.value}
              onClick={() => set({ attente: a.value })}>{a.label}</button>
          ))}
        </div>
        {erreurs.attente && <div className="sx-err" role="alert">{erreurs.attente}</div>}
      </div>
    </fieldset>
  );
}
