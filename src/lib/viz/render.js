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

// ── analiza sceny: światło, kolor i ziarno zdjęcia ───────────────────────────
// Z pierścienia ściany wokół okna (bez szyby, która bywa prześwietlona) wyciągamy:
//  lum   — średnia jasność 0..1 (poziom światła w pokoju),
//  tint  — kolor oświetlenia (ciepłe/zimne światło) względem szarości,
//  lightX— z której strony jest jaśniej (-1 lewa .. +1 prawa) => kierunek światła na fałdach,
//  noise — poziom ziarna matrycy (odch. std. jasności), żeby zasłona nie była "czystsza" niż reszta zdjęcia.
function analyzeScene(bg, quad) {
  var xs = quad.map(function (p) { return p[0]; }), ys = quad.map(function (p) { return p[1]; });
  var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
  var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
  var mx = (x1 - x0) * 0.5, my = (y1 - y0) * 0.35;
  var inv = invertH(solveHomography([[0, 0], [1, 0], [1, 1], [0, 1]], quad));
  var step = Math.max(2, Math.floor(Math.max(bg.w, bg.h) / 220));
  var cx = (x0 + x1) / 2, sum = 0, n = 0, rgb = [0, 0, 0], lsum = 0, ln = 0, rsum = 0, rn = 0, dev = 0, dn = 0;
  function lumAt(x, y) { var i = (y * bg.w + x) * 4; return 0.2126 * bg.data[i] + 0.7152 * bg.data[i + 1] + 0.0722 * bg.data[i + 2]; }
  for (var y = Math.max(1, Math.floor(y0 - my)); y < Math.min(bg.h - 1, y1 + my); y += step) {
    for (var x = Math.max(1, Math.floor(x0 - mx)); x < Math.min(bg.w - 1, x1 + mx); x += step) {
      var q = applyH(inv, x + 0.5, y + 0.5);
      if (q[0] >= -0.08 && q[0] <= 1.08 && q[1] >= -0.08 && q[1] <= 1.08) continue;
      var i = (y * bg.w + x) * 4, L = lumAt(x, y);
      sum += L; n++; rgb[0] += bg.data[i]; rgb[1] += bg.data[i + 1]; rgb[2] += bg.data[i + 2];
      if (x < cx) { lsum += L; ln++; } else { rsum += L; rn++; }
      dev += Math.abs(L - (lumAt(x - 1, y) + lumAt(x + 1, y) + lumAt(x, y - 1) + lumAt(x, y + 1)) / 4); dn++;
    }
  }
  if (!n) return { lum: 0.55, tint: [1, 1, 1], lightX: -0.4, noise: 1.2 };
  var m = [rgb[0] / n, rgb[1] / n, rgb[2] / n], g = (m[0] + m[1] + m[2]) / 3 || 1;
  var asym = ln && rn ? (rsum / rn - lsum / ln) / ((rsum / rn + lsum / ln) / 2 + 1) : 0;
  var lx = clamp(asym * 3, -0.75, 0.75);
  if (Math.abs(lx) < 0.2) lx = lx < 0 ? -0.2 : lx > 0 ? 0.2 : -0.3; // brak wyraźnej asymetrii: lekkie światło z boku
  return {
    lum: sum / n / 255,
    tint: [clamp(m[0] / g, 0.8, 1.2), 1, clamp(m[2] / g, 0.8, 1.2)].map(function (v, i) { return i === 1 ? clamp(m[1] / g, 0.85, 1.15) : v; }),
    lightX: lx,
    noise: clamp(1.25 * dev / Math.max(1, dn), 0, 5)
  };
}

// ── jeden panel (płat tkaniny) ──────────────────────────────────────────────
function makePanels(layer, W, ov, full) {
  var total = W + 2 * ov, cover = clamp(layer.cover == null ? 1 : layer.cover, 0.12, 1);
  if ((layer.panels || 2) === 1) {
    var pw1 = total * cover;
    var a = layer.anchor === "right" ? W + ov - pw1 : layer.anchor === "center" ? -ov + (total - pw1) / 2 : -ov;
    return [{ u0: a, u1: a + pw1, fabW: total * full, outerL: true, outerR: true }];
  }
  var pw = (total / 2) * cover;
  // szerokość tkaniny jest stała (liczona dla zasłony zasuniętej) — po rozsunięciu
  // ta sama tkanina układa się na mniejszej szerokości, więc fałdy są gęstsze i głębsze
  var fw = (total / 2) * full;
  var seam = cover > 0.98 ? 1.5 : 0; // zasunięte płaty lekko na siebie, bez prześwitu na środku
  return [{ u0: -ov, u1: -ov + pw, fabW: fw, ovr: seam, outerL: true }, { u0: W + ov - pw, u1: W + ov, fabW: fw, ovr: 0, outerR: true }];
}

// Profil fałdy: okrągłe grzbiety i ostre załamania (doliny), jak w prawdziwej zasłonie.
// Zwraca [z, dz/dφ]; z ∈ [-1,1] (-1 = załamanie), pochodna obcięta, by nie dawać nieskończonych skoków.
function foldProfile(phi) {
  var ph = phi - TAU * Math.floor(phi / TAU);
  var s = Math.max(Math.sin(ph / 2), 0.0001);
  return [2 * Math.pow(s, 0.8) - 1, 0.8 * Math.cos(ph / 2) * Math.pow(Math.max(s, 0.08), -0.2)];
}

// Pseudolosowe ziarno 0..1 dla piksela (stałe dla danej pozycji => render deterministyczny).
function grain(x, y) { var n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; return n - Math.floor(n); }

// Renderuje jedną warstwę na `out` (zmienia out.data).
function renderLayer(out, ctx, layer, layerIdx) {
  var W = ctx.W, H = ctx.H, hom = ctx.hom, inv = ctx.inv, px = ctx.pxPerCm, sc = ctx.scene;
  var sheer = layer.kind === "sheer";
  var ov = layer.overhangCm == null ? 12 : layer.overhangCm;
  var rail = layer.railAboveCm == null ? 12 : layer.railAboveCm;
  var hemV = H + (layer.hemBelowCm == null ? 90 : layer.hemBelowCm); // v dolnej krawędzi
  var full = layer.fullness || 2;
  var foldCm = layer.foldCm || (sheer ? 11 : 15);
  var seed = (layer.seed || 1) + layerIdx * 7;
  var opacity = sheer ? (layer.opacity == null ? 0.55 : layer.opacity) : 1;
  var sheen = layer.sheen == null ? (sheer ? 0.03 : 0.07) : layer.sheen;
  var rodColor = layer.rodColor || [70, 62, 54];
  var panels = makePanels(layer, W, ov, full);
  var cover1 = layer.cover == null ? 1 : layer.cover;
  var mips = makeMips(layer.texture);
  var tileCm = layer.tileCm || 40;
  var texAspect = layer.texture.h / layer.texture.w;
  var texPxPerCm = layer.texture.w / tileCm;
  var scrPxPerFabCm = px / (full / clamp(layer.cover == null ? 1 : layer.cover, 0.12, 1));
  var lvl = clamp(Math.floor(Math.log2(Math.max(1, texPxPerCm / scrPxPerFabCm))), 0, mips.length - 1);
  var level = mips[lvl];
  var gain = ctx.gain, warm = ctx.warm;
  // kierunek światła z analizy sceny: lx (lewo/prawo), lekko z góry i z przodu
  var lx = sc.lightX, ly = -0.28, lz = 0.85, ll = Math.hypot(lx, ly, lz); lx /= ll; ly /= ll; lz /= ll;
  var hx = lx, hy = ly, hz = lz + 1, hl = Math.hypot(hx, hy, hz); hx /= hl; hy /= hl; hz /= hl; // wektor połówkowy (V = oś Z)
  var tint = sc.tint.map(function (t) { return 1 + (t - 1) * 0.6; });

  // obszar roboczy = rzut prostokąta tkaniny + margines na cień
  var shOff = 3.5 * px, shR = Math.max(2, Math.round(4 * px));
  var corners = [[-ov - 4, -rail - 4], [W + ov + 4, -rail - 4], [W + ov + 4, hemV + 8], [-ov - 4, hemV + 8]]
    .map(function (c) { return applyH(hom, c[0], c[1]); });
  var xs = corners.map(function (c) { return c[0]; }), ys = corners.map(function (c) { return c[1]; });
  var margin = Math.ceil(shOff + shR * 2) + 3;
  var rx0 = clamp(Math.floor(Math.min.apply(null, xs)) - margin, 0, out.w - 1);
  var rx1 = clamp(Math.ceil(Math.max.apply(null, xs)) + margin, 1, out.w);
  var ry0 = clamp(Math.floor(Math.min.apply(null, ys)) - margin, 0, out.h - 1);
  var ry1 = clamp(Math.ceil(Math.max.apply(null, ys)) + margin, 1, out.h);
  var rw = rx1 - rx0, rh = ry1 - ry0;
  var cov = new Float32Array(rw * rh);       // pokrycie tkaniną (0..1) — do cienia
  var col = new Float32Array(rw * rh * 4);   // kolor*alfa (premultiplied) + alfa
  var tc = [0, 0, 0];

  for (var y = 0; y < rh; y++) {
    for (var x = 0; x < rw; x++) {
      var q = applyH(inv, rx0 + x + 0.5, ry0 + y + 0.5);
      var u = q[0], v = q[1];
      var idx = y * rw + x;

      // karnisz (pręt) z zakończeniami
      var rodHalf = 1.1;
      if (Math.abs(v + rail) < rodHalf + 0.4 && u > -ov - 3 && u < W + ov + 3) {
        var dv = (v + rail) / rodHalf;
        var ra = clamp((rodHalf + 0.25 - Math.abs(v + rail)) * px, 0, 1);
        if (ra > 0) {
          var shr = 0.45 + 0.7 * Math.sqrt(Math.max(0, 1 - dv * dv)) * (1 - 0.35 * dv);
          var capU = Math.min(u + ov + 3, W + ov + 3 - u), fin = capU < 3 ? 1.25 : 1;
          var rk = shr * fin * (0.5 + 0.5 * sc.lum + 0.2);
          col[idx * 4] = rodColor[0] * rk * ra; col[idx * 4 + 1] = rodColor[1] * rk * ra;
          col[idx * 4 + 2] = rodColor[2] * rk * ra; col[idx * 4 + 3] = ra;
          cov[idx] = Math.max(cov[idx], ra * 0.6);
        }
      }

      // na styku płatów wybieramy ten, który głębiej pokrywa punkt (inaczej brzeg pierwszego
      // z częściową alfą "zabierał" piksel drugiemu i zostawał jasny prześwit)
      var pick = -1, pickD = -1e9;
      for (var pj = 0; pj < panels.length; pj++) {
        var pq = panels[pj], euq = 0.9 * noise1(v / 38, seed + 21 + pj);
        var du = Math.min(u - pq.u0 - (pq.outerL || cover1 < 1 ? euq : 0), pq.u1 + (pq.ovr || 0) - u + (pq.outerR || cover1 < 1 ? euq : 0));
        if (du > pickD) { pickD = du; pick = pj; }
      }
      if (pick < 0 || pickD < -1) continue;
      for (var pi = pick; pi === pick; pi++) {
        var pn = panels[pi], pw = pn.u1 - pn.u0;
        var xl = (u - pn.u0) / pw;
        var ef = Math.min(pn.fabW / pw, 6);               // efektywna krotność marszczenia
        var nFolds = Math.max(2, Math.round(pn.fabW / (foldCm * full)));
        var drop = clamp((v + rail) / (hemV + rail), 0, 1);
        var head = 1 - smooth(0, 14, v + rail);           // marszczenie przy karniszu jest gęstsze
        // fałdy nieregularne: szerokość, głębokość i tor zmieniają się płynnie
        var fx = xl * nFolds;
        var sway = 0.55 * noise1(v / 60 + fx * 0.45, seed + pi) + 0.16 * noise1(v / 21 + 5 + fx, seed + 3 + pi);
        var phi = TAU * (fx + 0.17 * noise1(fx * 0.6, seed + 11 + pi) + 0.06 * noise1(fx * 2.3 + v / 90, seed + 13 + pi)) + sway + 0.6 * drop * noise1(xl * 3, seed + 9);
        var amp = (0.30 + 0.30 * (Math.min(ef, 3.4) - 1)) * (0.7 + 0.3 * smooth(0, 0.5, drop)) * (1 + 0.45 * head)
          * (0.78 + 0.5 * noise1(fx * 0.7 + v / 140, seed + 4 + pi));
        if (sheer) amp *= 0.8;
        var fp = foldProfile(phi), z = fp[0];
        // normalna: nachylenie fałdy + drobne zmarszczki (poziome i pionowe)
        var sl = amp * 1.15 * fp[1] + 0.10 * noise1(u / 2.4 + v / 11, seed + 17);
        var slv = 0.16 * noise1(u / 7 + v / 26, seed + 31) + 0.05 * noise1(v / 3.1 + u, seed + 41);
        var nl = Math.sqrt(sl * sl + slv * slv + 1);
        var nx = -sl / nl, ny = -slv / nl, nz = 1 / nl;
        var ndl = nx * lx + ny * ly + nz * lz;
        var diff = clamp((ndl + 0.3) / (1.3 * lz), 0, 1.5);  // owinięte oświetlenie: tkanina nie ma czarnych cieni
        var shade = 0.28 + 0.80 * diff;
        var nh = Math.max(0, nx * hx + ny * hy + nz * hz);
        var spec = sheen * Math.pow(nh, 12) * 255;
        var ao = 0.50 + 0.50 * smooth(-1, 0.45, z);        // załamania ciemniejsze
        var occ = 1 - 0.22 * head;                        // ciaśniej i ciemniej u karnisza
        var contact = 1 - 0.20 * (1 - smooth(0, 7, hemV - v)); // przy dolnej krawędzi
        // brzegi: lekko nierówne, dolna krawędź podąża za fałdami
        var eu = 0.9 * noise1(v / 38, seed + 21 + pi);
        var hem = hemV + 3.0 * amp * z + 1.2 * noise1(fx * 0.6, seed + 5);
        var dEdge = Math.min(u - pn.u0 - (pn.outerL || cover1 < 1 ? eu : 0), pn.u1 + (pn.ovr || 0) - u + (pn.outerR || cover1 < 1 ? eu : 0), hem - v, v + rail - 0.2);
        var a = clamp(dEdge * px + 0.5, 0, 1);
        if (a <= 0) continue;

        var t = xl * pn.fabW + 0.7 * amp * z;
        var fv = (v + rail) + 0.2 * amp * Math.cos(phi);
        sampleTex(level, t / tileCm, fv / (tileCm * texAspect), tc);

        var k = shade * ao * occ * contact * gain;
        var r = tc[0] * k * (1 + warm) * tint[0], g = tc[1] * k * tint[1], b = tc[2] * k * (1 - warm) * tint[2];
        // ziarno matrycy jak na reszcie zdjęcia + nieco rozświetlenia (połysk)
        var gn = (grain(rx0 + x, ry0 + y) + grain(ry0 + y + 7, rx0 + x + 3) - 1) * sc.noise * 1.7;
        r += spec + gn; g += spec + gn; b += spec + gn;
        var alpha = a;
        if (sheer) alpha = a * clamp(opacity * (0.85 + 0.9 * (1 - clamp(shade, 0, 1))), 0.05, 0.95);
        col[idx * 4] = r * alpha; col[idx * 4 + 1] = g * alpha; col[idx * 4 + 2] = b * alpha; col[idx * 4 + 3] = alpha;
        cov[idx] = Math.max(cov[idx], sheer ? a * 0.5 : a);
        break;
      }
    }
  }

  // łagodna ostrość: zdjęcia z telefonu nie mają pikselowo ostrych krawędzi (kernel [1 2 1], premultiplied)
  var soft = ctx.softness;
  if (soft > 0) {
    var tmp = new Float32Array(col.length), ch, i2;
    for (y = 0; y < rh; y++) for (x = 0; x < rw; x++) for (ch = 0; ch < 4; ch++) {
      i2 = (y * rw + x) * 4 + ch;
      var l = x > 0 ? col[i2 - 4] : col[i2], rr = x < rw - 1 ? col[i2 + 4] : col[i2];
      tmp[i2] = col[i2] * (1 - soft) + soft * (l + 2 * col[i2] + rr) / 4;
    }
    for (y = 0; y < rh; y++) for (x = 0; x < rw; x++) for (ch = 0; ch < 4; ch++) {
      i2 = (y * rw + x) * 4 + ch;
      var u2 = y > 0 ? tmp[i2 - rw * 4] : tmp[i2], d2 = y < rh - 1 ? tmp[i2 + rw * 4] : tmp[i2];
      col[i2] = tmp[i2] * (1 - soft) + soft * (u2 + 2 * tmp[i2] + d2) / 4;
    }
  }

  // firana: tło widać przez nią rozmyte (woal rozprasza światło), a jasne tło rozświetla tkaninę
  var d = out.data, blurC = null;
  if (sheer) {
    var br = Math.max(1, Math.round(2.2 * px));
    blurC = [0, 1, 2].map(function (c) {
      var plane = new Float32Array(rw * rh);
      for (var yy = 0; yy < rh; yy++) for (var xx = 0; xx < rw; xx++) plane[yy * rw + xx] = d[((ry0 + yy) * out.w + (rx0 + xx)) * 4 + c];
      return boxBlur(boxBlur(plane, rw, rh, br), rw, rh, br);
    });
  }

  // cień na ścianie (strona przeciwna do światła), słabszy dla firany i w jasnym pokoju
  var shadow = boxBlur(boxBlur(cov, rw, rh, shR), rw, rh, Math.max(1, Math.round(shR / 2)));
  var shStrength = (sheer ? 0.12 : 0.30) + (sheer ? 0.1 : 0.3) * sc.lum;
  var side = sc.lightX > 0 ? -1 : 1;
  var dxs = Math.round(shOff * side), dys = Math.round(shOff * 0.7);
  for (var yy = 0; yy < rh; yy++) {
    for (var xx = 0; xx < rw; xx++) {
      var i = yy * rw + xx, oi = ((ry0 + yy) * out.w + (rx0 + xx)) * 4;
      var sx = xx - dxs, sy = yy - dys;
      var sv = sx >= 0 && sy >= 0 && sx < rw && sy < rh ? shadow[sy * rw + sx] : 0;
      var own = col[i * 4 + 3];
      var dark = 1 - shStrength * sv * (1 - Math.min(1, own));
      var base0 = d[oi] * dark, base1 = d[oi + 1] * dark, base2 = d[oi + 2] * dark;
      if (own > 0) {
        if (sheer) { // mieszanie z rozmytym tłem proporcjonalnie do gęstości woalu
          var m = clamp(own * 1.1, 0, 1);
          base0 = base0 * (1 - m) + blurC[0][i] * m; base1 = base1 * (1 - m) + blurC[1][i] * m; base2 = base2 * (1 - m) + blurC[2][i] * m;
          var glow = own * 0.22; // jasne tło "przebija" przez tkaninę
          d[oi] = base0 * (1 - own) + col[i * 4] + blurC[0][i] * glow;
          d[oi + 1] = base1 * (1 - own) + col[i * 4 + 1] + blurC[1][i] * glow;
          d[oi + 2] = base2 * (1 - own) + col[i * 4 + 2] + blurC[2][i] * glow;
        } else {
          d[oi] = base0 * (1 - own) + col[i * 4];
          d[oi + 1] = base1 * (1 - own) + col[i * 4 + 1];
          d[oi + 2] = base2 * (1 - own) + col[i * 4 + 2];
        }
      } else { d[oi] = base0; d[oi + 1] = base1; d[oi + 2] = base2; }
    }
  }
}

// ── API ─────────────────────────────────────────────────────────────────────
// cfg: { quad:[[x,y]×4 px: TL,TR,BR,BL], widthCm, heightCm,
//        layers:[{kind:"curtain"|"sheer", texture:{w,h,data,stride?}, tileCm, fullness,
//                 railAboveCm, overhangCm, hemBelowCm, panels:1|2, cover:0..1, anchor,
//                 opacity, foldCm, sheen, rodColor, seed}],
//        tweaks:{brightness, warmth, softness 0..1} }
// Zwraca nowy obraz {w,h,data}; wejściowy bg nie jest modyfikowany.
export function renderVisualization(bg, cfg) {
  var out = { w: bg.w, h: bg.h, data: new Uint8ClampedArray(bg.data) };
  var W = cfg.widthCm, Hh = cfg.heightCm;
  var hom = solveHomography([[0, 0], [W, 0], [W, Hh], [0, Hh]], cfg.quad);
  var inv = invertH(hom);
  var q = cfg.quad;
  var pxW = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]) / W;
  var pxH = Math.hypot(q[3][0] - q[0][0], q[3][1] - q[0][1]) / Hh;
  var scene = analyzeScene(bg, cfg.quad);
  var tw = cfg.tweaks || {};
  var ctx = {
    W: W, H: Hh, hom: hom, inv: inv, pxPerCm: (pxW + pxH) / 2, scene: scene,
    gain: clamp(scene.lum / 0.55, 0.62, 1.18) * (tw.brightness == null ? 1 : tw.brightness),
    warm: 0.08 * (tw.warmth || 0),
    softness: tw.softness == null ? 0.65 : tw.softness
  };
  (cfg.layers || []).forEach(function (layer, i) { renderLayer(out, ctx, layer, i); });
  out.lum = scene.lum;
  out.scene = scene;
  return out;
}
