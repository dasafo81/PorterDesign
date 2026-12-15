// Homografia 3x3: płaszczyzna ściany (cm) <-> piksele zdjęcia.
// Macierz to tablica 9 liczb [h0..h8] (wierszami).

// Znajdź H tak, by H(src[i]) = dst[i] dla 4 par punktów.
export function solveHomography(src, dst) {
  var A = [], b = [], i, j, k;
  for (i = 0; i < 4; i++) {
    var x = src[i][0], y = src[i][1], u = dst[i][0], v = dst[i][1];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  // eliminacja Gaussa z wyborem elementu głównego
  for (i = 0; i < 8; i++) {
    var p = i;
    for (j = i + 1; j < 8; j++) if (Math.abs(A[j][i]) > Math.abs(A[p][i])) p = j;
    if (Math.abs(A[p][i]) < 1e-12) throw new Error("Zdegenerowany czworokąt okna");
    var tA = A[i]; A[i] = A[p]; A[p] = tA;
    var tb = b[i]; b[i] = b[p]; b[p] = tb;
    for (j = i + 1; j < 8; j++) {
      var f = A[j][i] / A[i][i];
      for (k = i; k < 8; k++) A[j][k] -= f * A[i][k];
      b[j] -= f * b[i];
    }
  }
  var h = new Array(8);
  for (i = 7; i >= 0; i--) {
    var s = b[i];
    for (j = i + 1; j < 8; j++) s -= A[i][j] * h[j];
    h[i] = s / A[i][i];
  }
  h.push(1);
  return h;
}

export function applyH(H, x, y) {
  var w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

export function invertH(H) {
  var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7], i = H[8];
  var A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  var det = a * A + b * B + c * C;
  return [
    A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
    C / det, -(a * h - b * g) / det, (a * e - b * d) / det
  ];
}
