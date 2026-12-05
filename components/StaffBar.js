// components/StaffBar.js
// Barre d'identification légère ("qui es-tu ?") partagée entre les pages qui ont
// besoin de savoir qui fait l'action (checklist, arrivées…). Voir lib/staff.js.
// Connecté avec un code personnel : le prénom vient du code, rien à choisir ;
// « Changer de personne » ferme la session pour que la suivante tape SON code.
// Dès que l'admin gère les utilisateurs, on ne peut plus ajouter/retirer un prénom ici.
import { useState } from "react";
import { useIdentite } from "./Identite";

export default function StaffBar({ current, list, onPick, onAdd, onDelete, compact }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const { nom, personnelGere, changerDePersonne } = useIdentite();
  if (personnelGere) { onAdd = null; onDelete = null; }

  if (nom) {
    return (
      <div className={`staffbar${compact ? " compact" : ""}`}>
        <span className="staffbar-label">Connecté(e) :</span>
        <span className="staff-chip current">{nom}</span>
        <button className="staffbar-switch" onClick={changerDePersonne} title="Ferme la session : la personne suivante tape son propre code">Changer de personne</button>
      </div>
    );
  }

  if (!current) {
    return (
      <div className={`staffbar staffbar-pick${compact ? " compact" : ""}`}>
        <span className="staffbar-label">Qui es-tu ?</span>
        {personnelGere && list.length === 0 && <span className="staffbar-label">Aucun utilisateur en poste.</span>}
        {list.map(n => (
          <span key={n} className="staff-chip-wrap">
            <button className="staff-chip" onClick={() => onPick(n)}>{n}</button>
            {onDelete && (
              <button
                className="staff-chip-del"
                title={`Retirer "${n}" de la liste`}
                onClick={() => { if (window.confirm(`Retirer "${n}" de la liste des prénoms ?`)) onDelete(n); }}
              >×</button>
            )}
          </span>
        ))}
        {onAdd && !adding && <button className="staff-chip ghost" onClick={() => setAdding(true)}>+ Ajouter mon prénom</button>}
        {onAdd && adding && (
          <span className="staff-add">
            <input autoFocus value={name} onChange={e => setName(e.target.value)}
              placeholder="Prénom" onKeyDown={e => e.key === "Enter" && name.trim() && onAdd(name.trim())} />
            <button onClick={() => name.trim() && onAdd(name.trim())}>OK</button>
          </span>
        )}
      </div>
    );
  }
  return (
    <div className={`staffbar${compact ? " compact" : ""}`}>
      <span className="staffbar-label">Connecté(e) :</span>
      <span className="staff-chip current">{current}</span>
      <button className="staffbar-switch" onClick={() => onPick("")}>Changer</button>
    </div>
  );
}
