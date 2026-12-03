// ─────────────────────────────────────────────────────────────────────────────
// Porter Design — wspólny zestaw elementów UI (design system).
// Zasady i opis: docs/STYLE_GUIDE.md. Nowe ekrany i modale składamy Z TEGO PLIKU,
// zamiast definiować lokalne `var btn = {...}` / `var inp = {...}`.
// Kolory, cienie i promienie biorą się z tokenów w src/index.css (motyw jasny/ciemny/beżowy).
// ─────────────────────────────────────────────────────────────────────────────
import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
const ce = React.createElement;

// ── Style bazowe (obiekty do Object.assign / style:) ─────────────────────────
const BTN_BASE = {
  border: "none", borderRadius: 11, cursor: "pointer", fontWeight: 700, fontSize: 13,
  padding: "10px 18px", display: "inline-flex", alignItems: "center", justifyContent: "center",
  gap: 6, whiteSpace: "nowrap", fontFamily: "inherit", transition: "box-shadow .15s, opacity .15s"
};
export const S = {
  // Pola formularza
  input: { fontSize: 14, border: "1.5px solid var(--bd2)", borderRadius: 11, background: "var(--bg)", color: "var(--t1)",
    padding: "10px 14px", width: "100%", boxSizing: "border-box", outline: "none", fontFamily: "inherit" },
  inputSm: { padding: "7px 10px", fontSize: 13 },
  // Etykieta pola (ciemniejsza niż dawne --t3, żeby była czytelna)
  label: { fontSize: 11, fontWeight: 700, color: "var(--t2)", letterSpacing: "0.07em", textTransform: "uppercase", marginBottom: 6, display: "block" },
  // Karta / panel treści
  card: { background: "var(--bg2)", border: "1px solid var(--bd3)", borderRadius: 14, padding: "16px 18px", marginBottom: 12 },
  // Przyciski
  btnPrimary: Object.assign({}, BTN_BASE, { background: "var(--violet)", color: "#fff", boxShadow: "0 3px 10px var(--violet-shadow)" }),
  btnSecondary: Object.assign({}, BTN_BASE, { background: "var(--bg)", color: "var(--t1)", fontWeight: 600, boxShadow: "var(--nm-out-sm)" }),
  btnOutline: Object.assign({}, BTN_BASE, { background: "transparent", color: "var(--violet-dark)", border: "1.5px solid var(--violet)" }),
  btnDanger: Object.assign({}, BTN_BASE, { background: "var(--red-l)", color: "var(--red)", border: "1px solid var(--red-border)", fontWeight: 600 }),
  btnGhost: Object.assign({}, BTN_BASE, { background: "transparent", color: "var(--t2)", fontWeight: 600 })
};

// Zgodność wstecz: stare wywołania btn({background:..., color:...}) mapują się na warianty.
// W nowym kodzie używaj <Btn variant=...>.
export function btnCompat(extra) {
  extra = extra || {};
  var bg = String(extra.background || ""), col = String(extra.color || "");
  var v = /violet/.test(bg) ? "btnPrimary" : /dc2626|220,38,38|red/.test(bg + col) ? "btnDanger" : bg === "transparent" ? "btnGhost" : "btnSecondary";
  var layout = {};
  ["flex", "padding", "width", "marginTop", "whiteSpace", "fontSize", "opacity"].forEach(function(k) { if (extra[k] != null) layout[k] = extra[k]; });
  return Object.assign({}, S[v], layout);
}

// ── Przycisk: <Btn variant="primary|secondary|outline|danger|ghost" size="md|sm"> ──
export function Btn(p) {
  var base = S["btn" + ((p.variant || "secondary").charAt(0).toUpperCase() + (p.variant || "secondary").slice(1))] || S.btnSecondary;
  var st = Object.assign({}, base, p.size === "sm" ? { padding: "6px 12px", fontSize: 12, borderRadius: 9 } : null,
    p.full ? { width: "100%" } : null, p.disabled ? { opacity: 0.5, cursor: "not-allowed" } : null, p.style);
  return ce("button", { type: p.type || "button", onClick: p.onClick, disabled: p.disabled, title: p.title, "aria-label": p["aria-label"], style: st },
    p.icon ? ce("span", { style: { fontSize: p.size === "sm" ? 13 : 15, lineHeight: 1 } }, p.icon) : null,
    p.children);
}

// ── Kafelek przełączany (wybór opcji / filtr): wciśnięty = aktywny ───────────
export function Pill(p) {
  var tones = { violet: "var(--violet-dark)", warn: "#b45309", ok: "#15803d", bad: "#b91c1c" };
  var col = tones[p.tone || "violet"];
  return ce("button", { type: "button", "aria-pressed": !!p.active, onClick: p.onClick, title: p.title,
    style: { padding: p.small ? "6px 12px" : "9px 16px", borderRadius: 11, border: "none", background: "var(--bg)",
      boxShadow: p.active ? "var(--nm-in)" : "var(--nm-out-sm)", color: p.active ? col : "var(--t1)",
      fontSize: p.small ? 12.5 : 14, fontWeight: p.active ? 700 : 500, cursor: "pointer", whiteSpace: "nowrap",
      display: "inline-flex", alignItems: "center", gap: 7, transition: "box-shadow .15s,color .15s", fontFamily: "inherit" } },
    p.icon ? ce("span", { style: { fontSize: p.small ? 13 : 16, lineHeight: 1 } }, p.icon) : null,
    p.label,
    p.count != null ? ce("span", { style: { background: "var(--bd3)", color: "var(--t2)", borderRadius: 20, padding: "1px 8px", fontSize: 11, fontWeight: 700 } }, p.count) : null
  );
}

// ── Kafelek opcji z podpisem (nazwa + cena/zakres w drugiej linii) ───────────
export function OptChip(p) {
  return ce("button", { type: "button", "aria-pressed": !!p.active, onClick: p.onClick, style: { padding: "9px 12px", borderRadius: 11, border: "none", background: "var(--bg)", boxShadow: p.active ? "var(--nm-in)" : "var(--nm-out-sm)", color: p.active ? "var(--violet-dark)" : "var(--t1)", cursor: "pointer", textAlign: "left", width: "100%", minHeight: 52, boxSizing: "border-box", display: "flex", flexDirection: "column", justifyContent: "center", transition: "box-shadow .15s,color .15s", fontFamily: "inherit" } },
    ce("span", { style: { fontSize: 14, fontWeight: p.active ? 700 : 500, lineHeight: 1.25 } }, p.label),
    p.sub ? ce("span", { style: { fontSize: 12, marginTop: 2, fontWeight: 500, color: p.active ? "var(--violet-dark)" : "var(--t2)" } }, p.sub) : null
  );
}
export function OptGrid(p) {
  return ce("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(" + (p.min || 190) + "px,1fr))", gap: 8 } }, p.children);
}
export function OptRow(p) {
  return ce("div", null,
    p.label ? ce("div", { "data-optlabel": "1", style: { fontSize: 12, color: "var(--t2)", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: 8 } }, p.label) : null,
    React.Children.toArray(p.children)
  );
}

// ── Układ: panel (karta z odstępami) i grupa z tytułem ───────────────────────
export function Panel(p) {
  return ce("div", { style: Object.assign({}, S.card, { padding: "14px 16px", marginBottom: 16, display: "flex", flexDirection: "column", gap: 12 }, p.style) },
    React.Children.toArray(p.children));
}
// ── Podsumowanie sekcji wyliczane z tego, co jest w niej wybrane/wpisane ───────
// (przyciski wciśnięte = aktywne, wypełnione pola, wybrane listy, zaznaczone checkboxy).
// Dzięki temu KAŻDA sekcja formularza ma jednoliniowe podsumowanie bez ręcznego opisu.
var KEEP_UP = /^(SMOOVE|SLIM|WAVE|UNI|RM\d*|LED|RF|KS|UNO|DUO|RTS|WT|AKU|DS|WIFI|MFIX|STF|FES|SNAP|FLEX)$/;
function cleanLabel(t) {
  t = String(t || "").replace(/\s*\([^)]*\)/g, "").replace(/\s*[\u2014-]\s*opcjonalnie.*/i, "").trim();
  if (!t) return "";
  var words = t.split(/\s+/).map(function(w, i) {
    if (KEEP_UP.test(w)) return w;
    var lw = w.toLowerCase();
    return i === 0 ? lw.charAt(0).toUpperCase() + lw.slice(1) : lw;
  });
  return words.join(" ");
}
// „Etykieta: wartość”, ale bez powtórzeń typu „Pilot: Pilot SITUO”
function withLabel(lb, t) {
  if (!lb || !t) return t;
  if (t.toLowerCase().indexOf(lb.toLowerCase()) === 0) return t;
  return lb + ": " + t;
}
function fieldLabel(n) {
  var el = n.parentElement;
  for (var i = 0; i < 4 && el; i++, el = el.parentElement) {
    for (var j = 0; j < el.children.length; j++) {
      var c = el.children[j];
      if ((c.tagName === "LABEL" || c.getAttribute("data-optlabel")) && c.textContent && !c.contains(n)) return cleanLabel(c.textContent);
    }
  }
  return "";
}
function summarizeGroup(root) {
  var out = [];
  var nodes = root.querySelectorAll("button, input, select, [data-sum]");
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i], t = "";
    if (n.hasAttribute("data-sum")) {
      t = (n.getAttribute("data-sum") || "").trim();
      if (t) out.push(t);
      continue;
    }
    if (n.tagName === "BUTTON") {
      var on = n.getAttribute("aria-pressed") === "true";
      if (!on) { try { on = (window.getComputedStyle(n).boxShadow || "").indexOf("inset") >= 0; } catch (e) { on = false; } }
      if (!on) continue;
      var sp = n.querySelectorAll("span");
      t = ((sp[0] && sp[0].textContent.trim()) || n.textContent.trim()).replace(/^[✓✔]\s*/, "");
      t = withLabel(fieldLabel(n), t);
    } else if (n.tagName === "SELECT") {
      if (!n.value) continue;
      var o = n.options[n.selectedIndex];
      t = o ? o.text.trim() : "";
      t = withLabel(fieldLabel(n), t);
    } else if (n.type === "checkbox") {
      if (!n.checked) continue;
      var lab = n.closest("label"); t = lab ? lab.textContent.trim() : "";
    } else if (n.type === "text" || n.type === "number" || !n.type) {
      var v = String(n.value || "").trim(); if (!v) continue;
      t = withLabel(fieldLabel(n), v);
    }
    if (t) out.push(t);
  }
  return out.join(" · ");
}

// ── Sekcja formularza jako akordeon: nagłówek (numer, tytuł, podsumowanie) + treść ──
// Treść zawsze zostaje w drzewie (ukryta), więc pola i logika działają jak dotąd.
export function Group(p) {
  var us = useState(null); var userOpen = us[0]; var setUserOpen = us[1];
  var ss = useState("");   var sum = ss[0];      var setSum = ss[1];
  var ns = useState(0);    var num = ns[0];      var setNum = ns[1];
  var ref = useRef(null), bodyRef = useRef(null), init = useRef(false);
  useLayoutEffect(function() {
    if (p.flat) return;
    var el = bodyRef.current; if (!el) return;
    var s = summarizeGroup(el);
    if (s !== sum) setSum(s);
    var par = ref.current && ref.current.parentElement, k = 0;
    if (par) {
      var sibs = Array.prototype.filter.call(par.children, function(c) { return c.getAttribute("data-acc") === "1"; });
      k = sibs.indexOf(ref.current) + 1;
      if (k !== num) setNum(k);
    }
    // Stan początkowy: rozwinięta tylko pierwsza sekcja, jeśli jest jeszcze pusta; reszta zwinięta
    if (!init.current) { init.current = true; setUserOpen(s === "" && k === 1); }
  });
  if (p.flat) {
    return ce("div", { style: { background: "var(--bg2)", border: "1px solid var(--bd3)", borderRadius: 14, padding: "14px 16px 16px", marginBottom: 12 } },
      ce("div", { style: { display: "flex", alignItems: "center", gap: 8, marginBottom: 14 } },
        ce("span", { "aria-hidden": "true", style: { width: 4, height: 16, borderRadius: 2, background: "var(--violet)", flexShrink: 0 } }),
        ce("span", { style: { fontSize: 13, fontWeight: 700, color: "var(--t1)", letterSpacing: "0.07em", textTransform: "uppercase" } }, p.title)),
      ce("div", { style: { display: "flex", flexDirection: "column", gap: 16 } }, React.Children.toArray(p.children)));
  }
  var open = userOpen === null ? true : userOpen;
  return ce("div", { ref: ref, "data-acc": "1", style: { background: "var(--bg2)", border: "1.5px solid " + (open ? "var(--violet-border)" : "var(--bd3)"), borderRadius: 14, marginBottom: 12, overflow: "hidden" } },
    ce("button", { type: "button", "aria-expanded": open, onClick: function() { setUserOpen(!open); },
      style: { display: "flex", alignItems: "center", gap: 12, width: "100%", minHeight: 56, padding: "12px 16px", border: "none", cursor: "pointer", textAlign: "left", fontFamily: "inherit",
        background: open ? "var(--violet-l)" : "transparent", color: "var(--t1)" } },
      ce("span", { "aria-hidden": "true", style: { width: 26, height: 26, borderRadius: "50%", flexShrink: 0, background: open ? "var(--violet)" : "var(--t1)", color: open ? "#fff" : "var(--bg)", fontSize: 12, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center" } }, num || ""),
      ce("span", { style: { fontSize: 13, fontWeight: 700, letterSpacing: "0.07em", textTransform: "uppercase", flexShrink: 0, minWidth: 120 } }, p.title),
      ce("span", { style: { flex: 1, minWidth: 0, fontSize: 13, color: "var(--t2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, open ? "" : (sum || p.emptyText || "nie wybrano")),
      ce("span", { style: { fontSize: 13, color: "var(--t2)", flexShrink: 0 } }, open ? "Zwiń ▾" : "Zmień ▸")
    ),
    ce("div", { ref: bodyRef, style: { display: open ? "flex" : "none", flexDirection: "column", gap: 16, padding: "6px 16px 18px 54px" } }, React.Children.toArray(p.children))
  );
}

// ── Nagłówek ekranu / modułu: tytuł + podtytuł + akcje po prawej ─────────────
export function PageHeader(p) {
  return ce("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16, flexWrap: "wrap", gap: 10 } },
    ce("div", null,
      ce("div", { style: { fontSize: 18, fontWeight: 700, color: "var(--t1)" } }, (p.icon ? p.icon + " " : "") + p.title),
      p.subtitle ? ce("div", { style: { fontSize: 12, color: "var(--t2)", marginTop: 2 } }, p.subtitle) : null
    ),
    p.actions ? ce("div", { style: { display: "flex", gap: 8, flexWrap: "wrap" } }, p.actions) : null
  );
}

// ── Zakładki podkreślane (poziom 2 — wewnątrz modułu) ────────────────────────
export function TabBar(p) {
  return ce("div", { role: "tablist", style: { display: "flex", gap: 6, marginBottom: 20, borderBottom: "2px solid var(--bd2)", overflowX: "auto" } },
    p.tabs.map(function(t) {
      var active = p.value === t.id;
      return ce("button", { key: t.id, role: "tab", "aria-selected": active, onClick: function() { p.onChange(t.id); },
        style: { padding: "10px 18px", border: "none", background: "none", cursor: "pointer", fontSize: 14, fontWeight: active ? 700 : 500,
          color: active ? "var(--violet-dark)" : "var(--t2)", borderBottom: active ? "3px solid var(--violet)" : "3px solid transparent",
          marginBottom: -2, transition: "all .15s", whiteSpace: "nowrap", fontFamily: "inherit" } },
        (t.icon ? t.icon + " " : "") + t.label);
    })
  );
}

// ── Rozwijany filtr: przycisk z aktualną wartością + lista opcji ─────────────
// items: [{key,label,count,icon,active,tone}]; onPick(item). multi=true → lista zostaje otwarta.
// Przy dłuższej liście (>8) pojawia się pole szukania.
export function FilterMenu(p) {
  var st = useState(false); var open = st[0]; var setOpen = st[1];
  var qs = useState("");    var q = qs[0];    var setQ = qs[1];
  var ref = useRef(null);
  useEffect(function() {
    if (!open) return;
    function onDoc(e) { if (ref.current && !ref.current.contains(e.target)) setOpen(false); }
    function onKey(e) { if (e.key === "Escape") setOpen(false); }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return function() { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [open]);
  useEffect(function() { if (!open) setQ(""); }, [open]);

  var items = p.items || [];
  var searchable = items.length > 8;
  var shown = q.trim() ? items.filter(function(it) { return String(it.label).toLowerCase().indexOf(q.trim().toLowerCase()) >= 0; }) : items;
  var on = !!p.active;
  return ce("div", { ref: ref, style: { position: "relative", display: "inline-block" } },
    ce("button", { type: "button", "aria-haspopup": "listbox", "aria-expanded": open, onClick: function() { setOpen(!open); },
      style: { display: "inline-flex", alignItems: "center", gap: 8, padding: "9px 12px 9px 14px", borderRadius: 11, border: "none",
        background: "var(--bg)", boxShadow: open || on ? "var(--nm-in)" : "var(--nm-out-sm)", cursor: "pointer", fontSize: 13,
        fontFamily: "inherit", color: "var(--t1)", maxWidth: 260 } },
      ce("span", { style: { color: "var(--t2)", fontWeight: 600 } }, p.label + ":"),
      ce("span", { style: { fontWeight: 700, color: on ? "var(--violet-dark)" : "var(--t1)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, p.valueLabel),
      ce("span", { "aria-hidden": "true", style: { fontSize: 10, color: "var(--t2)", transform: open ? "rotate(180deg)" : "none", transition: "transform .15s" } }, "▾")
    ),
    open && ce("div", { role: "listbox", style: { position: "absolute", top: "calc(100% + 6px)", left: 0, zIndex: 60, minWidth: 260, maxWidth: 360,
      background: "var(--menu-bg)", border: "1px solid var(--bd2)", borderRadius: 12, boxShadow: "var(--nm-out)", padding: 6 } },
      searchable && ce("input", { autoFocus: true, value: q, onChange: function(e) { setQ(e.target.value); }, placeholder: "Szukaj...",
        style: Object.assign({}, S.input, S.inputSm, { marginBottom: 6 }) }),
      ce("div", { style: { maxHeight: 320, overflowY: "auto" } },
        shown.length === 0 && ce("div", { style: { padding: "10px 12px", fontSize: 13, color: "var(--t2)" } }, "Brak wyników"),
        shown.map(function(it) {
          return ce("button", { key: it.key, type: "button", role: "option", "aria-selected": !!it.active,
            onClick: function() { p.onPick(it); if (!p.multi) setOpen(false); },
            style: { display: "flex", alignItems: "center", gap: 8, width: "100%", textAlign: "left", border: "none", cursor: "pointer",
              padding: "8px 10px", borderRadius: 8, fontSize: 13, fontFamily: "inherit",
              background: it.active ? "var(--violet-l)" : "transparent", color: it.active ? "var(--violet-dark)" : "var(--t1)", fontWeight: it.active ? 700 : 500 } },
            ce("span", { style: { width: 14, flexShrink: 0, textAlign: "center", fontSize: 12 } }, it.active ? "✓" : ""),
            it.icon ? ce("span", { style: { flexShrink: 0 } }, it.icon) : null,
            ce("span", { style: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, it.label),
            it.count != null ? ce("span", { style: { color: "var(--t2)", fontSize: 11, fontWeight: 700, background: "var(--bd3)", borderRadius: 20, padding: "1px 8px" } }, it.count) : null
          );
        })
      )
    )
  );
}

// ── Znacznik aktywnego filtru z „×” ──────────────────────────────────────────
export function FilterTag(p) {
  return ce("button", { type: "button", onClick: p.onClear, title: "Usuń filtr",
    style: { display: "inline-flex", alignItems: "center", gap: 6, padding: "4px 6px 4px 12px", borderRadius: 20, border: "none",
      background: "var(--violet-l)", color: "var(--violet-dark)", fontSize: 12, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" } },
    p.label, ce("span", { "aria-hidden": "true", style: { fontSize: 14, lineHeight: 1, padding: "0 4px" } }, "×"));
}

// ── Wiersz „ilość + opis” (dopłaty, sterowanie): pole liczbowe z lewej, nazwa z prawej ──
export function QtyRow(p) {
  return ce("label", { style: { display: "flex", alignItems: "center", gap: 12, padding: "6px 10px", borderRadius: 10, background: "var(--bg)", border: "1px solid var(--bd3)", cursor: "text" } },
    ce("input", { type: "text", inputMode: "numeric", value: p.value || "", onChange: function(e) { p.onChange(e.target.value); }, placeholder: "0",
      style: Object.assign({}, S.input, { width: 64, textAlign: "center", padding: "6px 8px" }) }),
    ce("span", { style: { fontSize: 14, color: "var(--t1)", lineHeight: 1.3 } }, p.label)
  );
}
export function QtyGrid(p) {
  return ce("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(280px,1fr))", gap: 8 } }, p.children);
}

// ── Pionowa uporządkowana lista kategorii (po lewej od tabeli) ───────────────
// items: [{id,label,count,icon}]; value = aktywne id; na telefonie zamienia się w select.
export function CatList(p) {
  var items = p.items || [];
  return ce(React.Fragment, null,
    ce("nav", { className: "pd-catlist", "aria-label": p.title || "Kategorie" },
      p.title ? ce("div", { style: Object.assign({}, S.label, { padding: "0 6px" }) }, p.title) : null,
      ce("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
        items.map(function(it) {
          var on = p.value === it.id;
          return ce("button", { key: it.id, type: "button", "aria-current": on ? "true" : undefined, onClick: function() { p.onChange(it.id); },
            style: { display: "flex", alignItems: "center", gap: 8, textAlign: "left", border: "none", cursor: "pointer", fontFamily: "inherit",
              padding: "9px 12px", borderRadius: 10, fontSize: 13.5, fontWeight: on ? 700 : 500,
              background: on ? "var(--bg)" : "transparent", boxShadow: on ? "var(--nm-in)" : "none",
              color: on ? "var(--violet-dark)" : "var(--t1)", transition: "box-shadow .15s,color .15s" } },
            it.icon ? ce("span", { style: { flexShrink: 0 } }, it.icon) : null,
            ce("span", { style: { flex: 1, minWidth: 0 } }, it.label),
            it.count != null ? ce("span", { style: { background: "var(--bd3)", color: "var(--t2)", borderRadius: 20, padding: "1px 8px", fontSize: 11, fontWeight: 700 } }, it.count) : null);
        }))),
    ce("select", { className: "pd-catlist-mob", "aria-label": p.title || "Kategoria", value: p.value, onChange: function(e) { p.onChange(e.target.value); },
      style: Object.assign({}, S.input) },
      items.map(function(it) { return ce("option", { key: it.id, value: it.id }, it.label + (it.count != null ? " (" + it.count + ")" : "")); })));
}

// ── Układ: lista kategorii + treść (używaj z <CatList>) ──────────────────────
export function SplitView(p) {
  return ce("div", { className: "pd-split" }, p.nav, ce("div", { className: "pd-split-main" }, p.children));
}

// ── Panel edycji po prawej od tabeli (autozapis w ekranie, tu tylko ramka) ────
export function SidePanel(p) {
  return ce("aside", { className: "pd-edit-panel", style: { background: "var(--bg2)", border: "1px solid var(--bd3)", borderRadius: 14, padding: "14px 16px 16px" } },
    ce("div", { style: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8, marginBottom: 12 } },
      ce("div", { style: { minWidth: 0 } },
        ce("div", { style: { fontSize: 15, fontWeight: 700, color: "var(--t1)", overflowWrap: "anywhere" } }, p.title),
        p.subtitle ? ce("div", { style: { fontSize: 12, color: "var(--t2)", marginTop: 2 } }, p.subtitle) : null),
      p.onClose ? ce("button", { type: "button", onClick: p.onClose, "aria-label": "Zamknij", style: { border: "none", background: "none", cursor: "pointer", fontSize: 20, lineHeight: 1, color: "var(--t2)" } }, "\u00D7") : null),
    React.Children.toArray(p.children));
}
