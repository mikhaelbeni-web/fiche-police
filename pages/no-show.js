// pages/no-show.js
// Onglet « No show » : le lendemain, vérifier que chaque client arrivé la veille a bien
// activé le code de sa réservation sur la serrure (Nuki à Villiers, Lantiez et Deep 02 ;
// igloohome dans le reste de Belleville). Lecture seule : voir pages/api/no-show.js.
// Aucun code n'est affiché sur cette page.
import { useState, useEffect, useCallback } from "react";
import Head from "next/head";

const KEY_KEY = "hostaway_api_key";
const ACCOUNT_KEY = "hostaway_account";

const PILL = { ok: "ok", alerte: "bad", introuvable: "bad", tentative: "bad", "a-verifier": "warn", "sans-code": "warn", erreur: "warn" };
const ALERTES = new Set(["alerte", "introuvable", "tentative"]);

function parisDay(offset = 0) {
  const d = new Date(Date.now() + offset * 86400000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function fmtFr(d) {
  const x = new Date(d + "T12:00:00");
  return isNaN(x) ? d : x.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
}
function fmtHeure(iso) {
  const x = new Date(iso);
  return isNaN(x) ? "" : x.toLocaleString("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(":", "h");
}

function NoShow() {
  const [date, setDate] = useState("");
  const [creds, setCreds] = useState({ account: "", key: "" });
  const [data, setData] = useState(null);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [seulementAlertes, setSeulementAlertes] = useState(false);

  const [pret, setPret] = useState(false);
  useEffect(() => {
    setDate(parisDay(-1));
    setCreds({ account: localStorage.getItem(ACCOUNT_KEY) || "", key: localStorage.getItem(KEY_KEY) || "" });
    setPret(true);
  }, []);

  // Sans « refresh » : résultat de la vérification automatique du matin s'il existe.
  const verifier = useCallback(async (d, c, refresh = false) => {
    setLoading(true); setData(null);
    setStatus(refresh ? "Lecture des serrures… (jusqu'à une minute)" : "Chargement…");
    try {
      const headers = c.account && c.key ? { "x-hostaway-account": c.account, "x-hostaway-key": c.key } : {};
      const r = await fetch(`/api/no-show?date=${d}${refresh ? "&refresh=1" : ""}`, { headers });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setData(j);
      setStatus(`${j.source === "automatique" ? "Vérification automatique" : "Vérifié"} le ${fmtHeure(j.verifieLe)}`);
    } catch (e) {
      setStatus("Erreur : " + e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (pret && date) verifier(date, creds); }, [pret, date, creds, verifier]);

  const lignes = (data?.resultats || []).filter(r => !seulementAlertes || r.statut !== "ok");
  const groupes = [];
  for (const r of lignes) {
    let g = groupes.find(x => x.residence === r.residence);
    if (!g) { g = { residence: r.residence, items: [] }; groupes.push(g); }
    g.items.push(r);
  }
  const nbOk = (data?.resultats || []).filter(r => r.statut === "ok").length;
  const nbAVoir = (data?.resultats || []).filter(r => !ALERTES.has(r.statut) && r.statut !== "ok").length;

  return (
    <>
      <Head><title>No show — codes des serrures</title></Head>
      <div className="toolbar">
        <h1>No show</h1>
        <div className="quick">
          <button onClick={() => setDate(parisDay(-1))}>Hier</button>
          <button onClick={() => setDate(parisDay(0))}>Aujourd&apos;hui</button>
        </div>
        <div className="field">
          <label>Arrivées du</label>
          <input type="date" value={date} max={parisDay(0)} onChange={e => setDate(e.target.value)} />
        </div>
        <button onClick={() => verifier(date, creds, true)} disabled={loading || !date}>↻ Revérifier maintenant</button>
        <label className="ns-filtre"><input type="checkbox" checked={seulementAlertes} onChange={e => setSeulementAlertes(e.target.checked)} /> Masquer les codes activés</label>
        <span className="status">{status}</span>
      </div>

      <div className="menage-page ns-page">
        <div className="recap">
          <div className="recap-head">
            <div>
              <div className="recap-title">{date ? `Clients arrivés le ${fmtFr(date)}` : "No show"}</div>
              <div className="recap-sub">Le code de la réservation (Hostaway) a-t-il été utilisé sur la serrure depuis le jour d&apos;arrivée ? Nuki : Villiers, Lantiez, Deep 02 · igloohome : reste de Belleville. Vérifié automatiquement chaque matin vers 9h (arrivées de la veille). Lecture seule, aucun code affiché.</div>
              {data?.journeeEnCours && <div className="recap-sub ns-encours">Journée en cours : des clients peuvent encore arriver ce soir.</div>}
            </div>
            {data && (
              <div className="recap-total">
                <div className="n" style={{ color: data.alertes ? "var(--bad)" : "var(--ok)" }}>{data.alertes}</div>
                <div className="l">alerte{data.alertes > 1 ? "s" : ""}</div>
                <div className="maj">{nbOk} activé{nbOk > 1 ? "s" : ""} · {nbAVoir} à vérifier · {data.total} arrivée{data.total > 1 ? "s" : ""}</div>
              </div>
            )}
          </div>

          {loading && <div className="empty-state">Lecture de Hostaway, Nuki et igloohome…</div>}
          {data && !loading && data.total === 0 && <div className="empty-state">Aucune arrivée ce jour-là.</div>}
          {data && !loading && data.total > 0 && lignes.length === 0 && <div className="empty-state">Tous les codes ont été activés.</div>}

          {groupes.map(g => (
            <div className="resid" key={g.residence}>
              <div className="resid-head">
                <span className="resid-name">{g.residence}</span>
                <span className="resid-count">{g.items.length} arrivée{g.items.length > 1 ? "s" : ""}</span>
              </div>
              <div className="tbl-wrap"><table className="tbl tbl-cards ns-tbl">
                <thead>
                  <tr>
                    <th>N°</th>
                    <th>Client</th>
                    <th>OTA</th>
                    <th>Serrure</th>
                    <th>Résultat</th>
                    <th>Détail</th>
                  </tr>
                </thead>
                <tbody>
                  {g.items.map(r => (
                    <tr key={r.reservationId + ":" + r.appartementId} className={ALERTES.has(r.statut) ? "ns-alerte" : ""}>
                      <td className="apt" data-label="N°">{r.appartement}</td>
                      <td data-label="Client">{r.client}<div className="card-meta">{r.arrivee} → {r.depart}</div></td>
                      <td data-label="OTA">{r.ota}</td>
                      <td data-label="Serrure">{r.systeme}{r.serrure ? <div className="card-meta">{r.serrure}</div> : null}</td>
                      <td data-label="Résultat"><span className={`pill ${PILL[r.statut] || "info"}`}>{r.libelle}</span></td>
                      <td data-label="Détail" className="ns-detail">{r.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

export default function NoShowPage() {
  return <NoShow />;
}
