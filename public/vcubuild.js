'use strict';

/* VEXAR — CFW Builder für die VCU (Steuergerät) des Max G3 auf Basis VCU 1.6.6.
 * Portiert aus der öffentlichen Hydra-Web-App (hydracfw.com/app, Hydra v7).
 * Baut ein geändertes VCU-Image aus der offiziellen Basis VCU 1.6.6:
 *   - Tempo Eco / Drive / Sport (Modustabelle, 6 Zeilen × 9 Werte)
 *   - Tempo über 127 km/h (Sport bis 300, nur mit Luft-Tempo in der MCU)
 *   - Reset-Werte = Tempo, Anfahrtempo
 *   - Rücklicht folgt Scheinwerfer
 *   - Lightshow (Welle, 15 s), Lichthupe (Taste + Takt)
 *   - Hupe (Custom-Taste halten = Dauerton; ersetzt die Lichthupe)
 *   - Werks-Boost (Spitze, Dauer, Vorlauf, in der Fahrt, Taste)
 * Jede Stelle wird per Muster gesucht und geprüft. Nach dem Bau wird das Image
 * entschlüsselt und Byte für Byte zurückgelesen. Alle Patches sind von Hydra
 * übernommen und in VEXAR nicht am echten Roller getestet.
 */
(function (global) {
  function hexBytes(h) { return Uint8Array.from(h.match(/../g).map(function (x) { return parseInt(x, 16); })); }
  function findOnce(u, pat) { var h = findAllBytes(u, pat, 2); return h.length === 1 ? h[0] : -1; }
  function findAllBytes(u, pat, max) {
    var hits = [];
    outer: for (var i = 0; i + pat.length <= u.length; i++) {
      for (var j = 0; j < pat.length; j++) if (u[i + j] !== pat[j]) continue outer;
      hits.push(i); if (max && hits.length >= max) break;
    }
    return hits;
  }
  function bytesAt(buf, at, list) { return list.every(function (b, i) { return buf[at + i] === b; }); }
  function eqHex(u, at, hx) { var b = hexBytes(hx); for (var k = 0; k < b.length; k++) if (u[at + k] !== b[k]) return false; return true; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, Math.round(+v) || 0)); }
  function tagAt(u, off, tag) { return bytesAt(u, off, Array.from(tag).map(function (c) { return c.charCodeAt(0); })); }

  /* ---------- Tempo-Tabelle ---------- */
  var TABLE_TAIL = hexBytes('00000000010203040000000001020304');
  function findSpeedTable(u) {
    var hits = [];
    findAllBytes(u, TABLE_TAIL).forEach(function (t) {
      var at = t - 216;
      if (at < 0 || at % 4) return;
      var ok = true, nz = 0;
      for (var i = 0; i < 54 && ok; i++) {
        var v = (u[at + i * 4] | u[at + i * 4 + 1] << 8 | u[at + i * 4 + 2] << 16 | u[at + i * 4 + 3] << 24) >>> 0;
        if (v > 255) ok = false; else if (v) nz++;
      }
      if (ok && nz >= 40) hits.push(at);
    });
    return hits.length === 1 ? { at: hits[0] } : null;
  }
  function tableVal(u, t, k) { return (u[t + k * 4] | u[t + k * 4 + 1] << 8) >>> 0; }

  /* ---------- Tempo über 127 ---------- */
  var SPEED255_ORIG = hexBytes('b8f99010b2eb212f'), SPEED255_NEW = hexBytes('b8f89010b2eb212f');
  var SPEED255_ORIG_N = hexBytes('b8f99000b2eb202f'), SPEED255_NEW_N = hexBytes('b8f89000b2eb202f');
  function speed255State(u) {
    if (findOnce(u, SPEED255_NEW) >= 0 || findOnce(u, SPEED255_NEW_N) >= 0) return true;
    if (findOnce(u, SPEED255_ORIG) >= 0 || findOnce(u, SPEED255_ORIG_N) >= 0) return false;
    return null;
  }
  function applySpeed255(u) {
    if (speed255State(u) === true) return;
    var at = findOnce(u, SPEED255_ORIG);
    if (at < 0) at = findOnce(u, SPEED255_ORIG_N);
    if (at < 0) throw new Error('Tempo über 127: Prüfstelle in dieser VCU-Datei nicht gefunden – nichts gebaut.');
    u[at + 1] = 0xF8;
  }

  /* ---------- Gemeldete Firmware-Version (Hydra: 1.6.3–1.6.6 auf Basis 1.6.6) ---------- */
  function versionSiteN(u) {
    var h = [];
    for (var i = 0x188; i + 6 <= u.length; i += 2) {
      if (u[i + 4] === 0xe0 && u[i + 5] === 0x85 && (eqHex(u, i, '4ff4b370') || ((u[i] & 0xf0) === 0x40 && (u[i + 1] & 0xfb) === 0xf2 && (u[i + 3] & 0x8f) === 0x00))) h.push(i);
    }
    return h.length === 1 ? h[0] : -1;
  }
  function versionWord(text) {
    if (!/^[0-9]\.([0-9])\.([0-9])$/.test(String(text))) throw new Error('Gemeldete Version: nur Form 0.0.0–9.9.9, z. B. 1.6.2.');
    return String(text).split('.').reduce(function (w, d) { return (w << 4) | (Number(d) & 15); }, 0);
  }
  function movwT3(rd, value) {
    var v = value & 0xFFFF;
    var imm4 = v >>> 12, i = (v >>> 11) & 1, imm3 = (v >>> 8) & 7, imm8 = v & 0xFF;
    var h1 = (0b11110 << 11) | (i << 10) | (0b100100 << 4) | imm4;
    var h2 = (imm3 << 12) | ((rd & 15) << 8) | imm8;
    return new Uint8Array([h1 & 255, h1 >>> 8, h2 & 255, h2 >>> 8]);
  }
  function applyVersionN(out, text) {
    var word = versionWord(text);
    if (word < 0x163 || word > 0x166) throw new Error('Gemeldete Version: auf der Basis 1.6.6 nur 1.6.3 bis 1.6.6 – sonst nimmt der Scooter danach keine Datei mehr an. Nichts gebaut.');
    var at = versionSiteN(out);
    if (at < 0) throw new Error('Gemeldete Version: Stelle in dieser VCU-Datei nicht gefunden – nichts gebaut.');
    var code = movwT3(0, word);
    out.set(code, at);
    if (!bytesAt(out, at, Array.from(code))) throw new Error('Gemeldete Version: Rücklesen fehlgeschlagen – Abbruch.');
    return at;
  }

  /* ---------- Anfahrtempo ---------- */
  function anfahrSite(u) {
    var h = [];
    for (var i = 0x188; i + 6 <= u.length; i += 2) if (u[i + 1] === 0x21 && u[i] <= 5 && u[i + 2] === 0xa4 && u[i + 3] === 0xf8 && u[i + 4] === 0x84 && u[i + 5] === 0x10) h.push(i);
    return h.length === 1 ? h[0] : -1;
  }
  function anfahrState(u) { var at = anfahrSite(u); return at < 0 ? null : u[at]; }
  function applyAnfahr(u, v) {
    v = Math.round(+v);
    if (!(v >= 0 && v <= 5)) throw new Error('Anfahrtempo: nur 0–5 km/h – nichts gebaut.');
    var at = anfahrSite(u);
    if (at < 0) throw new Error('Anfahrtempo: Stelle in dieser VCU-Datei nicht gefunden – nichts gebaut.');
    u[at] = v;
    if (u[at] !== v) throw new Error('Anfahrtempo: Rücklesen fehlgeschlagen – Abbruch.');
  }

  /* ---------- Reset-Tempo ---------- */
  var RT = (function () {
    function hw(u, i) { return u[i] | u[i + 1] << 8; }
    function movw(u, i) {
      var a = hw(u, i), b = hw(u, i + 2);
      if ((a & 0xfbf0) !== 0xf240 || (b & 0x8000)) return null;
      return { rd: (b >> 8) & 15, imm: (a & 15) << 12 | ((a >> 10) & 1) << 11 | ((b >> 12) & 7) << 8 | (b & 255) };
    }
    function movi(u, i) {
      var a = hw(u, i), b = hw(u, i + 2);
      if ((a & 0xfbff) !== 0xf04f || (b & 0x8000)) return null;
      var c = ((a >> 10) & 1) << 11 | ((b >> 12) & 7) << 8 | (b & 255), r = c >> 7;
      if (r < 8) return null;
      var v = 0x80 | (c & 0x7f);
      return { rd: (b >> 8) & 15, imm: ((v >>> r) | (v << (32 - r))) >>> 0 };
    }
    function enc(rd, imm) {
      var a = 0xf240 | ((imm >> 11) & 1) << 10 | (imm >> 12) & 15, b = ((imm >> 8) & 7) << 12 | rd << 8 | (imm & 255);
      return [a & 255, a >> 8, b & 255, b >> 8];
    }
    function sites(u) {
      var at = anfahrSite(u);
      if (at < 0) return null;
      var st = -1;
      for (var i = at; i > at - 0x80; i -= 2) if (u[i + 1] === 0xb5 && (u[i] & 0x0f) === 0x0c) { st = i; break; }
      if (st < 0) return null;
      var ed = [], sp = [], nop = [];
      for (var j = at; j < at + 0xf4 && j + 6 <= u.length; j += 2) {
        var w = movw(u, j), m = movi(u, j);
        if (w && w.rd <= 3 && (w.imm === 0x140f || w.imm === 0x1910)) ed.push([j, w.rd]);
        else if (m && m.rd <= 3 && (m.imm === 0x6400 || m.imm === 0x1900 || m.imm === 0x2000 || m.imm === 0x1400)) sp.push([j, m.rd]);
        else if (u[j] === 0xc9 && u[j + 1] === 0x1e && u[j + 2] === 0xa4 && u[j + 3] === 0xf8 && u[j + 4] === 0x8e) nop.push(j);
        if (w || m) j += 2;
      }
      return ed.length >= 1 && sp.length >= 2 ? { ed: ed, sp: sp, nop: nop } : null;
    }
    function apply(u, eco, drive, sport) {
      var S = sites(u);
      if (!S) throw new Error('Reset-Tempo: Stellen in dieser VCU-Datei nicht gefunden – nichts gebaut.');
      var E = (Math.round(+eco) & 255) | (Math.round(+drive) & 255) << 8, P = (Math.round(+sport) & 255) << 8;
      S.ed.forEach(function (a) { u.set(enc(a[1], E), a[0]); });
      S.sp.forEach(function (a) { u.set(enc(a[1], P), a[0]); });
      S.nop.forEach(function (i) { u.set([0x00, 0xbf], i); });
      var back = S.ed.every(function (a) { var w = movw(u, a[0]); return w && w.rd === a[1] && w.imm === E; }) &&
        S.sp.every(function (a) { var w = movw(u, a[0]); return w && w.rd === a[1] && w.imm === P; });
      if (!back) throw new Error('Reset-Tempo: Rücklesen fehlgeschlagen – Abbruch.');
      return S;
    }
    function fromTable(u) {
      var T = findSpeedTable(u);
      if (!T) throw new Error('Reset-Tempo: Modustabelle nicht lesbar – nichts gebaut.');
      var t = T.at, v0 = tableVal(u, t, 0), v3 = tableVal(u, t, 3), v6 = tableVal(u, t, 6);
      if (v0 > 255 || v3 > 255 || v6 > 255) throw new Error('Reset-Tempo: Modustabelle nicht lesbar – nichts gebaut.');
      return apply(u, v0, v3, v6);
    }
    return { sites: sites, apply: apply, fromTable: fromTable };
  })();

  /* ---------- Rücklicht folgt Scheinwerfer (1.6.6) ---------- */
  var RL_ORIG_A = '4a78012a0ed04a78022a0bd04978052908d0b3f8ba1029b1818921f4606101f50061dfe7818921f4606101f5c061d9e7';
  var RL_PATCH_A = '4a78013a012a07d9042a05d0b3f8ba2012b14ff4006205e01a4a1268520619d54ff4c062818921f460611144dae700bf';
  var RL_SECOND_D = -48, RL_ORIG_B = [0x28, 0xe0], RL_PATCH_B = [0x26, 0xe0];
  function rlSites(u) {
    var r0 = findOnce(u, hexBytes(RL_ORIG_A));
    if (r0 < 0) return null;
    if (!bytesAt(u, r0 + RL_SECOND_D, RL_ORIG_B)) return null;
    return [r0, r0 + RL_SECOND_D];
  }
  function rlPatchedSites(u) {
    var r0 = findOnce(u, hexBytes(RL_PATCH_A));
    return r0 >= 0 && bytesAt(u, r0 + RL_SECOND_D, RL_PATCH_B) ? [r0, r0 + RL_SECOND_D] : null;
  }
  function applyRuecklicht(u) {
    var rs = rlSites(u);
    if (!rs) throw new Error('Rücklicht: Stelle in dieser VCU-Datei nicht gefunden – nichts gebaut.');
    u.set(hexBytes(RL_PATCH_A), rs[0]); u.set(RL_PATCH_B, rs[1]);
    if (!eqHex(u, rs[0], RL_PATCH_A) || !bytesAt(u, rs[1], RL_PATCH_B)) throw new Error('Rücklicht: Rücklesen fehlgeschlagen – Abbruch.');
    return rs;
  }
  function ruecklichtState(u) {
    if (rlPatchedSites(u)) return true;
    if (rlSites(u)) return false;
    return null;
  }

  /* ---------- Hupe (1.6.6, im Tasten-Handler) ---------- */
  var HUPE_INPLACE = [0x01, 0xf1, 0x40, 0x03, 0x98, 0x78, 0x01, 0x28, 0x03, 0xd1, 0x4a, 0xf2, 0x54, 0x20, 0x01, 0x25, 0x04, 0xe0, 0x58, 0x79, 0x80, 0xb1, 0x40, 0xf6, 0xff, 0x70, 0x00, 0x25, 0x46, 0x08, 0x40, 0xf6, 0x00, 0x02, 0xc4, 0xf2, 0x00, 0x02, 0xd0, 0x62, 0x56, 0x63, 0x5d, 0x71, 0x15, 0xb1, 0x05, 0xf0, 0xf1, 0xfa, 0x70, 0xbd, 0x05, 0xf0, 0xf6, 0xfa, 0x70, 0xbd];
  var LH_ORIG_N = hexBytes('b5f894000d4e083e082814d100f01cf888b1b078401cc0b2b07008280cd30920b070e88fc00401d5472000e00820bde8704002f07bbbb470');
  function lhSiteN(u) { var at = findOnce(u, LH_ORIG_N); return at >= 0 ? at : null; }
  function thumbBl(src, dst) {
    var off = dst - (src + 4), S = (off >> 24) & 1, j1 = ((~(off >> 23)) & 1) ^ S, j2 = ((~(off >> 22)) & 1) ^ S;
    var h1 = 0xF000 | (S << 10) | ((off >> 12) & 0x3FF), h2 = 0xD000 | (j1 << 13) | (j2 << 11) | ((off >> 1) & 0x7FF);
    return [h1 & 255, h1 >> 8, h2 & 255, h2 >> 8];
  }
  function hupeSitesN(u) {
    var site = lhSiteN(u); if (site == null) return null;
    var amp = [];
    for (var i = 0x188; i + 16 <= u.length; i += 2) if (bytesAt(u, i, [0x4f, 0xf4, 0x00, 0x51, 0x01, 0x48]) && (u[i + 9] & 0xf8) === 0xb8 && bytesAt(u, i + 10, [0x00, 0x00, 0x00, 0x10, 0x01, 0x40])) amp.push(i);
    return amp.length === 2 && amp[1] - amp[0] === 0x10 ? { site: site, on: amp[0], off: amp[1] } : null;
  }
  function applyHupeN(out) {
    var S = hupeSitesN(out);
    if (!S) throw new Error('Hupe: Tasten-Handler oder Verstärker in dieser VCU-Datei nicht gefunden – nichts gebaut.');
    var code = HUPE_INPLACE.slice();
    var on = thumbBl(S.site + 0x2e, S.on), off = thumbBl(S.site + 0x34, S.off);
    for (var k = 0; k < 4; k++) { code[0x2e + k] = on[k]; code[0x34 + k] = off[k]; }
    out.set(code, S.site);
    if (!bytesAt(out, S.site, code)) throw new Error('Hupe: Rücklesen fehlgeschlagen – Abbruch.');
    return S;
  }
  function hupeAmpSites(u) {
    var amp = [];
    for (var i = 0x188; i + 16 <= u.length; i += 2) if (bytesAt(u, i, [0x4f, 0xf4, 0x00, 0x51, 0x01, 0x48]) && (u[i + 9] & 0xf8) === 0xb8 && bytesAt(u, i + 10, [0x00, 0x00, 0x00, 0x10, 0x01, 0x40])) amp.push(i);
    return amp.length === 2 && amp[1] - amp[0] === 0x10 ? { on: amp[0], off: amp[1] } : null;
  }
  function hupeState(u) {
    var pre = Uint8Array.from(HUPE_INPLACE.slice(0, 0x2e));
    var site = findOnce(u, pre), amp = hupeAmpSites(u);
    if (site < 0 || !amp) return null;
    var code = HUPE_INPLACE.slice();
    var on = thumbBl(site + 0x2e, amp.on), off = thumbBl(site + 0x34, amp.off);
    for (var k = 0; k < 4; k++) { code[0x2e + k] = on[k]; code[0x34 + k] = off[k]; }
    if (bytesAt(u, site, code)) return true;
    if (bytesAt(u, site, LH_ORIG_N)) return false;
    return null;
  }

  /* ---------- Leistung und Akkustrom je Modus ---------- */
  var SPLIT_SITE_BASE = hexBytes('01eb820292690592'), SPLIT_SITE_WERK = hexBytes('01eb8202126a0592');
  function splitSiteState(u) { var w = findOnce(u, SPLIT_SITE_WERK) >= 0, b = findOnce(u, SPLIT_SITE_BASE) >= 0; return w && !b ? true : b && !w ? false : null; }
  function applySplitSite(u) {
    var st = splitSiteState(u);
    if (st === true) return;
    if (st === null) throw new Error('Leistung und Akkustrom: Stelle in dieser VCU-Datei nicht gefunden – nichts gebaut.');
    var at = findOnce(u, SPLIT_SITE_BASE); u[at + 4] = 0x12; u[at + 5] = 0x6A;
  }
  function normSplit(sp) {
    if (!sp) return null;
    function pick(arr, lo, hi, what) {
      return ['Eco', 'Drive', 'Sport'].map(function (name, i) {
        var raw = Array.isArray(arr) ? arr[i] : null, v = Math.round(+raw);
        if (raw == null || raw === '' || !isFinite(v) || v < lo || v > hi) throw new Error(what + ' ' + name + ': ' + lo + '–' + hi + ' – nichts gebaut.');
        return v;
      });
    }
    return { power: pick(sp.power, 10, 250, 'Leistung'), amps: pick(sp.amps, 5, 127, 'Akkustrom') };
  }

  /* ---------- Akku-Klemme aus / Volle Leistung bis leer ---------- */
  var AKKU_FREI = [['1ffa8af2aa4200d32a46', 8], ['059989b2a94200d32946', 8], ['03998ab2aa4200d21546', 6],
    ['1ffa8af1a94200d20d46', 6], ['05998ab2aa4200d21546', 6], ['03998ab2aa4200d32a46', 8]];
  function akkuNeu(x) { return x[0].slice(0, x[1] * 2) + '00bf' + x[0].slice(x[1] * 2 + 4); }
  function akkuFreiState(u) {
    var alt = AKKU_FREI.filter(function (x) { return findOnce(u, hexBytes(x[0])) >= 0; }).length;
    var neu = AKKU_FREI.filter(function (x) { return findOnce(u, hexBytes(akkuNeu(x))) >= 0; }).length;
    return neu === 3 && alt === 0 ? true : alt === 3 && neu === 0 ? false : null;
  }
  function applyAkkuFrei(u) {
    var st = akkuFreiState(u);
    if (st === true) return;
    if (st !== false) throw new Error('Akku-Klemme: Stellen in dieser VCU-Datei nicht gefunden – nichts gebaut.');
    AKKU_FREI.forEach(function (x) { var at = findOnce(u, hexBytes(x[0])); if (at >= 0) u.set([0x00, 0xbf], at + x[1]); });
    if (akkuFreiState(u) !== true) throw new Error('Akku-Klemme: Prüfung nach dem Ändern fehlgeschlagen – nichts gebaut.');
  }
  var SOC_ORIG = hexBytes('b0f91e011a231e220121'), SOC_NEW = hexBytes('b0f91e0180231e220121');
  function socVollState(u) { if (findOnce(u, SOC_NEW) >= 0) return true; if (findOnce(u, SOC_ORIG) >= 0) return false; return null; }
  function applySocVoll(u) {
    if (socVollState(u) === true) return;
    var at = findOnce(u, SOC_ORIG);
    if (at < 0) throw new Error('Volle Leistung bis leer: Stelle in dieser VCU-Datei nicht gefunden – nichts gebaut.');
    u[at + 4] = 0x80;
  }

  /* ---------- Tuning per Tastencode (Profil: Standard + Tuning in einer Datei) ---------- */
  var PFN = { at: 60908, len: 472, base: 60908, init: 0, r3: 10, r1: 28, r0: 46, key: 64, data: 232, tab: 252,
    hex: '3148002101603148004700ebc0002e4b1b780bb12e4b70472e4b70472a49097809b12b4900e02b4901eb820270472648007808b1264800e0264800eb8100704738b5042060702449601a40283bd800091d4d25a3042819d020490988462932d804306a7899184978814203d000225978814209d101329918497829b9287800280cbf012000200ee06a701ce0197839b1134909686a886980891a89b2490a12d1287880b1002028700021697000eb40001b180c49187b0870587b4870987bc8700820f9f759fc38bd287f0020711100082cf80008e8fe0008900d0020f431002014080020d43100200000000000000000000000000f141916283c00bf',
    hooks: [[0x1A8, '71110008', 'ptr', 'init'], [0x251E, '00ebc000', 'bl', 'r3'], [0x9DE2, '01eb8202', 'bl', 'r1'], [0xA102, '00eb8100', 'bl', 'r0'], [0x8B50, '04206070', 'bl', 'key']] };
  function pfnBl(src, dst) {
    var off = dst - (src + 4);
    if (off & 1 || off < -(1 << 24) || off >= (1 << 24)) throw new Error('Tastencode: Sprung außerhalb der Reichweite.');
    var sg = off < 0 ? 1 : 0, i1 = off >> 23 & 1, i2 = off >> 22 & 1, j1 = (i1 ^ 1) ^ sg, j2 = (i2 ^ 1) ^ sg;
    var hi = 0xF000 | sg << 10 | (off >> 12 & 0x3FF), lo = 0xD000 | j1 << 13 | j2 << 11 | (off >> 1 & 0x7FF);
    return [hi & 255, hi >> 8, lo & 255, lo >> 8];
  }
  function pfnHook(h) {
    var dst = PFN.at + PFN[h[3]];
    if (h[2] === 'ptr') { var a = (0x08001000 + dst) | 1; return [a & 255, a >> 8 & 255, a >> 16 & 255, a >>> 24]; }
    return pfnBl(h[0], dst);
  }
  function pfnApply(out, pf, tun, stdRow) {
    if (out.length !== PFN.base) throw new Error('Tastencode: Basis passt nicht (erwartet G3-Basis 1.6.6, ' + PFN.base + ' Byte) – nichts gebaut.');
    var code = (pf.code || []).map(Number);
    if (!code.length || code.length > 10 || code.some(function (k) { return !(k >= 4 && k <= 7); })) throw new Error('Tastencode: 1 bis 10 Tasten nötig – nichts gebaut.');
    var lim = [pf.std.eco, pf.std.drive, pf.std.sport, tun.eco, tun.drive, tun.sport].map(Number);
    if (lim.some(function (v) { return !(v >= 5 && v <= 255); }) || stdRow.length !== 9 || stdRow.some(function (v) { return !(v >= 0 && v <= 255); })) throw new Error('Tastencode: Tempo-Werte außerhalb 5–255 – nichts gebaut.');
    PFN.hooks.forEach(function (h) { if (!eqHex(out, h[0], h[1])) throw new Error('Tastencode: Stelle 0x' + h[0].toString(16) + ' in dieser VCU-Datei nicht wie erwartet – nichts gebaut.'); });
    var blob = hexBytes(PFN.hex);
    if (blob.length !== PFN.tab) throw new Error('Tastencode: Patch-Länge unerwartet.');
    var u = new Uint8Array(PFN.at + PFN.len); u.set(out); u.set(blob, PFN.at);
    var D = PFN.at + PFN.data;
    u[D] = pf.panicDouble ? 1 : 0;
    for (var i = 0; i < 11; i++) u[D + 1 + i] = code[i] || 0;
    lim.forEach(function (v, k) { u[D + 12 + k] = v; });
    for (var r = 0; r < 6; r++) for (var c = 0; c < 9; c++) u[PFN.at + PFN.tab + (r * 9 + c) * 4] = stdRow[c];
    PFN.hooks.forEach(function (h) { u.set(pfnHook(h), h[0]); });
    return u;
  }
  function pfnRead(u) {
    if (u.length !== PFN.at + PFN.len) return null;
    var blob = hexBytes(PFN.hex), D = PFN.at + PFN.data;
    for (var i = 0; i < PFN.data; i++) if (u[PFN.at + i] !== blob[i]) return null;
    if (!PFN.hooks.every(function (h) { return eqHex(u, h[0], h[1]) || bytesAt(u, h[0], pfnHook(h)); })) throw new Error('Tastencode: Haken in der Datei unvollständig – Abbruch.');
    var code = [];
    for (var k = 0; k < 10 && u[D + 1 + k]; k++) code.push(u[D + 1 + k]);
    var stdRow = Array.from({ length: 9 }, function (_, c) { return u[PFN.at + PFN.tab + c * 4]; });
    for (var r = 0; r < 6; r++) for (var c = 0; c < 9; c++) {
      var o = PFN.at + PFN.tab + (r * 9 + c) * 4;
      if (u[o] !== stdRow[c] || u[o + 1] || u[o + 2] || u[o + 3]) throw new Error('Tastencode: Standard-Tabelle in der Datei uneinheitlich – Abbruch.');
    }
    var glyph = { 4: '↓', 5: '↑', 6: '←', 7: '→' };
    return { code: code, codeText: code.map(function (x) { return glyph[x] || x; }).join(' '), panicDouble: u[D] === 1,
      std: { eco: u[D + 12], drive: u[D + 13], sport: u[D + 14] }, tun: { eco: u[D + 15], drive: u[D + 16], sport: u[D + 17] }, stdRow: stdRow };
  }
  function normProfile(pf) {
    if (!pf) return null;
    var code = (pf.code || []).map(Number);
    if (!code.length || code.length > 10 || code.some(function (k) { return !(k >= 4 && k <= 7); })) throw new Error('Tastencode: 1 bis 10 Tasten nötig – nichts gebaut.');
    function n(v, what) { var x = Math.round(+v); if (!isFinite(x) || x < 5 || x > 255) throw new Error('Tastencode: ' + what + ' 5–255 km/h – nichts gebaut.'); return x; }
    var sd = pf.std || {};
    return { code: code, std: { eco: n(sd.eco, 'Standard Eco'), drive: n(sd.drive, 'Standard Drive'), sport: n(sd.sport, 'Standard Sport') }, panicDouble: !!pf.panicDouble };
  }

  /* ---------- Werks-Boost ---------- */
  var WB_PRE = hexBytes('f0898870'), WB_MID = hexBytes('c870707c0871'), WB_END = hexBytes('4871');
  var WB_VOR = 'baf87000d0460028????6879a9790843??d0e88d';
  var WB_ST0 = ['??b1a64a127852b1b988080a3728', '??b1b8883721b1eb102f'];
  var WB_ZEIT = '0b??6c866979ea7911431bd1';
  var WB_MOVW = '????????401c80b26886884209d9';
  var WB_INIT = '4ff4077140f001003080????????a885';
  var WB_F7A = 'b8f894000728????????????18b1';
  var WB_F7B = '????????18b1b8f89400072800??ac71';
  var WB_FN = ['10b54ff40071??48????????08b1002010bd012010bd000000080140', '054890f8??00411e8841704708b10020' + '10bd012010bd0000??????20'];
  var WB_KEYS = '??4a0023??4992f821000128';
  function wbAt(u) {
    var hit = -1, n = 0;
    for (var i = 0; i + 16 <= u.length; i++) {
      if (bytesAt(u, i, WB_PRE) && bytesAt(u, i + 6, WB_MID) && bytesAt(u, i + 14, WB_END)) { hit = i; n++; }
    }
    return n === 1 ? hit : -1;
  }
  function wbMask(u, hx) {
    var pat = [];
    for (var i = 0; i < hx.length; i += 2) { var t = hx.substr(i, 2); pat.push(t === '??' ? -1 : parseInt(t, 16)); }
    var hit = -1, n = 0;
    for (var j = 0; j + pat.length <= u.length; j++) {
      var ok = true;
      for (var k = 0; k < pat.length; k++) if (pat[k] >= 0 && u[j + k] !== pat[k]) { ok = false; break; }
      if (ok) { hit = j; n++; }
    }
    return n === 1 ? hit : -1;
  }
  function wbMovw(t) { return [0x40 | ((t >> 12) & 15), 0xf2 | (((t >> 11) & 1) << 2), t & 255, 0x01 | (((t >> 8) & 7) << 4)]; }
  function wbImm(v) { if (v >= 0 && v < 256) return v; for (var sh = 1; sh <= 24; sh++) { var m = v >>> sh; if ((m << sh) === v && m >= 128 && m <= 255) return ((32 - sh) << 7) | (m & 0x7f); } return -1; }
  function wbImmVal(i12) { if ((i12 >> 10) === 0) return (i12 >> 8) === 0 ? (i12 & 255) : -1; var r = i12 >> 7; return ((0x80 | (i12 & 0x7f)) << (32 - r)) >>> 0; }
  function wbW(op, rd, v) { var i = wbImm(v); return [(op & 255) | 0, ((op >> 8) | ((i >> 11) << 2)) & 255, i & 255, (((i >> 8) & 7) << 4) | rd]; }
  function wbWVal(u, at) { return wbImmVal((((u[at + 1] >> 2) & 1) << 11) | (((u[at + 3] >> 4) & 7) << 8) | u[at + 2]); }
  function wbTakte(t) { t = Math.round(+t); if (t <= 255) return t; if (t <= 510) return t + (t & 1); return Math.round(t / 4) * 4; }
  function wbStart(t) { var v = t + 50; while (wbImm(v) < 0) v++; return v; }
  function wbSites(u) {
    function one(l) { var h = l.map(function (x) { return wbMask(u, x); }).filter(function (x) { return x >= 0; }); return h.length === 1 ? h[0] : -1; }
    var S = { vor: wbMask(u, WB_VOR), st0: one(WB_ST0), zeit: wbMask(u, WB_ZEIT), movw: wbMask(u, WB_MOVW), init: wbMask(u, WB_INIT), f7a: wbMask(u, WB_F7A), f7b: wbMask(u, WB_F7B), fn: one(WB_FN) };
    return Object.keys(S).every(function (k) { return S[k] >= 0; }) && S.fn % 4 === 0 ? S : null;
  }
  function wbKeyBase(u) {
    var at = wbMask(u, WB_KEYS); if (at < 0) return 0;
    var lit = ((at + 4) & ~3) + u[at] * 4, v = (u[lit] | (u[lit + 1] << 8) | (u[lit + 2] << 16) | (u[lit + 3] << 24)) >>> 0;
    return v >= 0x20000000 && v < 0x20010000 ? v : 0;
  }
  function wbAuto(u) {
    var S = wbSites(u); if (!S) return null;
    var bne = u[S.vor + 9] === 0xd1 ? false : (u[S.vor + 8] === 0x00 && u[S.vor + 9] === 0xbf ? true : null);
    var cbz = u[S.st0] === 0x68 ? false : (u[S.st0] === 0xb0 ? true : null);
    var fest = u[S.zeit + 1] === 0xd3 ? false : (u[S.zeit + 1] === 0xe0 ? true : null);
    var t = ((u[S.movw] & 15) << 12) | (((u[S.movw + 1] >> 2) & 1) << 11) | (((u[S.movw + 3] >> 4) & 7) << 8) | u[S.movw + 2];
    var mv = wbMovw(t);
    if (bne === null || cbz === null || fest === null || bne !== cbz || mv.some(function (x, k) { return x !== u[S.movw + k]; })) return null;
    var c = S.vor + 20, v = -1;
    if (u[c + 1] === 0x28 && u[c + 3] === 0xd3 && u[c + 4] === 0xec && u[c + 5] === 0x85) v = u[c];
    else if (u[c] === 0xb0 && (u[c + 1] & 0xfb) === 0xf1 && (u[c + 3] & 0x8f) === 0x0f && u[c + 5] === 0xd3) { v = wbWVal(u, c); if (v < 256) v = -1; }
    var start = (u[S.init + 10] === 0x4f && (u[S.init + 11] & 0xfb) === 0xf0 && (u[S.init + 13] & 0x8f) === 0x00) ? wbWVal(u, S.init + 10) : -1;
    if (v < 0 || start < 0) return null;
    var a7 = u[S.f7a + 6] === 0x06 && u[S.f7a + 7] === 0xd1 ? false : (u[S.f7a + 6] === 0x00 && u[S.f7a + 7] === 0xbf ? true : null);
    var b7 = u[S.f7b + 13] === 0xd0 ? false : (u[S.f7b + 13] === 0xe0 ? true : null);
    var taste = 0;
    if (u[S.fn] === 0x05 && u[S.fn + 1] === 0x48) { taste = (u[S.fn + 4] - 2) / 16; if (!(taste === 1 || taste === 2 || taste === 3)) return null; }
    if (a7 === null || b7 === null || a7 !== b7 || a7 !== (taste > 0)) return null;
    return { v: v, start: start, fahrt: bne, fest: fest, t: t, taste: taste };
  }
  function werksBoostState(u) {
    var at = wbAt(u), A = wbAuto(u); if (at < 0 || !A) return null;
    var werk = u[at + 4] === 0x30 && u[at + 5] === 0x7c && u[at + 12] === 0xb0 && u[at + 13] === 0x7c;
    if (werk) return !A.fest && !A.fahrt && A.v === 250 && A.start === 300 && A.t === 3000 && A.taste === 0 ? false : null;
    if (u[at + 5] === 0x20 && u[at + 13] === 0x20 && A.fest && A.t === u[at + 12] * 100 && A.start === wbStart(A.v))
      return { a: u[at + 4], s: u[at + 12], v: A.v, fahrt: A.fahrt, taste: A.taste };
    return null;
  }
  function applyWerksBoost(u, a, s, more) {
    a = Math.round(+a); s = Math.round(+s);
    var v = wbTakte(more && more.v != null ? more.v : 250), fahrt = !!(more && more.fahrt), taste = Math.round(+((more && more.taste) || 0));
    if (!(a >= 46 && a <= 150) || !(s >= 1 && s <= 120)) throw new Error('Werks-Boost: Spitze 46–150 A und Dauer 1–120 s – nichts gebaut.');
    if (!(v >= 10 && v <= 1000) || wbImm(v) < 0) throw new Error('Werks-Boost: Vorlauf 0,1–10 s – nichts gebaut.');
    if (!(taste >= 0 && taste <= 3)) throw new Error('Werks-Boost: Taste unbekannt – nichts gebaut.');
    var at = wbAt(u), S = wbSites(u);
    if (at < 0 || !S || werksBoostState(u) !== false) throw new Error('Werks-Boost: Stelle in dieser VCU-Datei nicht gefunden – nichts gebaut.');
    u[at + 4] = a; u[at + 5] = 0x20; u[at + 12] = s; u[at + 13] = 0x20;
    u[S.zeit + 1] = 0xe0; u.set(wbMovw(s * 100), S.movw);
    var c = S.vor + 20, blo = u[c + 2];
    if (v <= 255) u[c] = v;
    else { u.set(wbW(0xf1b0, 0x0f, v), c); u[c + 4] = blo - 1; u[c + 5] = 0xd3; }
    u.set(wbW(0xf04f, 0x00, wbStart(v)), S.init + 10);
    if (fahrt) { u[S.vor + 8] = 0x00; u[S.vor + 9] = 0xbf; u[S.st0] = 0xb0; }
    if (taste) {
      var kb = wbKeyBase(u); if (!kb) throw new Error('Werks-Boost: Tasten-Struktur in dieser VCU-Datei nicht gefunden – nichts gebaut.');
      u.set([0x05, 0x48, 0x90, 0xf8, taste * 16 + 2, 0x00, 0x41, 0x1e, 0x88, 0x41, 0x70, 0x47], S.fn);
      u.set([kb & 255, (kb >>> 8) & 255, (kb >>> 16) & 255, (kb >>> 24) & 255], S.fn + 24);
      u[S.f7a + 6] = 0x00; u[S.f7a + 7] = 0xbf; u[S.f7b + 13] = 0xe0;
    }
    var st = werksBoostState(u);
    if (!st || st.a !== a || st.s !== s || st.v !== v || st.fahrt !== fahrt || st.taste !== taste) throw new Error('Werks-Boost: Prüfung nach dem Ändern fehlgeschlagen – nichts gebaut.');
  }
  var WB_TASTEN = ['Custom', 'M', 'Blinker links', 'Blinker rechts'];

  /* ---------- Bau einer G3-VCU 1.6.6 ---------- */
  /* baseBody: entschlüsselte offizielle VCU 1.6.6 (Uint8Array, 60908 Byte).
     opt: eco, drive, sport (0–300), resetTempo, anfahr (0–5|null), ruecklicht (bool),
          lightshow (0|15), hupe (bool), lichthupe (0–4), lichthupeRate (0,6,7,8,9),
          werksBoost ({a,s,v,fahrt,taste}|null).
     Liefert { part:'vcu', enc, body, note, report }. */
  function build166(baseBody, opt) {
    opt = opt || {};
    var VF = global.X3VcuFw, MF = global.X3McuFw;
    if (!VF) throw new Error('VCU-Builder: vcufw.js nicht geladen.');
    if (!MF || !MF.seal || !MF.unwrap) throw new Error('VCU-Builder: TEA-Modul nicht geladen.');
    if (!baseBody || baseBody.length < 0x1000) throw new Error('VCU-Basis fehlt oder ist beschädigt.');
    if (!tagAt(baseBody, 1024, 'SCOOTER_VCU_xxG3')) throw new Error('VCU-Basis: Kennung SCOOTER_VCU_xxG3 fehlt – keine Max-G3-VCU.');
    var out = new Uint8Array(baseBody);
    var T = findSpeedTable(out);
    if (!T) throw new Error('Tempo-Tabelle in dieser VCU-Datei nicht eindeutig – nichts gebaut.');
    for (var i = 0; i < 54; i++) if (tableVal(out, T.at, i) > 250) throw new Error('Basis-Tabelle unplausibel – Abbruch.');

    var eco = clamp(opt.eco != null ? opt.eco : 15, 0, 250);
    var drive = clamp(opt.drive != null ? opt.drive : 20, 0, 250);
    var sportIn = clamp(opt.sport != null ? opt.sport : 25, 0, 300);
    var sport = sportIn > 250 ? MF.luftEnc(sportIn) : sportIn;
    var sportKmh = sportIn > 250 ? MF.luftKmh(sport) : sportIn;

    var split = normSplit(opt.split || null);
    var row = split ? [eco, split.power[0], split.amps[0], drive, split.power[1], split.amps[1], sport, split.power[2], split.amps[2]]
      : [eco, Math.max(35, drive), eco, drive, Math.max(55, sport), drive, sport, Math.max(100, sport), sport];
    if (split) applySplitSite(out);
    for (var r = 0; r < 6; r++) for (var c = 0; c < 9; c++) {
      var o = T.at + (r * 9 + c) * 4, v = row[c];
      out[o] = v & 255; out[o + 1] = (v >>> 8) & 255; out[o + 2] = (v >>> 16) & 255; out[o + 3] = (v >>> 24) & 255;
    }

    var report = [['Basis', 'Max G3 VCU 1.6.6 (offizielle Datei)'], ['Tempo Eco / Drive / Sport', eco + ' / ' + drive + ' / ' + sportKmh + ' km/h'], ['Tempo-Tabelle', '6 Zeilen × 9 Werte @0x' + T.at.toString(16).toUpperCase()]];
    if (split) report.push(['Leistung / Akkustrom', 'Eco ' + split.power[0] + ' / ' + split.amps[0] + ' A · Drive ' + split.power[1] + ' / ' + split.amps[1] + ' A · Sport ' + split.power[2] + ' / ' + split.amps[2] + ' A']);

    if (opt.ruecklicht) {
      applyRuecklicht(out);
      report.push(['Rücklicht', 'folgt Scheinwerfer']);
    } else report.push(['Rücklicht', 'Standard']);

    if (opt.lightshow && +opt.lightshow > 0) {
      if (+opt.lightshow !== 15) throw new Error('Lightshow: auf der Basis 1.6.6 gibt es nur die Welle (15 s) – nichts gebaut.');
      out = VF.applyLightshow(out);
      if (!VF.hasLightshow(out)) throw new Error('Lightshow: Rücklesen fehlgeschlagen – Abbruch.');
      report.push(['Lightshow', 'Welle 15 s · bei jedem Einschalten']);
    } else report.push(['Lightshow', 'Aus']);

    var lhKey = opt.lichthupe != null ? (+opt.lichthupe || 0) : 0;
    var lhRate = opt.lichthupeRate != null ? +opt.lichthupeRate : 7;
    if (opt.hupe) {
      applyHupeN(out);
      report.push(['Hupe', 'Custom-Taste halten = Dauerton' + (lhKey ? ' · Lichthupe durch Hupe ersetzt' : '')]);
      report.push(['Lichthupe', lhKey ? 'nicht gebaut (Hupe hat Vorrang)' : 'Aus']);
    } else if (lhKey) {
      if (!VF.lichthupeKeys[lhKey]) throw new Error('Lichthupe: Taste ' + lhKey + ' nicht zulässig.');
      if (VF.lichthupeRates[lhRate] === undefined) throw new Error('Lichthupe: Takt ' + lhRate + ' nicht zulässig.');
      out = VF.applyLichthupe(out, lhKey, lhRate);
      var back = VF.readLichthupe(out);
      if (!back || back.key !== lhKey || back.rate !== lhRate) throw new Error('Lichthupe: Rücklesen fehlgeschlagen – Abbruch.');
      report.push(['Lichthupe', VF.lichthupeKeys[lhKey] + ' halten · ' + VF.lichthupeRates[lhRate]]);
      report.push(['Hupe', 'Aus']);
    } else {
      report.push(['Lichthupe', 'Aus']);
      report.push(['Hupe', 'Aus']);
    }

    if (Math.max(eco, drive, sportIn) > 127) {
      applySpeed255(out);
      if (speed255State(out) !== true) throw new Error('Tempo über 127: Rücklesen fehlgeschlagen – Abbruch.');
      report.push(['Tempo über 127', 'freigeschaltet' + (sportIn > 250 ? ' · Sport ' + sportKmh + ' km/h nur mit Luft-Tempo in der MCU' : '')]);
    }

    if (opt.resetTempo) {
      RT.fromTable(out);
      report.push(['Reset-Werte', 'Tempo aus der Tabelle']);
    }

    if (opt.anfahr != null) {
      applyAnfahr(out, opt.anfahr);
      report.push(['Anfahrtempo', Math.round(+opt.anfahr) + ' km/h']);
    }

    if (opt.akkuFrei) { applyAkkuFrei(out); report.push(['Akku-Klemme', 'aus (nur Akku-Grenzwert und Ladestand-Faktor fallen weg)']); }
    if (opt.socVoll) { applySocVoll(out); report.push(['Volle Leistung bis leer', 'unter 30 % Ladestand volle Leistung']); }
    if (opt.spoof) {
      applyVersionN(out, String(opt.spoof).trim());
      report.push(['Gemeldete Version', String(opt.spoof).trim()]);
    } else report.push(['Gemeldete Version', 'Standard (1.6.6)']);

    if (opt.werksBoost) {
      var wb = opt.werksBoost;
      applyWerksBoost(out, wb.a, wb.s, { v: wb.v != null ? wb.v : 250, fahrt: !!wb.fahrt, taste: +wb.taste || 0 });
      report.push(['Werks-Boost', wb.a + ' A / ' + wb.s + ' s' + (wb.v != null && +wb.v !== 250 ? ' · Vorlauf ' + (+wb.v / 100).toFixed(1) + ' s' : '') + (wb.fahrt ? ' · in der Fahrt' : '') + (wb.taste ? ' · Taste ' + WB_TASTEN[wb.taste] : '')]);
    } else report.push(['Werks-Boost', 'Standard (45 A max, automatisch)']);

    var pf = normProfile(opt.profile || null);
    if (pf) {
      if (out.length !== PFN.base) throw new Error('Tastencode: Basis passt nicht (erwartet G3-Basis 1.6.6, ' + PFN.base + ' Byte) – nichts gebaut.');
      var st = { eco: pf.std.eco, drive: pf.std.drive, sport: Math.min(255, pf.std.sport) };
      var stdRow = split ? [st.eco, split.power[0], split.amps[0], st.drive, split.power[1], split.amps[1], st.sport, split.power[2], split.amps[2]]
        : [st.eco, Math.max(35, st.drive), st.eco, st.drive, Math.max(55, st.sport), st.drive, st.sport, Math.max(100, st.sport), st.sport];
      out = pfnApply(out, { code: pf.code, std: st, panicDouble: pf.panicDouble }, { eco: eco, drive: drive, sport: sport }, stdRow);
      var pfR = pfnRead(out);
      if (!pfR || pfR.code.join() !== pf.code.join() || pfR.tun.eco !== eco || pfR.tun.drive !== drive || pfR.tun.sport !== sport || !!pfR.panicDouble !== pf.panicDouble) throw new Error('Tastencode: Rücklesen weicht ab – Abbruch.');
      report.push(['Tastencode', pfR.codeText + ' · Standard ' + pfR.std.eco + '/' + pfR.std.drive + '/' + pfR.std.sport + ' km/h · Tuning ' + eco + '/' + drive + '/' + sportKmh + ' km/h' + (pfR.panicDouble ? ' · Panik: Custom doppelt' : '')]);
    }

    var enc = MF.seal(out);
    var chk = MF.unwrap(enc);
    if (!chk.ok || chk.body.length !== out.length) throw new Error('Rücklesen fehlgeschlagen – Abbruch.');
    for (var q = 0; q < out.length; q++) if (chk.body[q] !== out[q]) throw new Error('Rücklesen weicht ab (Byte ' + q + ') – Abbruch.');
    var T2 = findSpeedTable(chk.body);
    if (!T2 || tableVal(chk.body, T2.at, 0) !== eco || tableVal(chk.body, T2.at, 3) !== drive || tableVal(chk.body, T2.at, 6) !== sport) throw new Error('Tempo-Tabelle: Rücklesen weicht ab – Abbruch.');
    report.push(['Größe', enc.length + ' B verschlüsselt · Prüfsumme gültig']);

    var note = 'Max G3 VCU 1.6.6 · Eco ' + eco + ' / Drive ' + drive + ' / Sport ' + sportKmh + ' km/h';
    return { part: 'vcu', enc: enc, body: out, note: note, report: report, model: 'g3' };
  }

  function inspect(baseBody) {
    if (!baseBody || baseBody.length < 0x1000) return null;
    var T = findSpeedTable(baseBody);
    return {
      table: T ? T.at : null,
      eco: T ? tableVal(baseBody, T.at, 0) : null,
      drive: T ? tableVal(baseBody, T.at, 3) : null,
      sport: T ? tableVal(baseBody, T.at, 6) : null,
      speed255: speed255State(baseBody),
      anfahr: anfahrState(baseBody),
      ruecklicht: ruecklichtState(baseBody),
      akkuFrei: akkuFreiState(baseBody),
      socVoll: socVollState(baseBody),
      split: splitSiteState(baseBody),
      hupe: hupeState(baseBody),
      lichthupe: global.X3VcuFw ? global.X3VcuFw.readLichthupe(baseBody) : null,
      lightshow: global.X3VcuFw ? global.X3VcuFw.hasLightshow(baseBody) : null,
      werksBoost: werksBoostState(baseBody),
    };
  }


  /* ---------- ZT3 Pro (VCU): Tempo-Tabelle (2 Klassen × 7 Zeilen, 12 Werte je Zeile) ---------- */
  var ZT3_ROWS = 14;
  function zt3TableAt(b) {
    var sig = [0xc1, 0xeb, 0xc1, 0x01, 0x01, 0xeb, 0x41, 0x02];
    for (var i = 0x450; i + 10 < b.length; i += 2) {
      if (b[i + 9] !== 0x49) continue;
      var ok = true; for (var k = 0; k < 8; k++) if (b[i + k] !== sig[k]) { ok = false; break; }
      if (!ok) continue;
      var lit = ((i + 12) & ~3) + b[i + 8] * 4;
      if (lit + 4 > b.length) continue;
      var t = ((b[lit] | b[lit + 1] << 8 | b[lit + 2] << 16 | b[lit + 3] << 24) >>> 0) - 0x08001000;
      if (t > 0x450 && t + ZT3_ROWS * 24 <= b.length) return t;
    }
    return -1;
  }
  function zt3U16(b, at, r, c) { return b[at + r * 24 + c * 2] | b[at + r * 24 + c * 2 + 1] << 8; }
  function zt3Shape(b, at) {
    if (at <= 0) return false;
    for (var r = 0; r < ZT3_ROWS; r++) {
      if (zt3U16(b, at, r, 0) !== 10 || zt3U16(b, at, r, 1) !== 15 || zt3U16(b, at, r, 2) !== 5) return false;
      for (var c = 0; c < 12; c++) if (zt3U16(b, at, r, c) > 200) return false;
    }
    return true;
  }
  function zt3Inspect(b) {
    if (!b || b.length < 0x1000) return null;
    var at = zt3TableAt(b);
    if (!zt3Shape(b, at)) return null;
    return { table: at, eco: zt3U16(b, at, 0, 3) / 2, drive: zt3U16(b, at, 0, 6) / 2, sport: zt3U16(b, at, 0, 9) / 2, rows: ZT3_ROWS };
  }
  function buildZt3(baseBody, opt) {
    opt = opt || {};
    var MF = global.X3McuFw;
    if (!MF || !MF.seal || !MF.unwrap) throw new Error('VCU-Builder: TEA-Modul nicht geladen.');
    if (!baseBody || baseBody.length < 0x1000) throw new Error('VCU-Basis fehlt oder ist beschädigt.');
    if (!tagAt(baseBody, 1024, 'SCOOTER_VCU_xxU2')) throw new Error('VCU-Basis: Kennung SCOOTER_VCU_xxU2 fehlt – keine ZT3-Pro-VCU.');
    var at = zt3TableAt(baseBody);
    if (!zt3Shape(baseBody, at)) throw new Error('ZT3-Modustabelle in dieser Basis nicht gefunden – nichts gebaut.');
    if (opt.ruecklicht || opt.lightshow || opt.lichthupe || opt.hupe || opt.werksBoost || opt.split || opt.profile || opt.resetTempo || (opt.anfahr != null) || opt.akkuFrei || opt.socVoll) {
      throw new Error('ZT3 Pro: auf den offiziellen VCU-Basen gibt es in Hydra nur den Tempo-Builder (keine Licht-, Hupe-, Boost- oder Tastencode-Patches) – nichts gebaut.');
    }
    var eco = clamp(opt.eco != null ? opt.eco : 15, 0, 100);
    var drive = clamp(opt.drive != null ? opt.drive : 20, 0, 100);
    var sport = clamp(opt.sport != null ? opt.sport : 25, 0, 100);
    var out = new Uint8Array(baseBody);
    var put = function (r, col, val) { out[at + r * 24 + col * 2] = val & 255; out[at + r * 24 + col * 2 + 1] = (val >> 8) & 255; };
    for (var r = 0; r < ZT3_ROWS; r++) { put(r, 3, eco * 2); put(r, 6, drive * 2); put(r, 9, sport * 2); }
    for (var i = 0; i < out.length; i++) {
      if (out[i] === baseBody[i]) continue;
      var rel = i - at, col = rel >= 0 && rel < ZT3_ROWS * 24 ? ((rel % 24) >> 1) : -1;
      if (col !== 3 && col !== 6 && col !== 9) throw new Error('ZT3-Builder: Änderung außerhalb der Tempo-Zellen (@' + i + ') – nichts gebaut.');
    }
    var enc = MF.seal(out);
    var chk = MF.unwrap(enc);
    if (!chk.ok || chk.body.length !== out.length) throw new Error('Rücklesen fehlgeschlagen – Abbruch.');
    for (i = 0; i < out.length; i++) if (chk.body[i] !== out[i]) throw new Error('Rücklesen weicht ab (Byte ' + i + ') – Abbruch.');
    for (r = 0; r < ZT3_ROWS; r++) {
      if (zt3U16(chk.body, at, r, 3) !== eco * 2 || zt3U16(chk.body, at, r, 6) !== drive * 2 || zt3U16(chk.body, at, r, 9) !== sport * 2) throw new Error('Tempo-Tabelle: Rücklesen weicht ab – Abbruch.');
      [0, 1, 2, 4, 5, 7, 8, 10, 11].forEach(function (c) { if (zt3U16(chk.body, at, r, c) !== zt3U16(baseBody, at, r, c)) throw new Error('ZT3-Builder: Fremdwert geändert (@' + c + ') – Abbruch.'); });
    }
    var report = [['Basis', 'ZT3 Pro VCU (offizielle Datei)'], ['Tempo Eco / Drive / Sport', eco + ' / ' + drive + ' / ' + sport + ' km/h'],
      ['Geändert', 'Modustabelle @0x' + at.toString(16).toUpperCase() + ', 14 Zeilen, Index 3/6/9 (Eco/Drive/Sport)'],
      ['Größe', enc.length + ' B verschlüsselt · Prüfsumme gültig']];
    return { part: 'vcu', enc: enc, body: out, note: 'ZT3 Pro VCU · Eco ' + eco + ' / Drive ' + drive + ' / Sport ' + sport + ' km/h', report: report, model: 'zt3' };
  }
  function buildAny(baseBody, opt) {
    if (baseBody && baseBody.length > 1040 && tagAt(baseBody, 1024, 'SCOOTER_VCU_xxU2')) return buildZt3(baseBody, opt);
    return build166(baseBody, opt);
  }
  function inspectAny(b) {
    if (b && b.length > 1040 && tagAt(b, 1024, 'SCOOTER_VCU_xxU2')) return zt3Inspect(b);
    return inspect(b);
  }

  global.X3VcuBuild = {
    build: buildAny,
    inspect: inspectAny,
    zt3Inspect: zt3Inspect,
    werksBoostTasten: WB_TASTEN,
    werksBoostState: werksBoostState,
  };
})(typeof window !== 'undefined' ? window : globalThis);
