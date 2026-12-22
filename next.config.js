// next.config.js
// En-têtes de sécurité envoyés avec chaque page et chaque route API
// (recommandations de la documentation Next.js 14.2, « headers » et « poweredByHeader »).
// Strict-Transport-Security n'est pas déclaré : Vercel l'ajoute déjà lui-même.

const ENTETES_SECURITE = [
  // Pas d'affichage du logiciel dans un cadre d'un autre site (anti « clickjacking »).
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
  // Le navigateur ne devine jamais le type d'un fichier reçu.
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Les sites ouverts depuis le logiciel ne voient que le domaine, jamais l'adresse complète.
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Ni caméra, ni micro, ni position : le logiciel n'en utilise aucun.
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

module.exports = {
  // Ne pas annoncer « Next.js » dans chaque réponse.
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: ENTETES_SECURITE }];
  },
};
