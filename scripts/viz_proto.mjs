// Prototyp: renderuje kilka wariantów do PNG. Użycie: node scripts/viz_proto.mjs <katalog_wyjściowy>
import fs from "node:fs";
import { renderVisualization } from "../src/lib/viz/render.js";
import { makeRoomPhoto, makeTexture, WINDOW } from "./viz_fixtures.mjs";
import { writePng } from "./viz_png.mjs";

var out = process.argv[2] || ".";
fs.mkdirSync(out, { recursive: true });
var quad = [[560, 250], [1010, 285], [1000, 720], [565, 760]];
var bg = makeRoomPhoto(1600, 1100, quad);
writePng(out + "/0_zdjecie.png", bg);

var base = { quad: quad, widthCm: WINDOW.widthCm, heightCm: WINDOW.heightCm };
var variants = {
  "1_len_zamkniete": { layers: [{ kind: "curtain", texture: makeTexture("len"), tileCm: 40, cover: 1, hemBelowCm: 90 }] },
  "2_pasy_otwarte": { layers: [{ kind: "curtain", texture: makeTexture("pasy"), tileCm: 50, cover: 0.38, hemBelowCm: 88, fullness: 2.2 }] },
  "3_welur_firana": { layers: [
    { kind: "sheer", texture: makeTexture("woal"), tileCm: 40, cover: 1, hemBelowCm: 86, fullness: 2.4, opacity: 0.5 },
    { kind: "curtain", texture: makeTexture("welur"), tileCm: 40, cover: 0.36, hemBelowCm: 90, fullness: 2.2, rodColor: [150, 120, 60] }] }
};
Object.keys(variants).forEach(function (k) {
  var t0 = Date.now();
  var img = renderVisualization(bg, Object.assign({}, base, variants[k]));
  console.log(k, (Date.now() - t0) + " ms", "lum=" + img.lum.toFixed(2));
  writePng(out + "/" + k + ".png", img);
});
