import React, { useState, useEffect } from 'react';
import { mailGetToken, mailGetActiveAccount, mailFetch } from '../lib/mailClient.js';
import { extractSignature, mailHtmlToText, signatureToContactPatch } from '../lib/signature.js';
import { S, Btn } from './ui.jsx';
const ce = React.createElement;

// Blok „Dane ze stopki” w karcie kontaktu. Szuka w skrzynce (Outlook / Gmail / własna —
// przez mailFetch) najnowszych maili ODEBRANYCH od danego adresu i czyta stopkę z pierwszego,
// w którym coś znajdzie. Nic nie jest kopiowane do bazy, dopóki użytkownik nie kliknie
// „Uzupełnij kontakt”.

var cache = {};   // email -> Promise<{sig, date, subject}|null> (jedno pobranie na adres)
var MAX_BODIES = 4;

function addrOf(r) { return String((r && r.emailAddress && r.emailAddress.address) || "").toLowerCase(); }

function fetchSignature(email) {
  var e = String(email || "").trim().toLowerCase();
  if (!e) return Promise.resolve(null);
  if (cache[e]) return cache[e];
  var token, own = "";
  cache[e] = mailGetToken().then(function(tok) {
    token = tok;
    return mailGetActiveAccount().catch(function() { return null; });
  }).then(function(acc) {
    own = String((acc && (acc.email || acc.username)) || "").toLowerCase();
    var url = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages"
      + "?$search=" + encodeURIComponent('"' + e + '"')
      + "&$top=25&$select=" + encodeURIComponent("subject,from,receivedDateTime");
    return mailFetch(url, { headers: { "Authorization": "Bearer " + token } });
  }).then(function(r) {
    if (!r.ok) throw new Error("mail " + r.status);
    return r.json();
  }).then(function(data) {
    var msgs = (data.value || []).filter(function(m) { return addrOf(m.from) === e; })
      .sort(function(a, b) { return String(b.receivedDateTime).localeCompare(String(a.receivedDateTime)); })
      .slice(0, MAX_BODIES);
    // Kolejno, od najnowszego, aż któryś mail ma stopkę z danymi
    var i = 0;
    function next() {
      if (i >= msgs.length) return Promise.resolve(null);
      var m = msgs[i++];
      return mailFetch("https://graph.microsoft.com/v1.0/me/messages/" + m.id + "?$select=body", { headers: { "Authorization": "Bearer " + token } })
        .then(function(r) { return r.ok ? r.json() : null; })
        .then(function(d) {
          var b = d && d.body;
          var txt = b ? (/html/i.test(b.contentType) ? mailHtmlToText(b.content) : String(b.content || "")) : "";
          var sig = extractSignature(txt, own);
          if (sig) return { sig: sig, date: m.receivedDateTime, subject: m.subject || "" };
          return next();
        })
        .catch(function() { return next(); });
    }
    return next();
  }).catch(function() { return null; });
  return cache[e];
}

function fmtDate(iso) {
  try { return new Date(iso).toLocaleDateString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric" }); } catch (e) { return ""; }
}

function row(label, val) {
  return val ? ce("div", { style: { display: "flex", gap: 8, fontSize: 13, marginBottom: 4 } },
    ce("span", { style: { color: "var(--t2)", minWidth: 90, flexShrink: 0 } }, label),
    ce("span", { style: { color: "var(--t1)", overflowWrap: "anywhere" } }, val)) : null;
}

// props: email (adres, od którego szukamy), contact (istniejący kontakt albo null),
//        onLoaded(sig) — gdy znaleziono stopkę, onApply(patch) — zapis pól do kontaktu
export default function SenderSignature(p) {
  var s;
  s = useState(undefined);  var res = s[0], setRes = s[1];      // undefined = szukam, null = brak
  s = useState(false);      var showRaw = s[0], setShowRaw = s[1];
  s = useState(false);      var busy = s[0], setBusy = s[1];
  s = useState(null);       var err = s[0], setErr = s[1];

  useEffect(function() {
    var alive = true;
    setRes(undefined);
    fetchSignature(p.email).then(function(r) {
      if (!alive) return;
      setRes(r);
      if (r && p.onLoaded) p.onLoaded(r.sig);
    });
    return function() { alive = false; };
    // eslint-disable-next-line
  }, [p.email]);

  var box = { background: "var(--bg2)", border: "1px solid var(--bd3)", borderRadius: 14, padding: "12px 14px", marginBottom: 14 };

  if (res === undefined) return ce("div", { style: Object.assign({}, box, { fontSize: 12, color: "var(--t2)" }) }, "Szukam stopki w mailach od tej osoby…");
  if (res === null) return ce("div", { style: Object.assign({}, box, { fontSize: 12, color: "var(--t2)" }) }, "Nie znaleziono stopki z danymi w mailach od tej osoby.");

  var sig = res.sig;
  var patch = p.contact ? signatureToContactPatch(sig, p.contact) : {};
  var canApply = !!p.onApply && Object.keys(patch).length > 0;
  var addr = [sig.street, [sig.postal, sig.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");

  function apply() {
    setBusy(true); setErr(null);
    Promise.resolve(p.onApply(patch)).catch(function(e) { setErr((e && e.message) || "Nie udało się zapisać"); }).finally(function() { setBusy(false); });
  }

  return ce("div", { style: box },
    ce("div", { style: Object.assign({}, S.label, { marginBottom: 8 }) }, "Dane ze stopki maila" + (p.who ? " \u2014 " + p.who : "")),
    row("Osoba", sig.name),
    row("Firma", sig.company),
    row("Stanowisko", sig.role && sig.role.length ? sig.role.join(" · ") : ""),
    row("Telefon", sig.phones.join(", ")),
    row("Inny e-mail", sig.emails.join(", ")),
    row("Strona www", sig.www.join(", ")),
    row("NIP", sig.nip),
    row("Adres", addr),
    ce("div", { style: { fontSize: 11, color: "var(--t3)", marginTop: 6 } },
      "Z maila z " + fmtDate(res.date) + (res.subject ? " „" + res.subject + "”" : "")),
    ce("div", { style: { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 10 } },
      ce(Btn, { variant: "ghost", size: "sm", onClick: function() { setShowRaw(!showRaw); } }, showRaw ? "Ukryj oryginał" : "Pokaż stopkę w całości"),
      canApply ? ce(Btn, { variant: "outline", size: "sm", disabled: busy, onClick: apply }, busy ? "Zapisuję…" : "Uzupełnij kontakt danymi ze stopki") : null),
    canApply ? ce("div", { style: { fontSize: 11, color: "var(--t3)", marginTop: 6 } },
      "Uzupełni tylko puste pola: " + Object.keys(patch).map(function(k) { return ({ phone: "telefon", nip: "NIP", street: "adres", postal: "adres", city: "adres" })[k]; })
        .filter(function(v, i, a) { return a.indexOf(v) === i; }).join(", ") + ".") : null,
    err ? ce("div", { style: { fontSize: 12, color: "var(--red)", marginTop: 6 } }, err) : null,
    showRaw ? ce("pre", { style: { margin: "10px 0 0", padding: "10px 12px", background: "var(--bg)", borderRadius: 10, fontSize: 12,
        color: "var(--t2)", whiteSpace: "pre-wrap", wordBreak: "break-word", fontFamily: "inherit", maxHeight: 180, overflowY: "auto" } },
      sig.lines.join("\n")) : null
  );
}
