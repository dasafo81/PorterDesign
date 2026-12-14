// Wykrywanie wybrakowanych kontaktów i podpowiedź uzupełnienia z ich wycen (clients.contact_id).
// Kontakt powstaje w chwili założenia wyceny (np. z samym imieniem „Agata”), a późniejsze
// zmiany w wycenie (nazwisko, telefon, e-mail, adres) nie wracały do kontaktu — stąd braki.
// Czysta logika; zapis robi ScreenContacts przez sbApi.updateContact.
import { isClientType } from './contactTypes.js';

function fold(t) {
  return String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l").replace(/\s+/g, " ").trim();
}
function blank(v) { return !String(v == null ? "" : v).trim(); }
function words(n) { return String(n || "").trim().split(/\s+/).filter(Boolean); }

var FIELD_LABEL = { phone: "telefon", email: "e-mail", street: "adres", postal: "kod pocztowy", city: "miasto" };

// Imię z samego imienia → „Imię Nazwisko” z nazwy powiązanej wyceny. Bierzemy tylko dwa pierwsze słowa
// (reszta nazwy wyceny to zwykle etykieta: „jadalnia”, „Parter”, „Piętro”).
function completeName(contact, quotes) {
  var w = words(contact.name);
  if (w.length !== 1) return null;
  var first = fold(w[0]);
  for (var i = 0; i < quotes.length; i++) {
    var qw = words(quotes[i].name);
    if (qw.length >= 2 && fold(qw[0]) === first && /^[\p{Lu}][\p{L}'-]{1,}$/u.test(qw[1])) return qw[0] + " " + qw[1];
  }
  return null;
}

// clients: [{id,name,addr,postal,city,phone,email,contact_id,updated_at}]
// Zwraca { proposals: [{contact, patch, changes[]}], incomplete: [contact] }
export function auditContacts(contacts, clients) {
  var byContact = {};
  (clients || []).forEach(function(q) { if (q.contact_id) (byContact[q.contact_id] = byContact[q.contact_id] || []).push(q); });
  Object.keys(byContact).forEach(function(k) {
    byContact[k].sort(function(a, b) { return String(b.updated_at || "").localeCompare(String(a.updated_at || "")); });
  });

  var proposals = [], incomplete = [];
  (contacts || []).forEach(function(c) {
    var quotes = byContact[c.id] || [];
    var patch = {}, changes = [];

    var full = completeName(c, quotes);
    if (full) {
      patch.name = full;
      if ((c.kind || "firma") === "firma") patch.kind = "osoba";
      changes.push("nazwa: " + c.name + " → " + full);
    }
    // Pola kontaktowe: z najnowszej wyceny, w której pole jest wypełnione; nigdy nie nadpisujemy wypełnionego
    [["phone", "phone"], ["email", "email"], ["street", "addr"], ["postal", "postal"], ["city", "city"]].forEach(function(pair) {
      if (!blank(c[pair[0]])) return;
      for (var i = 0; i < quotes.length; i++) {
        var v = String(quotes[i][pair[1]] || "").trim();
        if (v) { patch[pair[0]] = v; changes.push(FIELD_LABEL[pair[0]] + ": " + v); break; }
      }
    });
    if (changes.length) proposals.push({ contact: c, patch: patch, changes: changes });

    // Nadal wybrakowane po uzupełnieniu: samo imię albo klient bez żadnego kontaktu (mail/telefon)
    var after = Object.assign({}, c, patch);
    var single = words(after.name).length === 1 && (after.kind === "osoba" || isClientType(after.role));
    var noReach = isClientType(after.role) && blank(after.email) && blank(after.phone);
    if (single || noReach) incomplete.push({ contact: c, why: single ? "tylko imię w nazwie" : "brak e-maila i telefonu" });
  });
  return { proposals: proposals, incomplete: incomplete };
}
