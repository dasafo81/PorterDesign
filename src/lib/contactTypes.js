// Kontakty (dawniej Kontrahenci): słowniki rodzaju, typu i roli osoby kontaktowej.
// contacts.kind   — rodzaj: firma | osoba (osoba prywatna)
// contacts.role   — typ kontaktu (poniżej); stare wartości dostawca/oba obsługiwane wstecznie
//   klient = był deal w CRM; jednorazowa = tylko strona faktury (awans na klienta przy pierwszym dealu)
// contacts.persons — [{name, role, email, phone}], role osoby: przedstawiciel | biuro | zamowienia

export var CONTACT_KINDS = [
  { id: "firma", label: "Firma" },
  { id: "osoba", label: "Osoba prywatna" }
];

export var CONTACT_TYPES = [
  { id: "klient",         label: "Klient",                  color: "var(--violet-dark)", bg: "var(--violet-l)" },
  { id: "jednorazowa",    label: "Jednorazowa transakcja",  color: "#475569",            bg: "rgba(100,116,139,0.14)" },
  { id: "producent",      label: "Kontrahent",              color: "#047857",            bg: "rgba(5,150,105,0.12)" },
  { id: "podwykonawca",   label: "Podwykonawca",            color: "#b45309",            bg: "rgba(217,119,6,0.12)" },
  { id: "projektant",     label: "Projektant",              color: "#0e7490",            bg: "rgba(8,145,178,0.12)" },
  { id: "wspolpraca",     label: "Współpraca",              color: "#be185d",            bg: "rgba(219,39,119,0.10)" },
  { id: "przedstawiciel", label: "Przedstawiciel handlowy", color: "#4338ca",            bg: "rgba(79,70,229,0.10)" }
];

export var PERSON_ROLES = [
  { id: "przedstawiciel", label: "Przedstawiciel" },
  { id: "biuro",          label: "Biuro" },
  { id: "zamowienia",     label: "Zamówienia" }
];

// Stare typy sprzed migracji 0083 (zanim zostanie uruchomiona w Supabase)
export function normType(role) {
  if (role === "dostawca") return "producent";
  if (role === "oba") return "klient";
  return role || "klient";
}
export function typeInfo(role) {
  var id = normType(role);
  return CONTACT_TYPES.filter(function(t) { return t.id === id; })[0] || CONTACT_TYPES[0];
}
export function personRoleLabel(id) {
  var r = PERSON_ROLES.filter(function(x) { return x.id === id; })[0];
  return r ? r.label : "";
}
// Kontakt, od którego zamawiamy (e-mail zamówienia, szwalnia, osprzęt)
export function isSupplierType(role) {
  var t = normType(role);
  return t === "producent" || t === "podwykonawca";
}
// Strona sprzedaży: klient (był deal w CRM) albo jednorazowa transakcja (tylko faktura)
export function isClientType(role) { var t = normType(role); return t === "klient" || t === "jednorazowa"; }
export function contactPersons(c) {
  return Array.isArray(c && c.persons) ? c.persons : [];
}
