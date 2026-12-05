// pages/codes.js
// Codes des boîtes à clés statiques par résidence (ménage, garde-bagages, portail...).
// Création, consultation, modification, suppression à tout moment. Persistance Firebase.

import { useState, useEffect, useRef } from "react";
import Head from "next/head";
import CodesTabs from "../components/CodesTabs";
import { codesPageProps } from "../lib/adminAuth";

function emptyForm() {
  return { residence: "Lantiez", residenceAutre: "", emplacement: "", code: "" };
}

// Résidences fixes proposées par défaut. "Autre" permet de saisir un nom libre
// pour une résidence non listée, sans jamais recréer une variante mal orthographiée
// des résidences connues (ce qui causait des doublons "Lantiez" / "LANTIEZ").
const RESIDENCES_FIXED = ["Lantiez", "Villiers", "Belleville"];

function Codes({ isAdmin }) {
  const [ready, setReady] = useState(false);
  const [configured, setConfigured] = useState(true);
  const [fs, setFs] = useState(null);
  const [codes, setCodes] = useState([]);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");

  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState(null);
  const [form, setForm] = useState(emptyForm());
  const formRef = useRef(null);

  // Téléphone : le formulaire s'ouvre en haut de la liste — on le ramène à
  // l'écran après « Modifier » sur une ligne basse (présentation seulement).
  useEffect(() => {
    if (!showForm || !formRef.current || typeof window === "undefined") return;
    if (window.matchMedia && window.matchMedia("(max-width: 640px)").matches) {
      formRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [showForm, editId]);

  useEffect(() => {
    (async () => {
      const { isFirebaseConfigured } = await import("../lib/firebase");
      if (!isFirebaseConfigured()) { setConfigured(false); setReady(true); return; }
      const { db } = await import("../lib/firebase");
      const { collection, doc, getDocs, addDoc, updateDoc, deleteDoc, query, orderBy } = await import("../lib/firestoreTrace");
      const api = { db, collection, doc, getDocs, addDoc, updateDoc, deleteDoc, query, orderBy };
      setFs(api);
      await loadAll(api);
      setReady(true);
    })();
  }, []);

  async function loadAll(api) {
    setStatus("Chargement…");
    const snap = await api.getDocs(api.query(api.collection(api.db, "access_codes"), api.orderBy("residence", "asc")));
    setCodes(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    setStatus("");
  }

  function openNew() {
    setEditId(null);
    setForm(emptyForm());
    setShowForm(true);
  }
  function openEdit(c) {
    setEditId(c.id);
    const isFixed = RESIDENCES_FIXED.includes(c.residence);
    setForm({
      residence: isFixed ? c.residence : "Autre",
      residenceAutre: isFixed ? "" : (c.residence || ""),
      emplacement: c.emplacement || "", code: c.code || "",
    });
    setShowForm(true);
  }

  async function save() {
    const finalResidence = form.residence === "Autre" ? form.residenceAutre.trim() : form.residence;
    if (!finalResidence || !form.emplacement.trim() || !form.code.trim()) {
      setStatus("Résidence, emplacement et code sont requis.");
      return;
    }
    try {
      setStatus("Enregistrement…");
      const payload = { residence: finalResidence, emplacement: form.emplacement.trim(), code: form.code.trim() };
      if (editId) await fs.updateDoc(fs.doc(fs.db, "access_codes", editId), payload);
      else await fs.addDoc(fs.collection(fs.db, "access_codes"), { ...payload, createdAt: new Date().toISOString() });
      setShowForm(false);
      await loadAll(fs);
      setStatus("Code enregistré.");
    } catch (err) { setStatus("Erreur : " + err.message); }
  }

  async function del(id) {
    if (!confirm("Êtes-vous sûr de vouloir supprimer ce code ?")) return;
    await fs.deleteDoc(fs.doc(fs.db, "access_codes", id));
    await loadAll(fs);
  }

  if (!ready) return <div className="menage-page"><div className="recap"><div className="empty-state">Chargement…</div></div></div>;
  if (!configured) {
    return (
      <>
        <div className="toolbar"><h1>Codes</h1></div>
        <div className="menage-page"><div className="recap">
          <div className="recap-title">Configuration Firebase requise</div>
          <p style={{ color: "var(--muted)", fontSize: 14 }}>Voir README-FIREBASE.md pour activer cet onglet.</p>
        </div></div>
      </>
    );
  }

  const filtered = codes.filter(c => {
    if (!search.trim()) return true;
    const s = search.toLowerCase();
    return (c.residence || "").toLowerCase().includes(s)
      || (c.emplacement || "").toLowerCase().includes(s)
      || (c.code || "").includes(search);
  });

  const byResidence = {};
  for (const c of filtered) {
    // Fusionne visuellement les doublons de casse déjà en base (ex. "LANTIEZ" vs "Lantiez")
    // en les regroupant sous le libellé canonique si ça correspond à une résidence fixe.
    const match = RESIDENCES_FIXED.find(r => r.toLowerCase() === (c.residence || "").trim().toLowerCase());
    const key = match || c.residence;
    if (!byResidence[key]) byResidence[key] = [];
    byResidence[key].push(c);
  }
  const residences = Object.keys(byResidence).sort((a, b) => a.localeCompare(b));

  return (
    <>
      <Head><title>Codes d&apos;accès</title></Head>
      <div className="toolbar codes-toolbar">
        <h1>Codes</h1>
        <div className="field">
          <label>Rechercher</label>
          <input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="résidence, emplacement, code…" style={{ minWidth: 200 }} />
        </div>
        <button className="primary" onClick={openNew}>+ Nouveau code</button>
        <span className="status">{status}</span>
      </div>

      <CodesTabs isAdmin={isAdmin} current="/codes" />
      <div className="menage-page codes-page">
        <div className="recap">
          {showForm && (
            <div className="linen-form codes-form" ref={formRef} style={{ marginBottom: 18 }}>
              <div className="form-title">
                {editId ? "Modifier le code" : "Nouveau code"}
              </div>
              <div className="linen-form-row">
                <label>Résidence
                  <select value={form.residence} onChange={e => setForm({ ...form, residence: e.target.value })}>
                    {RESIDENCES_FIXED.map(r => <option key={r} value={r}>{r}</option>)}
                    <option value="Autre">Autre…</option>
                  </select>
                </label>
                {form.residence === "Autre" && (
                  <label>Nom de la résidence <input type="text" value={form.residenceAutre} onChange={e => setForm({ ...form, residenceAutre: e.target.value })} placeholder="ex. rue Lecourbe" style={{ width: 180 }} /></label>
                )}
                <label>Emplacement <input type="text" value={form.emplacement} onChange={e => setForm({ ...form, emplacement: e.target.value })} placeholder="ex. boîte à clé ménage, portail…" style={{ width: 260 }} /></label>
                <label>Code <input type="text" value={form.code} onChange={e => setForm({ ...form, code: e.target.value })} style={{ width: 120 }} /></label>
              </div>
              <div className="codes-form-actions" style={{ display: "flex", gap: 8 }}>
                <button className="primary" onClick={save}>Enregistrer</button>
                <button onClick={() => setShowForm(false)}>Annuler</button>
              </div>
              {status && <div className="codes-form-status">{status}</div>}
            </div>
          )}

          {residences.map(r => (
            <div className="resid" key={r}>
              <div className="resid-head"><span className="resid-name">{r}</span><span className="resid-count">{byResidence[r].length} code(s)</span></div>
              <div className="tbl-wrap"><table className="tbl tbl-cards codes-tbl">
                <thead><tr><th>Emplacement</th><th>Code</th><th></th></tr></thead>
                <tbody>
                  {byResidence[r].map(c => (
                    <tr key={c.id}>
                      <td className="card-title">{c.emplacement}</td>
                      <td data-label="Code" className="codes-code" style={{ fontWeight: 700, fontFamily: "monospace", fontSize: 14 }}>{c.code}</td>
                      <td className="codes-actions" style={{ whiteSpace: "nowrap" }}>
                        <button onClick={() => openEdit(c)} className="ghost">Modifier</button>
                        <button onClick={() => del(c.id)} className="ghost danger icon-btn" title="Supprimer" aria-label="Supprimer">✕</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            </div>
          ))}
          {residences.length === 0 && <div className="empty-state">Aucun code enregistré.</div>}
        </div>
      </div>
    </>
  );
}

// Rendu serveur : seul le serveur sait si la session est admin. Pour un
// non-admin, isAdmin = false : seul le petit lien « 🔒 Admin » (vers la connexion) est rendu.
export function getServerSideProps(ctx) {
  return codesPageProps(ctx);
}

export default function CodesPage({ isAdmin = false }) {
  return <Codes isAdmin={isAdmin} />;
}
