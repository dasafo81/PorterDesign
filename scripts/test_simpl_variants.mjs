// Wycena uproszczona: kilka wariantów w jednym PDF (pdf.js: simplifiedVariantSelections,
// mergeEditedRows, buildSimplifiedVariantsPDFHtml).
import assert from "node:assert/strict";
import { buildSimplifiedRows, buildSimplifiedVariantsPDFHtml, mergeEditedRows, simplifiedVariantSelections } from "../src/lib/pdf.js";
import { rowsTotal } from "../src/constants/data.js";

var room = function (id, label, price) {
  return { id: id, name: "Biuro", variantGroup: "g", variantLabel: label, variantBaseName: "Biuro",
    windows: [{ id: 1, name: "Okno", products: [{ id: id, type: "inny", innyNazwa: "Dodatek " + label, mp: price, c: {}, par: {} }] }] };
};
var a = room(10, "A", 1000), b = room(11, "B", 2000);
var plain = { id: 20, name: "Salon", windows: [{ id: 2, name: "Okno", products: [{ id: 3, type: "inny", innyNazwa: "Dywan", mp: 500, c: {}, par: {} }] }] };
var groups = [
  { type: "roomVariant", grpId: "g", rooms: [a, b] },
  { type: "room", room: plain, order: ["solo_2"], groups: { solo_2: { isVariant: false, wins: plain.windows } } }
];
var sel = { "rv__g": 10, "20__solo_2": true };

var vs = simplifiedVariantSelections(groups, sel);
assert.deepEqual(vs.map(function (v) { return v.label; }), ["A", "B"]);
assert.equal(vs[1].sel["rv__g"], 11);
assert.equal(vs[1].sel["20__solo_2"], true);
assert.deepEqual(simplifiedVariantSelections(groups, { "rv__g": false, "20__solo_2": true }), []);

// Ręczna poprawka ceny we wspólnym pomieszczeniu trafia też do drugiego wariantu.
var client = { name: "Test", quote_no: "OF/1", rooms: [a, b, plain] };
var rowsFor = function (r) { return buildSimplifiedRows(client, [{ room: r, windows: r.windows }, { room: plain, windows: plain.windows }], 0); };
var edited = rowsFor(a);
edited[1].windows[0].items[0].total = "700";
var rowsB = mergeEditedRows(rowsFor(b), edited);
assert.equal(rowsB[0].total, 2000);
assert.equal(rowsB[1].total, 700);
assert.equal(rowsTotal(rowsB), 2700);
assert.equal(rowsTotal(edited), 1700);

var html = buildSimplifiedVariantsPDFHtml(client, [
  { label: "A", rows: edited, montaz: { mode: "percent", value: 0.1 }, discount: 0, visitFee: 0 },
  { label: "B", rows: rowsB, montaz: { mode: "percent", value: 0.1 }, discount: 100, visitFee: 0 }
], null);
assert.ok(html.indexOf("Wariant A</div>") >= 0 && html.indexOf("Wariant B</div>") > html.indexOf("Wariant A</div>"));
assert.match(html, />1870 z/);
assert.match(html, />2870 z/);
assert.equal(html.split('class="footer"').length, 2);

console.log("OK: wycena uproszczona z wariantami");
