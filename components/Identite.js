// components/Identite.js
// Qui est connecté, d'après le code saisi au verrou d'entrée (Gate) :
//   nom            prénom de l'utilisateur (code personnel), ou null (ancien code commun)
//   personnelGere  true dès que l'admin a créé des utilisateurs : la liste des prénoms
//                  se gère alors dans l'Espace admin, plus depuis les pages
//   admin          true si la personne a l'accès admin (utilisateur « Admin ») : Espace
//                  admin ouvert et codes de confirmation (2305) sautés
//   alertes        (admin) nombre d'alertes de connexion non vues (Espace admin > Connexions)
//   changerDePersonne()  ferme la session (bouton « Se déconnecter ») : la personne
//                  suivante tape son propre code
import { createContext, useContext } from "react";

export const IdentiteContext = createContext({ nom: null, personnelGere: false, admin: false, alertes: 0, changerDePersonne: () => {} });

export function useIdentite() {
  return useContext(IdentiteContext);
}
