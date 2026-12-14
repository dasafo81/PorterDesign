import React, { useState } from 'react';
import { sbApi } from '../lib/supabase.js';
import { S, Btn, Pill } from './ui.jsx';
import SenderSignature from './SenderSignature.jsx';
import { signatureToContactPatch } from '../lib/signature.js';
import { CONTACT_KINDS, CONTACT_TYPES, typeInfo, contactPersons, personRoleLabel } from '../lib/contactTypes.js';
const ce = React.createElement;

// Karta nadawcy/adresata (jak w Outlooku po kliknięciu w inicjały): dane osoby
// i przycisk „Dodaj do kontaktów”. Gdy adres jest już w bazie Kontakty — pokazuje
// kontakt zamiast formularza.

function initialsOf(name) {
  var pts = String(name || "").trim().split(/\s+/);
  if (!pts[0]) return "?";
  if (pts.length >= 2) return (pts[0][0] + pts[pts.length - 1][0]).toUpperCase();
  return pts[0][0].toUpperCase();
}

// Szuka kontaktu po adresie e-mail — na głównym polu kontaktu albo w osobach kontaktowych.
export function findContactByEmail(contacts, email) {
  var e = String(email || "").trim().toLowerCase();
  if (!e) return null;
  var list = contacts || [];
  for (var i = 0; i < list.length; i++) {
    var c = list[i];
    if (String(c.email || "").trim().toLowerCase() === e) return { contact: c, person: null };
    var ps = contactPersons(c);
    for (var j = 0; j < ps.length; j++) {
      if (String(ps[j].email || "").trim().toLowerCase() === e) return { contact: c, person: ps[j] };
    }
  }
  return null;
}

// Gdy nadawca nie ma nazwy (name == adres), proponujemy "Jan Kowalski" z "jan.kowalski@…".
function guessName(name, email) {
  var n = String(name || "").trim();
  if (n && n.toLowerCase() !== String(email || "").toLowerCase()) return n;
  var local = String(email || "").split("@")[0].replace(/[._-]+/g, " ").trim();
  return local.replace(/\b\w/g, function(ch) { return ch.toUpperCase(); });
}

export default function ModalSender(p) {
  var email = String(p.email || "").trim();
  var s;
  s = useState(guessName(p.name, email));      var name = s[0], setName = s[1];
  s = useState("osoba");                        var kind = s[0], setKind = s[1];
  s = useState("klient");                       var role = s[0], setRole = s[1];
  s = useState(false);                          var busy = s[0], setBusy = s[1];
  s = useState(null);                           var err = s[0], setErr = s[1];
  s = useState(null);                           var added = s[0], setAdded = s[1];
  s = useState(null);                           var override = s[0], setOverride = s[1];   // kontakt po uzupełnieniu ze stopki
  s = useState(null);                           var sig = s[0], setSig = s[1];
  var guessed = guessName(p.name, email);

  var found = findContactByEmail(p.contacts, email);
  var contact = override || added || (found && found.contact);
  var person = found && found.person;

  function add() {
    if (!name.trim()) { setErr("Podaj imię i nazwisko lub nazwę firmy"); return; }
    setBusy(true); setErr(null);
    var payload = Object.assign({ kind: kind, role: role, name: name.trim(), email: email }, signatureToContactPatch(sig, {}));
    sbApi.addContact(payload)
      .then(function(rows) {
        var row = (Array.isArray(rows) ? rows[0] : rows) || payload;
        setAdded(row);
        setBusy(false);
        if (p.onAdded) p.onAdded(row);
      })
      .catch(function(e) { setErr((e && e.message) || "Nie udało się dodać kontaktu"); setBusy(false); });
  }

  function pills(val, setter, opts) {
    return ce("div", { style: { display: "flex", gap: 8, flexWrap: "wrap" } },
      opts.map(function(o) {
        return ce(Pill, { key: o.id, small: true, label: o.label, active: val === o.id, onClick: function() { setter(o.id); } });
      }));
  }

  var shownName = contact ? (contact.name || name) : name;
  var t = contact ? typeInfo(contact.role) : null;

  return ce("div", { onClick: p.onClose, style: { position: "fixed", inset: 0, background: "rgba(0,0,0,0.38)", zIndex: 1000,
      display: "flex", alignItems: "center", justifyContent: "center", padding: 16 } },
    ce("div", { onClick: function(e) { e.stopPropagation(); },
      style: { background: "var(--bg)", borderRadius: 18, padding: "22px 22px 20px", width: "100%", maxWidth: 440,
        maxHeight: "92vh", overflowY: "auto", boxShadow: "0 20px 60px rgba(0,0,0,0.20)" } },
      ce("div", { style: { display: "flex", alignItems: "flex-start", gap: 14, marginBottom: 16 } },
        ce("div", { style: { width: 56, height: 56, borderRadius: "50%", background: "#c8a96a", color: "#fff", flexShrink: 0,
            display: "flex", alignItems: "center", justifyContent: "center", fontSize: 21, fontWeight: 700 } }, initialsOf(shownName || email)),
        ce("div", { style: { flex: 1, minWidth: 0 } },
          ce("div", { style: { fontSize: 18, fontWeight: 700, color: "var(--t1)", overflowWrap: "anywhere" } }, shownName || email),
          ce("div", { style: { marginTop: 6 } },
            contact
              ? ce("span", { style: { display: "inline-block", fontSize: 11, fontWeight: 700, padding: "2px 9px", borderRadius: 20, background: t.bg, color: t.color } },
                  "W kontaktach · " + t.label)
              : ce("span", { style: { display: "inline-block", fontSize: 11, fontWeight: 700, padding: "2px 9px", borderRadius: 20, background: "var(--bd3)", color: "var(--t2)" } },
                  "Nie ma w kontaktach"))),
        ce("button", { type: "button", onClick: p.onClose, "aria-label": "Zamknij",
          style: { border: "none", background: "none", cursor: "pointer", fontSize: 22, lineHeight: 1, color: "var(--t2)" } }, "×")),

      ce("div", { style: { marginBottom: 14 } },
        ce("label", { style: S.label }, "E-mail"),
        ce("a", { href: "mailto:" + email, style: { fontSize: 14, color: "var(--violet-dark)", overflowWrap: "anywhere" } }, email)),

      ce(SenderSignature, { email: email, contact: contact || null,
        onLoaded: function(sg) {
          setSig(sg);
          // Brak nazwy w nagłówku maila (zgadliśmy ją z adresu) — podpowiedz imię i nazwisko ze stopki
          if (sg.name) setName(function(cur) { return cur === guessed ? sg.name : cur; });
        },
        onApply: contact ? function(patch) {
          return sbApi.updateContact(contact.id, patch).then(function(rows) {
            var row = (Array.isArray(rows) ? rows[0] : rows) || Object.assign({}, contact, patch);
            setOverride(row);
            if (p.onUpdated) p.onUpdated(row);
          });
        } : null }),

      contact
        ? ce("div", null,
            person ? ce("div", { style: { fontSize: 13, color: "var(--t2)", marginBottom: 10 } },
              "Osoba kontaktowa" + (personRoleLabel(person.role) ? " (" + personRoleLabel(person.role).toLowerCase() + ")" : "") +
              " w: ", ce("strong", { style: { color: "var(--t1)" } }, contact.name)) : null,
            contact.phone ? ce("div", { style: { marginBottom: 10 } },
              ce("label", { style: S.label }, "Telefon"),
              ce("a", { href: "tel:" + contact.phone, style: { fontSize: 14, color: "var(--violet-dark)" } }, contact.phone)) : null,
            added ? ce("div", { style: { fontSize: 13, color: "var(--gr)", fontWeight: 600, marginTop: 4 } }, "✓ Dodano do kontaktów") : null,
            ce("div", { style: { display: "flex", justifyContent: "flex-end", marginTop: 14 } },
              ce(Btn, { variant: "secondary", onClick: p.onClose }, "Zamknij")))
        : ce("div", null,
            ce("div", { style: { marginBottom: 12 } },
              ce("label", { style: S.label }, kind === "osoba" ? "Imię i nazwisko" : "Nazwa firmy"),
              ce("input", { type: "text", value: name, onChange: function(e) { setName(e.target.value); },
                style: Object.assign({}, S.input, S.inputSm), autoFocus: true })),
            ce("div", { style: { marginBottom: 12 } }, ce("label", { style: S.label }, "Rodzaj"), pills(kind, setKind, CONTACT_KINDS)),
            ce("div", { style: { marginBottom: 14 } }, ce("label", { style: S.label }, "Typ kontaktu"), pills(role, setRole, CONTACT_TYPES)),
            sig && Object.keys(signatureToContactPatch(sig, {})).length
              ? ce("div", { style: { fontSize: 12, color: "var(--t2)", marginBottom: 12 } }, "Telefon, NIP i adres ze stopki zostaną dodane do kontaktu.") : null,
            err ? ce("div", { style: { background: "var(--red-l)", border: "1px solid var(--red-border)", borderRadius: 11,
                padding: "10px 12px", fontSize: 12, color: "var(--red)", marginBottom: 12 } }, err) : null,
            ce("div", { style: { display: "flex", justifyContent: "flex-end", gap: 8 } },
              ce(Btn, { variant: "ghost", onClick: p.onClose }, "Anuluj"),
              ce(Btn, { variant: "primary", icon: "👤", disabled: busy, onClick: add }, busy ? "Dodawanie…" : "Dodaj do kontaktów"))))
  );
}
