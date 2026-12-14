// components/suivi/FicheDossier.js
// Fiche d'un dossier suivi (réclamation Gmail ou sinistre saisi à la main) : état, prochaine
// étape, journal, et les trois gestes du suivi : noter un échange, préparer une relance, clore.
//
// La page passe ecrire(patch, { msg, annuler }) : écrit dans le bon document, recharge, et
// renvoie true ou un message d'erreur. Rien n'est envoyé au client depuis ici : « Préparer la
// relance » rédige le texte, une personne l'envoie.
import { useState, useRef } from "react";
import {
  TYPES_ECHANGE, CANAUX, ISSUES, ISSUE_LABEL, VERIFS, VERIF_VALEURS, MAX_RELANCES, ATTENTE_TEXTE, ETAPES_GENERIQUES,
  ETAPE_PREMIERE_REPONSE, JOURS_REGROUPEMENT, groupeDossier, dateEffective, quandTexte, ecartJours, dateCourte, jourDe,
  trierJournal, fusionnerJournal, relancesSansReponse, nouvelleEntree, texteRelance, extrait, canalHostaway, debutDossier,
  etapeAffichee,
} from "../../lib/suivi";
import {
  patchNoter, patchReplanifier, patchVu, patchClore, patchAnnulerCloture, patchLier, texteCloture, texteEtape,
} from "../../lib/suiviEcriture";
import ChampsEtape, { etapeInitiale, erreursEtape } from "./ChampsEtape";
import Journal from "./Journal";
import { typeLabel, plateformeLabel, fmtFr, euros } from "../ReclamationsGmail";

const QUOI_PAR_TYPE = {
  reponse: "Relancer le client si pas de réponse",
  client: "Répondre au client",
  action: "Vérifier que la réparation tient",
  relance: "Relancer le client si pas de réponse",
};
const JOURS_PAR_ATTENTE = { client: 2, nous: 1, plateforme: 3, prestataire: 2 };

export function canalDossier(kind, doc) {
  if (kind === "gmail") return doc.plateforme || "autre";
  if (doc.origine === "direct") return "direct";
  return doc.canal || (doc.origine === "booking" ? "booking" : "autre");
}

function canalParDefaut(kind, doc) {
  const p = canalDossier(kind, doc);
  if (["booking", "airbnb", "expedia"].includes(p)) return p;
  return kind === "gmail" ? "mail" : "telephone";
}

// Pastille d'état, en toutes lettres (jamais la couleur seule).
export function badgeEtat(doc, kind, today) {
  const g = groupeDossier(doc, kind, today);
  const eff = dateEffective(doc, kind, today);
  const retard = ecartJours(eff, today);
  switch (g) {
    case "message": return { g, cls: "vi", txt: doc.clos ? "✉ Le client a réécrit après la clôture" : "✉ Nouveau message du client" };
    case "nouveau": return { g, cls: retard > 0 ? "bad" : "info", txt: retard > 0 ? `○ Sans réponse depuis ${retard} j` : "○ Nouveau, sans réponse" };
    case "retard": return { g, cls: "bad", txt: `● En retard de ${retard} j` };
    case "aujourdhui": return { g, cls: "warn", txt: "● À faire aujourd'hui" };
    case "confirmer": return { g, cls: "warn", txt: "? À confirmer : c'est réglé ?" };
    case "plus_tard": return { g, cls: "gr", txt: `Prévu ${dateCourte(doc.suiviLe)}` };
    default: return { g, cls: "ok", txt: doc.clos ? `✓ Clos · ${(ISSUE_LABEL[doc.clos.issue] || "").toLowerCase()}` : "✓ Clos avant le suivi" };
  }
}

async function copier(texte, zone) {
  try { await navigator.clipboard.writeText(texte); return true; } catch { /* repli */ }
  try { zone && zone.select(); return document.execCommand("copy"); } catch { return false; }
}

function Erreur({ msg }) {
  return msg ? <div className="sx-err sv-err-save" role="alert">{msg}</div> : null;
}

// ---------- Noter un échange ----------
function NoterEchange({ kind, doc, today, par, fv, ecrire, onFait, typeInitial = "reponse", titreBouton = "Enregistrer l'échange", reouverture = false }) {
  const etapeAct = doc.etape && !ETAPES_GENERIQUES.has(doc.etape.quoi) ? doc.etape : null;
  const defauts = t => {
    const tt = TYPES_ECHANGE.find(x => x.value === t) || TYPES_ECHANGE[0];
    const attente = tt.attente;
    return etapeInitiale({ quoi: (etapeAct && etapeAct.quoi) || QUOI_PAR_TYPE[t] || "", attente, jours: JOURS_PAR_ATTENTE[attente] ?? 2, today });
  };
  const [type, setType] = useState(reouverture ? "action" : typeInitial);
  const [canal, setCanal] = useState(canalParDefaut(kind, doc));
  const [texte, setTexte] = useState("");
  const [etape, setEtape] = useState(() => defauts(reouverture ? "action" : typeInitial));
  const [touchee, setTouchee] = useState(false);
  const [errs, setErrs] = useState({});
  const [errSave, setErrSave] = useState("");
  const [busy, setBusy] = useState(false);

  function choisirType(t) {
    setType(t);
    if (!touchee) setEtape(defauts(t));
  }

  async function enregistrer() {
    const e = erreursEtape(etape, today);
    if (String(texte).trim().length < 2) e.texte = reouverture ? "Indique pourquoi le dossier est rouvert." : "Indique ce qui a été dit ou fait.";
    setErrs(e);
    if (Object.keys(e).length) return;
    setBusy(true); setErrSave("");
    const maintenant = new Date();
    const entree = nouvelleEntree({
      type: reouverture ? "reouverture" : type, canal: reouverture ? "interne" : canal,
      texte: reouverture ? `Rouvert : ${texte.trim()}` : texte, par, maintenant,
      sens: reouverture ? "interne" : undefined,
    });
    const et = { quoi: etape.quoi.trim(), attente: etape.attente };
    const r = await ecrire(patchNoter({ kind, doc, entree, etape: et, suiviLe: etape.suiviLe, par, maintenant }, fv),
      { msg: `${reouverture ? "Dossier rouvert" : "Échange noté"}. Prochaine étape le ${dateCourte(etape.suiviLe)}.` });
    setBusy(false);
    if (r === true) onFait && onFait();
    else setErrSave(r || "Enregistrement impossible.");
  }

  const id = `ne-${doc.id}`;
  return (
    <div className="sv-form">
      {!reouverture && (
        <>
          <div className="sx-fld">
            <span className="sx-lbl" id={`${id}-t`}>Ce qui s&apos;est passé</span>
            <div className="sx-chips" role="group" aria-labelledby={`${id}-t`}>
              {TYPES_ECHANGE.map(t => (
                <button type="button" key={t.value} className={`sx-chip ${type === t.value ? "on" : ""}`} aria-pressed={type === t.value} onClick={() => choisirType(t.value)}>{t.label}</button>
              ))}
            </div>
          </div>
          <div className="sx-fld">
            <span className="sx-lbl" id={`${id}-c`}>Par</span>
            <div className="sx-chips" role="group" aria-labelledby={`${id}-c`}>
              {CANAUX.filter(c => c.value !== "interne" || type === "action").map(c => (
                <button type="button" key={c.value} className={`sx-chip ${canal === c.value ? "on" : ""}`} aria-pressed={canal === c.value} onClick={() => setCanal(c.value)}>{c.label}</button>
              ))}
            </div>
          </div>
        </>
      )}
      <div className="sx-fld">
        <label className="sx-lbl" htmlFor={`${id}-x`}>{reouverture ? "Pourquoi rouvrir ?" : "Ce qui a été dit ou fait"} <span className="sx-req">(obligatoire)</span></label>
        <textarea id={`${id}-x`} rows={3} value={texte} onChange={ev => { setTexte(ev.target.value); setErrs(x => ({ ...x, texte: "" })); }}
          placeholder={reouverture ? "Ex. : le client signale que le chauffage est de nouveau en panne" : "Ex. : excuses envoyées, technicien demandé pour demain matin"}
          aria-invalid={Boolean(errs.texte)} />
        {errs.texte && <div className="sx-err" role="alert">{errs.texte}</div>}
      </div>
      <ChampsEtape id={`${id}-e`} valeur={etape} onChange={v => { setEtape(v); setTouchee(true); setErrs(x => ({ ...x, quoi: "", suiviLe: "", attente: "" })); }} erreurs={errs} today={today} />
      <p className="sx-hint">Signé {par ? <b>{par}</b> : "par la réception"}, daté automatiquement.</p>
      <Erreur msg={errSave} />
      <div className="sx-foot">
        <button type="button" className="sx-btn pri" onClick={enregistrer} disabled={busy}>{busy ? "Enregistrement…" : (reouverture ? "Rouvrir le dossier" : titreBouton)}</button>
      </div>
    </div>
  );
}

// ---------- Changer la prochaine étape ----------
function Replanifier({ kind, doc, today, par, fv, ecrire, onFait, onAnnuler, titre = "Nouvelle prochaine étape" }) {
  const base = doc.etape && !ETAPES_GENERIQUES.has(doc.etape.quoi) ? doc.etape : { quoi: "", attente: "nous" };
  const [etape, setEtape] = useState({ quoi: base.quoi, attente: base.attente || "nous", suiviLe: doc.suiviLe && doc.suiviLe >= today ? doc.suiviLe : today });
  const [raison, setRaison] = useState("");
  const [errs, setErrs] = useState({});
  const [errSave, setErrSave] = useState("");
  const [busy, setBusy] = useState(false);

  async function enregistrer() {
    const e = erreursEtape(etape, today);
    setErrs(e);
    if (Object.keys(e).length) return;
    setBusy(true); setErrSave("");
    const maintenant = new Date();
    const et = { quoi: etape.quoi.trim(), attente: etape.attente };
    const entree = nouvelleEntree({
      type: "etape", canal: "interne", par, maintenant, sens: "interne",
      texte: `Prochaine étape : ${texteEtape(et, etape.suiviLe)}.${raison.trim() ? ` ${raison.trim()}` : ""}`,
    });
    const r = await ecrire(patchReplanifier({ kind, doc, entree, etape: et, suiviLe: etape.suiviLe, par, maintenant }, fv),
      { msg: `Prochaine étape le ${dateCourte(etape.suiviLe)}.` });
    setBusy(false);
    if (r === true) onFait && onFait();
    else setErrSave(r || "Enregistrement impossible.");
  }

  const id = `rp-${doc.id}`;
  return (
    <div className="sv-form sv-replan">
      <ChampsEtape id={id} titre={titre} valeur={etape} onChange={v => { setEtape(v); setErrs({}); }} erreurs={errs} today={today} />
      <div className="sx-fld">
        <label className="sx-lbl" htmlFor={`${id}-r`}>Pourquoi <span className="sx-opt">(facultatif)</span></label>
        <input id={`${id}-r`} value={raison} onChange={e => setRaison(e.target.value)} placeholder="Ex. : technicien reporté à jeudi" />
      </div>
      <Erreur msg={errSave} />
      <div className="sx-foot">
        <button type="button" className="sx-btn" onClick={onAnnuler} disabled={busy}>Annuler</button>
        <button type="button" className="sx-btn pri" onClick={enregistrer} disabled={busy}>{busy ? "Enregistrement…" : "Enregistrer l'étape"}</button>
      </div>
    </div>
  );
}

// ---------- Préparer la relance ----------
function Relance({ kind, doc, today, par, fv, ecrire, onFait, onCloreSansReponse }) {
  const probleme = kind === "gmail" ? (doc.motif || doc.motifSuggere || "") : (doc.motif || "");
  const [texte, setTexte] = useState(() => texteRelance({ client: doc.client, probleme: probleme.toLowerCase() }));
  const [copie, setCopie] = useState("");
  const [canal, setCanal] = useState(canalParDefaut(kind, doc));
  const [etape, setEtape] = useState(() => etapeInitiale({ quoi: "Relancer le client si pas de réponse", attente: "client", jours: 2, today }));
  const [errs, setErrs] = useState({});
  const [errSave, setErrSave] = useState("");
  const [busy, setBusy] = useState(false);
  const zone = useRef(null);
  const n = relancesSansReponse(doc.journal || []);

  async function faireCopie() {
    const ok = await copier(texte, zone.current);
    setCopie(ok ? "Texte copié : colle-le dans le mail, Booking, Airbnb ou WhatsApp." : "Copie impossible : sélectionne le texte et copie-le à la main.");
  }

  async function envoyee() {
    const e = erreursEtape(etape, today);
    setErrs(e);
    if (Object.keys(e).length) return;
    setBusy(true); setErrSave("");
    const maintenant = new Date();
    const entree = nouvelleEntree({ type: "relance", canal, par, maintenant, texte: `Relance envoyée : « ${extrait(texte, 160)} »` });
    const et = { quoi: etape.quoi.trim(), attente: etape.attente };
    const r = await ecrire(patchNoter({ kind, doc, entree, etape: et, suiviLe: etape.suiviLe, par, maintenant }, fv),
      { msg: `Relance notée. Prochaine étape le ${dateCourte(etape.suiviLe)}.` });
    setBusy(false);
    if (r === true) onFait && onFait();
    else setErrSave(r || "Enregistrement impossible.");
  }

  const id = `rl-${doc.id}`;
  return (
    <div className="sv-form">
      {n >= MAX_RELANCES && (
        <div className="sv-banner warn" role="note">
          <div><b>{n} relances sans réponse du client.</b> Tu peux clore le dossier « Résolu, client sans réponse ».</div>
          <div className="sx-row-btns"><button type="button" className="sx-btn" onClick={onCloreSansReponse}>Clore sans réponse</button></div>
        </div>
      )}
      <div className="sx-fld">
        <label className="sx-lbl" htmlFor={`${id}-t`}>Texte proposé <span className="sx-opt">(modifiable)</span></label>
        <textarea id={`${id}-t`} ref={zone} rows={9} value={texte} onChange={e => { setTexte(e.target.value); setCopie(""); }} />
      </div>
      <div className="sx-row-btns">
        <button type="button" className="sx-btn" onClick={faireCopie}>Copier le texte</button>
        {kind === "gmail" && doc.gmailUrl && (
          <a className="sx-btn" href={doc.gmailUrl} target="_blank" rel="noreferrer" onClick={() => { copier(texte, zone.current); setCopie("Texte copié : colle-le dans la réponse Gmail."); }}>Copier et ouvrir le fil Gmail ↗</a>
        )}
      </div>
      {copie && <div className="sx-hint" role="status">{copie}</div>}
      <p className="sx-hint">Rien ne part tout seul : une personne relit et envoie.</p>

      <div className="sv-sep">Une fois envoyée</div>
      <div className="sx-fld">
        <span className="sx-lbl" id={`${id}-c`}>Envoyée par</span>
        <div className="sx-chips" role="group" aria-labelledby={`${id}-c`}>
          {CANAUX.filter(c => !["interne", "sur_place"].includes(c.value)).map(c => (
            <button type="button" key={c.value} className={`sx-chip ${canal === c.value ? "on" : ""}`} aria-pressed={canal === c.value} onClick={() => setCanal(c.value)}>{c.label}</button>
          ))}
        </div>
      </div>
      <ChampsEtape id={`${id}-e`} valeur={etape} onChange={v => { setEtape(v); setErrs({}); }} erreurs={errs} today={today} />
      <Erreur msg={errSave} />
      <div className="sx-foot">
        <button type="button" className="sx-btn pri" onClick={envoyee} disabled={busy}>{busy ? "Enregistrement…" : "J'ai envoyé la relance"}</button>
      </div>
    </div>
  );
}

// ---------- Clore ----------
function Cloture({ kind, doc, par, fv, ecrire, onFait, issueInitiale = "", onPlanifier }) {
  const [issue, setIssue] = useState(issueInitiale);
  const [verifs, setVerifs] = useState(() => (issueInitiale === "sans_suite"
    ? { probleme: "sans_objet", argent: "sans_objet", plateforme: "sans_objet" } : { probleme: "", argent: "", plateforme: "" }));
  const [comment, setComment] = useState("");
  const [errs, setErrs] = useState({});
  const [errSave, setErrSave] = useState("");
  const [busy, setBusy] = useState(false);
  const bloque = VERIFS.some(v => verifs[v.key] === "pas_encore");

  function choisirIssue(v) {
    setIssue(v); setErrs(e => ({ ...e, issue: "" }));
    if (v === "sans_suite" && VERIFS.every(x => !verifs[x.key])) setVerifs({ probleme: "sans_objet", argent: "sans_objet", plateforme: "sans_objet" });
  }

  async function clore() {
    const e = {};
    if (!issue) e.issue = "Choisis l'issue du dossier.";
    for (const v of VERIFS) if (!verifs[v.key]) e[v.key] = "Réponds pour ce point.";
    setErrs(e);
    if (Object.keys(e).length || bloque) return;
    setBusy(true); setErrSave("");
    const maintenant = new Date();
    const clos = { le: maintenant.toISOString(), par: par || "", issue, verifs, comment: comment.trim() };
    const entree = nouvelleEntree({ type: "cloture", canal: "interne", par, maintenant, sens: "interne", texte: texteCloture(clos) });
    const r = await ecrire(patchClore({ kind, doc, clos, entree }, fv), { msg: "Dossier clos.", annuler: patchAnnulerCloture({ kind, doc, entree }, fv) });
    setBusy(false);
    if (r === true) onFait && onFait();
    else setErrSave(r || "Enregistrement impossible.");
  }

  const id = `cl-${doc.id}`;
  const rembourse = kind === "gmail" && doc.rembourse === "oui" ? `Noté : ${euros(doc.montantRembourse)} via ${plateformeLabel(doc.plateformeRemboursement)}.`
    : kind === "sinistre" && doc.montant > 0 ? `Noté : ${euros(doc.montant)}.` : "";
  return (
    <div className="sv-form">
      <div className="sx-fld">
        <span className="sx-lbl" id={`${id}-i`}>Issue <span className="sx-req">(obligatoire)</span></span>
        <div className="sx-chips" role="group" aria-labelledby={`${id}-i`}>
          {ISSUES.map(i => (
            <button type="button" key={i.value} className={`sx-chip ${issue === i.value ? "on" : ""}`} aria-pressed={issue === i.value} onClick={() => choisirIssue(i.value)}>{i.label}</button>
          ))}
        </div>
        {errs.issue && <div className="sx-err" role="alert">{errs.issue}</div>}
      </div>
      <div className="sx-fld">
        <span className="sx-lbl">Vérifié avant de clore</span>
        {VERIFS.map(v => (
          <div key={v.key} className="sv-vrow">
            <span className="sv-vlbl" id={`${id}-${v.key}`}>
              {v.label}{v.hint && <small> ({v.hint})</small>}
              {v.key === "argent" && rembourse && <small className="sv-vnote">{rembourse}</small>}
            </span>
            <span className="sv-vseg" role="group" aria-labelledby={`${id}-${v.key}`}>
              {VERIF_VALEURS.map(x => (
                <button type="button" key={x.value} aria-pressed={verifs[v.key] === x.value}
                  className={`sv-vb ${verifs[v.key] === x.value ? `on ${x.value}` : ""}`}
                  onClick={() => { setVerifs(s => ({ ...s, [v.key]: x.value })); setErrs(e => ({ ...e, [v.key]: "" })); }}>{x.label}</button>
              ))}
            </span>
            {errs[v.key] && <div className="sx-err" role="alert">{errs[v.key]}</div>}
          </div>
        ))}
      </div>
      {bloque && (
        <div className="sv-banner warn" role="note">
          <div>Un point n&apos;est pas encore fait : le dossier reste ouvert. Fixe plutôt la prochaine étape pour le vérifier.</div>
          {onPlanifier && <div className="sx-row-btns"><button type="button" className="sx-btn" onClick={onPlanifier}>Planifier la vérification</button></div>}
        </div>
      )}
      <div className="sx-fld">
        <label className="sx-lbl" htmlFor={`${id}-c`}>En une ligne <span className="sx-opt">(facultatif)</span></label>
        <input id={`${id}-c`} value={comment} onChange={e => setComment(e.target.value)} placeholder="Ex. : thermostat remplacé, chauffe vérifiée, client satisfait" />
      </div>
      <Erreur msg={errSave} />
      <div className="sx-foot">
        <button type="button" className="sx-btn pri" onClick={clore} disabled={busy || bloque}>{busy ? "Enregistrement…" : "Clore le dossier"}</button>
      </div>
      <p className="sx-hint">Tu pourras annuler juste après, et rouvrir le dossier si le client revient.</p>
    </div>
  );
}

// ---------- Lien avec la réservation Hostaway ----------
function LienHostaway({ kind, doc, par, ecrire }) {
  const [ouvert, setOuvert] = useState(false);
  const [q, setQ] = useState(String(doc.client || "").replace(/client inconnu/i, ""));
  const [res, setRes] = useState(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const h = doc.hostaway || {};
  const connue = h.reservationId || (kind === "sinistre" && doc.clientMode === "hostaway" && /^\d{5,}$/.test(String(doc.reservation || "")));

  async function chercher() {
    if (q.trim().length < 2) { setMsg("Au moins 2 lettres du nom."); return; }
    setBusy(true); setMsg("");
    try {
      const r = await fetch(`/api/reservation-search?q=${encodeURIComponent(q.trim())}`);
      const d = await r.json();
      if (!r.ok) { setMsg("Recherche impossible : " + (d.error || r.status)); setRes(null); }
      else { setRes(d.items || []); if (!(d.items || []).length) setMsg("Aucune réservation à ce nom."); }
    } catch (e) { setMsg("Recherche impossible : " + e.message); }
    setBusy(false);
  }

  async function lier(r) {
    setBusy(true);
    const out = await ecrire(patchLier({ reservation: r ? { reservation: r.reservation, canal: canalHostaway(r.channel) } : null, par }),
      { msg: r ? "Réservation liée : ses messages Hostaway seront lus automatiquement." : "Noté : pas de réservation Hostaway." });
    setBusy(false);
    if (out === true) { setOuvert(false); setRes(null); } else setMsg(out || "Enregistrement impossible.");
  }

  return (
    <div className="sv-lien">
      <span className={`sv-lien-txt ${connue ? "ok" : ""}`}>
        {connue ? "Messages Hostaway de la réservation lus automatiquement."
          : h.aucun ? "Pas de réservation Hostaway (choisi à la main)."
          : "Aucune réservation Hostaway liée : ses messages Booking ou Airbnb ne sont pas lus automatiquement."}
      </span>
      {!ouvert && <button type="button" className="sx-linkbtn" onClick={() => setOuvert(true)}>{connue ? "Changer" : "Lier une réservation"}</button>}
      {ouvert && (
        <div className="sv-lien-form">
          <div className="sv-inline">
            <label className="sv-vh" htmlFor={`lh-${doc.id}`}>Nom du client</label>
            <input id={`lh-${doc.id}`} value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === "Enter") chercher(); }} placeholder="Nom du client" />
            <button type="button" className="sx-btn" onClick={chercher} disabled={busy}>{busy ? "…" : "Chercher"}</button>
          </div>
          {msg && <div className="sx-hint" role="status">{msg}</div>}
          {res && res.length > 0 && (
            <div className="sx-results">
              {res.map((r, i) => (
                <button type="button" key={i} className="sx-result" onClick={() => lier(r)} disabled={busy}>
                  <b>{r.client}</b> · {r.residence} {r.appartement}
                  <small>{fmtFr(r.arrivee)} → {fmtFr(r.depart)} · {r.channel}</small>
                </button>
              ))}
            </div>
          )}
          <div className="sx-row-btns">
            <button type="button" className="sx-btn" onClick={() => setOuvert(false)} disabled={busy}>Fermer</button>
            {!h.aucun && <button type="button" className="sx-btn" onClick={() => lier(null)} disabled={busy}>Pas de réservation</button>}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- Réclamations regroupées dans ce dossier ----------
// Les autres réclamations du même client (regroupées par l'automatisme) : leur mail, et
// « Séparer » si ce n'est pas le même client ou le même problème.
function Regroupees({ doc, membres, onSeparer }) {
  const n = membres.length;
  const s = n > 1 ? "s" : "";
  return (
    <details className="sv-groupe">
      <summary>{n} autre{s} réclamation{s} du même client regroupée{s} dans ce dossier</summary>
      <p className="sx-hint">
        Même prénom, même résidence, reçues à moins de {JOURS_REGROUPEMENT} jours d&apos;écart. Si ce n&apos;est pas le même
        client ou le même problème, sépare-la : elle redevient un dossier à part.
      </p>
      <ul className="sv-groupe-l">
        {membres.map(m => (
          <li key={m.id}>
            <div className="sv-groupe-h">
              Reçue le {fmtFr(m.dateRecu)} · {plateformeLabel(m.plateforme || "autre")}
              {m.client && m.client !== doc.client ? ` · ${m.client}` : ""}
            </div>
            {m.resume && <div className="sv-groupe-t">{extrait(m.resume, 220)}</div>}
            <div className="sv-groupe-a">
              {m.gmailUrl && <a className="sx-linkbtn" href={m.gmailUrl} target="_blank" rel="noreferrer">Ouvrir le mail ↗</a>}
              {onSeparer && <button type="button" className="sx-btn" onClick={() => onSeparer(m)}>Séparer</button>}
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}

// ---------- Fiche ----------
// membres : autres réclamations du même client rattachées à ce dossier (leur journal est
// affiché avec le sien ; tout ce qui est noté ici s'écrit dans ce dossier).
export default function FicheDossier({ kind, doc, today, par, fv, ecrire, infos, onPasUneReclamation, membres = [], onSeparer }) {
  const [onglet, setOnglet] = useState("journal");
  const [replan, setReplan] = useState(false);
  const [issueInit, setIssueInit] = useState("");
  const [errVu, setErrVu] = useState("");
  const b = badgeEtat(doc, kind, today);
  const clos = b.g === "clos" || Boolean(doc.clos);
  const propre = Array.isArray(doc.journal) ? doc.journal : [];
  const journal = membres.length
    ? fusionnerJournal(propre, membres.flatMap(m => (Array.isArray(m.journal) ? m.journal : [])))
    : propre;
  const canal = canalDossier(kind, doc);
  const debut = debutDossier(doc, kind);
  const dernierMsg = trierJournal(journal).filter(e => e.auto && e.sens === "client").pop();
  const relances = relancesSansReponse(journal);
  const etape = etapeAffichee(doc) || (b.g === "nouveau" ? { quoi: ETAPE_PREMIERE_REPONSE, attente: "nous" } : null);
  const fini = () => { setOnglet("journal"); setReplan(false); };

  const onglets = clos
    ? [["journal", `Journal · ${journal.length}`], ["rouvrir", "Rouvrir"]]
    : [["journal", `Journal · ${journal.length}`], ["noter", "Noter un échange"], ["relance", "Préparer la relance"], ["clore", "Clore"]];

  async function vu() {
    const entree = nouvelleEntree({ type: "vu", canal: "interne", par, sens: "interne", texte: "Nouveau message vu : rien à faire." });
    setErrVu("");
    const r = await ecrire(patchVu({ doc, entree }, fv), { msg: "Noté : rien à faire." });
    if (r !== true) setErrVu(r || "Enregistrement impossible.");
  }

  const lieu = kind === "gmail"
    ? [doc.logement, doc.reservation && `résa ${doc.reservation}`].filter(Boolean).join(" · ")
    : [[doc.residence, doc.appartement].filter(Boolean).join(" "), doc.reservation && `résa ${doc.reservation}`].filter(Boolean).join(" · ");

  return (
    <div className="sx-detail sv-fiche">
      <div className="sx-d-badges">
        <span className={`sx-b ${b.cls}`}>{b.txt}</span>
        <span className={`sx-b ${canal === "direct" ? "vi" : "info"}`}>{plateformeLabel(canal)}</span>
        <span className="sx-b gr">{kind === "gmail" ? "Gmail" : "Saisi à la main"}</span>
        {kind === "gmail" && doc.type && <span className="sx-b gr">{typeLabel(doc.type)}</span>}
        {membres.length > 0 && <span className="sx-b info">{membres.length + 1} réclamations</span>}
      </div>
      <h2 className="sx-d-title">{doc.client || "Client inconnu"}</h2>
      <div className="sx-d-meta">
        {lieu || "Logement non renseigné"}
        <br />{kind === "gmail" ? "Reçue" : "Signalé"} le {fmtFr(debut)}
        {kind === "sinistre" && doc.arrivee && <> · séjour du {fmtFr(doc.arrivee)} au {fmtFr(doc.depart)}</>}
      </div>
      <LienHostaway kind={kind} doc={doc} par={par} ecrire={ecrire} />

      {kind === "gmail" ? (
        <>
          {doc.resume && <p className="sx-d-text">{doc.resume}</p>}
          {doc.citation && <p className="sx-d-quote">« {doc.citation} »</p>}
          {doc.montantDemande != null && <p className="sx-d-amt">Montant demandé : <b>{euros(doc.montantDemande)}</b></p>}
          {doc.gmailUrl && <a href={doc.gmailUrl} target="_blank" rel="noreferrer" className="sx-linkbtn">Ouvrir le mail ↗</a>}
          {membres.length > 0 && <Regroupees doc={doc} membres={membres} onSeparer={onSeparer} />}
        </>
      ) : (
        <>
          {doc.motif && <p className="sx-d-text">{doc.motif}</p>}
          {doc.note && <p className="sx-d-quote">{doc.note}</p>}
        </>
      )}

      {b.g === "message" && (
        <div className="sv-banner vi" role="note">
          {dernierMsg?.type === "regroupement" && !doc.clos
            ? <div><b>Nouvelle réclamation du même client.</b>{dernierMsg.motif && <> « {dernierMsg.motif} »</>} Elle est regroupée dans ce dossier.</div>
            : <div><b>{doc.clos ? "Le client a réécrit après la clôture." : "Nouveau message du client."}</b>{dernierMsg && <> {dateCourte(jourDe(dernierMsg.le))} : « {dernierMsg.texte} »</>}</div>}
          <div className="sx-row-btns">
            {doc.clos
              ? <button type="button" className="sx-btn pri" onClick={() => setOnglet("rouvrir")}>Rouvrir le dossier</button>
              : <button type="button" className="sx-btn pri" onClick={() => setOnglet("noter")}>Noter la suite</button>}
            <button type="button" className="sx-btn" onClick={vu}>Vu, rien à faire</button>
          </div>
          <Erreur msg={errVu} />
        </div>
      )}
      {b.g === "nouveau" && (
        <div className="sv-banner info" role="note">
          <div>Pas encore de réponse au client. Note ta première réponse avec la prochaine étape.</div>
          <div className="sx-row-btns">
            <button type="button" className="sx-btn pri" onClick={() => setOnglet("noter")}>Noter la première réponse</button>
            {kind === "gmail" && onPasUneReclamation && <button type="button" className="sx-btn" onClick={onPasUneReclamation}>Pas une réclamation</button>}
          </div>
        </div>
      )}
      {b.g === "confirmer" && (
        <div className="sv-banner warn" role="note">
          <div>Traitée{doc.traitePar ? ` par ${doc.traitePar}` : ""}{doc.traiteLe ? ` le ${fmtFr(doc.traiteLe)}` : ""}, avant le suivi. <b>Est-ce vraiment réglé ?</b></div>
          <div className="sx-row-btns">
            <button type="button" className="sx-btn pri" onClick={() => { setIssueInit(""); setOnglet("clore"); }}>Oui, clore</button>
            <button type="button" className="sx-btn" onClick={() => setReplan(true)}>Pas fini : planifier une étape</button>
          </div>
        </div>
      )}
      {!clos && b.g !== "confirmer" && relances >= MAX_RELANCES && onglet !== "relance" && (
        <div className="sv-banner warn" role="note">
          <div>{relances} relances sans réponse du client.</div>
          <div className="sx-row-btns"><button type="button" className="sx-btn" onClick={() => { setIssueInit("sans_reponse"); setOnglet("clore"); }}>Clore sans réponse</button></div>
        </div>
      )}

      {clos ? (
        <div className="sv-next clos">
          {doc.clos ? (
            <>
              <small>Clos le {dateCourte(jourDe(doc.clos.le))}{doc.clos.par ? ` par ${doc.clos.par}` : ""}</small>
              <div className="sv-what">{ISSUE_LABEL[doc.clos.issue] || "Clos"}</div>
              {doc.clos.comment && <div className="sv-next-c">{doc.clos.comment}</div>}
            </>
          ) : (
            <>
              <small>Clos avant le suivi{doc.traiteLe ? ` · traité le ${fmtFr(doc.traiteLe)}` : ""}{doc.traitePar ? ` par ${doc.traitePar}` : ""}</small>
              <div className="sv-what">{doc.ignoree ? "Pas une réclamation" : "Réglé"}</div>
            </>
          )}
          <div className="sv-next-c">Réouvrable si le client revient.</div>
        </div>
      ) : replan ? (
        <Replanifier kind={kind} doc={doc} today={today} par={par} fv={fv} ecrire={ecrire} onFait={fini} onAnnuler={() => setReplan(false)}
          titre={b.g === "confirmer" ? "Ce qu'il reste à faire" : "Nouvelle prochaine étape"} />
      ) : b.g !== "confirmer" && (
        <div className={`sv-next ${b.g === "retard" || (b.g === "nouveau" && b.cls === "bad") ? "late" : ""}`}>
          {etape ? (
            <>
              <small>Prochaine étape · {quandTexte(dateEffective(doc, kind, today), today)} · {ATTENTE_TEXTE[etape.attente || "nous"]}</small>
              <div className="sv-what">{etape.quoi}</div>
            </>
          ) : (
            <>
              <small>Prochaine étape</small>
              <div className="sv-what">Aucune étape fixée : à planifier</div>
            </>
          )}
          <button type="button" className="sx-linkbtn" onClick={() => setReplan(true)}>{doc.etape ? "Changer l'étape ou la date" : "Fixer la prochaine étape"}</button>
        </div>
      )}

      <div className="sv-tabs" role="tablist" aria-label="Suivi du dossier">
        {onglets.map(([v, l]) => (
          <button key={v} type="button" role="tab" id={`tab-${v}-${doc.id}`} aria-selected={onglet === v} aria-controls={`pan-${doc.id}`}
            className={onglet === v ? "on" : ""} onClick={() => { setOnglet(v); if (v !== "clore") setIssueInit(""); }}>{l}</button>
        ))}
      </div>
      <div role="tabpanel" id={`pan-${doc.id}`} aria-labelledby={`tab-${onglet}-${doc.id}`}>
        {onglet === "journal" && (
          <Journal journal={journal} today={today} ouvert={!clos}
            debut={{ le: debut, qui: kind === "gmail" ? "Gmail" : "Saisi à la main", texte: kind === "gmail" ? "Réclamation reçue par mail." : "Dossier ouvert." }}
            onNoter={clos ? null : () => setOnglet("noter")} />
        )}
        {onglet === "noter" && <NoterEchange key="noter" kind={kind} doc={doc} today={today} par={par} fv={fv} ecrire={ecrire} onFait={fini} />}
        {onglet === "relance" && (
          <Relance kind={kind} doc={doc} today={today} par={par} fv={fv} ecrire={ecrire} onFait={fini}
            onCloreSansReponse={() => { setIssueInit("sans_reponse"); setOnglet("clore"); }} />
        )}
        {onglet === "clore" && (
          <Cloture key={issueInit || "clore"} kind={kind} doc={doc} par={par} fv={fv} ecrire={ecrire} onFait={fini} issueInitiale={issueInit}
            onPlanifier={() => { setOnglet("journal"); setReplan(true); }} />
        )}
        {onglet === "rouvrir" && <NoterEchange key="rouvrir" kind={kind} doc={doc} today={today} par={par} fv={fv} ecrire={ecrire} onFait={fini} reouverture />}
      </div>

      {infos && (
        <details className="sv-infos">
          <summary>{kind === "gmail" ? "Remboursement et infos" : "Montant, plateforme et infos"}</summary>
          {infos}
        </details>
      )}
    </div>
  );
}
