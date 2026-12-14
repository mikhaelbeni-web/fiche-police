// pages/sinistres.js
// Suivi des sinistres et réclamations clients jusqu'à leur clôture, en UNE liste :
//   - les réclamations repérées chaque matin dans Gmail (collection "reclamations_gmail") ;
//   - les dossiers saisis à la main (collection "sinistres").
// Chaque dossier ouvert a une prochaine étape datée ; la liste les classe par urgence
// (nouveaux messages des clients, nouveaux sans réponse, en retard, aujourd'hui, à confirmer,
// plus tard). La fiche (panneau à droite sur ordinateur, plein écran sur téléphone) porte le
// journal des échanges et les gestes du suivi (components/suivi/FicheDossier.js).
// Règles communes : lib/suivi.js. Aucune donnée existante n'est migrée : les anciens champs
// (traite, problemeRegle…) sont relus tels quels.

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import Head from "next/head";
import { useRouter } from "next/router";
import CodeModal from "../components/CodeModal";
import { useCodeGate } from "../hooks/useCodeGate";
import { useIdentite } from "../components/Identite";
import { getCurrentStaff } from "../lib/staff";
import {
  RECLAMATIONS_COLLECTION, ReclamationInfos, PLATEFORMES, plateformeLabel, fmtFr, parseMontant,
} from "../components/ReclamationsGmail";
import FicheDossier, { canalDossier, badgeEtat } from "../components/suivi/FicheDossier";
import ChampsEtape, { etapeInitiale, erreursEtape } from "../components/suivi/ChampsEtape";
import {
  GROUPES, ISSUE_LABEL, ATTENTE_TEXTE, aujourdhui, groupeDossier, comparerDossiers, chiffresSuivi, dateEffective,
  ecartJours, dateCourte, jourDe, quandTexte, trierJournal, extrait, sansAccents, nouvelleEntree, debutDossier,
  etapeAffichee, rattachesParPrincipal, idsRattaches,
} from "../lib/suivi";
import { patchClore, patchAnnulerCloture, texteCloture, patchSeparer, patchAnnulerSeparer } from "../lib/suiviEcriture";
import { declencherSync, signalerMajSuivi } from "../lib/suiviClient";

const DELETE_PASSWORD = process.env.NEXT_PUBLIC_DELETE_PASSWORD || "2305";
const COLL = { gmail: RECLAMATIONS_COLLECTION, sinistre: "sinistres" };
const PREFIXE = { gmail: "g", sinistre: "s" };

function statutPlateforme(s) { return s.statutPlateforme || s.statutBooking || "non_ouvert"; }

// Signaler les changements au menu (pastille) et à la Check-list.
function signalerMaj() {
  signalerMajSuivi("appli");
}

function heureCourte(iso) {
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
}

function Sinistres() {
  const router = useRouter();
  const { nom } = useIdentite();
  const { requestCode, codeModalProps } = useCodeGate(DELETE_PASSWORD, "Code requis pour cette suppression");
  const [ready, setReady] = useState(false);
  const [configured, setConfigured] = useState(true);
  const [fs, setFs] = useState(null);
  const [sinistres, setSinistres] = useState([]);
  const [reclamations, setReclamations] = useState([]);
  const [vue, setVue] = useState("ouverts"); // ouverts | clos | tout
  const [q, setQ] = useState("");
  const [canal, setCanal] = useState("tous");
  const [sel, setSel] = useState(null); // { kind: "gmail"|"sinistre"|"new", id? }
  const [toast, setToast] = useState(null); // { msg, kind, annuler? }
  const [sync, setSync] = useState({ etat: "attente" });
  const toastTimer = useRef(null);
  const sheetRef = useRef(null);
  const today = aujourdhui();
  const par = nom || getCurrentStaff() || "";

  const notify = useCallback((msg, kind = "ok", annuler = null) => {
    setToast({ msg, kind, annuler });
    clearTimeout(toastTimer.current);
    // Une erreur reste affichée jusqu'à ce qu'on la ferme.
    if (kind !== "bad") toastTimer.current = setTimeout(() => setToast(null), annuler ? 8000 : 4000);
  }, []);

  const charger = useCallback(async (api, quoi = ["gmail", "sinistre"]) => {
    const lire = async kind => {
      const champ = kind === "gmail" ? "dateRecu" : "date";
      const snap = await api.getDocs(api.query(api.collection(api.db, COLL[kind]), api.orderBy(champ, "desc")));
      return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    };
    const [g, s] = await Promise.all([
      quoi.includes("gmail") ? lire("gmail") : null,
      quoi.includes("sinistre") ? lire("sinistre") : null,
    ]);
    if (g) setReclamations(g);
    if (s) setSinistres(s);
  }, []);

  // Passage de l'automatisme (messages Hostaway, dates de suivi) : le serveur décide s'il le fait.
  // S'il a écrit, l'événement « suivi:maj » (source "auto") fait relire la liste (effet plus bas).
  const lancerSync = useCallback(async (force = false) => {
    setSync(s => ({ ...s, etat: "encours" }));
    const r = await declencherSync({ force, ignorerDelai: true });
    if (!r || !r.ok) { setSync({ etat: "indispo" }); return; }
    setSync({ etat: "ok", derniere: r.derniere, resultat: r.resultat, saute: r.saute });
  }, []);

  useEffect(() => {
    (async () => {
      const { isFirebaseConfigured } = await import("../lib/firebase");
      if (!isFirebaseConfigured()) { setConfigured(false); setReady(true); return; }
      const { db } = await import("../lib/firebase");
      const m = await import("../lib/firestoreTrace");
      const api = {
        db, collection: m.collection, doc: m.doc, getDocs: m.getDocs, addDoc: m.addDoc, updateDoc: m.updateDoc,
        deleteDoc: m.deleteDoc, query: m.query, orderBy: m.orderBy,
        fv: { arrayUnion: m.arrayUnion, arrayRemove: m.arrayRemove, deleteField: m.deleteField },
      };
      setFs(api);
      try { await charger(api); } catch (e) { notify("Lecture impossible : " + e.message, "bad"); }
      setReady(true);
      lancerSync();
    })();
  }, [charger, lancerSync, notify]);

  // L'automatisme (lancé ici ou par le menu) a ajouté des messages ou des dates : on relit.
  useEffect(() => {
    if (!fs) return undefined;
    function surMaj(e) {
      if (e.detail && e.detail.source === "auto") charger(fs).catch(() => {});
    }
    window.addEventListener("suivi:maj", surMaj);
    return () => window.removeEventListener("suivi:maj", surMaj);
  }, [fs, charger]);

  // Lien direct vers un dossier (?dossier=g:<id> ou s:<id>), depuis la Check-list par exemple.
  useEffect(() => {
    const v = String(router.query.dossier || "");
    const m = v.match(/^([gs]):(.+)$/);
    if (m) setSel({ kind: m[1] === "g" ? "gmail" : "sinistre", id: m[2] });
  }, [router.query.dossier]);

  function ouvrir(next) {
    setSel(next);
    const query = next && next.id ? { dossier: `${PREFIXE[next.kind]}:${next.id}` } : {};
    router.replace({ pathname: "/sinistres", query }, undefined, { shallow: true }).catch(() => {});
  }

  // Fiche ouverte : on repart du haut, et sur téléphone la liste derrière ne défile plus.
  useEffect(() => {
    if (sheetRef.current) sheetRef.current.scrollTop = 0;
    document.body.classList.toggle("sx-lock", !!sel);
    return () => document.body.classList.remove("sx-lock");
  }, [sel?.kind, sel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    function onKey(e) { if (e.key === "Escape" && sel) ouvrir(null); }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // Écriture dans un dossier : renvoie true, ou le message d'erreur (affiché dans le formulaire).
  function ecrireDans(kind, id) {
    return async function ecrire(patch, { msg = "Enregistré.", annuler = null, msgAnnule = "Annulé : le dossier est rouvert comme avant." } = {}) {
      try {
        await fs.updateDoc(fs.doc(fs.db, COLL[kind], id), patch);
      } catch (err) {
        return "Enregistrement impossible : " + (err && err.message ? err.message : "erreur inconnue") + ". Vérifie la connexion et réessaie.";
      }
      try { await charger(fs, [kind]); } catch { /* relu au prochain geste */ }
      signalerMaj();
      notify(msg, "ok", annuler ? async () => {
        setToast(null);
        const r = await ecrireDans(kind, id)(annuler, { msg: msgAnnule });
        if (r !== true) notify(r, "bad");
      } : null);
      return true;
    };
  }

  async function creerDossier(payload) {
    try {
      const ref = await fs.addDoc(fs.collection(fs.db, "sinistres"), { ...payload, createdAt: new Date().toISOString() });
      await charger(fs, ["sinistre"]);
      signalerMaj();
      notify(`Dossier créé. Prochaine étape le ${dateCourte(payload.suiviLe)}.`);
      return ref.id;
    } catch (err) { notify("Création impossible : " + err.message, "bad"); return null; }
  }

  async function pasUneReclamation(r) {
    const maintenant = new Date();
    const clos = { le: maintenant.toISOString(), par, issue: "sans_suite", verifs: { probleme: "sans_objet", argent: "sans_objet", plateforme: "sans_objet" }, comment: "Pas une réclamation" };
    const entree = nouvelleEntree({ type: "cloture", canal: "interne", par, maintenant, sens: "interne", texte: texteCloture(clos) });
    const res = await ecrireDans("gmail", r.id)(patchClore({ kind: "gmail", doc: r, clos, entree, pasUneReclamation: true }, fs.fv),
      { msg: "Classée : pas une réclamation.", annuler: patchAnnulerCloture({ kind: "gmail", doc: r, entree }, fs.fv) });
    if (res !== true) notify(res, "bad");
  }

  // Réclamation regroupée par erreur avec le dossier d'un même client : elle redevient un dossier
  // à part, avec sa date de suivi d'avant, et ne sera plus jamais regroupée automatiquement.
  async function separer(principal, m) {
    const entree = nouvelleEntree({
      type: "separation", canal: "interne", par, sens: "interne",
      texte: "Séparée du dossier où elle avait été regroupée automatiquement (même client) : suivie à part.",
    });
    const res = await ecrireDans("gmail", m.id)(patchSeparer({ doc: m, entree, par, today }, fs.fv), {
      msg: "Réclamation séparée : elle redevient un dossier à part.",
      msgAnnule: "Annulé : la réclamation est de nouveau regroupée.",
      annuler: patchAnnulerSeparer({ doc: m, principalId: principal.id, entree, today }, fs.fv),
    });
    if (res !== true) notify(res, "bad");
  }

  function supprimerSinistre(s) {
    if (!confirm(`Supprimer le dossier de ${s.client} (${s.motif}) ? Cette action est définitive.`)) return;
    requestCode(async () => {
      try {
        await fs.deleteDoc(fs.doc(fs.db, "sinistres", s.id));
        await charger(fs, ["sinistre"]);
        signalerMaj();
        ouvrir(null);
        notify("Dossier supprimé.");
      } catch (err) { notify("Suppression impossible : " + err.message, "bad"); }
    });
  }

  // ---- Liste ----
  // Les réclamations d'un même client rattachées à un dossier principal (regroupement fait par
  // l'automatisme, lib/suivi.js) n'ont pas de ligne à elles : elles vivent dans sa fiche.
  const rattaches = useMemo(() => rattachesParPrincipal(reclamations), [reclamations]);
  const membresIds = useMemo(() => idsRattaches(rattaches), [rattaches]);
  const estRattachee = useCallback(r => membresIds.has(r.id), [membresIds]);
  const dossiers = useMemo(() => [
    ...reclamations.filter(doc => !estRattachee(doc)).map(doc => ({ kind: "gmail", doc, membres: rattaches.get(doc.id) || [] })),
    ...sinistres.map(doc => ({ kind: "sinistre", doc, membres: [] })),
  ].map(x => ({
    ...x,
    key: `${x.kind}:${x.doc.id}`,
    g: groupeDossier(x.doc, x.kind, today),
    canal: canalDossier(x.kind, x.doc),
    search: sansAccents([x.doc.client, x.doc.logement, x.doc.residence, x.doc.appartement, x.doc.reservation,
      x.doc.resume, x.doc.motif, x.doc.motifSuggere, x.doc.note, x.doc.etape && x.doc.etape.quoi,
      ...x.membres.map(m => m.resume)].join(" ")),
  })), [reclamations, sinistres, today, rattaches, estRattachee]);

  const chiffres = useMemo(() => chiffresSuivi(dossiers, today), [dossiers, today]);
  const canalOk = it => canal === "tous" || it.canal === canal || (canal === "autre" && !PLATEFORMES.some(p => p.value === it.canal));
  const qn = sansAccents(q.trim());
  const filtres = dossiers.filter(it => canalOk(it) && (!qn || it.search.includes(qn)));
  const ouverts = filtres.filter(it => it.g !== "clos");
  const clos = filtres.filter(it => it.g === "clos").sort(comparerDossiers("clos", today));
  const tout = [...filtres].sort((a, b) => debutDossier(b.doc, b.kind).localeCompare(debutDossier(a.doc, a.kind)));
  const nbOuverts = dossiers.filter(it => it.g !== "clos").length;
  const nomMois = new Date(today + "T12:00:00").toLocaleDateString("fr-FR", { month: "long" });

  const selBrut = sel && sel.kind !== "new"
    ? (sel.kind === "gmail" ? reclamations.find(r => r.id === sel.id) : sinistres.find(s => s.id === sel.id))
    : null;
  // Lien vers une réclamation rattachée (Check-list, ancien lien) : on ouvre son dossier principal.
  const selDoc = selBrut && sel.kind === "gmail" && estRattachee(selBrut)
    ? reclamations.find(r => r.id === selBrut.rattacheA)
    : selBrut;
  const selMembres = selDoc && sel.kind === "gmail" ? (rattaches.get(selDoc.id) || []) : [];

  if (!ready) return <div className="menage-page"><div className="recap"><div className="empty-state">Chargement…</div></div></div>;
  if (!configured) {
    return (
      <>
        <div className="toolbar"><h1>Sinistres</h1></div>
        <div className="menage-page"><div className="recap">
          <div className="recap-title">Configuration Firebase requise</div>
          <p style={{ color: "var(--muted)", fontSize: 14 }}>Voir README-FIREBASE.md pour activer cet onglet.</p>
        </div></div>
      </>
    );
  }

  const ligne = it => (
    <LigneDossier key={it.key} it={it} today={today} selected={!!selDoc && sel.kind === it.kind && selDoc.id === it.doc.id}
      onOpen={() => ouvrir({ kind: it.kind, id: it.doc.id })} />
  );

  return (
    <>
      <Head><title>Sinistres</title></Head>
      <div className="toolbar sin-toolbar">
        <h1>Sinistres</h1>
        <button className="primary" onClick={() => ouvrir({ kind: "new" })}>+ Nouveau dossier</button>
      </div>

      <div className={`sx-page sv-page ${sel ? "has-sel" : ""}`}>
        <div className="sx-main">
          <div className="sx-kpis" role="status" aria-atomic="true">
            <div className={`sx-kpi ${chiffres.aFaire ? "hot" : ""}`}><b>{chiffres.aFaire}</b><span>à faire aujourd&apos;hui</span></div>
            <div className={`sx-kpi ${chiffres.enRetard ? "hot" : ""}`}><b>{chiffres.enRetard}</b><span>en retard</span></div>
            <div className="sx-kpi"><b>{nbOuverts}</b><span>dossiers ouverts</span></div>
            <div className="sx-kpi"><b>{chiffres.closMois}</b><span>clos en {nomMois}{chiffres.delaiMoyen != null ? ` · ${String(chiffres.delaiMoyen).replace(".", ",")} j en moyenne` : ""}</span></div>
          </div>

          <SyncStatut sync={sync} onForcer={() => lancerSync(true)} />

          <div className="sx-bar">
            <div className="sx-seg" role="tablist" aria-label="Filtrer par état">
              {[["ouverts", "Ouverts"], ["clos", "Clos"], ["tout", "Tout"]].map(([v, l]) => (
                <button key={v} role="tab" aria-selected={vue === v} className={vue === v ? "on" : ""} onClick={() => setVue(v)}>
                  {l}{v === "ouverts" && <span className="sv-seg-n">{nbOuverts}</span>}
                </button>
              ))}
            </div>
            <div className="sx-search">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
              <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Client, logement, n° de résa, motif…" aria-label="Rechercher" />
            </div>
            <select value={canal} onChange={e => setCanal(e.target.value)} aria-label="Filtrer par canal">
              <option value="tous">Tous canaux</option>
              {PLATEFORMES.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
          </div>

          {vue === "ouverts" && (
            ouverts.length === 0 ? (
              <div className="sx-empty">
                {qn || canal !== "tous" ? "Aucun dossier ouvert sur cette recherche." : "Aucun dossier ouvert : tout est clos."}
                <div><button type="button" className="sx-btn" onClick={() => ouvrir({ kind: "new" })}>+ Nouveau dossier</button></div>
              </div>
            ) : GROUPES.map(gr => {
              const its = ouverts.filter(it => it.g === gr.value).sort(comparerDossiers(gr.value, today));
              if (!its.length) return null;
              return (
                <section key={gr.value} aria-label={gr.label}>
                  <h2 className={`sv-grp g-${gr.value}`}>{gr.label} · {its.length}</h2>
                  {its.map(ligne)}
                </section>
              );
            })
          )}
          {vue === "clos" && (
            <>
              <h2 className="sv-grp">{clos.length} dossier(s) clos</h2>
              {clos.length === 0 && <div className="sx-empty">Aucun dossier clos sur cette recherche.</div>}
              {clos.map(ligne)}
            </>
          )}
          {vue === "tout" && (
            <>
              <h2 className="sv-grp">{tout.length} dossier(s)</h2>
              {tout.length === 0 && <div className="sx-empty">Aucun dossier sur cette recherche.</div>}
              {tout.map(ligne)}
            </>
          )}
        </div>

        <aside className={`sx-panel ${sel ? "open" : ""}`} aria-label="Fiche du dossier">
          {sel && <div className="sx-backdrop" onClick={() => ouvrir(null)} />}
          <div className="sx-sheet" ref={sheetRef}>
            {sel ? (
              <>
                <div className="sx-sheet-head">
                  <span>{sel.kind === "new" ? "Nouveau dossier" : sel.kind === "gmail" ? "Réclamation Gmail" : "Dossier saisi à la main"}</span>
                  <button type="button" className="sx-close" onClick={() => ouvrir(null)} aria-label="Fermer la fiche">✕</button>
                </div>
                {sel.kind === "new" && (
                  <NouveauDossier today={today} par={par}
                    onSave={async payload => { const id = await creerDossier(payload); if (id) ouvrir({ kind: "sinistre", id }); }}
                    onCancel={() => ouvrir(null)} />
                )}
                {sel.kind !== "new" && selDoc && (
                  <FicheDossier key={`${sel.kind}:${selDoc.id}`} kind={sel.kind} doc={selDoc} today={today} par={par} fv={fs.fv}
                    ecrire={ecrireDans(sel.kind, selDoc.id)}
                    membres={selMembres} onSeparer={m => separer(selDoc, m)}
                    onPasUneReclamation={sel.kind === "gmail" ? () => pasUneReclamation(selDoc) : null}
                    infos={sel.kind === "gmail" ? (
                      <ReclamationInfos key={selDoc.id} r={selDoc}
                        onSave={(patch, msg) => ecrireDans("gmail", selDoc.id)(patch, { msg })}
                        onOpenSinistre={id => ouvrir({ kind: "sinistre", id })} />
                    ) : (
                      <SinistreInfos key={selDoc.id} s={selDoc}
                        onUpdate={(patch, msg) => ecrireDans("sinistre", selDoc.id)(patch, { msg })}
                        onDelete={() => supprimerSinistre(selDoc)}
                        onOpenReclamation={id => ouvrir({ kind: "gmail", id })} />
                    )} />
                )}
                {sel.kind !== "new" && !selDoc && <div className="sx-empty">Ce dossier n&apos;existe plus.</div>}
              </>
            ) : (
              <div className="sx-placeholder">Choisis un dossier dans la liste pour voir son journal, noter un échange ou le clore.</div>
            )}
          </div>
        </aside>
      </div>

      {toast && (
        <div className={`sx-toast ${toast.kind}`} role={toast.kind === "bad" ? "alert" : "status"} aria-live="polite">
          <span>{toast.msg}</span>
          {toast.annuler && <button type="button" className="sv-toast-btn" onClick={toast.annuler}>Annuler</button>}
          {toast.kind === "bad" && <button type="button" className="sv-toast-btn" onClick={() => setToast(null)} aria-label="Fermer le message">✕</button>}
        </div>
      )}
      <CodeModal {...codeModalProps} />
    </>
  );
}

// ---- État de l'automatisme ----
function SyncStatut({ sync, onForcer }) {
  if (sync.etat === "attente") return null;
  let txt;
  if (sync.etat === "encours") txt = "Lecture des messages Hostaway…";
  else if (sync.etat === "indispo") txt = "Lecture automatique des messages Hostaway indisponible pour le moment.";
  else {
    const r = sync.resultat || {};
    const nb = !sync.saute && r.entrees ? ` · ${r.entrees} nouveau${r.entrees > 1 ? "x" : ""} message${r.entrees > 1 ? "s" : ""} ajouté${r.entrees > 1 ? "s" : ""} aux journaux` : "";
    const rg = !sync.saute && r.regroupes ? ` · ${r.regroupes} réclamation${r.regroupes > 1 ? "s" : ""} regroupée${r.regroupes > 1 ? "s" : ""} avec le dossier du même client` : "";
    txt = `Messages Hostaway lus à ${heureCourte(sync.derniere)}${nb}${rg}.`;
    if (r.erreurs && r.erreurs.length) txt += ` ${r.erreurs[0]}`;
  }
  return (
    <div className="sv-sync" role="status">
      <span>{txt}</span>
      {sync.etat !== "encours" && <button type="button" className="sx-linkbtn" onClick={onForcer}>Vérifier maintenant</button>}
    </div>
  );
}

// ---- Ligne de la liste ----
function LigneDossier({ it, today, selected, onOpen }) {
  const { doc, kind, g } = it;
  const eff = dateEffective(doc, kind, today);
  const retard = ecartJours(eff, today);
  let quand;
  let suite;
  const motif = doc.resume || doc.motif || doc.motifSuggere || "";
  switch (g) {
    case "message": {
      const m = trierJournal(doc.journal || []).filter(e => e.auto && e.sens === "client").pop();
      quand = retard > 0 ? `message sans suite depuis ${retard} j` : "nouveau message";
      suite = !m ? "Nouveau message du client"
        : m.type === "regroupement"
          ? `Nouvelle réclamation du même client${m.motif ? ` : « ${extrait(m.motif, 100)} »` : ""}`
          : `Le client a écrit : « ${extrait(m.texte, 110)} »`;
      break;
    }
    case "nouveau":
      quand = retard > 0 ? `sans réponse depuis ${retard} j` : "reçu aujourd'hui";
      suite = `Première réponse au client${motif ? ` · ${extrait(motif, 90)}` : ""}`;
      break;
    case "confirmer":
      quand = retard > 0 ? `à confirmer depuis ${retard} j` : "à confirmer";
      suite = `Traitée${doc.traiteLe ? ` le ${fmtFr(doc.traiteLe)}` : ""} avant le suivi : c'est réglé ?${motif ? ` · ${extrait(motif, 70)}` : ""}`;
      break;
    case "clos":
      quand = doc.clos ? `clos le ${dateCourte(jourDe(doc.clos.le))}` : "clos";
      suite = doc.clos ? `${ISSUE_LABEL[doc.clos.issue] || "Clos"}${doc.clos.comment ? ` · ${extrait(doc.clos.comment, 80)}` : ""}` : (motif ? extrait(motif, 100) : "Clos avant le suivi");
      break;
    default: {
      const et = etapeAffichee(doc);
      quand = quandTexte(eff, today);
      suite = et ? `${et.quoi}${et.attente ? ` · ${ATTENTE_TEXTE[et.attente]}` : ""}` : "Aucune étape fixée : à planifier";
    }
  }
  const lieu = kind === "gmail" ? doc.logement : [doc.residence, doc.appartement].filter(Boolean).join(" ");
  const etat = badgeEtat(doc, kind, today).txt;
  const nb = it.membres && it.membres.length ? it.membres.length + 1 : 0;
  return (
    <button type="button" className={`sv-row g-${g} ${selected ? "sel" : ""}`} onClick={onOpen} aria-current={selected || undefined}
      aria-label={`${doc.client || "Client inconnu"}${nb ? `, ${nb} réclamations regroupées` : ""}, ${etat}. ${suite}`}>
      <span className="sv-r-who"><b>{doc.client || "Client inconnu"}</b>{nb > 0 && <span className="sx-b info sv-r-nb">{nb} réclamations</span>}<span className="sv-r-meta">{[lieu, plateformeLabel(it.canal)].filter(Boolean).map(x => ` · ${x}`).join("")}</span></span>
      {/* En rouge dès que la date est passée, quel que soit le groupe : c'est ce que compte
          le chiffre « en retard » du haut de page et de la pastille du menu. */}
      <span className={`sv-r-when g-${g}${g !== "clos" && g !== "plus_tard" && retard > 0 ? " late" : ""}`}>{quand}</span>
      <span className="sv-r-next"><span aria-hidden="true">{g === "clos" ? "✓" : "→"}</span><span>{suite}</span></span>
    </button>
  );
}

// ---- Montant, plateforme et infos d'un dossier saisi à la main ----
function SinistreInfos({ s, onUpdate, onDelete, onOpenReclamation }) {
  const c = canalDossier("sinistre", s);
  const direct = c === "direct";
  const st = statutPlateforme(s);
  const init = () => ({ motif: s.motif || "", montant: s.montant ?? "", note: s.note || "", date: s.date || "" });
  const [f, setF] = useState(init);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = f.motif !== (s.motif || "") || String(f.montant ?? "") !== String(s.montant ?? "") || f.note !== (s.note || "") || f.date !== (s.date || "");

  async function enregistrer() {
    const m = parseMontant(f.montant);
    if (!f.motif.trim()) { setErr("La cause est obligatoire."); return; }
    if (m != null && (isNaN(m) || m < 0)) { setErr("Montant invalide."); return; }
    setErr(""); setBusy(true);
    const r = await onUpdate({ motif: f.motif.trim(), montant: m, note: f.note.trim(), date: f.date || s.date }, "Modifications enregistrées.");
    setBusy(false);
    if (r !== true) setErr(r || "Enregistrement impossible.");
  }

  return (
    <div className="sx-form">
      {s.reclamationId && (
        <p className="sx-d-link"><button type="button" className="sx-linkbtn" onClick={() => onOpenReclamation(s.reclamationId)}>Voir la réclamation Gmail liée ›</button></p>
      )}
      {!direct && (
        <>
          <div className="sx-fld">
            <div className="sx-lbl">Dossier sur {plateformeLabel(c)}</div>
            <div className="sx-chips">
              {[["non_ouvert", "Pas ouvert"], ["ouvert", "Ouvert"], ["ferme", "Fermé"]].map(([v, l]) => (
                <button type="button" key={v} className={`sx-chip ${st === v ? "on" : ""}`} aria-pressed={st === v}
                  onClick={() => st !== v && onUpdate({ statutPlateforme: v }, `Dossier ${plateformeLabel(c)} : ${l.toLowerCase()}.`)}>{l}</button>
              ))}
            </div>
          </div>
          <label className="sx-check">
            <input type="checkbox" checked={!!s.reponseRapide} onChange={e => onUpdate({ reponseRapide: e.target.checked }, "Enregistré.")} />
            Répondu rapidement à la plateforme
          </label>
        </>
      )}
      <div className="sx-fld">
        <label className="sx-lbl" htmlFor={`sm-${s.id}`}>Cause / motif</label>
        <textarea id={`sm-${s.id}`} rows={2} value={f.motif} onChange={e => setF({ ...f, motif: e.target.value })} />
      </div>
      <div className="sx-2col">
        <div className="sx-fld">
          <label className="sx-lbl" htmlFor={`sa-${s.id}`}>Montant remboursé (€)</label>
          <input id={`sa-${s.id}`} inputMode="decimal" value={f.montant ?? ""} onChange={e => setF({ ...f, montant: e.target.value })} />
        </div>
        <div className="sx-fld">
          <label className="sx-lbl" htmlFor={`sd-${s.id}`}>Date du signalement</label>
          <input id={`sd-${s.id}`} type="date" value={f.date} onChange={e => setF({ ...f, date: e.target.value })} />
        </div>
      </div>
      <div className="sx-fld">
        <label className="sx-lbl" htmlFor={`sn-${s.id}`}>Note <span className="sx-opt">(facultatif)</span></label>
        <textarea id={`sn-${s.id}`} rows={2} value={f.note} onChange={e => setF({ ...f, note: e.target.value })} />
      </div>
      {err && <div className="sx-err" role="alert">{err}</div>}
      {dirty && (
        <div className="sx-foot">
          <button type="button" className="sx-btn" onClick={() => { setF(init()); setErr(""); }} disabled={busy}>Annuler</button>
          <button type="button" className="sx-btn pri" onClick={enregistrer} disabled={busy}>{busy ? "Enregistrement…" : "Enregistrer"}</button>
        </div>
      )}
      <button type="button" className="sx-delete" onClick={onDelete}>Supprimer ce dossier…</button>
    </div>
  );
}

// ---- Nouveau dossier (saisi à la main) ----
const GERE = [
  { value: "booking", label: "Booking" },
  { value: "airbnb", label: "Airbnb" },
  { value: "expedia", label: "Expedia" },
  { value: "autre", label: "Autre plateforme" },
  { value: "direct", label: "En direct" },
];

function NouveauDossier({ today, par, onSave, onCancel }) {
  const [clientMode, setClientMode] = useState("hostaway"); // hostaway | manuel
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState([]);
  const [searchMsg, setSearchMsg] = useState("");
  const [picked, setPicked] = useState(null);
  const [manualClient, setManualClient] = useState("");
  const [motif, setMotif] = useState("");
  const [montant, setMontant] = useState("");
  const [gere, setGere] = useState("booking");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(today);
  const [fait, setFait] = useState("");
  const [etape, setEtape] = useState(() => etapeInitiale({ quoi: "", attente: "nous", jours: 1, today }));
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const timer = useRef(null);

  function onQuery(v) {
    setQuery(v);
    setPicked(null);
    clearTimeout(timer.current);
    if (v.trim().length < 2) { setResults([]); setSearchMsg(""); return; }
    timer.current = setTimeout(() => runSearch(v.trim()), 300);
  }

  async function runSearch(qq) {
    setSearching(true);
    try {
      const res = await fetch(`/api/reservation-search?q=${encodeURIComponent(qq)}`);
      const d = await res.json();
      if (!res.ok) { setSearchMsg("Erreur de recherche : " + (d.error || res.status)); setResults([]); }
      else { setResults(d.items || []); setSearchMsg((d.items || []).length ? "" : "Aucune réservation trouvée. Vérifie l'orthographe ou passe en saisie libre."); }
    } catch (err) { setSearchMsg("Erreur : " + err.message); }
    setSearching(false);
  }

  function pick(r) {
    setPicked(r); setResults([]); setErrs(e => ({ ...e, client: "" }));
    const ch = (r.channel || "").toLowerCase();
    setGere(ch.includes("airbnb") ? "airbnb" : ch.includes("booking") ? "booking" : ch.includes("expedia") ? "expedia" : "autre");
  }

  async function submit() {
    const client = clientMode === "hostaway" ? (picked?.client || "") : manualClient.trim();
    const m = parseMontant(montant);
    const e = erreursEtape(etape, today);
    if (!client) e.client = clientMode === "hostaway" ? "Choisis une réservation dans la liste." : "Saisis le nom du client.";
    if (!motif.trim()) e.motif = "La cause est obligatoire.";
    if (m != null && (isNaN(m) || m < 0)) e.montant = "Montant invalide.";
    setErrs(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    const maintenant = new Date();
    const canalEntree = ["booking", "airbnb", "expedia"].includes(gere) ? gere : "telephone";
    const journal = fait.trim()
      ? [nouvelleEntree({ type: "action", canal: canalEntree, texte: fait, par, maintenant })]
      : [];
    await onSave({
      date,
      clientMode,
      client,
      residence: picked?.residence || "",
      appartement: picked?.appartement || "",
      unitNumber: picked?.unitNumber || "",
      arrivee: picked?.arrivee || "",
      depart: picked?.depart || "",
      reservation: picked?.reservation || "",
      motif: motif.trim(),
      montant: m,
      origine: gere === "direct" ? "direct" : "plateforme",
      canal: gere === "direct" ? null : gere,
      problemeRegle: false,
      reponseRapide: false,
      statutPlateforme: "non_ouvert",
      note: note.trim(),
      journal,
      etape: { quoi: etape.quoi.trim(), attente: etape.attente },
      suiviLe: etape.suiviLe,
      creePar: par || "",
    });
    setBusy(false);
  }

  return (
    <div className="sx-detail sx-form">
      <div className="sx-fld">
        <div className="sx-lbl">Client</div>
        <div className="sx-chips">
          <button type="button" className={`sx-chip ${clientMode === "hostaway" ? "on" : ""}`} aria-pressed={clientMode === "hostaway"} onClick={() => setClientMode("hostaway")}>Chercher une réservation</button>
          <button type="button" className={`sx-chip ${clientMode === "manuel" ? "on" : ""}`} aria-pressed={clientMode === "manuel"} onClick={() => { setClientMode("manuel"); setPicked(null); setResults([]); }}>Saisie libre</button>
        </div>
      </div>

      {clientMode === "hostaway" ? (
        <div className="sx-fld">
          <label className="sx-lbl" htmlFor="sf-q">Nom du client</label>
          {picked ? (
            <div className="sx-picked">
              <div><b>{picked.client}</b><br /><small>{picked.residence} {picked.appartement} · {fmtFr(picked.arrivee)} → {fmtFr(picked.depart)} · {picked.channel}</small></div>
              <button type="button" className="sx-btn" onClick={() => { setPicked(null); setQuery(""); }}>Changer</button>
            </div>
          ) : (
            <>
              <input id="sf-q" type="search" value={query} onChange={e => onQuery(e.target.value)} placeholder="Au moins 2 lettres du nom" autoComplete="off" />
              {searching && <div className="sx-hint">Recherche…</div>}
              {searchMsg && <div className="sx-hint">{searchMsg}</div>}
              {results.length > 0 && (
                <div className="sx-results" role="listbox">
                  {results.map((r, i) => (
                    <button type="button" key={i} className="sx-result" onClick={() => pick(r)}>
                      <b>{r.client}</b> · {r.residence} {r.appartement}
                      <small>{fmtFr(r.arrivee)} → {fmtFr(r.depart)} · {r.channel}</small>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
          {picked && <div className="sx-hint">Les messages Hostaway de cette réservation seront lus automatiquement.</div>}
          {errs.client && <div className="sx-err" role="alert">{errs.client}</div>}
        </div>
      ) : (
        <div className="sx-fld">
          <label className="sx-lbl" htmlFor="sf-c">Nom du client</label>
          <input id="sf-c" value={manualClient} onChange={e => { setManualClient(e.target.value); setErrs(x => ({ ...x, client: "" })); }} />
          {errs.client && <div className="sx-err" role="alert">{errs.client}</div>}
        </div>
      )}

      <div className="sx-fld">
        <label className="sx-lbl" htmlFor="sf-m">Problème signalé <span className="sx-req">(obligatoire)</span></label>
        <input id="sf-m" value={motif} onChange={e => { setMotif(e.target.value); setErrs(x => ({ ...x, motif: "" })); }} />
        <div className="sx-hint">Exemples : chauffage en panne, ménage insuffisant.</div>
        {errs.motif && <div className="sx-err" role="alert">{errs.motif}</div>}
      </div>

      <div className="sx-2col">
        <div className="sx-fld">
          <label className="sx-lbl" htmlFor="sf-d">Date du signalement</label>
          <input id="sf-d" type="date" value={date} onChange={e => setDate(e.target.value)} />
        </div>
        <div className="sx-fld">
          <label className="sx-lbl" htmlFor="sf-a">Montant remboursé (€) <span className="sx-opt">(si déjà connu)</span></label>
          <input id="sf-a" inputMode="decimal" value={montant} onChange={e => { setMontant(e.target.value); setErrs(x => ({ ...x, montant: "" })); }} />
          {errs.montant && <div className="sx-err" role="alert">{errs.montant}</div>}
        </div>
      </div>

      <div className="sx-fld">
        <div className="sx-lbl">Géré</div>
        <div className="sx-chips">
          {GERE.map(g => (
            <button type="button" key={g.value} className={`sx-chip ${gere === g.value ? "on" : ""}`} aria-pressed={gere === g.value} onClick={() => setGere(g.value)}>{g.label}</button>
          ))}
        </div>
        {picked && <div className="sx-hint">Déduit de la réservation, modifiable.</div>}
      </div>

      <div className="sx-fld">
        <label className="sx-lbl" htmlFor="sf-f">Ce qui a déjà été dit ou fait <span className="sx-opt">(facultatif, première ligne du journal)</span></label>
        <textarea id="sf-f" rows={2} value={fait} onChange={e => setFait(e.target.value)} placeholder="Ex. : excuses, radiateur d'appoint apporté, technicien demandé" />
      </div>

      <ChampsEtape id="sf-e" valeur={etape} onChange={v => { setEtape(v); setErrs(x => ({ ...x, quoi: "", suiviLe: "", attente: "" })); }} erreurs={errs} today={today} />

      <div className="sx-fld">
        <label className="sx-lbl" htmlFor="sf-n">Note <span className="sx-opt">(facultatif)</span></label>
        <input id="sf-n" value={note} onChange={e => setNote(e.target.value)} />
      </div>

      <div className="sx-foot">
        <button type="button" className="sx-btn" onClick={onCancel} disabled={busy}>Annuler</button>
        <button type="button" className="sx-btn pri" onClick={submit} disabled={busy}>{busy ? "Enregistrement…" : "Enregistrer le dossier"}</button>
      </div>
    </div>
  );
}

export default function SinistresPage() {
  return <Sinistres />;
}
