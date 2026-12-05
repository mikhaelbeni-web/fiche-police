// pages/menage.js
import { useState, useEffect, useCallback } from "react";
import Head from "next/head";
import { isDepartureMoved, isNoShowHidden } from "../lib/apartments";

const KEY_KEY = "hostaway_api_key";
const ACCOUNT_KEY = "hostaway_account";
// Heures de départ annoncées par les clients (messagerie Hostaway, Gmail),
// écrites chaque matin par la routine 9h. Doc ID = id Hostaway de la résa.
const HEURES_COLLECTION = "heures_depart";

// Date du jour en heure locale (Paris) : toISOString() donnait la date UTC,
// donc la veille entre minuit et 1 h / 2 h, et « Ce mois-ci » commençait le 31 du mois précédent.
function isoDay(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
function fmtFr(d) {
  if (!d) return "";
  const x = new Date(d + "T12:00:00");
  return isNaN(x) ? d : x.toLocaleDateString("fr-FR");
}

function Menage() {
  const today = isoDay(new Date());
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [residence, setResidence] = useState("__all__");
  const [data, setData] = useState(null);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [creds, setCreds] = useState({ account: "", key: "" });
  const [extraMenages, setExtraMenages] = useState([]);
  const [hiddenMenages, setHiddenMenages] = useState([]);
  const [heures, setHeures] = useState({});

  useEffect(() => {
    const a = window.localStorage.getItem(ACCOUNT_KEY) || "";
    const k = window.localStorage.getItem(KEY_KEY) || "";
    setCreds({ account: a, key: k });
  }, []);

  // Ménages supplémentaires ajoutés depuis /linge (Firebase) — doivent apparaître
  // dans la liste opérationnelle du jour, pas seulement dans les coûts.
  // Ménages no-show masqués depuis /linge : ne doivent apparaître nulle part
  // (ni ici, ni dans les coûts) — le ménage n'a jamais eu lieu.
  useEffect(() => {
    (async () => {
      const { isFirebaseConfigured } = await import("../lib/firebase");
      if (!isFirebaseConfigured()) return;
      const { db } = await import("../lib/firebase");
      const { collection, getDocs, query, orderBy } = await import("../lib/firestoreTrace");
      const snap = await getDocs(query(collection(db, "extra_menages"), orderBy("date", "desc")));
      setExtraMenages(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      const snapH = await getDocs(query(collection(db, "menages_masques"), orderBy("date", "desc")));
      setHiddenMenages(snapH.docs.map(d => ({ id: d.id, ...d.data() })));
    })();
  }, []);

  const load = useCallback(async (f, t, acc, key) => {
    if (!acc || !key) { setStatus("Identifiants Hostaway manquants — configure-les sur la page Fiches."); return; }
    setLoading(true);
    setStatus("Chargement…");
    try {
      const res = await fetch(`/api/departures?from=${f}&to=${t}`, {
        headers: { "x-hostaway-account": acc, "x-hostaway-key": key },
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Erreur");
      setData(d);
      setStatus(`${d.total} ménage(s) sur la période`);
    } catch (err) {
      setStatus("Erreur : " + err.message);
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (creds.account && creds.key) load(from, to, creds.account, creds.key);
  }, [from, to, creds, load]);

  const loadHeures = useCallback(async (f, t) => {
    try {
      const { isFirebaseConfigured, db } = await import("../lib/firebase");
      if (!isFirebaseConfigured()) return;
      const { collection, getDocs, query, where } = await import("../lib/firestoreTrace");
      const snap = await getDocs(query(collection(db, HEURES_COLLECTION), where("date", ">=", f), where("date", "<=", t)));
      const byId = {};
      snap.forEach(d => { byId[d.id] = d.data(); });
      setHeures(byId);
    } catch {
      setHeures({});
    }
  }, []);

  useEffect(() => { loadHeures(from, to); }, [from, to, loadHeures]);

  // Heure annoncée par le client, seulement si elle concerne bien ce départ.
  function heureDe(it) {
    if (!it.reservationId) return "";
    const h = heures[it.reservationId];
    if (!h || (h.date && h.date !== (it.depart || "").slice(0, 10))) return "";
    return h.heure || "";
  }

  const derniereMaj = Object.values(heures)
    .map(h => h.majLe || "")
    .sort()
    .pop();

  function setToday() { setFrom(today); setTo(today); }
  function setTomorrow() {
    const t = isoDay(new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + 1));
    setFrom(t); setTo(t);
  }
  function setWeek() {
    setFrom(today);
    setTo(isoDay(new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + 6)));
  }

  const groups = (data?.groups || []).filter(
    g => residence === "__all__" || g.residence === residence
  );

  // Ménages supplémentaires dans la plage de dates et la résidence sélectionnées,
  // marqués distinctement (badge + motif) mais comptés avec les autres.
  const extraFiltered = extraMenages.filter(e => {
    if (residence !== "__all__" && e.residence !== residence) return false;
    if (e.date < from || e.date > to) return false;
    return !isNoShowHidden(e, hiddenMenages);
  });

  const byResidence = {};
  for (const g of groups) {
    // Un départ dont le ménage a été décalé à une autre date ne doit plus
    // apparaître ici : il est déplacé, pas dupliqué. Un no-show masqué depuis
    // /linge ne doit plus apparaître ici non plus : le ménage n'a jamais eu lieu.
    const visibles = g.items.filter(it => !isDepartureMoved(it, extraMenages) && !isNoShowHidden(it, hiddenMenages));
    byResidence[g.residence] = { residence: g.residence, items: visibles, count: visibles.length };
  }
  for (const e of extraFiltered) {
    if (!byResidence[e.residence]) byResidence[e.residence] = { residence: e.residence, items: [], count: 0 };
    // Si l'appartement a DÉJÀ un départ ce jour-là (cas d'une réservation
    // scindée par Hostaway : la vraie date de fin coïncide avec un départ
    // naturel), on fusionne dedans plutôt que d'ajouter une seconde ligne
    // pour le même appartement le même jour.
    const list = byResidence[e.residence].items;
    const existing = e.type === "decale"
      ? list.find(it => !it.extra && it.unitNumber === e.unitNumber && (it.depart || "").slice(0, 10) === (e.date || "").slice(0, 10))
      : null;
    if (existing) {
      existing.extra = true;
      existing.motif = e.motif;
      existing.extraType = e.type;
      existing.datePrevue = e.datePrevue;
      existing.mergedDecale = true; // repère visuel : doublon évité ici
    } else {
      byResidence[e.residence].items.push({
        unitNumber: e.unitNumber, appartement: e.appartement, depart: e.date,
        client: null, extra: true, motif: e.motif, extraType: e.type, datePrevue: e.datePrevue,
      });
      byResidence[e.residence].count += 1;
    }
  }
  const mergedGroups = Object.values(byResidence).sort((a, b) => a.residence.localeCompare(b.residence));
  const shownTotal = mergedGroups.reduce((s, g) => s + g.count, 0);

  function downloadCSV() {
    const rows = [["Résidence", "N°", "Appartement", "Date de départ", "Heure annoncée", "Client", "Note", "Réservation"]];
    for (const g of mergedGroups) {
      for (const it of g.items) {
        const note = it.extra
          ? (it.extraType === "decale"
              ? `Ménage décalé (prévu le ${fmtFr(it.datePrevue)}) : ${it.motif}`
              : `Ménage supplémentaire : ${it.motif}`)
          : "";
        rows.push([g.residence, it.unitNumber, it.appartement, fmtFr(it.depart), heureDe(it), it.client || "", note, it.reservation || ""]);
      }
    }
    const csv = rows
      .map(r => r.map(c => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";"))
      .join("\r\n");
    // BOM UTF-8 pour Excel
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const label = from === to ? from : `${from}_${to}`;
    a.download = `menages_${label}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <Head><title>Ménages — Résidences</title></Head>

      <div className="toolbar">
        <h1>Ménages</h1>

        <div className="quick">
          <button onClick={setToday}>Aujourd&apos;hui</button>
          <button onClick={setTomorrow}>Demain</button>
          <button onClick={setWeek}>7 jours</button>
        </div>

        <div className="field">
          <label>Du</label>
          <input type="date" value={from} onChange={e => setFrom(e.target.value)} />
        </div>
        <div className="field">
          <label>Au</label>
          <input type="date" value={to} onChange={e => setTo(e.target.value)} />
        </div>
        <div className="field">
          <label>Résidence</label>
          <select value={residence} onChange={e => setResidence(e.target.value)}>
            <option value="__all__">Toutes</option>
            {(data?.residences || []).map(r => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>

        <button onClick={() => { load(from, to, creds.account, creds.key); loadHeures(from, to); }} disabled={loading} title="Actualiser">↻</button>
        <button className="primary" onClick={downloadCSV} disabled={!shownTotal}>Télécharger CSV</button>
        <button onClick={() => window.print()} disabled={!shownTotal}>Imprimer</button>

        <span className="status">{status}</span>
      </div>

      <div className="menage-page menage-jour">
        <div className="recap">
          <div className="recap-head">
            <div>
              <div className="recap-title">
                {from === to
                  ? `Ménages du ${fmtFr(from)}`
                  : `Ménages du ${fmtFr(from)} au ${fmtFr(to)}`}
              </div>
              <div className="recap-sub">Un check-out = un ménage · réservations annulées exclues</div>
              {derniereMaj && (
                <div className="recap-sub">
                  Heures de départ relevées dans les messages le{" "}
                  {new Date(derniereMaj).toLocaleString("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                </div>
              )}
            </div>
            <div className="recap-total">
              <div className="n">{shownTotal}</div>
              <div className="l">ménage{shownTotal > 1 ? "s" : ""}</div>
            </div>
          </div>

          {mergedGroups.map(g => (
            <div className="resid" key={g.residence}>
              <div className="resid-head">
                {/* Date répétée sur chaque bandeau : une capture d'une seule résidence reste datée. */}
                <span className="resid-name">
                  {g.residence} — {from === to ? fmtFr(from) : `du ${fmtFr(from)} au ${fmtFr(to)}`}
                </span>
                <span className="resid-count">{g.count} ménage{g.count > 1 ? "s" : ""}</span>
              </div>
              <div className="tbl-wrap"><table className={`tbl${from === to ? " un-jour" : ""}`}>
                <thead>
                  <tr>
                    <th>N°</th>
                    <th>Appartement</th>
                    <th>Départ</th>
                    <th title="Heure annoncée par le client dans ses messages (vide s'il n'a rien dit)">Heure</th>
                    <th>Client</th>
                    <th className="note-col">Note</th>
                    <th className="c m-fait">Fait</th>
                  </tr>
                </thead>
                <tbody>
                  {g.items.map((it, i) => (
                    <tr key={i} style={it.extra ? { background: it.extraType === "decale" ? "#eaf3fb" : "#fff8ec" } : undefined}>
                      <td className="apt">{it.unitNumber || "—"}</td>
                      <td className="m-appart">{it.appartement}</td>
                      <td className="m-depart">{fmtFr(it.depart)}</td>
                      <td className="heure">{heureDe(it)}</td>
                      <td className="m-client">
                        {it.client}
                        {it.extra && (
                          it.extraType === "decale"
                            ? <span style={{ color: "var(--info)", fontWeight: 700, fontSize: 12, marginLeft: it.client ? 6 : 0 }}>DÉCALÉ</span>
                            : <span style={{ color: "var(--warn)", fontWeight: 700, fontSize: 12, marginLeft: it.client ? 6 : 0 }}>SUPPLÉMENTAIRE</span>
                        )}
                        {it.mergedDecale && (
                          <span style={{ color: "var(--bad)", fontWeight: 700, fontSize: 11, marginLeft: 6 }} title="Un doublon a été évité ici : ce départ avait aussi un ménage décalé sur la même date/appartement.">
                            ⚠ doublon évité
                          </span>
                        )}
                      </td>
                      <td className="note-col">
                        {it.extra ? (
                          <span style={{ fontStyle: "italic", color: "var(--muted)" }}>
                            {it.motif}
                            {it.extraType === "decale" && it.datePrevue && ` (prévu le ${fmtFr(it.datePrevue)})`}
                          </span>
                        ) : null}
                      </td>
                      <td className="c m-fait"><span className="box" /></td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            </div>
          ))}

          {!loading && shownTotal === 0 && (
            <div className="empty-state">Aucun ménage sur cette période.</div>
          )}
        </div>
      </div>
    </>
  );
}

export default function MenagePage() {
  return <Menage />;
}
