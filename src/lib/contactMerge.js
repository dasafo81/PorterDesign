// Wykrywanie i scalanie powtarzających się kontaktów (np. ta sama osoba dodana
// dwa razy przy dwóch dealach). Czysta logika — zapis robi sbApi.mergeContacts.
import { contactPersons } from './contactTypes.js';

function fold(t) {
  return String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l").replace(/\s+/g, " ").trim();
}
function digits(t) { return String(t || "").replace(/\D/g, ""); }
function emailKey(t) { return String(t || "").trim().toLowerCase(); }

// Klucze, po których kontakty uznajemy za tę samą osobę/firmę.
// Zwraca listę napisów, np. "email:jan@x.pl", "nip:1234567890", "tel:600100200", "nazwa:jan kowalski".
function keysOf(c) {
  var keys = [];
  var e = emailKey(c.email);
  if (e) keys.push("email:" + e);
  contactPersons(c).forEach(function(x) { var pe = emailKey(x.email); if (pe) keys.push("email:" + pe); });
  var nip = digits(c.nip);
  if (nip.length === 10) keys.push("nip:" + nip);
  var ph = digits(c.phone);
  if (ph.length >= 9) keys.push("tel:" + ph.slice(-9));
  var nm = fold(c.name);
  if (nm.length >= 4) keys.push("nazwa:" + nm);
  return keys;
}

var REASON_LABEL = { email: "ten sam e-mail", nip: "ten sam NIP", tel: "ten sam telefon", nazwa: "ta sama nazwa" };

// Grupy powtórzeń: kontakty połączone choćby jednym wspólnym kluczem trafiają do jednej grupy.
// Zwraca [{ids:[...], contacts:[...], reasons:["ten sam e-mail", ...]}].
export function findDuplicateGroups(contacts) {
  var list = contacts || [];
  var parent = {};
  function find(a) { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; }
  function union(a, b) { a = find(a); b = find(b); if (a !== b) parent[a] = b; }
  list.forEach(function(c) { parent[c.id] = c.id; });

  var byKey = {};
  var reasonsByKey = {};
  list.forEach(function(c) {
    keysOf(c).forEach(function(k) {
      if (byKey[k] === undefined) byKey[k] = c.id; else union(byKey[k], c.id);
      (reasonsByKey[k] = reasonsByKey[k] || []).push(c.id);
    });
  });

  var groups = {};
  list.forEach(function(c) { var r = find(c.id); (groups[r] = groups[r] || []).push(c); });

  return Object.keys(groups).map(function(r) { return groups[r]; })
    .filter(function(g) { return g.length > 1; })
    .map(function(g) {
      var ids = g.map(function(c) { return c.id; });
      var reasons = [];
      Object.keys(reasonsByKey).forEach(function(k) {
        var inGroup = reasonsByKey[k].filter(function(id) { return ids.indexOf(id) >= 0; });
        if (inGroup.length > 1) {
          var lbl = REASON_LABEL[k.split(":")[0]];
          if (lbl && reasons.indexOf(lbl) === -1) reasons.push(lbl);
        }
      });
      return { ids: ids, contacts: g, reasons: reasons };
    });
}

// Proponowany kontakt główny: ten z największą liczbą wypełnionych danych, a przy remisie starszy.
export function suggestKeeper(group) {
  function score(c) {
    var n = 0;
    ["nip", "regon", "street", "postal", "city", "email", "phone", "bank", "notes"].forEach(function(f) { if (String(c[f] || "").trim()) n++; });
    n += contactPersons(c).length + (c.tags || []).length;
    return n;
  }
  return group.slice().sort(function(a, b) {
    var d = score(b) - score(a);
    if (d) return d;
    return String(a.created_at || "").localeCompare(String(b.created_at || ""));
  })[0];
}

// Buduje dane kontaktu głównego po scaleniu. Uzupełnia tylko puste pola, nic nie nadpisuje.
// Inne adresy e-mail / telefony / nazwy z duplikatów lądują jako osoby kontaktowe lub w notatce,
// żeby żadna informacja nie przepadła.
export function buildMergedContact(keeper, dups) {
  var out = {};
  ["nip", "regon", "street", "postal", "city", "email", "phone", "bank"].forEach(function(f) {
    var v = String(keeper[f] || "").trim();
    if (!v) {
      for (var i = 0; i < dups.length; i++) { var dv = String(dups[i][f] || "").trim(); if (dv) { v = dv; break; } }
    }
    out[f] = v;
  });

  var persons = contactPersons(keeper).map(function(x) { return Object.assign({}, x); });
  function hasPerson(email, phone, name) {
    return persons.some(function(x) {
      if (email && emailKey(x.email) === emailKey(email)) return true;
      if (!email && phone && digits(x.phone).slice(-9) === digits(phone).slice(-9)) return true;
      return !email && !phone && name && fold(x.name) === fold(name);
    });
  }
  var notes = [String(keeper.notes || "").trim()].filter(Boolean);
  var tags = (keeper.tags || []).slice();

  dups.forEach(function(d) {
    contactPersons(d).forEach(function(x) {
      if (!hasPerson(x.email, x.phone, x.name)) persons.push(Object.assign({}, x));
    });
    // Własny e-mail/telefon duplikatu, jeśli różni się od danych kontaktu głównego
    var diffEmail = d.email && emailKey(d.email) !== emailKey(out.email);
    var diffPhone = d.phone && digits(d.phone).slice(-9) !== digits(out.phone).slice(-9);
    if ((diffEmail || diffPhone) && !hasPerson(diffEmail ? d.email : "", diffPhone ? d.phone : "", d.name)) {
      persons.push({ name: d.name || "", role: "przedstawiciel", email: diffEmail ? d.email : "", phone: diffPhone ? d.phone : "" });
    }
    (d.tags || []).forEach(function(t) { if (tags.indexOf(t) === -1) tags.push(t); });
    var dn = String(d.notes || "").trim();
    if (dn && notes.indexOf(dn) === -1) notes.push(dn);
    if (d.name && fold(d.name) !== fold(keeper.name)) notes.push("Scalono z kontaktem: " + d.name);
  });

  out.persons = persons;
  out.tags = tags;
  out.notes = notes.join("\n\n");
  return out;
}
