// lib/erreurApi.js
// SERVEUR UNIQUEMENT. Réponse d'erreur des routes API de l'appli (session ordinaire).
// Une erreur PRÉVUE (classe d'erreur du projet, statut 4xx : saisie invalide, article
// introuvable…) garde son message, écrit pour l'utilisateur. Toute autre erreur (Hostaway,
// Google, Firestore, bug) part dans les journaux du serveur et la page ne reçoit qu'un
// message générique, avec au plus le code HTTP du service extérieur : jamais le texte de
// sa réponse ni un détail interne. L'Espace admin garde ses diagnostics détaillés.

export function estPrevue(e) {
  return Boolean(e) && e.constructor !== Error && Number.isInteger(e.status) && e.status >= 400 && e.status < 500;
}

export function messagePublic(e, defaut = "Opération impossible pour le moment. Réessaie dans un instant.") {
  if (estPrevue(e)) return e.message;
  const code = Number.isInteger(e && e.status) ? ` (service extérieur : HTTP ${e.status})` : "";
  return defaut + code;
}

// Envoie la réponse d'erreur. extra : champs ajoutés à la réponse (ex. { ok: false }).
export function repondreErreur(res, e, defaut, extra = {}) {
  if (!estPrevue(e)) console.error("Erreur API :", e);
  const status = estPrevue(e) ? e.status : 502;
  return res.status(status).json({ ...extra, error: messagePublic(e, defaut) });
}
