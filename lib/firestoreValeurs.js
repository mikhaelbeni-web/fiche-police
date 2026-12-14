// lib/firestoreValeurs.js
// SERVEUR. Conversion entre valeurs JavaScript et format de l'API REST Firestore
// ({ stringValue }, { mapValue: { fields } }…), pour les routes qui lisent et écrivent
// avec le compte de service (lib/adminStore.js > firestoreRest).

export function versFirestore(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(versFirestore) } };
  switch (typeof v) {
    case "boolean": return { booleanValue: v };
    case "number": return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    case "string": return { stringValue: v };
    case "object": return { mapValue: { fields: champsFirestore(v) } };
    default: return { stringValue: String(v) };
  }
}

export function champsFirestore(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) if (v !== undefined) out[k] = versFirestore(v);
  return out;
}

export function depuisFirestore(v) {
  if (!v || typeof v !== "object") return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(depuisFirestore);
  if ("mapValue" in v) return champsJs(v.mapValue.fields);
  if ("referenceValue" in v) return v.referenceValue;
  if ("geoPointValue" in v) return v.geoPointValue;
  if ("bytesValue" in v) return v.bytesValue;
  return null;
}

export function champsJs(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = depuisFirestore(v);
  return out;
}

// Document REST → { id, nom, data }
export function documentJs(d) {
  const nom = String((d && d.name) || "");
  return { id: nom.slice(nom.lastIndexOf("/") + 1), nom, data: champsJs(d && d.fields) };
}
