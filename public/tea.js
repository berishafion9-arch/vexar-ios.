'use strict';

/* VEXAR — NinebotTEA (TEA / XTEA im CBC-Modus mit rollierendem Schlüssel).
 * Eigene Umsetzung des öffentlichen NinebotTEA-Verfahrens (scooterhacking/NinebotTEA, MIT):
 *   - 16-Byte-Schlüssel, 32 Runden, CBC mit Null-IV
 *   - TEA-Runde: Delta 0x9E3779B9; XTEA-Runde: Delta 0x9E3779B9 mit XTEA-Mischfunktion
 *   - Schlüsselrotation alle 1024 Byte: new_key[i] = (key[i] + i) & 0xFF
 *   - Padding auf 4 Byte; ist die Länge danach durch 8 teilbar, folgen 4 Nullbytes
 *   - danach 4 Byte Prüfsumme (Little Endian): 32-Bit-Wörter summieren,
 *     Halbwörter tauschen, mit 0xFFFFFFFF XOR-verknüpfen
 * Nur für den Firmware-Transfer (IAP v2) zum Max G3 MCU.
 */
(function (global) {
  var DEFAULT_KEY = [0xFE, 0x80, 0x1C, 0xB2, 0xD1, 0xEF, 0x41, 0xA6, 0xA4, 0x17, 0x31, 0xF5, 0xA0, 0x68, 0x24, 0xF0];
  var DELTA = 0x9E3779B9;
  var ROUNDS = 32;

  function readU32(b, o) {
    return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  }

  function writeU32(b, o, v) {
    b[o] = v & 0xFF;
    b[o + 1] = (v >>> 8) & 0xFF;
    b[o + 2] = (v >>> 16) & 0xFF;
    b[o + 3] = (v >>> 24) & 0xFF;
  }

  function toBytes(v) {
    if (v == null) return DEFAULT_KEY.slice();
    return Array.prototype.slice.call(v);
  }

  function keyWords(keyBytes) {
    return [readU32(keyBytes, 0), readU32(keyBytes, 4), readU32(keyBytes, 8), readU32(keyBytes, 12)];
  }

  function rotateKey(k) {
    var bytes = new Uint8Array(16);
    for (var w = 0; w < 4; w++) writeU32(bytes, w * 4, k[w]);
    for (var i = 0; i < 16; i++) bytes[i] = (bytes[i] + i) & 0xFF;
    return keyWords(bytes);
  }

  function teaEncrypt(y, z, k) {
    var sum = 0;
    for (var i = 0; i < ROUNDS; i++) {
      sum = (sum + DELTA) >>> 0;
      y = (y + ((((z << 4) >>> 0) + k[0]) ^ (z + sum) ^ (((z >>> 5) >>> 0) + k[1]))) >>> 0;
      z = (z + ((((y << 4) >>> 0) + k[2]) ^ (y + sum) ^ (((y >>> 5) >>> 0) + k[3]))) >>> 0;
    }
    return [y, z];
  }

  function teaDecrypt(y, z, k) {
    var sum = (DELTA * ROUNDS) >>> 0;
    for (var i = 0; i < ROUNDS; i++) {
      z = (z - ((((y << 4) >>> 0) + k[2]) ^ (y + sum) ^ (((y >>> 5) >>> 0) + k[3]))) >>> 0;
      y = (y - ((((z << 4) >>> 0) + k[0]) ^ (z + sum) ^ (((z >>> 5) >>> 0) + k[1]))) >>> 0;
      sum = (sum - DELTA) >>> 0;
    }
    return [y, z];
  }

  function xteaEncrypt(y, z, k) {
    var s = 0;
    for (var i = 0; i < ROUNDS; i++) {
      y = (y + (((((z << 4) ^ (z >>> 5)) + z) ^ (s + k[s & 3])) >>> 0)) >>> 0;
      s = (s + DELTA) >>> 0;
      z = (z + (((((y << 4) ^ (y >>> 5)) + y) ^ (s + k[(s >>> 11) & 3])) >>> 0)) >>> 0;
    }
    return [y, z];
  }

  function xteaDecrypt(y, z, k) {
    var s = (DELTA * ROUNDS) >>> 0;
    for (var i = 0; i < ROUNDS; i++) {
      z = (z - (((((y << 4) ^ (y >>> 5)) + y) ^ (s + k[(s >>> 11) & 3])) >>> 0)) >>> 0;
      s = (s - DELTA) >>> 0;
      y = (y - (((((z << 4) ^ (z >>> 5)) + z) ^ (s + k[s & 3])) >>> 0)) >>> 0;
    }
    return [y, z];
  }

  function checksum(bytes) {
    var sum = 0;
    for (var i = 0; i < bytes.length; i += 4) sum = (sum + readU32(bytes, i)) >>> 0;
    sum = (((sum >>> 16) & 0xFFFF) | ((sum & 0xFFFF) << 16)) >>> 0;
    return (sum ^ 0xFFFFFFFF) >>> 0;
  }

  function padAndChecksum(data) {
    var out = Array.prototype.slice.call(data);
    var pad = (4 - (out.length % 4)) % 4;
    for (var i = 0; i < pad; i++) out.push(0);
    if (out.length % 8 === 0) out.push(0, 0, 0, 0);
    var sum = checksum(out);
    out.push(sum & 0xFF, (sum >>> 8) & 0xFF, (sum >>> 16) & 0xFF, (sum >>> 24) & 0xFF);
    return out;
  }

  function variantOk(v) {
    if (v !== 'tea' && v !== 'xtea') throw new Error('Unbekannte TEA-Variante: ' + v);
    return v;
  }

  /* Schlüsselrotation: normal alle 1024 Byte. Mit opts.pageSize (MCU-Downgrade,
     120-Byte-Seiten) nur an Seitengrenzen, die zugleich auf 1024 Byte liegen
     (wie in der N-SAK-Referenz: offset > 0, offset % pageSize == 0, offset % 1024 == 0). */
  function shouldRotate(offset, processed, pageSize) {
    if (pageSize == null) return processed === 1024;
    return offset > 0 && offset % pageSize === 0 && offset % 1024 === 0;
  }

  /* mode: 'enc' oder 'dec' */
  function process(data, variant, key, mode, opts) {
    variantOk(variant);
    if (!data || !data.length) throw new Error('Leere Daten');
    if (data.length % 8 !== 0) throw new Error('Länge ist kein Vielfaches von 8');
    var pageSize = opts && opts.pageSize != null ? opts.pageSize : null;
    var k = keyWords(toBytes(key));
    var a = 0, b = 0; /* Null-IV: zwei 32-Bit-Wörter (Little Endian) */
    var out = new Uint8Array(data.length);
    var processed = 0;
    for (var i = 0; i < data.length; i += 8) {
      if (shouldRotate(i, processed, pageSize)) {
        k = rotateKey(k);
        processed = 0;
      }
      if (mode === 'enc') {
        var y = (readU32(data, i) ^ a) >>> 0;
        var z = (readU32(data, i + 4) ^ b) >>> 0;
        var r = variant === 'xtea' ? xteaEncrypt(y, z, k) : teaEncrypt(y, z, k);
        writeU32(out, i, r[0]);
        writeU32(out, i + 4, r[1]);
        a = r[0];
        b = r[1];
      } else {
        var c = readU32(data, i), d = readU32(data, i + 4);
        var p = variant === 'xtea' ? xteaDecrypt(c, d, k) : teaDecrypt(c, d, k);
        writeU32(out, i, (p[0] ^ a) >>> 0);
        writeU32(out, i + 4, (p[1] ^ b) >>> 0);
        a = c;
        b = d;
      }
      processed += 8;
    }
    return out;
  }

  /* Verschlüsselt Firmware für die IAP-Übertragung. Ergebnis ist immer ein Vielfaches von 8.
     opts.pageSize nur für den MCU-Downgrade (XTEA-Umhüllung mit 120-Byte-Seiten). */
  function encrypt(data, variant, key, opts) {
    var padded = new Uint8Array(padAndChecksum(data));
    return process(padded, variant, key, 'enc', opts);
  }

  /* Nur für Prüfungen/Tests: entschlüsselt und prüft die angehängte Prüfsumme.
     Gibt die Daten ohne Prüfsumme zurück (Padding bleibt am Ende stehen). */
  function decrypt(data, variant, key, opts) {
    var dec = process(data, variant, key, 'dec', opts);
    if (dec.length < 4) throw new Error('Daten zu kurz');
    var body = dec.subarray(0, dec.length - 4);
    var given = readU32(dec, dec.length - 4);
    if (checksum(body) !== given) throw new Error('Prüfsumme stimmt nicht');
    return body.slice();
  }

  global.NinebotTEA = {
    DEFAULT_KEY: DEFAULT_KEY,
    checksum: checksum,
    encrypt: encrypt,
    decrypt: decrypt,
    rotateKey: rotateKey,
    _process: process,
  };
})(window);
