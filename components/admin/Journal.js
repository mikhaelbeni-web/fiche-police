// components/admin/Journal.js
// Espace admin > Journal : qui a fait quoi, jour par jour. L'auteur de chaque ligne est
// déterminé par le serveur à partir du code saisi au verrou d'entrée.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/router";
import { adminCall, Erreur } from "./api";
import { TYPES, libelleZone } from "../../lib/journal";

const TZ = "Europe/Paris";

function aujourdhui() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function decaler(jour, n) {
  const d = new Date(`${jour}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function heure(iso) {
  return iso ? new Date(iso).toLocaleTimeString("fr-FR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
}

function jourLisible(jour) {
  return new Date(`${jour}T12:00:00Z`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function auteur(e) {
  let s = e.qui || "?";
  if (e.qui === "Code commun" && e.declare) s += ` (dit : ${e.declare})`;
  return s;
}

function csv(lignes) {
  const esc = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const tete = ["n°", "heure", "qui", "admin", "action", "zone", "page", "document", "changements", "appareil", "adresse IP"];
  const corps = lignes.map(e => [
    e.n, heure(e.ts), auteur(e), e.admin ? "oui" : "", TYPES[e.type] || e.type, libelleZone(e.collection), e.page || "", e.docId || "",
    (e.changements || []).map(c => `${c.champ} : ${c.avant || "∅"} → ${c.apres || "∅"}`).join(" | "), e.appareil || "", e.ip || "",
  ].map(esc).join(";"));
  return "﻿" + [tete.map(esc).join(";"), ...corps].join("\r\n");
}

function Changements({ liste }) {
  const [ouvert, setOuvert] = useState(false);
  if (!liste || !liste.length) return null;
  const vus = ouvert ? liste : liste.slice(0, 3);
  return (
    <ul className="jr-chg">
      {vus.map((c, i) => (
        <li key={i}>
          <span className="jr-champ">{c.champ}</span>{" "}
          {c.avant ? <del>{c.avant}</del> : null}
          {c.avant && c.apres ? " → " : null}
          {c.apres ? <ins>{c.apres}</ins> : null}
        </li>
      ))}
      {liste.length > 3 && (
        <li><button className="linklike" onClick={() => setOuvert(o => !o)}>{ouvert ? "Moins" : `+ ${liste.length - 3} autre(s)`}</button></li>
      )}
    </ul>
  );
}

export default function Journal() {
  const router = useRouter();
  const [jour, setJour] = useState(aujourdhui);
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [qui, setQui] = useState("");
  const [type, setType] = useState("");
  const [zone, setZone] = useState("");
  const [cherche, setCherche] = useState("");

  const charger = useCallback(async (j) => {
    setBusy(true); setErr(null);
    try { setData(await adminCall(router, `/api/admin/journal?jour=${encodeURIComponent(j)}`)); }
    catch (e) { setErr(e); setData(null); }
    finally { setBusy(false); }
  }, [router]);

  useEffect(() => { charger(jour); }, [jour, charger]);

  const entrees = useMemo(() => (data ? [...data.entrees].reverse() : []), [data]);
  const personnes = useMemo(() => [...new Set(entrees.map(auteur))].sort((a, b) => a.localeCompare(b, "fr")), [entrees]);
  const zones = useMemo(() => [...new Set(entrees.map(e => e.collection).filter(Boolean))].sort(), [entrees]);
  const filtrees = entrees.filter(e => {
    if (qui && auteur(e) !== qui) return false;
    if (type && e.type !== type) return false;
    if (zone && e.collection !== zone) return false;
    if (cherche) {
      const t = cherche.toLocaleLowerCase("fr");
      const tout = [auteur(e), e.docId, e.page, libelleZone(e.collection), ...(e.changements || []).flatMap(c => [c.champ, c.avant, c.apres])].join(" ").toLocaleLowerCase("fr");
      if (!tout.includes(t)) return false;
    }
    return true;
  });

  function telecharger() {
    const blob = new Blob([csv(filtrees)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `journal-${jour}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  return (
    <section className="rg-card jr">
      <h3>Journal : qui a fait quoi</h3>
      <p className="admin-note">
        Chaque connexion, ajout, modification ou suppression faite dans le logiciel, avec la personne déterminée
        par <b>son code</b>. Avec l&apos;ancien code commun, la ligne indique « Code commun » et le prénom choisi
        dans la page entre parenthèses (simple déclaration, non vérifiée).
      </p>

      <div className="jr-barre">
        <button className="ghost" onClick={() => setJour(j => decaler(j, -1))} disabled={busy}>◀</button>
        <input type="date" value={jour} max={aujourdhui()} onChange={e => e.target.value && setJour(e.target.value)} />
        <button className="ghost" onClick={() => setJour(j => decaler(j, 1))} disabled={busy || jour >= aujourdhui()}>▶</button>
        <span className="jr-jour">{jourLisible(jour)}</span>
        <button className="ghost" onClick={() => charger(jour)} disabled={busy}>{busy ? "Lecture…" : "Actualiser"}</button>
        <button className="ghost push-right" onClick={telecharger} disabled={!filtrees.length}>Télécharger (Excel CSV)</button>
      </div>

      <div className="jr-filtres">
        <select value={qui} onChange={e => setQui(e.target.value)}>
          <option value="">Toutes les personnes</option>
          {personnes.map(p => <option key={p}>{p}</option>)}
        </select>
        <select value={type} onChange={e => setType(e.target.value)}>
          <option value="">Toutes les actions</option>
          {Object.entries(TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select value={zone} onChange={e => setZone(e.target.value)}>
          <option value="">Toutes les zones</option>
          {zones.map(z => <option key={z} value={z}>{libelleZone(z)}</option>)}
        </select>
        <input type="search" placeholder="Rechercher (client, montant, appartement…)" value={cherche} onChange={e => setCherche(e.target.value)} />
      </div>

      <Erreur e={err} />

      {data && (
        (data.manquants.length || data.falsifiees.length) ? (
          <div className="jr-alerte" role="alert">
            {data.manquants.length > 0 && <div><b>{data.manquants.length} entrée(s) manquante(s)</b> (n° {data.manquants.slice(0, 20).join(", ")}{data.manquants.length > 20 ? "…" : ""}) : supprimée(s) de la base, ou écriture interrompue.</div>}
            {data.falsifiees.length > 0 && <div><b>{data.falsifiees.length} entrée(s) modifiée(s) ou fabriquée(s)</b> hors du logiciel (signature fausse) : ignorée(s).</div>}
          </div>
        ) : (
          <div className="admin-ok">{data.total} entrée(s) ce jour-là, aucune manquante ni modifiée.</div>
        )
      )}

      {data && (
        <div className="tbl-wrap"><table className="tbl admin-tbl jr-tbl">
          <thead><tr><th>Heure</th><th>Qui</th><th>Action</th><th>Où</th><th>Détail</th></tr></thead>
          <tbody>
            {filtrees.map(e => (
              <tr key={e.n} className={`jr-${e.type}`}>
                <td className="jr-heure">{heure(e.ts)}<div className="admin-note">n° {e.n}</div></td>
                <td><b>{auteur(e)}</b>{e.admin ? <span className="pill info jr-admin">admin</span> : null}</td>
                <td>{TYPES[e.type] || e.type}</td>
                <td>{libelleZone(e.collection)}{e.docId ? <div className="admin-note jr-doc">{e.docId}</div> : null}{e.page ? <div className="admin-note">{e.page}</div> : null}</td>
                <td>
                  <Changements liste={e.changements} />
                  {e.collection === "session" && <div className="admin-note">{[e.appareil, e.ip].filter(Boolean).join(" · ")}</div>}
                </td>
              </tr>
            ))}
            {filtrees.length === 0 && <tr><td colSpan={5} className="admin-note">Aucune action {entrees.length ? "pour ces filtres" : "ce jour-là"}.</td></tr>}
          </tbody>
        </table></div>
      )}
    </section>
  );
}
