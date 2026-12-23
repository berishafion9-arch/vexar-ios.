'use strict';

/* VEXAR — Prüfung der SHU-Firmwarepakete für Max G3, ZT3 Pro und F3 Pro (MCU, VCU, BLE).
 * Quelle der Wahrheit ist der eingebettete Metadaten-Katalog aus
 * https://get.cfw.sh/api/catalog (firmware-catalog.js, 69 Einträge für g3, f3 und zt3).
 * Die Datei bleibt auf dem Gerät. Geprüft wird lokal:
 *   - ZIP-Aufbau (ZIPv3.2), info.json, Typ/Modell/Board,
 *   - MD5 der Firmware gegen info.json,
 *   - SHA-256 der Firmware gegen den offiziellen Katalog-Hash (und Größe).
 * Es gibt keine Signatur in diesen Paketen (ZIPv3.2); die Prüfung ist ein
 * Hash-Abgleich mit den offiziellen Dateien, keine Hersteller-Signatur.
 * SHFW-Pakete werden erkannt, aber nicht zum direkten Flashen freigegeben
 * (get.cfw.sh: SHFW immer über ScooterHacking Utility installieren).
 */
(function (global) {
  var LIMIT = { zip: 4 * 1024 * 1024, fw: 3 * 1024 * 1024, json: 64 * 1024 };

  function catalog() { return global.X3FirmwareCatalog || null; }
  function iap() { return global.X3IAP || null; }

  function err(code) {
    var e = new Error(code);
    e.code = code;
    return e;
  }

  function hex(buf) {
    var b = new Uint8Array(buf);
    var s = '';
    for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return s;
  }

  async function sha256(bytes) {
    var c = global.crypto;
    if (!(c && c.subtle && c.subtle.digest)) return null;
    try {
      var buf = await c.subtle.digest('SHA-256', bytes);
      return hex(buf);
    } catch (e) { return null; }
  }

  var CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = c & 1 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        CRC_TABLE[n] = c >>> 0;
      }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') throw err('deflateUnsupported');
    try {
      var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      var ab = await new Response(stream).arrayBuffer();
      return new Uint8Array(ab);
    } catch (e) {
      throw err('deflateUnsupported');
    }
  }

  /* Liest ein normales ZIP (ohne Zip64, ohne Verschlüsselung). Liefert Map Name → Uint8Array. */
  async function readZip(bytes) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var len = bytes.length;
    if (len < 22) throw err('zipInvalid');
    var min = Math.max(0, len - 22 - 0xFFFF);
    var eocd = -1;
    for (var i = len - 22; i >= min; i--) {
      if (dv.getUint32(i, true) === 0x06054B50) {
        var cl = dv.getUint16(i + 20, true);
        if (i + 22 + cl === len) { eocd = i; break; }
        if (eocd < 0) eocd = i;
      }
    }
    if (eocd < 0) throw err('zipInvalid');
    var disk = dv.getUint16(eocd + 4, true), cdDisk = dv.getUint16(eocd + 6, true);
    var countDisk = dv.getUint16(eocd + 8, true), count = dv.getUint16(eocd + 10, true);
    var cdSize = dv.getUint32(eocd + 12, true), cdOffset = dv.getUint32(eocd + 16, true);
    if (disk !== 0 || cdDisk !== 0 || countDisk !== count || count === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) throw err('zipInvalid');
    if (count === 0 || cdOffset + cdSize > len || cdOffset + cdSize > eocd) throw err('zipInvalid');

    var dec = new TextDecoder('utf-8');
    var entries = {};
    var pos = cdOffset;
    for (var n = 0; n < count; n++) {
      if (pos + 46 > len || dv.getUint32(pos, true) !== 0x02014B50) throw err('zipInvalid');
      var flags = dv.getUint16(pos + 8, true);
      var method = dv.getUint16(pos + 10, true);
      var crc = dv.getUint32(pos + 16, true);
      var compSize = dv.getUint32(pos + 20, true);
      var uncompSize = dv.getUint32(pos + 24, true);
      var nameLen = dv.getUint16(pos + 28, true);
      var extraLen = dv.getUint16(pos + 30, true);
      var commentLen = dv.getUint16(pos + 32, true);
      var localOff = dv.getUint32(pos + 42, true);
      if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF || localOff === 0xFFFFFFFF) throw err('zipInvalid');
      if (flags & 1) throw err('zipInvalid');
      if (pos + 46 + nameLen > len) throw err('zipInvalid');
      var name = dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      pos += 46 + nameLen + extraLen + commentLen;
      if (Object.prototype.hasOwnProperty.call(entries, name)) throw err('zipInvalid');

      if (localOff + 30 > len || dv.getUint32(localOff, true) !== 0x04034B50) throw err('zipInvalid');
      var lNameLen = dv.getUint16(localOff + 26, true);
      var lExtraLen = dv.getUint16(localOff + 28, true);
      var dataStart = localOff + 30 + lNameLen + lExtraLen;
      if (dataStart + compSize > len) throw err('zipInvalid');
      var comp = bytes.subarray(dataStart, dataStart + compSize);
      var data;
      if (method === 0) {
        if (compSize !== uncompSize) throw err('zipInvalid');
        data = comp;
      } else if (method === 8) {
        if (uncompSize > LIMIT.fw) throw err('zipInvalid');
        data = await inflateRaw(comp);
        if (data.length !== uncompSize) throw err('zipInvalid');
      } else {
        throw err('zipInvalid');
      }
      if (crc32(data) !== crc) throw err('zipInvalid');
      entries[name] = data;
    }
    return entries;
  }

  function fail(code, extra) {
    return Object.assign({ ok: false, error: code }, extra || {});
  }

  function checksFor(kind) {
    if (kind === 'zip') {
      return [
        { k: 'zip', s: 'ok' },
        { k: 'model', s: 'ok' },
        { k: 'type', s: 'ok' },
        { k: 'board', s: 'ok' },
        { k: 'md5', s: 'ok' },
        { k: 'sha', s: 'ok' },
        { k: 'sign', s: 'na' },
      ];
    }
    return [
      { k: 'size', s: 'ok' },
      { k: 'sha', s: 'ok' },
      { k: 'part', s: 'ok' },
      { k: 'cipher', s: 'ok' },
      { k: 'sign', s: 'na' },
    ];
  }

  function entryGen(entry) {
    if (entry.gen) return entry.gen;
    return 'tea';
  }

  function okResult(entry, kind, fw, extra) {
    var gen = entryGen(entry);
    var flashable = !entry.shfw && !!entry.zip;
    return Object.assign({
      ok: true, error: null, kind: kind,
      version: entry.version, comp: entry.comp, type: entry.comp, board: entry.board, flags: entry.flags,
      gen: gen, cipher: gen === 'xtea' ? 'XTEA' : 'TEA',
      sha256: entry.sha256, md5: null, size: entry.size, fw: fw,
      entry: entry, flashable: flashable, blockReason: flashable ? null : 'shfwOnly',
      model: entry.model,
      info: { displayName: entry.version + ' (' + (entry.shfw ? 'SHFW Beta' : 'Firmware') + ')', model: entry.model, type: entry.comp, board: entry.board, md5: null },
      checks: checksFor(kind),
    }, extra || {});
  }

  async function analyzeZip(name, bytes) {
    var base = { name: name, size: bytes.length, kind: 'zip' };
    if (bytes.length > LIMIT.zip) return fail('tooBig', base);
    if (!(global.crypto && global.crypto.subtle)) return fail('noCrypto', base);
    var zipSha = await sha256(bytes);
    if (!zipSha) return fail('noCrypto', base);
    base.sha256 = zipSha;
    var entries;
    try { entries = await readZip(bytes); } catch (e) { return fail(e.code || 'zipInvalid', base); }
    var names = Object.keys(entries);
    for (var i = 0; i < names.length; i++) {
      if (['info.json', 'FIRM.bin', 'FIRM.bin.enc', 'params.txt'].indexOf(names[i]) < 0) return fail('metaInvalid', base);
    }
    if (entries['FIRM.bin.enc']) return fail('encOnly', base);
    if (!entries['FIRM.bin'] || !entries['info.json']) return fail('noBin', base);
    if (entries['info.json'].length > LIMIT.json) return fail('metaInvalid', base);
    var fw = entries['FIRM.bin'];
    if (fw.length > LIMIT.fw) return fail('metaInvalid', base);
    var fwSha = await sha256(fw);
    base.fwSize = fw.length;
    base.fwSha = fwSha;
    if (!fwSha) return fail('noCrypto', base);

    var meta;
    try { meta = JSON.parse(new TextDecoder('utf-8').decode(entries['info.json'])); } catch (e) { return fail('metaInvalid', base); }
    if (!meta || meta.schemaVersion !== 2 || !meta.firmware || typeof meta.firmware !== 'object' || Array.isArray(meta.firmware)) return fail('metaInvalid', base);
    var mf = meta.firmware;
    base.info = { displayName: mf.displayName, type: mf.type, models: mf.models, board: mf.compatible || null };

    var cat = catalog();
    if (!cat) return fail('noCatalog', base);
    /* Einige BLE-Pakete haben für g3 und f3 dieselbe Firmware (gleicher SHA-256),
       aber eigene ZIPs und info.json-Dateien. Deshalb Modell, Typ und Board aus
       info.json gegen alle Kandidaten mit diesem Hash abgleichen. */
    var cands = (cat.byShaAll ? cat.byShaAll(fwSha) : [cat.bySha(fwSha)]).filter(function (c) { return c && fw.length === c.size; });
    if (!cands.length) return fail('hashUnknown', base);
    var metaModels = Array.isArray(mf.models) ? mf.models : [];
    var typeOk = function (c) { return String(mf.type || '').toLowerCase() === c.comp.toLowerCase(); };
    var boardOk = function (c) { return Array.isArray(mf.compatible) && mf.compatible.indexOf(c.board) >= 0; };
    var entry = null;
    for (var ci = 0; ci < cands.length; ci++) {
      var c = cands[ci];
      if (metaModels.indexOf(c.model) >= 0 && typeOk(c) && boardOk(c)) { entry = c; break; }
    }
    if (!entry) return fail('metaWrong', base);
    if (typeof mf.md5 !== 'string' || !/^[0-9a-fA-F]{32}$/.test(mf.md5)) return fail('metaInvalid', base);
    var md5 = iap() && iap().md5Hex ? iap().md5Hex(fw) : null;
    if (!md5 || md5 !== String(mf.md5).toLowerCase()) return fail('metaMismatch', base);
    if (entry.shfw) return fail('shfwOnly', base);

    var zipMatch = !entry.zip || zipSha === entry.zip.sha256;
    return okResult(entry, 'zip', fw.slice(), {
      name: name, size: bytes.length, sha256: zipSha, fwSha: fwSha, fwSize: fw.length,
      md5: md5, zipSha256: zipSha, matchesZipHash: zipMatch,
      info: {
        displayName: mf.displayName, type: entry.comp, model: entry.model, models: mf.models, board: entry.board,
        md5: md5, zipSha256: zipSha,
      },
    });
  }

  async function analyzeBin(name, bytes, model) {
    var base = { name: name, size: bytes.length, kind: 'bin', fwSize: bytes.length };
    if (bytes.length > LIMIT.fw) return fail('tooBig', base);
    if (!(global.crypto && global.crypto.subtle)) return fail('noCrypto', base);
    var h = await sha256(bytes);
    if (!h) return fail('noCrypto', base);
    base.sha256 = h;
    base.fwSha = h;
    var cat = catalog();
    if (!cat) return fail('noCatalog', base);
    var cands = (cat.byShaAll ? cat.byShaAll(h) : [cat.bySha(h)]).filter(function (c) { return c && bytes.length === c.size; });
    if (!cands.length) return fail('notVerified', base);
    /* BIN-Dateien tragen keine info.json. Modell aus Dateiname (g3-/f3-/zt3-…) oder
       aus der Auswahl/Verbindung nehmen; bei Mehrdeutigkeit nicht freigeben. */
    var fromName = /^(g3|f3|zt3)-/i.exec(String(name || ''));
    if (fromName) fromName = fromName[1].toLowerCase();
    var entry = null;
    if (model) entry = cands.filter(function (c) { return c.model === model; })[0] || null;
    if (!entry && fromName) entry = cands.filter(function (c) { return c.model === fromName; })[0] || null;
    if (!entry && cands.length === 1) entry = cands[0];
    if (!entry) return fail('notVerified', base);
    var md5 = iap() && iap().md5Hex ? iap().md5Hex(bytes) : null;
    return okResult(entry, 'bin', bytes.slice(), {
      name: name, size: bytes.length, sha256: h, fwSha: h, fwSize: bytes.length, md5: md5,
      info: { displayName: entry.version + ' (' + (entry.shfw ? 'SHFW Beta' : 'Firmware') + ')', type: entry.comp, model: entry.model, models: [entry.model], board: entry.board, md5: md5 },
    });
  }

  async function analyze(name, bytes, model) {
    bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var isZip = /\.zip$/i.test(String(name || '')) || (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07));
    if (isZip) return analyzeZip(String(name || 'datei.zip'), bytes);
    return analyzeBin(String(name || 'datei.bin'), bytes, model);
  }

  /* VCU-Bild für genau diesen Roller (wie N-SAK Bh/Kh):
     Der gelesene 22-Byte-Schlüssel wird in die Schlüsselplätze (Marker + 32) geschrieben.
     Danach entschlüsselt die Prüfung das Ergebnis mit den ersten 16 Byte und vergleicht
     die Schlüsselplätze. Nur so ist das Bild selbstprüfend an diesen Schlüssel gebunden. */
  function vcuKeyMarker(model) {
    if (model === 'f3') return 'SCOOTER_VCU_xxF3';
    if (model === 'g3') return 'SCOOTER_VCU_xxG3';
    return null;
  }
  function findAscii(bytes, str) {
    var out = [];
    if (!bytes || !str) return out;
    for (var i = 0; i <= bytes.length - str.length; i++) {
      if (bytes[i] !== str.charCodeAt(0)) continue;
      var ok = true;
      for (var j = 1; j < str.length; j++) if (bytes[i + j] !== str.charCodeAt(j)) { ok = false; break; }
      if (ok) out.push(i);
    }
    return out;
  }
  function vcuKeySlots(fw, model) {
    var marker = vcuKeyMarker(model);
    if (!marker || !fw) return [];
    return findAscii(fw, marker).map(function (p) { return p + marker.length + 32; })
      .filter(function (off) { return off + 22 <= fw.length; });
  }
  function injectVcuKey(fw, key22, model) {
    if (!fw) return { ok: false, error: 'noImage', image: null, count: 0 };
    if (!key22 || key22.length !== 22) return { ok: false, error: 'keyLen', image: null, count: 0 };
    var slots = vcuKeySlots(fw, model);
    if (!slots.length) return { ok: false, error: 'noMarker', image: null, count: 0 };
    var img = new Uint8Array(fw);
    for (var s = 0; s < slots.length; s++) img.set(key22, slots[s]);
    return { ok: true, error: null, image: img, count: slots.length };
  }
  function checkVcuKeySlot(fw, key22, model) {
    var slots = vcuKeySlots(fw, model);
    if (!fw || !key22 || key22.length !== 22 || !slots.length) return false;
    for (var s = 0; s < slots.length; s++) {
      for (var i = 0; i < 22; i++) if (fw[slots[s] + i] !== key22[i]) return false;
    }
    return true;
  }

  var cat0 = catalog();
  var KNOWN = cat0 ? cat0.FILES.filter(function (f) {
    return f.comp === 'MCU' && (f.version === '1.5.7' || f.version === '1.6.0');
  }) : [];

  global.X3FlashPkg = {
    KNOWN: KNOWN,
    analyze: analyze,
    analyzeBin: analyzeBin,
    analyzeZip: analyzeZip,
    sha256Hex: sha256,
    md5Hex: function (b) { return iap() && iap().md5Hex ? iap().md5Hex(b) : null; },
    vcuKeySlots: vcuKeySlots,
    injectVcuKey: injectVcuKey,
    checkVcuKeySlot: checkVcuKeySlot,
    _readZip: readZip,
  };
})(window);
