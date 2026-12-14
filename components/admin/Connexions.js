// components/admin/Connexions.js
// Espace admin > Connexions : repérer un code personnel volé.
//   1. Alertes : connexion hors des horaires de la personne, depuis un appareil nouveau
//      pour elle, ou codes faux tapés à la suite. Prévenir, jamais bloquer.
//   2. Appareils connectés en ce moment, avec un bouton « Déconnecter » par appareil.
//   3. Horaires habituels de chaque personne (le veilleur de nuit a les siens) et
//      appareils déjà utilisés.
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/router";
import { adminCall, Erreur } from "./api";

const API = "/api/admin/connexions";
const TZ = "Europe/Paris";

function quand(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const jour = d.toLocaleDateString("fr-FR", { timeZone: TZ, weekday: "short", day: "2-digit", month: "2-digit" });
  const h = d.toLocaleTimeString("fr-FR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  const auj = new Date().toLocaleDateString("fr-FR", { timeZone: TZ });
  return d.toLocaleDateString("fr-FR", { timeZone: TZ }) === auj ? `aujourd'hui ${h}` : `${jour} ${h}`;
}

function heure(iso) {
  return iso ? new Date(iso).toLocaleTimeString("fr-FR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }) : "";
}

function ilYa(iso) {
  if (!iso) return "";
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (min < 2) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  return `il y a ${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
}

const ICONE = { "Téléphone": "📱", "Tablette": "📱", "Ordinateur": "🖥️" };
function Appareil({ type, libelle }) {
  return <span className="cx-app"><span aria-hidden="true">{ICONE[type] || "❔"}</span> {libelle || "Appareil inconnu"}</span>;
}

function texteAlerte(a) {
  const m = a.motifs || [];
  if (m.includes("codes-refuses")) return <><b>{a.essais || 5} codes faux</b> tapés à la suite à {a.heure}</>;
  const parties = [];
  if (m.includes("hors-horaires")) parties.push(<span key="h">à <b>{a.heure}</b>, en dehors de ses horaires ({a.plage})</span>);
  if (m.includes("nouvel-appareil")) parties.push(<span key="a">depuis un <b>appareil jamais utilisé par cette personne</b></span>);
  return <><b>{a.nom}</b> s&apos;est connecté(e) {parties.reduce((acc, p, i) => (i ? [...acc, " et ", p] : [p]), [])}</>;
}

function PlageEditeur({ personne, plageDefaut, busy, onEnregistrer }) {
  const initial = personne.plage ? (personne.plage.libre ? "libre" : "perso") : "defaut";
  const [mode, setMode] = useState(initial);
  const [debut, setDebut] = useState(personne.plage && personne.plage.debut ? personne.plage.debut : plageDefaut.debut);
  const [fin, setFin] = useState(personne.plage && personne.plage.fin ? personne.plage.fin : plageDefaut.fin);
  const change = mode !== initial || (mode === "perso" && (debut !== personne.plage?.debut || fin !== personne.plage?.fin));
  const nuit = mode === "perso" && debut && fin && fin < debut;
  const valeur = mode === "defaut" ? null : mode === "libre" ? { libre: true } : { debut, fin };
  return (
    <div className="cx-plage">
      <select value={mode} onChange={e => setMode(e.target.value)} aria-label={`Horaires de ${personne.nom}`} disabled={busy}>
        <option value="defaut">Par défaut ({plageDefaut.debut.replace(":", "h")} – {plageDefaut.fin.replace(":", "h")})</option>
        <option value="perso">Horaires personnalisés</option>
        <option value="libre">Toutes heures (aucune alerte d&apos;horaire)</option>
      </select>
      {mode === "perso" && (
        <span className="cx-heures">
          <label>de <input type="time" value={debut} onChange={e => setDebut(e.target.value)} disabled={busy} /></label>
          <label>à <input type="time" value={fin} onChange={e => setFin(e.target.value)} disabled={busy} /></label>
          {nuit && <span className="admin-note">(nuit : jusqu&apos;au lendemain)</span>}
        </span>
      )}
      {change && (
        <button className="primary" disabled={busy || (mode === "perso" && (!debut || !fin || debut === fin))}
          onClick={() => onEnregistrer(valeur)}>{busy ? "…" : "Enregistrer"}</button>
      )}
    </div>
  );
}

export default function Connexions({ onCompte }) {
  const router = useRouter();
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState("load");
  const [toutes, setToutes] = useState(false);
  const [info, setInfo] = useState("");

  const charger = useCallback(async () => {
    setErr(null);
    try {
      const d = await adminCall(router, API);
      setData(d);
      if (onCompte) onCompte(d.alertes.filter(a => !a.vue).length);
    } catch (e) { setErr(e); }
    finally { setBusy(""); }
  }, [router, onCompte]);

  useEffect(() => { charger(); }, [charger]);

  async function action(body, cle, message) {
    setBusy(cle); setErr(null); setInfo("");
    try {
      await adminCall(router, body.op === "plage" ? "/api/admin/utilisateurs" : API, { method: "POST", body: JSON.stringify(body.op === "plage" ? { op: "modifier", id: body.id, plage: body.plage } : body) });
      if (message) setInfo(message);
      await charger();
    } catch (e) { setErr(e); setBusy(""); }
  }

  function deconnecter(s, estMoi) {
    const qui = `${s.nom} (${s.appareil || "appareil inconnu"}${s.ip ? `, IP ${s.ip}` : ""})`;
    const texte = estMoi
      ? "C'est CET appareil : tu seras déconnecté(e) toi-même et devras retaper ton code. Continuer ?"
      : `Déconnecter ${qui} ?\n\nSon écran se verrouille au plus tard dans 2 minutes et la personne devra retaper son code. Si son code a été volé, change-le aussi dans l'onglet Utilisateurs.`;
    if (!window.confirm(texte)) return;
    action({ op: "deconnecter", sid: s.sid }, "dec:" + s.sid, `${s.nom} est déconnecté(e) de « ${s.appareil || "appareil inconnu"} » (effet sous 2 minutes au plus).`);
  }

  if (busy === "load") return <div className="admin-note">Lecture…</div>;
  if (!data) return <Erreur e={err} />;

  const nonVues = data.alertes.filter(a => !a.vue);
  const alertes = toutes ? data.alertes : nonVues;
  const enPoste = data.personnes.filter(p => p.enPoste);

  return (
    <div className="cx">
      {info && <div className="usr-donne" role="status">{info}<button className="ghost" onClick={() => setInfo("")}>OK</button></div>}
      <Erreur e={err} />

      <section className="rg-card">
        <h3>
          Alertes
          <span role="status" aria-atomic="true" className={`cx-compte${nonVues.length ? " on" : ""}`}>
            {nonVues.length ? `${nonVues.length} non vue${nonVues.length > 1 ? "s" : ""}` : "Aucune nouvelle"}
          </span>
        </h3>
        <p className="admin-note">
          Une alerte prévient, elle ne bloque pas. Elle part quand quelqu&apos;un se connecte <b>en dehors de ses horaires</b>,
          depuis <b>un appareil qu&apos;elle n&apos;avait jamais utilisé</b>, ou quand <b>5 codes faux</b> sont tapés à la suite.
          Si une connexion te paraît suspecte : déconnecte l&apos;appareil ci-dessous, puis change le code de la personne (onglet Utilisateurs).
        </p>
        <div className="admin-actions">
          <label className="usr-poste"><input type="checkbox" checked={toutes} onChange={e => setToutes(e.target.checked)} /> Afficher aussi les alertes déjà vues</label>
          {nonVues.length > 1 && <button className="ghost" disabled={!!busy} onClick={() => action({ op: "vu", ids: "tout" }, "vu-tout")}>Tout marquer comme vu</button>}
          <button className="ghost push-right" disabled={!!busy} onClick={() => { setBusy("reload"); charger(); }}>{busy === "reload" ? "Lecture…" : "Actualiser"}</button>
        </div>
        {alertes.length === 0
          ? <p className="cx-vide">{toutes ? "Aucune alerte enregistrée." : "Rien d'inhabituel depuis ta dernière visite."}</p>
          : (
            <ul className="cx-alertes">
              {alertes.map(a => (
                <li key={a.id} className={a.vue ? "vue" : ""}>
                  <span className="cx-alerte-icone" aria-hidden="true">{a.vue ? "✓" : "⚠"}</span>
                  <div className="cx-alerte-corps">
                    <div>{texteAlerte(a)}</div>
                    <div className="admin-note">
                      {quand(a.le)} · <Appareil type={a.type} libelle={a.appareil} />{a.ip ? ` · IP ${a.ip}` : ""}
                    </div>
                  </div>
                  {!a.vue && <button className="ghost" disabled={!!busy} onClick={() => action({ op: "vu", ids: [a.id] }, "vu:" + a.id)}>Marquer comme vue</button>}
                </li>
              ))}
            </ul>
          )}
      </section>

      <section className="rg-card">
        <h3>Appareils connectés en ce moment <span className="usr-compte">{data.sessions.length}</span></h3>
        <p className="admin-note">
          Chaque connexion dure 5 h. « Déconnecter » ferme la session de cet appareil : son écran se verrouille au plus tard
          2 minutes après. Le type d&apos;appareil est celui que le navigateur déclare ; l&apos;adresse IP permet de recouper.
        </p>
        <div className="tbl-wrap"><table className="tbl admin-tbl cx-tbl">
          <thead><tr><th>Personne</th><th>Appareil</th><th>Adresse IP</th><th>Connecté</th><th>Dernière activité</th><th>Fin de session</th><th></th></tr></thead>
          <tbody>
            {data.sessions.map(s => {
              const estMoi = s.sid === data.sidCourant;
              return (
                <tr key={s.sid}>
                  <td data-label="Personne"><b>{s.nom}</b>{s.admin ? <span className="pill info jr-admin">admin</span> : null}{estMoi ? <span className="pill cx-moi">cet appareil</span> : null}</td>
                  <td data-label="Appareil"><Appareil type={s.type} libelle={s.appareil} />{s.nouvelAppareil ? <div className="admin-note cx-nouveau">nouvel appareil</div> : null}</td>
                  <td data-label="Adresse IP"><code>{s.ip || "—"}</code></td>
                  <td data-label="Connecté">{quand(s.debut)}</td>
                  <td data-label="Dernière activité">{ilYa(s.vuLe)}</td>
                  <td data-label="Fin de session">{heure(s.exp)}</td>
                  <td className="usr-actions">
                    <button className="ghost danger" disabled={!!busy} onClick={() => deconnecter(s, estMoi)}>{busy === "dec:" + s.sid ? "…" : "Déconnecter"}</button>
                  </td>
                </tr>
              );
            })}
            {data.sessions.length === 0 && <tr><td colSpan={7} className="admin-note">Aucun appareil connecté avec un code personnel.</td></tr>}
          </tbody>
        </table></div>
        <p className="admin-note cx-pied">Les connexions ouvertes avant cette mise à jour n&apos;apparaissent pas ici ; elles se ferment d&apos;elles-mêmes au bout de 5 h.</p>
      </section>

      <section className="rg-card">
        <h3>Horaires habituels et appareils connus</h3>
        <p className="admin-note">
          Une connexion en dehors de ces horaires donne une alerte. Pour un veilleur de nuit, mets par exemple de 20h à 8h.
          Le premier appareil de chaque personne est enregistré sans alerte ; ensuite, tout nouvel appareil en donne une.
        </p>
        <div className="cx-personnes">
          {enPoste.map(p => (
            <div key={p.id} className="cx-personne">
              <div className="cx-personne-tete"><b>{p.nom}</b></div>
              <PlageEditeur key={JSON.stringify(p.plage)} personne={p} plageDefaut={data.plageDefaut} busy={busy === "plage:" + p.id}
                onEnregistrer={plage => action({ op: "plage", id: p.id, plage }, "plage:" + p.id, `Horaires de ${p.nom} enregistrés.`)} />
              <details className="cx-connus">
                <summary>{p.appareils.length} appareil{p.appareils.length > 1 ? "s" : ""} connu{p.appareils.length > 1 ? "s" : ""}</summary>
                {p.appareils.length === 0 ? <p className="admin-note">Aucun pour l&apos;instant : le prochain sera enregistré sans alerte.</p> : (
                  <ul>
                    {p.appareils.map(a => (
                      <li key={a.id}>
                        <Appareil type={a.type} libelle={a.libelle} />
                        <span className="admin-note"> · vu la 1re fois {quand(a.premiere)} · dernière fois {quand(a.derniere)}{a.ip ? ` · IP ${a.ip}` : ""}</span>
                        <button className="linklike" disabled={!!busy} onClick={() => {
                          if (window.confirm(`Oublier cet appareil pour ${p.nom} ? Sa prochaine connexion depuis cet appareil donnera l'alerte « nouvel appareil ».`)) {
                            action({ op: "oublier", uid: p.id, appareilId: a.id }, "oubli:" + a.id, "Appareil oublié.");
                          }
                        }}>Oublier</button>
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            </div>
          ))}
          {enPoste.length === 0 && <p className="admin-note">Aucun utilisateur en poste.</p>}
        </div>
      </section>
    </div>
  );
}
