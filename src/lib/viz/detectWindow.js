// Automatyczne wykrycie okna na zdjęciu pomieszczenia.
//  1) detectWindowAI        — Claude (vision) przez istniejące /api/claude; rozumie, co jest oknem,
//                             nawet z zasłonami, ramą i prześwietloną szybą. Wymaga zalogowania i limitu AI.
//  2) detectWindowHeuristic — bez sieci: szuka dużej, jasnej, prostokątnej plamy (szyba w dzień).
// Oba zwracają { quad:[[x,y]×4 w pikselach: TL,TR,BR,BL], floorY, source, confidence } albo null.

function cross(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }

// Porządkuje 4 punkty do kolejności TL,TR,BR,BL (po kącie wokół środka).
export function orderQuad(pts) {
  var cx = 0, cy = 0; pts.forEach(function (p) { cx += p[0] / 4; cy += p[1] / 4; });
  var s = pts.slice().sort(function (a, b) { return Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx); });
  // po sortowaniu rosnąco po kącie (oś Y w dół): zaczyna się od lewego-górnego sektora, idzie zgodnie z zegarem
  var start = 0, best = 1e18;
  s.forEach(function (p, i) { var d = p[0] + p[1]; if (d < best) { best = d; start = i; } });
  return [s[start], s[(start + 1) % 4], s[(start + 2) % 4], s[(start + 3) % 4]];
}

export function quadArea(q) {
  var a = 0; for (var i = 0; i < 4; i++) { var p = q[i], n = q[(i + 1) % 4]; a += p[0] * n[1] - n[0] * p[1]; }
  return Math.abs(a) / 2;
}

function isConvex(q) {
  var sign = 0;
  for (var i = 0; i < 4; i++) {
    var c = cross(q[i], q[(i + 1) % 4], q[(i + 2) % 4]);
    if (Math.abs(c) < 1e-9) return false;
    var s = c > 0 ? 1 : -1; if (sign && s !== sign) return false; sign = s;
  }
  return true;
}

// ── AI (Claude vision przez /api/claude) ────────────────────────────────────
export var DETECT_SYSTEM = "Analizujesz zdjęcia wnętrz dla salonu dekoracji okiennych. Odpowiadasz WYŁĄCZNIE jednym obiektem JSON, bez komentarza i bez znaczników markdown.";
export var DETECT_PROMPT =
  "Znajdź na zdjęciu GŁÓWNE okno (albo drzwi balkonowe/taras), na którym projektant zawiesi zasłony. " +
  "Współrzędne podaj ułamkami 0..1 (x w prawo od lewej krawędzi zdjęcia, y w dół od górnej). " +
  "Zwróć JSON: {\"found\":true|false, \"window\":[[x,y],[x,y],[x,y],[x,y]], \"floor_y\":liczba|null, \"has_curtains\":true|false, \"note\":\"krótko\"}. " +
  "\"window\" to 4 narożniki ZEWNĘTRZNEJ krawędzi ramy okna (lub widocznego otworu) w kolejności: lewy-górny, prawy-górny, prawy-dolny, lewy-dolny, " +
  "dokładnie wzdłuż krawędzi (uwzględnij perspektywę — okno na zdjęciu bywa trapezem). Jeśli okno jest częściowo poza kadrem, podaj narożniki tak, jak widać (nie zgaduj poza zdjęciem). " +
  "\"floor_y\" to wysokość linii styku ściany z podłogą tuż pod oknem (null, jeśli nie widać). Jeśli nie ma okna, zwróć {\"found\":false}.";

export function buildDetectPayload(base64Jpeg) {
  return {
    system: DETECT_SYSTEM,
    max_tokens: 400,
    messages: [{
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: base64Jpeg } },
        { type: "text", text: DETECT_PROMPT }
      ]
    }]
  };
}

// Odpowiedź modelu -> obiekt wyniku (albo null, jeśli bezużyteczna / niepoprawna geometria).
export function parseDetectResponse(text, w, h) {
  if (typeof text !== "string") return null;
  var m = text.match(/\{[\s\S]*\}/); if (!m) return null;
  var j; try { j = JSON.parse(m[0]); } catch (e) { return null; }
  if (!j || j.found === false || !Array.isArray(j.window) || j.window.length !== 4) return null;
  var pts = j.window.map(function (p) {
    if (!Array.isArray(p) || p.length < 2) return null;
    var x = +p[0], y = +p[1]; if (!isFinite(x) || !isFinite(y)) return null;
    return [Math.min(1, Math.max(0, x)) * w, Math.min(1, Math.max(0, y)) * h];
  });
  if (pts.some(function (p) { return !p; })) return null;
  var q = orderQuad(pts);
  var frac = quadArea(q) / (w * h);
  if (!isConvex(q) || frac < 0.01 || frac > 0.95) return null;
  var fy = j.floor_y == null ? null : +j.floor_y;
  var floorY = fy != null && isFinite(fy) && fy > 0 && fy <= 1 ? fy * h : null;
  var maxY = Math.max(q[2][1], q[3][1]);
  if (floorY != null && floorY < maxY) floorY = null; // podłoga nie może być nad oknem
  return { quad: q, floorY: floorY, hasCurtains: !!j.has_curtains, note: typeof j.note === "string" ? j.note.slice(0, 200) : "", source: "ai", confidence: 0.9 };
}

// base64Jpeg: zdjęcie zmniejszone do ~1024 px (limit /api/claude to 3 MB z obrazem).
// getToken: () => Promise<string> (token Supabase); fetchImpl do testów.
export async function detectWindowAI(base64Jpeg, w, h, getToken, fetchImpl) {
  var f = fetchImpl || fetch;
  var token = await getToken();
  var r = await f("/api/claude", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
    body: JSON.stringify(buildDetectPayload(base64Jpeg))
  });
  var data = await r.json();
  if (!r.ok || data.error) throw new Error((data.error && data.error.message) || ("Błąd AI " + r.status));
  var text = (data.content || []).map(function (b) { return b.text || ""; }).join("");
  return parseDetectResponse(text, w, h);
}

// ── Heurystyka: jasna prostokątna plama ─────────────────────────────────────
export function detectWindowHeuristic(img) {
  var sw = Math.min(200, img.w), sc = sw / img.w, sh = Math.max(1, Math.round(img.h * sc));
  var L = new Float32Array(sw * sh), cnt = new Float32Array(sw * sh), x, y, i;
  for (y = 0; y < img.h; y++) {
    var gy = Math.min(sh - 1, (y * sc) | 0);
    for (x = 0; x < img.w; x++) {
      var gx = Math.min(sw - 1, (x * sc) | 0), j = (y * img.w + x) * 4, k = gy * sw + gx;
      L[k] += 0.2126 * img.data[j] + 0.7152 * img.data[j + 1] + 0.0722 * img.data[j + 2]; cnt[k]++;
    }
  }
  var mean = 0, sorted = [];
  for (i = 0; i < L.length; i++) { L[i] = cnt[i] ? L[i] / cnt[i] : 0; mean += L[i]; sorted.push(L[i]); }
  mean /= L.length; sorted.sort(function (a, b) { return a - b; });
  var thr = Math.max(sorted[Math.floor(sorted.length * 0.88)], mean + 18);
  var bin = new Uint8Array(sw * sh);
  for (i = 0; i < L.length; i++) bin[i] = L[i] >= thr ? 1 : 0;
  // domknięcie (dylatacja + erozja 3x3), żeby szprosy i firany nie rozbijały szyby
  var morph = function (src, want) {
    var out = new Uint8Array(src.length);
    for (var yy = 0; yy < sh; yy++) for (var xx = 0; xx < sw; xx++) {
      var hit = want ? 0 : 1;
      for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
        var nx = xx + dx, ny = yy + dy, v = nx < 0 || ny < 0 || nx >= sw || ny >= sh ? 0 : src[ny * sw + nx];
        if (want && v) hit = 1; if (!want && !v) hit = 0;
      }
      out[yy * sw + xx] = hit;
    }
    return out;
  };
  var closed = morph(morph(morph(bin, true), true), false); closed = morph(closed, false);
  // składowe spójne
  var seen = new Uint8Array(sw * sh), best = null, stack = [];
  for (i = 0; i < closed.length; i++) {
    if (!closed[i] || seen[i]) continue;
    var pts = [], minX = 1e9, maxX = -1, minY = 1e9, maxY = -1;
    stack.push(i); seen[i] = 1;
    while (stack.length) {
      var p = stack.pop(), px = p % sw, py = (p / sw) | 0; pts.push(p);
      if (px < minX) minX = px; if (px > maxX) maxX = px; if (py < minY) minY = py; if (py > maxY) maxY = py;
      [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
        var nx = px + d[0], ny = py + d[1];
        if (nx >= 0 && ny >= 0 && nx < sw && ny < sh && closed[ny * sw + nx] && !seen[ny * sw + nx]) { seen[ny * sw + nx] = 1; stack.push(ny * sw + nx); }
      });
    }
    var area = pts.length, bbox = (maxX - minX + 1) * (maxY - minY + 1);
    if (area < sw * sh * 0.01) continue;
    // sufit, ściana albo podłoga w mocnym świetle rozciągają się przez cały kadr — okno nie
    if (maxX - minX + 1 > sw * 0.8 || maxY - minY + 1 > sh * 0.8) continue;
    // rotowany prostokąt: ekstrema po przekątnych dają narożniki także przy perspektywie
    var tl = null, tr = null, br = null, bl = null;
    pts.forEach(function (q) {
      var qx = q % sw, qy = (q / sw) | 0, s = qx + qy, d = qx - qy;
      if (!tl || s < tl.s) tl = { s: s, x: qx, y: qy }; if (!br || s > br.s) br = { s: s, x: qx, y: qy };
      if (!tr || d > tr.d) tr = { d: d, x: qx, y: qy }; if (!bl || d < bl.d) bl = { d: d, x: qx, y: qy };
    });
    var quad = [[tl.x, tl.y], [tr.x, tr.y], [br.x, br.y], [bl.x, bl.y]];
    var fill = area / Math.max(1, quadArea(quad));
    var score = area * Math.min(1, fill) * (fill > 0.55 ? 1 : 0.3);
    if (fill > 1.25 || !isConvex(quad)) continue;
    // okno na zdjęciu jest prawie prostokątem: boki ≲18° od pionu, góra/dół ≲22° od poziomu
    var sk = function (a, b, vert) { var dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]); return vert ? dx / Math.max(1, dy) : dy / Math.max(1, dx); };
    if (sk(quad[0], quad[3], true) > 0.33 || sk(quad[1], quad[2], true) > 0.33 || sk(quad[0], quad[1], false) > 0.4 || sk(quad[3], quad[2], false) > 0.4) continue;
    if (!best || score > best.score) best = { score: score, fill: Math.min(1, fill), quad: quad };
  }
  if (!best || best.fill < 0.55) return null;
  // powrót do pikseli zdjęcia (środki komórek -> krawędzie) i lekkie powiększenie o ramę (~4%)
  var q = best.quad.map(function (p) { return [(p[0] + 0.5) / sc, (p[1] + 0.5) / sc]; });
  var cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
  q = q.map(function (p) { return [Math.min(img.w - 1, Math.max(0, cx + (p[0] - cx) * 1.08)), Math.min(img.h - 1, Math.max(0, cy + (p[1] - cy) * 1.08))]; });
  return { quad: q, floorY: null, source: "heuristic", confidence: +(best.fill * 0.7).toFixed(2) };
}
