// hooks/useCodeGate.js
// Remplace le pattern "if (!checkDeletePassword()) return; ...suite..." par une
// vraie fenêtre à champ masqué. Usage :
//   const { requestCode, codeModalProps } = useCodeGate("2305");
//   ... requestCode(() => { /* code protégé, exécuté seulement si le code est bon */ });
//   ... <CodeModal {...codeModalProps} /> quelque part dans le rendu du composant
//
// Une personne connectée avec le code d'un utilisateur « Admin » a l'accès complet :
// l'action s'exécute directement, sans fenêtre de code. Quand la fenêtre de code était
// la seule confirmation (aucun confirm() avant), l'appelant passe une question en 2e
// argument : l'admin la voit à la place du code, pour éviter une suppression d'un clic.
//   requestCode(() => supprimer(), "Supprimer ce document ?")
import { useState, useCallback } from "react";
import { useIdentite } from "../components/Identite";

export function useCodeGate(expectedCode, title) {
  const [open, setOpen] = useState(false);
  const pendingRef = useState({ current: null })[0];
  const { admin } = useIdentite();

  const requestCode = useCallback((action, questionAdmin) => {
    if (admin) {
      if (questionAdmin && !window.confirm(questionAdmin)) return;
      if (action) action();
      return;
    }
    pendingRef.current = action;
    setOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admin]);

  function handleSubmit(code) {
    setOpen(false);
    const action = pendingRef.current;
    pendingRef.current = null;
    if (code === null || code === "") return; // annulé / vide, ne rien faire
    if (code !== expectedCode) { alert("Code incorrect."); return; }
    if (action) action();
  }
  function handleCancel() {
    setOpen(false);
    pendingRef.current = null;
  }

  return {
    requestCode,
    codeModalProps: { open, title, onSubmit: handleSubmit, onCancel: handleCancel },
  };
}
