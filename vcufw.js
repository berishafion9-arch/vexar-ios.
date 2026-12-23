'use strict';

/* VEXAR — VCU-Firmware-Patches für Lightshow und Lichthupe (Max G3).
 * Portiert aus der öffentlichen Hydra-Web-App (hydracfw.com/app):
 *   - Lightshow „Welle“: Blinker → Scheinwerfer → Blinker → Scheinwerfer, 15 s,
 *     bei jedem Einschalten. Quelle: _flash/lightshow/lightshow-welle.S und
 *     lightshow-welle-166.S (G3-Basis 1.6.6).
 *   - Lichthupe: eine Taste halten = Scheinwerfer blinkt (Takt wählbar), loslassen = aus.
 *     Quelle: LICHTHUPE_KEYS / lichthupeHexN in der Hydra-App.
 * Die Patches passen nur auf die exakten Basis-Images (Signaturprüfung an festen Stellen).
 * Sie sind nicht am echten Roller getestet. Jeder Patch wird nach dem Schreiben zurückgelesen.
 */
(function (global) {
  function hexBytes(s) {
    var out = new Uint8Array(s.length >> 1);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
    return out;
  }

  function findOnce(u, b) {
    var n = u.length - b.length;
    for (var i = 0; i <= n; i++) {
      if (u[i] !== b[0]) continue;
      var ok = true;
      for (var j = 1; j < b.length; j++) { if (u[i + j] !== b[j]) { ok = false; break; } }
      if (ok) return i;
    }
    return -1;
  }

  /* ---------- Lightshow Welle ---------- */
  var LS_CAVE_A = 0xEC, LS_CAVE_B = 0x130, LS_CAVE_C = 0x150, LS_LOAD = 0x08001000;
  var LS_WELLE = {
    name: '5.1.1', dur: 15, hookOff: 0x9E, hookOrig: [0xBD, 0xE8, 0x70, 0x40],
    parts: [[28, '844656f80d0cb6f87115a6f8710503e0'], [52, '411a59e0'], [236, '89b2b6f88105ff2988bf4ff4c06001384ad396f85b1203e0'], [268, '29b103e0'], [280, '0020a6f8810507e0'], [304, '35d0c0f341110830c0f3411001238b400122824013430843c00701e0'], [336, 'c00f05f0edfc03e0'], [352, 'd80709f047fa03f0040011e0'], [400, '09f03cfa6046bde8704009f037b9a070f8e7']],
    targets: [[0x5B30, [0x18, 0xB5, 0x12, 0x4A]], [0x95F4, [0x04, 0x4A, 0x00, 0x28]], [0x960C, [0x04, 0x4A, 0x00, 0x28]], [0x940C, [0x0E, 0xB5, 0x0B, 0x49]]],
  };
  var LS_WELLE_N = {
    name: '1.6.6', dur: 15, hookOff: 0x9E, hookOrig: [0xBD, 0xE8, 0x70, 0x40],
    parts: [[28, '844656f80d0cb6f87515a6f8750503e0'], [52, '411a59e0'], [236, '89b2b6f88505ff2988bf4ff4c06001384ad396f85b1203e0'], [268, '29b103e0'], [280, '0020a6f8850507e0'], [304, '35d0c0f341110830c0f3411001238b400122824013430843c00701e0'], [336, 'c00f05f033fd03e0'], [352, 'd80709f053fa03f0040011e0'], [400, '09f048fa6046bde8704009f043b9a070f8e7']],
    targets: [[0x5BBC, [0x10, 0xB5, 0x12, 0x4A]], [0x960C, [0x04, 0x4A, 0x00, 0x28]], [0x9624, [0x04, 0x4A, 0x00, 0x28]], [0x9424, [0x0E, 0xB5, 0x0B, 0x49]]],
  };
  var LS_VARIANTS = [LS_WELLE, LS_WELLE_N];

  function lsBl(src, dst) {
    var off = dst - (src + 4), S = (off >>> 24) & 1, I1 = (off >>> 23) & 1, I2 = (off >>> 22) & 1;
    var h1 = 0xF000 | (S << 10) | ((off >> 12) & 0x3FF);
    var h2 = 0xD000 | (((~I1 ^ S) & 1) << 13) | (((~I2 ^ S) & 1) << 11) | ((off >> 1) & 0x7FF);
    return [h1 & 255, h1 >>> 8, h2 & 255, h2 >>> 8];
  }

  function findLightshowSite(u) {
    var hits = [];
    for (var i = 0; i + 12 <= u.length; i += 2) {
      if (u[i] === 0x70 && u[i + 1] === 0xB5 && u[i + 3] === 0x4C && u[i + 5] === 0x4D && u[i + 7] === 0x4E &&
        u[i + 8] === 0x60 && u[i + 9] === 0x78 && u[i + 10] === 0x01 && u[i + 11] === 0x28) hits.push(i);
    }
    if (hits.length !== 1) return null;
    var at = hits[0];
    function lit(o) {
      var q = ((at + o + 4) & ~3) + u[at + o] * 4;
      if (q + 4 > u.length) return -1;
      return (u[q] | (u[q + 1] << 8) | (u[q + 2] << 16) | (u[q + 3] << 24)) >>> 0;
    }
    var r4p = lit(2), r6p = lit(6);
    function inSram(v) { return v >= 0x20000000 && v < 0x20008000; }
    if (!inSram(r4p) || !inSram(r6p)) return null;
    if (r6p - 13 < 0x20000000 || r6p + 0x570 >= 0x20008000) return null;
    var prologue = [0x70, 0xB5, null, 0x4C, null, 0x4D, null, 0x4E, 0x60, 0x78, 0x01, 0x28];
    for (var k = 0; k < prologue.length; k++) if (prologue[k] !== null && u[at + k] !== prologue[k]) return null;
    var free = true;
    for (var a = LS_CAVE_A; a < LS_CAVE_A + 24; a++) if (u[a] !== 0) { free = false; break; }
    for (var b = LS_CAVE_B; b < LS_CAVE_B + 26 && free; b++) if (u[b] !== 0) { free = false; break; }
    for (var c = LS_CAVE_C; c < LS_CAVE_C + 8 && free; c++) if (u[c] !== 0) { free = false; break; }
    if (!free) return null;
    return { at: at, hook: at + 8, r4: r4p, r6: r6p };
  }

  function lsWelleFor(u) {
    for (var i = 0; i < LS_VARIANTS.length; i++) {
      var W = LS_VARIANTS[i], ok = true;
      for (var t = 0; t < W.targets.length && ok; t++) {
        var o = W.targets[t][0], b = W.targets[t][1];
        for (var j = 0; j < b.length; j++) if (u[o + j] !== b[j]) { ok = false; break; }
      }
      if (ok) return W;
    }
    return null;
  }

  function lsPartsBlank(u, W) {
    for (var p = 0; p < W.parts.length; p++) {
      var o = W.parts[p][0], n = W.parts[p][1].length >> 1;
      for (var k = 0; k < n; k++) {
        if (o === 0x190) { if (u[o + k] !== (k & 1 ? 0xE7 : 0xFE)) return false; }
        else if (u[o + k] !== 0) return false;
      }
    }
    return true;
  }

  function lsWelleSite(u, S) {
    if (!S) return null;
    var W = lsWelleFor(u);
    if (!W) return null;
    var at = S.hook - 8 + W.hookOff;
    if (S.r4 !== 0x20000B90 || S.r6 !== 0x20000821) return null;
    for (var i = 0; i < 4; i++) if (u[at + i] !== W.hookOrig[i]) return null;
    if (!lsPartsBlank(u, W)) return null;
    return { at: at, W: W };
  }

  /* Prüft, ob die Lightshow-Welle schon im Bild steckt (ohne Basis-Prüfung). */
  function hasLightshow(u) {
    for (var i = 0; i < LS_VARIANTS.length; i++) {
      var W = LS_VARIANTS[i], ok = true;
      for (var p = 0; p < W.parts.length && ok; p++) {
        var h = hexBytes(W.parts[p][1]), o = W.parts[p][0];
        for (var k = 0; k < h.length; k++) if (u[o + k] !== h[k]) { ok = false; break; }
      }
      if (ok) return true;
    }
    return false;
  }

  /* Schreibt die Welle in eine Kopie des Bildes. Wirft bei unbekannter Basis. */
  function applyLightshow(u) {
    var S = findLightshowSite(u);
    if (!S) throw new Error('Lightshow: Lichtregler in dieser VCU-Datei nicht gefunden (nur Max G3 VCU 1.6.6 / 5.1.1).');
    var site = lsWelleSite(u, S);
    if (!site) throw new Error('Lightshow: Basis passt nicht zur Welle (Ziele oder freie Plätze weichen ab).');
    var out = new Uint8Array(u);
    for (var p = 0; p < site.W.parts.length; p++) out.set(hexBytes(site.W.parts[p][1]), site.W.parts[p][0]);
    var bl = lsBl(LS_LOAD + site.at, LS_LOAD + 0x1C);
    out.set(bl, site.at);
    var bad = false;
    for (var q = 0; q < site.W.parts.length && !bad; q++) {
      var h = hexBytes(site.W.parts[q][1]), o = site.W.parts[q][0];
      for (var k = 0; k < h.length; k++) if (out[o + k] !== h[k]) { bad = true; break; }
    }
    for (var b = 0; b < bl.length; b++) if (out[site.at + b] !== bl[b]) bad = true;
    if (bad) throw new Error('Lightshow: Rücklesen fehlgeschlagen – Abbruch.');
    return out;
  }

  /* ---------- Lichthupe ---------- */
  var LH_ORIG = hexBytes('b5f894000d4e083e082814d100f01cf888b1b078401cc0b2b07008280cd30920b070e88fc00401d5472000e00820bde8704002f0b9bbb470');
  var LH_ORIG_N = hexBytes('b5f894000d4e083e082814d100f01cf888b1b078401cc0b2b07008280cd30920b070e88fc00401d5472000e00820bde8704002f07bbbb470');
  var LH_AT = 24492, LH_AT_N = 24632;
  var LH_KEYS = {
    1: '01f11005a1f27856a8786b7901280dd1e8781e280fd33c20e87013b9737b01336b713068c0f3c010707304e01bb1013b73736c716c7070bd',
    2: '01f12005a1f27856a8786b7901280dd1e8781e280fd33c20e87013b9737b01336b713068c0f3c010707304e01bb1013b73736c716c7070bd',
    3: '01f13005a1f27856a8786b7901280dd1e8781e280fd33c20e87013b9737b01336b713068c0f3c010707304e01bb1013b73736c716c7070bd',
    4: '01f14005a1f27856a8786b7901280dd1e8781e280fd33c20e87013b9737b01336b713068c0f3c010707304e01bb1013b73736c716c7070bd',
  };
  var LH_RATE_HEX = { 6: 'c0f38010', 7: 'c0f3c010', 8: 'c0f30020', 9: 'c0f34020', 0: '012000bf' };

  function lichthupeHex(key, rate, variantN) {
    var base = LH_KEYS[key];
    if (!base) return null;
    var at = base.indexOf('c0f3c010');
    if (at < 0 || at % 2 || base.indexOf('c0f3c010', at + 2) >= 0) return null;
    var hx = LH_RATE_HEX[rate];
    if (!hx) hx = LH_RATE_HEX[7];
    var hex = base.slice(0, at) + hx + base.slice(at + 8);
    if (hex.slice(-4) !== '70bd') return null;
    if (variantN) {
      if (hex.slice(8, 16) !== 'a1f27856' || hex.indexOf('a1f27856', 9) >= 0) return null;
      hex = hex.slice(0, 8) + 'a1f27c56' + hex.slice(16);
    }
    return hex;
  }

  function lichthupeSite(u) {
    if (findOnce(u, LH_ORIG_N) === LH_AT_N) return { at: LH_AT_N, variantN: true };
    if (findOnce(u, LH_ORIG) === LH_AT) return { at: LH_AT, variantN: false };
    return null;
  }

  /* Sucht einen schon geschriebenen Lichthupe-Patch im Bild. */
  function readLichthupe(u) {
    var keys = [1, 2, 3, 4], rates = [6, 7, 8, 9, 0];
    for (var v = 0; v < 2; v++) {
      for (var ki = 0; ki < keys.length; ki++) {
        for (var ri = 0; ri < rates.length; ri++) {
          var hx = lichthupeHex(keys[ki], rates[ri], v === 0);
          if (!hx) continue;
          var at = findOnce(u, hexBytes(hx));
          if (at >= 0) return { key: keys[ki], rate: rates[ri], at: at, variantN: v === 0 };
        }
      }
    }
    return null;
  }

  function applyLichthupe(u, key, rate) {
    key = Number(key);
    rate = Number(rate);
    if (!LH_KEYS[key]) throw new Error('Lichthupe: Taste ' + key + ' nicht zulässig.');
    if (LH_RATE_HEX[rate] === undefined) throw new Error('Lichthupe: Takt ' + rate + ' nicht zulässig.');
    var site = lichthupeSite(u);
    if (!site) throw new Error('Lichthupe: Stelle in dieser VCU-Datei nicht gefunden (nur Max G3 VCU 1.6.6 / 5.1.1).');
    var hx = lichthupeHex(key, rate, site.variantN);
    if (!hx) throw new Error('Lichthupe: Patch konnte nicht gebaut werden.');
    var out = new Uint8Array(u);
    out.set(hexBytes(hx), site.at);
    var back = readLichthupe(out);
    if (!back || back.key !== key || back.rate !== rate || back.at !== site.at) throw new Error('Lichthupe: Rücklesen fehlgeschlagen – Abbruch.');
    return out;
  }

  /* Kurze Übersicht für eine VCU-Datei (ohne Änderung). */
  function inspect(u) {
    if (!u || u.length < 0x8000) return { ok: false };
    var S = findLightshowSite(u);
    var lsSite = S ? lsWelleSite(u, S) : null;
    var lhSite = lichthupeSite(u);
    var lhNow = readLichthupe(u);
    return {
      ok: true,
      size: u.length,
      lightshow: hasLightshow(u),
      lightshowBase: lsSite ? lsSite.W.name : null,
      lightshowBasePresent: !!lsSite,
      lichthupe: lhNow,
      lichthupeBase: lhSite ? (lhSite.variantN ? '1.6.6' : '5.1.1') : null,
    };
  }

  global.X3VcuFw = {
    inspect: inspect,
    applyLightshow: applyLightshow,
    hasLightshow: hasLightshow,
    applyLichthupe: applyLichthupe,
    readLichthupe: readLichthupe,
    lichthupeKeys: { 1: 'M', 2: 'Blinker links', 3: 'Blinker rechts', 4: 'Custom' },
    lichthupeRates: { 6: 'schnell', 7: 'normal', 8: 'langsam', 9: 'sehr langsam', 0: 'Dauerlicht' },
  };
})(typeof window !== 'undefined' ? window : globalThis);
