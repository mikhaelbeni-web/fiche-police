// components/StocksConso.js
// Vue « Consommation » de l'onglet Gestion des stocks : pour chaque consommable
// suivi, consommation réelle entre deux points de commande comparée à la
// consommation prévue (personnes arrivées × dose par réservation), puis besoin
// des 30 prochains jours. Calcul : lib/stocksConso.js ; réservations lues par
// /api/stocks-analyse (Hostaway, lecture seule).
import { useEffect, useState } from "react";
import { RESIDENCE_LIBELLE, RESIDENCES, dateFr } from "../lib/stocks";

const LIBELLE_VERDICT = { plus: "Plus que prévu", moins: "Moins que prévu", conforme: "Conforme", inconnu: "" };
const PILL_VERDICT = { plus: "bad", moins: "warn", conforme: "ok", inconnu: "" };

function aujourdhui() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const n = v => (v == null ? "" : Number(v).toLocaleString("fr-FR"));
const pct = r => (r == null ? "" : `${r > 0 ? "+" : ""}${Math.round(r * 100)} %`);

export default function StocksConso({ suivis, admin, busy, envoyer, residences }) {
  const [analyse, setAnalyse] = useState(null);
  const [erreur, setErreur] = useState("");
  const [formSuivi, setFormSuivi] = useState(null);
  const [formPoint, setFormPoint] = useState(null); // { suiviId, date, stock, commande }
  const [aConfirmer, setAConfirmer] = useState(null);

  // Recalcul à chaque changement des suivis (nouveau point, dose modifiée…).
  const cle = JSON.stringify(suivis.map(s => [s.id, s.residence, s.dose, s.points.map(p => p.id)]));
  useEffect(() => {
    let annule = false;
    (async () => {
      setErreur("");
      try {
        const acc = window.localStorage.getItem("hostaway_account") || "";
        const key = window.localStorage.getItem("hostaway_api_key") || "";
        const r = await fetch("/api/stocks-analyse", { headers: acc && key ? { "x-hostaway-account": acc, "x-hostaway-key": key } : {} });
        const d = await r.json().catch(() => ({}));
        if (annule) return;
        if (!r.ok) { setErreur(d.error || `Analyse impossible (HTTP ${r.status}).`); return; }
        setAnalyse(d);
      } catch {
        if (!annule) setErreur("Erreur réseau : analyse non chargée.");
      }
    })();
    return () => { annule = true; };
  }, [cle]);

  async function enregistrerSuivi(e) {
    e.preventDefault();
    const { id, ...suivi } = formSuivi;
    const ok = await envoyer(id ? { op: "suivi_modifier", id, suivi } : { op: "suivi_ajouter", suivi }, id ? "Consommable modifié." : "Consommable ajouté.");
    if (ok) setFormSuivi(null);
  }
  async function enregistrerPoint(e) {
    e.preventDefault();
    const { suiviId, ...point } = formPoint;
    const ok = await envoyer({ op: "point_ajouter", id: suiviId, point }, "Point de commande enregistré.");
    if (ok) setFormPoint(null);
  }
  function confirmer(cleConf, action) {
    if (aConfirmer !== cleConf) {
      setAConfirmer(cleConf);
      setTimeout(() => setAConfirmer(c => (c === cleConf ? null : c)), 4000);
      return;
    }
    setAConfirmer(null);
    action();
  }

  const setS = k => e => setFormSuivi(f => ({ ...f, [k]: e.target.value }));
  const setP = k => e => setFormPoint(f => ({ ...f, [k]: e.target.value }));

  function carte(s) {
    const a = analyse && analyse.analyses ? analyse.analyses[s.id] : null;
    const periodeVers = {};
    if (a) for (const p of a.periodes) periodeVers[p.au] = p;
    const pr = a && a.prevision;
    return (
      <div className="stk-conso" key={s.id}>
        <div className="stk-conso-head">
          <div>
            <b>{s.nom}</b>
            <span className="stk-desc">{n(s.dose)} {s.unite} par personne et par réservation{s.parColis ? ` · colis de ${n(s.parColis)}` : ""}</span>
          </div>
          {admin && (
            <div className="stk-conso-actions">
              <button type="button" className="ghost" disabled={busy}
                onClick={() => setFormPoint({ suiviId: s.id, date: aujourdhui(), stock: "", commande: "", colis: "" })}>+ Point de commande</button>
              <button type="button" className="ghost" disabled={busy}
                onClick={() => setFormSuivi({ id: s.id, residence: s.residence, nom: s.nom, unite: s.unite, dose: s.dose, parColis: s.parColis || "" })}>Modifier</button>
              <button type="button" className={`ghost danger${aConfirmer === s.id ? " stk-confirm" : " icon-btn"}`} disabled={busy}
                aria-label={`Supprimer ${s.nom}`} onClick={() => confirmer(s.id, () => envoyer({ op: "suivi_supprimer", id: s.id }, `${s.nom} supprimé.`))}>
                {aConfirmer === s.id ? "Confirmer ?" : "✕"}
              </button>
            </div>
          )}
        </div>

        {formPoint && formPoint.suiviId === s.id && (
          <form className="linen-form stk-point-form" onSubmit={enregistrerPoint}>
            <div className="linen-form-row">
              <label>Date <input type="date" value={formPoint.date} onChange={setP("date")} /></label>
              <label>Stock compté ({s.unite}) <input type="number" min="0" inputMode="numeric" value={formPoint.stock} onChange={setP("stock")} autoFocus /></label>
              {s.parColis ? (
                <label>Colis commandés
                  <input type="number" min="0" inputMode="numeric" value={formPoint.colis}
                    onChange={e => setFormPoint(f => ({ ...f, colis: e.target.value, commande: e.target.value === "" ? "" : String(Number(e.target.value) * s.parColis) }))} />
                </label>
              ) : null}
              <label>Commandé ({s.unite}) <input type="number" min="0" inputMode="numeric" value={formPoint.commande}
                onChange={e => setFormPoint(f => ({ ...f, commande: e.target.value, colis: "" }))} /></label>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="primary" type="submit" disabled={busy}>Enregistrer</button>
              <button type="button" onClick={() => setFormPoint(null)}>Annuler</button>
            </div>
          </form>
        )}

        {pr && (
          <div className={`stk-prev${pr.aCommander > 0 ? " stk-prev-alerte" : ""}`}>
            <span>{dateFr(analyse.aujourdhui)} → {dateFr(pr.jusquau)} : <b>{n(pr.personnes)}</b> personnes ({n(pr.reservations)} réservations), besoin <b>{n(pr.besoin)}</b>.</span>
            <span>Stock estimé : <b>{n(pr.stockEstime)}</b>.</span>
            <span>{pr.aCommander > 0
              ? <>À commander : <b>{n(pr.aCommander)} {s.unite}</b>{pr.colis ? ` (${n(pr.colis)} colis)` : ""}</>
              : "Stock suffisant."}</span>
          </div>
        )}

        {s.points.length > 0 && (
          <div className="tbl-wrap"><table className="tbl tbl-cards stk-tbl stk-conso-tbl">
            <thead>
              <tr><th>Point</th><th>Stock compté</th><th>Commandé</th><th>Personnes</th><th>Prévu</th><th>Réel</th><th>Écart</th>{admin && <th></th>}</tr>
            </thead>
            <tbody>
              {[...s.points].reverse().map(p => {
                const per = periodeVers[p.date];
                return (
                  <tr key={p.id}>
                    <td className="card-title">{dateFr(p.date)}{per && <span className="stk-desc">depuis le {dateFr(per.du)}</span>}</td>
                    <td data-label="Stock compté">{n(p.stock)}</td>
                    <td data-label="Commandé">{p.commande ? n(p.commande) : null}</td>
                    <td data-label="Personnes">{per ? `${n(per.personnes)} (${n(per.reservations)} résa.)` : null}</td>
                    <td data-label="Prévu">{per ? n(per.prevu) : null}</td>
                    <td data-label="Réel">{per ? n(per.reel) : null}</td>
                    <td data-label="Écart">{per ? (
                      <span className={`pill ${PILL_VERDICT[per.verdict]}`} title={per.parPersonne != null ? `${n(per.parPersonne)} ${s.unite} par personne` : ""}>
                        {per.ecart > 0 ? "+" : ""}{n(per.ecart)} {per.ecartRatio != null ? `(${pct(per.ecartRatio)})` : ""} · {LIBELLE_VERDICT[per.verdict]}
                      </span>
                    ) : null}</td>
                    {admin && (
                      <td className="stk-actions">
                        <button type="button" className={`ghost danger${aConfirmer === p.id ? " stk-confirm" : " icon-btn"}`} disabled={busy}
                          aria-label={`Supprimer le point du ${dateFr(p.date)}`}
                          onClick={() => confirmer(p.id, () => envoyer({ op: "point_supprimer", id: s.id, pointId: p.id }, "Point supprimé."))}>
                          {aConfirmer === p.id ? "Confirmer ?" : "✕"}
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        )}
        {s.points.length === 1 && <div className="stk-libre">L'écart s'affichera au prochain point de commande.</div>}
        {s.points.length === 0 && <div className="stk-libre">Aucun point : compte le stock à la prochaine commande.</div>}
      </div>
    );
  }

  return (
    <>
      {admin && !formSuivi && (
        <div className="stk-conso-ajout">
          <button type="button" className="ghost" disabled={busy}
            onClick={() => setFormSuivi({ id: null, residence: residences.length === 1 ? residences[0] : "Belleville", nom: "", unite: "", dose: 1, parColis: "" })}>
            + Suivre un consommable
          </button>
        </div>
      )}
      {formSuivi && (
        <div className="recap">
          <form className="linen-form" onSubmit={enregistrerSuivi}>
            <div className="form-title">{formSuivi.id ? "Modifier le consommable" : "Nouveau consommable suivi"}</div>
            <div className="linen-form-row">
              <label>Résidence
                <select value={formSuivi.residence} onChange={setS("residence")}>
                  {RESIDENCES.map(r => <option key={r} value={r}>{RESIDENCE_LIBELLE[r]}</option>)}
                </select>
              </label>
              <label>Nom <input type="text" value={formSuivi.nom} onChange={setS("nom")} placeholder="ex. Capsule café" maxLength={80} autoFocus /></label>
              <label>Unité <input type="text" value={formSuivi.unite} onChange={setS("unite")} placeholder="capsule" maxLength={30} /></label>
              <label>Par personne et par réservation <input type="number" min="0" step="0.5" value={formSuivi.dose} onChange={setS("dose")} /></label>
              <label>Unités par colis <input type="number" min="1" value={formSuivi.parColis} onChange={setS("parColis")} placeholder="facultatif" /></label>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="primary" type="submit" disabled={busy}>Enregistrer</button>
              <button type="button" onClick={() => setFormSuivi(null)}>Annuler</button>
            </div>
          </form>
        </div>
      )}
      {erreur && <div className="recap"><div className="gate-err">{erreur}</div></div>}
      {residences.map(r => {
        const liste = suivis.filter(s => s.residence === r);
        if (!liste.length) return null;
        return (
          <section className="recap stk-res" key={r}>
            <div className="recap-title stk-res-title"><span>{RESIDENCE_LIBELLE[r]}</span></div>
            {!analyse && !erreur && <div className="stk-libre">Lecture des réservations Hostaway…</div>}
            {liste.map(carte)}
          </section>
        );
      })}
      {!suivis.some(s => residences.includes(s.residence)) && (
        <div className="recap"><div className="empty-state">Aucun consommable suivi.</div></div>
      )}
    </>
  );
}
