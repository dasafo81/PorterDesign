// Silnik wizualizacji (src/lib/viz): homografia i render zasłon/firan.
import assert from "node:assert/strict";
import { solveHomography, applyH, invertH } from "../src/lib/viz/homography.js";
import { renderVisualization } from "../src/lib/viz/render.js";
import { makeRoomPhoto, makeTexture, WINDOW } from "./viz_fixtures.mjs";

// homografia: narożniki trafiają w cel, a odwrotność cofa przekształcenie
var quad = [[560, 250], [1010, 285], [1000, 720], [565, 760]];
var H = solveHomography([[0, 0], [140, 0], [140, 150], [0, 150]], quad);
[[0, 0], [140, 0], [140, 150], [0, 150]].forEach(function (p, i) {
  var q = applyH(H, p[0], p[1]);
  assert.ok(Math.abs(q[0] - quad[i][0]) < 1e-6 && Math.abs(q[1] - quad[i][1]) < 1e-6, "narożnik " + i);
});
var back = applyH(invertH(H), ...applyH(H, 70, 75));
assert.ok(Math.abs(back[0] - 70) < 1e-6 && Math.abs(back[1] - 75) < 1e-6, "odwrotność");
assert.throws(function () { solveHomography([[0, 0], [1, 0], [1, 1], [0, 1]], [[0, 0], [1, 1], [2, 2], [3, 3]]); }, /Zdegenerowany/);

var bg = makeRoomPhoto(640, 440, quad.map(function (p) { return [p[0] * 0.4, p[1] * 0.4]; }));
var q4 = quad.map(function (p) { return [p[0] * 0.4, p[1] * 0.4]; });
var base = { quad: q4, widthCm: WINDOW.widthCm, heightCm: WINDOW.heightCm };
var snapshot = new Uint8ClampedArray(bg.data);
var curtain = { kind: "curtain", texture: makeTexture("len"), tileCm: 40, cover: 1, hemBelowCm: 90 };

var a = renderVisualization(bg, Object.assign({}, base, { layers: [curtain] }));
var b = renderVisualization(bg, Object.assign({}, base, { layers: [curtain] }));
assert.deepEqual(bg.data, snapshot, "bg nie może być modyfikowane");
assert.ok(Buffer.from(a.data).equals(Buffer.from(b.data)), "render jest deterministyczny");

function px(img, x, y) { var i = (Math.round(y) * img.w + Math.round(x)) * 4; return [img.data[i], img.data[i + 1], img.data[i + 2]]; }
function diff(p, q) { return Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]); }

// środek okna: zasłona zakrywa niebo; daleki kąt zdjęcia pozostaje bez zmian
var cx = (q4[0][0] + q4[2][0]) / 2, cy = (q4[0][1] + q4[2][1]) / 2;
assert.ok(diff(px(a, cx, cy), px(bg, cx, cy)) > 60, "zasłona zmienia piksele okna");
assert.deepEqual(px(a, 10, 10), px(bg, 10, 10), "daleki róg nietknięty");

// zasłona rozsunięta odsłania środek okna
var open = renderVisualization(bg, Object.assign({}, base, { layers: [Object.assign({}, curtain, { cover: 0.3 })] }));
assert.ok(diff(px(open, cx, cy), px(bg, cx, cy)) < 6, "rozsunięta zasłona odsłania szybę");

// firana przepuszcza światło: jaśniejsza i mniej kryjąca niż zasłona, ale widać różnicę względem tła
var sheer = renderVisualization(bg, Object.assign({}, base, { layers: [Object.assign({}, curtain, { kind: "sheer", texture: makeTexture("woal"), opacity: 0.5 })] }));
var lum = function (p) { return p[0] + p[1] + p[2]; };
assert.ok(lum(px(sheer, cx, cy)) > lum(px(a, cx, cy)), "firana jaśniejsza niż zasłona");
assert.ok(diff(px(sheer, cx, cy), px(bg, cx, cy)) > 10, "firana widoczna");

// tekstura ma znaczenie: inna tkanina = inny kolor
var green = renderVisualization(bg, Object.assign({}, base, { layers: [Object.assign({}, curtain, { texture: makeTexture("welur") })] }));
assert.ok(px(green, cx, cy)[1] > px(green, cx, cy)[0], "zielony welur ma dominującą składową G");

// regulacja jasności
var dark = renderVisualization(bg, Object.assign({}, base, { layers: [curtain], tweaks: { brightness: 0.5 } }));
assert.ok(lum(px(dark, cx, cy)) < lum(px(a, cx, cy)) * 0.7, "brightness przyciemnia");

console.log("test_viz: OK");

// ── przygotowanie próbki: kafelek bez szwu ──────────────────────────────────
import { prepareTexture, cropCenterSquare, makeSeamless, rotate90 } from "../src/lib/viz/texture.js";
var ramp = { w: 120, h: 80, data: new Uint8ClampedArray(120 * 80 * 4) }; // gradient lewa->prawa: nie kafelkuje się
for (var yy = 0; yy < 80; yy++) for (var xx = 0; xx < 120; xx++) { var ii = (yy * 120 + xx) * 4; ramp.data[ii] = ramp.data[ii + 1] = ramp.data[ii + 2] = xx * 2; ramp.data[ii + 3] = 255; }
var sq = cropCenterSquare(ramp, 0.8, 64);
assert.equal(sq.w, 64); assert.equal(sq.h, 64);
function edgeJump(t) { var s = 0; for (var y = 0; y < t.h; y++) s += Math.abs(t.data[(y * t.w) * 4] - t.data[(y * t.w + t.w - 1) * 4]); return s / t.h; }
var seam = makeSeamless(sq);
assert.ok(edgeJump(sq) > 60, "surowa próbka ma szew");
assert.ok(edgeJump(seam) < 10, "po obróbce szew zanika (" + edgeJump(seam).toFixed(1) + ")");
var rot = rotate90({ w: 4, h: 2, data: new Uint8ClampedArray(32).fill(255) });
assert.equal(rot.w, 2); assert.equal(rot.h, 4);
assert.equal(prepareTexture(ramp, { size: 32 }).w, 32);
console.log("test_viz texture: OK");
import { flattenLighting } from "../src/lib/viz/texture.js";
var fl = flattenLighting(sq);
assert.ok(Math.abs(fl.data[(32 * 64) * 4] - fl.data[(32 * 64 + 63) * 4]) < 25, "wyrównanie oświetlenia usuwa gradient");
console.log("test_viz flatten: OK");
