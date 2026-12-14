// Wyciąganie danych ze stopki maila (telefon, NIP, adres, www, firma/stanowisko).
// Czysta logika tekstowa — pobieranie maili robi SenderSignature.jsx.

// HTML maila → tekst z zachowaniem linii (br / akapity / komórki tabel = nowa linia).
export function mailHtmlToText(html) {
  if (!html) return "";
  try {
    var doc = new DOMParser().parseFromString(String(html), "text/html");
    doc.querySelectorAll("style,script,head,title").forEach(function(n) { n.remove(); });
    doc.querySelectorAll("br").forEach(function(n) { n.replaceWith("\n"); });
    doc.querySelectorAll("p,div,tr,li,h1,h2,h3,h4,table").forEach(function(n) { n.append("\n"); });
    doc.querySelectorAll("td,th").forEach(function(n) { n.append(" "); });
    return (doc.body.textContent || "").replace(/ /g, " ");
  } catch (e) { return ""; }
}

var GREETING = /^(z\s+powa[żz]aniem|z\s+wyrazami\s+szacunku|pozdrawiam|pozdrowienia|serdecznie|serdeczne\s+pozdrowienia|z\s+uszanowaniem|do\s+us[łl]ug|dzi[ęe]kuj[ęe]|best\s+regards|kind\s+regards|regards|sincerely|cheers|thanks|thank\s+you)\b[\s,.!:-]*$/i;
var REPLY_MARK = /^(od|from)\s*:|^-{2,}\s*(original message|oryginalna wiadomo|wiadomo[śs][ćc] oryginalna)|^w\s+dniu\s.+(napisa|wrote)|^on\s.+wrote:?$|^>/i;
var DISCLAIMER = /(wiadomo[śs][ćc]\s+(ta\s+)?(jest|zawiera)|informacje\s+zawarte|poufn|confidential|this\s+(e-?mail|message)|disclaimer|pomy[śs]l\s+o\s+[śs]rodowisku|please\s+consider|wys[łl]ano\s+z\s+(mojego|aplikacji)|sent\s+from\s+my|get\s+outlook|pobierz\s+aplikacj|unsubscribe|wypisz)/i;
var LEGAL = /(\bsp\.?\s*z\s*o\.?\s*o\b|\bs\.?a\.?(?=\s|,|$)|\bsp\.?\s*j\b|\bsp\.?\s*k\b|\bs\.c\.|\bstudio\b|\bdesign\b|\batelier\b|\bpracownia\b|\bgroup\b|\bgmbh\b|\bltd\b|\bllc\b)/i;

var PHONE_RE = /(?:\+|00)?\s?\(?\d{2}\)?[\s.-]?\d{3}[\s.-]?\d{3}[\s.-]?\d{3}|(?:\+|00)\d{1,3}[\s.-]?\d{3}[\s.-]?\d{3}[\s.-]?\d{3}|\b\d{3}[\s.-]\d{3}[\s.-]\d{3}\b|\b\d{9}\b/g;
var NIP_RE = /\bNIP\b[\s:.-]*([A-Z]{0,2}\s?[\d][\d\s-]{8,13})/i;
var POSTAL_RE = /\b(\d{2})-(\d{3})\s+([A-ZĄĆĘŁŃÓŚŹŻ][\p{L}.\- ]{1,40})/u;
var WWW_RE = /(?:https?:\/\/|www\.)[^\s<>"')]+/gi;
var MAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function cleanLine(l) { return String(l || "").replace(/[​-‍﻿]/g, "").replace(/\s+/g, " ").trim(); }
function digitsOnly(t) { return String(t || "").replace(/\D/g, ""); }

// Wycina z całej wiadomości samą stopkę nadawcy: linie po ostatnim pozdrowieniu
// (albo ostatnie linie, jeśli wyglądają na dane kontaktowe), bez cytowanej korespondencji i klauzul.
export function findSignatureLines(text) {
  var all = String(text || "").split(/\r?\n/).map(cleanLine);
  // 1) odcinamy cytowaną część (odpowiedź na wcześniejszego maila)
  var cut = all.length;
  for (var i = 0; i < all.length; i++) {
    if (REPLY_MARK.test(all[i])) { cut = i; break; }
  }
  var lines = all.slice(0, cut);
  while (lines.length && !lines[lines.length - 1]) lines.pop();

  // 2) ostatnie pozdrowienie w ostatnich 30 liniach
  var start = -1;
  for (var j = lines.length - 1; j >= Math.max(0, lines.length - 30); j--) {
    if (GREETING.test(lines[j])) { start = j + 1; break; }
  }
  var sig;
  if (start >= 0) sig = lines.slice(start);
  else {
    // bez pozdrowienia: ostatni blok linii (po pustej linii), jeśli ma dane kontaktowe
    var k = lines.length - 1;
    while (k >= 0 && lines[k]) k--;
    sig = lines.slice(k + 1);
    if (!/(@|\+?\d[\d\s-]{7,}|www\.|https?:|NIP)/i.test(sig.join(" "))) return [];
  }
  // 3) klauzule poufności i podpisy z aplikacji — wszystko od nich w dół odpada
  var out = [];
  for (var n = 0; n < sig.length; n++) {
    if (DISCLAIMER.test(sig[n]) || sig[n].length > 160) break;
    out.push(sig[n]);
  }
  out = out.filter(Boolean).slice(0, 14);
  return out;
}

// Zwraca {lines, name, info[], phones[], emails[], www[], nip, street, postal, city, company} lub null.
export function extractSignature(text, ownEmail) {
  var lines = findSignatureLines(text);
  if (!lines.length) return null;
  var own = String(ownEmail || "").toLowerCase();
  var phones = [], emails = [], www = [], nip = "", street = "", postal = "", city = "";
  var info = [];

  lines.forEach(function(l, idx) {
    var rest = l;
    var nm = rest.match(NIP_RE);
    if (nm) {
      var d = digitsOnly(nm[1]);
      if (d.length === 10 && !nip) nip = d;
      rest = rest.replace(NIP_RE, " ");
    }
    (rest.match(MAIL_RE) || []).forEach(function(e) {
      e = e.toLowerCase();
      if (e !== own && emails.indexOf(e) === -1) emails.push(e);
    });
    rest = rest.replace(MAIL_RE, " ");
    (rest.match(WWW_RE) || []).forEach(function(w) {
      w = w.replace(/[.,;]+$/, "");
      if (www.indexOf(w) === -1) www.push(w);
    });
    rest = rest.replace(WWW_RE, " ");
    var pm = rest.match(PHONE_RE);
    (pm || []).forEach(function(ph) {
      var dg = digitsOnly(ph);
      if (dg.length >= 9 && dg.length <= 13) {
        var norm = ph.replace(/\s+/g, " ").trim();
        if (!phones.some(function(x) { return digitsOnly(x).slice(-9) === dg.slice(-9); })) phones.push(norm);
      }
    });
    var cleaned = rest.replace(PHONE_RE, " ").replace(/\b(tel|telefon|mob|mobile|kom|komórka|phone|fax|e-?mail|mail|www|www:|nip|regon|krs|adres|address)\b\.?:?/gi, " ").replace(/[|•·]+/g, " ").replace(/\s+/g, " ").trim();
    var pc = l.match(POSTAL_RE);
    if (pc && !postal) {
      postal = pc[1] + "-" + pc[2];
      city = pc[3].trim().replace(/[.,]+$/, "");
      // ulica w tej samej linii ("ul. Złota 5, 00-120 Warszawa") albo w poprzedniej
      var before = l.slice(0, l.indexOf(pc[0])).replace(/[,\s]+$/, "").replace(/^(adres|address)[:\s]*/i, "").trim();
      if (before && /\d/.test(before)) street = before;
      else if (idx > 0 && /\d/.test(lines[idx - 1]) && lines[idx - 1].indexOf("@") === -1 && lines[idx - 1].length < 70) {
        street = lines[idx - 1].replace(/^(adres|address)[:\s]*/i, "").trim();
        info = info.filter(function(x) { return x !== lines[idx - 1]; });
      }
      return;
    }
    if (cleaned && cleaned.length >= 2 && !/^[\W\d]+$/.test(cleaned)) info.push(cleaned);
  });

  var company = "";
  for (var i = 0; i < info.length; i++) { if (LEGAL.test(info[i])) { company = info[i]; break; } }
  // pierwsza linia stopki bywa imieniem i nazwiskiem (2–4 słowa, bez cyfr)
  var name = "";
  if (info[0] && /^[\p{L}.'-]+(\s[\p{L}.'-]+){1,3}$/u.test(info[0]) && !LEGAL.test(info[0]) && info[0].length < 45) name = info[0];
  var role = info.filter(function(x) { return x !== name && x !== company; }).slice(0, 3);

  if (!phones.length && !emails.length && !www.length && !nip && !postal && !company && !role.length && !name) return null;
  return { lines: lines, name: name, company: company, role: role, phones: phones, emails: emails, www: www, nip: nip, street: street, postal: postal, city: city };
}

// Pola kontaktu, które można uzupełnić ze stopki (tylko te, które w kontakcie są puste).
export function signatureToContactPatch(sig, contact) {
  var c = contact || {};
  var patch = {};
  if (!sig) return patch;
  if (!String(c.phone || "").trim() && sig.phones[0]) patch.phone = sig.phones[0];
  if (!String(c.nip || "").trim() && sig.nip) patch.nip = sig.nip;
  if (!String(c.street || "").trim() && !String(c.postal || "").trim() && !String(c.city || "").trim() && sig.postal) {
    patch.street = sig.street; patch.postal = sig.postal; patch.city = sig.city;
  }
  return patch;
}
