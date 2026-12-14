// components/Nav.js
// Navigation principale partagée entre toutes les pages.
// Tous les onglets essaient de tenir sur la barre du haut, dans l'ordre de
// priorité ci-dessous ; dès qu'il n'y a plus de place, les suivants basculent
// automatiquement dans le menu "Plus". Recalculé à chaque redimensionnement
// (rotation d'écran, fenêtre redimensionnée, etc.) — plus de liste figée à la
// main entre "toujours visible" et "toujours dans Plus".
import Link from "next/link";
import { useRouter } from "next/router";
import { useState, useEffect, useRef, useCallback } from "react";
import { useIdentite } from "./Identite";
import { useSuiviCompte, texteCompte } from "../hooks/useSuiviCompte";

// Sur téléphone (≤ 640 px, voir globals.css) la barre d'onglets est remplacée
// par une barre compacte : bouton « Menu » + nom de la page en cours. Le menu
// s'ouvre en panneau plein écran, une page par ligne de 48 px. Les deux
// variantes sont toujours rendues et c'est le CSS qui choisit : pas de
// différence entre le rendu serveur et le navigateur.
//
// À droite de la barre : « Se déconnecter » pour tout le monde (la personne suivante
// tape son propre code) et, pour un utilisateur admin, un lien direct vers l'Espace admin.
//
// Pastille sur « Sinistres » : nombre de suivis clients à faire aujourd'hui (rouge s'il y en a
// en retard). Reportée sur « Plus ▾ » quand l'onglet y est rangé, et sur « Menu » au téléphone.
// Le nombre n'est jamais lu seul : le lien porte la phrase complète (hooks/useSuiviCompte.js).

const ALL_ITEMS = [
  { href: "/", label: "Fiches de police" },
  { href: "/arrivees", label: "Arrivées" },
  { href: "/no-show", label: "No show" },
  { href: "/menage", label: "Ménages" },
  { href: "/checklist", label: "Check-list" },
  { href: "/commande-linge", label: "Commande linge" },
  { href: "/stocks", label: "Gestion des stocks" },
  { href: "/linge", label: "Linge Belleville" },
  { href: "/transition", label: "Rapport transition" },
  { href: "/couts", label: "Coûts ménage" },
  { href: "/taxes", label: "Taxes de séjour / Espèces" },
  { href: "/sinistres", label: "Sinistres" },
  { href: "/incendie", label: "Sécurité incendie" },
  { href: "/taches", label: "Tâches" },
  { href: "/consignes", label: "Consignes à bagages" },
  { href: "/contacts", label: "Contacts" },
  { href: "/codes", label: "Codes d'accès" },
];

// Cadenas en SVG (pas d'emoji : rendu identique sur tous les appareils), décoratif
// car toujours accompagné du mot « Admin ».
function IconeCadenas() {
  return (
    <svg className="nav-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

const MORE_BTN_WIDTH = 70; // place réservée pour le bouton "Plus ▾" quand il est affiché
const BADGE_WIDTH = 30; // pastille éventuelle sur "Plus ▾"
const HREF_SUIVI = "/sinistres";

function Pastille({ compte }) {
  if (!compte || !compte.aFaire) return null;
  return <span className={`nav-badge${compte.enRetard ? " late" : ""}`} aria-hidden="true">{compte.aFaire > 99 ? "99+" : compte.aFaire}</span>;
}

// Phrase pour les lecteurs d'écran, ajoutée au lien qui porte la pastille.
function PastilleTexte({ compte }) {
  const t = texteCompte(compte);
  return t ? <span className="nav-vh">, {t}</span> : null;
}

export default function Nav() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // Par défaut tout visible : évite un "Plus" vide qui clignoterait avant le
  // premier calcul (le calcul réel arrive dès le montage, sur écran normal
  // ça ne se voit jamais).
  const [visibleCount, setVisibleCount] = useState(ALL_ITEMS.length);
  const containerRef = useRef(null);
  const measureRef = useRef(null);
  const sessionRef = useRef(null);
  const { nom, admin, alertes, changerDePersonne } = useIdentite();
  // Alertes de connexion non vues : pastille sur le lien Admin, qui mène droit à l'onglet.
  const lienAdmin = alertes > 0 ? "/codes/admin?onglet=connexions" : "/codes/admin";
  const pastille = alertes > 0
    ? <span className="nav-pastille" role="status" aria-label={`${alertes} alerte${alertes > 1 ? "s" : ""} de connexion à voir`}>{alertes}</span>
    : null;
  const compte = useSuiviCompte({ pilote: true });
  const nSuivi = compte ? compte.aFaire : 0;
  const current = router.pathname;
  const [sheet, setSheet] = useState(false);
  // Une sous-page (ex. /codes/admin) garde son onglet parent actif.
  const isCurrent = href => current === href || (href !== "/" && current.startsWith(href + "/"));
  const currentLabel = (ALL_ITEMS.find(m => isCurrent(m.href)) || {}).label || "Menu";

  // Fermer menus et panneau à chaque changement de page.
  useEffect(() => {
    const close = () => { setOpen(false); setSheet(false); };
    router.events.on("routeChangeStart", close);
    return () => router.events.off("routeChangeStart", close);
  }, [router.events]);

  // Panneau ouvert : la page dessous ne défile plus ; Échap ferme.
  useEffect(() => {
    if (!sheet) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = e => { if (e.key === "Escape") setSheet(false); };
    window.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = prev; window.removeEventListener("keydown", onKey); };
  }, [sheet]);

  // Menu « Plus » : un clic ailleurs le ferme.
  useEffect(() => {
    if (!open) return;
    const onDown = e => { if (containerRef.current && !containerRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const recompute = useCallback(() => {
    const container = containerRef.current;
    const measure = measureRef.current;
    if (!container || !measure) return;
    // La place du bloc « Se déconnecter » (et « Admin ») est réservée à droite.
    const session = sessionRef.current ? sessionRef.current.offsetWidth + 16 : 0;
    const available = container.offsetWidth - session;
    const itemNodes = Array.from(measure.children);
    let used = 0;
    let count = 0;
    for (let i = 0; i < itemNodes.length; i++) {
      const w = itemNodes[i].offsetWidth;
      const isLast = i === itemNodes.length - 1;
      // Tant qu'il reste des items après celui-ci, on réserve la place du
      // bouton "Plus" ; pour le tout dernier, s'il rentre seul, pas besoin.
      const reserve = isLast ? 0 : MORE_BTN_WIDTH + (nSuivi ? BADGE_WIDTH : 0);
      if (used + w + reserve > available) break;
      used += w;
      count = i + 1;
    }
    setVisibleCount(count);
  }, [nSuivi]);

  useEffect(() => {
    recompute();
    window.addEventListener("resize", recompute);
    return () => window.removeEventListener("resize", recompute);
  }, [recompute, nom, admin, alertes]);

  const visible = ALL_ITEMS.slice(0, visibleCount);
  const overflow = ALL_ITEMS.slice(visibleCount);
  const suiviRange = overflow.some(m => m.href === HREF_SUIVI);
  const titreSuivi = texteCompte(compte) || undefined;

  return (
    <>
    <nav className="mobile-nav" aria-label="Navigation">
      <button className="mobile-nav-btn" aria-expanded={sheet} aria-controls="mobile-nav-sheet"
        onClick={() => setSheet(true)}>
        <span className="mobile-nav-burger" aria-hidden="true"><i /><i /><i /></span>
        Menu{pastille}
        <Pastille compte={compte} /><PastilleTexte compte={compte} />
      </button>
      <span className="mobile-nav-title">{currentLabel}</span>
      <button className="mobile-nav-logout" onClick={changerDePersonne}
        aria-label={nom ? `Se déconnecter (${nom})` : "Se déconnecter"}>Déconnexion</button>
    </nav>
    {sheet && (
      <div className="mobile-nav-overlay" onClick={() => setSheet(false)}>
        <div id="mobile-nav-sheet" className="mobile-nav-sheet" role="dialog" aria-modal="true"
          aria-label="Toutes les pages" onClick={e => e.stopPropagation()}>
          <div className="mobile-nav-sheet-head">
            <span>Toutes les pages</span>
            <button className="mobile-nav-close" onClick={() => setSheet(false)} aria-label="Fermer le menu">✕</button>
          </div>
          {nom && <div className="mobile-nav-who">Connecté(e) : <b>{nom}</b></div>}
          {admin && (
            <Link href={lienAdmin} onClick={() => setSheet(false)}
              className={`mobile-nav-link mobile-nav-admin${current.startsWith("/codes/admin") ? " active" : ""}`}>
              <IconeCadenas /> Espace admin{pastille}
            </Link>
          )}
          {ALL_ITEMS.map(m => (
            <Link key={m.href} href={m.href} onClick={() => setSheet(false)}
              className={`mobile-nav-link${isCurrent(m.href) ? " active" : ""}`}
              aria-current={isCurrent(m.href) ? "page" : undefined}>
              {m.label}
              {m.href === HREF_SUIVI && <><Pastille compte={compte} /><PastilleTexte compte={compte} /></>}
            </Link>
          ))}
        </div>
      </div>
    )}
    <nav className="main-nav" ref={containerRef}>
      {/* Copie invisible, hors écran, de TOUS les items — sert uniquement à
          mesurer leur largeur réelle (même police, même padding puisque même
          classe) pour savoir combien en tiennent dans la barre. */}
      <div ref={measureRef} className="main-nav-measure" aria-hidden="true">
        {ALL_ITEMS.map(m => (
          <span key={m.href} className="main-nav-item">{m.label}{m.href === HREF_SUIVI && <Pastille compte={compte} />}</span>
        ))}
      </div>

      {visible.map(m => (
        <Link key={m.href} href={m.href}
          className={`main-nav-item${isCurrent(m.href) ? " active" : ""}`}
          title={m.href === HREF_SUIVI ? titreSuivi : undefined}>
          {m.label}
          {m.href === HREF_SUIVI && <><Pastille compte={compte} /><PastilleTexte compte={compte} /></>}
        </Link>
      ))}
      {overflow.length > 0 && (
        <div className="more-menu">
          <button className="main-nav-item more-btn" aria-expanded={open} onClick={() => setOpen(!open)}
            title={suiviRange ? titreSuivi : undefined}>
            Plus{suiviRange && <><Pastille compte={compte} /><PastilleTexte compte={compte} /></>} ▾
          </button>
          {open && (
            <div className="more-dropdown">
              {overflow.map(m => (
                <Link key={m.href} href={m.href} className="more-link"
                  onClick={() => setOpen(false)}>
                  {m.label}
                  {m.href === HREF_SUIVI && <><Pastille compte={compte} /><PastilleTexte compte={compte} /></>}
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="nav-session" ref={sessionRef}>
        {admin && (
          <Link href={lienAdmin} className={`main-nav-item nav-admin${current.startsWith("/codes/admin") ? " active" : ""}`}>
            <IconeCadenas /> Admin{pastille}
          </Link>
        )}
        <button className="nav-logout" onClick={changerDePersonne}
          title="Ferme la session : la personne suivante tape son propre code">
          {nom ? <span className="nav-who">{nom}</span> : null}Se déconnecter
        </button>
      </div>
    </nav>
    </>
  );
}
