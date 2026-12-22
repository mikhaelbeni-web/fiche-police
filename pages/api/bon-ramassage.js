// pages/api/bon-ramassage.js
// Génère le bon de ramassage en copiant FIDÈLEMENT le template .xlsx (converti depuis le .xls original).
// Utilise exceljs (Node.js pur, pas de Python) — fonctionne sur Vercel.
// Seules les cellules variables sont modifiées, tout le formatage est préservé.

import path from "path";
import ExcelJS from "exceljs";
import { sessionActive } from "../../lib/utilisateursStore";

// Le corps attendu tient en quelques centaines d'octets : 16 ko suffisent largement
// (Next.js accepte 1 Mo par défaut et répond 413 au-delà de la limite).
export const config = { api: { bodyParser: { sizeLimit: "16kb" } }, maxDuration: 15 };

const DATE_ISO = /^\d{4}-\d{2}-\d{2}$/;
const QTE_MAX = 10000;

// Ordre exact des articles dans le fichier modèle (lignes 14→20, colonne D)
const ARTICLE_ORDER = [
  "grande_serviette", // R14 : 3244 Drap bain COCOON blc
  "housse",           // R15 : 41115 Housse Stella S
  "petite_serviette", // R16 : 421 Serv Eponge COCOON blc
  "tapis_bain",       // R17 : 76549 Tapis bain
  "torchon",          // R18 : 49110 Torchon carreaux
  "taie",             // R19 : 517 Taie Am Clas
  "drap",             // R20 : 2941 Drap Clas blc
];

function fmtDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `( ${d}/${m}/${y})`;
}

// Quantité entière entre 0 et QTE_MAX, sinon null (valeur refusée).
function quantite(v) {
  if (v === undefined || v === null || v === "") return 0;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= QTE_MAX ? n : null;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Méthode non autorisée." });
  }
  if (!(await sessionActive(req))) {
    return res.status(401).json({ error: "Session invalide. Reconnecte-toi." });
  }

  const { date, expectedReception, quantities } = req.body || {};
  // La date sert aussi au nom du fichier (en-tête Content-Disposition) : format strict.
  if (!DATE_ISO.test(date || "") || (expectedReception && !DATE_ISO.test(expectedReception))) {
    return res.status(400).json({ error: "Date invalide (AAAA-MM-JJ attendu)." });
  }
  if (!quantities || typeof quantities !== "object" || Array.isArray(quantities)) {
    return res.status(400).json({ error: "Quantités manquantes." });
  }
  const qtes = ARTICLE_ORDER.map(key => quantite(quantities[key]));
  if (qtes.some(q => q === null)) {
    return res.status(400).json({ error: `Quantités invalides (entiers de 0 à ${QTE_MAX}).` });
  }

  try {
    const templatePath = path.join(process.cwd(), "public", "Bon_de_ramassage_14_juillet.xlsx");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(templatePath);

    const ws = wb.getWorksheet("RES LE BELLEVILLE") || wb.getWorksheet(1);

    // R4C1 : date de réception prévue (remplace la date du modèle précédent)
    ws.getCell("A4").value = fmtDate(expectedReception);
    // R4C2 : date d'envoi (date de la commande)
    ws.getCell("B4").value = fmtDate(date);

    // R14→R20, colonne D : quantités par article, dans l'ordre exact du modèle
    ARTICLE_ORDER.forEach((_, i) => {
      const row = 14 + i;
      ws.getCell(`D${row}`).value = qtes[i];
    });

    // Générer le buffer et l'envoyer
    const buffer = await wb.xlsx.writeBuffer();

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="Bon_de_ramassage_${date}.xlsx"`);
    res.send(Buffer.from(buffer));
  } catch (err) {
    console.error(err);
    // Le détail reste dans les journaux du serveur, pas dans la réponse.
    res.status(500).json({ error: "Erreur pendant la génération de l'Excel." });
  }
}
