// components/admin/Journal.js
// Espace admin > Journal : qui a fait quoi, jour par jour. L'auteur de chaque ligne est
// déterminé par le serveur à partir du code saisi au verrou d'entrée.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/router";
import { adminCall, Erreur } from "./api";
import { TYPES, libelleZone } from "../../lib/journal";
import { annuaire, personneDe, filtrer, optionsFiltres, momentAction } from "../../lib/journalVue";

const TZ = "Europe/Paris";
const SANS_FILTRE = { qui: "", type: "", zone: "", cherche: "" };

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

function jourDe(iso) {
  return iso ? new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)) : "";
}

// Heure de l'action ; la date en plus si l'action date d'un autre jour que la page affichée.
function quand(iso, jour) {
  if (!iso) return "";
  if (jourDe(iso) === jour) return heure(iso);
  return `${new Date(iso).toLocaleDateString("fr-FR", { timeZone: TZ, day: "numeric", month: "numeric" })} ${heure(iso)}`;
}

function jourLisible(jour) {
  return new Date(`${jour}T12:00:00Z`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function csv(lignes, ann, jour) {
  const esc = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const tete = ["n°", "heure de l'action", "notée au journal à", "qui", "précision", "admin", "action", "zone", "page", "document", "changements", "appareil", "adresse IP"];
  const corps = lignes.map(e => {
    const p = personneDe(e, ann);
    const m = momentAction(e);
    return [
      e.n, quand(m.fait, jour), m.envoye ? quand(m.envoye, jour) : "", p.nom, [p.alors ? `noté « ${p.alors} »` : "", p.note].filter(Boolean).join(" ; "),
      e.admin ? "oui" : "", TYPES[e.type] || e.type, libelleZone(e.collection), e.page || "", e.docId || "",
      (e.changements || []).map(c => `${c.champ} : ${c.avant || "∅"} → ${c.apres || "∅"}`).join(" | "), e.appareil || "", e.ip || "",
    ].map(esc).join(";");
  });
  return "\ufeff" + [tete.map(esc).join(";"), ...corps].join("\r\n");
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
  const [utilisateurs, setUtilisateurs] = useState([]);
  // Les filtres restent quand on change de jour (suivre une personne d'un jour à l'autre).
  const [f, setF] = useState(SANS_FILTRE);
  const [choisis, setChoisis] = useState({}); // clé personne -> prénom, pour garder le choix affiché
  const changer = (k, v) => setF(prev => ({ ...prev, [k]: v }));

  const charger = useCallback(async (j) => {
    setBusy(true); setErr(null);
    try { setData(await adminCall(router, `/api/admin/journal?jour=${encodeURIComponent(j)}`)); }
    catch (e) { setErr(e); setData(null); }
    finally { setBusy(false); }
  }, [router]);

  useEffect(() => { charger(jour); }, [jour, charger]);

  // Prénoms actuels des utilisateurs : une personne renommée reste UNE seule personne.
  useEffect(() => {
    adminCall(router, "/api/admin/utilisateurs").then(d => setUtilisateurs(d.utilisateurs || [])).catch(() => { /* noms du journal seulement */ });
  }, [router]);

  const ann = useMemo(() => annuaire(utilisateurs), [utilisateurs]);
  const entrees = useMemo(() => (data ? [...data.entrees].reverse() : []), [data]);
  const opts = useMemo(() => optionsFiltres(entrees, f, utilisateurs, choisis), [entrees, f, utilisateurs, choisis]);
  const filtrees = useMemo(() => filtrer(entrees, f, ann), [entrees, f, ann]);
  const actifs = ["qui", "type", "zone", "cherche"].filter(k => f[k]).length;

  function choisirPersonne(cle) {
    const p = opts.personnes.flatMap(g => g.options).find(o => o.cle === cle);
    if (p) setChoisis(c => ({ ...c, [cle]: p.nom }));
    changer("qui", cle);
  }

  function telecharger() {
    const blob = new Blob([csv(filtrees, ann, jour)], { type: "text/csv;charset=utf-8" });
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
        par <b>son code</b>, sous son prénom actuel. Les lignes de l&apos;ancien code commun sont à part : le prénom
        indiqué y était choisi dans la page (simple déclaration, non vérifiée).
      </p>

      <div className="jr-barre">
        <button className="ghost" onClick={() => setJour(j => decaler(j, -1))} disabled={busy} aria-label="Jour précédent">◀</button>
        <input type="date" value={jour} max={aujourdhui()} onChange={e => e.target.value && setJour(e.target.value)} aria-label="Jour affiché" />
        <button className="ghost" onClick={() => setJour(j => decaler(j, 1))} disabled={busy || jour >= aujourdhui()} aria-label="Jour suivant">▶</button>
        <span className="jr-jour">{jourLisible(jour)}</span>
        <button className="ghost" onClick={() => charger(jour)} disabled={busy}>{busy ? "Lecture…" : "Actualiser"}</button>
        <button className="ghost push-right" onClick={telecharger} disabled={!filtrees.length}>Télécharger (Excel CSV)</button>
      </div>

      <div className="jr-filtres" role="group" aria-label="Filtres du journal">
        <label className="jr-filtre">
          <span>Personne</span>
          <select value={f.qui} onChange={e => choisirPersonne(e.target.value)}>
            <option value="">Toutes ({opts.tous.qui})</option>
            {opts.personnes.map(g => (
              <optgroup key={g.id} label={g.libelle}>
                {g.options.map(p => <option key={p.cle} value={p.cle}>{p.nom} ({p.n})</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="jr-filtre">
          <span>Action</span>
          <select value={f.type} onChange={e => changer("type", e.target.value)}>
            <option value="">Toutes ({opts.tous.type})</option>
            {opts.types.map(t => <option key={t.cle} value={t.cle}>{t.nom} ({t.n})</option>)}
          </select>
        </label>
        <label className="jr-filtre">
          <span>Zone</span>
          <select value={f.zone} onChange={e => changer("zone", e.target.value)}>
            <option value="">Toutes ({opts.tous.zone})</option>
            {opts.zones.map(z => <option key={z.cle} value={z.cle}>{z.nom} ({z.n})</option>)}
          </select>
        </label>
        <label className="jr-filtre jr-filtre-cherche">
          <span>Rechercher</span>
          <input type="search" placeholder="Client, montant, appartement…" value={f.cherche} onChange={e => changer("cherche", e.target.value)} />
        </label>
        {actifs > 0 && <button className="ghost jr-effacer" onClick={() => setF(SANS_FILTRE)}>Effacer les filtres ({actifs})</button>}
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

      {data && actifs > 0 && <p className="admin-note jr-compte" aria-live="polite">{filtrees.length} action(s) affichée(s) sur {entrees.length}.</p>}

      {data && (
        <div className="tbl-wrap"><table className="tbl admin-tbl jr-tbl">
          <thead><tr><th>Heure</th><th>Qui</th><th>Action</th><th>Où</th><th>Détail</th></tr></thead>
          <tbody>
            {filtrees.map(e => {
              const p = personneDe(e, ann);
              const m = momentAction(e);
              return (
                <tr key={e.n} className={`jr-${e.type}`}>
                  <td className="jr-heure">{quand(m.fait, jour)}<div className="admin-note">n° {e.n}{m.envoye ? ` · noté à ${quand(m.envoye, jour)}` : ""}</div></td>
                  <td>
                    <b>{p.nom}</b>{e.admin ? <span className="pill info jr-admin">admin</span> : null}
                    {p.alors ? <div className="admin-note">noté « {p.alors} » à ce moment-là</div> : null}
                    {p.note ? <div className="admin-note">{p.note}</div> : null}
                  </td>
                  <td>{TYPES[e.type] || e.type}</td>
                  <td>{libelleZone(e.collection)}{e.docId ? <div className="admin-note jr-doc">{e.docId}</div> : null}{e.page ? <div className="admin-note">{e.page}</div> : null}</td>
                  <td>
                    <Changements liste={e.changements} />
                    {e.collection === "session" && <div className="admin-note">{[e.appareil, e.ip].filter(Boolean).join(" · ")}</div>}
                  </td>
                </tr>
              );
            })}
            {filtrees.length === 0 && (
              <tr><td colSpan={5} className="admin-note">
                {entrees.length ? <>Aucune action pour ces filtres ce jour-là. <button className="linklike" onClick={() => setF(SANS_FILTRE)}>Effacer les filtres</button></> : "Aucune action ce jour-là."}
              </td></tr>
            )}
          </tbody>
        </table></div>
      )}
    </section>
  );
}
