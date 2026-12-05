// pages/stocks.js
// Gestion des stocks : consommables et petit équipement à commander, par résidence.
// Tout le personnel consulte ; seul l'admin (mot de passe admin, session de 5 h,
// voir lib/adminAuth.js) ajoute, modifie ou supprime. Le contrôle est fait par le
// serveur (/api/admin/stocks) : masquer les boutons ne sert qu'à l'affichage.
import Head from "next/head";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { adminSessionExpiry } from "../lib/adminAuth";
import StocksEtat from "../components/StocksEtat";
import { useEcheance, echeanceDepuisServeur } from "../hooks/useEcheance";
import {
  RESIDENCES, RESIDENCE_LIBELLE, STATUTS, STATUT_LIBELLE, STATUTS_EN_COURS, dateFr, dateIso,
} from "../lib/stocks";

export function getServerSideProps(ctx) {
  const exp = adminSessionExpiry(ctx.req);
  ctx.res.setHeader("Cache-Control", "no-store");
  return { props: { adminExpiresAt: exp || 0, serverNowMs: Date.now() } };
}

const PILL = { a_commander: "warn", commande: "info", recu: "ok", archive: "" };
const ORDRE = Object.fromEntries(STATUTS.map((s, i) => [s.id, i]));
const VIDE = { residence: "Belleville", article: "", description: "", quantite: "", dateCommande: "", dateLivraison: "", statut: "a_commander", note: "" };

function aujourdhui() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function heure(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}h${String(d.getMinutes()).padStart(2, "0")}`;
}
function quantiteConseillee(p, x) {
  return `${x.aCommander} ${p.unite}${x.colis ? ` (${x.colis} colis de ${p.parColis})` : ""}`;
}

// Tri des anciennes lignes : date ISO la plus récente d'abord, textes libres ensuite.
const cleDate = a => (dateIso(a.dateCommande) || dateIso(a.dateLivraison) || "");

export default function Stocks({ adminExpiresAt, serverNowMs }) {
  const echeance = useMemo(() => echeanceDepuisServeur(adminExpiresAt, serverNowMs), [adminExpiresAt, serverNowMs]);
  const [admin, setAdmin] = useState(Boolean(adminExpiresAt));
  const [articles, setArticles] = useState(null);
  const [etat, setEtat] = useState({ produits: [], comptages: [], receptions: [] });
  const [vue, setVue] = useState("etat");
  const [analyse, setAnalyse] = useState(null);
  const [analyseErreur, setAnalyseErreur] = useState("");
  const [erreur, setErreur] = useState("");
  const [statut, setStatut] = useState("");
  const [filtre, setFiltre] = useState("toutes");
  const [recherche, setRecherche] = useState("");
  const [form, setForm] = useState(null); // { id|null, ...champs }
  const [busy, setBusy] = useState(false);
  const [aConfirmer, setAConfirmer] = useState(null);
  const formRef = useRef(null);

  // Fin de la session admin (5 h après la connexion) : la page repasse en lecture seule.
  useEcheance(admin ? echeance : null, () => { setAdmin(false); setForm(null); setStatut("Session admin terminée : la liste est en lecture seule."); });

  useEffect(() => {
    let annule = false;
    (async () => {
      try {
        const r = await fetch("/api/stocks", { headers: { Accept: "application/json" } });
        const d = await r.json().catch(() => ({}));
        if (annule) return;
        if (!r.ok) { setErreur(d.error || `Lecture impossible (HTTP ${r.status}).`); return; }
        setArticles(d.articles || []);
        setEtat({ produits: d.produits || [], comptages: d.comptages || [], receptions: d.receptions || [] });
      } catch {
        if (!annule) setErreur("Erreur réseau : liste non chargée.");
      }
    })();
    return () => { annule = true; };
  }, []);

  useEffect(() => {
    if (form && formRef.current) formRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [form && form.id, Boolean(form)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Recalcul de l'état (stock estimé, besoins, écarts) à chaque saisie.
  const cleEtat = JSON.stringify([etat.produits, etat.comptages.map(c => [c.id, c.quantites]), etat.receptions.map(r => r.id)]);
  useEffect(() => {
    if (!articles) return undefined;
    let annule = false;
    (async () => {
      setAnalyseErreur("");
      try {
        const acc = window.localStorage.getItem("hostaway_account") || "";
        const key = window.localStorage.getItem("hostaway_api_key") || "";
        const r = await fetch("/api/stocks-analyse", { headers: acc && key ? { "x-hostaway-account": acc, "x-hostaway-key": key } : {} });
        const d = await r.json().catch(() => ({}));
        if (annule) return;
        if (!r.ok) { setAnalyseErreur(d.error || `Calcul impossible (HTTP ${r.status}).`); return; }
        setAnalyse(d);
      } catch {
        if (!annule) setAnalyseErreur("Erreur réseau : calcul des stocks non chargé.");
      }
    })();
    return () => { annule = true; };
  }, [cleEtat, Boolean(articles)]); // eslint-disable-line react-hooks/exhaustive-deps

  const envoyerPersonnel = (operation, message) => envoyer(operation, message, "/api/stocks");

  async function envoyer(operation, message, url = "/api/admin/stocks") {
    setBusy(true);
    setStatut("Enregistrement…");
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(operation),
      });
      if (r.status === 401) { setStatut("Session terminée : recharge la page et ressaisis le code d'accès."); return false; }
      if (r.status === 404) {
        setAdmin(false); setForm(null);
        setStatut("Session admin terminée : reconnecte-toi pour modifier.");
        return false;
      }
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.ok === false) { setStatut("Erreur : " + (d.error || `HTTP ${r.status}`)); return false; }
      setArticles(d.articles);
      if (d.produits) setEtat({ produits: d.produits, comptages: d.comptages || [], receptions: d.receptions || [] });
      setStatut(message);
      return true;
    } catch {
      setStatut("Erreur réseau : rien n'a été enregistré.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  function ouvrirAjout() {
    setForm({ ...VIDE, id: null, residence: RESIDENCES.includes(filtre) ? filtre : "Belleville" });
  }
  function ouvrirModif(a) {
    setForm({ ...VIDE, ...a });
  }
  async function enregistrer(e) {
    e.preventDefault();
    if (busy || !form) return;
    if (!form.article.trim()) { setStatut("Indique le nom de l'article."); return; }
    const { id, majLe, ...champs } = form; // eslint-disable-line no-unused-vars
    const ok = await envoyer(id ? { op: "modifier", id, article: champs } : { op: "ajouter", article: champs },
      id ? "Article modifié." : "Article ajouté.");
    if (ok) setForm(null);
  }
  function changerStatut(a, s) {
    const champs = { statut: s };
    if (s === "commande" && !a.dateCommande) champs.dateCommande = aujourdhui();
    envoyer({ op: "modifier", id: a.id, article: champs }, `${a.article} : ${STATUT_LIBELLE[s]}.`);
  }
  function supprimer(a) {
    if (aConfirmer !== a.id) {
      setAConfirmer(a.id);
      setTimeout(() => setAConfirmer(c => (c === a.id ? null : c)), 4000);
      return;
    }
    setAConfirmer(null);
    envoyer({ op: "supprimer", id: a.id }, `${a.article} supprimé.`);
  }

  const residencesAffichees = filtre === "toutes" ? RESIDENCES : [filtre];
  const q = recherche.trim().toLowerCase();
  const correspond = a => !q || `${a.article} ${a.description} ${a.note} ${a.quantite}`.toLowerCase().includes(q);

  const parResidence = useMemo(() => {
    const out = {};
    for (const r of RESIDENCES) out[r] = { enCours: [], anciens: [] };
    for (const a of articles || []) {
      if (!correspond(a)) continue;
      (STATUTS_EN_COURS.includes(a.statut) ? out[a.residence].enCours : out[a.residence].anciens).push(a);
    }
    for (const r of RESIDENCES) {
      out[r].enCours.sort((x, y) => ORDRE[x.statut] - ORDRE[y.statut] || x.article.localeCompare(y.article, "fr"));
      out[r].anciens.sort((x, y) => ORDRE[x.statut] - ORDRE[y.statut] || cleDate(y).localeCompare(cleDate(x)));
    }
    return out;
  }, [articles, q]); // eslint-disable-line react-hooks/exhaustive-deps

  function ligne(a) {
    return (
      <tr key={a.id}>
        <td className="card-title stk-article">
          <span>{a.article}</span>
          {a.description && <span className="stk-desc">{a.description}</span>}
        </td>
        <td data-label="Quantité">{a.quantite || null}</td>
        <td data-label="Commandé le">{dateFr(a.dateCommande) || null}</td>
        <td data-label="Livraison">{dateFr(a.dateLivraison) || null}</td>
        <td data-label="Statut" className="stk-statut">
          {admin ? (
            <select value={a.statut} disabled={busy} onChange={e => changerStatut(a, e.target.value)} aria-label={`Statut de ${a.article}`}>
              {STATUTS.map(s => <option key={s.id} value={s.id}>{s.libelle}</option>)}
            </select>
          ) : (
            <span className={`pill ${PILL[a.statut]}`}>{STATUT_LIBELLE[a.statut]}</span>
          )}
        </td>
        <td data-label="Note" className="card-full">{a.note || null}</td>
        {admin && (
          <td className="stk-actions">
            <button type="button" className="ghost" onClick={() => ouvrirModif(a)} disabled={busy}>Modifier</button>
            <button type="button" className={`ghost danger${aConfirmer === a.id ? " stk-confirm" : " icon-btn"}`} onClick={() => supprimer(a)} disabled={busy}
              title="Supprimer" aria-label={aConfirmer === a.id ? `Confirmer la suppression de ${a.article}` : `Supprimer ${a.article}`}>
              {aConfirmer === a.id ? "Confirmer ?" : "✕"}
            </button>
          </td>
        )}
      </tr>
    );
  }

  function tableau(liste) {
    return (
      <div className="tbl-wrap"><table className="tbl tbl-cards stk-tbl">
        <thead>
          <tr>
            <th>Article</th><th>Quantité</th><th>Commandé le</th><th>Livraison</th><th>Statut</th><th>Note</th>
            {admin && <th></th>}
          </tr>
        </thead>
        <tbody>{liste.map(ligne)}</tbody>
      </table></div>
    );
  }

  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }));

  // Articles sous le besoin ou le seuil, d'après l'état des stocks calculé.
  const enCoursNoms = new Set((articles || []).filter(x => STATUTS_EN_COURS.includes(x.statut)).map(x => `${x.residence}|${x.article.toLowerCase()}`));
  const suggestions = etat.produits
    .filter(p => residencesAffichees.includes(p.residence))
    .map(p => ({ p, x: analyse && analyse.analyses ? analyse.analyses[p.id] : null }))
    .filter(({ x }) => x && x.statut === "a_commander")
    .map(o => ({ ...o, deja: enCoursNoms.has(`${o.p.residence}|${o.p.nom.toLowerCase()}`) }));

  return (
    <>
      <Head><title>Gestion des stocks</title></Head>
      <div className="toolbar stk-toolbar">
        <h1>Gestion des stocks</h1>
        <div className="field">
          <label>Vue</label>
          <select value={vue} onChange={e => { setVue(e.target.value); setForm(null); }}>
            <option value="etat">État des stocks</option>
            <option value="commandes">Commandes</option>
          </select>
        </div>
        <div className="field">
          <label>Résidence</label>
          <select value={filtre} onChange={e => setFiltre(e.target.value)}>
            <option value="toutes">Toutes</option>
            {RESIDENCES.map(r => <option key={r} value={r}>{RESIDENCE_LIBELLE[r]}</option>)}
          </select>
        </div>
        {vue === "commandes" && <div className="field">
          <label>Rechercher</label>
          <input type="search" value={recherche} onChange={e => setRecherche(e.target.value)} placeholder="article, note…" />
        </div>}
        {admin ? (
          <>
            {vue === "commandes" && <button className="primary" onClick={ouvrirAjout} disabled={busy}>+ Ajouter un article</button>}
            {echeance && <span className="stk-admin">Mode admin jusqu'à {heure(echeance)}</span>}
          </>
        ) : (
          <Link href="/codes/admin/connexion?retour=/stocks" className="stk-lock">🔒 Modifier</Link>
        )}
        <span className="status" role="status">{statut}</span>
      </div>

      <div className="menage-page stk-page">
        {form && (
          <div className="recap">
            <form className="linen-form" ref={formRef} onSubmit={enregistrer}>
              <div className="form-title">{form.id ? "Modifier l'article" : "Nouvel article"}</div>
              <div className="linen-form-row">
                <label>Résidence
                  <select value={form.residence} onChange={set("residence")}>
                    {RESIDENCES.map(r => <option key={r} value={r}>{RESIDENCE_LIBELLE[r]}</option>)}
                  </select>
                </label>
                <label>Article <input type="text" value={form.article} onChange={set("article")} autoFocus maxLength={120} /></label>
                <label>Description <input type="text" value={form.description} onChange={set("description")} placeholder="marque, taille…" maxLength={200} /></label>
                <label>Quantité <input type="text" value={form.quantite} onChange={set("quantite")} placeholder="ex. 5 cartons" maxLength={80} /></label>
              </div>
              <div className="linen-form-row">
                <label>Statut
                  <select value={form.statut} onChange={e => {
                    const s = e.target.value;
                    setForm(f => ({ ...f, statut: s, dateCommande: s === "commande" && !f.dateCommande ? aujourdhui() : f.dateCommande }));
                  }}>
                    {STATUTS.map(s => <option key={s.id} value={s.id}>{s.libelle}</option>)}
                  </select>
                </label>
                <DateChamp label="Commandé le" value={form.dateCommande} onChange={v => setForm(f => ({ ...f, dateCommande: v }))} />
                <DateChamp label="Livraison" value={form.dateLivraison} onChange={v => setForm(f => ({ ...f, dateLivraison: v }))} />
                <label className="stk-note">Note <input type="text" value={form.note} onChange={set("note")} maxLength={200} /></label>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button className="primary" type="submit" disabled={busy}>Enregistrer</button>
                <button type="button" onClick={() => setForm(null)}>Annuler</button>
              </div>
            </form>
          </div>
        )}

        {erreur && <div className="recap"><div className="gate-err">{erreur}</div></div>}
        {!erreur && !articles && <div className="recap"><div className="empty-state">Chargement…</div></div>}

        {articles && vue === "etat" && (
          <StocksEtat etat={etat} analyse={analyse} analyseErreur={analyseErreur} admin={admin} busy={busy}
            envoyerPersonnel={envoyerPersonnel} envoyerAdmin={envoyer} residences={residencesAffichees}
            aujourdhui={(analyse && analyse.aujourdhui) || aujourdhui()} />
        )}

        {articles && vue === "commandes" && suggestions.length > 0 && (
          <section className="recap stk-res">
            <div className="recap-title stk-res-title"><span>À commander d'après l'état des stocks</span></div>
            <div className="tbl-wrap"><table className="tbl tbl-cards stk-tbl">
              <thead><tr><th>Article</th><th>Résidence</th><th>Stock estimé</th><th>Quantité conseillée</th>{admin && <th></th>}</tr></thead>
              <tbody>
                {suggestions.map(({ p, x, deja }) => (
                  <tr key={p.id}>
                    <td className="card-title">{p.nom}</td>
                    <td data-label="Résidence">{RESIDENCE_LIBELLE[p.residence]}</td>
                    <td data-label="Stock estimé">{x.stockEstime}</td>
                    <td data-label="Quantité conseillée">{quantiteConseillee(p, x)}</td>
                    {admin && (
                      <td className="stk-actions">
                        {deja ? <span className="stk-desc">déjà dans la liste</span> : (
                          <button type="button" className="ghost" disabled={busy}
                            onClick={() => envoyer({ op: "ajouter", article: { residence: p.residence, article: p.nom, quantite: quantiteConseillee(p, x), statut: "a_commander" } }, `${p.nom} ajouté à la commande.`)}>
                            + Ajouter à la commande
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table></div>
          </section>
        )}

        {articles && vue === "commandes" && residencesAffichees.map(r => {
          const { enCours, anciens } = parResidence[r];
          const nb = s => enCours.filter(a => a.statut === s).length;
          return (
            <section className="recap stk-res" key={r}>
              <div className="recap-title stk-res-title">
                <span>{RESIDENCE_LIBELLE[r]}</span>
                <span className="stk-compte">
                  {nb("a_commander") > 0 && <span className="pill warn">{nb("a_commander")} à commander</span>}
                  {nb("commande") > 0 && <span className="pill info">{nb("commande")} commandé{nb("commande") > 1 ? "s" : ""}</span>}
                </span>
              </div>
              {enCours.length ? tableau(enCours) : <div className="empty-state">Rien à commander.</div>}
              {anciens.length > 0 && (
                <details className="stk-hist">
                  <summary>Reçus et anciennes listes ({anciens.length})</summary>
                  {tableau(anciens)}
                </details>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}

// Date de l'Excel parfois écrite en texte libre (« 10 fev ») : on la garde telle
// quelle tant qu'on ne choisit pas une vraie date dans le calendrier.
function DateChamp({ label, value, onChange }) {
  const libre = value && !dateIso(value);
  return (
    <label>{label}
      <input type="date" value={dateIso(value)} onChange={e => onChange(e.target.value)} />
      {libre && <span className="stk-libre">Actuellement : {value}</span>}
    </label>
  );
}
