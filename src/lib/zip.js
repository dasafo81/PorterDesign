// Minimalny writer plików ZIP (bez zależności) — metoda "store" (bez kompresji).
// Załączniki maili to zwykle PDF/JPG/DOCX, czyli już skompresowane, więc deflate nic nie daje.
// Nazwy plików zapisujemy jako UTF-8 (flaga bit 11), dzięki czemu polskie znaki działają
// w Eksploratorze Windows, macOS Archive Utility i 7-Zip.

var CRC_TABLE = null;
function crc32(bytes) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      CRC_TABLE[n] = c >>> 0;
    }
  }
  var crc = 0xFFFFFFFF;
  for (var i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// Nazwa bezpieczna dla ZIP-a: bez ścieżek i znaków zabronionych w Windows
export function safeFileName(name, fallback) {
  var s = String(name || "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").replace(/^\.+/, "").trim();
  return s || fallback || "plik";
}

// Unika duplikatów nazw w jednym archiwum: "skan.pdf", "skan (2).pdf", ...
function uniqueName(name, used) {
  if (!used[name.toLowerCase()]) { used[name.toLowerCase()] = true; return name; }
  var dot = name.lastIndexOf(".");
  var base = dot > 0 ? name.slice(0, dot) : name;
  var ext = dot > 0 ? name.slice(dot) : "";
  for (var i = 2; ; i++) {
    var cand = base + " (" + i + ")" + ext;
    if (!used[cand.toLowerCase()]) { used[cand.toLowerCase()] = true; return cand; }
  }
}

// files: [{name: string, data: Uint8Array}] → Blob (application/zip)
export function buildZip(files) {
  var enc = new TextEncoder();
  var used = {};
  var now = new Date();
  var dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  var dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  var parts = [], central = [], offset = 0;

  files.forEach(function(f) {
    var nameBytes = enc.encode(uniqueName(safeFileName(f.name), used));
    var data = f.data;
    var crc = crc32(data);

    var lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);          // wymagana wersja
    lh.setUint16(6, 0x0800, true);      // UTF-8 w nazwach
    lh.setUint16(8, 0, true);           // store
    lh.setUint16(10, dosTime, true);
    lh.setUint16(12, dosDate, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, nameBytes.length, true);
    lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), nameBytes, data);

    var ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, dosTime, true);
    ch.setUint16(14, dosDate, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, nameBytes.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), nameBytes);

    offset += 30 + nameBytes.length + data.length;
  });

  var centralSize = central.reduce(function(s, a) { return s + a.length; }, 0);
  var end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  return new Blob(parts.concat(central, [new Uint8Array(end.buffer)]), { type: "application/zip" });
}

export function base64ToBytes(b64) {
  var bin = atob(b64);
  var out = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
