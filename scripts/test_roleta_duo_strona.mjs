// Roleta rzymska Duo: sterowanie z dwóch stron (manual i półautomat); pojedyncza — wybrana strona.
import assert from "node:assert/strict";
import { buildOfferDetailRows, buildSewingRows } from "../src/constants/data.js";

var mk = function (c) {
  return { name: "T", rooms: [{ name: "Salon", windows: [{ name: "Okno", products: [{
    type: "roleta", mp: 500, c: Object.assign({ rModel: "duo", rDuoModel: "relax", rSystem: "manual" }, c),
    par: { wCm: 100, hCm: 150 }, fabMan: 100, fabManName: "A", fabW: 140, fab2Man: 100, fab2ManName: "B" }] }] }] };
};
var side = function (c) { return buildSewingRows(mk(c))[0].stronaObslugi; };
assert.equal(side({ rSystem: "manual", stronaObslugi: "Prawo" }), "Obie strony");
assert.equal(side({ rSystem: "polautomatyczny", stronaObslugi: "Prawo" }), "Obie strony");
assert.equal(side({ rSystem: "elektryk", stronaSilnika: "Prawo" }), "Prawo", "elektryk — strona silnika");
assert.equal(side({ rSystem: "bez_mechanizmu" }), "-");
assert.equal(side({ rModel: "relax", rSystem: "polautomatyczny", stronaObslugi: "Prawo" }), "Prawo", "pojedyncza roleta — wybrana strona");
assert.equal(side({ rModel: "relax", rSystem: "manual" }), "Lewo");
// druk Zamówienia (kolumna Podział / Sterowanie)
var podzial = function (c) { return buildOfferDetailRows(mk(c))[0].podzial; };
assert.equal(podzial({ rSystem: "polautomatyczny", stronaObslugi: "Prawo" }), "Obie strony");
assert.equal(podzial({ rModel: "relax", rSystem: "polautomatyczny", stronaObslugi: "Prawo" }), "Prawo");
console.log("test_roleta_duo_strona OK");
