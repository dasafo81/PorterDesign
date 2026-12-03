import React, { useState, useEffect, useRef } from 'react';
import { sbApi } from '../lib/supabase.js';
import { getFabricEquivalents } from '../constants/data.js';
import { S, Btn, PageHeader, FilterMenu, FilterTag, CatList, SplitView, SidePanel } from './ui.jsx';
import { mergeCatalog, buildBaseCatalog } from './ScreenPricing.jsx';
const ce = React.createElement;

// ── Magazyn ──────────────────────────────────────────────────────────────────
// Lewa lista kategorii → tabela → klik w wiersz otwiera po prawej panel edycji (zapis na bieżąco).
// Tkaniny, karnisze, mechanizmy i gotowe produkty to wiersze `warehouse_items`;
// szyny to ścinki `rail_scraps` (jeden wiersz = jedna sztuka — czyta je planer montażu w CRM),
// tu pokazywane zgrupowane: identyczne odcinki = jedna pozycja z „Ilość szt.”.

var CATS = [
  { id: "tkaniny",    label: "Tkaniny",               dbCats: ["tkanina"],           newCat: "tkanina",   src: "wh",
    products: ["Tkanina zasłonowa", "Firana", "Podszewka", "Tkanina obiciowa"] },
  { id: "szyny",      label: "Szyny",                 dbCats: [],                    newCat: null,        src: "rail",
    products: [] },
  { id: "karnisze",   label: "Karnisze",              dbCats: ["karnisz", "szyna"],  newCat: "karnisz",   src: "wh",
    products: ["Karnisz dekoracyjny", "Karnisz Prestige", "Karnisz Shuttle", "Szyna"] },
  { id: "mechanizmy", label: "Mechanizmy i akcesoria", dbCats: ["mechanizm"],        newCat: "mechanizm", src: "wh",
    products: ["Silnik", "Pilot", "Taśma zasłonowa", "Zaślepki", "Łańcuszek"] },
  { id: "gotowe",     label: "Gotowe produkty",       dbCats: ["gotowy", "probnik"], newCat: "gotowy",    src: "wh",
    products: ["Roleta", "Zasłona gotowa", "Firana gotowa", "Poduszka", "Próbnik/Katalog"] }
];
var RAIL_TYPES = ["KS", "DS", "Slim", "Prestige Round", "Prestige Square"];
var RAIL_COLORS = ["biała", "czarna", "off white"];
var UNITS = { szt: "Sztuki", dl: "Długość", sz: "Szerokość" };

// Kolumny tabeli per kategoria (kolejność wg zamówienia użytkownika)
var COLS = {
  tkaniny:    [["product", "Produkt"], ["name", "Nazwa tkaniny"], ["color", "Kolor"], ["producer", "Producent"], ["w", "Szerokość"], ["h", "Wysokość"], ["notes", "Uwagi"]],
  szyny:      [["product", "Produkt"], ["name", "Nazwa"], ["color", "Kolor"], ["producer", "Producent"], ["len", "Długość"], ["qty", "Ilość szt."], ["notes", "Uwagi"]],
  karnisze:   [["product", "Produkt"], ["name", "Nazwa"], ["color", "Kolor"], ["producer", "Producent"], ["len", "Długość"], ["qty", "Ilość szt."], ["notes", "Uwagi"]],
  mechanizmy: [["product", "Produkt"], ["name", "Nazwa"], ["color", "Kolor"], ["producer", "Producent"], ["unit", "Jednostka"], ["notes", "Uwagi"]],
  gotowe:     [["product", "Produkt"], ["name", "Nazwa"], ["color", "Kolor"], ["producer", "Producent"], ["unit", "Jednostka"], ["notes", "Uwagi"]]
};

function pnum(v) { var n = parseFloat(String(v == null ? "" : v).replace(",", ".")); return isFinite(n) ? n : 0; }
function numOrNull(v) { var s = String(v == null ? "" : v).trim(); if (!s) return null; var n = parseFloat(s.replace(",", ".")); return isFinite(n) ? n : null; }
function fmtNum(v) { if (v == null || v === "") return ""; return (Math.round(Number(v) * 100) / 100).toString().replace(".", ","); }
function fmtCm(v) { return v == null || v === "" ? "—" : fmtNum(v) + " cm"; }
function railProduct(t) { return !t ? "Szyna" : (/^(KS|DS|Slim)$/i.test(t) ? "Szyna " + t : t); }
function fmtUnit(it) {
  if (it.qty == null || it.qty === "") return "—";
  if (it.kind === "dl") return fmtNum(it.qty) + " cm dł.";
  if (it.kind === "sz") return fmtNum(it.qty) + " cm szer.";
  return fmtNum(it.qty) + " szt.";
}
function dbError(e) {
  var m = (e && e.message) || "Błąd zapisu";
  return /column|schema cache|PGRST204|42703/i.test(m) ? "Brak nowych kolumn w bazie — uruchom migrację 0080 w Supabase. (" + m.slice(0, 120) + ")" : m;
}

// ── Mapowanie wierszy bazy → jednolity element tabeli ────────────────────────
function catOfDb(dbCat) {
  for (var i = 0; i < CATS.length; i++) if (CATS[i].dbCats.indexOf(dbCat) >= 0) return CATS[i].id;
  return "mechanizmy";
}
function whToItem(r) {
  var cid = catOfDb(r.category);
  var kind = r.unit_kind || (r.unit === "cm" ? "dl" : "szt");
  var isFab = cid === "tkaniny";
  return { key: r.id, src: "wh", cat: cid, ids: [r.id], raw: r,
    product: r.product || (r.category === "probnik" ? "Próbnik/Katalog" : r.category === "szyna" ? "Szyna" : ""),
    name: r.name || "", color: r.color || "", producer: r.supplier || "", notes: r.notes || "",
    w: r.width_cm, h: r.height_cm != null ? r.height_cm : (isFab && r.unit === "mb" && r.quantity ? r.quantity * 100 : null),
    len: r.length_cm, qty: isFab ? null : +r.quantity || 0, kind: kind };
}
function railGroups(scraps) {
  var map = {}, out = [];
  (scraps || []).forEach(function(s) {
    var k = [s.rail_type, s.name || "", s.color || "", s.producer || "", s.length_cm, s.notes || ""].join("|");
    if (!map[k]) { map[k] = { key: s.id, src: "rail", cat: "szyny", ids: [], raw: s, product: railProduct(s.rail_type), railType: s.rail_type || "",
      name: s.name || "", color: s.color || "", producer: s.producer || "", notes: s.notes || "", len: s.length_cm, qty: 0, kind: "szt" }; out.push(map[k]); }
    map[k].ids.push(s.id); map[k].qty++;
  });
  return out;
}
function cmpItems(a, b) {
  if (a.cat === "szyny") {
    return (a.color || "").localeCompare(b.color || "", "pl") || (b.len || 0) - (a.len || 0) || (a.name || "").localeCompare(b.name || "", "pl");
  }
  return (a.product || "").localeCompare(b.product || "", "pl") || (a.name || "").localeCompare(b.name || "", "pl") || (a.color || "").localeCompare(b.color || "", "pl");
}
// Świeżo dodany wiersz, którego nikt nie wypełnił, znika przy zamknięciu panelu
function draftEmpty(v, item) {
  var base = !v.name.trim() && !v.color.trim() && !v.producer.trim() && !v.notes.trim() && !v.w.trim() && !v.h.trim();
  if (!base) return false;
  if (item.src === "rail") return !(pnum(v.len) > 0);
  return !v.product.trim() && !(pnum(v.len) > 0) && (item.cat === "tkaniny" || !(pnum(v.qty) > 1));
}

// ── Pole formularza ──────────────────────────────────────────────────────────
function Field(p) {
  return ce("label", { style: { display: "block", marginBottom: 12, flex: p.flex || undefined, minWidth: 0 } },
    ce("span", { style: S.label }, p.label), p.children,
    p.hint ? ce("span", { style: { display: "block", fontSize: 11.5, color: "var(--t2)", marginTop: 4 } }, p.hint) : null);
}
function SectionTitle(p) {
  return ce("div", { style: { display: "flex", alignItems: "center", gap: 8, margin: "16px 0 10px" } },
    ce("span", { "aria-hidden": "true", style: { width: 4, height: 14, borderRadius: 2, background: "var(--violet)", flexShrink: 0 } }),
    ce("span", { style: { fontSize: 12, fontWeight: 700, color: "var(--t1)", letterSpacing: "0.07em", textTransform: "uppercase" } }, p.children));
}
var inpSm = Object.assign({}, S.input, S.inputSm);

// ── Podgląd proporcji ścinka ─────────────────────────────────────────────────
function ScrapPreview(p) {
  var w = pnum(p.w), h = pnum(p.h);
  if (!(w > 0 && h > 0)) return null;
  var max = 150, k = max / Math.max(w, h);
  return ce("div", { style: { display: "flex", alignItems: "center", justifyContent: "center", height: max + 16, background: "var(--bg)", borderRadius: 10, boxShadow: "var(--nm-in)", marginBottom: 12 } },
    ce("div", { title: fmtNum(w) + " × " + fmtNum(h) + " cm", style: { width: Math.max(8, w * k), height: Math.max(8, h * k), background: "var(--violet-l)", border: "1.5px solid var(--violet)", borderRadius: 3,
      display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 700, color: "var(--violet-dark)" } },
      fmtNum(w) + " × " + fmtNum(h)));
}

// ── Panel edycji (zapis automatyczny po każdej zmianie) ──────────────────────
function ItemEditor(p) {
  var it = p.item, cat = CATS.find(function(c) { return c.id === it.cat; });
  var init = {
    product: it.src === "rail" ? (it.railType || "KS") : it.product, name: it.name, color: it.color, producer: it.producer, notes: it.notes,
    w: it.w != null ? fmtNum(it.w) : "", h: it.h != null ? fmtNum(it.h) : "",
    len: it.len != null && it.len !== 0 ? fmtNum(it.len) : "", qty: it.qty != null ? String(it.qty) : "", kind: it.kind || "szt"
  };
  var sd = useState(init); var d = sd[0]; var setD = sd[1];
  var ss = useState(""); var status = ss[0]; var setStatus = ss[1]; // "" | "saving" | "saved" | błąd
  var pr = useRef(p); pr.current = p;
  var latest = useRef(init), dirty = useRef(false), timer = useRef(null);

  function persist(v) {
    var cur = pr.current, item = cur.item;
    var q = Math.max(0, pnum(v.qty));
    if (item.src === "rail") {
      var data = { rail_type: v.product || "KS", name: v.name.trim(), color: v.color.trim(), producer: v.producer.trim(), length_cm: Math.round(pnum(v.len)), notes: v.notes.trim() };
      var want = Math.max(1, Math.round(q) || 1), ids = item.ids;
      setStatus("saving");
      sbApi.updateRailScraps(ids, data).then(function() {
        if (want > ids.length) {
          var rows = []; for (var i = ids.length; i < want; i++) rows.push(Object.assign({}, data));
          return sbApi.addRailScraps(rows);
        }
        if (want < ids.length) return sbApi.deleteRailScraps(ids.slice(want));
      }).then(function() { setStatus("saved"); pr.current.onChanged(); })
        .catch(function(e) { setStatus(dbError(e)); });
      return;
    }
    var payload = { product: v.product.trim(), name: v.name.trim(), color: v.color.trim(), supplier: v.producer.trim(), notes: v.notes.trim() };
    if (item.cat === "tkaniny") {
      var w = numOrNull(v.w), h = numOrNull(v.h);
      payload.width_cm = w; payload.height_cm = h;
      payload.quantity = w && h ? Math.round((w / 100) * (h / 100) * 100) / 100 : 0; payload.unit = "m²";
    } else if (item.cat === "karnisze") {
      payload.length_cm = Math.round(pnum(v.len)) || null; payload.quantity = q; payload.unit = "szt"; payload.unit_kind = "szt";
    } else {
      payload.quantity = q; payload.unit_kind = v.kind; payload.unit = v.kind === "szt" ? "szt" : "cm";
    }
    setStatus("saving");
    sbApi.updateWarehouseItem(item.ids[0], payload)
      .then(function() { setStatus("saved"); pr.current.onPatched(item.ids[0], payload); })
      .catch(function(e) { setStatus(dbError(e)); });
  }
  function flush() { if (!dirty.current) return; dirty.current = false; persist(latest.current); }
  useEffect(function() {
    return function() {
      clearTimeout(timer.current);
      var cur = pr.current, item = cur.item;
      if (draftEmpty(latest.current, item)) {
        dirty.current = false;
        (item.src === "rail" ? sbApi.deleteRailScraps(item.ids) : sbApi.deleteWarehouseItem(item.ids[0]))
          .then(function() { cur.onChanged(); }).catch(function() {});
      } else flush();
    };
  }, []);
  function set(patch) {
    var n = Object.assign({}, latest.current, patch);
    latest.current = n; setD(n); dirty.current = true; setStatus("saving");
    clearTimeout(timer.current); timer.current = setTimeout(flush, 500);
  }
  function inp(k, extra) {
    return ce("input", Object.assign({ value: d[k], onChange: function(e) { set((function() { var o = {}; o[k] = e.target.value; return o; })()); }, style: inpSm }, extra));
  }

  // Dane tkaniny z katalogu (Cenniki → Produkty) po nazwie
  var cf = it.cat === "tkaniny" && d.name.trim()
    ? (p.fabrics || []).find(function(f) { return f.name.trim().toLowerCase() === d.name.trim().toLowerCase(); }) : null;
  function onName(e) {
    var v = e.target.value, patch = { name: v };
    var m = it.cat === "tkaniny" ? (p.fabrics || []).find(function(f) { return f.name.trim().toLowerCase() === v.trim().toLowerCase(); }) : null;
    if (m && !latest.current.producer.trim() && m.producer) patch.producer = m.producer;
    set(patch);
  }
  var area = pnum(d.w) / 100 * pnum(d.h) / 100;
  var equivs = cf ? getFabricEquivalents(cf.name) : [];

  var statusEl = status === "saving" ? ce("span", { style: { color: "var(--t2)" } }, "Zapisuję…")
    : status === "saved" ? ce("span", { style: { color: "var(--gr, #15803d)" } }, "✓ Zapisano")
    : status ? ce("span", { style: { color: "var(--red)" } }, status) : ce("span", { style: { color: "var(--t3)" } }, "Zmiany zapisują się same");

  return ce(SidePanel, { title: d.name || "Nowa pozycja", subtitle: cat.label, onClose: p.onClose },
    ce(SectionTitle, null, "Pozycja"),
    ce(Field, { label: "Produkt" },
      it.src === "rail"
        ? ce("select", { value: d.product, onChange: function(e) { set({ product: e.target.value }); }, style: inpSm },
            (RAIL_TYPES.indexOf(d.product) >= 0 ? RAIL_TYPES : RAIL_TYPES.concat([d.product])).map(function(t) { return ce("option", { key: t, value: t }, railProduct(t)); }))
        : ce("div", null,
            inp("product", { list: "wh-prod-" + it.cat, placeholder: cat.products[0] ? "np. " + cat.products[0] : "" }),
            ce("datalist", { id: "wh-prod-" + it.cat }, cat.products.map(function(x) { return ce("option", { key: x, value: x }); })))),
    ce(Field, { label: it.cat === "tkaniny" ? "Nazwa tkaniny" : "Nazwa" },
      ce("input", { value: d.name, onChange: onName, list: it.cat === "tkaniny" ? "wh-fabrics" : undefined, style: inpSm, autoFocus: !it.name }),
      it.cat === "tkaniny" && ce("datalist", { id: "wh-fabrics" }, (p.fabrics || []).map(function(f) { return ce("option", { key: f.name, value: f.name }); }))),
    ce("div", { style: { display: "flex", gap: 10 } },
      ce(Field, { label: "Kolor", flex: 1 }, inp("color", it.src === "rail" ? { list: "wh-rail-colors" } : {}),
        it.src === "rail" && ce("datalist", { id: "wh-rail-colors" }, RAIL_COLORS.map(function(c) { return ce("option", { key: c, value: c }); }))),
      ce(Field, { label: "Producent", flex: 1 }, inp("producer", { list: "wh-producers" }),
        ce("datalist", { id: "wh-producers" }, (p.producers || []).map(function(x) { return ce("option", { key: x, value: x }); })))),

    it.cat === "tkaniny" && ce("div", { style: { background: "var(--bg)", boxShadow: "var(--nm-in)", borderRadius: 10, padding: "10px 12px", margin: "2px 0 4px", fontSize: 12.5, color: "var(--t2)", lineHeight: 1.5 } },
      ce("div", { style: { fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", textTransform: "uppercase", marginBottom: 4 } }, "Z katalogu"),
      cf ? ce("div", null,
          [["Producent", cf.producer], ["Skład", cf.sklad], ["Gramatura", cf.gramatura != null ? cf.gramatura + " g/m²" : ""], ["Szer. beli", cf.heightCm != null ? cf.heightCm + " cm" : ""]]
            .filter(function(x) { return x[1]; }).map(function(x) {
              return ce("div", { key: x[0] }, ce("span", { style: { display: "inline-block", minWidth: 78 } }, x[0]), ce("strong", { style: { color: "var(--t1)" } }, x[1]));
            }),
          cf.tags && cf.tags.filter(function(t) { return t !== "Odpowiedniki"; }).length > 0 && ce("div", { style: { display: "flex", flexWrap: "wrap", gap: 5, marginTop: 6 } },
            cf.tags.filter(function(t) { return t !== "Odpowiedniki"; }).map(function(t) {
              return ce("span", { key: t, style: { fontSize: 10.5, fontWeight: 700, color: "var(--violet-dark)", background: "var(--violet-l)", borderRadius: 6, padding: "1px 7px" } }, t);
            })),
          equivs.length > 0 && ce("div", { style: { marginTop: 6 } }, "Odpowiedniki: ", ce("strong", { style: { color: "var(--t1)" } }, equivs.join(", "))))
        : ce("div", null, d.name.trim() ? "Nie ma takiej tkaniny w katalogu — wybierz nazwę z listy podpowiedzi." : "Wpisz nazwę, a dane tkaniny pojawią się tutaj.")),

    it.cat === "tkaniny" && ce("div", null,
      ce(SectionTitle, null, "Wymiary ścinka"),
      ce(ScrapPreview, { w: d.w, h: d.h }),
      ce("div", { style: { display: "flex", gap: 8, alignItems: "flex-end" } },
        ce(Field, { label: "Szerokość (cm)", flex: 1 }, inp("w", { inputMode: "decimal" })),
        ce("button", { type: "button", title: "Zamień szerokość z wysokością", "aria-label": "Zamień wymiary", onClick: function() { set({ w: d.h, h: d.w }); },
          style: Object.assign({}, S.btnSecondary, { padding: "7px 10px", marginBottom: 12, borderRadius: 9 }) }, "⇄"),
        ce(Field, { label: "Wysokość (cm)", flex: 1 }, inp("h", { inputMode: "decimal" }))),
      ce("div", { style: { fontSize: 12.5, color: "var(--t2)", marginTop: -4, marginBottom: 6 } },
        "Powierzchnia: ", ce("strong", { style: { color: "var(--t1)" } }, area > 0 ? area.toFixed(2).replace(".", ",") + " m²" : "—"))),

    (it.cat === "szyny" || it.cat === "karnisze") && ce("div", null,
      ce(SectionTitle, null, "Długość i ilość"),
      ce("div", { style: { display: "flex", gap: 10 } },
        ce(Field, { label: "Długość (cm)", flex: 1 }, inp("len", { inputMode: "numeric" })),
        ce(Field, { label: "Ilość szt.", flex: 1 }, inp("qty", { inputMode: "numeric", min: 1 })))),

    (it.cat === "mechanizmy" || it.cat === "gotowe") && ce("div", null,
      ce(SectionTitle, null, "Jednostka"),
      ce("div", { style: { display: "flex", gap: 6, marginBottom: 10 } },
        Object.keys(UNITS).map(function(k) {
          var on = d.kind === k;
          return ce("button", { key: k, type: "button", "aria-pressed": on, onClick: function() { set({ kind: k }); },
            style: { flex: 1, padding: "8px 6px", borderRadius: 10, border: "none", background: "var(--bg)", boxShadow: on ? "var(--nm-in)" : "var(--nm-out-sm)",
              color: on ? "var(--violet-dark)" : "var(--t1)", fontSize: 12.5, fontWeight: on ? 700 : 500, cursor: "pointer", fontFamily: "inherit" } }, UNITS[k]);
        })),
      ce(Field, { label: d.kind === "szt" ? "Ile sztuk" : d.kind === "dl" ? "Długość (cm)" : "Szerokość (cm)" }, inp("qty", { inputMode: "decimal" }))),

    ce(SectionTitle, null, "Uwagi"),
    ce("textarea", { value: d.notes, onChange: function(e) { set({ notes: e.target.value }); }, rows: 3, placeholder: "np. zostało po zamówieniu…",
      style: Object.assign({}, inpSm, { resize: "vertical", fontFamily: "inherit" }) }),

    ce("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 14, fontSize: 12 } },
      statusEl,
      ce(Btn, { variant: "danger", size: "sm", onClick: function() { p.onDelete(it); } }, "🗑 Usuń")));
}

// ── Ekran główny Magazyn ─────────────────────────────────────────────────────
export function ScreenWarehouse() {
  var s1 = useState([]);    var whRows = s1[0];  var setWhRows = s1[1];
  var s2 = useState([]);    var scraps = s2[0];  var setScraps = s2[1];
  var s3 = useState(true);  var loading = s3[0]; var setLoading = s3[1];
  var s4 = useState(null);  var err = s4[0];     var setErr = s4[1];
  var s5 = useState("tkaniny"); var activeCat = s5[0]; var setActiveCat = s5[1];
  var s6 = useState("");    var search = s6[0];  var setSearch = s6[1];
  var s7 = useState([]);    var fProd = s7[0];   var setFProd = s7[1];
  var s8 = useState(null);  var selId = s8[0];   var setSelId = s8[1];
  var s9 = useState([]);    var fabrics = s9[0]; var setFabrics = s9[1];
  var selRef = useRef(null); selRef.current = selId;

  function load() {
    return Promise.all([
      sbApi.getWarehouseItems().catch(function(e) { setErr(e.message); return []; }),
      sbApi.getRailScraps().catch(function(e) { setErr(e.message); return []; })
    ]).then(function(r) { setWhRows(r[0] || []); setScraps(r[1] || []); setLoading(false); });
  }
  useEffect(function() { load(); }, []);

  // Katalog tkanin (Cenniki → Produkty): podpowiedzi nazw i dane tkaniny w panelu edycji
  useEffect(function() {
    sbApi.getCatalogItems().then(function(rows) {
      var g = mergeCatalog(buildBaseCatalog(), rows || []).find(function(x) { return x.id === "tkaniny"; });
      setFabrics((g ? g.items : []).filter(function(it) { return it.name; }));
    }).catch(function() { /* podpowiedzi opcjonalne */ });
  }, []);

  var items = whRows.map(whToItem).concat(railGroups(scraps));
  var fabByName = {};
  fabrics.forEach(function(f) { fabByName[f.name.trim().toLowerCase()] = f; });
  var catDef = CATS.find(function(c) { return c.id === activeCat; });
  var catItems = items.filter(function(x) { return x.cat === activeCat; }).sort(cmpItems);
  var counts = {}; items.forEach(function(x) { counts[x.cat] = (counts[x.cat] || 0) + 1; });

  // Producent w tabeli: wpis ręczny, a dla tkanin bez wpisu — producent z katalogu
  function producerOf(x) {
    if (x.producer) return x.producer;
    var f = x.cat === "tkaniny" ? fabByName[(x.name || "").trim().toLowerCase()] : null;
    return f && f.producer ? f.producer : "";
  }
  var producers = Array.from(new Set(catItems.map(function(x) { return x.producer; }).filter(Boolean))).sort(function(a, b) { return a.localeCompare(b, "pl"); });
  var allProducers = Array.from(new Set(items.map(function(x) { return x.producer; }).concat(fabrics.map(function(f) { return f.producer; })).filter(Boolean))).sort(function(a, b) { return a.localeCompare(b, "pl"); });
  var q = search.trim().toLowerCase();
  var shown = catItems.filter(function(x) {
    if (fProd.length && fProd.indexOf(producerOf(x)) < 0) return false;
    if (!q) return true;
    return [x.product, x.name, x.color, producerOf(x), x.notes].join(" ").toLowerCase().indexOf(q) >= 0;
  });

  // Zaznaczony element: dla szyn to grupa zawierająca zapamiętane id
  var selected = null;
  if (selId) {
    for (var i = 0; i < items.length && !selected; i++) if (items[i].ids.indexOf(selId) >= 0) selected = items[i];
  }

  function select(it) {
    if (selected && it && selected.key === it.key) return;
    setSelId(it ? it.ids[0] : null);
  }
  function goCat(id) { select(null); setActiveCat(id); setFProd([]); setSearch(""); }

  function addNew() {
    var op = catDef.src === "rail"
      ? sbApi.addRailScrap({ length_cm: 0, rail_type: "KS", color: "", notes: "" })
      : sbApi.addWarehouseItem({ category: catDef.newCat, name: "", product: "", quantity: catDef.id === "tkaniny" ? 0 : 1,
          unit: catDef.id === "tkaniny" ? "m²" : "szt", unit_kind: "szt" });
    op.then(function(res) {
      var row = Array.isArray(res) ? res[0] : res;
      return load().then(function() { if (row && row.id) setSelId(row.id); });
    }).catch(function(e) { setErr(dbError(e)); });
  }
  function handleDelete(it) {
    var label = (it.name || it.product || "pozycję") + (it.src === "rail" && it.ids.length > 1 ? " (" + it.ids.length + " szt.)" : "");
    if (!confirm("Usunąć „" + label + "”?")) return;
    (it.src === "rail" ? sbApi.deleteRailScraps(it.ids) : sbApi.deleteWarehouseItem(it.ids[0]))
      .then(function() { setSelId(null); return load(); })
      .catch(function(e) { alert("Błąd: " + e.message); });
  }
  // Zmiana zapisana w bazie — aktualizujemy tylko stan lokalny, bez przeładowania (nie gubi fokusu w polach)
  function patched(id, payload) {
    setWhRows(function(prev) { return prev.map(function(r) { return r.id === id ? Object.assign({}, r, payload) : r; }); });
  }

  var nav = ce(CatList, { title: "Magazyn", value: activeCat, onChange: goCat,
    items: CATS.map(function(c) { return { id: c.id, label: c.label, count: counts[c.id] || 0 }; }) });

  var cols = COLS[activeCat];
  var TH = { fontSize: 11, fontWeight: 700, color: "var(--t2)", textTransform: "uppercase", letterSpacing: "0.06em", textAlign: "left",
    padding: "8px 12px", borderBottom: "1.5px solid var(--bd2)", whiteSpace: "nowrap", background: "var(--bg)" };
  var TD = { padding: "10px 12px", borderBottom: "1px solid var(--bd3)", verticalAlign: "top", fontSize: 13.5, color: "var(--t1)" };
  function cell(x, k) {
    var dash = ce("span", { style: { color: "var(--t3)" } }, "—");
    if (k === "product") return x.product || dash;
    if (k === "name") return ce("strong", null, x.name || ce("span", { style: { color: "var(--t3)", fontWeight: 500 } }, "(bez nazwy)"));
    if (k === "color") return x.color || dash;
    if (k === "producer") { var pr = producerOf(x); return pr ? (x.producer ? pr : ce("span", { style: { color: "var(--t2)", fontStyle: "italic" }, title: "Z katalogu" }, pr)) : dash; }
    if (k === "w") return fmtCm(x.w);
    if (k === "h") return fmtCm(x.h);
    if (k === "len") return x.len ? fmtCm(x.len) : dash;
    if (k === "qty") return x.qty == null ? dash : x.qty;
    if (k === "unit") return fmtUnit(x);
    if (k === "notes") return x.notes ? ce("span", { style: { color: "var(--t2)", fontSize: 12.5 } }, x.notes) : dash;
    return "";
  }
  var numCols = { w: 1, h: 1, len: 1, qty: 1, unit: 1 };

  return ce("div", { style: { padding: "0 4px" } },
    ce(PageHeader, { icon: "📦", title: "Magazyn",
      subtitle: "Ścinki tkanin i pozostałe zapasy",
      actions: [ce(Btn, { key: "add", variant: "primary", icon: "+", onClick: addNew }, "Dodaj pozycję")] }),

    ce(SplitView, { nav: nav },
      ce("div", { className: "pd-edit-split" },
        ce("div", { className: "pd-edit-main" },
          ce("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, marginBottom: 12 } },
            ce("input", { value: search, onChange: function(e) { setSearch(e.target.value); }, placeholder: "🔍 Szukaj w kategorii „" + catDef.label + "”…",
              style: Object.assign({}, S.input, { flex: "1 1 200px", width: "auto", padding: "9px 14px", fontSize: 14 }) }),
            producers.length > 1 && ce(FilterMenu, { label: "Producent", valueLabel: fProd.length ? fProd.join(", ") : "wszyscy", active: fProd.length > 0, multi: true,
              items: producers.map(function(pr) { return { key: pr, label: pr, count: catItems.filter(function(x) { return x.producer === pr; }).length, active: fProd.indexOf(pr) >= 0 }; }),
              onPick: function(it) { setFProd(fProd.indexOf(it.key) >= 0 ? fProd.filter(function(x) { return x !== it.key; }) : fProd.concat([it.key])); } }),
            fProd.map(function(pr) { return ce(FilterTag, { key: pr, label: pr, onClear: function() { setFProd(fProd.filter(function(x) { return x !== pr; })); } }); })),

          err && ce("div", { style: { background: "var(--red-l)", border: "1px solid var(--red-border)", borderRadius: 10, padding: 12, fontSize: 13, color: "var(--red)", marginBottom: 12 } }, err),
          loading && ce("div", { style: { textAlign: "center", padding: "50px 0", color: "var(--t2)" } }, "⏳ Ładowanie…"),

          !loading && shown.length === 0 && ce("div", { style: { textAlign: "center", padding: "40px 0", color: "var(--t2)" } },
            ce("div", { style: { fontSize: 32, marginBottom: 8 } }, catItems.length === 0 ? "📭" : "🔍"),
            ce("div", { style: { fontSize: 14, fontWeight: 600, color: "var(--t1)" } }, catItems.length === 0 ? "Brak pozycji w tej kategorii" : "Brak pasujących pozycji"),
            catItems.length === 0 && ce("div", { style: { marginTop: 10 } }, ce(Btn, { variant: "outline", icon: "+", onClick: addNew }, "Dodaj pierwszą pozycję"))),

          !loading && shown.length > 0 && ce("div", { className: "pd-table-wrap", style: { border: "1px solid var(--bd3)", borderRadius: 14, background: "var(--bg2)" } },
            ce("table", { style: { width: "100%", borderCollapse: "collapse", minWidth: 640 } },
              ce("thead", null, ce("tr", null, cols.map(function(c) {
                return ce("th", { key: c[0], style: Object.assign({}, TH, numCols[c[0]] ? { textAlign: "right" } : null) }, c[1]);
              }))),
              ce("tbody", null, shown.map(function(x) {
                var on = selected && selected.key === x.key;
                return ce("tr", { key: x.key, onClick: function() { select(x); }, "aria-selected": !!on,
                  style: { cursor: "pointer", background: on ? "var(--violet-l)" : "transparent" } },
                  cols.map(function(c) {
                    return ce("td", { key: c[0], style: Object.assign({}, TD, numCols[c[0]] ? { textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" } : null, c[0] === "notes" ? { maxWidth: 220 } : null) }, cell(x, c[0]));
                  }));
              }))))
        ),

        selected && ce(ItemEditor, { key: selected.ids[0], item: selected, fabrics: fabrics, producers: allProducers,
          onClose: function() { select(null); }, onDelete: handleDelete, onPatched: patched, onChanged: load })
      )
    )
  );
}
