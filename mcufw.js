'use strict';

/* VEXAR — CFW Builder für die Motorsteuerung (MCU).
 * Portiert aus der öffentlichen Hydra-Web-App (hydracfw.com/app, Hydra v7).
 * Baut ein geändertes MCU-Image aus einer offiziellen MCU-Basis (Max G3, F3 Pro, ZT3 Pro):
 *   - Feldschwächung (cap/engage/scale), Phasenstrom (iq), Leistung (isense)
 *   - Hitze-Abregelung später, Spannungs-Kappung später
 *   - Gas ohne Verzögerung, Gas-Schärfe, Gas loslassen
 *   - Motorbremse aus (Segeln)
 *   - Radgröße (Zoll)
 *   - Luft-Tempo über 127 km/h (nur Max G3)
 * Jede Stelle wird per Signatur gesucht und muss genau einmal vorkommen.
 * Nach dem Bau wird das Image entschlüsselt und zurückgelesen (Selbsttest).
 * Alle Patches sind von Hydra übernommen und in VEXAR nicht am echten Roller getestet.
 */
(function (global) {
  /* ---------- TEA-Container (wie Hydra) ---------- */
  var TEA = (function () {
    var KEY = Uint8Array.of(254, 128, 28, 178, 209, 239, 65, 166, 164, 23, 49, 245, 160, 104, 36, 240);
    var GOLDEN = 0x9E3779B9, CYCLES = 32, KEY_PERIOD = 1024;
    function le32(buf, at) { return (buf[at] | buf[at + 1] << 8 | buf[at + 2] << 16 | buf[at + 3] << 24) >>> 0; }
    function put32(buf, at, val) { for (var b = 0; b < 4; b++) buf[at + b] = (val >>> (8 * b)) & 0xFF; }
    function toWords(bytes) { return [le32(bytes, 0), le32(bytes, 4), le32(bytes, 8), le32(bytes, 12)]; }
    function advanceKey(words) {
      var bytes = new Uint8Array(16);
      words.forEach(function (w, n) { put32(bytes, n * 4, w); });
      var out = new Uint8Array(bytes.length);
      for (var i = 0; i < bytes.length; i++) out[i] = (bytes[i] + i) & 0xFF;
      return toWords(out);
    }
    function mix(v, sum, a, b) { return (((v << 4) + a) ^ (v + sum) ^ ((v >>> 5) + b)) >>> 0; }
    var tea = {
      enc: function (v0, v1, k) {
        var sum = 0;
        for (var n = 0; n < CYCLES; n++) {
          sum = (sum + GOLDEN) >>> 0;
          v0 = (v0 + mix(v1, sum, k[0], k[1])) >>> 0;
          v1 = (v1 + mix(v0, sum, k[2], k[3])) >>> 0;
        }
        return [v0, v1];
      },
      dec: function (v0, v1, k) {
        var sum = Math.imul(GOLDEN, CYCLES) >>> 0;
        for (var n = 0; n < CYCLES; n++) {
          v1 = (v1 - mix(v0, sum, k[2], k[3])) >>> 0;
          v0 = (v0 - mix(v1, sum, k[0], k[1])) >>> 0;
          sum = (sum - GOLDEN) >>> 0;
        }
        return [v0, v1];
      }
    };
    function run(input, keyBytes, forward) {
      var len = forward ? Math.ceil(input.length / 8) * 8 : input.length;
      var src = new Uint8Array(len);
      src.set(input.subarray ? input.subarray(0, len) : input);
      var out = new Uint8Array(len);
      var key = toWords(keyBytes || KEY), chain0 = 0, chain1 = 0;
      for (var at = 0; at + 8 <= len; at += 8) {
        if (at && at % KEY_PERIOD === 0) key = advanceKey(key);
        var w0 = le32(src, at), w1 = le32(src, at + 4);
        var r;
        if (forward) {
          r = tea.enc((w0 ^ chain0) >>> 0, (w1 ^ chain1) >>> 0, key);
          chain0 = r[0]; chain1 = r[1];
        } else {
          r = tea.dec(w0, w1, key);
          r = [(r[0] ^ chain0) >>> 0, (r[1] ^ chain1) >>> 0];
          chain0 = w0; chain1 = w1;
        }
        put32(out, at, r[0]); put32(out, at + 4, r[1]);
      }
      return out;
    }
    function checksum(data) {
      var total = 0;
      for (var at = 0; at + 4 <= data.length; at += 4) total = (total + le32(data, at)) >>> 0;
      return (~((total >>> 16) | (total << 16))) >>> 0;
    }
    function unwrap(enc, keyBytes) {
      var plain = run(enc, keyBytes, false);
      if (plain.length < 8) return { body: new Uint8Array(0), ok: false, ck: 0 };
      var end = plain.length - 4;
      var body = plain.slice(0, end), ck = le32(plain, end);
      return { body: body, ok: checksum(body) === ck, ck: ck };
    }
    function wrap(body, keyBytes) {
      var sealed = new Uint8Array(body.length + 4);
      sealed.set(body);
      put32(sealed, body.length, checksum(body));
      return run(sealed, keyBytes, true);
    }
    function movwT3(rd, value) {
      var v = value & 0xFFFF;
      var imm4 = v >>> 12, i = (v >>> 11) & 1, imm3 = (v >>> 8) & 7, imm8 = v & 0xFF;
      var h1 = (0b11110 << 11) | (i << 10) | (0b100100 << 4) | imm4;
      var h2 = (imm3 << 12) | ((rd & 15) << 8) | imm8;
      return new Uint8Array([h1 & 255, h1 >>> 8, h2 & 255, h2 >>> 8]);
    }
    return { KEY: KEY, wrap: wrap, unwrap: unwrap, encrypt: function (p, k) { return run(p, k, true); }, decrypt: function (e, k) { return run(e, k, false); }, movwT3: movwT3 };
  })();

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
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, Math.round(+v) || 0)); }
  function seal(body, key) {
    var enc = TEA.wrap(body, key || undefined);
    var chk = TEA.unwrap(enc, key || undefined);
    if (!chk.ok || chk.body.length !== body.length) throw new Error('TEA-Selbsttest fehlgeschlagen.');
    return enc;
  }

  /* ---------- Thumb-2-Kodierung ---------- */
  function movImm(rd, val) {
    val = val >>> 0; var imm12 = -1;
    if (val <= 255) imm12 = val;
    else {
      var lo = val & 255;
      if (val === (((lo << 16) | lo) >>> 0)) imm12 = 0x100 | lo;
      else if (val === (((lo << 24) | (lo << 8)) >>> 0)) imm12 = 0x200 | lo;
      else if (val === (((lo << 24) | (lo << 16) | (lo << 8) | lo) >>> 0)) imm12 = 0x300 | lo;
      else for (var rot = 8; rot <= 31; rot++) { var v = ((val << rot) | (val >>> (32 - rot))) >>> 0; if (v >= 128 && v <= 255) { imm12 = (rot << 7) | (v & 127); break; } }
    }
    if (imm12 < 0) return null;
    var hw1 = 0xF04F | (((imm12 >>> 11) & 1) << 10), hw2 = (((imm12 >>> 8) & 7) << 12) | ((rd & 15) << 8) | (imm12 & 255);
    return new Uint8Array([hw1 & 255, hw1 >>> 8, hw2 & 255, hw2 >>> 8]);
  }
  function imm12of(val) {
    val = val >>> 0; var imm12 = -1;
    if (val <= 255) imm12 = val;
    else {
      var lo = val & 255;
      if (val === (((lo << 16) | lo) >>> 0)) imm12 = 0x100 | lo;
      else if (val === (((lo << 24) | (lo << 8)) >>> 0)) imm12 = 0x200 | lo;
      else if (val === (((lo << 24) | (lo << 16) | (lo << 8) | lo) >>> 0)) imm12 = 0x300 | lo;
      else for (var rot = 8; rot <= 31; rot++) { var v = ((val << rot) | (val >>> (32 - rot))) >>> 0; if (v >= 128 && v <= 255) { imm12 = (rot << 7) | (v & 127); break; } }
    }
    return imm12;
  }
  function encAddImm(rd, rn, val) {
    var imm12 = imm12of(val >>> 0); if (imm12 < 0) return null;
    var hw1 = 0xF100 | (rn & 15) | (((imm12 >>> 11) & 1) << 10), hw2 = (((imm12 >>> 8) & 7) << 12) | ((rd & 15) << 8) | (imm12 & 255);
    return new Uint8Array([hw1 & 255, hw1 >>> 8, hw2 & 255, hw2 >>> 8]);
  }
  function snapMI(v) { v = v >>> 0; if (v <= 0xff) return v; var bits = 32 - Math.clz32(v), sh = bits - 8; return ((v >>> sh) << sh) >>> 0; }
  function decodeMI(imm12) { if (imm12 < 0x100) return imm12 >>> 0; var lo = (imm12 & 0x7f) | 0x80, rot = (imm12 >> 7) & 0x1f; return ((lo >>> rot) | (lo << (32 - rot))) >>> 0; }
  function movwRead(u, o) {
    var h1 = u[o] | u[o + 1] << 8, h2 = u[o + 2] | u[o + 3] << 8;
    if ((h1 & 0xFBF0) !== 0xF240 || (h2 & 0x8000)) return null;
    return { rd: (h2 >> 8) & 15, imm: ((h1 & 15) << 12) | (((h1 >> 10) & 1) << 11) | (((h2 >> 12) & 7) << 8) | (h2 & 255) };
  }
  function movwAt(u, o) { var m = movwRead(u, o); return m ? m.imm : NaN; }

  /* ---------- Stellen-Suche MCU ---------- */
  /* Feldschwächung: movw r1,#Start · ldrb r0,[r3,#1] · cmp r0,#0xA5 … movs r0,#Grenze · cbz · movw r1,#Anstieg · lsrs r2,r2,#16 */
  function findMcuFw(u) {
    var hits = [];
    for (var i = 0; i + 48 <= u.length; i += 2) {
      if ((u[i + 1] & 0xFB) !== 0xF2 || (u[i] & 0xF0) !== 0x40 || (u[i + 3] & 0x8F) !== 0x01) continue;
      if (u[i + 4] !== 0x58 || u[i + 5] !== 0x7A || u[i + 6] !== 0xA5 || u[i + 7] !== 0x28) continue;
      if (u[i + 37] !== 0x20 || u[i + 38] !== 0x50 || u[i + 39] !== 0xB1) continue;
      if ((u[i + 41] & 0xFB) !== 0xF2 || (u[i + 40] & 0xF0) !== 0x40 || (u[i + 43] & 0x8F) !== 0x01 || u[i + 44] !== 0x12 || u[i + 45] !== 0x0C) continue;
      hits.push(i);
    }
    if (hits.length !== 1) return null;
    var at = hits[0];
    var a = movImm(0, 115 * 32768), b = movImm(0, 85 * 32768);
    var iq = a && b ? findAllBytes(u, a).filter(function (o) { return bytesAt(u, o + 6, Array.from(b)); }) : [];
    var hook = findAllBytes(u, Uint8Array.of(7, 240, 186, 253));
    return { engage: at, cap: at + 36, scale: at + 40, iq: iq.length === 1 ? iq[0] : null, hook: hook.length === 1 ? hook[0] : null };
  }
  function movwSites(u, value) {
    var hits = [];
    for (var o = 0; o + 4 <= u.length; o += 2) { var m = movwRead(u, o); if (m && m.imm === value && (m.rd === 0 || m.rd === 1)) hits.push({ at: o, rd: m.rd }); }
    if (hits.length !== 6) return null;
    var r1 = hits.filter(function (h) { return h.rd === 1; });
    if (r1.length !== 2 || r1[1].at - r1[0].at !== 98) return null;
    return hits;
  }
  function findMcuIsense(u) {
    var hits = [];
    for (var i = 0; i + 12 <= u.length; i += 2) {
      if (u[i] === 0x05 && u[i + 1] === 0xF1 && u[i + 2] === 0x10 && u[i + 3] === 0x00 && (u[i + 5] & 0xF8) === 0xF0 && (u[i + 7] & 0xD0) === 0xD0 &&
        u[i + 8] === 0x40 && u[i + 9] === 0x08 && u[i + 10] === 0x20 && u[i + 11] === 0x86) hits.push(i);
    }
    return hits.length === 1 ? hits[0] : -1;
  }
  function isenseAt(u) {
    var hits = [];
    for (var i = 0; i + 12 <= u.length; i += 2) {
      if ((u[i + 1] & 0xFB) === 0xF2 && (u[i] & 0xF0) === 0x40 && (u[i + 3] & 0x8F) === 0x00 && u[i + 4] === 0xAF && u[i + 5] === 0xF3 && u[i + 6] === 0x00 && u[i + 7] === 0x80 &&
        u[i + 8] === 0x40 && u[i + 9] === 0x08 && u[i + 10] === 0x20 && u[i + 11] === 0x86) hits.push(i);
    }
    if (hits.length !== 1) return null;
    var j = hits[0], b = u[j] | u[j + 1] << 8, c = u[j + 2] | u[j + 3] << 8;
    var imm = ((b & 15) << 12) | (((b >> 10) & 1) << 11) | (((c >> 12) & 7) << 8) | (c & 255);
    return { at: j, value: imm >> 1 };
  }
  var ISENSE_WERK = 4091, ISENSE_MIN = 1550;

  /* ---------- Radgröße ---------- */
  var f32At = function (u8, at) { return new DataView(u8.buffer, u8.byteOffset + at, 4).getFloat32(0, true); };
  var putF32 = function (u8, at, v) { new DataView(u8.buffer, u8.byteOffset + at, 4).setFloat32(0, v, true); };
  function findTireHits(u8) {
    var hits = [];
    for (var pc = 0; pc + 6 <= u8.length; pc += 2) {
      if (u8[pc + 1] !== 0x48 || u8[pc + 2] !== 0xE0 || u8[pc + 3] !== 0x60) continue;
      var lit = (((pc + 4) & ~3) + u8[pc] * 4) >>> 0;
      if (lit + 4 > u8.length) continue;
      var value = f32At(u8, lit);
      if (value >= 0.15 && value <= 0.45) hits.push({ offset: lit, value: value });
    }
    return hits;
  }
  var MCU_TIRE_DB = [
    ['f3', '1.5.0', 58892, 37204, .26], ['g3', '1.3.15', 59124, 37496, .267], ['g3', '1.4.12', 58940, 37304, .267],
    ['g3', '1.4.8', 58796, 37276, .267], ['g3', '1.5.0', 59012, 37308, .27], ['g3', '1.5.7', 59188, 37456, .27],
    ['gt3', '1.8.4', 59004, 37576, .273], ['zt3', '1.4.3', 58868, 37236, .275], ['zt3', '1.5.2', 59028, 37312, .288]
  ].map(function (a) { return { m: a[0], v: a[1], s: a[2], o: a[3], d: a[4] }; });
  function hasConfigReader(u8) {
    for (var p = 0; p + 4 <= u8.length; p++) if (u8[p] === 5 && u8[p + 1] === 241 && u8[p + 2] === 87 && u8[p + 3] === 0) return true;
    return false;
  }
  function findTireConstant(u8) {
    if (hasConfigReader(u8)) return null;
    var hits = findTireHits(u8);
    var known = MCU_TIRE_DB.filter(function (e) { return e.s === u8.length; })[0];
    var hit = hits.length === 1 ? hits[0] : (hits.length > 1 && known ? hits.filter(function (h) { return h.offset === known.o; })[0] : null);
    if (!hit) return null;
    var match = MCU_TIRE_DB.filter(function (e) { return e.o === hit.offset && Math.abs(e.d - hit.value) < 0.0006; })[0] || null;
    return { offset: hit.offset, value: hit.value, match: match };
  }

  /* ---------- Schlüsselstelle ---------- */
  var MCU_KEY_FIELD = 0x420;
  function sealMcuKeySlot(image) {
    var field = image.subarray(MCU_KEY_FIELD, MCU_KEY_FIELD + TEA.KEY.length);
    for (var i = 0; i < field.length; i++) if (field[i] !== 0xFF) return false;
    field.set(TEA.KEY);
    return true;
  }

  /* ---------- Hitze-Abregelung ---------- */
  var HITZE = [['b2f53e1f', 'b2f5521f'], ['b2f5521f', 'b2f5661f'], ['c2f53e10', 'c2f55210'], ['b2f55c1f', 'b2f5701f'], ['c2f55210', 'c2f56610'],
    ['c2f55c10', 'c2f57010'], ['6ff45211', '6ff45c11'], ['c0f55210', 'c0f55c10'], ['b0f55c1f', 'b0f5661f'], ['c0f55c10', 'c0f56610']];
  function findHitze(u) {
    var at = HITZE.map(function (a) { var h = findAllBytes(u, hexBytes(a[0]), 3); return h.length === 1 ? h[0] : -1; });
    if (!at.every(function (a) { return a >= 0; })) return null;
    var seen = {};
    for (var i = 0; i < at.length; i++) { if (seen[at[i]]) return null; seen[at[i]] = 1; }
    return at;
  }
  function hitzeState(u) {
    var neu = HITZE.map(function (a) { return findAllBytes(u, hexBytes(a[1]), 3); });
    if (neu.every(function (h) { return h.length >= 1; }) && findHitze(u) === null && HITZE.every(function (a) { return findAllBytes(u, hexBytes(a[0]), 3).length <= 1; })) {
      return findAllBytes(u, hexBytes(HITZE[0][0]), 2).length === 0 ? 'spaet' : null;
    }
    return findHitze(u) ? 'werk' : null;
  }

  /* ---------- Spannungs-Kappung ---------- */
  function findSpannung(u) {
    var hits = findAllBytes(u, hexBytes('e98c224a4942706802ebc131'), 2);
    if (hits.length !== 1) return null;
    var lit = ((hits[0] + 2 + 4) & ~3) + 0x88;
    return lit + 4 <= u.length ? { lit: lit, val: (u[lit] | u[lit + 1] << 8 | u[lit + 2] << 16 | u[lit + 3] << 24) } : null;
  }
  function spannungState(u) {
    var f = findSpannung(u); if (!f) return null;
    return f.val === (0xFFFF0000 | 0) ? 'werk' : f.val === 0 ? 'spaet' : null;
  }

  /* ---------- Luft-Tempo über 127 (Max G3) ---------- */
  var LUFT_MELD = hexBytes('c013411c022900d80020002800dc4042'), LUFT_CAVES = [[0x150, 8], [0x100, 4], [0x10c, 4], [0x34, 4]];
  function luftEnc(v) { v = Math.max(0, Math.min(300, Math.round(+v) || 0)); return v <= 250 ? v : 251 + Math.max(0, Math.min(4, Math.round((v - 284) / 4))); }
  function luftKmh(b) { return b <= 250 ? b : 284 + (b - 251) * 4; }
  function luftFind(u) {
    function one(h) { return h.length === 1 ? h[0] : -1; }
    function hit(i, hx) { var b = hexBytes(hx); for (var k = 0; k < b.length; k++) if (u[i + k] !== b[k]) return false; return true; }
    var meldA = [], lim = [], limN = [], gov = [], govN = [], lim2 = [], lim2N = [], lim3 = [], lim3N = [];
    function movwR0(i) { return (u[i] & 0xf0) === 0x40 && (u[i + 1] & 0xfb) === 0xf2 && (u[i + 3] & 0x8f) === 0x00; }
    for (var i = 0x188; i + 20 <= u.length; i += 2) {
      var ok = true;
      for (var k = 0; k < LUFT_MELD.length; k++) if (u[i + k] !== LUFT_MELD[k]) { ok = false; break; }
      if (ok && u[i + 17] === 0xb2 && hit(i + 18, '10bd') && (u[i + 16] === 0xc0 || u[i + 16] === 0x80)) meldA.push(i + 16);
      if ((u[i] & 0xf0) === 0x90 && u[i + 1] === 0xf8 && hit(i + 2, '0a1000eb8134')) lim.push(i);
      if ((u[i + 1] & 0xf8) === 0xf0 && (u[i + 3] & 0xd0) === 0xd0 && hit(i + 4, '89034418')) limN.push(i);
      if ((u[i] & 0xf0) === 0x90 && u[i + 1] === 0xf8 && hit(i + 2, '0a004ff4804101eb8034')) lim2.push(i);
      if (hit(i, '4ff48040') && (u[i + 5] & 0xf8) === 0xf0 && (u[i + 7] & 0xd0) === 0xd0 && hit(i + 8, '00eb8134')) lim2N.push(i);
      if ((u[i] & 0xf0) === 0x90 && u[i + 1] === 0xf8 && hit(i + 2, '0a10') && movwR0(i + 4) && hit(i + 8, '00eb8134')) lim3.push(i);
      if (movwR0(i) && (u[i + 5] & 0xf8) === 0xf0 && (u[i + 7] & 0xd0) === 0xd0 && hit(i + 8, '00eb8134')) lim3N.push(i);
      if ((u[i] & 0xf0) === 0x90 && u[i + 1] === 0xf9 && hit(i + 2, '2310c91eb0ebc13f')) gov.push(i + 1);
      if ((u[i] & 0xf0) === 0x90 && u[i + 1] === 0xf8 && hit(i + 2, '2310c91eb0ebc13f')) govN.push(i + 1);
    }
    return { meld: one(meldA), lim: one(lim), limN: one(limN), gov: one(gov), govN: one(govN), lim2: one(lim2), lim2N: one(lim2N), lim3: lim3, lim3N: lim3N };
  }
  function luft300State(u) {
    var F = luftFind(u);
    return {
      meld: F.meld < 0 ? null : u[F.meld] === 0x80,
      limit: F.limN >= 0 && F.govN >= 0 && F.lim < 0 && F.gov < 0 ? true : F.lim >= 0 && F.gov >= 0 && F.limN < 0 ? false : null,
      limit2: F.lim2N >= 0 && F.lim2 < 0 ? true : F.lim2 >= 0 && F.lim2N < 0 ? false : null,
      limit3: F.lim3.length ? false : F.lim3N.length ? true : null
    };
  }
  function applyLuft300(u) {
    var F = luftFind(u), done = [];
    if (F.meld >= 0) { u[F.meld] = 0x80; done.push('Tempo-Meldung 16 Bit'); }
    if (F.lim >= 0 && F.gov >= 0 && F.limN < 0 && LUFT_CAVES.every(function (c) { return u.subarray(c[0], c[0] + c[1]).every(function (b) { return b === 0; }); })) {
      var L = F.lim, off = 0x150 - (L + 4), S = off < 0 ? 1 : 0, I1 = (off >> 23) & 1, I2 = (off >> 22) & 1;
      var hi = 0xF000 | (S << 10) | ((off >> 12) & 0x3ff), lo = 0xD000 | ((I1 ^ S ^ 1) << 13) | ((I2 ^ S ^ 1) << 11) | ((off >> 1) & 0x7ff);
      u.set([u[L], u[L + 1], u[L + 2], u[L + 3], 0xfa, 0x29, 0xd3, 0xe7], 0x150);
      u.set([0x04, 0xd8, 0x70, 0x47], 0x100);
      u.set([0xb4, 0x39, 0x91, 0xe7], 0x10c);
      u.set([0x89, 0x00, 0x70, 0x47], 0x34);
      u.set([hi & 255, hi >> 8, lo & 255, lo >> 8, 0x89, 0x03, 0x44, 0x18], L);
      u[F.gov] = 0xf8;
      done.push('Limit bis 300');
    }
    if (F.lim2 >= 0 && F.lim2N < 0 && u[0x151] === 0xf8 && u[0x150] === u[F.lim2] && u[0x152] === 0x0a && u[0x153] === 0x10 && u[0x154] === 0xfa && u[0x155] === 0x29) {
      var P2 = F.lim2 + 4, o2 = 0x150 - (P2 + 4), S2 = o2 < 0 ? 1 : 0, J1 = (o2 >> 23) & 1, J2 = (o2 >> 22) & 1;
      var h2 = 0xF000 | (S2 << 10) | ((o2 >> 12) & 0x3ff), l2 = 0xD000 | ((J1 ^ S2 ^ 1) << 13) | ((J2 ^ S2 ^ 1) << 11) | ((o2 >> 1) & 0x7ff);
      u.set([0x4f, 0xf4, 0x80, 0x40, h2 & 255, h2 >> 8, l2 & 255, l2 >> 8, 0x00, 0xeb, 0x81, 0x34], F.lim2);
      if (done.indexOf('Limit bis 300') < 0) done.push('Limit bis 300');
    }
    if (u[0x151] === 0xf8 && u[0x152] === 0x0a && u[0x153] === 0x10 && u[0x154] === 0xfa && u[0x155] === 0x29) F.lim3.forEach(function (at) {
      if (u[at] !== u[0x150]) return;
      var P = at + 4, off = 0x150 - (P + 4), S = off < 0 ? 1 : 0, I1 = (off >> 23) & 1, I2 = (off >> 22) & 1;
      var hi = 0xF000 | (S << 10) | ((off >> 12) & 0x3ff), lo = 0xD000 | ((I1 ^ S ^ 1) << 13) | ((I2 ^ S ^ 1) << 11) | ((off >> 1) & 0x7ff);
      u.set([u[at + 4], u[at + 5], u[at + 6], u[at + 7], hi & 255, hi >> 8, lo & 255, lo >> 8], at);
    });
    return done.join(' · ');
  }

  /* ---------- Gas ---------- */
  function applyGasDirekt(out) {
    var gp = findAllBytes(out, Uint8Array.of(0x81, 0x42, 0x01, 0xDA, 0xA2, 0x68, 0x02, 0xE0, 0xE2, 0x69, 0x00, 0xE0, 0xA2, 0x68));
    if (gp.length !== 1) throw new Error('Gas ohne Verzögerung: Stelle in dieser MCU-Datei nicht eindeutig – nichts gebaut.');
    var at = gp[0] + 4;
    if (!(out[at - 22] === 0x20 && out[at - 21] === 0x68 && out[at - 20] === 0x00 && out[at - 19] === 0x68 && out[at - 18] === 0x60 && out[at - 17] === 0x60)) throw new Error('Gas ohne Verzögerung: Direkt-Zweig fehlt – nichts gebaut.');
    out.set([0xF3, 0xE7, 0x00, 0xBF], at);
  }
  var GAS_SCHAERFE = [
    { name: 'Sanft', band: '10', cmp: 'b1f5a02f', mov: '4ff4a021', sh: 'c908' },
    { name: 'Werk', band: '5', cmp: 'b1f5203f', mov: '4ff42031', sh: '8908' },
    { name: 'Scharf', band: '2,5', cmp: 'b1f5a03f', mov: '4ff4a031', sh: '4908' },
    { name: 'Sehr scharf', band: '1,25', cmp: 'b1f5204f', mov: '4ff42041', sh: '0900' }];
  var GAS_WEG = [
    { name: 'Werk', mov: '4ff08040', lit: 0x40400000 },
    { name: 'Schnell', mov: '4ff08140', lit: 0x40C00000 },
    { name: 'Sehr schnell', mov: '4ff08240', lit: 0x41400000 }];
  function gpEq(u, at, hex) { var b = hexBytes(hex); for (var k = 0; k < b.length; k++) if (u[at + k] !== b[k]) return false; return true; }
  function gasSchaerfeSite(u) {
    var hits = [];
    for (var i = 0; i + 0x28 <= u.length; i += 2) {
      if (u[i] === 0x09 && u[i + 1] === 0x1A && u[i + 2] === 0xB1 && u[i + 3] === 0xF5 && u[i + 6] === 0x08 && u[i + 7] === 0xDD &&
        u[i + 8] === 0x4F && u[i + 9] === 0xF4 && u[i + 12] === 0x08 && u[i + 13] === 0xE0 && gpEq(u, i + 0x22, 'a2fb0131')) hits.push(i);
    }
    if (hits.length !== 1) return null;
    var a = hits[0], idx = -1;
    for (var g = 0; g < GAS_SCHAERFE.length; g++) if (gpEq(u, a + 2, GAS_SCHAERFE[g].cmp) && gpEq(u, a + 8, GAS_SCHAERFE[g].mov) && gpEq(u, a + 0x26, GAS_SCHAERFE[g].sh)) idx = g;
    return idx < 0 ? null : { at: a, idx: idx };
  }
  function gasWegSite(u) {
    var hits = [];
    for (var i = 0x26; i + 16 <= u.length; i += 2) {
      if (gpEq(u, i, '10f4404f01d0216304e04ff0') && u[i + 13] === 0x40 && u[i + 14] === 0x20 && u[i + 15] === 0x63) hits.push(i);
    }
    if (hits.length !== 1) return null;
    var a = hits[0], ld = a - 0x26;
    if (u[ld + 1] !== 0x49) return null;
    var lit = ((ld + 4) & ~3) + u[ld] * 4;
    if (lit + 4 > u.length) return null;
    var val = (u[lit] | u[lit + 1] << 8 | u[lit + 2] << 16 | u[lit + 3] << 24) >>> 0;
    var idx = -1;
    for (var g = 0; g < GAS_WEG.length; g++) if (gpEq(u, a + 10, GAS_WEG[g].mov) && val === GAS_WEG[g].lit) idx = g;
    return idx < 0 ? null : { at: a + 10, lit: lit, idx: idx };
  }
  function gasPlusState(u) { var a = gasSchaerfeSite(u), b = gasWegSite(u); return { schaerfe: a ? a.idx : null, weg: b ? b.idx : null }; }
  function applyGasPlus(out, c) {
    c = c || {}; var parts = [];
    var sI = c.schaerfe == null ? 1 : Math.round(+c.schaerfe), wI = c.weg == null ? 0 : Math.round(+c.weg);
    if (!GAS_SCHAERFE[sI]) throw new Error('Gas-Schärfe: Stufe ' + c.schaerfe + ' gibt es nicht – nichts gebaut.');
    if (!GAS_WEG[wI]) throw new Error('Gas loslassen: Stufe ' + c.weg + ' gibt es nicht – nichts gebaut.');
    if (sI !== 1) {
      var f = gasSchaerfeSite(out);
      if (!f || f.idx !== 1) throw new Error('Gas-Schärfe: Stelle in dieser MCU-Datei nicht gefunden – nichts gebaut.');
      var g = GAS_SCHAERFE[sI];
      out.set(hexBytes(g.cmp), f.at + 2); out.set(hexBytes(g.mov), f.at + 8); out.set(hexBytes(g.sh), f.at + 0x26);
      parts.push('Gas-Schärfe ' + g.name + ' (voll ab ' + g.band + ' km/h)');
    }
    if (wI !== 0) {
      var fw = gasWegSite(out);
      if (!fw || fw.idx !== 0) throw new Error('Gas loslassen: Stelle in dieser MCU-Datei nicht gefunden – nichts gebaut.');
      var gw = GAS_WEG[wI];
      out.set(hexBytes(gw.mov), fw.at);
      out[fw.lit] = gw.lit & 255; out[fw.lit + 1] = (gw.lit >> 8) & 255; out[fw.lit + 2] = (gw.lit >> 16) & 255; out[fw.lit + 3] = (gw.lit >>> 24) & 255;
      parts.push('Gas loslassen ' + gw.name);
    }
    return parts.join(' · ');
  }

  /* ZT3-Werks-MCU 1.5.2: Hydra hebt die Tempo-Abregelung an (Schwellen 47,5/52,5/55 → 70/75/77,5),
     erweitert den Spannungskreis und lässt die Taktsperre unter 0x50000 weg. Jede Stelle wird geprüft. */
  var ZT3_TEMPO = [[0x377E, 'b2f53e1f', 'b2f58c0f'], [0x3786, 'b2f5521f', 'b2f5960f'], [0x37AE, 'b2f55c1f', 'b2f59b0f'],
    [0x649A, '00f18050', '00f14950'], [0x6590, '08da', '00bf']];
  function zt3TempoPatch(out) {
    ZT3_TEMPO.forEach(function (t) {
      var w = hexBytes(t[1]);
      if (!w.every(function (x, i) { return out[t[0] + i] === x; })) throw new Error('ZT3-MCU-Basis: Tempo-Stelle @0x' + t[0].toString(16) + ' nicht Werk – nichts gebaut.');
    });
    ZT3_TEMPO.forEach(function (t) { out.set(hexBytes(t[2]), t[0]); });
  }

  /* ---------- Bau ---------- */
  /* baseBody: entschlüsselte offizielle MCU-Basis (Uint8Array).
     ctx: { model: 'g3'|'f3'|'zt3', base: 'g3'|'g3n'|'zt3'|'f3' }.
     opt: siehe unten. Liefert { enc, body, note, report }. */
  function buildMcu(baseBody, opt, ctx) {
    opt = opt || {}; ctx = ctx || {};
    var model = ctx.model || 'g3', bname = ctx.base || 'g3';
    if (!baseBody || baseBody.length < 0x1000) throw new Error('MCU-Basis fehlt oder ist beschädigt.');
    function tagAt(off, tag) { return bytesAt(baseBody, off, Array.from(tag).map(function (c) { return c.charCodeAt(0); })); }
    if (!tagAt(1024, 'SCOOTER_MCU')) throw new Error('MCU-Basis: Kennung SCOOTER_MCU fehlt – keine MCU-Datei.');
    var out = new Uint8Array(baseBody);
    var note = 'MCU';
    if (bname === 'zt3') { zt3TempoPatch(out); note += ' (ZT3-Basis 1.5.2)'; }
    else if (bname === 'f3') note += ' (F3-Basis)';
    else if (bname === 'g3n') note += ' (G3-Basis 1.6.0)';
    else note += ' (G3-Basis)';

    var F = findMcuFw(out);
    var fwOptional = (bname === 'zt3' || bname === 'f3' || bname === 'g3n');
    if (F) {
      var cap = clamp(opt.cap !== undefined ? opt.cap : 115, 1, 200);
      var engage = clamp(opt.engage !== undefined ? opt.engage : 28, 0, 200);
      var scale = clamp(opt.scale !== undefined ? opt.scale : 2300, 1, 65535);
      out.set(TEA.movwT3(1, engage), F.engage);
      out[F.cap] = cap;
      out.set(TEA.movwT3(1, scale), F.scale);
      if (F.hook != null) out[F.hook + 2] = 171;
      var iqNote = '';
      if (opt.iq != null && Math.round(opt.iq) !== 115) {
        if (F.iq == null) throw new Error('Strombegrenzung: Stelle in dieser MCU-Datei nicht gefunden – nichts gebaut.');
        var iq = clamp(Math.round(opt.iq), 40, 180);
        var a = movImm(0, iq * 32768), b = movImm(0, Math.max(1, Math.round(85 * iq / 115)) * 32768);
        if (!a || !b) throw new Error('Strombegrenzung ' + iq + ' A nicht kodierbar.');
        out.set(a, F.iq); out.set(b, F.iq + 6);
        iqNote = ' · Strom ' + iq + ' A';
      }
      note += ' · FW max ' + cap + ' A · ab ' + engage + ' · Anstieg ' + scale + iqNote;
    } else if (fwOptional) {
      note += ' · ohne Feldschwächung (Werks-MCU hat keine Stellen)';
    } else if (!opt.fwOptional) {
      throw new Error('Feldschwächung: Diese MCU-Datei hat keine Motor-CFW-Stellen – nichts gebaut.');
    }
    if (opt.isense != null && Math.round(opt.isense) !== ISENSE_WERK) {
      var iv = clamp(Math.round(opt.isense), ISENSE_MIN, ISENSE_WERK);
      var iat = findMcuIsense(out);
      if (iat < 0) throw new Error('Leistung: Stelle in dieser MCU-Datei nicht gefunden – nichts gebaut.');
      out.set(TEA.movwT3(0, iv * 2), iat);
      out.set([0xAF, 0xF3, 0x00, 0x80], iat + 4);
      note += ' · Leistung ×' + (ISENSE_WERK / iv).toFixed(2).replace('.', ',') + ' (iSense ' + iv + ')';
    }
    if (opt.hitze === 'spaet') {
      var hat = findHitze(out);
      if (!hat) throw new Error('Hitze-Abregelung: Stellen in dieser MCU-Datei nicht gefunden – nichts gebaut.');
      hat.forEach(function (h, k) { out.set(hexBytes(HITZE[k][1]), h); });
      note += ' · Hitze-Abregelung ab 105 °C (Abschaltung 115 °C wie Werk)';
    }
    if (opt.spannung === 'spaet') {
      var spf = findSpannung(out);
      if (!spf || spf.val !== (0xFFFF0000 | 0)) throw new Error('Spannungs-Kappung: Stelle in dieser MCU-Datei nicht gefunden – nichts gebaut.');
      out.set([0, 0, 0, 0], spf.lit);
      note += ' · Spannungs-Kappung ab 40 V statt 42 V';
    }
    if (opt.motorbremse === 'aus') {
      var mb = findAllBytes(out, Uint8Array.of(0xC4, 0xF8, 0xA0, 0x02, 0x40, 0x42, 0xC4, 0xF8, 0xA4, 0x02));
      if (mb.length !== 1) throw new Error('Motorbremse: Stelle in dieser MCU-Datei nicht eindeutig – nichts gebaut.');
      out.set([0x00, 0x20], mb[0] + 4);
      var mc = findAllBytes(out, Uint8Array.of(0xC4, 0xF8, 0xA0, 0x02, 0x41, 0x42, 0xC4, 0xF8, 0xA4, 0x12));
      if (mc.length !== 1) throw new Error('Motorbremse: Zyklus-Stelle in dieser MCU-Datei nicht eindeutig – nichts gebaut.');
      out.set([0x00, 0x21], mc[0] + 4);
      note += ' · Motorbremse aus (Segeln)';
    }
    if (opt.gas === 'direkt') { applyGasDirekt(out); note += ' · Gas ohne Verzögerung'; }
    if ((opt.schaerfe != null && +opt.schaerfe !== 1) || (opt.weg != null && +opt.weg !== 0)) {
      note += ' · ' + applyGasPlus(out, { schaerfe: opt.schaerfe, weg: opt.weg });
    }
    if (model === 'g3' && opt.luft !== false) { var lt = applyLuft300(out); if (lt) note += ' · ' + lt; }
    var stamped = sealMcuKeySlot(out);
    if (!stamped) note += ' · Schlüsselstelle war belegt';
    if (opt.tireInch != null) {
      var inch = Math.round(Number(opt.tireInch) * 10) / 10;
      if (!(inch >= 0.1 && inch <= 15)) throw new Error('Radgröße: 0,1–15,0″.');
      var t = findTireConstant(out);
      if (!t) throw new Error('Radgröße: In dieser MCU-Basis gibt es keine eindeutige Radkonstante. Nichts gebaut.');
      if (t.match && t.match.m !== model) throw new Error('Radgröße: Die Radkonstante gehört zu ' + t.match.m.toUpperCase() + ' ' + t.match.v + ', gewählt ist ' + model.toUpperCase() + ' – nichts gebaut.');
      var mm = Math.max(2, Math.min(550, inch * (t.value * 1000) / 11));
      putF32(out, t.offset, mm / 1000);
      note += ' · Rad ' + inch.toFixed(1) + '″ = ' + Math.round(mm) + ' mm (Basis ' + Math.round(t.value * 1000) + ' mm)';
    }

    var enc = seal(out);
    var back = TEA.unwrap(enc);
    if (!back.ok || back.body.length !== out.length) throw new Error('Rücklesen fehlgeschlagen – Abbruch.');
    for (var i = 0; i < out.length; i++) if (back.body[i] !== out[i]) throw new Error('Rücklesen weicht ab (Byte ' + i + ') – Abbruch.');

    /* Rücklese-Bericht */
    var report = [['Größe', enc.length + ' B verschlüsselt · Prüfsumme gültig']];
    if (opt.tireInch == null) report.push(['Radkonstante', 'unverändert']);
    else { var tr = findTireConstant(back.body); if (tr) report.push(['Radkonstante @' + tr.offset, Math.round(tr.value * 1000) + ' mm']); }
    var F2 = findMcuFw(back.body);
    if (F2) report.push(['Feldschwächung @' + F2.cap, back.body[F2.cap] + ' A']);
    var gs = gasPlusState(back.body);
    if (gs.schaerfe != null) report.push(['Gas', GAS_SCHAERFE[gs.schaerfe].name + ' · loslassen ' + GAS_WEG[gs.weg != null ? gs.weg : 0].name]);
    if (model === 'g3') {
      var ls = luft300State(back.body);
      report.push(['Luft-Tempo', ls.meld == null ? 'Stelle nicht vorhanden' : (ls.meld ? '16 Bit gesetzt' : 'Werkswert')]);
    }
    if (opt.hitze === 'spaet') report.push(['Hitze', hitzeState(back.body) === 'spaet' ? 'spät (105 °C)' : 'nicht gesetzt']);
    if (opt.spannung === 'spaet') report.push(['Spannung', spannungState(back.body) === 'spaet' ? 'spät (40 V)' : 'nicht gesetzt']);
    return { part: 'mcu', enc: enc, body: out, note: note, report: report, base: bname, model: model };
  }

  function inspect(body) {
    if (!body || body.length < 0x1000) return null;
    var F = findMcuFw(body), t = findTireConstant(body);
    return {
      fw: F, tire: t, hitze: hitzeState(body), spannung: spannungState(body), luft: luft300State(body),
      gas: gasPlusState(body), isense: isenseAt(body), base: bnameOf(body)
    };
  }
  function bnameOf(body) {
    var k = MCU_TIRE_DB.filter(function (e) { return e.s === body.length; })[0];
    return k ? k.m + ' ' + k.v : null;
  }

  global.X3McuFw = {
    build: buildMcu,
    inspect: inspect,
    unwrap: function (enc) { return TEA.unwrap(enc); },
    seal: seal,
    gasNames: { schaerfe: GAS_SCHAERFE.map(function (g) { return g.name; }), weg: GAS_WEG.map(function (g) { return g.name; }), band: GAS_SCHAERFE.map(function (g) { return g.band; }) },
    isenseWork: ISENSE_WERK,
    luftEnc: luftEnc,
    luftKmh: luftKmh,
  };
})(typeof window !== 'undefined' ? window : globalThis);
