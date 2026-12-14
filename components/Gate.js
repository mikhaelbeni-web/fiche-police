// components/Gate.js
// Verrou d'entrée. Vérification du code CÔTÉ SERVEUR (/api/auth). Le code personnel
// d'un utilisateur (Espace admin > Utilisateurs) dit aussi QUI est connecté : son
// prénom est fourni à toutes les pages (components/Identite.js, lib/staff.js).
// Seuls les codes personnels ouvrent le logiciel (l'ancien code commun est coupé).
// Le code n'est jamais présent dans le bundle navigateur.
// La session dure 5 h après la saisie du code : passé ce délai, le verrou se referme
// tout seul (même si la page est restée ouverte) et il faut retaper le code.
import { useState, useEffect } from "react";
import { useEcheance, echeanceDepuisServeur } from "../hooks/useEcheance";
import { IdentiteContext } from "./Identite";
import { setIdentiteSession } from "../lib/staff";
import { ensureFirebaseAuth, deconnecterFirebase } from "../lib/firebaseAuth";

// Connexion Firebase avant d'afficher l'app (les règles Firestore l'exigent).
// Ne bloque jamais plus de 8 s : en cas d'échec, l'app s'ouvre quand même.
function connecterFirebase() {
  const delai = new Promise(res => setTimeout(res, 8000));
  return Promise.race([ensureFirebaseAuth().catch(e => console.error("Firebase Auth", e)), delai]);
}

export default function Gate({ children }) {
  const [state, setState] = useState("checking"); // checking | locked | unlocked
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [echeance, setEcheance] = useState(null);
  const [expiree, setExpiree] = useState(false);
  const [raison, setRaison] = useState("");
  const [identite, setIdentite] = useState({ nom: null, personnelGere: false, admin: false, alertes: 0 });

  // À appeler AVANT de rendre les pages : elles lisent le prénom au montage.
  function appliquerIdentite(d) {
    const nom = d.nom || null;
    setIdentiteSession(nom);
    // alertes : connexions inhabituelles non vues (admin seulement ; absent = inchangé).
    setIdentite(prev => {
      const suivant = { nom, personnelGere: Boolean(d.personnelGere), admin: Boolean(d.admin), alertes: d.admin ? (Number.isFinite(d.alertes) ? d.alertes : prev.alertes) : 0 };
      return (prev.nom === suivant.nom && prev.personnelGere === suivant.personnelGere && prev.admin === suivant.admin && prev.alertes === suivant.alertes) ? prev : suivant;
    });
  }

  function verrouiller(message) {
    deconnecterFirebase();
    setEcheance(null); setCode(""); setErr(""); setRaison(message || ""); setState("locked");
  }

  async function changerDePersonne() {
    // D'abord envoyer au journal les actions encore en attente (lib/firestoreTrace.js),
    // tant que la session de cette personne est ouverte. 3 s au plus.
    if (typeof window !== "undefined" && typeof window.__viderJournal === "function") {
      try { await Promise.race([window.__viderJournal(), new Promise(r => setTimeout(r, 3000))]); } catch { /* jamais bloquant */ }
    }
    try { await fetch("/api/auth", { method: "DELETE" }); } catch { /* le cookie expire de toute façon */ }
    setIdentiteSession(null);
    setExpiree(false);
    verrouiller("");
  }

  useEcheance(echeance, () => { setExpiree(true); verrouiller(""); });

  // L'horloge locale ne suffit pas (veille de l'ordinateur, onglet resté ouvert,
  // cookie effacé) : au retour sur l'onglet, on redemande au serveur si la session
  // du code d'accès est toujours valide, et on referme le verrou sinon.
  useEffect(() => {
    if (state !== "unlocked") return undefined;
    let enCours = false;
    const reverifier = () => {
      if (enCours || document.visibilityState === "hidden") return;
      enCours = true;
      fetch("/api/auth", { method: "GET", cache: "no-store" })
        .then(r => r.json())
        .then(d => {
          if (d.authenticated) { appliquerIdentite(d); setEcheance(echeanceDepuisServeur(d.expiresAt, d.serverNowMs)); }
          else { setExpiree(!d.raison); verrouiller(d.raison); }
        })
        .catch(() => { /* réseau coupé : on garde l'état, le minuteur reste actif */ })
        .finally(() => { enCours = false; });
    };
    document.addEventListener("visibilitychange", reverifier);
    window.addEventListener("focus", reverifier);
    // Toutes les 2 min aussi : un utilisateur supprimé ou retiré du poste par l'admin
    // est mis dehors même si personne ne touche à l'onglet.
    const minuteur = setInterval(reverifier, 120000);
    return () => {
      clearInterval(minuteur);
      document.removeEventListener("visibilitychange", reverifier);
      window.removeEventListener("focus", reverifier);
    };
  }, [state]);

  useEffect(() => {
    // Les identifiants Hostaway sont désormais sur le serveur : on efface ceux que
    // d'anciennes versions avaient enregistrés dans ce navigateur.
    try { localStorage.removeItem("hostaway_api_key"); localStorage.removeItem("hostaway_account"); } catch { /* navigation privée */ }
    let alive = true;
    // Lancée en parallèle de la vérification du cookie : sur un poste déjà
    // connecté, la session Firebase est relue localement pendant ce temps.
    const fb = connecterFirebase();
    fetch("/api/auth", { method: "GET", cache: "no-store" })
      .then(r => r.json())
      .then(async d => {
        if (d.authenticated) await fb;
        if (!alive) return;
        if (d.authenticated) appliquerIdentite(d);
        else setRaison(d.raison || "");
        setEcheance(d.authenticated ? echeanceDepuisServeur(d.expiresAt, d.serverNowMs) : null);
        setState(d.authenticated ? "unlocked" : "locked");
      })
      .catch(() => { if (alive) setState("locked"); });
    return () => { alive = false; };
  }, []);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const r = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const d = await r.json();
      if (d.authenticated) {
        await connecterFirebase();
        appliquerIdentite(d);
        setEcheance(echeanceDepuisServeur(d.expiresAt, d.serverNowMs));
        setExpiree(false); setRaison(""); setCode("");
        setState("unlocked");
      }
      else { setErr(d.error || "Code incorrect"); setCode(""); }
    } catch {
      setErr("Erreur réseau");
    } finally {
      setBusy(false);
    }
  }

  if (state === "checking") return null;
  if (state === "unlocked") {
    return (
      <IdentiteContext.Provider value={{ ...identite, changerDePersonne }}>
        {children}
      </IdentiteContext.Provider>
    );
  }

  return (
    <div className="gate">
      <div className="gate-box">
        <div className="gate-title">Résidences</div>
        <div className="gate-sub">{raison || (expiree ? "Session terminée (5 h) : retape ton code" : "Tape ton code")}</div>
        <input
          type="password"
          inputMode="numeric"
          autoFocus
          value={code}
          onChange={e => { setCode(e.target.value); setErr(""); }}
          onKeyDown={e => e.key === "Enter" && submit()}
          placeholder="Code"
          className={err ? "err" : ""}
        />
        {err && <div className="gate-err">{err}</div>}
        <button onClick={submit} disabled={busy}>{busy ? "…" : "Déverrouiller"}</button>
      </div>
    </div>
  );
}
