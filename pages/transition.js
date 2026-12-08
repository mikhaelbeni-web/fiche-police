// pages/transition.js
// Rapport de transition quotidien entre équipes de réception, remplace l'envoi
// de mail. Un rapport par jour, un bloc par résidence, 5 questions fixes.
// Le rapport du jour est modifiable ; les rapports passés sont verrouillés.

import { useState, useEffect } from "react";
import Head from "next/head";
import { RESIDENCES, QUESTIONS, emptyReport, today, yesterday, isLocked, hasAlert } from "../lib/shiftReport";
import CodeModal from "../components/CodeModal";
import { useCodeGate } from "../hooks/useCodeGate";
import { useIdentite } from "../components/Identite";
import { isFirebaseConfigured } from "../lib/firebaseApp";
import { loadFs, makePrefetch } from "../lib/firestoreClient";

// Même code que les autres suppressions sensibles de l'app. Frein volontaire
// côté navigateur, pas une vraie sécurité. Changeable via
// NEXT_PUBLIC_DELETE_PASSWORD sur Vercel.
const DELETE_PASSWORD = process.env.NEXT_PUBLIC_DELETE_PASSWORD || "2305";

function fmtFr(d) {
  if (!d) return "";
  const x = new Date(d + "T12:00:00");
  return isNaN(x) ? d : x.toLocaleDateString("fr-FR", { weekday: "long", day: "2-digit", month: "long", year: "numeric" });
}


// Rapports d'aujourd'hui et d'hier lus EN PARALLÈLE, et lancés dès le
// chargement du code de la page (voir makePrefetch).
async function fetchTwoDays(api) {
  const d0 = today(), d1 = yesterday();
  const [s0, s1] = await Promise.all([
    api.getDoc(api.doc(api.db, "shift_reports", d0)),
    api.getDoc(api.doc(api.db, "shift_reports", d1)),
  ]);
  return { d0, today: s0.exists() ? s0.data() : emptyReport(d0), yesterday: s1.exists() ? s1.data() : null };
}
const prefetch = makePrefetch(fetchTwoDays);
if (isFirebaseConfigured()) prefetch.start();

function Transition() {
  const { requestCode, codeModalProps } = useCodeGate(DELETE_PASSWORD, "Code requis pour cette suppression");
  const [ready, setReady] = useState(false);
  const [configured, setConfigured] = useState(true);
  const [fs, setFs] = useState(null);
  const [tab, setTab] = useState("jour"); // jour | hier | historique
  const [status, setStatus] = useState("");

  const [todayReport, setTodayReport] = useState(null);
  const [yesterdayReport, setYesterdayReport] = useState(null);
  const [allReports, setAllReports] = useState([]);
  const [selectedReport, setSelectedReport] = useState(null); // pour consultation détaillée depuis l'historique

  useEffect(() => {
    if (!isFirebaseConfigured()) { setConfigured(false); setReady(true); return; }
    let alive = true;
    (async () => {
      try {
        const dataP = prefetch.take();
        const api = await loadFs();
        if (!alive) return;
        setFs(api);
        let data = await dataP;
        // Page ouverte avant minuit, affichée après : relire les bons jours.
        if (data.d0 !== today()) data = await fetchTwoDays(api);
        if (!alive) return;
        setTodayReport(data.today);
        setYesterdayReport(data.yesterday);
      } catch (err) {
        if (alive) setStatus("Erreur Firestore : " + err.message);
      }
      if (alive) setReady(true);
    })();
    return () => { alive = false; };
  }, []);

  async function loadHistorique(api) {
    setStatus("Chargement de l'historique…");
    const snap = await api.getDocs(api.query(api.collection(api.db, "shift_reports"), api.orderBy("date", "desc")));
    setAllReports(snap.docs.map(d => d.data()));
    setStatus("");
  }

  async function saveReport(report) {
    try {
      setStatus("Enregistrement…");
      await fs.setDoc(fs.doc(fs.db, "shift_reports", report.date), report);
      setTodayReport(report);
      setStatus("Rapport enregistré.");
    } catch (err) { setStatus("Erreur : " + err.message); }
  }

  // Suppression protégée par code, réservée aux rapports verrouillés (hier /
  // historique) — jamais au rapport du jour en cours de rédaction.
  async function deleteReport(report) {
    if (!confirm(`Êtes-vous sûr de vouloir supprimer le rapport du ${fmtFr(report.date)} ?`)) return;
    requestCode(async () => {
      try {
        setStatus("Suppression…");
        await fs.deleteDoc(fs.doc(fs.db, "shift_reports", report.date));
        if (tab === "hier") setYesterdayReport(null);
        if (tab === "historique") {
          setSelectedReport(null);
          await loadHistorique(fs);
        }
        setStatus("Rapport supprimé.");
      } catch (err) { setStatus("Erreur : " + err.message); }
    });
  }

  function openTab(t) {
    setTab(t);
    setSelectedReport(null);
    if (t === "historique") loadHistorique(fs);
  }

  if (!ready) return <div className="menage-page"><div className="recap"><div className="empty-state">Chargement…</div></div></div>;
  if (!configured) {
    return (
      <>
        <div className="toolbar"><h1>Rapport de transition</h1></div>
        <div className="menage-page"><div className="recap">
          <div className="recap-title">Configuration Firebase requise</div>
          <p style={{ color: "var(--muted)", fontSize: 14 }}>Voir README-FIREBASE.md pour activer cet onglet.</p>
        </div></div>
      </>
    );
  }

  return (
    <>
      <Head><title>Rapport de transition</title></Head>
      <div className="toolbar transition-toolbar">
        <h1>Rapport de transition</h1>
        <div className="quick tabs">
          <button onClick={() => openTab("jour")} className={tab === "jour" ? "primary" : ""}>Aujourd&apos;hui</button>
          <button onClick={() => openTab("hier")} className={tab === "hier" ? "primary" : ""}>Rapport d&apos;hier</button>
          <button onClick={() => openTab("historique")} className={tab === "historique" ? "primary" : ""}>Historique</button>
        </div>
        <span className="status">{status}</span>
      </div>

      <div className="menage-page transition-page">
        <div className="recap">
          {tab === "jour" && todayReport && (
            <ReportForm report={todayReport} onSave={saveReport} locked={false} />
          )}
          {tab === "hier" && (
            yesterdayReport
              ? <ReportForm report={yesterdayReport} onSave={saveReport} locked={isLocked(yesterdayReport.date)} />
              : <div className="empty-state">Aucun rapport enregistré pour hier.</div>
          )}
          {tab === "historique" && !selectedReport && (
            <HistoriqueList reports={allReports} onSelect={setSelectedReport} onDelete={deleteReport} />
          )}
          {tab === "historique" && selectedReport && (
            <>
              <button onClick={() => setSelectedReport(null)} className="ghost transition-back" style={{ marginBottom: 12 }}>← Retour à la liste</button>
              <ReportForm report={selectedReport} onSave={saveReport} locked={isLocked(selectedReport.date)} />
            </>
          )}
        </div>
      </div>
      <CodeModal {...codeModalProps} />
    </>
  );
}

// ---- Formulaire d'un rapport (édition ou lecture seule si verrouillé) ----
// Connecté avec son code personnel : « Rédigé par » se remplit tout seul. Si une
// autre personne avait déjà commencé le rapport du jour, son prénom est gardé et
// celui de la personne connectée est ajouté (« Fatou, Karim »).
function avecAuteur(author, nom) {
  const noms = String(author || "").split(",").map(x => x.trim()).filter(Boolean);
  if (!nom || noms.includes(nom)) return noms.join(", ");
  return [...noms, nom].join(", ");
}

function ReportForm({ report, onSave, locked }) {
  const [draft, setDraft] = useState(report);
  useEffect(() => { setDraft(report); }, [report]);
  const { nom } = useIdentite();

  function setField(residence, key, value) {
    setDraft(d => ({
      ...d,
      residences: { ...d.residences, [residence]: { ...d.residences[residence], [key]: value } },
    }));
  }

  return (
    <>
      <div className="recap-head">
        <div>
          <div className="recap-title" style={{ textTransform: "capitalize" }}>{fmtFr(draft.date)}</div>
          <div className="recap-sub">{locked ? "Rapport verrouillé (jour passé) — lecture seule" : "Rapport du jour — modifiable jusqu'à minuit"}</div>
        </div>
      </div>

      {!locked && nom && (
        <div style={{ fontSize: 13, color: "var(--muted)", marginBottom: 14 }}>Rédigé par <strong>{avecAuteur(draft.author, nom)}</strong></div>
      )}
      {!locked && !nom && (
        <div className="linen-form-row" style={{ marginBottom: 14 }}>
          <label>Rédigé par <input type="text" value={draft.author || ""} onChange={e => setDraft({ ...draft, author: e.target.value })} placeholder="Prénom" style={{ width: 180 }} /></label>
        </div>
      )}
      {locked && draft.author && (
        <div style={{ fontSize: 13, color: "var(--muted)", marginBottom: 14 }}>Rédigé par <strong>{draft.author}</strong></div>
      )}

      {RESIDENCES.map(res => (
        <div className="resid" key={res}>
          <div className="resid-head"><span className="resid-name">{res}</span></div>
          <div style={{ padding: "10px 4px" }}>
            {QUESTIONS.map(q => (
              <div key={q.key} className="transition-q" style={{ marginBottom: 12 }}>
                <div className="transition-q-label" style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", marginBottom: 4 }}>{q.label}</div>
                {locked ? (
                  <div className="transition-q-text" style={{ fontSize: 14, padding: "4px 0" }}>{draft.residences[res]?.[q.key] || <span className="t-muted">—</span>}</div>
                ) : (
                  <div className="transition-answer" style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
                    <textarea
                      value={draft.residences[res]?.[q.key] || ""}
                      onChange={e => setField(res, q.key, e.target.value)}
                      rows={1}
                      style={{ flex: 1, resize: "vertical" }}
                    />
                    {q.quickNon && (
                      <button onClick={() => setField(res, q.key, "Non")} type="button" style={{ fontSize: 12 }}>Non</button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}

      {!locked && (
        <button className="primary transition-save" onClick={() => onSave(nom ? { ...draft, author: avecAuteur(draft.author, nom) } : draft)}>Enregistrer le rapport</button>
      )}
    </>
  );
}

// ---- Liste historique de tous les rapports, avec badge d'alerte ----
function HistoriqueList({ reports, onSelect, onDelete }) {
  return (
    <>
      <div className="recap-head">
        <div>
          <div className="recap-title">Historique des rapports</div>
          <div className="recap-sub">🔴 rapport avec un point signalé · 🟢 journée sans anomalie déclarée</div>
        </div>
      </div>
      <div className="tbl-wrap"><table className="tbl tbl-cards transition-tbl">
        <thead>
          <tr><th>Date</th><th>Rédigé par</th><th className="c">État</th><th></th></tr>
        </thead>
        <tbody>
          {reports.map(r => (
            <tr key={r.date}>
              <td className="card-title" style={{ textTransform: "capitalize" }}>{fmtFr(r.date)}</td>
              <td data-label="Rédigé par">{r.author || "—"}</td>
              <td data-label="État" className="c">{hasAlert(r) ? "🔴" : "🟢"}</td>
              <td className="transition-actions" style={{ whiteSpace: "nowrap" }}>
                <button onClick={() => onSelect(r)} className="ghost">Consulter</button>
                <button onClick={() => onDelete(r)} className="ghost danger icon-btn" title="Supprimer" aria-label="Supprimer">✕</button>
              </td>
            </tr>
          ))}
          {reports.length === 0 && <tr><td colSpan={4} className="empty-state">Aucun rapport enregistré.</td></tr>}
        </tbody>
      </table></div>
    </>
  );
}

export default function TransitionPage() {
  return <Transition />;
}
