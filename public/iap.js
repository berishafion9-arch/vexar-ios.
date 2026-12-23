'use strict';

/* VEXAR — IAP v2 (In-Application Programming) für den Max G3 (MCU, VCU, BLE).
 * Ablauf nach öffentlicher Referenz (HeckerHeckt/Ninebot-Max-G3-Firmware-Flasher, MIT)
 * und dem N-SAK-Webbundle als Interoperabilitäts-Referenz:
 *   - MCU: Ziel 0x02, VCU: Ziel 0x16, BLE: Ziel 0x04, Quell-Adresse App 0x3E
 *   - 0x07 BEGIN  (ARG 0, Daten = 4 Byte LE Länge; bei BLE/"hd" zusätzlich 16 Byte MD5 der Nutzlast)
 *   - 0x08 WR     (128-Byte-Seiten, letzte Seite mit 0x00 aufgefüllt; nur bei
 *       cfg.trimLastPage + pageSize-Override bleibt die letzte Seite ungekürzt = Restbytes)
 *       normal: ARG = Seite & 0xFF, jede Seite mit Antwort
 *       hd/BLE: erste 8 Seiten ohne Antwort (ARG = Seite & 7), danach je 1 Seite mit Antwort
 *               (ARG 0), dann 7 Seiten ohne Antwort (ARG = Seite & 7)
 *   - 0x09 CS     (32-Bit-Ringsumme über alle Nutzlast-Bytes, invertiert, 4 Byte LE)
 *   - 0x0A RESET  (4x ohne Antwort, 100 ms Abstand)
 *   - 0x0B ACK    (ARG = Status: 0 = OK, 1 = gesperrt, 7 = Schlüssel/Chiffre abgelehnt, 255 = abgebrochen)
 * Die eigentliche Verschlüsselung (NinebotTEA/XTEA) macht tea.js; Senden macht bt.js.
 */
(function (global) {
  var CMD = { BEGIN: 0x07, WR: 0x08, CS: 0x09, RESET: 0x0A, ACK: 0x0B };
  var PAGE_SIZE = 128;
  var MAX_BYTES = 4 * 1024 * 1024;

  function codeError(code) {
    var e = new Error(code);
    e.code = code;
    return e;
  }

  function ackError(step, status, info) {
    var e = new Error('ACK ' + status + ' bei ' + step);
    e.code = 'IAP_ACK';
    e.step = step;
    e.ack = status;
    if (info) for (var k in info) e[k] = info[k];
    return e;
  }

  function buildBegin(length) {
    return Uint8Array.of(length & 0xFF, (length >>> 8) & 0xFF, (length >>> 16) & 0xFF, (length >>> 24) & 0xFF);
  }

  function buildBeginHd(length, md5bytes) {
    var out = new Uint8Array(20);
    out.set(buildBegin(length), 0);
    out.set(md5bytes, 4);
    return out;
  }

  function buildPage(payload, index, size) {
    size = size || PAGE_SIZE;
    var out = new Uint8Array(size);
    var off = index * size;
    var n = Math.min(size, payload.length - off);
    if (n > 0) out.set(payload.subarray(off, off + n), 0);
    return out;
  }

  function buildChecksum(payload) {
    var sum = 0;
    for (var i = 0; i < payload.length; i++) sum = (sum + payload[i]) >>> 0;
    var inv = (~sum) >>> 0;
    return Uint8Array.of(inv & 0xFF, (inv >>> 8) & 0xFF, (inv >>> 16) & 0xFF, (inv >>> 24) & 0xFF);
  }

  /* ---------------- MD5 (für info.json-Prüfung und BLE-"hd"-BEGIN) ---------------- */

  var MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  var MD5_K = (function () {
    var k = new Uint32Array(64);
    for (var i = 0; i < 64; i++) k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
    return k;
  })();

  function rotl(x, c) { return ((x << c) | (x >>> (32 - c))) >>> 0; }

  function md5Bytes(input) {
    var msg = input instanceof Uint8Array ? input : new Uint8Array(input);
    var len = msg.length;
    var padLen = (64 - ((len + 1 + 8) % 64)) % 64;
    var total = len + 1 + padLen + 8;
    var buf = new Uint8Array(total);
    buf.set(msg, 0);
    buf[len] = 0x80;
    var bitLen = len * 8;
    var low = bitLen >>> 0;
    var high = Math.floor(bitLen / 0x100000000) >>> 0;
    buf[total - 8] = low & 0xFF; buf[total - 7] = (low >>> 8) & 0xFF; buf[total - 6] = (low >>> 16) & 0xFF; buf[total - 5] = (low >>> 24) & 0xFF;
    buf[total - 4] = high & 0xFF; buf[total - 3] = (high >>> 8) & 0xFF; buf[total - 2] = (high >>> 16) & 0xFF; buf[total - 1] = (high >>> 24) & 0xFF;

    var a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    var M = new Uint32Array(16);
    for (var off = 0; off < total; off += 64) {
      for (var i = 0; i < 16; i++) {
        var p = off + i * 4;
        M[i] = (buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16) | (buf[p + 3] << 24)) >>> 0;
      }
      var A = a0, B = b0, C = c0, D = d0;
      for (var j = 0; j < 64; j++) {
        var f, g;
        if (j < 16) { f = (B & C) | (~B & D); g = j; }
        else if (j < 32) { f = (D & B) | (~D & C); g = (5 * j + 1) & 15; }
        else if (j < 48) { f = B ^ C ^ D; g = (3 * j + 5) & 15; }
        else { f = C ^ (B | ~D); g = (7 * j) & 15; }
        var tmp = D;
        D = C; C = B;
        var sum = (A + (f >>> 0) + MD5_K[j] + M[g]) >>> 0;
        B = (B + rotl(sum, MD5_S[(j >> 4) * 4 + (j & 3)])) >>> 0;
        A = tmp;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    var out = new Uint8Array(16);
    [a0, b0, c0, d0].forEach(function (v, i) {
      out[i * 4] = v & 0xFF; out[i * 4 + 1] = (v >>> 8) & 0xFF; out[i * 4 + 2] = (v >>> 16) & 0xFF; out[i * 4 + 3] = (v >>> 24) & 0xFF;
    });
    return out;
  }

  function md5Hex(input) {
    var b = md5Bytes(input);
    var s = '';
    for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return s;
  }

  /* Wartet auf die Antwort. Nur bei Zeitüberschreitung wird erneut gesendet
     (Verzögerungen wie in der N-SAK-Referenz: Start [0,300,800], Seite [0,150,400,900],
     Prüfsumme [0,500] ms). Eine ACK-Antwort mit Status != 0 wird sofort gemeldet. */
  async function checked(io, cmd, arg, data, expected, timeout, step, info, retries) {
    var delays = retries || [0];
    var lastErr = null;
    for (var i = 0; i < delays.length; i++) {
      if (delays[i]) await io.sleep(delays[i]);
      try {
        var ack = await io.request(cmd, arg, data, expected, timeout);
        if (!ack || ack.arg !== 0) throw ackError(step, ack ? ack.arg : -1, info);
        return ack;
      } catch (err) {
        if (err && err.code === 'IAP_ACK') throw err;
        if (!err || err.code !== 'IAP_TIMEOUT') throw err;
        lastErr = err;
      }
    }
    if (lastErr && info) for (var k in info) lastErr[k] = info[k];
    throw lastErr;
  }

  /* io: { request(cmd, arg, data, expected, timeout) -> Promise<{arg}>,
   *       sendNoReply(cmd, arg, data) -> Promise, sleep(ms) -> Promise } */
  async function flash(io, payload, cfg, onProgress, onPhase) {
    cfg = cfg || {};
    var pageSize = cfg.pageSize || PAGE_SIZE;
    var hd = !!cfg.hd;
    if (!payload || !payload.length) throw codeError('IAP_EMPTY');
    if (payload.length > (cfg.maxBytes || MAX_BYTES)) throw codeError('IAP_TOO_BIG');
    var total = Math.ceil(payload.length / pageSize);
    var phase = function (p) { if (onPhase) onPhase(p); };

    phase('begin');
    var beginData = hd ? buildBeginHd(payload.length, md5Bytes(payload)) : buildBegin(payload.length);
    await checked(io, CMD.BEGIN, 0, beginData, cfg.startExpected || [CMD.BEGIN, CMD.ACK], cfg.startTimeout || 9000, 'start_update', null, cfg.startRetries || [0, 300, 800]);

    phase('pages');
    if (hd) {
      /* High-Density-Ablauf (BLE): 8er-Gruppen. Die erste Seite jeder Gruppe wird
         ohne Antwort gesendet (ARG = Seite & 7), Seite 0..7 ohne vorherige Abfrage.
         Ab Seite 8 wird die erste Seite einer Gruppe mit Antwort gesendet (ARG 0);
         die folgenden 7 Seiten gehen ohne Antwort raus (ARG = Seite & 7). */
      var e = 0;
      while (e < total) {
        var first = e === 0;
        if (!first) {
          if (cfg.beforePage) await cfg.beforePage(e);
          await checked(io, CMD.WR, 0, buildPage(payload, e, pageSize), cfg.pageExpected || [CMD.WR, CMD.ACK], cfg.pageTimeout || 5000, 'update_page');
          e += 1;
          if (onProgress) onProgress(e, total);
          if (e >= total) break;
        }
        var start = e;
        var end = Math.min(start + (first ? 8 : 7), total);
        for (var k = start; k < end; k++) {
          if (cfg.beforePage) await cfg.beforePage(k);
          await io.sendNoReply(CMD.WR, k & 7, buildPage(payload, k, pageSize));
        }
        e = end;
        if (onProgress) onProgress(e, total);
      }
    } else {
      for (var p = 0; p < total; p++) {
        if (cfg.beforePage) await cfg.beforePage(p);
        var chunk;
        if (cfg.trimLastPage && p === total - 1) {
          /* N-SAK-Referenz: bei 120-Byte-Seiten (MCU-Umhüllung) wird die letzte Seite
             NICHT auf 120 Byte aufgefüllt, sondern nur bis zum Ende der Nutzlast gesendet. */
          var from = p * pageSize;
          chunk = payload.subarray ? payload.subarray(from) : payload.slice(from);
        } else {
          chunk = buildPage(payload, p, pageSize);
        }
        await checked(io, CMD.WR, p & 0xFF, chunk, cfg.pageExpected || [CMD.WR, CMD.ACK], cfg.pageTimeout || 6000, 'update_page', { page: p + 1 }, cfg.pageRetries || [0, 150, 400, 900]);
        if (onProgress) onProgress(p + 1, total);
        if (p + 1 < total) await io.sleep(cfg.interPageDelay == null ? 40 : cfg.interPageDelay);
      }
    }

    phase('checksum');
    var cs = buildChecksum(payload);
    await checked(io, CMD.CS, 0, cs, cfg.csExpected || [CMD.CS, CMD.ACK], cfg.csTimeout || 10000, 'update_checksum', null, cfg.csRetries || [0, 500]);
    await io.sleep(cfg.beforeResetDelay == null ? 150 : cfg.beforeResetDelay);

    /* Ab hier ist das Schreiben auf dem Controller bestätigt. Ein Fehler beim Neustart
       darf nicht als Übertragungsfehler gelten. */
    phase('reset');
    for (var i = 0; i < 4; i++) {
      try { await io.sendNoReply(CMD.RESET, 0, new Uint8Array(0)); } catch (err) { /* Roller startet bereits neu */ }
      await io.sleep(cfg.resetGap == null ? 100 : cfg.resetGap);
    }

    phase('wait');
    await io.sleep(cfg.postWait == null ? 8000 : cfg.postWait);
    phase('done');
    return { pages: total, bytes: payload.length, checksum: Array.prototype.slice.call(cs) };
  }

  global.X3IAP = {
    CMD: CMD,
    PAGE_SIZE: PAGE_SIZE,
    MAX_BYTES: MAX_BYTES,
    buildBegin: buildBegin,
    buildBeginHd: buildBeginHd,
    buildPage: buildPage,
    buildChecksum: buildChecksum,
    md5Bytes: md5Bytes,
    md5Hex: md5Hex,
    flash: flash,
  };
})(window);
