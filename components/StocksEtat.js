// components/StocksEtat.js
// Vue « État des stocks » de l'onglet Gestion des stocks.
// 1. Saisie de l'état actuel des stocks (toutes les résidences en une fois) : tout le
//    personnel, via /api/stocks. Sans aucun comptage, la page s'ouvre directement dessus.
// 2. Tableau : dernier comptage, livraisons reçues depuis, stock estimé, besoin des
//    30 prochains jours, quantité à commander, écart de consommation (calcul :
//    lib/stocksConso.js, fait par /api/stocks-analyse).
// Gestion des articles et suppression d'une saisie : admin seulement.
import Link from "next/link";
import { useEffect, useState } from "react";
import { RESIDENCE_LIBELLE, RESIDENCES, dateFr } from "../lib/stocks";
import { getCurrentStaff } from "../lib/staff";
import { useIdentite } from "./Identite";

const LIBELLE_VERDICT = { plus: "Plus que prévu", moins: "Moins que prévu", conforme: "Conforme" };
const PILL_VERDICT = { plus: "bad", moins: "warn", conforme: "ok" };
const n = v => (v == null ? "" : Number(v).toLocaleString("fr-FR"));
const pct = r => (r == null ? "" : ` (${r > 0 ? "+" : ""}${Math.round(r * 100)} %)`);
const PRODUIT_VIDE = { id: null, residence: "Belleville", nom: "", unite: "", dose: "", parColis: "", seuil: "" };

export default function StocksEtat({ etat, analyse, analyseErreur, admin, busy, envoyerPersonnel, envoyerAdmin, residences, aujourdhui }) {
  const { produits, comptages, receptions } = etat;
  const premier = comptages.length === 0;
  const [mode, setMode] = useState(null); // "comptage" | "reception" | "produits"
  const [par, setPar] = useState("");
  const [quantites, setQuantites] = useState({});
  const [dateSaisie, setDateSaisie] = useState(aujourdhui);
  const [confirmerManque, setConfirmerManque] = useState(false);
  const [rec, setRec] = useState({ produitId: "", quantite: "", colis: "" });
  const [formProduit, setFormProduit] = useState(null);
  const [aConfirmer, setAConfirmer] = useState(null);

  // Connecté avec son code personnel : le prénom vient du code (le serveur signe de
  // toute façon avec la session), pas de champ « Compté par » / « Reçu par ».
  const { nom } = useIdentite();
  useEffect(() => { setPar(p => nom || p || getCurrentStaff()); }, [nom]);
  useEffect(() => { setDateSaisie(aujourdhui); }, [aujourdhui]);

  const parResidence = r => produits.filter(p => p.residence === r);
  const avecArticles = RESIDENCES.filter(r => parResidence(r).length);
  const dernierCompte = pid => {
    for (let i = comptages.length - 1; i >= 0; i--) if (comptages[i].quantites[pid] != null) return { stock: comptages[i].quantites[pid], date: comptages[i].date };
    return null;
  };
  const a = pid => (analyse && analyse.analyses ? analyse.analyses[pid] : null);

  function confirmer(cle, action) {
    if (aConfirmer !== cle) {
      setAConfirmer(cle);
      setTimeout(() => setAConfirmer(c => (c === cle ? null : c)), 4000);
      return;
    }
    setAConfirmer(null);
    action();
  }

  async function enregistrerComptage(e) {
    e.preventDefault();
    const saisies = Object.fromEntries(Object.entries(quantites).filter(([, v]) => v !== ""));
    const manquants = produits.length - Object.keys(saisies).length;
    if (!Object.keys(saisies).length) return;
    if (manquants > 0 && !confirmerManque) { setConfirmerManque(true); return; }
    const ok = await envoyerPersonnel({ op: "comptage", par, quantites: saisies, ...(admin ? { date: dateSaisie } : {}) }, "État des stocks enregistré.");
    if (ok) { setQuantites({}); setConfirmerManque(false); setMode(null); }
  }
  async function enregistrerReception(e) {
    e.preventDefault();
    const ok = await envoyerPersonnel({ op: "reception", par, produitId: rec.produitId, quantite: rec.quantite, ...(admin ? { date: dateSaisie } : {}) }, "Livraison enregistrée.");
    if (ok) { setRec({ produitId: "", quantite: "", colis: "" }); setMode(null); }
  }
  async function enregistrerProduit(e) {
    e.preventDefault();
    const { id, ...produit } = formProduit;
    const ok = await envoyerAdmin(id ? { op: "produit_modifier", id, produit } : { op: "produit_ajouter", produit }, id ? "Article modifié." : "Article ajouté.");
    if (ok) setFormProduit(null);
  }

  const champPar = label => nom ? null : (
    <label>{label} <input type="text" value={par} onChange={e => setPar(e.target.value)} maxLength={40} required /></label>
  );
  const champDate = admin ? <label>Date <input type="date" value={dateSaisie} max={aujourdhui} onChange={e => setDateSaisie(e.target.value)} /></label> : null;

  // ---------- Saisie de l'état des stocks ----------
  const formComptage = (
    <div className="recap">
      <form className="linen-form stk-comptage" onSubmit={enregistrerComptage}>
        <div className="form-title">{premier ? "Commence par l'état actuel des stocks" : "Saisir l'état des stocks"}</div>
        <div className="stk-libre">Compte ce qu'il y a en réserve et note le nombre pour chaque article.</div>
        <div className="linen-form-row">{champPar("Compté par")}{champDate}</div>
        {avecArticles.map(r => (
          <div key={r} className="stk-comptage-res">
            <div className="panel-title">{RESIDENCE_LIBELLE[r]}</div>
            {parResidence(r).map(p => {
              const d = dernierCompte(p.id);
              return (
                <label key={p.id} className="stk-comptage-ligne">
                  <span className="stk-comptage-nom">{p.nom} <span className="stk-desc">{p.unite}</span></span>
                  <input type="number" min="0" inputMode="numeric" value={quantites[p.id] ?? ""}
                    onChange={e => { setConfirmerManque(false); setQuantites(q => ({ ...q, [p.id]: e.target.value })); }} />
                  {d && <span className="stk-desc">dernier : {n(d.stock)} le {dateFr(d.date)}</span>}
                </label>
              );
            })}
          </div>
        ))}
        {avecArticles.length === 0 && <div className="empty-state">Aucun article : l'admin les ajoute avec « Articles ».</div>}
        <div className="stk-form-actions">
          <button className="primary" type="submit" disabled={busy || !par.trim() || !Object.values(quantites).some(v => v !== "")}>
            {confirmerManque
              ? `${produits.length - Object.values(quantites).filter(v => v !== "").length} article(s) non compté(s) : enregistrer quand même ?`
              : "Enregistrer l'état des stocks"}
          </button>
          {!premier && <button type="button" onClick={() => { setMode(null); setConfirmerManque(false); }}>Annuler</button>}
        </div>
      </form>
    </div>
  );

  // Ajouter / renommer / supprimer un article : admin seulement.
  const lienAdmin = <Link href="/codes/admin/connexion?retour=/stocks" className="stk-lien-admin">🔒 Ajouter ou supprimer un article (admin)</Link>;
  const barreArticles = (
    <div className="stk-barre">
      {admin
        ? <button type="button" className="stk-btn" onClick={() => setMode("produits")}>Gérer la liste des articles</button>
        : lienAdmin}
    </div>
  );

  if (premier && !mode) {
    return (
      <>
        {barreArticles}
        {formComptage}
      </>
    );
  }

  const produitRec = produits.find(p => p.id === rec.produitId);

  return (
    <>
      <div className="stk-barre">
        <button type="button" className="primary" disabled={busy} onClick={() => setMode(mode === "comptage" ? null : "comptage")}>Saisir l'état des stocks</button>
        <button type="button" className="stk-btn" disabled={busy} onClick={() => setMode(mode === "reception" ? null : "reception")}>Enregistrer une livraison</button>
        {admin
          ? <button type="button" className="stk-btn" disabled={busy} onClick={() => setMode(mode === "produits" ? null : "produits")}>Gérer la liste des articles</button>
          : lienAdmin}
      </div>

      {mode === "comptage" && formComptage}

      {mode === "reception" && (
        <div className="recap">
          <form className="linen-form" onSubmit={enregistrerReception}>
            <div className="form-title">Livraison reçue</div>
            <div className="linen-form-row">
              <label>Article
                <select value={rec.produitId} onChange={e => setRec({ produitId: e.target.value, quantite: "", colis: "" })} required>
                  <option value="">Choisir…</option>
                  {avecArticles.map(r => (
                    <optgroup key={r} label={RESIDENCE_LIBELLE[r]}>
                      {parResidence(r).map(p => <option key={p.id} value={p.id}>{p.nom}</option>)}
                    </optgroup>
                  ))}
                </select>
              </label>
              {produitRec && produitRec.parColis ? (
                <label>Colis reçus
                  <input type="number" min="1" inputMode="numeric" value={rec.colis}
                    onChange={e => setRec(x => ({ ...x, colis: e.target.value, quantite: e.target.value === "" ? "" : String(Number(e.target.value) * produitRec.parColis) }))} />
                </label>
              ) : null}
              <label>Quantité reçue{produitRec ? ` (${produitRec.unite})` : ""}
                <input type="number" min="1" inputMode="numeric" value={rec.quantite} required onChange={e => setRec(x => ({ ...x, quantite: e.target.value, colis: "" }))} />
              </label>
              {champPar("Reçu par")}{champDate}
            </div>
            <div className="stk-form-actions">
              <button className="primary" type="submit" disabled={busy}>Enregistrer</button>
              <button type="button" onClick={() => setMode(null)}>Annuler</button>
            </div>
          </form>
        </div>
      )}

      {mode === "produits" && admin && (
        <div className="recap">
          <div className="form-title">Articles en stock</div>
          <div className="stk-libre">La dose sert à comparer la consommation aux réservations (par personne et par réservation). Laisse-la vide pour un article qu'on ne calcule pas. Sous le seuil, l'article passe « à commander ».</div>
          {formProduit ? (
            <form className="linen-form" onSubmit={enregistrerProduit}>
              <div className="linen-form-row">
                <label>Résidence
                  <select value={formProduit.residence} onChange={e => setFormProduit(f => ({ ...f, residence: e.target.value }))}>
                    {RESIDENCES.map(r => <option key={r} value={r}>{RESIDENCE_LIBELLE[r]}</option>)}
                  </select>
                </label>
                <label>Nom <input type="text" value={formProduit.nom} onChange={e => setFormProduit(f => ({ ...f, nom: e.target.value }))} maxLength={80} autoFocus required /></label>
                <label>Unité <input type="text" value={formProduit.unite} onChange={e => setFormProduit(f => ({ ...f, unite: e.target.value }))} placeholder="rouleau" maxLength={30} /></label>
                <label>Dose par pers. et par résa <input type="number" min="0" step="0.5" value={formProduit.dose ?? ""} onChange={e => setFormProduit(f => ({ ...f, dose: e.target.value }))} /></label>
                <label>Unités par colis <input type="number" min="1" value={formProduit.parColis ?? ""} onChange={e => setFormProduit(f => ({ ...f, parColis: e.target.value }))} /></label>
                <label>Seuil d'alerte <input type="number" min="0" value={formProduit.seuil ?? ""} onChange={e => setFormProduit(f => ({ ...f, seuil: e.target.value }))} /></label>
              </div>
              <div className="stk-form-actions">
                <button className="primary" type="submit" disabled={busy}>Enregistrer</button>
                <button type="button" onClick={() => setFormProduit(null)}>Annuler</button>
              </div>
            </form>
          ) : (
            <div className="stk-barre"><button type="button" className="primary" onClick={() => setFormProduit({ ...PRODUIT_VIDE })}>+ Nouvel article</button></div>
          )}
          <div className="tbl-wrap"><table className="tbl tbl-cards stk-tbl">
            <thead><tr><th>Article</th><th>Résidence</th><th>Dose</th><th>Colis</th><th>Seuil</th><th></th></tr></thead>
            <tbody>
              {produits.map(p => (
                <tr key={p.id}>
                  <td className="card-title stk-article"><span>{p.nom}</span><span className="stk-desc">{p.unite}</span></td>
                  <td data-label="Résidence">{RESIDENCE_LIBELLE[p.residence]}</td>
                  <td data-label="Dose">{p.dose ? `${n(p.dose)} / pers. / résa` : null}</td>
                  <td data-label="Colis">{p.parColis ? n(p.parColis) : null}</td>
                  <td data-label="Seuil">{p.seuil != null ? n(p.seuil) : null}</td>
                  <td className="stk-actions">
                    <button type="button" className="ghost" disabled={busy} onClick={() => setFormProduit({ ...p })}>Modifier</button>
                    <button type="button" className={`ghost danger${aConfirmer === p.id ? " stk-confirm" : " icon-btn"}`} disabled={busy}
                      aria-label={`Supprimer ${p.nom}`} onClick={() => confirmer(p.id, () => envoyerAdmin({ op: "produit_supprimer", id: p.id }, `${p.nom} supprimé.`))}>
                      {aConfirmer === p.id ? "Confirmer ?" : "✕"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </div>
      )}

      {analyseErreur && <div className="recap"><div className="gate-err">{analyseErreur}</div></div>}
      {analyse && analyse.avertissement && <div className="recap"><div className="admin-expiree">{analyse.avertissement}</div></div>}

      {residences.filter(r => parResidence(r).length).map(r => {
        const liste = parResidence(r);
        const aCmd = liste.filter(p => a(p.id) && a(p.id).statut === "a_commander").length;
        const avecDose = liste.filter(p => p.dose && a(p.id) && a(p.id).periodes.length);
        const histo = [
          ...comptages.filter(c => liste.some(p => c.quantites[p.id] != null)).map(c => ({ type: "comptage", ...c })),
          ...receptions.filter(x => liste.some(p => p.id === x.produitId)).map(x => ({ type: "reception", ...x })),
        ].sort((x, y) => y.date.localeCompare(x.date));
        return (
          <section className="recap stk-res" key={r}>
            <div className="recap-title stk-res-title">
              <span>{RESIDENCE_LIBELLE[r]}</span>
              {aCmd > 0 && <span className="pill warn">{aCmd} à commander</span>}
            </div>
            <div className="tbl-wrap"><table className="tbl tbl-cards stk-tbl stk-etat-tbl">
              <thead><tr><th>Article</th><th>Compté</th><th>Reçu depuis</th><th>Stock estimé</th><th>Besoin 30 j</th><th>À commander</th><th>Consommation</th></tr></thead>
              <tbody>
                {liste.map(p => {
                  const x = a(p.id);
                  const d = (x && x.compte) || dernierCompte(p.id);
                  const der = x && x.periodes.length ? x.periodes[x.periodes.length - 1] : null;
                  return (
                    <tr key={p.id} className={x && x.statut === "a_commander" ? "stk-alerte" : ""}>
                      <td className="card-title stk-article"><span>{p.nom}</span><span className="stk-desc">{p.unite}{p.dose ? ` · ${n(p.dose)} par personne et par réservation` : ""}</span></td>
                      <td data-label="Compté">{d ? `${n(d.stock)} le ${dateFr(d.date)}` : <span className="stk-desc">pas encore compté</span>}</td>
                      <td data-label="Reçu depuis">{x && x.recuDepuis ? n(x.recuDepuis) : null}</td>
                      <td data-label="Stock estimé">{x && x.compte ? <b>{n(x.stockEstime)}</b> : null}</td>
                      <td data-label="Besoin 30 j">{x && x.prevision ? `${n(x.prevision.besoin)} (${n(x.prevision.personnes)} pers.)` : null}</td>
                      <td data-label="À commander">{x && x.compte ? (x.aCommander > 0
                        ? <span className="pill warn">{n(x.aCommander)}{x.colis ? ` · ${n(x.colis)} colis` : ""}</span>
                        : <span className="pill ok">Suffisant</span>) : null}</td>
                      <td data-label="Consommation">{der && der.verdict && LIBELLE_VERDICT[der.verdict] ? (
                        <span className={`pill ${PILL_VERDICT[der.verdict]}`} title={`Du ${dateFr(der.du)} au ${dateFr(der.au)}`}>
                          {LIBELLE_VERDICT[der.verdict]}{pct(der.ecartRatio)}
                        </span>
                      ) : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>

            {avecDose.length > 0 && (
              <details className="stk-hist">
                <summary>Consommation réelle et prévue</summary>
                <div className="tbl-wrap"><table className="tbl tbl-cards stk-tbl">
                  <thead><tr><th>Article</th><th>Période</th><th>Personnes</th><th>Reçu</th><th>Prévu</th><th>Réel</th><th>Écart</th></tr></thead>
                  <tbody>
                    {avecDose.flatMap(p => [...a(p.id).periodes].reverse().map(per => (
                      <tr key={p.id + per.au}>
                        <td className="card-title">{p.nom}</td>
                        <td data-label="Période">{dateFr(per.du)} → {dateFr(per.au)}</td>
                        <td data-label="Personnes">{per.personnes != null ? `${n(per.personnes)} (${n(per.reservations)} résa.)` : null}</td>
                        <td data-label="Reçu">{per.recu ? n(per.recu) : null}</td>
                        <td data-label="Prévu">{per.prevu != null ? n(per.prevu) : null}</td>
                        <td data-label="Réel">{n(per.reel)}</td>
                        <td data-label="Écart">{per.verdict && LIBELLE_VERDICT[per.verdict]
                          ? <span className={`pill ${PILL_VERDICT[per.verdict]}`}>{per.ecart > 0 ? "+" : ""}{n(per.ecart)}{pct(per.ecartRatio)}</span> : null}</td>
                      </tr>
                    )))}
                  </tbody>
                </table></div>
              </details>
            )}

            {histo.length > 0 && (
              <details className="stk-hist">
                <summary>Comptages et livraisons ({histo.length})</summary>
                <ul className="stk-histo">
                  {histo.map(h => (
                    <li key={h.type + h.id}>
                      <span>{dateFr(h.date)} · {h.type === "comptage"
                        ? `état des stocks (${liste.filter(p => h.quantites[p.id] != null).length} articles)`
                        : `livraison : ${n(h.quantite)} ${(produits.find(p => p.id === h.produitId) || {}).nom || ""}`}
                        {h.par ? ` · ${h.par}` : ""}</span>
                      {admin && (
                        <button type="button" className={`ghost danger${aConfirmer === h.id ? " stk-confirm" : " icon-btn"}`} disabled={busy}
                          aria-label="Supprimer cette saisie"
                          onClick={() => confirmer(h.id, () => envoyerAdmin({ op: h.type === "comptage" ? "comptage_supprimer" : "reception_supprimer", id: h.id }, "Saisie supprimée."))}>
                          {aConfirmer === h.id ? "Confirmer ?" : "✕"}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        );
      })}
    </>
  );
}
