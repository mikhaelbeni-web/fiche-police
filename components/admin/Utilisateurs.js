// components/admin/Utilisateurs.js
// Espace admin > Utilisateurs : une personne = un prénom + un code personnel.
// Le code seul suffit pour entrer dans le logiciel et dit qui est connecté.
// Seuls les utilisateurs « en poste » peuvent entrer et apparaissent dans les listes
// de prénoms (Check-list, No show, Espèces…). Les codes ne sont jamais relus :
// ils s'affichent UNE fois, au moment où l'admin les crée.
import { useEffect, useState } from "react";
import { useRouter } from "next/router";
import { adminCall, Erreur } from "./api";

const API = "/api/admin/utilisateurs";

function jour(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", year: "numeric" });
}

// Anciens prénoms (liste « Qui es-tu ? » d'avant), pour pré-remplir.
async function anciensPrenoms() {
  try {
    const { isFirebaseConfigured, db } = await import("../../lib/firebase");
    if (!isFirebaseConfigured()) return [];
    const { collection, getDocs } = await import("../../lib/firestoreTrace");
    const snap = await getDocs(collection(db, "staff_members"));
    return snap.docs.map(d => d.id).sort((a, b) => a.localeCompare(b, "fr"));
  } catch { return []; }
}

function ChampCode({ value, onChange, onProposer, busy }) {
  return (
    <span className="usr-code">
      <input value={value} onChange={e => onChange(e.target.value.replace(/\D/g, "").slice(0, 8))}
        inputMode="numeric" autoComplete="off" placeholder="4 à 8 chiffres" maxLength={8} />
      <button type="button" className="ghost" onClick={onProposer} disabled={busy}>Proposer</button>
    </span>
  );
}

export default function Utilisateurs() {
  const router = useRouter();
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState("load");
  const [nouveau, setNouveau] = useState({ nom: "", code: "" });
  const [codeDonne, setCodeDonne] = useState(null); // { nom, code } affiché une seule fois
  const [edition, setEdition] = useState(null); // { id, nom, code }
  const [anciens, setAnciens] = useState([]);

  useEffect(() => {
    adminCall(router, API).then(setData).catch(setErr).finally(() => setBusy(""));
    anciensPrenoms().then(setAnciens);
  }, [router]);

  async function envoyer(op, cle) {
    setBusy(cle); setErr(null);
    try { const d = await adminCall(router, API, { method: "POST", body: JSON.stringify(op) }); setData(d); return d; }
    catch (e) { setErr(e); return null; }
    finally { setBusy(""); }
  }

  async function proposer(appliquer) {
    try { const d = await adminCall(router, `${API}?proposer=1`); appliquer(d.code); }
    catch (e) { setErr(e); }
  }

  async function creer() {
    const { nom, code } = nouveau;
    const d = await envoyer({ op: "creer", nom, code }, "creer");
    if (d) { setCodeDonne({ nom: nom.trim(), code }); setNouveau({ nom: "", code: "" }); }
  }

  async function enregistrerEdition() {
    const u = data.utilisateurs.find(x => x.id === edition.id);
    const op = { op: "modifier", id: edition.id };
    if (edition.nom.trim() !== u.nom) op.nom = edition.nom;
    if (edition.code) op.code = edition.code;
    const d = await envoyer(op, "edit");
    if (d) { if (edition.code) setCodeDonne({ nom: edition.nom.trim(), code: edition.code }); setEdition(null); }
  }

  async function supprimer(u) {
    if (!window.confirm(`Supprimer ${u.nom} ? Son code ne marchera plus et sa session en cours sera fermée dans les 2 minutes.`)) return;
    setCodeDonne(null);
    await envoyer({ op: "supprimer", id: u.id }, "del:" + u.id);
  }

  async function basculerPartage(valeur) {
    const msg = valeur
      ? "Réactiver l'ancien code commun ? Toute personne qui le connaît pourra de nouveau entrer, sans être identifiée."
      : "Couper l'ancien code commun ? Seuls les codes personnels des utilisateurs en poste ouvriront le logiciel. Vérifie que tu as bien TON propre utilisateur en poste, sinon tu ne pourras plus entrer.";
    if (!window.confirm(msg)) return;
    await envoyer({ op: "codePartage", valeur }, "partage");
  }

  if (busy === "load") return <div className="admin-note">Lecture…</div>;
  if (!data) return <Erreur e={err} />;

  const liste = data.utilisateurs;
  const enPoste = liste.filter(u => u.enPoste).length;
  const dejaCrees = new Set(liste.map(u => u.nom.toLocaleLowerCase("fr")));
  const suggestions = anciens.filter(n => !dejaCrees.has(n.toLocaleLowerCase("fr")));

  return (
    <div className="usr">
      <section className="rg-card">
        <h3>Utilisateurs <span className="usr-compte">{enPoste} en poste · {liste.length} au total</span></h3>
        <p className="admin-note">
          Chaque personne entre dans le logiciel avec <b>son code</b>, sans identifiant : le code dit qui elle est, et son
          prénom remplit automatiquement « Qui es-tu ? », le réceptionniste des espèces, le no show, les stocks.
          Seuls les utilisateurs <b>en poste</b> peuvent entrer et apparaissent dans les listes de prénoms.
        </p>

        {codeDonne && (
          <div className="usr-donne" role="status">
            Code de <b>{codeDonne.nom}</b> : <span className="usr-donne-code">{codeDonne.code}</span>
            <span>Note-le et donne-le-lui maintenant : il ne sera plus jamais affiché (seule son empreinte est gardée).</span>
            <button className="ghost" onClick={() => setCodeDonne(null)}>C&apos;est noté</button>
          </div>
        )}

        <div className="tbl-wrap"><table className="tbl admin-tbl usr-tbl">
          <thead><tr><th>Prénom</th><th>En poste</th><th>Code</th><th>Créé le</th><th></th></tr></thead>
          <tbody>
            {liste.map(u => {
              const ed = edition && edition.id === u.id;
              return (
                <tr key={u.id} className={u.enPoste ? "" : "usr-parti"}>
                  <td>{ed
                    ? <input value={edition.nom} maxLength={40} onChange={e => setEdition({ ...edition, nom: e.target.value })} />
                    : <b>{u.nom}</b>}</td>
                  <td>
                    <label className="usr-poste">
                      <input type="checkbox" checked={u.enPoste} disabled={!!busy}
                        onChange={e => envoyer({ op: "modifier", id: u.id, enPoste: e.target.checked }, "poste:" + u.id)} />
                      {u.enPoste ? "En poste" : "Plus en poste"}
                    </label>
                  </td>
                  <td>{ed
                    ? <ChampCode value={edition.code} busy={!!busy} onChange={code => setEdition({ ...edition, code })}
                        onProposer={() => proposer(code => setEdition(e => ({ ...e, code })))} />
                    : <span className="admin-note">{u.aUnCode ? `Défini le ${jour(u.codeChangeLe)}` : "Aucun"}</span>}
                    {ed && <div className="admin-note">Laisse vide pour garder le code actuel.</div>}
                  </td>
                  <td>{jour(u.creeLe)}</td>
                  <td className="usr-actions">{ed ? (<>
                    <button className="primary" onClick={enregistrerEdition} disabled={!!busy || !edition.nom.trim()}>{busy === "edit" ? "…" : "Enregistrer"}</button>
                    <button className="ghost" onClick={() => setEdition(null)}>Annuler</button>
                  </>) : (<>
                    <button onClick={() => { setCodeDonne(null); setEdition({ id: u.id, nom: u.nom, code: "" }); }} disabled={!!busy}>Modifier</button>
                    <button className="ghost danger" onClick={() => supprimer(u)} disabled={!!busy}>{busy === "del:" + u.id ? "…" : "Supprimer"}</button>
                  </>)}</td>
                </tr>
              );
            })}
            {liste.length === 0 && <tr><td colSpan={5} className="admin-note">Aucun utilisateur pour l&apos;instant.</td></tr>}
          </tbody>
        </table></div>

        <div className="usr-ajout">
          <div className="recap-title">Ajouter un utilisateur</div>
          <div className="admin-actions">
            <input className="usr-nom" value={nouveau.nom} maxLength={40} placeholder="Prénom" onChange={e => setNouveau({ ...nouveau, nom: e.target.value })} />
            <ChampCode value={nouveau.code} busy={!!busy} onChange={code => setNouveau({ ...nouveau, code })}
              onProposer={() => proposer(code => setNouveau(n => ({ ...n, code })))} />
            <button className="primary" onClick={creer} disabled={!!busy || !nouveau.nom.trim() || nouveau.code.length < 4}>
              {busy === "creer" ? "Création…" : "Créer"}
            </button>
          </div>
          {suggestions.length > 0 && (
            <div className="admin-actions usr-suggest">
              <span className="admin-note">Prénoms de l&apos;ancienne liste :</span>
              {suggestions.map(n => (
                <button key={n} className="ghost" onClick={() => setNouveau(v => ({ ...v, nom: n }))}>{n}</button>
              ))}
            </div>
          )}
        </div>
        <Erreur e={err} />
      </section>

      <section className="rg-card">
        <h3>Ancien code commun {data.codePartage ? <span className="pill warn">encore accepté</span> : <span className="pill ok">coupé</span>}</h3>
        {data.codePartage ? (
          <p className="admin-note">
            Pendant la mise en place, l&apos;ancien code commun ouvre encore le logiciel, sans dire qui est connecté
            (la personne choisit alors son prénom dans la liste des utilisateurs en poste). Quand chacun a reçu son
            code, coupe-le. Crée d&apos;abord <b>ton propre utilisateur</b> : l&apos;Espace admin s&apos;ouvre après le verrou d&apos;entrée.
          </p>
        ) : (
          <p className="admin-note">Seuls les codes personnels des utilisateurs en poste ouvrent le logiciel. Les sessions ouvertes avec l&apos;ancien code sont fermées.</p>
        )}
        <div className="admin-actions">
          <button className={data.codePartage ? "primary" : "ghost"} onClick={() => basculerPartage(!data.codePartage)} disabled={!!busy || (data.codePartage && enPoste === 0)}>
            {busy === "partage" ? "…" : data.codePartage ? "Couper l'ancien code commun" : "Réactiver l'ancien code commun"}
          </button>
          {data.codePartage && enPoste === 0 && <span className="admin-note">Crée au moins un utilisateur en poste d&apos;abord.</span>}
        </div>
      </section>
    </div>
  );
}
