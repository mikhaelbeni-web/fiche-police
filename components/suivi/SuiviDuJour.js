// components/suivi/SuiviDuJour.js
// Ligne de la Check-list (aujourd'hui seulement) : combien de suivis clients sont à faire,
// dont en retard, avec un lien vers Sinistres. Disparaît quand il n'y a rien à faire.
// Même compte que la pastille du menu (hooks/useSuiviCompte.js).
import Link from "next/link";
import { useSuiviCompte, texteCompte } from "../../hooks/useSuiviCompte";

export default function SuiviDuJour() {
  const c = useSuiviCompte();
  if (!c || !c.aFaire) return null;
  return (
    <Link href="/sinistres" className={`sv-jour${c.enRetard ? " late" : ""}`} aria-label={`${texteCompte(c)}. Ouvrir les sinistres.`}>
      <span className="sv-jour-ico" aria-hidden="true">{c.enRetard ? "!" : "→"}</span>
      <span className="sv-jour-t">
        <b>Suivis clients du jour : {c.aFaire}</b>
        {c.enRetard ? <>, dont {c.enRetard} en retard</> : null}
      </span>
      <span className="sv-jour-go" aria-hidden="true">Ouvrir ›</span>
    </Link>
  );
}
