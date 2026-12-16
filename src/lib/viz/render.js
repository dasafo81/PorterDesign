// Silnik wizualizacji: nakłada zasłonę/firanę na zdjęcie okna.
// Czysty JS na surowych pikselach RGBA ({w,h,data:Uint8ClampedArray}) — działa
// w przeglądarce (ImageData) i w Node (testy), bez canvasa i bibliotek.
//
// Układ współrzędnych "ściany" (cm): u w prawo od lewej krawędzi okna,
// v w dół od górnej krawędzi okna. Cztery narożniki okna na zdjęciu (TL,TR,BR,BL)
// wyznaczają homografię ściana -> zdjęcie, więc karnisz i fałdy leżą w perspektywie.
import { solveHomography, applyH, invertH } from "./homography.js";

var TAU = Math.PI * 2;

function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
function smooth(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

// ── szum 1D (deterministyczny) ──────────────────────────────────────────────
function hash(n) {
  var x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
function noise1(x, seed) {
  var i = Math.floor(x), f = x - i;
  var a = hash(i + seed * 17.3), b = hash(i + 1 + seed * 17.3);
  var t = f * f * (3 - 2 * f);
  return (a + (b - a) * t) * 2 - 1;
}

// ── tekstura: mipmapy + próbkowanie dwuliniowe z zawijaniem ─────────────────
var mipCache = new WeakMap();
function makeMips(tex) {
  var cached = mipCache.get(tex);
  if (cached) return cached;
  var levels = [tex];
  var cur = tex;
  while (cur.w > 4 && cur.h > 4) {
    var nw = cur.w >> 1, nh = cur.h >> 1;
    var d = new Float32Array(nw * nh * 3);
    for (var y = 0; y < nh; y++) {
      for (var x = 0; x < nw; x++) {
        for (var c = 0; c < 3; c++) {
          var s = 0;
          for (var dy = 0; dy < 2; dy++) for (var dx = 0; dx < 2; dx++) {
            s += cur.data[((y * 2 + dy) * cur.w + (x * 2 + dx)) * (cur.stride || 4) + c];
          }
          d[(y * nw + x) * 3 + c] = s / 4;
        }
      }
    }
    cur = { w: nw, h: nh, data: d, stride: 3 };
    levels.push(cur);
  }
  mipCache.set(tex, levels);
  return levels;
}
function sampleTex(level, fu, fv, out) {
  // fu,fv w zakresie 0..1 (zawijane)
  var w = level.w, h = level.h, st = level.stride || 4, d = level.data;
  var x = (fu - Math.floor(fu)) * w - 0.5, y = (fv - Math.floor(fv)) * h - 0.5;
  var x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
  var xa = ((x0 % w) + w) % w, xb = (xa + 1) % w, ya = ((y0 % h) + h) % h, yb = (ya + 1) % h;
  for (var c = 0; c < 3; c++) {
    var p00 = d[(ya * w + xa) * st + c], p10 = d[(ya * w + xb) * st + c];
    var p01 = d[(yb * w + xa) * st + c], p11 = d[(yb * w + xb) * st + c];
    out[c] = (p00 * (1 - tx) + p10 * tx) * (1 - ty) + (p01 * (1 - tx) + p11 * tx) * ty;
  }
}

// ── rozmycie pudełkowe (separowalne) na Float32 ─────────────────────────────
function boxBlur(src, w, h, r) {
  if (r < 1) return src;
  var tmp = new Float32Array(w * h), dst = new Float32Array(w * h);
  var x, y, k, acc, n = 2 * r + 1;
  for (y = 0; y < h; y++) {
    acc = 0;
    for (k = -r; k <= r; k++) acc += src[y * w + clamp(k, 0, w - 1)];
    for (x = 0; x < w; x++) {
      tmp[y * w + x] = acc / n;
      acc += src[y * w + clamp(x + r + 1, 0, w - 1)] - src[y * w + clamp(x - r, 0, w - 1)];
    }
  }
  for (x = 0; x < w; x++) {
    acc = 0;
    for (k = -r; k <= r; k++) acc += tmp[clamp(k, 0, h - 1) * w + x];
    for (y = 0; y < h; y++) {
      dst[y * w + x] = acc / n;
      acc += tmp[clamp(y + r + 1, 0, h - 1) * w + x] - tmp[clamp(y - r, 0, h - 1) * w + x];
    }
  }
  return dst;
}

// ── dopasowanie do światła na zdjęciu ───────────────────────────────────────
// Średnia jasność ściany wokół okna (bez samej szyby, która zwykle jest prześwietlona).
function surroundLuminance(bg, quad) {
  var xs = quad.map(function (p) { return p[0]; }), ys = quad.map(function (p) { return p[1]; });
  var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
  var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
  var mx = (x1 - x0) * 0.35, my = (y1 - y0) * 0.35;
  var H = solveHomography([[0, 0], [1, 0], [1, 1], [0, 1]], quad);
  var inv = invertH(H);
  var sum = 0, n = 0;
  var step = Math.max(2, Math.floor(Math.max(bg.w, bg.h) / 200));
  for (var y = Math.max(0, Math.floor(y0 - my)); y < Math.min(bg.h, y1 + my); y += step) {
    for (var x = Math.max(0, Math.floor(x0 - mx)); x < Math.min(bg.w, x1 + mx); x += step) {
      var q = applyH(inv, x + 0.5, y + 0.5);
      if (q[0] >= -0.05 && q[0] <= 1.05 && q[1] >= -0.05 && q[1] <= 1.05) continue; // szyba i rama
      var i = (y * bg.w + x) * 4;
      sum += (0.2126 * bg.data[i] + 0.7152 * bg.data[i + 1] + 0.0722 * bg.data[i + 2]) / 255;
      n++;
    }
  }
  return n ? sum / n : 0.55;
}

// ── jeden panel (płat tkaniny) ──────────────────────────────────────────────
function makePanels(layer, W, ov, full) {
  var total = W + 2 * ov, cover = clamp(layer.cover == null ? 1 : layer.cover, 0.12, 1);
  if ((layer.panels || 2) === 1) {
    var pw1 = total * cover;
    var a = layer.anchor === "right" ? W + ov - pw1 : layer.anchor === "center" ? -ov + (total - pw1) / 2 : -ov;
    return [{ u0: a, u1: a + pw1, fabW: total * full }];
  }
  var pw = (total / 2) * cover;
  // szerokość tkaniny jest stała (liczona dla zasłony zasuniętej) — po rozsunięciu
  // ta sama tkanina układa się na mniejszej szerokości, więc fałdy są gęstsze i głębsze
  var fw = (total / 2) * full;
  var seam = cover > 0.98 ? 0.6 : 0; // zasunięte płaty lekko na siebie, bez prześwitu na środku
  return [{ u0: -ov, u1: -ov + pw, fabW: fw, ovr: seam }, { u0: W + ov - pw, u1: W + ov, fabW: fw, ovr: 0 }];
}

// Profil fałdy: wysokość z(φ) i jej pochodna (do cieniowania).
function foldZ(phi) { return Math.sin(phi) + 0.2 * Math.sin(2 * phi + 1.3); }
function foldDz(phi) { return Math.cos(phi) + 0.4 * Math.cos(2 * phi + 1.3); }

var LIGHT = (function () { // światło z lewej-góry-przodu
  var l = [-0.55, 0, 0.85], n = Math.hypot(l[0], l[2]);
  return { x: l[0] / n, z: l[2] / n };
})();

// Renderuje jedną warstwę na `out` (zmienia out.data).
function renderLayer(out, ctx, layer, layerIdx) {
  var W = ctx.W, H = ctx.H, hom = ctx.hom, inv = ctx.inv, px = ctx.pxPerCm;
  var sheer = layer.kind === "sheer";
  var ov = layer.overhangCm == null ? 12 : layer.overhangCm;
  var rail = layer.railAboveCm == null ? 12 : layer.railAboveCm;
  var hemV = H + (layer.hemBelowCm == null ? 90 : layer.hemBelowCm); // v dolnej krawędzi
  var full = layer.fullness || 2;
  var foldCm = layer.foldCm || (sheer ? 11 : 15);
  var seed = (layer.seed || 1) + layerIdx * 7;
  var opacity = sheer ? (layer.opacity == null ? 0.55 : layer.opacity) : 1;
  var rodColor = layer.rodColor || [70, 62, 54];
  var panels = makePanels(layer, W, ov, full);
  var mips = makeMips(layer.texture);
  var tileCm = layer.tileCm || 40;
  var texAspect = layer.texture.h / layer.texture.w;
  var texPxPerCm = layer.texture.w / tileCm;
  var scrPxPerFabCm = px / (full / clamp(layer.cover == null ? 1 : layer.cover, 0.12, 1));
  var lvl = clamp(Math.floor(Math.log2(Math.max(1, texPxPerCm / scrPxPerFabCm))), 0, mips.length - 1);
  var level = mips[lvl];
  var gain = ctx.gain;
  var warm = ctx.warm;

  // obszar roboczy = rzut prostokąta tkaniny + margines na cień
  var shOff = 3.5 * px, shR = Math.max(2, Math.round(4 * px));
  var corners = [[-ov - 3, -rail - 3], [W + ov + 3, -rail - 3], [W + ov + 3, hemV + 6], [-ov - 3, hemV + 6]]
    .map(function (c) { return applyH(hom, c[0], c[1]); });
  var xs = corners.map(function (c) { return c[0]; }), ys = corners.map(function (c) { return c[1]; });
  var margin = Math.ceil(shOff + shR * 2) + 2;
  var rx0 = clamp(Math.floor(Math.min.apply(null, xs)) - margin, 0, out.w - 1);
  var rx1 = clamp(Math.ceil(Math.max.apply(null, xs)) + margin, 1, out.w);
  var ry0 = clamp(Math.floor(Math.min.apply(null, ys)) - margin, 0, out.h - 1);
  var ry1 = clamp(Math.ceil(Math.max.apply(null, ys)) + margin, 1, out.h);
  var rw = rx1 - rx0, rh = ry1 - ry0;
  var cov = new Float32Array(rw * rh);       // pokrycie tkaniną (0..1) — do cienia
  var col = new Float32Array(rw * rh * 4);   // kolor + alfa warstwy
  var tc = [0, 0, 0];

  for (var y = 0; y < rh; y++) {
    for (var x = 0; x < rw; x++) {
      var q = applyH(inv, rx0 + x + 0.5, ry0 + y + 0.5);
      var u = q[0], v = q[1];
      var idx = y * rw + x;

      // karnisz (pręt)
      var rodHalf = 1.1;
      if (Math.abs(v + rail) < rodHalf + 0.4 && u > -ov - 3 && u < W + ov + 3) {
        var dv = (v + rail) / rodHalf; // -1..1 po obwodzie
        var ra = clamp((rodHalf + 0.25 - Math.abs(v + rail)) * px, 0, 1);
        if (ra > 0) {
          var sh = 0.55 + 0.6 * Math.sqrt(Math.max(0, 1 - dv * dv)) * (1 - 0.35 * dv);
          var capU = Math.min(u + ov + 3, W + ov + 3 - u);
          var fin = capU < 3 ? 1.25 : 1; // zakończenia grubsze
          col[idx * 4] = rodColor[0] * sh * fin; col[idx * 4 + 1] = rodColor[1] * sh * fin;
          col[idx * 4 + 2] = rodColor[2] * sh * fin; col[idx * 4 + 3] = ra;
          cov[idx] = Math.max(cov[idx], ra * 0.6);
        }
      }

      for (var pi = 0; pi < panels.length; pi++) {
        var pn = panels[pi], pw = pn.u1 - pn.u0;
        if (u < pn.u0 - 1 || u > pn.u1 + 1) continue;
        var xl = (u - pn.u0) / pw;
        var ef = Math.min(pn.fabW / pw, 6);               // efektywna krotność marszczenia
        var nFolds = Math.max(2, Math.round(pn.fabW / (foldCm * full)));
        var drop = clamp((v + rail) / (hemV + rail), 0, 1);
        // fałdy: faza + powolne falowanie wzdłuż wysokości
        // fałdy nie są idealnie regularne: szerokość, głębokość i tor zmieniają się płynnie
        var fx = xl * nFolds;
        var sway = 0.34 * noise1(v / 70 + fx * 0.45, seed + pi) + 0.12 * noise1(v / 23 + 5 + fx, seed + 3 + pi);
        var phi = TAU * (fx + 0.07 * noise1(fx * 0.8, seed + 11 + pi)) + sway + 0.6 * drop * noise1(xl * 3, seed + 9);
        var amp = (0.30 + 0.30 * (Math.min(ef, 3.4) - 1)) * (0.7 + 0.3 * smooth(0, 0.5, drop))
          * (0.82 + 0.32 * noise1(fx * 0.7 + v / 140, seed + 4 + pi));
        if (sheer) amp *= 0.8;
        var z = foldZ(phi), dz = foldDz(phi);
        var slope = amp * dz;
        var nl = Math.sqrt(slope * slope + 1);
        var ndotl = (-slope * LIGHT.x + LIGHT.z) / nl;     // n = (-slope, 1)/nl
        var shade = clamp(ndotl / LIGHT.z, 0.28, 1.45);
        var ao = 0.72 + 0.28 * (z * 0.5 + 0.5);
        var occ = 1 - 0.22 * (1 - smooth(0, 0.14, drop)); // ciaśniej u karnisza
        // dolna krawędź podąża za fałdami
        var hem = hemV + 1.6 * z * amp;
        var dEdge = Math.min(u - pn.u0, pn.u1 + (pn.ovr || 0) - u, hem - v, v + rail - 0.2);
        var a = clamp(dEdge * px + 0.5, 0, 1);
        if (a <= 0) continue;

        var t = xl * pn.fabW + 0.7 * amp * z;            // współrzędna wzdłuż tkaniny (cm)
        var fv = (v + rail) + 0.2 * amp * Math.cos(phi);
        sampleTex(level, t / tileCm, fv / (tileCm * texAspect), tc);

        var k = shade * ao * occ * gain;
        var r = tc[0] * k * (1 + warm), g = tc[1] * k, b = tc[2] * k * (1 - warm);
        var alpha = a;
        if (sheer) {
          // w fałdach więcej warstw woalu = gęściej
          alpha = a * clamp(opacity * (0.85 + 0.9 * (1 - clamp(shade, 0, 1))) , 0.05, 0.95);
        }
        col[idx * 4] = r; col[idx * 4 + 1] = g; col[idx * 4 + 2] = b; col[idx * 4 + 3] = alpha;
        cov[idx] = Math.max(cov[idx], sheer ? a * 0.5 : a);
        break;
      }
    }
  }

  // cień na ścianie (przesunięty w prawo-dół, rozmyty), słabszy dla firany
  var shadow = boxBlur(boxBlur(cov, rw, rh, shR), rw, rh, Math.max(1, Math.round(shR / 2)));
  var shStrength = sheer ? 0.16 : 0.42;
  var dxs = Math.round(shOff), dys = Math.round(shOff * 0.7);
  var d = out.data;
  for (var yy = 0; yy < rh; yy++) {
    for (var xx = 0; xx < rw; xx++) {
      var i = yy * rw + xx;
      var oi = ((ry0 + yy) * out.w + (rx0 + xx)) * 4;
      var sx = xx - dxs, sy = yy - dys;
      var sv = sx >= 0 && sy >= 0 && sx < rw && sy < rh ? shadow[sy * rw + sx] : 0;
      var own = col[i * 4 + 3];
      var dark = 1 - shStrength * sv * (1 - Math.min(1, own));
      d[oi] *= dark; d[oi + 1] *= dark; d[oi + 2] *= dark;
      if (own > 0) {
        d[oi] = d[oi] * (1 - own) + col[i * 4] * own;
        d[oi + 1] = d[oi + 1] * (1 - own) + col[i * 4 + 1] * own;
        d[oi + 2] = d[oi + 2] * (1 - own) + col[i * 4 + 2] * own;
      }
    }
  }
}

// ── API ─────────────────────────────────────────────────────────────────────
// cfg: { quad:[[x,y]×4 px: TL,TR,BR,BL], widthCm, heightCm,
//        layers:[{kind:"curtain"|"sheer", texture:{w,h,data,stride?}, tileCm, fullness,
//                 railAboveCm, overhangCm, hemBelowCm, panels:1|2, cover:0..1, anchor,
//                 opacity, foldCm, rodColor, seed}],
//        tweaks:{brightness, warmth} }
// Zwraca nowy obraz {w,h,data}; wejściowy bg nie jest modyfikowany.
export function renderVisualization(bg, cfg) {
  var out = { w: bg.w, h: bg.h, data: new Uint8ClampedArray(bg.data) };
  // Float na czas obliczeń, żeby kolejne warstwy nie traciły precyzji
  var W = cfg.widthCm, Hh = cfg.heightCm;
  var hom = solveHomography([[0, 0], [W, 0], [W, Hh], [0, Hh]], cfg.quad);
  var inv = invertH(hom);
  var q = cfg.quad;
  var pxW = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]) / W;
  var pxH = Math.hypot(q[3][0] - q[0][0], q[3][1] - q[0][1]) / Hh;
  var lum = surroundLuminance(bg, cfg.quad);
  var tw = cfg.tweaks || {};
  var ctx = {
    W: W, H: Hh, hom: hom, inv: inv, pxPerCm: (pxW + pxH) / 2,
    gain: clamp(lum / 0.55, 0.62, 1.18) * (tw.brightness == null ? 1 : tw.brightness),
    warm: 0.08 * (tw.warmth || 0)
  };
  (cfg.layers || []).forEach(function (layer, i) { renderLayer(out, ctx, layer, i); });
  out.lum = lum;
  return out;
}
