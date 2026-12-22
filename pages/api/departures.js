// pages/api/departures.js
// Lecture seule. Départs (check-outs) sur une période, groupés par résidence.
// Numéro d'appartement et tarifs résolus via lib/apartments.js (table statique +
// résolution multi-unit via reservationUnit), avec repli sur les tags Hostaway.

import { getAccessToken, getListingMap, isActive, fetchReservations } from "../../lib/hostaway";
import { sessionActive } from "../../lib/utilisateursStore";
import { resolveApartments } from "../../lib/apartments";
import { repondreErreur } from "../../lib/erreurApi";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Lecture seule." });
  }
  if (!(await sessionActive(req))) {
    return res.status(401).json({ error: "Session invalide. Reconnecte-toi." });
  }

  const accountId = process.env.HOSTAWAY_ACCOUNT_ID;
  const apiKey = process.env.HOSTAWAY_API_KEY;
  if (!accountId || !apiKey) {
    return res.status(401).json({ error: "Identifiants Hostaway absents du serveur (variables Vercel HOSTAWAY_ACCOUNT_ID / HOSTAWAY_API_KEY)." });
  }

  const { from, to } = req.query;
  if (!from || !to) {
    return res.status(400).json({ error: "Paramètres 'from' et 'to' requis (YYYY-MM-DD)." });
  }

  try {
    const accessToken = await getAccessToken(accountId, apiKey);
    const listingMap = await getListingMap(accessToken, accountId); // repli si totalement inconnu

    const all = (await fetchReservations(accessToken, {
      departureStartDate: from,
      departureEndDate: to,
      limit: "500",
      includeResources: "1",
    })).filter(isActive);

    const inRange = all.filter(rv => {
      const d = (rv.departureDate || rv.checkOutDate || "").slice(0, 10);
      return d >= from && d <= to;
    });

    const byResidence = {};
    for (const rv of inRange) {
      const lid = String(rv.listingMapId ?? rv.listingId ?? "");
      let infos = resolveApartments(rv, lid);
      if (infos.length === 0) {
        const fb = listingMap[lid];
        infos = [fb
          ? { residence: fb.residence, appartement: fb.appartement, unitNumber: fb.unitNumber, menageHT: null, amenitiesHT: null }
          : { residence: "Sans résidence", appartement: rv.listingName || "—", unitNumber: "", menageHT: null, amenitiesHT: null }];
      }
      for (const info of infos) {
        const key = info.residence;
        if (!byResidence[key]) byResidence[key] = { residence: key, count: 0, items: [] };
        byResidence[key].count += 1;
        byResidence[key].items.push({
          listingId: lid,
          reservationId: String(rv.id ?? ""),
          appartement: info.appartement,
          unitNumber: info.unitNumber || "",
          depart: (rv.departureDate || rv.checkOutDate || "").slice(0, 10),
          arrivee: (rv.arrivalDate || rv.checkInDate || "").slice(0, 10),
          client: rv.guestName || [rv.guestFirstName, rv.guestLastName].filter(Boolean).join(" ") || "—",
          reservation: rv.hostawayReservationId || rv.channelReservationId || rv.id || "",
          voyageurs: rv.numberOfGuests ?? rv.adults ?? "",
          menageHT: info.menageHT,
          amenitiesHT: info.amenitiesHT,
        });
      }
    }

    const groups = Object.values(byResidence).sort((a, b) => a.residence.localeCompare(b.residence));
    for (const g of groups) {
      g.items.sort((a, b) => {
        if (a.depart !== b.depart) return a.depart.localeCompare(b.depart);
        return (a.unitNumber || a.appartement).localeCompare(b.unitNumber || b.appartement, undefined, { numeric: true });
      });
    }

    const residences = Array.from(new Set(groups.map(g => g.residence))).sort((a, b) => a.localeCompare(b));

    // total = nombre de logements à traiter (une réservation multi-unité compte
    // pour autant d'appartements qu'elle en couvre), cohérent avec les lignes
    // réellement affichées. reservations = nombre de réservations sous-jacentes.
    const total = groups.reduce((s, g) => s + g.items.length, 0);
    return res.status(200).json({ from, to, total, reservations: inRange.length, residences, groups });
  } catch (err) {
    return repondreErreur(res, err, "Départs illisibles pour le moment.");
  }
}
