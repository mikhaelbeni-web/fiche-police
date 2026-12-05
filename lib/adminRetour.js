// lib/adminRetour.js — commun navigateur/serveur.
// Pages où la connexion admin peut ramener (?retour=…) ; toute autre valeur
// ramène à l'espace admin (pas de redirection vers une adresse arbitraire).
const RETOURS_ADMIN = ["/stocks"];

export function retourAdmin(v) {
  return RETOURS_ADMIN.includes(v) ? v : "/codes/admin";
}
