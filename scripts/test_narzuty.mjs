// Moduł narzut: model szycia (cena za m²), wypełnienie, pasmanteria, tkanina (warstwy, łączenie pasów),
// wiersze zamówienia / szycia / tkanin, kolejność kategorii i grupa "Inne" bez zbędnej karty.
import assert from "node:assert/strict";
import { calc, bedspreadCalc, bedspreadFabricLayout, bedspreadFabricMetry, BEDSPREAD_MODELS,
  INNY_KATEGORIE, PROD_GROUPS, PRICE_LISTS,
  buildOfferDetailRows, buildSewingRows, buildFabricRows } from "../src/constants/data.js";

var nz = function (c, par, extra) {
  return Object.assign({ type: "inny", innyKat: "narzuta", innyNazwa: "Narzuta", mp: null,
    c: Object.assign({ nzModel: "jednostronna" }, c), par: Object.assign({ wCm: 200, hCm: 220, qty: 1 }, par),
    fabMan: 100, fabManName: "Velvet", fabW: 140 }, extra);
};
var round2 = function (n) { return Math.round(n * 100) / 100; };

// kolejność wyboru: najpierw poduszki, potem narzuty, potem reszta
assert.deepEqual(INNY_KATEGORIE.slice(0, 2).map(function (k) { return k.id; }), ["poduszki", "narzuta"]);
assert.equal(INNY_KATEGORIE.length, 6);
// grupa "Dodatki dekoracyjne" jest "direct" (bez kart typów pod zakładką) i zawiera też tapety ARTE;
// tapety nie są już osobną główną kategorią
var inne = PROD_GROUPS.find(function (g) { return g.id === "inne"; });
assert.ok(inne.direct);
assert.deepEqual(inne.types, ["inny", "tapeta"]);
assert.equal(PROD_GROUPS.filter(function (g) { return g.types.indexOf("tapeta") >= 0; }).length, 1);
assert.equal(PROD_GROUPS.find(function (g) { return g.id === "tapety"; }), undefined);

// cennik modeli: [klient brutto, nasz koszt] zł/m²
var m = function (id) { return BEDSPREAD_MODELS.find(function (x) { return x.id === id; }); };
assert.deepEqual([m("jednostronna").client, m("jednostronna").cost], [70, 35]);
assert.deepEqual([m("dwustronna").client, m("dwustronna").cost], [100, 50]);
["pikowana", "falbana"].forEach(function (id) {
  assert.deepEqual([m(id).client, m(id).cost], [100, 50], id + " = jak dwustronna");
});

// układ tkaniny: 200×220 → 210×230 z zapasem; belka 140 → pasy łączone
var p1 = nz({});
assert.deepEqual(bedspreadFabricLayout(p1, false), { mb: 4.6, layers: 1 }); // 2 pasy × 230 cm
assert.deepEqual(bedspreadFabricLayout(p1, true), { mb: 4.2, layers: 1 });  // 2 pasy × 210 cm
assert.equal(bedspreadFabricMetry(p1), 4.6);
assert.equal(bedspreadFabricMetry(nz({ nzRot: "tak" })), 4.2);
// dwustronna = 2 warstwy tkaniny
assert.equal(bedspreadFabricMetry(nz({ nzModel: "dwustronna" })), 9.2);
// mieści się w belce: 100×100 → 110×110 → 1,1 mb
assert.equal(bedspreadFabricMetry(nz({}, { wCm: 100, hCm: 100 })), 1.1);
// brak szerokości tkaniny → 0
assert.equal(bedspreadFabricMetry(nz({}, {}, { fabW: null })), 0);

// wycena jednostronna: 4,4 m² × 70 = 308 + tkanina 4,6 mb × 100 = 460
var r1 = calc(p1);
assert.equal(r1.total, 768);
assert.match(r1.lines.join("|"), /Szycie narzuty Jednostronna 200×220 cm \(4,4 m²\) × 70,00 zł\/m² = 308,00 zł/);
assert.match(r1.lines.join("|"), /Tkanina 4,6 mb × 100,00 zł/);
// przekręcona taniej: 308 + 420
assert.equal(calc(nz({ nzRot: "tak" })).total, 728);
// dwustronna: 4,4 × 100 = 440 + 9,2 mb × 100 = 920
assert.equal(calc(nz({ nzModel: "dwustronna" })).total, 1360);
// pikowana i falbana liczone jak dwustronna (cena i warstwy), tylko bez wypełnienia w cenie
assert.equal(calc(nz({ nzModel: "pikowana" })).total, 1360);
assert.equal(calc(nz({ nzModel: "falbana" })).total, 1360);
// wypełnienie 20 zł/m²: jednostronna +88, pikowana +88; w dwustronnej niedostępne (w cenie)
assert.equal(calc(nz({ nzFill: "tak" })).total, 768 + 88);
assert.equal(calc(nz({ nzModel: "pikowana", nzFill: "tak" })).total, 1360 + 88);
assert.equal(calc(nz({ nzModel: "dwustronna", nzFill: "tak" })).total, 1360, "dwustronna ma wypełnienie w cenie");
assert.match(calc(nz({ nzFill: "tak" })).lines.join("|"), /Wypełnienie narzuty 4,4 m² × 20,00 zł\/m² = 88,00 zł/);
// pasmanteria: doszycie 20 zł/mb + ręczna wartość za mb (kędra / lamówka / taśmy-sznury-frędzle)
["kedra", "lamowka", "tasmy"].forEach(function (t) {
  var r = calc(nz({ nzTrim: t, nzTrimMb: "8", nzTrimKoszt: "5,5" }));
  assert.equal(r.total, 768 + 8 * 20 + 8 * 5.5, t);
});
// pasmanteria bez długości lub bez wybranego rodzaju nic nie dolicza
assert.equal(calc(nz({ nzTrim: "kedra" })).total, 768);
assert.equal(calc(nz({ nzTrimMb: 8, nzTrimKoszt: 5 })).total, 768);
// ilość ×2: szycie 616, tkanina 2 narzuty (pasy łączone) = 9,2 mb → 920
assert.equal(calc(nz({}, { qty: 2 })).total, 616 + 920);
// brak tkaniny / wymiarów → ostrzeżenie albo zero, nie cicha cena
assert.equal(calc(nz({}, {}, { fabMan: null, fabManName: null })).warn, "Wybierz tkaninę");
assert.equal(calc(nz({}, { wCm: 0 })).total, 0);

// zużycie dla kosztu własnego
var u = calc(nz({ nzFill: "tak", nzTrim: "kedra", nzTrimMb: 8, nzTrimKoszt: 5 })).usage;
assert.equal(u.fabMb, 4.6);
assert.equal(u.fabSell, 460);
assert.equal(u.sewSell, round2(308 + 88 + 160));

// starsza narzuta bez modelu — dawne liczenie: cena za szt. × ilość
var legacy = { type: "inny", innyKat: "narzuta", innyNazwa: "Narzuta", c: { innyCena: "400" }, par: { wCm: 200, hCm: 220, qty: 2 } };
assert.equal(calc(legacy).total, 800);
assert.equal(bedspreadCalc(legacy).total, 0);

// druk Zamówienia, zlecenie szycia, zamówienie tkanin
var client = { name: "T", rooms: [{ name: "Sypialnia", windows: [{ name: "Łóżko", products: [
  nz({ nzModel: "pikowana", nzFill: "tak", nzTrim: "lamowka", nzTrimMb: 8, nzTrimKoszt: 5, nzRot: "tak", kolor: "03" })
] }] }] };
var o = buildOfferDetailRows(client)[0];
assert.equal(o.cat, "poduszki");
assert.equal(o.modelSzycia, "Pikowana + lamówka (8 mb)");
assert.equal(o.wypelnienie, "Tak");
assert.equal(o.rozmiar, "200 × 220 cm");
var s = buildSewingRows(client)[0];
assert.equal(s.szStyle, "Pikowana");
assert.match(s.note, /z wypełnieniem/);
assert.match(s.note, /2 warstwy/);
assert.match(s.note, /doszyć: lamówka 8 mb\/szt\./);
assert.match(s.note, /przekręcona/);
var f = buildFabricRows(client)[0];
assert.equal(f.metry, bedspreadFabricMetry(client.rooms[0].windows[0].products[0]));
assert.match(f.note, /pikowana/);
// dwustronna: wypełnienie w cenie widoczne w druku
client.rooms[0].windows[0].products[0] = nz({ nzModel: "dwustronna" });
assert.equal(buildOfferDetailRows(client)[0].wypelnienie, "Tak");
// jednostronna bez wypełnienia
client.rooms[0].windows[0].products[0] = nz({});
assert.equal(buildOfferDetailRows(client)[0].wypelnienie, "-");

// cennik w Magazynie → Cenniki
var pl = PRICE_LISTS.find(function (l) { return l.id === "narzuty"; });
assert.ok(pl);
assert.ok(pl.rows.some(function (r) { return /jednostronna/.test(r.service) && r.client === "70 zł/m²" && r.net === "35 zł/m²"; }));
assert.ok(pl.rows.some(function (r) { return /Wypełnienie/.test(r.service) && r.client === "20 zł/m²"; }));

console.log("test_narzuty OK");
