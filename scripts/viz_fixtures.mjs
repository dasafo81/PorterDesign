// Syntetyczne dane testowe dla silnika wizualizacji: "zdjęcie" pokoju z oknem
// (renderowane przez homografię, więc perspektywa jest prawdziwa) i tekstury tkanin.
import { solveHomography, invertH, applyH } from "../src/lib/viz/homography.js";

function hash2(x, y, s) { var n = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453; return n - Math.floor(n); }
// szum wartościowy z okresem P (kafelkuje się)
function pnoise(x, y, P, s) {
  var xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  var m = function (a) { return ((a % P) + P) % P; };
  var a = hash2(m(xi), m(yi), s), b = hash2(m(xi + 1), m(yi), s), c = hash2(m(xi), m(yi + 1), s), d = hash2(m(xi + 1), m(yi + 1), s);
  var u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

export const WINDOW = { widthCm: 140, heightCm: 150 };

export function makeRoomPhoto(w, h, quad, opts) {
  opts = opts || {};
  var W = WINDOW.widthCm, Hh = WINDOW.heightCm;
  var hom = solveHomography([[0, 0], [W, 0], [W, Hh], [0, Hh]], quad), inv = invertH(hom);
  var data = new Uint8ClampedArray(w * h * 4);
  var floorV = Hh + 90, wall = opts.wall || [226, 220, 208];
  for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
    var q = applyH(inv, x + 0.5, y + 0.5), u = q[0], v = q[1], c;
    var inWin = u > -2 && u < W + 2 && v > -2 && v < Hh + 2;
    if (v > floorV) { // podłoga (parkiet) — poza płaszczyzną ściany, ale wystarczy do testu
      var f = 0.75 + 0.25 * pnoise(u / 6, v / 40, 64, 3);
      c = [150 * f, 108 * f, 70 * f];
    } else if (v > floorV - 9) { c = [240, 238, 232]; }            // listwa
    else if (v < -48) { c = [244, 242, 238]; }                      // sufit/fryz
    else if (inWin) {
      var inGlass = u > 6 && u < W - 6 && v > 6 && v < Hh - 6 && !(Math.abs(u - W / 2) < 2.2) && !(Math.abs(v - Hh * 0.38) < 2.2);
      if (inGlass) { // niebo + drzewa
        var sky = 1 - v / Hh;
        var tree = pnoise(u / 14, v / 14, 32, 5) > 0.62 && v > Hh * 0.55 ? 1 : 0;
        c = tree ? [92, 118, 80] : [168 + 60 * sky, 205 + 36 * sky, 240 + 12 * sky];
      } else { c = [252, 252, 250]; }                                  // rama
      if (v > Hh && v < Hh + 2) c = [235, 233, 228];
    } else if (v > Hh && v < Hh + 5 && u > -8 && u < W + 8) { c = [248, 246, 242]; } // parapet
    else {
      var n = 0.96 + 0.05 * pnoise(u / 9, v / 9, 128, 8);
      var light = 1.04 - 0.00022 * ((u - W / 2) * (u - W / 2) / 40) - 0.0003 * Math.max(0, v - 120);
      c = [wall[0] * n * light, wall[1] * n * light, wall[2] * n * light];
    }
    var i = (y * w + x) * 4; data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  }
  return { w: w, h: h, data: data };
}

// Tekstury: kwadrat 256 px, kafelkują się; tileCm = szerokość powtórzenia
export function makeTexture(kind, size) {
  size = size || 256;
  var data = new Uint8ClampedArray(size * size * 4);
  for (var y = 0; y < size; y++) for (var x = 0; x < size; x++) {
    var fx = x / size, fy = y / size, c;
    // splot: nitki osnowy i wątku
    var warp = 0.5 + 0.5 * Math.sin(fx * 64 * Math.PI * 2), weft = 0.5 + 0.5 * Math.sin(fy * 64 * Math.PI * 2);
    var weave = (x + y) % 2 ? warp : weft;
    var slub = pnoise(fx * 8, fy * 64, 8, 2);
    if (kind === "len") { // len naturalny, beż
      var k = 0.80 + 0.12 * weave + 0.16 * (slub - 0.5);
      c = [198 * k, 184 * k, 160 * k];
    } else if (kind === "pasy") { // granatowe pasy na ecru
      var stripe = Math.sin(fx * 5 * Math.PI * 2) > 0.2 ? 1 : 0;
      var kk = 0.86 + 0.12 * weave + 0.1 * (slub - 0.5);
      c = stripe ? [42 * kk, 62 * kk, 108 * kk] : [226 * kk, 220 * kk, 206 * kk];
    } else if (kind === "welur") { // butelkowa zieleń
      var vk = 0.7 + 0.45 * pnoise(fx * 32, fy * 32, 32, 4) + 0.1 * weave;
      c = [24 * vk, 66 * vk, 52 * vk];
    } else { // woal — jasny, z nierównością
      var wk = 0.90 + 0.08 * weave + 0.12 * (slub - 0.5);
      c = [245 * wk, 243 * wk, 238 * wk];
    }
    var i = (y * size + x) * 4; data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  }
  return { w: size, h: size, data: data };
}
