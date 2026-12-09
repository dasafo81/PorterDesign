import React, { useState, useEffect } from 'react';
import { sbApi } from '../lib/supabase.js';
import { ModalCatalogImport } from './ModalCatalogImport.jsx';
import { CATALOG_GROUPS } from '../lib/catalogImport.js';
import {
  FABRICS, primeFabricOverrides, classifyFabricComposition, classifyFabricBlackout,
  getFabricProducerNotes, isHighFabric, HIGH_FABRIC_MIN_CM, HIGH_FABRIC_TAG, getFabricEquivalents, TAPETY, RS_MOTORS, RS_REMOTES, KN_LIST, KN_PILOTY,
  PRESTIGE_PILOTY, PRESTIGE_CENTRALKI, RRZ_SOMFY_ACC, RRZ_PREMIUM_ACC,
  KD_AKCESORIA, RS_MASKS, PRICE_LISTS, hasBuiltinCatalog, SEWING_HOUSES,
  SHUTTLE_STEROWANIE, SHUTTLE_DOPLATY, SHUTTLE_UCHWYTY, SHUTTLE_MULT
} from '../constants/data.js';
import { S, Btn, Panel, PageHeader, TabBar, FilterMenu, FilterTag, CatList, SplitView } from './ui.jsx';
const ce = React.createElement;

var inp = Object.assign({}, S.input, { fontSize: 13, padding: "9px 12px" });




// ── Zakładka: Cenniki dostawców (import CSV/XLSX) ───────────────────────────
function TabSupplierLists(p) {
  var sDb = useState([]); var dbLists = sDb[0]; var setDbLists = sDb[1];
  var sImp = useState(false); var showImport = sImp[0]; var setShowImport = sImp[1];
  function reloadLists() { sbApi.getPriceLists().then(function(d) { setDbLists(d || []); }).catch(function() {}); }
  useEffect(function() { reloadLists(); }, []);
  // Wbudowane cenniki Porter tylko z flaga builtin_catalog; reszta to cenniki tenanta z bazy (import CSV/XLSX).
  var lists = (hasBuiltinCatalog() ? PRICE_LISTS : []).concat(dbLists.map(function(l) { return { id: l.id, title: l.title, rows: l.rows || [], dbId: l.id }; }));
  var s1 = useState(null); var activeId = s1[0]; var setActiveId = s1[1];
  var active = lists.find(function(pl) { return pl.id === activeId; }) || lists[0];
  function removeList(l) {
    if (!confirm("Usun\u0105\u0107 cennik \u201E" + l.title + "\u201C?")) return;
    sbApi.deletePriceList(l.dbId).then(reloadLists).catch(function(e) { alert("B\u0142\u0105d: " + e.message); });
  }

  var pillBase   = { padding: "6px 14px", borderRadius: 20, fontSize: 12, fontWeight: 500, cursor: "pointer", border: "0.5px solid var(--bd2)", background: "var(--bg2)", color: "var(--t2)" };
  var pillActive = Object.assign({}, pillBase, { background: "#EEEDFE", borderColor: "#AFA9EC", color: "#3C3489" });

  return ce("div", null,
    ce("div", { style: { marginBottom: 12 } },
      ce("div", { style: { fontSize: 15, fontWeight: 700, color: "var(--t1)" } }, "\uD83D\uDCB0 Cenniki"),
      ce("div", { style: { fontSize: 12, color: "var(--t2)", marginTop: 2 } },
        lists.length + " cennik" + (lists.length === 1 ? "" : "i")),
      ce("button", { onClick: function() { setShowImport(true); },
        style: { marginTop: 8, padding: "8px 14px", borderRadius: 10, border: "1.5px solid var(--violet)", background: "transparent", color: "var(--violet)", fontWeight: 700, fontSize: 12.5, cursor: "pointer" } },
        "\uD83D\uDCE5 Importuj cennik (CSV/XLSX)")
    ),
    showImport && ce(ModalCatalogImport, { mode: "services", onClose: function() { setShowImport(false); }, onDone: reloadLists }),

    lists.length > 1 && ce("div", { style: { display: "flex", gap: 6, marginBottom: 14, flexWrap: "wrap" } },
      lists.map(function(pl) {
        return ce("button", { key: pl.id, onClick: function() { setActiveId(pl.id); }, style: activeId === pl.id ? pillActive : pillBase }, pl.title);
      })
    ),

    !active && ce("div", { style: { color: "var(--t2)", fontSize: 13, padding: "20px 0" } }, "Brak cennik\u00f3w \u2014 zaimportuj pierwszy z pliku CSV/XLSX."),

    active && ce("div", null,
      ce("div", { style: { fontSize: 13, fontWeight: 700, color: "var(--t1)", marginBottom: 8, display: "flex", justifyContent: "space-between", alignItems: "center" } }, active.title,
        active.dbId && ce("button", { onClick: function() { removeList(active); }, style: { background: "none", border: "none", color: "#dc2626", cursor: "pointer", fontSize: 12, fontWeight: 600 } }, "\uD83D\uDDD1 Usu\u0144")),
      ce("div", { style: { border: "0.5px solid var(--bd2)", borderRadius: 12, overflow: "hidden" } },
        ce("table", { style: { width: "100%", borderCollapse: "collapse" } },
          ce("thead", null,
            ce("tr", null,
              ce("th", { style: { padding: "8px 12px", background: "var(--bg2)", borderBottom: "0.5px solid var(--bd2)", fontSize: 11, fontWeight: 700, color: "var(--t2)", textAlign: "left", textTransform: "uppercase", letterSpacing: ".05em" } }, "Us\u0142uga"),
              ce("th", { style: { padding: "8px 12px", background: "var(--bg2)", borderBottom: "0.5px solid var(--bd2)", fontSize: 11, fontWeight: 700, color: "var(--t2)", textAlign: "right", textTransform: "uppercase", letterSpacing: ".05em" } }, "Cena netto"),
              ce("th", { style: { padding: "8px 12px", background: "var(--bg2)", borderBottom: "0.5px solid var(--bd2)", fontSize: 11, fontWeight: 700, color: "var(--t2)", textAlign: "right", textTransform: "uppercase", letterSpacing: ".05em" } }, "Cena dla klienta")
            )
          ),
          ce("tbody", null,
            active.rows.map(function(r, i) {
              return ce("tr", { key: i, style: { background: i % 2 === 0 ? "var(--bg)" : "var(--bg2)" } },
                ce("td", { style: { padding: "8px 12px", borderBottom: "0.5px solid var(--bd3)", fontSize: 13, color: "var(--t1)" } }, r.service),
                ce("td", { style: { padding: "8px 12px", borderBottom: "0.5px solid var(--bd3)", fontSize: 13, color: "var(--t2)", textAlign: "right" } }, r.net),
                ce("td", { style: { padding: "8px 12px", borderBottom: "0.5px solid var(--bd3)", fontSize: 13, fontWeight: 700, color: "var(--violet)", textAlign: "right" } }, r.client)
              );
            })
          )
        )
      )
    )
  );
}



// a RS_MOTORS/RS_REMOTES/RRZ_*_ACC/KD_AKCESORIA/FABRICS silnik bierze wprost —
// dlatego domyślnie 1 (parytet z wyceniarką). Zmień per grupa jeśli lista jest hurtowa.
var CATALOG_FACTOR = {
  tkaniny: 1, tapety: 1, silniki_shadow: 1, sterowanie_shadow: 1, silniki_karnisz: 1,
  piloty_karnisz: 1, prestige: 1, acc_somfy: 1, acc_premium: 1, uchwyty_kd: 1, maskownice: 1,
  shuttle: SHUTTLE_MULT
};
function fx(gid, price) {
  if (price == null) return null;
  var f = CATALOG_FACTOR[gid] != null ? CATALOG_FACTOR[gid] : 1;
  return Math.round(price * f * 100) / 100;
}
// Usługa szycia: własny układ pól (nazwa usługi, szwalnia, netto, brutto, jednostka)
var SVC_GROUP = "usluga_szycia";
var SVC_VAT = 1.23;
var SVC_UNITS = ["z\u0142/mb", "z\u0142/szt", "z\u0142/m\u00b2", "z\u0142/godz", "z\u0142"];
// Krótka nazwa szwalni z listy SEWING_HOUSES ("TRINITAS — ul. ..." → "TRINITAS")
function sewingHouseNames() {
  return SEWING_HOUSES.map(function(h) { return String(h).split(" \u2014 ")[0].trim(); }).filter(Boolean);
}
function round2(v) { return Math.round(v * 100) / 100; }
function fmtPrice(v) { return v == null ? "\u2014" : (Math.round(v * 100) / 100).toString().replace(".", ","); }

// ── Katalog: pozycje bazowe ze stałych data.js ───────────────────────────────
// Tenant bez config.builtin_catalog dostaje same grupy, bez wbudowanych pozycji Porter Design.
function buildBaseCatalog() {
  var full = hasBuiltinCatalog();
  return buildFullBaseCatalog().map(function(g) {
    return full ? g : Object.assign({}, g, { items: [] });
  });
}
function buildFullBaseCatalog() {
  return [
    { id: "tkaniny", label: "Tkaniny", icon: "\uD83E\uDDF5", tracksHeight: true,
      items: FABRICS.map(function(f) {
        return { baseKey: "tkaniny::" + f.name, name: f.name, price: fx("tkaniny", f.brutto),
          unit: "z\u0142/mb", meta: f.prod || "", heightCm: f.width != null ? f.width : null,
          zakup: f.zakup != null ? f.zakup : null, sklad: f.sklad || "",
          belkowa: f.belkowa != null ? f.belkowa : null,
          gramatura: f.gramatura != null ? f.gramatura : null,
          kurczliwosc: f.kurczliwosc != null ? f.kurczliwosc : null,
          flameRetardant: !!f.flameRetardant, soundproof: !!f.soundproof };
      }) },
    { id: "tapety", label: "Tapety", icon: "\uD83C\uDFA8",
      items: TAPETY.map(function(t) {
        return { baseKey: "tapety::" + t.name, name: t.name, price: fx("tapety", t.brutto),
          unit: "z\u0142/" + t.jm, meta: "ARTE", collection: t.kolekcja || "", heightCm: null,
          zakup: t.zakup != null ? t.zakup : null, sklad: "" };
      }) },
    { id: "silniki_shadow", label: "Silniki \u2014 Roleta Shadow", icon: "\u2699\uFE0F",
      items: RS_MOTORS.map(function(m) {
        return { baseKey: "silniki_shadow::" + m.id, name: m.label, price: fx("silniki_shadow", m.price),
          unit: "z\u0142", meta: "", note: m.type === "wire" ? "przewodowy" : "radiowy", heightCm: null };
      }) },
    { id: "sterowanie_shadow", label: "Sterowanie \u2014 Roleta Shadow", icon: "\uD83D\uDCE1",
      items: RS_REMOTES.map(function(r) {
        return { baseKey: "sterowanie_shadow::" + r.id, name: r.label, price: fx("sterowanie_shadow", r.price),
          unit: "z\u0142", meta: "", heightCm: null };
      }) },
    { id: "silniki_karnisz", label: "Silniki \u2014 Karnisz elektryczny", icon: "\u26A1",
      items: KN_LIST.map(function(m) {
        return { baseKey: "silniki_karnisz::" + m.v, name: m.l, price: fx("silniki_karnisz", m.cena),
          unit: "z\u0142", meta: "", note: m.power === "aku" ? "akumulator" : "230V", heightCm: null };
      }) },
    { id: "piloty_karnisz", label: "Piloty \u2014 Karnisz elektryczny", icon: "\uD83C\uDF9B\uFE0F",
      items: KN_PILOTY.filter(function(x) { return x.cena; }).map(function(x) {
        return { baseKey: "piloty_karnisz::" + x.v, name: x.l, price: fx("piloty_karnisz", x.cena),
          unit: "z\u0142", meta: "", heightCm: null };
      }) },
    { id: "prestige", label: "Automatyka \u2014 Karnisz Prestige", icon: "\u26A1",
      items: PRESTIGE_PILOTY.concat(PRESTIGE_CENTRALKI).filter(function(x) { return x.c; }).map(function(x) {
        return { baseKey: "prestige::" + x.v, name: x.l, price: fx("prestige", x.c),
          unit: "z\u0142", meta: "", heightCm: null };
      }) },
    { id: "shuttle", label: "Sterowanie i akcesoria \u2014 Karnisz Shuttle", icon: "\u26A1",
      items: SHUTTLE_STEROWANIE.concat(SHUTTLE_UCHWYTY).concat(SHUTTLE_DOPLATY).map(function(x) {
        return { baseKey: "shuttle::" + x.id, name: x.label, price: fx("shuttle", x.cena),
          unit: "z\u0142", meta: "", heightCm: null };
      }) },
    { id: "acc_somfy", label: "Akcesoria \u2014 Roleta rzymska (Somfy)", icon: "\uD83E\uDDF0", defProducer: "Somfy",
      items: RRZ_SOMFY_ACC.map(function(a) {
        return { baseKey: "acc_somfy::" + a.id, name: a.label, price: fx("acc_somfy", a.price),
          unit: "z\u0142", meta: "", heightCm: null };
      }) },
    { id: "acc_premium", label: "Akcesoria \u2014 Roleta rzymska (Premium Line)", icon: "\uD83E\uDDF0",
      items: RRZ_PREMIUM_ACC.map(function(a) {
        return { baseKey: "acc_premium::" + a.id, name: a.label, price: fx("acc_premium", a.price),
          unit: "z\u0142", meta: "", heightCm: null };
      }) },
    { id: "uchwyty_kd", label: "Uchwyty i akcesoria \u2014 Karnisz dekoracyjny", icon: "\uD83D\uDD29",
      items: KD_AKCESORIA.map(function(a) {
        return { baseKey: "uchwyty_kd::" + a.id, name: a.label, price: fx("uchwyty_kd", a.cena),
          unit: "z\u0142", meta: "", heightCm: null };
      }) },
    { id: "maskownice", label: "Maskownice \u2014 Roleta Shadow", icon: "\uD83E\uDDF1",
      items: Object.keys(RS_MASKS).map(function(k) {
        var lbl = { oval: "Owalna", kwadro: "Kwadratowa", cube: "Cube" }[k] || k;
        return { baseKey: "maskownice::" + k, name: lbl, price: fx("maskownice", RS_MASKS[k]),
          unit: "z\u0142", meta: "", heightCm: null };
      }) },
    // Grupy bez pozycji bazowych — same produkty własne (dodawane ręcznie lub importem)
    { id: "szyny", label: "Szyny", icon: "\uD83D\uDCCF", items: [] },
    { id: "karnisze_dek", label: "Karnisze dekoracyjne", icon: "\uD83C\uDFAD", items: [] },
    { id: "karnisze_el", label: "Karnisze elektryczne", icon: "\u26A1", items: [] },
    { id: "rolety_rz", label: "Rolety rzymskie \u2014 mechanizmy", icon: "\uD83E\uDDF0", items: [] },
    { id: "dywany", label: "Dywany", icon: "\uD83E\uDE9F", items: [] },
    { id: "usluga_szycia", label: "Us\u0142uga szycia", icon: "\uD83E\uDDF5", items: [] },
    { id: "inne", label: "Inne / w\u0142asne", icon: "\uD83D\uDCE6", tracksHeight: false, items: [] }
  ];
}

// ── Katalog: scalenie bazy z nadpisaniami i produktami własnymi z Supabase ────
function mergeCatalog(baseGroups, rows) {
  var ovByKey = {}, customByGroup = {};
  (rows || []).forEach(function(r) {
    if (r.base_key) ovByKey[r.base_key] = r;
    else (customByGroup[r.group_id] = customByGroup[r.group_id] || []).push(r);
  });
  return baseGroups.map(function(g) {
    var items = g.items.map(function(it) {
      var o = ovByKey[it.baseKey];
      return {
        rowId: o ? o.id : null, baseKey: it.baseKey, groupId: g.id, isBase: true,
        overridden: !!o,
        name:     o && o.name != null      ? o.name      : it.name,
        price:    o && o.price != null     ? o.price     : it.price,
        unit:     o && o.unit              ? o.unit      : it.unit,
        meta:     o && o.meta != null      ? o.meta      : it.meta,
        collection: it.collection || "",
        heightCm: o && o.height_cm != null ? o.height_cm : it.heightCm,
        zakup:    o && o.purchase_price != null ? o.purchase_price : it.zakup,
        sklad:    o && o.composition != null ? o.composition : it.sklad,
        belkowa:  o && o.belka_price != null ? o.belka_price : it.belkowa,
        gramatura:o && o.weight_gsm != null ? o.weight_gsm : it.gramatura,
        kurczliwosc: o && o.shrinkage_pct != null ? o.shrinkage_pct : it.kurczliwosc,
        flameRetardant: o && o.flame_retardant != null ? !!o.flame_retardant : !!it.flameRetardant,
        soundproof:     o && o.soundproof != null      ? !!o.soundproof      : !!it.soundproof,
        hasSample:      o ? !!o.has_sample : false,
        bestseller: o ? !!o.bestseller : false,
        welur:      o ? !!o.welur : false,
        basic:      o ? !!o.basic : false,
        podszewka:  o ? !!o.podszewka : false,
        is3d:       o ? !!o.is_3d : false,
        thermal:    o ? !!o.thermal : false,
        pattern:    o ? !!o.pattern : false,
        gloss:      o ? !!o.gloss : false,
        polprzezierne: o ? !!o.polprzezierne : false,
        transparentne: o ? !!o.transparentne : false,
        recykling:     o ? !!o.recykling : false,
        tapicerska:    o ? !!o.tapicerska : false,
        note: it.note || "",
        hidden:   o ? !!o.hidden : false
      };
    }).filter(function(m) { return !m.hidden; });
    (customByGroup[g.id] || []).forEach(function(c) {
      if (c.hidden) return;
      items.push({ rowId: c.id, baseKey: null, groupId: g.id, isBase: false, overridden: false,
        name: c.name, price: c.price, unit: c.unit || "z\u0142", meta: c.meta || "", heightCm: c.height_cm,
        zakup: c.purchase_price, sklad: c.composition || "", belkowa: c.belka_price,
        gramatura: c.weight_gsm != null ? c.weight_gsm : null,
        kurczliwosc: c.shrinkage_pct != null ? c.shrinkage_pct : null,
        flameRetardant: !!c.flame_retardant, soundproof: !!c.soundproof, hasSample: !!c.has_sample,
        bestseller: !!c.bestseller, welur: !!c.welur, basic: !!c.basic, podszewka: !!c.podszewka, is3d: !!c.is_3d,
        thermal: !!c.thermal, pattern: !!c.pattern, gloss: !!c.gloss, polprzezierne: !!c.polprzezierne,
        transparentne: !!c.transparentne, recykling: !!c.recykling, tapicerska: !!c.tapicerska, note: "" });
    });
    items.forEach(function(m) {
      // Producent: wpis ręczny, a gdy pusty — domyślny producent grupy (np. Somfy)
      m.producer = (m.meta || g.defProducer || "").trim();
      m.groupLabel = g.label;
      m.detail = m.heightCm != null ? (m.heightCm + " cm") : null;
      m.gramaturaLabel = m.gramatura != null ? (m.gramatura + " g/m\u00b2") : null;
      m.kurczliwoscLabel = m.kurczliwosc != null ? ("kurcz. " + String(m.kurczliwosc).replace(".", ",") + "%") : null;
      m.warn = (g.tracksHeight && m.heightCm == null) ? "brak wysoko\u015bci" : null;
      // Pozostałe braki danych (poza wysokością) — tylko tkaniny
      m.missing = [];
      if (g.id === "tkaniny") {
        if (m.price == null || m.price === "") m.missing.push("cena");
        if (m.zakup == null || m.zakup === "") m.missing.push("zakup");
        if (!m.sklad) m.missing.push("sklad");
        if (m.gramatura == null) m.missing.push("gramatura");
        if (!m.producer) m.missing.push("producent");
      }
      // Kategoria składu (Naturalne / Semi-Natural) + tagi filtrowania — dotyczy tylko tkanin
      m.compositionCategory = g.id === "tkaniny" ? classifyFabricComposition(m.sklad) : null;
      // Zaciemnienie czytamy z nazwy, "wysokość" — z szerokości beli (heightCm).
      // Obie kategorie są wyliczane, więc działają też dla tkanin własnych i nadpisań
      // bez żadnej dodatkowej kolumny w bazie.
      m.blackoutCategory = g.id === "tkaniny" ? classifyFabricBlackout(m.name) : null;
      m.isHighFabric = g.id === "tkaniny" && isHighFabric(m.heightCm);
      var tags = [];
      if (m.compositionCategory) tags.push(m.compositionCategory);
      if (m.blackoutCategory) tags.push(m.blackoutCategory);
      if (m.isHighFabric) tags.push(HIGH_FABRIC_TAG);
      if (m.flameRetardant) tags.push("Trudnopalne");
      if (m.soundproof) tags.push("D\u017Awi\u0119koszczelne");
      if (m.thermal) tags.push("Termiczne");
      if (m.bestseller) tags.push("Bestseller");
      if (m.welur) tags.push("Welur");
      if (m.basic) tags.push("Basic");
      if (m.polprzezierne) tags.push("P\u00f3\u0142przezierne");
      if (m.transparentne) tags.push("Transparentne");
      if (m.recykling) tags.push("Recykling");
      if (m.tapicerska) tags.push("Tapicerska");
      if (m.podszewka) tags.push("Podszewka");
      if (m.is3d) tags.push("3D");
      if (m.pattern) tags.push("Wz\u00f3r");
      if (m.gloss) tags.push("B\u0142ysk");
      // Odpowiedniki (zamienniki innych producentów) — z FABRIC_EQUIV_GROUPS w data.js
      m.equivalents = g.id === "tkaniny" ? getFabricEquivalents(m.name) : [];
      if (m.equivalents.length) tags.push("Odpowiedniki");
      m.tags = tags;
    });
    return { id: g.id, label: g.label, icon: g.icon, tracksHeight: g.tracksHeight, defProducer: g.defProducer, items: items };
  });
}

// ── Modal: dodaj / edytuj pozycję katalogu ───────────────────────────────────
function ModalCatalogItem(p) {
  var it = p.item || {};
  var isBase = !!it.baseKey;
  var hasRow = !!it.rowId;
  var sG = useState(it.groupId || "inne");                    var grp = sG[0];    var setGrp = sG[1];
  var sN = useState(it.name || "");                           var name = sN[0];   var setName = sN[1];
  var sP = useState(it.price != null ? String(it.price) : ""); var price = sP[0]; var setPrice = sP[1];
  var sU = useState(it.unit || ((it.groupId || "inne") === SVC_GROUP ? "z\u0142/mb" : "z\u0142"));                    var unit = sU[0];   var setUnit = sU[1];
  var sM = useState(it.meta || "");                           var meta = sM[0];   var setMeta = sM[1];
  var sH = useState(it.heightCm != null ? String(it.heightCm) : ""); var height = sH[0]; var setHeight = sH[1];
  var sZ = useState(it.zakup != null ? String(it.zakup) : "");  var zakup = sZ[0]; var setZakup = sZ[1];
  var sBk = useState(it.belkowa != null ? String(it.belkowa) : ""); var belkowa = sBk[0]; var setBelkowa = sBk[1];
  var sK = useState(it.sklad || "");                            var sklad = sK[0]; var setSklad = sK[1];
  var sGr = useState(it.gramatura != null ? String(it.gramatura) : ""); var gram = sGr[0]; var setGram = sGr[1];
  var sKu = useState(it.kurczliwosc != null ? String(it.kurczliwosc) : ""); var kurcz = sKu[0]; var setKurcz = sKu[1];
  var sFR = useState(!!it.flameRetardant);                     var flame = sFR[0]; var setFlame = sFR[1];
  var sSP = useState(!!it.soundproof);                         var sound = sSP[0]; var setSound = sSP[1];
  var sTh = useState(!!it.thermal);                            var thermal = sTh[0]; var setThermal = sTh[1];
  var sHS = useState(!!it.hasSample);                          var sample = sHS[0]; var setSample = sHS[1];
  var sBs = useState(!!it.bestseller);                         var bestseller = sBs[0]; var setBestseller = sBs[1];
  var sWe = useState(!!it.welur);                              var welur = sWe[0]; var setWelur = sWe[1];
  var sBa = useState(!!it.basic);                              var basic = sBa[0]; var setBasic = sBa[1];
  var sPo = useState(!!it.podszewka);                          var podszewka = sPo[0]; var setPodszewka = sPo[1];
  var s3d = useState(!!it.is3d);                               var is3d = s3d[0]; var setIs3d = s3d[1];
  var sWz = useState(!!it.pattern);                            var pattern = sWz[0]; var setPattern = sWz[1];
  var sBl = useState(!!it.gloss);                              var gloss = sBl[0]; var setGloss = sBl[1];
  var sPp = useState(!!it.polprzezierne);                      var polprz = sPp[0]; var setPolprz = sPp[1];
  var sTr = useState(!!it.transparentne);                      var transp = sTr[0]; var setTransp = sTr[1];
  var sRe = useState(!!it.recykling);                          var recykl = sRe[0]; var setRecykl = sRe[1];
  var sTa = useState(!!it.tapicerska);                         var tapic = sTa[0]; var setTapic = sTa[1];
  var sB = useState(false);                                   var busy = sB[0];   var setBusy = sB[1];
  var sE = useState("");                                      var formErr = sE[0]; var setFormErr = sE[1];

  // Podpowiedzi producenta: unikalne wartości "meta" już użyte w aktualnie wybranej grupie
  var activeGroupItems = (p.allGroups || []).find(function(g) { return g.id === grp; });
  var producerSuggestions = activeGroupItems
    ? Array.from(new Set(activeGroupItems.items.map(function(it) { return (it.meta || "").trim(); }).filter(Boolean))).sort()
    : [];
  var isSvc = grp === SVC_GROUP;
  if (isSvc) producerSuggestions = Array.from(new Set(sewingHouseNames().concat(producerSuggestions))).sort();

  // Lista kategorii do wyboru + grupa edytowanej pozycji (może być grupą podrzędną, np. piloty karniszy)
  var groupChoices = p.groups.slice();
  if (!groupChoices.some(function(g) { return g.id === grp; })) {
    var curG = (p.allGroups || []).find(function(g) { return g.id === grp; });
    groupChoices.push({ id: grp, label: curG ? curG.label : grp });
  }

  // Kategoria wg składu — wyliczana na żywo z pola "Skład" (Naturalne / Semi-Natural)
  var liveCategory = classifyFabricComposition(sklad);
  // Kategorie wyliczane z pozostałych pól: zaciemnienie z nazwy, wysokość z szerokości beli
  var liveBlackout = classifyFabricBlackout(name);
  var liveHigh = isHighFabric(num(height));

  function num(v) { return v === "" ? null : parseFloat(String(v).replace(",", ".")); }
  function body() {
    return { group_id: grp, name: name.trim(), price: num(price), unit: unit.trim() || "z\u0142",
      meta: meta.trim() || null, height_cm: num(height), purchase_price: num(zakup),
      belka_price: num(belkowa), composition: sklad.trim() || null, weight_gsm: num(gram),
      flame_retardant: flame, soundproof: sound };
  }
  // has_sample / shrinkage_pct wysyłamy tylko przy zmianie — zapis działa też przed migracjami 0043 / 0044
  function bodyFull() {
    var b = body();
    if (sample !== !!it.hasSample) b.has_sample = sample;
    var ku = num(kurcz);
    if (ku !== (it.kurczliwosc != null ? it.kurczliwosc : null)) b.shrinkage_pct = ku;
    if (bestseller !== !!it.bestseller) b.bestseller = bestseller;
    if (welur !== !!it.welur) b.welur = welur;
    if (basic !== !!it.basic) b.basic = basic;
    if (podszewka !== !!it.podszewka) b.podszewka = podszewka;
    if (is3d !== !!it.is3d) b.is_3d = is3d;
    if (thermal !== !!it.thermal) b.thermal = thermal;
    if (pattern !== !!it.pattern) b.pattern = pattern;
    if (gloss !== !!it.gloss) b.gloss = gloss;
    if (polprz !== !!it.polprzezierne) b.polprzezierne = polprz;
    if (transp !== !!it.transparentne) b.transparentne = transp;
    if (recykl !== !!it.recykling) b.recykling = recykl;
    if (tapic !== !!it.tapicerska) b.tapicerska = tapic;
    return b;
  }
  function save() {
    if (!name.trim()) { setFormErr(isSvc ? "Podaj nazw\u0119 us\u0142ugi." : "Podaj nazw\u0119 (kod/nazw\u0119 tkaniny) \u2014 pole \u201eProducent\u201d samo nie wystarczy."); return; }
    setFormErr("");
    setBusy(true);
    var op;
    if (hasRow) op = sbApi.updateCatalogItem(it.rowId, bodyFull());
    else if (isBase) op = sbApi.addCatalogItem(Object.assign({ base_key: it.baseKey }, bodyFull()));
    else op = sbApi.addCatalogItem(Object.assign({ base_key: null }, bodyFull()));
    op.then(function() { setBusy(false); p.onSave(); })
      .catch(function(e) { setBusy(false); setFormErr("B\u0142\u0105d zapisu: " + e.message); });
  }
  function resetBase() {
    if (!hasRow) return;
    setBusy(true);
    sbApi.deleteCatalogItem(it.rowId)
      .then(function() { setBusy(false); p.onSave(); })
      .catch(function(e) { setBusy(false); alert("B\u0142\u0105d: " + e.message); });
  }

  var lbl = { fontSize: 11, fontWeight: 700, color: "var(--t2)", textTransform: "uppercase", letterSpacing: "0.07em", marginBottom: 6 };
  return ce("div", { style: { position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 999, padding: 16 },
      onClick: function(e) { if (e.target === e.currentTarget) p.onClose(); } },
    ce("div", { style: { background: "var(--bg)", borderRadius: 16, padding: 24, width: "min(440px, 94vw)", maxHeight: "88vh", overflowY: "auto", border: "1px solid var(--bd2)", boxShadow: "0 12px 40px rgba(0,0,0,0.2)" } },
      ce("div", { style: { fontSize: 15, fontWeight: 700, color: "var(--t1)", marginBottom: 4 } },
        hasRow ? "Edytuj pozycj\u0119" : (isBase ? "Edytuj pozycj\u0119 bazow\u0105" : "Nowy produkt")),
      getFabricProducerNotes(meta) && ce("div", { style: { fontSize: 11.5, color: "var(--t2)", lineHeight: 1.5, background: "var(--bg2)", border: "1px solid var(--bd2)", borderRadius: 8, padding: "8px 10px", marginBottom: 14 } },
        ce("div", { style: { fontWeight: 700, color: "#b45309", marginBottom: 2 } }, "\u26A0\uFE0F Uwagi dostawcy \u2014 " + meta),
        getFabricProducerNotes(meta).map(function(x, i) { return ce("div", { key: i }, "\u2022 " + x); })),
      isBase && ce("div", { style: { fontSize: 11, color: "var(--t2)", marginBottom: 16 } },
        "Pozycja z cennika \u2014 zapis utworzy nadpisanie (orygina\u0142 pozostaje w kodzie)."),
      !isBase && ce("div", { style: { height: 12 } }),

      ce("div", { style: { marginBottom: 12 } },
        ce("div", { style: lbl }, "Kategoria"),
        ce("select", { value: grp, disabled: isBase, onChange: function(e) { setGrp(e.target.value); },
          style: Object.assign({}, inp, { opacity: isBase ? 0.6 : 1 }) },
          groupChoices.map(function(g) { return ce("option", { key: g.id, value: g.id }, g.label); }))
      ),
      ce("div", { style: { marginBottom: 12 } },
        ce("div", { style: lbl }, isSvc ? "Nazwa us\u0142ugi" : "Nazwa"),
        ce("input", { value: name, onChange: function(e) { setName(e.target.value); }, placeholder: isSvc ? "np. Szycie zas\u0142ony na tasiemce" : "", style: inp })
      ),
      isSvc && ce("div", { style: { marginBottom: 12 } },
        ce("div", { style: lbl }, "Szwalnia"),
        ce("input", { value: meta, onChange: function(e) { setMeta(e.target.value); }, placeholder: "np. TRINITAS", list: "catalog-meta-suggestions", style: inp }),
        ce("datalist", { id: "catalog-meta-suggestions" },
          producerSuggestions.map(function(m) { return ce("option", { key: m, value: m }); }))
      ),
      isSvc && ce("div", { style: { display: "flex", gap: 10, marginBottom: 20 } },
        ce("div", { style: { flex: 1 } },
          ce("div", { style: lbl }, "Cena netto"),
          ce("input", { value: zakup, inputMode: "decimal", placeholder: "np. 40",
            onChange: function(e) {
              var v = e.target.value; setZakup(v);
              var n = num(v); setPrice(n == null || isNaN(n) ? "" : String(round2(n * SVC_VAT)).replace(".", ","));
            }, style: inp })),
        ce("div", { style: { flex: 1 } },
          ce("div", { style: lbl }, "Cena brutto"),
          ce("input", { value: price, inputMode: "decimal", placeholder: "np. 49,20",
            onChange: function(e) {
              var v = e.target.value; setPrice(v);
              var n = num(v); setZakup(n == null || isNaN(n) ? "" : String(round2(n / SVC_VAT)).replace(".", ","));
            }, style: inp })),
        ce("div", { style: { flex: 1 } },
          ce("div", { style: lbl }, "Jednostka"),
          ce("input", { value: unit, onChange: function(e) { setUnit(e.target.value); }, list: "svc-unit-suggestions", style: inp }),
          ce("datalist", { id: "svc-unit-suggestions" }, SVC_UNITS.map(function(u) { return ce("option", { key: u, value: u }); })))
      ),
      !isSvc && ce("div", { style: { display: "flex", gap: 10, marginBottom: 12 } },
        ce("div", { style: { flex: 2 } },
          ce("div", { style: lbl }, "Cena detaliczna brutto"),
          ce("input", { value: price, onChange: function(e) { setPrice(e.target.value); }, placeholder: "np. 180", style: inp })),
        ce("div", { style: { flex: 1 } },
          ce("div", { style: lbl }, "Jedn."),
          ce("input", { value: unit, onChange: function(e) { setUnit(e.target.value); }, style: inp }))
      ),
      !isSvc && ce("div", { style: { marginBottom: 12 } },
        ce("div", { style: lbl }, "Wysoko\u015b\u0107 / parametr (cm)"),
        ce("input", { value: height, onChange: function(e) { setHeight(e.target.value); }, placeholder: "np. 300", style: inp })
      ),
      !isSvc && ce("div", { style: { display: "flex", gap: 10, marginBottom: 12 } },
        ce("div", { style: { flex: 1 } },
          ce("div", { style: lbl }, "Cena zakupu netto"),
          ce("input", { value: zakup, onChange: function(e) { setZakup(e.target.value); }, placeholder: "np. 93", style: inp })),
        ce("div", { style: { flex: 1 } },
          ce("div", { style: lbl }, "Cena zakupu hurt netto"),
          ce("input", { value: belkowa, onChange: function(e) { setBelkowa(e.target.value); }, placeholder: "np. 42.6", style: inp }))
      ),
      !isSvc && ce("div", { style: { marginBottom: 12 } },
        ce("div", { style: lbl }, "Sk\u0142ad"),
        ce("input", { value: sklad, onChange: function(e) { setSklad(e.target.value); }, placeholder: "np. 100% PES", style: inp }),
        grp === "tkaniny" && ce("div", { style: { fontSize: 11, color: "var(--t2)", marginTop: 5 } },
          "Kategoria (auto, wg sk\u0142adu): ",
          liveCategory ? ce("strong", { style: { color: "var(--t2)" } }, liveCategory) : "\u2014")
      ),
      grp === "tkaniny" && ce("div", { style: { fontSize: 11, color: "var(--t2)", marginTop: -4, marginBottom: 12 } },
        "Kategorie automatyczne: ",
        ce("strong", { style: { color: "var(--t2)" } },
          [liveBlackout, liveHigh ? HIGH_FABRIC_TAG : null].filter(Boolean).join(", ") || "\u2014"),
        ce("div", { style: { marginTop: 3 } },
          "Blackout / Dimout \u2014 z nazwy tkaniny \u00B7 \u201EWysokie\u201D \u2014 od " + HIGH_FABRIC_MIN_CM + " cm szeroko\u015bci beli")
      ),
      grp === "tkaniny" && ce("div", { style: { marginBottom: 12 } },
        ce("div", { style: lbl }, "Gramatura (g/m\u00b2) \u2014 opcjonalnie"),
        ce("input", { value: gram, onChange: function(e) { setGram(e.target.value); }, placeholder: "np. 280", style: inp })
      ),
      grp === "tkaniny" && ce("div", { style: { marginBottom: 12 } },
        ce("div", { style: lbl }, "Kurczliwo\u015b\u0107 (%) \u2014 opcjonalnie"),
        ce("input", { value: kurcz, onChange: function(e) { setKurcz(e.target.value); }, placeholder: "np. 2", inputMode: "decimal", style: inp })
      ),
      grp === "tkaniny" && ce("div", { style: { display: "flex", gap: 16, marginBottom: 16 } },
        ce("label", { style: { display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, color: "var(--t2)", cursor: "pointer" } },
          ce("input", { type: "checkbox", checked: flame, onChange: function(e) { setFlame(e.target.checked); }, style: { width: 15, height: 15 } }),
          "\uD83D\uDD25 Trudnopalna"),
        ce("label", { style: { display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, color: "var(--t2)", cursor: "pointer" } },
          ce("input", { type: "checkbox", checked: sound, onChange: function(e) { setSound(e.target.checked); }, style: { width: 15, height: 15 } }),
          "\uD83D\uDD07 D\u017Awi\u0119koszczelna"),
        ce("label", { style: { display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, color: "var(--t2)", cursor: "pointer" } },
          ce("input", { type: "checkbox", checked: thermal, onChange: function(e) { setThermal(e.target.checked); }, style: { width: 15, height: 15 } }),
          "\uD83C\uDF21\uFE0F Termiczna"),
        ce("label", { style: { display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, color: "var(--t2)", cursor: "pointer" } },
          ce("input", { type: "checkbox", checked: sample, onChange: function(e) { setSample(e.target.checked); }, style: { width: 15, height: 15 } }),
          "\u2705 Mamy pr\u00f3bnik")
      ),
      grp === "tkaniny" && ce("div", { style: { marginBottom: 16 } },
        ce("div", { style: lbl }, "Etykiety katalogowe"),
        ce("div", { style: { display: "flex", gap: 14, flexWrap: "wrap" } },
          [
            { st: bestseller, set: setBestseller, l: "\u2B50 Bestseller" },
            { st: welur,      set: setWelur,      l: "\uD83E\uDDF6 Welur" },
            { st: basic,      set: setBasic,      l: "\u25AB\uFE0F Basic" },
            { st: polprz,     set: setPolprz,     l: "\uD83E\uDE9F P\u00f3\u0142przezierna" },
            { st: transp,     set: setTransp,     l: "\uD83D\uDCA7 Transparentna" },
            { st: recykl,     set: setRecykl,     l: "\u267B\uFE0F Recykling" },
            { st: tapic,      set: setTapic,      l: "\uD83D\uDECB\uFE0F Tapicerska" },
            { st: podszewka,  set: setPodszewka,  l: "\uD83E\uDDF5 Podszewka" },
            { st: is3d,       set: setIs3d,       l: "\uD83E\uDDCA 3D" },
            { st: pattern,    set: setPattern,    l: "\uD83C\uDFA8 Wz\u00f3r" },
            { st: gloss,      set: setGloss,      l: "\u2728 B\u0142ysk" }
          ].map(function(o) {
            return ce("label", { key: o.l, style: { display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, color: "var(--t2)", cursor: "pointer" } },
              ce("input", { type: "checkbox", checked: o.st, onChange: function(e) { o.set(e.target.checked); }, style: { width: 15, height: 15 } }),
              o.l);
          })
        )
      ),
      !isSvc && ce("div", { style: { marginBottom: 20 } },
        ce("div", { style: lbl }, "Producent"),
        ce("input", { value: meta, onChange: function(e) { setMeta(e.target.value); }, placeholder: "np. MARGO TEXTIL", list: "catalog-meta-suggestions", style: inp }),
        ce("datalist", { id: "catalog-meta-suggestions" },
          producerSuggestions.map(function(m) { return ce("option", { key: m, value: m }); }))
      ),

      formErr && ce("div", { style: { background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: 8, padding: "8px 12px", fontSize: 12, color: "#b91c1c", marginBottom: 12 } }, formErr),

      ce("div", { style: { display: "flex", gap: 10 } },
        ce("button", { onClick: p.onClose, style: Object.assign({}, S.btnSecondary, { flex: 1, padding: 12 }) }, "Anuluj"),
        ce("button", { onClick: save, disabled: busy, style: Object.assign({}, S.btnPrimary, { flex: 2, padding: 12, opacity: busy ? 0.7 : 1 }) },
          busy ? "Zapisuj\u0119..." : "Zapisz")
      ),
      isBase && hasRow && ce("button", { onClick: resetBase, disabled: busy,
        style: { marginTop: 10, width: "100%", padding: 10, borderRadius: 10, border: "1.5px solid var(--bd2)", background: "transparent", color: "var(--t2)", fontSize: 12, fontWeight: 600, cursor: "pointer" } },
        "\u21BA Przywr\u00f3\u0107 warto\u015bci z cennika"),
      grp === "tkaniny" && (hasRow || isBase) && p.onDelete && ce("button", { onClick: function() { p.onDelete(it); }, disabled: busy,
        style: { marginTop: 10, width: "100%", padding: 10, borderRadius: 10, border: "1.5px solid rgba(220,38,38,0.3)", background: "rgba(220,38,38,0.06)", color: "#dc2626", fontSize: 12, fontWeight: 700, cursor: "pointer" } },
        "\uD83D\uDDD1 Usu\u0144 tkanin\u0119 z katalogu")
    )
  );
}

// Braki danych tkanin (klucze = wartości w m.missing, patrz mergeCatalog)
var MISSING_FIELDS = [
  { k: "sklad",     l: "Brak sk\u0142adu" },
  { k: "zakup",     l: "Brak ceny zakupu" },
  { k: "cena",      l: "Brak ceny sprzeda\u017cy" },
  { k: "gramatura", l: "Brak gramatury" },
  { k: "producent", l: "Brak producenta" }
];

// ── Zakładka: Produkty (dawny Katalog) ───────────────────────────────────────
// Lewa lista kategorii + tabela: Nazwa | Producent | Cena brutto | Cena netto | Cena belkowa netto.
// Kategorie to widok nad grupami katalogu (group_id w bazie bez zmian — nadpisania i produkty własne zostają).
var CAT_DEFS = [
  { id: "tkaniny",       label: "Tkaniny",                        groups: ["tkaniny"] },
  { id: "szyny",         label: "Szyny",                          groups: ["szyny"] },
  { id: "karnisze_dek",  label: "Karnisze dekoracyjne",           groups: ["karnisze_dek", "uchwyty_kd"] },
  { id: "karnisze_el",   label: "Karnisze elektryczne",           groups: ["karnisze_el", "silniki_karnisz", "piloty_karnisz", "prestige", "shuttle"] },
  { id: "rolety_rz",     label: "Rolety rzymskie — mechanizmy", groups: ["rolety_rz", "acc_somfy", "acc_premium"] },
  { id: "dywany",        label: "Dywany",                         groups: ["dywany"] },
  { id: "tapety",        label: "Tapety",                         groups: ["tapety"] },
  { id: "usluga_szycia", label: "Usługa szycia",             groups: ["usluga_szycia"] },
  // Pozycje, które nie mieszczą się w powyższych (widoczne tylko, gdy coś w nich jest)
  { id: "rolety_shadow", label: "Rolety Shadow",                  groups: ["silniki_shadow", "sterowanie_shadow", "maskownice"], onlyIfAny: true },
  { id: "inne",          label: "Inne / własne",             groups: ["inne"], onlyIfAny: true }
];

// Filtry tkanin: etykieta w menu → tag liczony w mergeCatalog. Wszystkie wybrane warunki zawężają wynik (AND).
var FILTER_RODZAJ = [
  { tag: "Półprzezierne", label: "Półprzezierne" },
  { tag: "Transparentne", label: "Transparentne" },
  { tag: "Blackout", label: "Blackout" },
  { tag: "Dimout", label: "Dimout" },
  { tag: HIGH_FABRIC_TAG, label: HIGH_FABRIC_TAG },
  { tag: "Recykling", label: "Recykling" },
  { tag: "Naturalne", label: "Natural" },
  { tag: "Semi-Natural", label: "Semi-natural" }
];
var FILTER_ZASTOSOWANIE = [
  { tag: "Podszewka", label: "Podszewka" },
  { tag: "Trudnopalne", label: "Trudnopalna" },
  { tag: "Dźwiękoszczelne", label: "Dźwiękoszczelna" },
  { tag: "Tapicerska", label: "Tapicerska" },
  { tag: "Termiczne", label: "Termiczna" }
];
var FILTER_INNE = ["Bestseller", "Welur", "Basic", "3D", "Wzór", "Błysk", "Odpowiedniki"];

var TAG_COLORS = {
  "Trudnopalne": "#dc2626", "Dźwiękoszczelne": "#0369a1", "Termiczne": "#c2410c", "Blackout": "#334155",
  "Dimout": "#7c3aed", "Bestseller": "#ea580c", "Welur": "#a21caf", "Basic": "#64748b", "Półprzezierne": "#0ea5e9",
  "Transparentne": "#06b6d4", "Tapicerska": "#9333ea", "Podszewka": "#0d9488", "3D": "#db2777", "Wzór": "#4f46e5",
  "Błysk": "#ca8a04", "Odpowiedniki": "#7c3aed"
};

var TH = { fontSize: 11, fontWeight: 700, color: "var(--t2)", textTransform: "uppercase", letterSpacing: "0.06em", textAlign: "left",
  padding: "8px 12px", borderBottom: "1.5px solid var(--bd2)", whiteSpace: "nowrap", background: "var(--bg)", position: "sticky", top: 0 };
var TD = { padding: "10px 12px", borderBottom: "1px solid var(--bd3)", verticalAlign: "top", fontSize: 13.5, color: "var(--t1)" };

function toggleIn(arr, key) { return arr.indexOf(key) >= 0 ? arr.filter(function(x) { return x !== key; }) : arr.concat([key]); }

function PriceCell(p) {
  return ce("td", { style: Object.assign({}, TD, { textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }) },
    p.value == null ? ce("span", { style: { color: "var(--t3)" } }, "—")
      : ce("span", null, fmtPrice(p.value), ce("span", { style: { fontSize: 11, color: "var(--t2)", marginLeft: 4 } }, p.unit || "zł")));
}

function TabCatalog(p) {
  var s0 = useState([]);    var rows = s0[0];    var setRows = s0[1];
  var s0b = useState(true); var loading = s0b[0]; var setLoading = s0b[1];
  var s0c = useState(null); var err = s0c[0];    var setErr = s0c[1];
  var s1 = useState("");    var search = s1[0];  var setSearch = s1[1];
  var s2 = useState(false); var onlyNoH = s2[0]; var setOnlyNoH = s2[1];
  var s2b = useState(null); var missingFilter = s2b[0]; var setMissingFilter = s2b[1]; // null | klucz z MISSING_FIELDS
  var s3 = useState(null);  var editItem = s3[0]; var setEditItem = s3[1];
  var s4 = useState("tkaniny"); var activeCat = s4[0]; var setActiveCat = s4[1];
  var sFR = useState([]);   var fRodzaj = sFR[0]; var setFRodzaj = sFR[1];
  var sFZ = useState([]);   var fZast = sFZ[0];   var setFZast = sFZ[1];
  var sFI = useState([]);   var fInne = sFI[0];   var setFInne = sFI[1];
  var sFP = useState([]);   var fProd = sFP[0];   var setFProd = sFP[1];
  var s4c = useState(null); var activeColl = s4c[0]; var setActiveColl = s4c[1];
  var s4e = useState(null); var equivModal = s4e[0]; var setEquivModal = s4e[1]; // nazwa tkaniny lub null
  var s4d = useState(null); var sampleFilter = s4d[0]; var setSampleFilter = s4d[1]; // null | "yes" | "no"
  var s4f = useState(false); var showHidden = s4f[0]; var setShowHidden = s4f[1];
  var s4i = useState(false); var showImport = s4i[0]; var setShowImport = s4i[1];

  function reload() {
    setLoading(true);
    sbApi.getCatalogItems()
      .then(function(d) { setRows(d || []); primeFabricOverrides(d || []); setLoading(false); })
      .catch(function(e) { setErr(e.message); setLoading(false); });
  }
  useEffect(function() { reload(); }, []);

  // Wstawia/aktualizuje wiersz catalog_items w stanie bez przeładowania listy
  // i odświeża cache tkanin, żeby zmiana od razu działała w wycenach (FabPicker).
  function applyRow(rowId, res, patch) {
    var row = Array.isArray(res) ? res[0] : res;
    setRows(function(prev) {
      var next = rowId
        ? prev.map(function(x) { return x.id === rowId ? Object.assign({}, x, row || patch) : x; })
        : (row ? prev.concat([row]) : prev);
      primeFabricOverrides(next);
      return next;
    });
    if (!row && !rowId) reload();
  }

  // Tkaniny: usunięcie = ukrycie (hidden). Znikają z katalogu i z wyboru w wycenach,
  // a istniejące wyceny z tą tkaniną liczą się dalej (getFabricEffective ich nie filtruje).
  // Pozycja z cennika bez nadpisania dostaje wiersz z base_key + hidden; flagi
  // trudnopalna/dźwiękoszczelna kopiujemy (default false w bazie), jak w toggleSample.
  // Produkty własne spoza tkanin — trwałe usunięcie wiersza, jak dotychczas.
  function handleDelete(it) {
    var isFab = it.groupId === "tkaniny";
    if (!isFab) {
      if (!it.rowId || it.isBase) return;
      if (!confirm("Usunąć „" + it.name + "“?")) return;
      sbApi.deleteCatalogItem(it.rowId)
        .then(function() { setRows(function(prev) { return prev.filter(function(x) { return x.id !== it.rowId; }); }); })
        .catch(function(e) { alert("Błąd: " + e.message); });
      return;
    }
    if (!confirm("Usunąć tkaninę „" + it.name + "“ z katalogu?\n\nZniknie z katalogu i z wyboru tkanin w wycenach. Istniejące wyceny z tą tkaniną się nie zmienią. Można ją przywrócić z listy „Usunięte“.")) return;
    var op = it.rowId
      ? sbApi.updateCatalogItem(it.rowId, { hidden: true })
      : sbApi.addCatalogItem({ base_key: it.baseKey, group_id: it.groupId, name: it.name, hidden: true,
          flame_retardant: !!it.flameRetardant, soundproof: !!it.soundproof });
    op.then(function(res) { applyRow(it.rowId, res, { hidden: true }); setEditItem(null); })
      .catch(function(e) { alert("Błąd usuwania: " + e.message + (/hidden/.test(e.message) ? "\n\nUruchom migrację 0046 w Supabase." : "")); });
  }

  function handleRestore(row) {
    sbApi.updateCatalogItem(row.id, { hidden: false })
      .then(function(res) { applyRow(row.id, res, { hidden: false }); })
      .catch(function(e) { alert("Błąd przywracania: " + e.message); });
  }

  // Szybkie odhaczenie próbnika z wiersza (bez otwierania formularza).
  // Pozycja bazowa bez nadpisania dostaje nowy wiersz z samym base_key + flagą;
  // flagi trudnopalna/dźwiękoszczelna kopiujemy, bo kolumny mają default false
  // i nadpisałyby wartości z cennika. Reszta pól = null → dziedziczona z bazy.
  function toggleSample(it) {
    var v = !it.hasSample;
    var op = it.rowId
      ? sbApi.updateCatalogItem(it.rowId, { has_sample: v })
      : sbApi.addCatalogItem({ base_key: it.baseKey, group_id: it.groupId, name: it.name, has_sample: v,
          flame_retardant: !!it.flameRetardant, soundproof: !!it.soundproof });
    op.then(function(res) {
      var row = Array.isArray(res) ? res[0] : res;
      setRows(function(prev) {
        if (it.rowId) return prev.map(function(x) { return x.id === it.rowId ? Object.assign({}, x, row || { has_sample: v }) : x; });
        return row ? prev.concat([row]) : prev;
      });
      if (!row && !it.rowId) reload();
    }).catch(function(e) { alert("Błąd zapisu próbnika: " + e.message); });
  }

  var baseGroups = buildBaseCatalog();
  var groups = mergeCatalog(baseGroups, rows);
  var groupById = {};
  groups.forEach(function(g) { groupById[g.id] = g; });

  // Kategorie widoczne w liście po lewej (z pozycjami z ich grup)
  var cats = CAT_DEFS.map(function(def) {
    var items = [];
    def.groups.forEach(function(gid) { if (groupById[gid]) items = items.concat(groupById[gid].items); });
    return { id: def.id, label: def.label, groups: def.groups, items: items, onlyIfAny: def.onlyIfAny };
  }).filter(function(c) { return !c.onlyIfAny || c.items.length > 0; });
  var cat = cats.find(function(c) { return c.id === activeCat; }) || cats[0];
  var isFabCat = cat.id === "tkaniny";
  var isSvcCat = cat.id === SVC_GROUP;
  var fabG = groupById["tkaniny"];

  // Wybór kategorii w oknie dodawania: pierwsza grupa każdej kategorii
  var groupOpts = CAT_DEFS.map(function(def) { return { id: def.groups[0], label: def.label }; });

  var totalItems = cats.reduce(function(a, c) { return a + c.items.length; }, 0);
  var noHeightCount = fabG ? fabG.items.filter(function(it) { return it.warn; }).length : 0;
  var sampleCount = fabG ? fabG.items.filter(function(it) { return it.hasSample; }).length : 0;
  var noSampleCount = fabG ? fabG.items.length - sampleCount : 0;
  // Tkaniny usunięte (ukryte) — z cennika i własne
  var hiddenFabrics = rows.filter(function(r) {
    return r.hidden && (r.group_id === "tkaniny" || (r.base_key || "").indexOf("tkaniny::") === 0);
  }).map(function(r) {
    return { row: r, name: r.name || (r.base_key || "").slice(9), meta: r.meta || "", own: !r.base_key };
  }).sort(function(a, b) { return a.name.localeCompare(b.name, "pl"); });
  var missingCounts = fabG ? MISSING_FIELDS.map(function(f) {
    return { k: f.k, l: f.l, count: fabG.items.filter(function(it) { return (it.missing || []).indexOf(f.k) >= 0; }).length };
  }).filter(function(x) { return x.count > 0; }) : [];

  function goCat(id) {
    setActiveCat(id); setFRodzaj([]); setFZast([]); setFInne([]); setFProd([]); setActiveColl(null);
    setOnlyNoH(false); setSampleFilter(null); setMissingFilter(null); setShowHidden(false);
  }

  // Producenci i kolekcje w aktywnej kategorii
  var producers = Array.from(new Set(cat.items.map(function(it) { return it.producer; }).filter(Boolean))).sort(function(a, b) { return a.localeCompare(b, "pl"); });
  var collections = Array.from(new Set(cat.items.map(function(it) { return it.collection; }).filter(Boolean))).sort();
  var collFilter = activeColl && collections.indexOf(activeColl) >= 0 ? activeColl : null;
  function tagCount(tag) { return cat.items.filter(function(it) { return (it.tags || []).indexOf(tag) >= 0; }).length; }

  var q = search.trim().toLowerCase();
  var multiGroup = cat.groups.filter(function(gid) { return groupById[gid] && groupById[gid].items.length > 0; }).length > 1;
  var shown = cat.items.filter(function(it) {
    var tags = it.tags || [];
    if (onlyNoH && !it.warn) return false;
    if (missingFilter && (it.missing || []).indexOf(missingFilter) < 0) return false;
    if (fProd.length && fProd.indexOf(it.producer) < 0) return false;   // producenci: „lub” (jedna pozycja ma jednego producenta)
    if (collFilter && it.collection !== collFilter) return false;
    if (sampleFilter && (isFabCat ? (sampleFilter === "yes") !== !!it.hasSample : false)) return false;
    for (var i = 0; i < fRodzaj.length; i++) if (tags.indexOf(fRodzaj[i]) < 0) return false;
    for (var j = 0; j < fZast.length; j++) if (tags.indexOf(fZast[j]) < 0) return false;
    for (var k = 0; k < fInne.length; k++) if (tags.indexOf(fInne[k]) < 0) return false;
    if (q) return (it.name || "").toLowerCase().includes(q) || (it.producer || "").toLowerCase().includes(q) || (it.collection || "").toLowerCase().includes(q) || (it.note || "").toLowerCase().includes(q);
    return true;
  });

  // Status = niezależne flagi (można włączyć kilka naraz)
  var status = [];
  if (isFabCat) {
    if (noHeightCount > 0) status.push({ key: "noh", label: "Bez wysokości", icon: "⚠️", count: noHeightCount, active: onlyNoH, run: function() { setOnlyNoH(!onlyNoH); }, clear: function() { setOnlyNoH(false); } });
    status.push({ key: "smp-yes", label: "Mamy próbnik", icon: "✅", count: sampleCount, active: sampleFilter === "yes", run: function() { setSampleFilter(sampleFilter === "yes" ? null : "yes"); }, clear: function() { setSampleFilter(null); } });
    status.push({ key: "smp-no", label: "Bez próbnika", icon: "⬜", count: noSampleCount, active: sampleFilter === "no", run: function() { setSampleFilter(sampleFilter === "no" ? null : "no"); }, clear: function() { setSampleFilter(null); } });
    missingCounts.forEach(function(x) {
      status.push({ key: "m-" + x.k, label: x.l, icon: "⚠️", count: x.count, active: missingFilter === x.k, run: function() { setMissingFilter(missingFilter === x.k ? null : x.k); }, clear: function() { setMissingFilter(null); } });
    });
    if (hiddenFabrics.length > 0) status.push({ key: "hid", label: "Usunięte", icon: "🗑", count: hiddenFabrics.length, active: showHidden, run: function() { setShowHidden(!showHidden); }, clear: function() { setShowHidden(false); } });
  }
  var statusOn = status.filter(function(x) { return x.active; });

  var chips = [];
  if (q) chips.push({ key: "q", label: "Szukaj: " + search.trim(), clear: function() { setSearch(""); } });
  function labelOf(list, tag) { var f = list.find(function(x) { return x.tag === tag; }); return f ? f.label : tag; }
  fRodzaj.forEach(function(t) { chips.push({ key: "r-" + t, label: "Rodzaj: " + labelOf(FILTER_RODZAJ, t), clear: function() { setFRodzaj(fRodzaj.filter(function(x) { return x !== t; })); } }); });
  fZast.forEach(function(t) { chips.push({ key: "z-" + t, label: "Zastosowanie: " + labelOf(FILTER_ZASTOSOWANIE, t), clear: function() { setFZast(fZast.filter(function(x) { return x !== t; })); } }); });
  fInne.forEach(function(t) { chips.push({ key: "i-" + t, label: t, clear: function() { setFInne(fInne.filter(function(x) { return x !== t; })); } }); });
  fProd.forEach(function(t) { chips.push({ key: "p-" + t, label: (isSvcCat ? "Szwalnia: " : "Producent: ") + t, clear: function() { setFProd(fProd.filter(function(x) { return x !== t; })); } }); });
  if (collFilter) chips.push({ key: "coll", label: "Kolekcja: " + collFilter, clear: function() { setActiveColl(null); } });
  statusOn.forEach(function(x) { chips.push({ key: x.key, label: x.label, clear: x.clear }); });
  function clearAll() { setSearch(""); setFRodzaj([]); setFZast([]); setFInne([]); setFProd([]); setActiveColl(null); setOnlyNoH(false); setSampleFilter(null); setMissingFilter(null); setShowHidden(false); }

  function tagMenu(label, list, sel, setSel) {
    var on = sel.length;
    return ce(FilterMenu, { label: label, valueLabel: on ? sel.map(function(t) { return labelOf(list, t); }).join(" + ") : "wszystkie", active: on > 0, multi: true,
      items: list.map(function(x) { return { key: x.tag, label: x.label, count: tagCount(x.tag), active: sel.indexOf(x.tag) >= 0 }; }),
      onPick: function(it) { setSel(toggleIn(sel, it.key)); } });
  }

  var nav = ce(CatList, { title: "Kategorie", value: cat.id, onChange: goCat,
    items: cats.map(function(c) { return { id: c.id, label: c.label, count: c.items.length }; }) });

  var importGroup = cat.groups[0];

  return ce("div", null,
    ce(PageHeader, { title: "Produkty",
      subtitle: totalItems + " pozycji cennikowych" + (noHeightCount > 0 ? " · ⚠️ " + noHeightCount + " tkanin bez wysokości" : ""),
      actions: [
        ce(Btn, { key: "imp", variant: "outline", icon: "📥", onClick: function() { setShowImport(true); } }, "Importuj z pliku"),
        ce(Btn, { key: "add", variant: "primary", icon: "+", onClick: function() { setEditItem({ groupId: importGroup }); } }, isSvcCat ? "Dodaj us\u0142ug\u0119" : "Dodaj produkt")
      ] }),

    showImport && ce(ModalCatalogImport, { mode: "catalog", existing: rows, defaultGroup: CATALOG_GROUPS.some(function(g) { return g.id === importGroup; }) ? importGroup : "tkaniny",
      onClose: function() { setShowImport(false); }, onDone: reload }),
    !loading && totalItems === 0 && ce("div", { style: { border: "2px dashed var(--bd2)", borderRadius: 14, padding: 28, textAlign: "center", marginBottom: 18 } },
      ce("div", { style: { fontSize: 15, fontWeight: 700, color: "var(--t1)", marginBottom: 6 } }, "Twój cennik jest pusty"),
      ce("div", { style: { fontSize: 13, color: "var(--t2)", marginBottom: 14 } }, "Wgraj cennik dostawcy (CSV lub XLSX) — kolumny dopasujemy automatycznie, a przed zapisem zobaczysz podgląd."),
      ce(Btn, { variant: "primary", icon: "📥", onClick: function() { setShowImport(true); } }, "Zaimportuj pierwszy cennik")),

    ce(SplitView, { nav: nav },
      ce(Panel, null,
        ce("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 } },
          ce("input", { value: search, onChange: function(e) { setSearch(e.target.value); }, placeholder: isSvcCat ? "🔍 Szukaj usługi lub szwalni..." : "🔍 Szukaj produktu, producenta...",
            style: Object.assign({}, inp, { flex: "1 1 220px", width: "auto", fontSize: 14, padding: "10px 14px" }) }),
          isFabCat && tagMenu("Rodzaj", FILTER_RODZAJ, fRodzaj, setFRodzaj),
          isFabCat && tagMenu("Zastosowanie", FILTER_ZASTOSOWANIE, fZast, setFZast),
          producers.length > 1 && ce(FilterMenu, { label: isSvcCat ? "Szwalnia" : "Producent", valueLabel: fProd.length ? fProd.join(", ") : (isSvcCat ? "wszystkie" : "wszyscy"), active: fProd.length > 0, multi: true,
            items: producers.map(function(pr) { return { key: pr, label: pr, count: cat.items.filter(function(it) { return it.producer === pr; }).length, active: fProd.indexOf(pr) >= 0 }; }),
            onPick: function(it) { setFProd(toggleIn(fProd, it.key)); } }),
          collections.length > 1 && ce(FilterMenu, { label: "Kolekcja", valueLabel: collFilter || "wszystkie", active: !!collFilter,
            items: [{ key: "", label: "Wszystkie kolekcje (" + collections.length + ")", active: !collFilter }].concat(collections.map(function(c) { return { key: c, label: c, active: collFilter === c }; })),
            onPick: function(it) { setActiveColl(it.key || null); } }),
          isFabCat && ce(FilterMenu, { label: "Inne etykiety", valueLabel: fInne.length ? fInne.join(" + ") : "brak", active: fInne.length > 0, multi: true,
            items: FILTER_INNE.map(function(t) { return { key: t, label: t, count: tagCount(t), active: fInne.indexOf(t) >= 0 }; }).filter(function(x) { return x.count > 0 || x.active; }),
            onPick: function(it) { setFInne(toggleIn(fInne, it.key)); } }),
          status.length > 0 && ce(FilterMenu, { label: "Status", valueLabel: statusOn.length ? statusOn.length + " aktywne" : "dowolny", active: statusOn.length > 0, multi: true,
            items: status, onPick: function(it) { it.run(); } })
        ),
        chips.length > 0 && ce("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 } },
          chips.map(function(c) { return ce(FilterTag, { key: c.key, label: c.label, onClear: c.clear }); }),
          ce(Btn, { variant: "ghost", size: "sm", onClick: clearAll }, "Wyczyść wszystko")
        )
      ),

      isFabCat && showHidden && hiddenFabrics.length > 0 && ce("div", { style: { border: "1.5px solid rgba(220,38,38,0.3)", background: "rgba(220,38,38,0.04)", borderRadius: 12, padding: "12px 14px", marginBottom: 16 } },
        ce("div", { style: { fontSize: 12, fontWeight: 700, color: "var(--t2)", marginBottom: 8 } }, "🗑 Tkaniny usunięte z katalogu"),
        hiddenFabrics.map(function(h) {
          return ce("div", { key: h.row.id, style: { display: "flex", alignItems: "center", gap: 10, padding: "6px 0", borderTop: "0.5px solid var(--bd2)" } },
            ce("div", { style: { flex: 1, minWidth: 0, fontSize: 13, color: "var(--t1)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
              h.name,
              ce("span", { style: { fontSize: 11, color: "var(--t2)", marginLeft: 6 } }, [h.meta, h.own ? "własna" : "z cennika"].filter(Boolean).join(" · "))),
            ce(Btn, { size: "sm", onClick: function() { handleRestore(h.row); } }, "↺ Przywróć"));
        })
      ),

      err && ce("div", { style: { background: "var(--red-l)", border: "1px solid var(--red-border)", borderRadius: 10, padding: 12, fontSize: 13, color: "var(--red)", marginBottom: 14 } }, err),
      loading && ce("div", { style: { textAlign: "center", padding: "50px 0", color: "var(--t2)" } }, "⏳ Ładowanie..."),

      !loading && shown.length === 0 && ce("div", { style: { textAlign: "center", padding: "40px 0", color: "var(--t2)" } },
        ce("div", { style: { fontSize: 32, marginBottom: 8 } }, cat.items.length === 0 ? "📭" : "🔍"),
        ce("div", { style: { fontSize: 14, fontWeight: 600, color: "var(--t1)" } }, cat.items.length === 0 ? "Brak pozycji w tej kategorii" : "Brak pasujących produktów"),
        cat.items.length === 0 && ce("div", { style: { fontSize: 12.5, marginTop: 4 } }, isSvcCat ? "Dodaj us\u0142ug\u0119 albo zaimportuj cennik z pliku." : "Dodaj produkt albo zaimportuj cennik z pliku.")),

      !loading && shown.length > 0 && ce("div", { className: "pd-table-wrap", style: { border: "1px solid var(--bd3)", borderRadius: 14, background: "var(--bg2)" } },
        ce("table", { style: { width: "100%", borderCollapse: "collapse", minWidth: 760 } },
          ce("thead", null, ce("tr", null,
            ce("th", { style: Object.assign({}, TH, { minWidth: 220 }) }, isSvcCat ? "Nazwa us\u0142ugi" : "Nazwa"),
            ce("th", { style: Object.assign({}, TH, { minWidth: 130 }) }, isSvcCat ? "Szwalnia" : "Producent"),
            isSvcCat ? ce("th", { style: Object.assign({}, TH, { textAlign: "right" }) }, "Cena netto") : ce("th", { style: Object.assign({}, TH, { textAlign: "right" }) }, "Cena brutto"),
            isSvcCat ? ce("th", { style: Object.assign({}, TH, { textAlign: "right" }) }, "Cena brutto") : ce("th", { style: Object.assign({}, TH, { textAlign: "right" }) }, "Cena netto"),
            isSvcCat ? ce("th", { style: TH }, "Jednostka") : ce("th", { style: Object.assign({}, TH, { textAlign: "right" }) }, "Cena belkowa netto"),
            ce("th", { style: Object.assign({}, TH, { width: 1 }), "aria-label": "Akcje" }, ""))),
          ce("tbody", null,
            shown.map(function(it, idx) {
              // Tkaniny: pod nazwą tylko wysokość (reszta — skład, gramatura, etykiety — w edycji produktu).
              var sub = (isSvcCat ? [] : isFabCat ? [it.detail] : [multiGroup ? it.groupLabel : null, it.note, it.collection, it.detail, it.gramaturaLabel, it.kurczliwoscLabel, it.sklad]).filter(Boolean).join(" · ");
              return ce("tr", { key: it.rowId || it.baseKey || idx, onClick: function() { setEditItem(it); }, style: { cursor: "pointer" } },
                ce("td", { style: TD },
                  ce("div", { style: { fontWeight: 700 } }, it.name,
                    !it.isBase && ce("span", { style: { marginLeft: 6, fontSize: 10, fontWeight: 700, color: "var(--violet-dark)", background: "var(--violet-l)", borderRadius: 6, padding: "1px 6px" } }, "własny"),
                    it.overridden && ce("span", { style: { marginLeft: 6, fontSize: 10, fontWeight: 700, color: "#0369a1", background: "rgba(3,105,161,0.10)", borderRadius: 6, padding: "1px 6px" } }, "edyt.")),
                  sub && ce("div", { style: { fontSize: 12, color: "var(--t2)", lineHeight: 1.35, marginTop: 2 } }, sub),
                  it.equivalents && it.equivalents.length > 0 && ce("button", {
                    onClick: function(e) { e.stopPropagation(); setEquivModal(it.name); },
                    title: "Pokaż wszystkie zamienniki",
                    style: { marginTop: 5, display: "inline-flex", alignItems: "center", gap: 6, padding: "3px 9px", border: "none", background: "var(--bg)",
                      boxShadow: "var(--nm-out-sm)", color: "var(--violet-dark)", borderRadius: 9, fontSize: 11.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" } },
                    "🔁 " + it.equivalents.length + " odpowiedników — zobacz"),
                  it.warn && ce("div", { style: { fontSize: 11, fontWeight: 700, color: "#b45309", marginTop: 4 } }, "⚠️ " + it.warn)),
                ce("td", { style: TD }, it.producer || ce("span", { style: { color: "var(--t3)" } }, "—")),
                isSvcCat ? ce(PriceCell, { value: it.zakup, unit: "z\u0142" }) : ce(PriceCell, { value: it.price, unit: it.unit }),
                isSvcCat ? ce(PriceCell, { value: it.price, unit: "z\u0142" }) : ce(PriceCell, { value: it.zakup, unit: it.unit }),
                isSvcCat ? ce("td", { style: Object.assign({}, TD, { whiteSpace: "nowrap", color: "var(--t2)" }) }, it.unit || "\u2014")
                  : ce(PriceCell, { value: it.belkowa, unit: it.unit }),
                ce("td", { style: Object.assign({}, TD, { whiteSpace: "nowrap" }) },
                  isFabCat && ce("button", { onClick: function(e) { e.stopPropagation(); toggleSample(it); },
                    title: it.hasSample ? "Mamy próbnik — kliknij, aby odznaczyć" : "Kliknij, jeśli mamy próbnik",
                    style: { border: "none", background: "var(--bg)", boxShadow: it.hasSample ? "var(--nm-in-sm)" : "var(--nm-out-sm)", color: it.hasSample ? "#15803d" : "var(--t2)",
                      borderRadius: 9, padding: "4px 9px", fontSize: 11, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap", fontFamily: "inherit" } },
                    it.hasSample ? "✓ Próbnik" : "+ Próbnik"),
                  (!it.isBase || it.groupId === "tkaniny") && ce("button", { onClick: function(e) { e.stopPropagation(); handleDelete(it); },
                    title: "Usuń", "aria-label": "Usuń", style: { border: "none", background: "none", cursor: "pointer", color: "var(--t2)", fontSize: 14, opacity: 0.6, padding: "2px 6px" } }, "🗑")));
            })))
      )
    ),

    equivModal !== null && ce(ModalEquivalents, {
      name: equivModal,
      equivalents: getFabricEquivalents(equivModal),
      fabItems: fabG ? fabG.items : [],
      onGoTo: function(n) { setEquivModal(null); goCat("tkaniny"); setSearch(n); },
      onClose: function() { setEquivModal(null); }
    }),

    editItem !== null && ce(ModalCatalogItem, {
      item: editItem, groups: groupOpts, allGroups: groups, onDelete: handleDelete,
      onSave: function() { setEditItem(null); reload(); },
      onClose: function() { setEditItem(null); }
    })
  );
}

// ── Modal: odpowiedniki tkaniny (zamienniki innych producentów) ──────────
// Pełna grupa z FABRIC_EQUIV_GROUPS (data.js) z danymi z katalogu: producent,
// szerokość beli, cena, próbnik. Klik w wiersz filtruje katalog do tej tkaniny.
function ModalEquivalents(p) {
  var names = [p.name].concat(p.equivalents || []);
  var rows = names.map(function(n) {
    var found = (p.fabItems || []).filter(function(x) {
      return String(x.name || "").trim().toLowerCase() === String(n).trim().toLowerCase();
    })[0];
    return { name: n, it: found || null, self: n === p.name };
  });
  return ce("div", { style: { position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 999, padding: 16 },
      onClick: function(e) { if (e.target === e.currentTarget) p.onClose(); } },
    ce("div", { style: { background: "var(--bg)", borderRadius: 16, padding: 24, width: "min(520px, 94vw)", maxHeight: "88vh", overflowY: "auto", border: "1px solid var(--bd2)", boxShadow: "0 12px 40px rgba(0,0,0,0.2)" } },
      ce("div", { style: { fontSize: 16, fontWeight: 700, color: "var(--t1)", marginBottom: 4 } },
        "\uD83D\uDD01 Odpowiedniki — " + p.name),
      ce("div", { style: { fontSize: 12, color: "var(--t2)", marginBottom: 16 } },
        "Te tkaniny s\u0105 swoimi wzajemnymi zamiennikami. Kliknij, aby poda\u0107 klientowi inn\u0105 z tej grupy."),
      ce("div", { style: { display: "flex", flexDirection: "column", gap: 8 } },
        rows.map(function(r) {
          var it = r.it;
          var sub = it
            ? [it.meta, it.collection, it.heightCm != null ? (it.heightCm + " cm") : null, it.sklad].filter(Boolean).join(" \u00B7 ")
            : "brak w katalogu";
          return ce("div", { key: r.name,
            onClick: function() { if (it) p.onGoTo(r.name); },
            style: { display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", borderRadius: 12,
              border: "1.5px solid " + (r.self ? "var(--violet)" : "var(--bd2)"),
              background: r.self ? "rgba(124,58,237,0.07)" : "var(--bg2)",
              cursor: it ? "pointer" : "default", opacity: it ? 1 : 0.55 } },
            ce("div", { style: { flex: 1, minWidth: 0 } },
              ce("div", { style: { fontSize: 14, fontWeight: 700, color: "var(--t1)" } },
                r.name, r.self ? ce("span", { style: { fontSize: 10, fontWeight: 700, color: "var(--violet)", marginLeft: 8 } }, "• ta tkanina") : null),
              ce("div", { style: { fontSize: 11, color: "var(--t2)", marginTop: 2 } }, sub)
            ),
            it && it.hasSample && ce("span", { style: { fontSize: 10, fontWeight: 700, color: "#16a34a", background: "rgba(22,163,74,0.12)", borderRadius: 8, padding: "2px 7px", whiteSpace: "nowrap" } }, "\u2713 Pr\u00f3bnik"),
            it && it.price != null && ce("div", { style: { fontSize: 14, fontWeight: 700, color: "var(--violet)", whiteSpace: "nowrap" } }, fmtPrice(it.price) + " z\u0142")
          );
        })
      ),
      ce("button", { onClick: p.onClose,
        style: Object.assign({}, S.btnSecondary, { marginTop: 18, width: "100%", padding: "12px 18px" }) }, "Zamknij")
    )
  );
}

// ── Ekran: Cenniki (osobna pozycja w menu głównym) ───────────────────────────
export function ScreenPricing(p) {
  var s1 = useState("products"); var tab = s1[0]; var setTab = s1[1];
  var tabs = [
    { id: "products", label: "Produkty", icon: "\uD83D\uDCD1" },
    { id: "suppliers", label: "Cenniki dostawc\u00f3w", icon: "\uD83D\uDCB0" }
  ];
  return ce("div", { style: { padding: "0 4px" } },
    ce(TabBar, { tabs: tabs, value: tab, onChange: setTab }),
    tab === "products" ? ce(TabCatalog, {}) : ce(TabSupplierLists, {})
  );
}

// Dla Magazynu: podpowiedzi nazw/producentów tkanin z katalogu
export { mergeCatalog, buildBaseCatalog };
