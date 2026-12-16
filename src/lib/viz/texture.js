// Przygotowanie zdjęcia próbki tkaniny do kafelkowania.
// Zdjęcie próbki nie jest "płynne" — po powieleniu widać szwy. Wycinamy środek kadru
// (bez krawędzi, tła i cienia) i łączymy brzegi techniką przesunięcia o pół obrazu
// z płynnym mieszaniem, dzięki czemu lewa/prawa i górna/dolna krawędź do siebie pasują.

// Środkowy kwadrat o boku frac * krótszy bok, zmniejszony do max `size` px.
export function cropCenterSquare(img, frac, size) {
  frac = frac || 0.7; size = size || 384;
  var side = Math.max(8, Math.floor(Math.min(img.w, img.h) * frac));
  var x0 = Math.floor((img.w - side) / 2), y0 = Math.floor((img.h - side) / 2);
  var out = Math.min(side, size), data = new Uint8ClampedArray(out * out * 4);
  for (var y = 0; y < out; y++) for (var x = 0; x < out; x++) {
    // uśrednianie bloku przy zmniejszaniu
    var sx0 = x0 + Math.floor(x * side / out), sx1 = Math.max(sx0 + 1, x0 + Math.floor((x + 1) * side / out));
    var sy0 = y0 + Math.floor(y * side / out), sy1 = Math.max(sy0 + 1, y0 + Math.floor((y + 1) * side / out));
    var r = 0, g = 0, b = 0, n = 0;
    for (var yy = sy0; yy < sy1; yy++) for (var xx = sx0; xx < sx1; xx++) {
      var i = (yy * img.w + xx) * 4; r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; n++;
    }
    var o = (y * out + x) * 4; data[o] = r / n; data[o + 1] = g / n; data[o + 2] = b / n; data[o + 3] = 255;
  }
  return { w: out, h: out, data: data };
}

// Waga 0 na brzegu, 1 w głębi: mieszamy tylko pas ~20% przy każdej krawędzi,
// więc środek próbki (i regularny wzór, np. pasy) zostaje nietknięty.
function edgeW(p, n) { var t = Math.min(1, Math.min(p, n - p) / (0.2 * n)); return t * t * (3 - 2 * t); }

// Płynne łączenie krawędzi: out = a*I(x,y) + (1-a)*I(x+w/2, y+h/2), a = 0 na brzegach, 1 w środku.
// Na brzegu out = obraz przesunięty, który jest okresowy, więc kafelek jest bez szwu.
export function makeSeamless(img) {
  var w = img.w, h = img.h, data = new Uint8ClampedArray(w * h * 4);
  var hw = w >> 1, hh = h >> 1;
  for (var y = 0; y < h; y++) {
    var ay = edgeW(y + 0.5, h);
    for (var x = 0; x < w; x++) {
      var a = ay * edgeW(x + 0.5, w);
      var i = (y * w + x) * 4, j = (((y + hh) % h) * w + ((x + hw) % w)) * 4;
      data[i] = img.data[i] * a + img.data[j] * (1 - a);
      data[i + 1] = img.data[i + 1] * a + img.data[j + 1] * (1 - a);
      data[i + 2] = img.data[i + 2] * a + img.data[j + 2] * (1 - a);
      data[i + 3] = 255;
    }
  }
  return { w: w, h: h, data: data };
}

// Obrót o 90° w prawo (gdy wzór na zdjęciu próbki leży "bokiem" względem kierunku tkaniny).
export function rotate90(img) {
  var w = img.w, h = img.h, data = new Uint8ClampedArray(w * h * 4);
  for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
    var i = (y * w + x) * 4, o = (x * h + (h - 1 - y)) * 4;
    data[o] = img.data[i]; data[o + 1] = img.data[i + 1]; data[o + 2] = img.data[i + 2]; data[o + 3] = 255;
  }
  return { w: h, h: w, data: data };
}

// Wyrównanie oświetlenia: zdjęcie próbki często jest jaśniejsze z jednej strony.
// Dzielimy przez bardzo rozmyte tło (siatka 8x8 + interpolacja), zachowując średnią barwę.
export function flattenLighting(img) {
  var G = 8, w = img.w, h = img.h, cell = new Float32Array(G * G * 3), cnt = new Float32Array(G * G), mean = [0, 0, 0], i, c;
  for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
    var gi = Math.min(G - 1, (y * G / h) | 0) * G + Math.min(G - 1, (x * G / w) | 0); cnt[gi]++;
    for (c = 0; c < 3; c++) { var v = img.data[(y * w + x) * 4 + c]; cell[gi * 3 + c] += v; mean[c] += v; }
  }
  for (i = 0; i < G * G; i++) for (c = 0; c < 3; c++) cell[i * 3 + c] /= cnt[i];
  for (c = 0; c < 3; c++) mean[c] /= w * h;
  var out = new Uint8ClampedArray(w * h * 4);
  for (y = 0; y < h; y++) {
    var fy = Math.min(G - 1.001, Math.max(0, y * G / h - 0.5)), y0 = fy | 0, ty = fy - y0;
    for (x = 0; x < w; x++) {
      var fx = Math.min(G - 1.001, Math.max(0, x * G / w - 0.5)), x0 = fx | 0, tx = fx - x0;
      for (c = 0; c < 3; c++) {
        var bl = (cell[(y0 * G + x0) * 3 + c] * (1 - tx) + cell[(y0 * G + x0 + 1) * 3 + c] * tx) * (1 - ty)
               + (cell[((y0 + 1) * G + x0) * 3 + c] * (1 - tx) + cell[((y0 + 1) * G + x0 + 1) * 3 + c] * tx) * ty;
        out[(y * w + x) * 4 + c] = img.data[(y * w + x) * 4 + c] * mean[c] / Math.max(8, bl);
      }
      out[(y * w + x) * 4 + 3] = 255;
    }
  }
  return { w: w, h: h, data: out };
}

// Wszystko naraz dla wgranego zdjęcia próbki.
export function prepareTexture(img, opts) {
  opts = opts || {};
  var t = cropCenterSquare(img, opts.crop || 0.7, opts.size || 384);
  if (opts.flatten !== false) t = flattenLighting(t);
  if (opts.rotate) t = rotate90(t);
  return opts.seamless === false ? t : makeSeamless(t);
}
