// components/suivi/Journal.js
// Journal d'un dossier : chaque échange, dans l'ordre, signé et daté. Les entrées
// « détectées automatiquement » (messages Hostaway, et Gmail plus tard) sont marquées.
import { CANAL_LABEL, trierJournal, dateHeure, dateCourte, ecartJours, jourDe } from "../../lib/suivi";

const TYPE_LABEL = {
  reponse: "Réponse au client",
  client: "Message du client",
  action: "Action",
  relance: "Relance",
  etape: "Étape changée",
  cloture: "Clôture",
  reouverture: "Réouverture",
  vu: "Message vu",
  regroupement: "Réclamation regroupée",
  separation: "Séparée du regroupement",
};

const SOURCE_LABEL = { hostaway: "Hostaway", gmail: "Gmail", regroupement: "Regroupement" };

export default function Journal({ journal = [], debut, ouvert, today, onNoter }) {
  const liste = trierJournal(journal);
  const derniere = liste.length ? liste[liste.length - 1] : null;
  const silence = ouvert && derniere ? ecartJours(jourDe(derniere.le), today) : 0;
  return (
    <div className="sv-journal">
      <ol className="sv-tl">
        {debut && (
          <li className="sv-e debut">
            <div className="sv-e-h">{debut.le ? dateCourte(debut.le) : ""} · {debut.qui}</div>
            <div className="sv-e-t">{debut.texte}</div>
          </li>
        )}
        {liste.map(e => (
          <li key={e.id} className={`sv-e ${e.sens || "interne"} ${e.auto ? "auto" : ""}`}>
            <div className="sv-e-h">
              <span>{dateHeure(e.le)}</span>
              <span> · {e.par || "?"}{e.canal && CANAL_LABEL[e.canal] ? ` · ${CANAL_LABEL[e.canal]}` : ""}</span>
            </div>
            <div className="sv-e-badges">
              <span className={`sx-b ${e.sens === "client" ? "vi" : e.sens === "nous" ? "info" : "gr"}`}>{TYPE_LABEL[e.type] || "Note"}</span>
              {e.auto && <span className="sx-b warn">Détecté automatiquement{SOURCE_LABEL[e.source] ? ` · ${SOURCE_LABEL[e.source]}` : ""}</span>}
            </div>
            {e.texte && <div className="sv-e-t">{e.texte}</div>}
          </li>
        ))}
        {ouvert && silence >= 2 && (
          <li className="sv-e gap"><div className="sv-e-t">Aucune action notée depuis {silence} jours.</div></li>
        )}
      </ol>
      {!liste.length && (
        <div className="sv-vide">
          Aucun échange noté pour l&apos;instant.
          {onNoter && <button type="button" className="sx-btn" onClick={onNoter}>Noter le premier échange</button>}
        </div>
      )}
    </div>
  );
}
