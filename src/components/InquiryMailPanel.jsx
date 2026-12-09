// src/components/InquiryMailPanel.jsx
// Panel "Zapytanie klienta" w oknie Mail do klienta (Podsumowanie → Wyślij mailem).
// Pozwala wczytać mail od klienta (zapisany na karcie, z poczty albo wklejony — także
// PRZEKAZANY przez polecającego, z automatycznie wyciętym nagłówkiem forwardu)
// i dokleić go jako cytat pod odpowiedzią. Wklejone zapytanie można zapisać na karcie klienta.
import React from 'react';
import { Btn, S } from './ui.jsx';
import { stripForwardHeader, inquiryQuoteHtml } from '../lib/inquiryMail.js';

var ce = React.createElement;
var useState = React.useState;

var SOURCE_LABEL = { forward: "przekazany mail", paste: "wklejony mail", inbox: "mail z poczty" };

function metaLine(inq) {
  var who = inq.from ? inq.from + (inq.fromEmail && inq.fromEmail !== inq.from ? " <" + inq.fromEmail + ">" : "") : (inq.fromEmail || "");
  return [who, inq.date, inq.subject ? "„" + inq.subject + "”" : ""].filter(Boolean).join(" · ");
}

// Edytor zapytania: wklejenie maila (z automatycznym wycięciem nagłówka forwardu), poprawki ręczne,
// pola Od/Data. p.initial (zapytanie do edycji lub null), p.onApply(inq, saveOnCard), p.onCancel(),
// p.applyLabel, p.saveCheckbox (pokaż "Zapisz na karcie klienta").
export function InquiryEditor(p) {
  var ini = p.initial || null;
  var sRaw = useState(""), raw = sRaw[0], setRaw = sRaw[1];
  var sMeta = useState({ from: ini ? ini.from || "" : "", fromEmail: ini ? ini.fromEmail || "" : "", date: ini ? ini.date || "" : "", subject: ini ? ini.subject || "" : "", removed: 0, source: (ini && ini.source) || "paste" }), meta = sMeta[0], setMeta = sMeta[1];
  var sText = useState(ini ? ini.text || "" : ""), text = sText[0], setText = sText[1];
  var sErr = useState(null), err = sErr[0], setErr = sErr[1];
  var sSave = useState(true), saveOnCard = sSave[0], setSaveOnCard = sSave[1];

  function onRaw(v) {
    setRaw(v);
    var r = stripForwardHeader(v);
    setText(r.text);
    setMeta({ from: r.from, fromEmail: r.fromEmail, date: r.date, subject: r.subject, removed: r.removed, source: r.removed > 0 ? "forward" : "paste" });
  }
  function setMetaField(k, v) { setMeta(function (m) { var n = Object.assign({}, m); n[k] = v; return n; }); }
  function dropFirstLine() {
    var rest = text.split("\n"); rest.shift();
    while (rest.length && !rest[0].trim()) rest.shift();
    setText(rest.join("\n"));
    setMeta(function (m) { return Object.assign({}, m, { removed: (m.removed || 0) + 1, source: "forward" }); });
  }
  function apply() {
    if (!text.trim()) { setErr("Treść zapytania jest pusta."); return; }
    p.onApply({ text: text.trim(), from: (meta.from || "").trim(), fromEmail: (meta.fromEmail || "").trim(), date: (meta.date || "").trim(), subject: (meta.subject || "").trim(), source: meta.source || "paste" }, saveOnCard);
  }

  var area = Object.assign({}, S.input, { fontSize: 13, lineHeight: 1.45, resize: "vertical", minHeight: 90 });
  var small = Object.assign({}, S.input, S.inputSm);

  return ce("div", { style: Object.assign({}, S.card, { marginTop: 10, marginBottom: 0 }) },
    raw !== "" || !text ? ce("div", { style: { marginBottom: 10 } },
      ce("div", { style: S.label }, "Wklej cały mail"),
      ce("textarea", { value: raw, onChange: function (ev) { onRaw(ev.target.value); }, rows: 6, style: area, autoFocus: true,
        placeholder: "Wklej mail od klienta albo przekazany przez polecającego — linijki typu „Piotr napisał(a):”, Od:/Do:/Temat:, Forwarded message zostaną wycięte automatycznie." })
    ) : null,
    ce("div", { style: { marginBottom: 10 } },
      ce("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6, flexWrap: "wrap" } },
        ce("div", { style: Object.assign({}, S.label, { marginBottom: 0 }) }, "Treść zapytania"),
        ce("div", { style: { display: "flex", alignItems: "center", gap: 8 } },
          meta.removed > 0 ? ce("span", { style: { fontSize: 11, color: "var(--t2)" } }, "Wycięto " + meta.removed + " " + (meta.removed === 1 ? "linijkę" : meta.removed < 5 ? "linijki" : "linijek") + " nagłówka") : null,
          ce(Btn, { size: "sm", variant: "ghost", onClick: dropFirstLine, disabled: !text.trim(), title: "Usuń pierwszą linijkę treści, jeśli nagłówek nie został rozpoznany" }, "Usuń 1. linijkę"))),
      ce("textarea", { value: text, onChange: function (ev) { setText(ev.target.value); }, rows: 8, style: area,
        placeholder: "Tu pojawi się treść maila klienta po wycięciu nagłówka." })),
    ce("div", { style: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 10 } },
      ce("div", null, ce("div", { style: S.label }, "Od (podpis cytatu)"),
        ce("input", { type: "text", value: meta.from, onChange: function (ev) { setMetaField("from", ev.target.value); }, style: small, placeholder: "np. imię i nazwisko klienta" })),
      ce("div", null, ce("div", { style: S.label }, "Data maila"),
        ce("input", { type: "text", value: meta.date, onChange: function (ev) { setMetaField("date", ev.target.value); }, style: small, placeholder: "np. 4 gru 2026, 10:12" }))
    ),
    p.saveCheckbox ? ce("label", { style: { display: "flex", gap: 8, alignItems: "center", cursor: "pointer", fontSize: 13, color: "var(--t1)", marginBottom: 12 } },
      ce("input", { type: "checkbox", checked: saveOnCard, onChange: function (ev) { setSaveOnCard(ev.target.checked); } }),
      "Zapisz jako zapytanie tego klienta (na karcie klienta)") : null,
    err ? ce("div", { style: { marginBottom: 10, padding: "8px 12px", background: "var(--red-l)", color: "var(--red)", borderRadius: 10, fontSize: 12 } }, err) : null,
    ce("div", { style: { display: "flex", gap: 8, justifyContent: "flex-end" } },
      ce(Btn, { size: "sm", variant: "ghost", onClick: p.onCancel }, "Anuluj"),
      ce(Btn, { size: "sm", variant: "primary", disabled: !text.trim(), onClick: apply }, p.applyLabel || "Zapisz"))
  );
}

// Sekcja "Zapytanie klienta" na karcie klienta: podgląd zapisanego maila + dodanie / edycja / usunięcie.
// p.inquiry (clients.inquiry_mail lub null), p.onSave(inq|null) → Promise.
export function InquiryCard(p) {
  var inq = (p.inquiry && p.inquiry.text) ? p.inquiry : null;
  var sOpen = useState(false), open = sOpen[0], setOpen = sOpen[1];
  var sEdit = useState(false), editing = sEdit[0], setEditing = sEdit[1];
  var sBusy = useState(false), busy = sBusy[0], setBusy = sBusy[1];

  function save(v) {
    setBusy(true);
    return Promise.resolve(p.onSave(v)).then(function () { setBusy(false); }, function () { setBusy(false); });
  }
  function remove() {
    if (!window.confirm("Usunąć zapisane zapytanie klienta?")) return;
    setOpen(false);
    save(null);
  }

  var wrap = { marginTop: 14, borderTop: "1px solid var(--bd3)", paddingTop: 12 };
  if (editing) {
    return ce("div", { style: wrap },
      ce("div", { style: S.label }, "Zapytanie klienta"),
      ce(InquiryEditor, { initial: inq, applyLabel: "Zapisz zapytanie",
        onCancel: function () { setEditing(false); },
        onApply: function (v) { save(v).then(function () { setEditing(false); setOpen(true); }); } }));
  }
  if (!inq) {
    return ce("div", { style: wrap },
      ce("div", { style: S.label }, "Zapytanie klienta"),
      ce("div", { style: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" } },
        ce(Btn, { size: "sm", variant: "secondary", icon: "📋", onClick: function () { setEditing(true); } }, "Dodaj zapytanie (wklej mail)"),
        ce("span", { style: { fontSize: 12, color: "var(--t3)" } }, "Mail od klienta — także przekazany przez polecającego.")));
  }
  return ce("div", { style: wrap },
    ce("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 } },
      ce("div", { style: Object.assign({}, S.label, { marginBottom: 0 }) }, "Zapytanie klienta"),
      ce("div", { style: { display: "flex", gap: 4 } },
        ce(Btn, { size: "sm", variant: "ghost", onClick: function () { setOpen(!open); } }, open ? "Zwiń" : "Pokaż"),
        ce(Btn, { size: "sm", variant: "ghost", onClick: function () { setEditing(true); } }, "Edytuj"),
        ce(Btn, { size: "sm", variant: "ghost", disabled: busy, onClick: remove }, "Usuń"))),
    ce("div", { style: { fontSize: 12, color: "var(--t2)", marginTop: 4 } },
      [metaLine(inq), SOURCE_LABEL[inq.source]].filter(Boolean).join(" · ")),
    open
      ? ce("div", { style: { marginTop: 8, padding: "10px 14px", background: "var(--bg2)", border: "1px solid var(--bd3)", borderRadius: 12,
          fontSize: 13, lineHeight: 1.5, color: "var(--t1)", whiteSpace: "pre-wrap", maxHeight: 260, overflowY: "auto" } }, inq.text)
      : ce("div", { onClick: function () { setOpen(true); }, style: { marginTop: 6, fontSize: 13, color: "var(--t3)", cursor: "pointer",
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, inq.text.replace(/\s+/g, " "))
  );
}

export function InquiryMailPanel(p) {
  // p.client, p.quote (aktualnie doklejone zapytanie lub null), p.onQuote(inq|null),
  // p.onSave(inq|null) → Promise (zapis na karcie klienta), p.loadInbox() → Promise<inq> | null gdy brak wątku
  var saved = (p.client && p.client.inquiry_mail && p.client.inquiry_mail.text) ? p.client.inquiry_mail : null;
  var sEdit = useState(null), editing = sEdit[0], setEditing = sEdit[1];   // null = zamknięty, {initial} = edytor
  var sBusy = useState(false), busy = sBusy[0], setBusy = sBusy[1];
  var sErr = useState(null), err = sErr[0], setErr = sErr[1];

  function fromInbox() {
    setBusy(true); setErr(null);
    p.loadInbox().then(function (inq) {
      setBusy(false);
      if (!inq || !inq.text) { setErr("Nie znaleziono treści maila od klienta."); return; }
      setEditing({ initial: Object.assign({}, inq, { source: "inbox" }) });
    }).catch(function (e) { setBusy(false); setErr((e && e.message) || "Nie udało się pobrać maila z poczty."); });
  }
  function removeSaved() {
    if (!window.confirm("Usunąć zapisane zapytanie z karty klienta?")) return;
    if (p.onSave) p.onSave(null);
  }
  var quotePreview = p.quote ? inquiryQuoteHtml(p.quote) : "";

  return ce("div", { style: { marginBottom: 12 } },
    ce("div", { style: S.label }, "Zapytanie klienta (cytat pod odpowiedzią)"),
    ce("div", { style: { display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" } },
      saved && !editing ? ce(Btn, { size: "sm", variant: "outline", icon: "📥", onClick: function () { p.onQuote(saved); },
        title: "Zapisane na karcie klienta: " + metaLine(saved) }, "Wczytaj zapisane zapytanie") : null,
      p.loadInbox && !editing ? ce(Btn, { size: "sm", variant: "secondary", icon: "✉️", disabled: busy, onClick: fromInbox }, busy ? "Pobieram…" : "Z poczty — ostatni mail klienta") : null,
      !editing ? ce(Btn, { size: "sm", variant: "secondary", icon: "📋", onClick: function () { setEditing({ initial: null }); } }, "Wklej mail (także przekazany)") : null,
      saved && !editing ? ce("span", { style: { fontSize: 11, color: "var(--t3)" } },
        "Na karcie: " + (SOURCE_LABEL[saved.source] || "zapytanie") + (saved.date ? " · " + saved.date : "")) : null
    ),
    err ? ce("div", { style: { marginTop: 8, padding: "8px 12px", background: "var(--red-l)", color: "var(--red)", borderRadius: 10, fontSize: 12 } }, err) : null,

    editing ? ce(InquiryEditor, { initial: editing.initial, applyLabel: "Użyj w mailu", saveCheckbox: !!p.onSave,
      onCancel: function () { setEditing(null); setErr(null); },
      onApply: function (inq, saveOnCard) {
        p.onQuote(inq);
        if (saveOnCard && p.onSave) p.onSave(inq);
        setEditing(null);
      } }) : null,

    !editing && p.quote ? ce("div", { style: Object.assign({}, S.card, { marginTop: 10, marginBottom: 0, padding: "10px 14px" }) },
      ce("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6 } },
        ce("div", { style: { fontSize: 12, fontWeight: 700, color: "var(--t1)" } }, "Zacytowane w mailu"),
        ce("div", { style: { display: "flex", gap: 4 } },
          ce(Btn, { size: "sm", variant: "ghost", onClick: function () { setEditing({ initial: p.quote }); } }, "Edytuj"),
          saved ? ce(Btn, { size: "sm", variant: "ghost", onClick: removeSaved }, "Usuń z karty") : null,
          ce(Btn, { size: "sm", variant: "ghost", onClick: function () { p.onQuote(null); } }, "Odłącz od maila"))),
      ce("div", { style: { maxHeight: 150, overflowY: "auto", fontSize: 13 }, dangerouslySetInnerHTML: { __html: quotePreview } })
    ) : null
  );
}
