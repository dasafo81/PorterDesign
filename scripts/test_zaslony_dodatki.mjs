// Zasłony/firany: dodatki (pasmanteria boki/dół/góra + podpięcie), ryszka opcjonalna.
import assert from "node:assert/strict";
import { calc, curtainTrimMb, curtainTrimLabel, curtainTiebackLabel, ryszkaCm, getPanelsForProd,
  buildOfferDetailRows, buildSewingRows } from "../src/constants/data.js";

var zas = function (c, par) {
  return { type: "zaslona", mp: null, c: Object.assign({ model: "tasma", split: "equal" }, c),
    par: Object.assign({ wCm: 300, hCm: 250 }, par), fabMan: 100, fabManName: "Velvet", fabW: 140 };
};
var total = function (p) { return calc(Object.assign({}, p, { panels: getPanelsForProd(p) })).total; };
var base = total(zas({}));
assert.ok(base > 0);

// metry: 2 sztuki po 150 cm, wys. 250 → boki 2 × 2,5 × 2 = 10 mb; dół/góra = 1,5 × 2 = 3 mb
var m = curtainTrimMb(zas({ pasmBoki: "tak", pasmDol: "tak", pasmGora: "tak" }));
assert.deepEqual(m, { boki: 10, dol: 3, gora: 3, total: 16 });
assert.deepEqual(curtainTrimMb(zas({ pasmBoki: "tak" })), { boki: 10, dol: 0, gora: 0, total: 10 });
assert.equal(curtainTrimMb(zas({})).total, 0);
// jedna sztuka (zasłona lewa): boki 5 mb, dół 3 mb
assert.deepEqual(curtainTrimMb(zas({ split: "left", pasmBoki: "tak", pasmDol: "tak" })), { boki: 5, dol: 3, gora: 0, total: 8 });
// różna wysokość lewej / prawej: boki = 2 × (h1 + h2)
assert.equal(curtainTrimMb(zas({ pasmBoki: "tak", hDiff: true, leftH: 200, rightH: 250 })).boki, 9);

// cena: wszycie 20 zł/mb (+ ręczna wartość za mb)
assert.equal(total(zas({ pasmBoki: "tak" })), base + 10 * 20);
assert.equal(total(zas({ pasmBoki: "tak", pasmDol: "tak", pasmGora: "tak" })), base + 16 * 20);
assert.equal(total(zas({ pasmDol: "tak", pasmKoszt: "7,5" })), base + 3 * 20 + 3 * 7.5);
// bez zaznaczonych boków/dołu/góry wartość pasmanterii nic nie dolicza
assert.equal(total(zas({ pasmKoszt: "9" })), base);
var r = calc(Object.assign(zas({ pasmBoki: "tak", pasmGora: "tak", pasmKoszt: 5 }), { panels: getPanelsForProd(zas({})) }));
assert.match(r.lines.join("|"), /Doszycie pasmanterii: boki 10 \+ góra 3 = 13 mb × 20,00 zł\/mb = 260,00 zł/);
assert.match(r.lines.join("|"), /Pasmanteria 13 mb × 5,00 zł\/mb = 65,00 zł/);
// zużycie dla kosztu własnego: szycie pasmanterii wchodzi do sewSell
var u0 = calc(Object.assign(zas({}), { panels: getPanelsForProd(zas({})) })).usage.sewSell;
var u1 = calc(Object.assign(zas({ pasmBoki: "tak" }), { panels: getPanelsForProd(zas({})) })).usage.sewSell;
assert.equal(+(u1 - u0).toFixed(2), 200);
// podpięcie: 90 zł za sztukę (panel) — komplet 2 szt. = 180, jedna zasłona = 90, tak samo proste i bananowe
assert.equal(total(zas({ podpiecie: "bananowe" })), base + 180);
assert.equal(total(zas({ podpiecie: "proste" })), base + 180);
assert.equal(total(zas({ split: "left", podpiecie: "proste" })), total(zas({ split: "left" })) + 90);
assert.match(calc(Object.assign(zas({ podpiecie: "bananowe" }), { panels: getPanelsForProd(zas({})) })).lines.join("|"), /Podpięcie bananowe 2 szt\. × 90,00 zł = 180,00 zł/);
assert.equal(total(zas({ podpiecie: "bananowe", pasmBoki: "tak" })), base + 180 + 200);
assert.equal(curtainTiebackLabel(zas({ podpiecie: "bananowe" })), "bananowe");
assert.equal(curtainTiebackLabel(zas({ podpiecie: "proste" })), "proste");
assert.equal(curtainTiebackLabel(zas({})), "");
assert.equal(curtainTrimLabel(zas({ pasmBoki: "tak", pasmDol: "tak" })), "boki, dół (13 mb)");

// ryszka opcjonalna: brak = 0 (i brak na drukach); wpis 2,5 = 2.5
assert.equal(ryszkaCm({}), 0);
assert.equal(ryszkaCm({ wysokosc_haczyka: null }), 0);
assert.equal(ryszkaCm({ wysokosc_haczyka: "2,5" }), 2.5);
assert.equal(ryszkaCm({ wysokosc_haczyka: 3 }), 3);
assert.equal(total(zas({ wysokosc_haczyka: 3 })), base, "ryszka nie zmienia ceny");

// druki
var mk = function (c) { return { name: "T", rooms: [{ name: "Salon", windows: [{ name: "Okno", products: [zas(c)] }] }] }; };
var o = buildOfferDetailRows(mk({ pasmBoki: "tak", pasmDol: "tak", podpiecie: "proste", wysokosc_haczyka: 2.5 }))[0];
assert.match(o.dodatki, /Pasmanteria: boki, dół \(13 mb\)/);
assert.match(o.dodatki, /Podpięcie proste/);
assert.match(o.dodatki, /Ryszka 2,5 cm/);
assert.doesNotMatch(buildOfferDetailRows(mk({}))[0].dodatki, /Ryszka|Pasmanteria|Podpięcie/);
var s = buildSewingRows(mk({ pasmGora: "tak", podpiecie: "bananowe" }))[0];
assert.match(s.note, /doszyć pasmanterię: góra \(3 mb\)/);
assert.match(s.note, /podpięcie bananowe/);
assert.equal(s.haczyk, "-", "bez wpisu ryszka — kreska");
assert.equal(buildSewingRows(mk({ wysokosc_haczyka: 2.5 }))[0].haczyk, "2,5 cm");

console.log("test_zaslony_dodatki OK");
