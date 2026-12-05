// lib/ota.js
// OTA réelle d'une réservation Hostaway (module isomorphe, sans dépendance).
// Hostaway affiche « direct » pour certaines résas Hotels.com : l'email du voyageur fait foi.
export function otaOf(rv) {
  const email = (rv.guestEmail || "").toLowerCase();
  if (email.endsWith("@expedia-import.local")) return "Hotels.com";
  const c = (rv.channelName || "").toLowerCase();
  if (c.includes("booking")) return "Booking";
  if (c.includes("expedia")) return "Expedia";
  if (c.includes("airbnb")) return "Airbnb";
  if (c.includes("vrbo") || c.includes("homeaway")) return "Vrbo";
  if (c === "direct" || c === "website" || c.includes("bookingengine")) return "Direct";
  return rv.channelName || "—";
}
