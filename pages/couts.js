// pages/couts.js
// Calcule le coût ménage (+ amenities) sur une plage de dates, à partir du nombre
// de check-outs par appartement et du tarif statique de lib/apartments.js.

import { useState, useEffect, useCallback } from "react";
import Head from "next/head";
import { isDepartureMoved, isNoShowHidden } from "../lib/apartments";
import FactureMenage from "../components/FactureMenage";

const KEY_KEY = "hostaway_api_key";
const ACCOUNT_KEY = "hostaway_account";

// Date du jour en heure locale (Paris) : toISOString() donnait la date UTC,
// donc la veille entre minuit et 1 h / 2 h, et « Ce mois-ci » commençait le 31 du mois précédent.
function isoDay(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
function fmtFr(d) {
  const x = new Date(d + "T12:00:00");
  return isNaN(x) ? d : x.toLocaleDateString("fr-FR");
}
function euros(n) {
  if (n == null) return "—";
  return n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}

function Couts() {
  const today = isoDay(new Date());
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [residence, setResidence] = useState("__all__");
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [creds, setCreds] = useState({ account: "", key: "" });
  const [extraMenages, setExtraMenages] = useState([]);
  const [hiddenMenages, setHiddenMenages] = useState([]);

  useEffect(() => {
    setCreds({
      account: window.localStorage.getItem(ACCOUNT_KEY) || "",
      key: window.localStorage.getItem(KEY_KEY) || "",
    });
  }, []);

  // Ménages supplémentaires ajoutés depuis /linge (Firebase) — indépendants de Hostaway.
  // Ménages no-show masqués depuis /linge : à exclure ici aussi, sinon un ménage
  // qui n'a jamais eu lieu resterait facturé.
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
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Erreur");

      // Chaque item de départ porte déjà son tarif, résolu côté serveur
      // (gère les listings multi-unit via reservationUnit).
      const flat = [];
      for (const g of j.groups || []) {
        for (const it of g.items) {
          flat.push({
            residence: g.residence,
            appartement: it.appartement,
            unitNumber: it.unitNumber || "—",
            depart: it.depart,
            menageHT: it.menageHT,
            amenitiesHT: it.amenitiesHT,
          });
        }
      }
      setRows(flat);
      setStatus(`${flat.length} ménage(s) trouvé(s)`);
    } catch (err) {
      setStatus("Erreur : " + err.message);
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (creds.account && creds.key) load(from, to, creds.account, creds.key);
  }, [from, to, creds, load]);

  function setToday() { setFrom(today); setTo(today); }
  function setMonth() {
    const d = new Date();
    const first = new Date(d.getFullYear(), d.getMonth(), 1);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    setFrom(isoDay(first)); setTo(isoDay(last));
  }

  const residences = Array.from(new Set(rows.map(r => r.residence))).sort((a, b) => a.localeCompare(b));
  // Un départ dont le ménage a été décalé n'est plus facturé à sa date d'origine :
  // le coût suit le ménage et est porté par le décalé, à la date réelle.
  // Une seule facturation au total, jamais deux, jamais zéro.
  const filtered = rows.filter(
    r => (residence === "__all__" || r.residence === residence)
      && !isDepartureMoved(r, extraMenages)
      && !isNoShowHidden(r, hiddenMenages)
  );

  // Ménages supplémentaires dans la plage de dates sélectionnée
  const extraFiltered = extraMenages.filter(e => {
    if (residence !== "__all__" && e.residence !== residence) return false;
    if (e.date < from || e.date > to) return false;
    return !isNoShowHidden(e, hiddenMenages);
  });

  const byResidence = {};
  for (const r of filtered) {
    if (!byResidence[r.residence]) byResidence[r.residence] = { residence: r.residence, items: [], menage: 0, amenities: 0, unknown: 0, extras: [] };
    byResidence[r.residence].items.push(r);
    if (r.menageHT != null) byResidence[r.residence].menage += r.menageHT;
    else byResidence[r.residence].unknown += 1;
    if (r.amenitiesHT != null) byResidence[r.residence].amenities += r.amenitiesHT;
  }
  // Intègre les ménages supplémentaires : ajoutés au total ménage de leur résidence,
  // et listés à part pour rester traçables avec leur motif.
  // Cas particulier (réservation scindée par Hostaway) : si un décalé atterrit
  // sur une date/appartement où un départ existe DÉJÀ (donc déjà compté dans
  // byResidence[...].menage ci-dessus), on ne rajoute PAS son coût une seconde
  // fois — seul le motif reste tracé, avec un repère "doublon évité".
  for (const e of extraFiltered) {
    if (!byResidence[e.residence]) byResidence[e.residence] = { residence: e.residence, items: [], menage: 0, amenities: 0, unknown: 0, extras: [] };
    const alreadyCounted = e.type === "decale" && byResidence[e.residence].items.some(
      r => r.unitNumber === e.unitNumber && (r.depart || "").slice(0, 10) === (e.date || "").slice(0, 10)
    );
    if (!alreadyCounted) {
      byResidence[e.residence].menage += e.menageHT || 0;
      byResidence[e.residence].amenities += e.amenitiesHT || 0;
    }
    byResidence[e.residence].extras.push({ ...e, mergedDecale: alreadyCounted });
  }
  const groups = Object.values(byResidence).sort((a, b) => a.residence.localeCompare(b.residence));
  const grandMenage = groups.reduce((s, g) => s + g.menage, 0);
  const grandAmenities = groups.reduce((s, g) => s + g.amenities, 0);
  const grandTotal = grandMenage + grandAmenities;
  const unknownCount = groups.reduce((s, g) => s + g.unknown, 0);
  const extraCount = extraFiltered.length;

  function downloadCSV() {
    const headerRows = [["Résidence", "N°", "Appartement", "Départ", "Ménage HT", "Amenities HT", "Total HT"]];
    for (const g of groups) {
      for (const it of g.items) {
        const total = (it.menageHT ?? 0) + (it.amenitiesHT ?? 0);
        headerRows.push([g.residence, it.unitNumber, it.appartement, fmtFr(it.depart), it.menageHT ?? "?", it.amenitiesHT ?? "—", total]);
      }
      for (const e of g.extras) {
        headerRows.push([g.residence, e.unitNumber, e.appartement, `${fmtFr(e.date)} (supplémentaire : ${e.motif})`, e.menageHT ?? "?", e.amenitiesHT ?? "—", (e.menageHT ?? 0) + (e.amenitiesHT ?? 0)]);
      }
    }
    headerRows.push([]);
    headerRows.push(["TOTAL", "", "", "", grandMenage.toFixed(2), grandAmenities.toFixed(2), grandTotal.toFixed(2)]);
    const csv = headerRows.map(r => r.map(c => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `couts_menage_${from}_${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <Head><title>Coûts ménage</title></Head>

      <div className="toolbar">
        <h1>Coûts ménage</h1>
        <div className="quick">
          <button onClick={setToday}>Aujourd&apos;hui</button>
          <button onClick={setMonth}>Ce mois-ci</button>
        </div>
        <div className="field"><label>Du</label><input type="date" value={from} onChange={e => setFrom(e.target.value)} /></div>
        <div className="field"><label>Au</label><input type="date" value={to} onChange={e => setTo(e.target.value)} /></div>
        <div className="field">
          <label>Résidence</label>
          <select value={residence} onChange={e => setResidence(e.target.value)}>
            <option value="__all__">Toutes</option>
            {residences.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <button onClick={() => load(from, to, creds.account, creds.key)} disabled={loading} title="Actualiser">↻</button>
        <button className="primary" onClick={downloadCSV} disabled={!filtered.length}>Télécharger CSV</button>
        <span className="status">{status}</span>
      </div>

      <div className="menage-page couts-page">
        <FactureMenage />
        <div className="recap">
          <div className="recap-head">
            <div>
              <div className="recap-title">
                {from === to ? `Coûts ménage du ${fmtFr(from)}` : `Coûts ménage du ${fmtFr(from)} au ${fmtFr(to)}`}
              </div>
              <div className="recap-sub">
                Tarifs HT fixes par appartement · {filtered.length} ménage(s)
                {unknownCount > 0 && ` · ${unknownCount} sans tarif connu`}
                {extraCount > 0 && ` · ${extraCount} ménage(s) supplémentaire(s) ajouté(s)`}
              </div>
            </div>
          </div>

          {groups.map(g => (
            <div className="resid" key={g.residence}>
              <div className="resid-head">
                <span className="resid-name">{g.residence}</span>
                <span className="resid-count">
                  {g.items.length} ménage(s) · {euros(g.menage + g.amenities)}
                </span>
              </div>
              <div className="tbl-wrap"><table className={`tbl${from === to ? " un-jour" : ""}`}>
                <thead>
                  <tr>
                    <th>N°</th><th>Appartement</th><th>Départ</th>
                    <th className="c">Ménage HT</th><th className="c">Amenities HT</th><th className="c">Total HT</th>
                  </tr>
                </thead>
                <tbody>
                  {g.items.map((it, i) => (
                    <tr key={i}>
                      <td className="apt">{it.unitNumber}</td>
                      <td className="m-appart">{it.appartement}</td>
                      <td className="m-depart">{fmtFr(it.depart)}</td>
                      <td className="c m-menage">{it.menageHT != null ? euros(it.menageHT) : "?"}</td>
                      <td className={`c m-amen${it.amenitiesHT == null ? " m-vide" : ""}`}>{it.amenitiesHT != null ? euros(it.amenitiesHT) : "—"}</td>
                      <td className="c m-total">{euros((it.menageHT ?? 0) + (it.amenitiesHT ?? 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>

              {g.extras.length > 0 && (
                <div className="extra-menages">
                  <div className="extra-menages-title">Ménage(s) supplémentaire(s) ajouté(s) manuellement</div>
                  {g.extras.map(e => (
                    <div key={e.id} className="extra-menages-row">
                      <span className="apt">{e.appartement}</span>
                      <span>{fmtFr(e.date)}</span>
                      <span className="motif">
                        {e.type === "decale" ? (
                          <>
                            <span style={{ color: "var(--info)", fontWeight: 600 }}>Ménage décalé</span> — {e.motif}
                            {e.datePrevue && <> · prévu le {fmtFr(e.datePrevue)}, fait le {fmtFr(e.date)}</>}
                            {e.mergedDecale && (
                              <span style={{ color: "var(--bad)", fontWeight: 700 }} title="Ce décalé tombe sur une date/appartement qui avait déjà un départ naturel — son coût n'a pas été rajouté une seconde fois.">
                                {" "}· ⚠ doublon évité (coût non recompté)
                              </span>
                            )}
                          </>
                        ) : e.motif}
                      </span>
                      <span className="c">{e.mergedDecale ? "0,00 €" : euros((e.menageHT || 0) + (e.amenitiesHT || 0))}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}

          {!loading && filtered.length === 0 && (
            <div className="empty-state">Aucun ménage sur cette période.</div>
          )}

          {groups.length > 0 && (
            <div className="grand-total">
              <span>Ménage : {euros(grandMenage)}</span>
              <span>Amenities : {euros(grandAmenities)}</span>
              <span className="gt">Total HT : {euros(grandTotal)}</span>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export default function CoutsPage() {
  return <Couts />;
}
