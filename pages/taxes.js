// pages/taxes.js
import { useState, useEffect, useCallback } from "react";
import Head from "next/head";
import CodeModal from "../components/CodeModal";
import { useCodeGate } from "../hooks/useCodeGate";
import { useInterrupteur5h } from "../hooks/useEcheance";
import { listStaff, ensureStaff, deleteStaff } from "../lib/staff";
import { useIdentite } from "../components/Identite";

const KEY_KEY = "hostaway_api_key";
const ACCOUNT_KEY = "hostaway_account";

function isoDay(d) { return d.toISOString().slice(0, 10); }
function fmtFr(d) {
  if (!d) return "";
  const x = new Date(d + "T12:00:00");
  return isNaN(x) ? d : x.toLocaleDateString("fr-FR");
}
function euros(n) {
  if (n == null) return "—";
  return Number(n).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}

// Code demandé avant de supprimer un solde de départ ou une ligne de taxe de
// séjour, ou avant de confirmer une récupération d'espèces. Ce n'est pas une
// vraie sécurité (comparaison faite dans le navigateur) — juste un frein
// volontaire contre une action accidentelle ou par une personne non autorisée
// à qui l'accès à l'app a été partagé. Changeable via NEXT_PUBLIC_DELETE_PASSWORD
// sur Vercel.
const DELETE_PASSWORD = process.env.NEXT_PUBLIC_DELETE_PASSWORD || "2305";

function ControleExclusions({ data }) {
  const [ouvert, setOuvert] = useState(false);
  const ex = data.exclus || {};
  const detail = data.exclusDetail || [];
  const totalExclus = Object.values(ex).reduce((s, n) => s + (n || 0), 0);
  if (!data.scanned) return null;

  return (
    <div className="panel">
      <div className="panel-row">
        <strong>Contrôle :</strong>
        <span>{data.scanned} réservation(s) analysée(s) sur la période</span>
        <span className="pill ok">{data.total} retenue(s)</span>
        <span>· {totalExclus} écartée(s)</span>
        {detail.length > 0 && (
          <button onClick={() => setOuvert(o => !o)} className="ghost">
            {ouvert ? "Masquer" : `Voir les ${detail.length} cas à vérifier`}
          </button>
        )}
      </div>

      <div className="note">
        Motifs d&apos;exclusion : {ex.horsBooking || 0} hors Booking.com · {ex.dejaPaye || 0} déjà payées · {ex.sansLigneTaxe || 0} sans ligne de taxe · {ex.pasEncoreArrive || 0} pas encore arrivées · {ex.horsPeriode || 0} hors période.
      </div>

      {ouvert && detail.length > 0 && (
        <div className="tbl-wrap"><table className="tbl tbl-cards" style={{ marginTop: 10 }}>
          <thead>
            <tr><th>Client</th><th>Arrivée</th><th>Appartement</th><th>Canal</th><th>Statut paiement</th><th>Motif</th></tr>
          </thead>
          <tbody>
            {detail.map((d, i) => (
              <tr key={i}>
                <td className="card-title">{d.client}</td>
                <td data-label="Arrivée">{fmtFr(d.arrivee)}</td>
                <td data-label="Appartement">{d.listing}</td>
                <td data-label="Canal">{d.canal || "—"}</td>
                <td data-label="Statut paiement">{d.statutPaiement || "—"}</td>
                <td data-label="Motif" className="card-full">
                  {d.motif === "horsBooking" ? "Canal ≠ Booking.com"
                    : d.motif === "dejaPaye" ? "Paiement non partiel"
                    : d.motif === "sansLigneTaxe" ? "Aucune ligne taxe de séjour"
                    : d.motif}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}

function TaxesImpayees() {
  const { requestCode, codeModalProps } = useCodeGate(DELETE_PASSWORD, "Code admin requis pour masquer cette taxe");
  const today = isoDay(new Date());
  const [from, setFrom] = useState("2026-07-10"); // départ fixe : 10 juillet
  const [to, setTo] = useState(today);
  const [residence, setResidence] = useState("__all__");
  const [data, setData] = useState(null);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [creds, setCreds] = useState({ account: "", key: "" });
  const [fs, setFs] = useState(null);
  const [masked, setMasked] = useState([]); // taxes masquées manuellement (Firestore)
  const [showMasked, setShowMasked] = useState(false);

  useEffect(() => {
    setCreds({
      account: window.localStorage.getItem(ACCOUNT_KEY) || "",
      key: window.localStorage.getItem(KEY_KEY) || "",
    });
    (async () => {
      const { isFirebaseConfigured } = await import("../lib/firebase");
      if (!isFirebaseConfigured()) return;
      const { db } = await import("../lib/firebase");
      const { collection, doc, getDocs, addDoc, deleteDoc, query, orderBy } = await import("../lib/firestoreTrace");
      const api = { db, collection, doc, getDocs, addDoc, deleteDoc, query, orderBy };
      setFs(api);
      await loadMasked(api);
    })();
  }, []);

  async function loadMasked(api) {
    const snap = await api.getDocs(api.query(api.collection(api.db, "taxes_masquees"), api.orderBy("maskedAt", "desc")));
    setMasked(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  }

  // Masque définitivement une taxe qui apparaît "partiellement payée" sur
  // Hostaway alors qu'elle est en réalité déjà réglée (désynchro côté PMS).
  // Protégé par code : à n'utiliser qu'après vérification manuelle du vrai
  // statut de paiement, pas comme raccourci pour ignorer une vraie impayée.
  function maskTax(it) {
    if (!fs) { setStatus("Firebase non configuré — impossible de masquer."); return; }
    if (!confirm(`Masquer définitivement la taxe de ${it.client} (${euros(it.taxeSejour)}) ? Elle disparaîtra de cette liste, considérée comme déjà payée.`)) return;
    requestCode(async () => {
      try {
        await fs.addDoc(fs.collection(fs.db, "taxes_masquees"), {
          reservation: it.reservation || "", client: it.client, residence: it.residence,
          appartement: it.appartement, arrivee: it.arrivee, taxeSejour: it.taxeSejour,
          maskedAt: new Date().toISOString(),
        });
        await loadMasked(fs);
        setStatus("Taxe masquée.");
      } catch (err) { setStatus("Erreur : " + err.message); }
    });
  }

  function unmaskTax(m) {
    if (!confirm(`Réafficher la taxe de ${m.client} dans la liste des impayées ?`)) return;
    requestCode(async () => {
      try {
        await fs.deleteDoc(fs.doc(fs.db, "taxes_masquees", m.id));
        await loadMasked(fs);
        setStatus("Taxe réaffichée.");
      } catch (err) { setStatus("Erreur : " + err.message); }
    });
  }

  const load = useCallback(async (f, t, acc, key) => {
    if (!acc || !key) { setStatus("Identifiants Hostaway manquants — configure-les sur la page Fiches."); return; }
    setLoading(true);
    setStatus("Chargement…");
    try {
      const res = await fetch(`/api/tourist-tax?from=${f}&to=${t}`, {
        headers: { "x-hostaway-account": acc, "x-hostaway-key": key },
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Erreur");
      setData(d);
      setStatus(`${d.total} réservation(s) · ${euros(d.totalTax)} de taxe`);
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

  const residences = Array.from(new Set((data?.items || []).map(i => i.residence))).sort((a, b) => a.localeCompare(b));
  const maskedKeys = new Set(masked.map(m => m.reservation).filter(Boolean));
  const items = (data?.items || [])
    .filter(i => residence === "__all__" || i.residence === residence)
    .filter(i => !(i.reservation && maskedKeys.has(i.reservation)));

  // Regroupement par résidence
  const byResidence = {};
  for (const it of items) {
    if (!byResidence[it.residence]) byResidence[it.residence] = { residence: it.residence, items: [], sum: 0 };
    byResidence[it.residence].items.push(it);
    byResidence[it.residence].sum += it.taxeSejour || 0;
  }
  const groups = Object.values(byResidence).sort((a, b) => a.residence.localeCompare(b.residence));
  const shownTotal = items.reduce((s, it) => s + (it.taxeSejour || 0), 0);

  function downloadCSV() {
    const rows = [["Résidence", "N°", "Appartement", "Arrivée", "Départ", "Client", "Statut paiement", "Taxe séjour", "Réservation"]];
    for (const g of groups) {
      for (const it of g.items) {
        rows.push([g.residence, it.unitNumber, it.appartement, fmtFr(it.arrivee), fmtFr(it.depart), it.client, it.paymentStatus, it.taxeSejour, it.reservation]);
      }
    }
    rows.push([]);
    rows.push(["TOTAL", "", "", "", "", "", "", shownTotal.toFixed(2), ""]);
    const csv = rows.map(r => r.map(c => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `taxes_sejour_${from}_${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <Head><title>Taxes de séjour impayées</title></Head>

      <div className="toolbar">
        <h1>Taxes de séjour</h1>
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
            {residences.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <button onClick={() => load(from, to, creds.account, creds.key)} disabled={loading} title="Actualiser" aria-label="Actualiser" className="tx-refresh">↻</button>
        <button className="primary" onClick={downloadCSV} disabled={!items.length}>Télécharger CSV</button>
        <button onClick={() => window.print()} disabled={!items.length}>Imprimer</button>
        <span className="status">{status}</span>
      </div>

      <div className="menage-page">
        <div className="recap">
          <div className="recap-head">
            <div>
              <div className="recap-title">
                Taxes de séjour impayées · {fmtFr(from)} → {fmtFr(to)}
              </div>
              <div className="recap-sub">
                Booking.com uniquement · partiellement payé · check-in passé · réservations confirmées
              </div>
            </div>
            <div className="recap-total">
              <div className="n">{euros(shownTotal)}</div>
              <div className="l">taxe due</div>
            </div>
          </div>

          {data && (
            <ControleExclusions data={data} />
          )}

          {groups.map(g => (
            <div className="resid" key={g.residence}>
              <div className="resid-head">
                <span className="resid-name">{g.residence}</span>
                <span className="resid-count">{g.items.length} résa · {euros(g.sum)}</span>
              </div>
              <div className="tbl-wrap"><table className="tbl tbl-cards">
                <thead>
                  <tr>
                    <th>N°</th>
                    <th>Appartement</th>
                    <th>Arrivée</th>
                    <th>Client</th>
                    <th>Statut</th>
                    <th className="c">Taxe séjour</th>
                    <th className="c">Réglé</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {g.items.map((it, i) => (
                    <tr key={i}>
                      <td className="apt" data-label="N°">{it.unitNumber || "—"}</td>
                      <td data-label="Appartement">{it.appartement}</td>
                      <td data-label="Arrivée">{fmtFr(it.arrivee)}</td>
                      <td className="card-title">{it.client}</td>
                      <td data-label="Statut">{it.paymentStatus}</td>
                      <td className="c" data-label="Taxe séjour">{euros(it.taxeSejour)}</td>
                      <td className="c tx-regle"><span className="box" /></td>
                      <td className="tx-actions">
                        <button onClick={() => maskTax(it)} className="ghost"
                          title="Déjà réglée en réalité (désynchro Hostaway) — la masquer définitivement de cette liste">
                          Masquer
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            </div>
          ))}

          {!loading && !data && status.startsWith("Erreur") && (
            <div className="msg bad">
              ⚠ Impossible de vérifier — la connexion à Hostaway a échoué ({status.replace("Erreur : ", "")}).
              Ceci n&apos;est PAS un résultat « aucune taxe due », c&apos;est une vérification qui n&apos;a pas pu se faire. Réessaie avec ↻ avant de conclure quoi que ce soit.
            </div>
          )}

          {!loading && data && items.length === 0 && (
            <div className="empty-state">Aucune taxe de séjour impayée sur cette période.</div>
          )}

          {groups.length > 0 && (
            <div className="grand-total">
              <span className="gt">Total taxe due : {euros(shownTotal)}</span>
            </div>
          )}

          {masked.length > 0 && (
            <div style={{ marginTop: 20 }}>
              <button onClick={() => setShowMasked(s => !s)} className="ghost">
                {showMasked ? "Masquer" : `Voir les ${masked.length} taxe(s) masquée(s) manuellement`}
              </button>
              {showMasked && (
                <div className="tbl-wrap" style={{ marginTop: 8 }}><table className="tbl tbl-cards">
                  <thead>
                    <tr><th>Client</th><th>Appartement</th><th>Arrivée</th><th className="c">Taxe</th><th>Masquée le</th><th></th></tr>
                  </thead>
                  <tbody>
                    {masked.map(m => (
                      <tr key={m.id}>
                        <td className="card-title">{m.client}</td>
                        <td data-label="Appartement">{m.residence} {m.appartement}</td>
                        <td data-label="Arrivée">{fmtFr(m.arrivee)}</td>
                        <td className="c" data-label="Taxe">{euros(m.taxeSejour)}</td>
                        <td data-label="Masquée le">{fmtFr((m.maskedAt || "").slice(0, 10))}</td>
                        <td className="tx-actions"><button onClick={() => unmaskTax(m)} className="ghost">Réafficher</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
              )}
            </div>
          )}
        </div>
      </div>
      <CodeModal {...codeModalProps} />
    </>
  );
}

// ---------- GESTION DES ESPÈCES ----------
// Registre manuel (Firebase) : le réceptionniste saisit chaque paiement client en espèces
// et chaque dépense hôtel. Suivi du solde en caisse. Mikhael passe régulièrement récupérer
// une partie des espèces, laisse un reliquat en caisse — chaque récupération est tracée
// et exportable en Excel (CSV), avec un historique complet consultable à tout moment.
function CashManagement() {
  const { requestCode, codeModalProps } = useCodeGate(DELETE_PASSWORD, "Code requis");
  const [ready, setReady] = useState(false);
  const [configured, setConfigured] = useState(true);
  const [fs, setFs] = useState(null);
  const [entries, setEntries] = useState([]);
  const [recoveries, setRecoveries] = useState([]);
  const [status, setStatus] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [showRecoverForm, setShowRecoverForm] = useState(false);

  useEffect(() => {
    (async () => {
      const { isFirebaseConfigured } = await import("../lib/firebase");
      if (!isFirebaseConfigured()) { setConfigured(false); setReady(true); return; }
      const { db } = await import("../lib/firebase");
      const { collection, doc, getDocs, addDoc, updateDoc, deleteDoc, query, orderBy, writeBatch } = await import("../lib/firestoreTrace");
      const api = { db, collection, doc, getDocs, addDoc, updateDoc, deleteDoc, query, orderBy, writeBatch };
      setFs(api);
      await loadAll(api);
      setReady(true);
    })();
  }, []);

  async function loadAll(api) {
    setStatus("Chargement…");
    const eSnap = await api.getDocs(api.query(api.collection(api.db, "cash_entries"), api.orderBy("date", "desc")));
    setEntries(eSnap.docs.map(d => ({ id: d.id, ...d.data() })));
    const rSnap = await api.getDocs(api.query(api.collection(api.db, "cash_recoveries"), api.orderBy("createdAt", "desc")));
    setRecoveries(rSnap.docs.map(d => ({ id: d.id, ...d.data() })));
    setStatus("");
  }

  if (!ready) return <div className="menage-page"><div className="recap"><div className="empty-state">Chargement…</div></div></div>;
  if (!configured) {
    return (
      <div className="menage-page"><div className="recap">
        <div className="recap-title">Configuration Firebase requise</div>
        <p style={{ color: "var(--muted)", fontSize: 14 }}>Voir README-FIREBASE.md pour activer cet onglet.</p>
      </div></div>
    );
  }

  const unrecovered = entries.filter(e => !e.recoveryId);
  const baseline = recoveries.length ? Number(recoveries[0].amountLeftInBox) || 0 : 0;
  const sumClient = unrecovered.filter(e => e.type === "client").reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const sumExpense = unrecovered.filter(e => e.type === "expense").reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const totalEnCaisse = baseline + sumClient - sumExpense;

  return (
    <>
      <Head><title>Gestion des espèces</title></Head>
      <div className="toolbar">
        <h1>Gestion des espèces</h1>
        <span className="status">{status}</span>
        <button onClick={() => setShowHistory(!showHistory)}>{showHistory ? "← Retour" : "Historique →"}</button>
      </div>

      <div className="menage-page">
        <div className="recap">
          {!showHistory ? (
            <CashCurrent
              fs={fs} entries={entries} unrecovered={unrecovered} recoveries={recoveries}
              baseline={baseline} sumClient={sumClient} sumExpense={sumExpense} totalEnCaisse={totalEnCaisse}
              showRecoverForm={showRecoverForm} setShowRecoverForm={setShowRecoverForm}
              reload={() => loadAll(fs)} setStatus={setStatus} requestCode={requestCode}
            />
          ) : (
            <CashHistory recoveries={recoveries} entries={entries} fs={fs} reload={() => loadAll(fs)} setStatus={setStatus} requestCode={requestCode} />
          )}
        </div>
      </div>
      <CodeModal {...codeModalProps} />
    </>
  );
}

function fmtFrShort(d) {
  if (!d) return "";
  const x = new Date(d + "T12:00:00");
  return isNaN(x) ? d : x.toLocaleDateString("fr-FR");
}
function euros2(n) {
  return (Number(n) || 0).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}

function downloadEntriesCSV(filename, rows) {
  const csv = rows.map(r => r.map(c => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

// ---- Vue courante : saisie + solde + liste depuis la dernière récupération ----
function CashCurrent({ fs, entries, unrecovered, recoveries, baseline, sumClient, sumExpense, totalEnCaisse, showRecoverForm, setShowRecoverForm, reload, setStatus, requestCode }) {
  const today = isoDay(new Date());
  const [mode, setMode] = useState("client"); // client | expense
  const [date, setDate] = useState(today);
  const [client, setClient] = useState("");
  const [appartement, setAppartement] = useState("");
  const [arrivalDate, setArrivalDate] = useState("");
  const [designation, setDesignation] = useState("");
  const [fournisseur, setFournisseur] = useState("");
  const [amount, setAmount] = useState("");
  const { nom: moi, personnelGere } = useIdentite();
  // Connecté avec son code personnel : c'est forcément lui/elle qui saisit.
  const [saisiPar, setSaisiPar] = useState(moi || "");
  useEffect(() => { if (moi) setSaisiPar(moi); }, [moi]);
  const [staffList, setStaffList] = useState([]);
  const [staffAdmin, setStaffAdmin] = useInterrupteur5h(); // se referme seul 5 h après le code
  const [newStaffName, setNewStaffName] = useState("");
  const [clientMode, setClientMode] = useState("taxe"); // taxe | recherche | autre
  const [taxeClients, setTaxeClients] = useState([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [showStartForm, setShowStartForm] = useState(false);

  // Liste des réceptionnistes : partagée avec la Check-list (collection
  // Firestore "staff_members"), pour n'avoir qu'un seul endroit à tenir à
  // jour quand l'équipe change, au lieu d'une liste figée dans le code.
  useEffect(() => {
    (async () => {
      try { setStaffList(await listStaff(fs)); } catch { /* collection pas encore créée */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggleStaffAdmin() {
    if (staffAdmin) { setStaffAdmin(false); return; }
    requestCode(() => setStaffAdmin(true));
  }

  async function addStaffName() {
    const name = newStaffName.trim();
    if (!name) return;
    await ensureStaff(fs, name);
    setNewStaffName("");
    setStaffList(await listStaff(fs));
  }

  async function removeStaffName(name) {
    if (!confirm(`Retirer "${name}" de la liste des réceptionnistes ?`)) return;
    await deleteStaff(fs, name);
    if (saisiPar === name) setSaisiPar("");
    setStaffList(await listStaff(fs));
  }

  // Charge les clients Belleville avec taxe de séjour à régler depuis Hostaway :
  // un paiement espèces sert le plus souvent à encaisser une taxe impayée, donc
  // on pré-remplit la liste avec ces clients (et leur montant dû). L'option
  // "Autre client" reste dispo pour tout encaissement hors taxe / hors liste.
  useEffect(() => {
    (async () => {
      try {
        const acc = window.localStorage.getItem("hostaway_account") || "";
        const key = window.localStorage.getItem("hostaway_api_key") || "";
        if (!acc || !key) return;
        // Période large : du 10 juillet (départ fixe de l'onglet Taxes) à aujourd'hui
        const res = await fetch(`/api/tourist-tax?from=2026-07-10&to=${today}`, {
          headers: { "x-hostaway-account": acc, "x-hostaway-key": key },
        });
        const d = await res.json();
        if (!res.ok) return;
        // On ne garde que Belleville avec une taxe due > 0 non entièrement réglée
        const bell = (d.items || []).filter(it =>
          it.residence === "Belleville" && Number(it.taxeSejour) > 0
        );
        setTaxeClients(bell);
      } catch { /* pas bloquant : saisie manuelle possible via "Autre client" */ }
    })();
  }, [today]);

  // Solde de départ : techniquement une "récupération" à 0 récupéré, dont le
  // reliquat laissé en caisse sert de base à tous les calculs suivants —
  // même mécanisme que le reliquat laissé après une vraie récupération.
  async function setStartingBalance(startDate, startAmount) {
    const amt = Number(startAmount);
    if (!amt || amt < 0) { setStatus("Montant de départ invalide."); return; }
    try {
      setStatus("Enregistrement du solde de départ…");
      await fs.addDoc(fs.collection(fs.db, "cash_recoveries"), {
        date: startDate, amountRecovered: 0, amountLeftInBox: amt,
        note: "Solde de départ", totalAvant: amt, entryIds: [],
        createdAt: new Date().toISOString(),
      });
      setShowStartForm(false);
      await reload();
      setStatus(`Solde de départ de ${amt.toFixed(2)} € enregistré au ${startDate}.`);
    } catch (err) { setStatus("Erreur : " + err.message); }
  }

  // Recherche un client parmi TOUTES les réservations (peu importe leur statut
  // de paiement) — utile quand le paiement a déjà été marqué réglé dans
  // Hostaway, ce qui le fait disparaître de la liste "taxe impayée" ci-dessus
  // sans qu'il soit pour autant réglé en espèces dans notre app.
  async function runClientSearch(q) {
    setSearchQuery(q);
    setClient(""); setAppartement(""); setArrivalDate("");
    if (q.trim().length < 2) { setSearchResults([]); return; }
    setSearching(true);
    try {
      const acc = window.localStorage.getItem(ACCOUNT_KEY) || "";
      const key = window.localStorage.getItem(KEY_KEY) || "";
      if (!acc || !key) { setSearching(false); return; }
      const res = await fetch(`/api/reservation-search?q=${encodeURIComponent(q.trim())}`, {
        headers: { "x-hostaway-account": acc, "x-hostaway-key": key },
      });
      const d = await res.json();
      setSearchResults(res.ok ? (d.items || []) : []);
    } catch { setSearchResults([]); }
    setSearching(false);
  }

  async function addEntry() {
    if (!saisiPar) { setStatus("Choisis d'abord qui saisit (le réceptionniste)."); return; }
    const amt = Number(amount);
    if (!amt || amt <= 0) { setStatus("Montant invalide."); return; }
    try {
      setStatus("Enregistrement…");
      const payload = {
        type: mode, date, amount: amt, designation: designation || "",
        saisiPar,
        recoveryId: null, createdAt: new Date().toISOString(),
      };
      if (mode === "client") {
        payload.client = client || ""; payload.appartement = appartement || ""; payload.arrivalDate = arrivalDate || "";
      }
      if (mode === "expense") {
        payload.fournisseur = fournisseur || "";
      }
      await fs.addDoc(fs.collection(fs.db, "cash_entries"), payload);
      setClient(""); setAppartement(""); setArrivalDate(""); setDesignation(""); setFournisseur(""); setAmount("");
      await reload();
      setStatus("Enregistré.");
    } catch (err) { setStatus("Erreur : " + err.message); }
  }

  async function delEntry(entry) {
    const isTaxeSejour = (entry.designation || "").toLowerCase().includes("taxe de séjour")
      || (entry.designation || "").toLowerCase().includes("taxe de sejour");
    if (!confirm("Êtes-vous sûr de vouloir supprimer cette entrée ?")) return;
    if (isTaxeSejour) {
      requestCode(async () => { await fs.deleteDoc(fs.doc(fs.db, "cash_entries", entry.id)); await reload(); });
    } else {
      await fs.deleteDoc(fs.doc(fs.db, "cash_entries", entry.id));
      await reload();
    }
  }

  function exportCurrentCSV() {
    const rows = [["Type", "Date", "Saisi par", "Client", "Appartement", "Date arrivée", "Fournisseur", "Désignation", "Montant"]];
    for (const e of unrecovered) {
      rows.push([
        e.type === "client" ? "Paiement client" : "Dépense",
        fmtFrShort(e.date), e.saisiPar || "", e.client || "", e.appartement || "",
        e.arrivalDate ? fmtFrShort(e.arrivalDate) : "", e.fournisseur || "", e.designation || "", e.amount,
      ]);
    }
    downloadEntriesCSV(`especes_en_cours_${today}.csv`, rows);
  }

  return (
    <>
      <div className="recap-head">
        <div>
          <div className="recap-title">Espèces depuis la dernière récupération</div>
          <div className="recap-sub">Saisie des paiements clients en espèces et des dépenses hôtel</div>
        </div>
        <div className="recap-total">
          <div className="n">{euros2(totalEnCaisse)}</div>
          <div className="l">total en caisse</div>
        </div>
      </div>

      <div style={{ marginBottom: 14 }}>
        <button onClick={() => setShowStartForm(!showStartForm)} className="ghost">
          {showStartForm ? "Annuler" : (recoveries.length ? "Redéfinir le solde de départ" : "Définir un solde de départ")}
        </button>
      </div>

      {showStartForm && (
        <StartingBalanceForm hasRecoveries={recoveries.length > 0} onConfirm={setStartingBalance} onCancel={() => setShowStartForm(false)} />
      )}

      <div className="linen-form">
        <div className={`linen-form-row recep-row${saisiPar ? "" : " a-remplir"}`}>
          <label className="t-strong">Réceptionniste (obligatoire)
            <select value={saisiPar} onChange={e => setSaisiPar(e.target.value)} disabled={Boolean(moi)}>
              <option value="">— Qui saisit ? —</option>
              {(moi && !staffList.includes(moi) ? [moi, ...staffList] : staffList).map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          {!saisiPar && <span className="pill warn">À renseigner avant toute saisie</span>}
          {personnelGere
            ? <span className="note push-right">Liste gérée dans l&apos;Espace admin (Utilisateurs)</span>
            : <button type="button" onClick={toggleStaffAdmin} className="ghost push-right">
                {staffAdmin ? "✓ Édition liste active" : "Gérer la liste"}
              </button>}
        </div>
        {staffAdmin && !personnelGere && (
          <div className="panel">
            <div className="panel-title">Réceptionnistes (liste partagée avec la Check-list)</div>
            <div className="panel-row">
              {staffList.map(name => (
                <span key={name} className="chip">
                  {name}
                  <button type="button" onClick={() => removeStaffName(name)} className="chip-del" title={`Retirer ${name}`} aria-label={`Retirer ${name}`}>✕</button>
                </span>
              ))}
              {staffList.length === 0 && <span className="note">Aucun nom pour l&apos;instant.</span>}
            </div>
            <div className="panel-row">
              <input type="text" value={newStaffName} onChange={e => setNewStaffName(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") addStaffName(); }}
                placeholder="Ajouter un prénom…" />
              <button type="button" onClick={addStaffName} className="primary">Ajouter</button>
            </div>
          </div>
        )}
        <div className="linen-form-row">
          <label>Type
            <select value={mode} onChange={e => setMode(e.target.value)}>
              <option value="client">Paiement client (espèces)</option>
              <option value="expense">Dépense hôtel</option>
            </select>
          </label>
          <label>Date <input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        </div>
        {mode === "client" ? (
          <>
            <div className="linen-form-row">
              <label>Client
                <select value={clientMode} onChange={e => {
                  setClientMode(e.target.value);
                  setClient(""); setAppartement(""); setArrivalDate(""); setSearchQuery(""); setSearchResults([]);
                }}>
                  <option value="taxe">Client taxe de séjour (Belleville)</option>
                  <option value="recherche">Rechercher un client (toutes réservations)</option>
                  <option value="autre">Autre client (saisie manuelle)</option>
                </select>
              </label>

              {clientMode === "taxe" ? (
                <label style={{ minWidth: 300 }}>Client avec taxe à régler
                  <select
                    value={client}
                    onChange={e => {
                      const it = taxeClients.find(x => x.client === e.target.value);
                      setClient(e.target.value);
                      if (it) {
                        setAppartement(it.unitNumber || it.appartement || "");
                        setArrivalDate(it.arrivee || "");
                        setDesignation("Taxe de séjour");
                        if (it.taxeSejour) setAmount(String(it.taxeSejour));
                      }
                    }}
                  >
                    <option value="">— Choisir le client —</option>
                    {taxeClients.map((it, i) => (
                      <option key={i} value={it.client}>
                        {it.client} — {it.unitNumber || it.appartement} — {euros2(it.taxeSejour)}
                      </option>
                    ))}
                  </select>
                  {taxeClients.length === 0 && (
                    <span className="tx-help" style={{ fontSize: 11, color: "var(--warn)" }}>Aucun client taxe Belleville chargé (vérifie les identifiants Hostaway sur Fiches, ou utilise « Autre client »).</span>
                  )}
                </label>
              ) : clientMode === "recherche" ? (
                <label style={{ minWidth: 320, position: "relative" }}>Nom du client
                  <input type="text" value={client || searchQuery} onChange={e => runClientSearch(e.target.value)}
                    placeholder="Tape au moins 2 lettres du nom…" style={{ width: "100%" }} />
                  {searching && <span className="tx-help" style={{ fontSize: 11, color: "var(--muted)" }}>Recherche…</span>}
                  {!client && searchResults.length > 0 && (
                    <div className="tx-search-results" style={{ border: "1px solid #ddd", borderRadius: 6, marginTop: 4, maxHeight: 220, overflowY: "auto", background: "#fff", position: "absolute", width: "100%", zIndex: 5 }}>
                      {searchResults.map((r, i) => (
                        <div key={i} onClick={() => {
                          setClient(r.client); setAppartement(r.unitNumber || r.appartement || ""); setArrivalDate(r.arrivee || "");
                          setDesignation("Taxe de séjour"); setSearchResults([]);
                        }} className="tx-search-item" style={{ padding: "8px 10px", cursor: "pointer", borderBottom: "1px solid #f0f0f0", fontSize: 13 }}>
                          <strong>{r.client}</strong> — {r.residence} {r.appartement} ({r.unitNumber})
                          <div className="tx-help" style={{ fontSize: 11, color: "var(--muted)" }}>{fmtFr(r.arrivee)} → {fmtFr(r.depart)} · {r.channel}</div>
                        </div>
                      ))}
                    </div>
                  )}
                  {client && (
                    <div className="tx-help" style={{ fontSize: 11, color: "var(--ok)", marginTop: 4 }}>
                      {appartement} · {fmtFr(arrivalDate)}
                      {" "}<button type="button" onClick={() => { setClient(""); setSearchQuery(""); }} className="ghost tx-change" style={{ fontSize: 11 }}>changer</button>
                    </div>
                  )}
                </label>
              ) : (
                <>
                  <label>Nom du client <input type="text" value={client} onChange={e => setClient(e.target.value)} style={{ width: 180 }} /></label>
                  <label>Appartement <input type="text" value={appartement} onChange={e => setAppartement(e.target.value)} style={{ width: 130 }} /></label>
                  <label>Date arrivée <input type="date" value={arrivalDate} onChange={e => setArrivalDate(e.target.value)} /></label>
                </>
              )}
            </div>
            <div className="linen-form-row">
              <label>Désignation <input type="text" value={designation} onChange={e => setDesignation(e.target.value)} placeholder="taxe de séjour, autre vente…" style={{ width: 180 }} /></label>
              <label>Montant € <input type="number" min="0" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} style={{ width: 100 }} /></label>
            </div>
          </>
        ) : (
          <div className="linen-form-row">
            <label>Fournisseur (magasin) <input type="text" value={fournisseur} onChange={e => setFournisseur(e.target.value)} placeholder="ex. Leroy Merlin, Monoprix…" style={{ width: 200 }} /></label>
            <label>Raison de la dépense <input type="text" value={designation} onChange={e => setDesignation(e.target.value)} placeholder="ex. fournitures ménage, réparation serrure…" style={{ width: 240 }} /></label>
            <label>Montant € <input type="number" min="0" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} style={{ width: 100 }} /></label>
          </div>
        )}
        <button className="primary" onClick={addEntry} disabled={!saisiPar}>Ajouter</button>
      </div>

      <div className="tx-btn-row" style={{ display: "flex", gap: 8, margin: "14px 0" }}>
        <button onClick={exportCurrentCSV} disabled={!unrecovered.length}>Télécharger Excel (en cours)</button>
        <button className="primary" onClick={() => setShowRecoverForm(!showRecoverForm)} disabled={!unrecovered.length && !baseline}>
          {showRecoverForm ? "Annuler" : "Récupération des espèces"}
        </button>
      </div>

      {showRecoverForm && (
        <RecoverForm fs={fs} unrecovered={unrecovered} totalEnCaisse={totalEnCaisse}
          baseline={baseline} sumClient={sumClient} sumExpense={sumExpense}
          onDone={() => { setShowRecoverForm(false); reload(); }} setStatus={setStatus} requestCode={requestCode} />
      )}

      <div className="tbl-wrap"><table className="tbl tbl-cards" style={{ marginTop: 10 }}>
        <thead>
          <tr>
            <th>Date</th><th>Type</th><th>Saisi par</th><th>Client</th><th>Appartement</th>
            <th>Fournisseur</th><th>Désignation</th><th className="c">Montant</th><th></th>
          </tr>
        </thead>
        <tbody>
          {unrecovered.map(e => (
            <tr key={e.id}>
              <td data-label="Date">{fmtFrShort(e.date)}</td>
              <td data-label="Type">{e.type === "client" ? <span className="pill ok">Client</span> : <span className="pill bad">Dépense</span>}</td>
              <td data-label="Saisi par">{e.saisiPar || "—"}</td>
              <td data-label="Client">{e.client || "—"}</td>
              <td data-label="Appartement">{e.appartement || "—"}</td>
              <td data-label="Fournisseur">{e.fournisseur || "—"}</td>
              <td className="card-title">{e.designation || "—"}</td>
              <td className="c" data-label="Montant" style={{ color: e.type === "expense" ? "var(--bad)" : "var(--ok)", fontWeight: 600 }}>
                {e.type === "expense" ? "−" : "+"}{euros2(e.amount)}
              </td>
              <td className="tx-actions"><button onClick={() => delEntry(e)} className="ghost danger tx-del" title="Supprimer" aria-label="Supprimer">✕</button></td>
            </tr>
          ))}
          {unrecovered.length === 0 && <tr><td colSpan={9} className="empty-state">Rien depuis la dernière récupération.</td></tr>}
        </tbody>
      </table></div>
      <p className="note">
        Total en caisse = reliquat laissé à la dernière récupération ({euros2(baseline)}) + paiements clients ({euros2(sumClient)}) − dépenses ({euros2(sumExpense)}).
      </p>
    </>
  );
}

// ---- Formulaire de récupération : clôture les entrées en cours ----
// ---- Solde de départ (une seule fois, avant la première vraie récupération) ----
function StartingBalanceForm({ hasRecoveries, onConfirm, onCancel }) {
  const [startDate, setStartDate] = useState(isoDay(new Date()));
  const [startAmount, setStartAmount] = useState("");

  return (
    <div className="linen-form tone-info">
      {hasRecoveries && (
        <div className="msg warn">
          Attention : des récupérations existent déjà. Ce solde de départ créera une nouvelle entrée de base
          (la plus récente prévaut dans les calculs) — vérifie que c&apos;est bien ce que tu veux plutôt que de
          corriger une récupération existante.
        </div>
      )}
      <div className="linen-form-row">
        <label>Date <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} /></label>
        <label>Montant de départ € <input type="number" min="0" step="0.01" value={startAmount} onChange={e => setStartAmount(e.target.value)} style={{ width: 120 }} /></label>
      </div>
      <div className="tx-btn-row" style={{ display: "flex", gap: 8 }}>
        <button className="primary" onClick={() => onConfirm(startDate, startAmount)}>Enregistrer le solde de départ</button>
        <button onClick={onCancel}>Annuler</button>
      </div>
    </div>
  );
}

// Excel de sauvegarde téléchargé juste avant une récupération : l'état de la
// caisse tel qu'il était avant que les entrées soient rattachées à la récupération.
// Lève une erreur si le fichier ne peut pas être généré.
async function downloadRecoveryXLSX({ unrecovered, baseline, sumClient, sumExpense, totalEnCaisse, rec, left, note }) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Espèces");
  ws.columns = [
    { header: "Type", key: "type", width: 16 },
    { header: "Date", key: "date", width: 12 },
    { header: "Saisi par", key: "saisiPar", width: 16 },
    { header: "Client", key: "client", width: 26 },
    { header: "Appartement", key: "appartement", width: 16 },
    { header: "Date arrivée", key: "arrivalDate", width: 13 },
    { header: "Fournisseur", key: "fournisseur", width: 20 },
    { header: "Désignation", key: "designation", width: 30 },
    { header: "Montant (€)", key: "amount", width: 13 },
  ];
  ws.getRow(1).font = { bold: true };
  const sorted = [...unrecovered].sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
  for (const e of sorted) {
    ws.addRow({
      type: e.type === "client" ? "Paiement client" : "Dépense",
      date: fmtFrShort(e.date), saisiPar: e.saisiPar || "", client: e.client || "", appartement: e.appartement || "",
      arrivalDate: e.arrivalDate ? fmtFrShort(e.arrivalDate) : "", fournisseur: e.fournisseur || "",
      designation: e.designation || "", amount: Number(e.amount) || 0,
    });
  }
  ws.addRow([]);
  const now = new Date();
  const resume = [
    ["Reliquat de la dernière récupération", baseline],
    ["Total paiements clients", sumClient],
    ["Total dépenses", sumExpense],
    ["Total en caisse avant récupération", totalEnCaisse],
    ["Montant récupéré", rec],
    ["Laissé en caisse", left],
  ];
  for (const [label, value] of resume) {
    const r = ws.addRow({ type: label, amount: Math.round((Number(value) || 0) * 100) / 100 });
    r.font = { bold: true };
  }
  if (note) ws.addRow({ type: "Note", client: note });
  ws.addRow({ type: "Exporté le", client: now.toLocaleString("fr-FR") });
  ws.getColumn("amount").numFmt = "#,##0.00";

  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const hh = String(now.getHours()).padStart(2, "0"), mm = String(now.getMinutes()).padStart(2, "0");
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `recuperation_especes_${isoDay(now)}_${hh}h${mm}.xlsx`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function RecoverForm({ fs, unrecovered, totalEnCaisse, baseline, sumClient, sumExpense, onDone, setStatus, requestCode }) {
  const [amountRecovered, setAmountRecovered] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    setAmountRecovered(totalEnCaisse.toFixed(2));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rec = Number(amountRecovered) || 0;
  // Laissé en caisse = automatique, jamais saisi à la main : ce qui reste une fois
  // le montant récupéré soustrait du total (le total intègre déjà les dépenses,
  // puisque totalEnCaisse = reliquat + paiements clients - dépenses).
  const left = Math.max(0, Math.round((totalEnCaisse - rec) * 100) / 100);
  const montantValide = rec >= 0 && rec <= totalEnCaisse + 0.001;
  const totalPositif = totalEnCaisse > 0;
  const peutValider = montantValide && totalPositif;

  async function confirmRecovery() {
    if (!totalPositif) { setStatus("La caisse est vide ou négative, rien à récupérer."); return; }
    if (!montantValide) { setStatus("Le montant récupéré ne peut pas dépasser le total en caisse."); return; }
    requestCode(async () => {
      // Sauvegarde Excel d'abord : si elle échoue, rien n'est modifié.
      try {
        setStatus("Téléchargement de l'Excel de sauvegarde…");
        await downloadRecoveryXLSX({ unrecovered, baseline, sumClient, sumExpense, totalEnCaisse, rec, left, note });
      } catch (err) {
        setStatus("Récupération annulée : l'Excel de sauvegarde n'a pas pu être généré (" + err.message + "). Rien n'a été modifié.");
        return;
      }
      try {
        setStatus("Enregistrement de la récupération…");
        const date = isoDay(new Date());
        const entryIds = unrecovered.map(e => e.id);
        const recDoc = await fs.addDoc(fs.collection(fs.db, "cash_recoveries"), {
          date, amountRecovered: rec, amountLeftInBox: left, note: note || "",
          totalAvant: totalEnCaisse, entryIds, createdAt: new Date().toISOString(),
        });
        const batch = fs.writeBatch(fs.db);
        for (const id of entryIds) {
          batch.update(fs.doc(fs.db, "cash_entries", id), { recoveryId: recDoc.id });
        }
        await batch.commit();
        setStatus(`Récupération enregistrée : ${euros2(rec)} récupérés, ${euros2(left)} laissés en caisse.`);
        onDone();
      } catch (err) { setStatus("Erreur : " + err.message); }
    });
  }

  return (
    <div className="linen-form tone-ok">
      <div className="linen-form-row">
        <div style={{ fontSize: 13 }}><strong>Total en caisse à répartir : {euros2(totalEnCaisse)}</strong></div>
      </div>
      <div className="linen-form-row">
        <label>Montant récupéré € <input type="number" step="0.01" min="0" max={totalEnCaisse} value={amountRecovered} onChange={e => setAmountRecovered(e.target.value)} style={{ width: 110 }} /></label>
        <label>Laissé en caisse €
          <input type="text" value={euros2(left)} disabled style={{ width: 110 }} />
        </label>
        <label style={{ flex: 1 }}>Note <input type="text" value={note} onChange={e => setNote(e.target.value)} style={{ width: "100%" }} /></label>
      </div>
      {!montantValide && <div className="msg bad">Le montant récupéré ne peut pas dépasser le total en caisse ({euros2(totalEnCaisse)}).</div>}
      <button className="primary" onClick={confirmRecovery} disabled={!peutValider}>Confirmer la récupération</button>
    </div>
  );
}

// ---- Historique des récupérations ----
function CashHistory({ recoveries, entries, fs, reload, setStatus, requestCode }) {
  function exportRecoveryCSV(rec) {
    const linked = entries.filter(e => e.recoveryId === rec.id);
    const rows = [["Type", "Date", "Saisi par", "Client", "Appartement", "Date arrivée", "Fournisseur", "Désignation", "Montant"]];
    for (const e of linked) {
      rows.push([
        e.type === "client" ? "Paiement client" : "Dépense",
        fmtFrShort(e.date), e.saisiPar || "", e.client || "", e.appartement || "",
        e.arrivalDate ? fmtFrShort(e.arrivalDate) : "", e.fournisseur || "", e.designation || "", e.amount,
      ]);
    }
    rows.push([]);
    rows.push(["Récupéré", "", "", "", "", "", "", "", rec.amountRecovered]);
    rows.push(["Laissé en caisse", "", "", "", "", "", "", "", rec.amountLeftInBox]);
    downloadEntriesCSV(`recuperation_especes_${rec.date}.csv`, rows);
  }

  // Supprime une récupération (ou un solde de départ, qui est le même type de
  // document). Libère d'abord les entrées liées si besoin, pour ne jamais les
  // laisser orphelines avec un recoveryId pointant vers un document supprimé.
  async function delRecovery(rec) {
    const isSoldeDepart = (rec.note || "").toLowerCase().includes("solde de départ")
      || (rec.note || "").toLowerCase().includes("solde de depart");
    if (!confirm(`Êtes-vous sûr de vouloir supprimer "${rec.note || "cette récupération"}" du ${fmtFrShort(rec.date)} ?`)) return;
    const doDelete = async () => {
      try {
        setStatus("Suppression…");
        const linked = entries.filter(e => e.recoveryId === rec.id);
        if (linked.length > 0) {
          const batch = fs.writeBatch(fs.db);
          for (const e of linked) {
            batch.update(fs.doc(fs.db, "cash_entries", e.id), { recoveryId: null });
          }
          await batch.commit();
        }
        await fs.deleteDoc(fs.doc(fs.db, "cash_recoveries", rec.id));
        await reload();
        setStatus("Récupération supprimée.");
      } catch (err) { setStatus("Erreur : " + err.message); }
    };
    if (isSoldeDepart) requestCode(doDelete); else await doDelete();
  }

  return (
    <>
      <div className="recap-head">
        <div>
          <div className="recap-title">Historique des récupérations</div>
          <div className="recap-sub">Chaque récupération est exportable individuellement</div>
        </div>
      </div>
      <div className="tbl-wrap"><table className="tbl tbl-cards">
        <thead>
          <tr>
            <th>Date</th><th className="c">Total avant</th><th className="c">Récupéré</th>
            <th className="c">Laissé en caisse</th><th>Note</th><th></th>
          </tr>
        </thead>
        <tbody>
          {recoveries.map(r => (
            <tr key={r.id}>
              <td className="card-title">{fmtFrShort(r.date)}</td>
              <td className="c" data-label="Total avant">{euros2(r.totalAvant)}</td>
              <td className="c" data-label="Récupéré" style={{ fontWeight: 700, color: "var(--ok)" }}>{euros2(r.amountRecovered)}</td>
              <td className="c" data-label="Laissé en caisse">{euros2(r.amountLeftInBox)}</td>
              <td data-label="Note" className="card-full">{r.note || "—"}</td>
              <td className="tx-actions" style={{ whiteSpace: "nowrap" }}>
                <button onClick={() => exportRecoveryCSV(r)} className="ghost" style={{ color: "var(--ok)" }}>📥 Excel</button>
                <button onClick={() => delRecovery(r)} className="ghost danger tx-del" title="Supprimer" aria-label="Supprimer">✕</button>
              </td>
            </tr>
          ))}
          {recoveries.length === 0 && <tr><td colSpan={6} className="empty-state">Aucune récupération enregistrée.</td></tr>}
        </tbody>
      </table></div>
    </>
  );
}

export default function TaxesPage() {
  const [subtab, setSubtab] = useState("impayees");
  return (
    <div className="taxes-page">
      <div className="toolbar" style={{ paddingBottom: 0 }}>
        <div className="quick tabs">
          <button onClick={() => setSubtab("impayees")} className={subtab === "impayees" ? "primary" : ""}>Taxes impayées</button>
          <button onClick={() => setSubtab("especes")} className={subtab === "especes" ? "primary" : ""}>Gestion des espèces</button>
        </div>
      </div>
      {subtab === "impayees" && <TaxesImpayees />}
      {subtab === "especes" && <CashManagement />}
    </div>
  );
}
