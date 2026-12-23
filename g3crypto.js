'use strict';

/* Encryption2 (Ninebot "nbc") — AES-128-CTR mit 4-Byte-MAC und 16-Bit-Zähler.
 * Portiert nach der offenen Protokolldokumentation (nootnooot, EU-RL 2009/24/EG Art. 6)
 * und dem öffentlichen G3-Client. Reine eigene Implementierung, keine Fremdbibliothek.
 */
(function (global) {

  /* ---------------- SHA-1 ---------------- */

  function sha1(bytes) {
    const ml = bytes.length * 8;
    const withPad = new Uint8Array((((bytes.length + 8) >> 6) + 1) * 64);
    withPad.set(bytes);
    withPad[bytes.length] = 0x80;
    const dv = new DataView(withPad.buffer);
    dv.setUint32(withPad.length - 4, ml >>> 0, false);
    dv.setUint32(withPad.length - 8, Math.floor(ml / 4294967296), false);

    let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
    const w = new Uint32Array(80);

    for (let off = 0; off < withPad.length; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
      for (let i = 16; i < 80; i++) {
        const n = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
        w[i] = (n << 1) | (n >>> 31);
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4;
      for (let i = 0; i < 80; i++) {
        let f, k;
        if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
        else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
        else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
        else { f = b ^ c ^ d; k = 0xca62c1d6; }
        const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) >>> 0;
        e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
    }

    const out = new Uint8Array(20);
    const odv = new DataView(out.buffer);
    [h0, h1, h2, h3, h4].forEach((h, i) => odv.setUint32(i * 4, h, false));
    return out;
  }

  /* ---------------- AES-128 (ein Block) ---------------- */

  const SBOX = new Uint8Array(256);
  (function buildSbox() {
    const exp = new Uint8Array(512), log = new Uint8Array(256);
    let x = 1;
    for (let i = 0; i < 255; i++) {
      exp[i] = x;
      log[x] = i;
      x ^= (x << 1);
      if (x & 0x100) x ^= 0x11b;
      x &= 0xff;
    }
    for (let i = 0; i < 256; i++) {
      const inv = i === 0 ? 0 : exp[(255 - log[i]) % 255];
      let s = inv, r = inv;
      for (let k = 0; k < 4; k++) {
        r = ((r << 1) | (r >> 7)) & 0xff;
        s ^= r;
      }
      SBOX[i] = s ^ 0x63;
    }
  })();

  const RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

  function expandKey(key) {
    const w = new Uint8Array(176);
    w.set(key.subarray(0, 16));
    for (let i = 4; i < 44; i++) {
      const prev = (i - 1) * 4;
      let t0 = w[prev], t1 = w[prev + 1], t2 = w[prev + 2], t3 = w[prev + 3];
      if (i % 4 === 0) {
        const tmp = t0;
        t0 = SBOX[t1] ^ RCON[i / 4 - 1];
        t1 = SBOX[t2]; t2 = SBOX[t3]; t3 = SBOX[tmp];
      }
      const base = (i - 4) * 4;
      w[i * 4] = w[base] ^ t0;
      w[i * 4 + 1] = w[base + 1] ^ t1;
      w[i * 4 + 2] = w[base + 2] ^ t2;
      w[i * 4 + 3] = w[base + 3] ^ t3;
    }
    return w;
  }

  function xtime(b) { return ((b << 1) ^ ((b & 0x80) ? 0x1b : 0)) & 0xff; }

  function aesBlock(key, block) {
    const w = expandKey(key);
    const s = new Uint8Array(block);

    for (let i = 0; i < 16; i++) s[i] ^= w[i];

    for (let round = 1; round <= 10; round++) {
      for (let i = 0; i < 16; i++) s[i] = SBOX[s[i]];

      // ShiftRows (spaltenweise Ablage: s[col*4 + row])
      for (let row = 1; row < 4; row++) {
        const c0 = s[row], c1 = s[4 + row], c2 = s[8 + row], c3 = s[12 + row];
        s[row] = [c0, c1, c2, c3][row % 4];
        s[4 + row] = [c0, c1, c2, c3][(1 + row) % 4];
        s[8 + row] = [c0, c1, c2, c3][(2 + row) % 4];
        s[12 + row] = [c0, c1, c2, c3][(3 + row) % 4];
      }

      if (round !== 10) {
        for (let c = 0; c < 4; c++) {
          const i = c * 4;
          const a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
          s[i] = xtime(a0) ^ (xtime(a1) ^ a1) ^ a2 ^ a3;
          s[i + 1] = a0 ^ xtime(a1) ^ (xtime(a2) ^ a2) ^ a3;
          s[i + 2] = a0 ^ a1 ^ xtime(a2) ^ (xtime(a3) ^ a3);
          s[i + 3] = (xtime(a0) ^ a0) ^ a1 ^ a2 ^ xtime(a3);
        }
      }

      for (let i = 0; i < 16; i++) s[i] ^= w[round * 16 + i];
    }
    return s;
  }

  /* ---------------- Hilfen ---------------- */

  const JO = new Uint8Array([151, 207, 184, 2, 132, 65, 67, 222, 86, 0, 43, 59, 52, 120, 10, 93]);

  function pad16(str) {
    const raw = new TextEncoder().encode(str || '');
    const out = new Uint8Array(16);
    out.set(raw.subarray(0, 16));
    return out;
  }

  function deriveKey(a, b) {
    const buf = new Uint8Array(32);
    buf.set(a.subarray(0, 16), 0);
    buf.set(b ? b.subarray(0, 16) : new Uint8Array(16), 16);
    return sha1(buf).subarray(0, 16);
  }

  function u32be(n) {
    return new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
  }

  function xorInto(a, b, len) {
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) out[i] = a[i] ^ b[i];
    return out;
  }

  function toHex(b) {
    return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ').toUpperCase();
  }

  /* ---------------- nbc: der Verschlüsselungs-Kontext ---------------- */

  class Nbc {
    constructor(name) {
      this.nameData = pad16(name);
      this.bleData = new Uint8Array(16);
      this.appData = new Uint8Array(16);
      this.key = deriveKey(this.nameData, JO);
      this.msgIt = 0;
      this.peerAddr = 0;
      this.initialKeyTail = new Uint8Array(14);
      this.initialKeyReceived = false;
      this.recalcReceived = false;
      this.pairedReceived = false;
    }

    setAppData(data) { this.appData = Uint8Array.from(data); }

    cryptoFirst(data) {
      const ks = aesBlock(this.key, JO);
      const out = new Uint8Array(data.length);
      for (let i = 0; i < data.length; i++) out[i] = data[i] ^ ks[i % 16];
      return out;
    }

    cryptoNext(data, counter) {
      const out = new Uint8Array(data.length);
      let blockIdx = 0;
      for (let off = 0; off < data.length; off += 16) {
        blockIdx += 1;
        const nonce = new Uint8Array(16);
        nonce[0] = 1;
        nonce.set(u32be(counter), 1);
        nonce.set(this.bleData.subarray(0, 8), 5);
        nonce[15] = blockIdx & 0xff;
        const ks = aesBlock(this.key, nonce);
        const chunk = Math.min(16, data.length - off);
        for (let i = 0; i < chunk; i++) out[off + i] = data[off + i] ^ ks[i];
      }
      return out;
    }

    computeMac(packet, counter) {
      const n = packet.length - 3;
      const b0 = new Uint8Array(16);
      b0[0] = 89;
      b0.set(u32be(counter), 1);
      b0.set(this.bleData.subarray(0, 8), 5);
      b0[15] = n & 0xff;

      let x = aesBlock(this.key, b0);

      const aad = new Uint8Array(16);
      aad.set(packet.subarray(0, 3), 0);
      x = aesBlock(this.key, xorInto(x, aad, 16));

      for (let off = 0; off < n; off += 16) {
        const chunk = Math.min(16, n - off);
        const a = new Uint8Array(16);
        a.set(packet.subarray(3 + off, 3 + off + chunk), 0);
        x = aesBlock(this.key, xorInto(x, a, 16));
      }

      const a0 = new Uint8Array(16);
      a0[0] = 1;
      a0.set(u32be(counter), 1);
      a0.set(this.bleData.subarray(0, 8), 5);
      const ks = aesBlock(this.key, a0);

      const tag = new Uint8Array(4);
      for (let i = 0; i < 4; i++) tag[i] = ks[i] ^ x[i];
      return tag;
    }

    encrypt(packet) {
      if (packet[0] !== 0x5a || packet[1] !== 0xa5) throw new Error('Frame muss mit 5A A5 beginnen');
      const header = packet.subarray(0, 3);
      const body = packet.subarray(3);

      if (this.msgIt === 0) {
        let sum = 0;
        for (const b of body) sum = (sum + b) & 0xffff;
        sum = (sum ^ 0xffff) & 0xffff;
        const enc = this.cryptoFirst(body);
        const out = new Uint8Array(3 + enc.length + 6);
        out.set(header, 0);
        out.set(enc, 3);
        out[3 + enc.length + 2] = sum & 0xff;
        out[3 + enc.length + 3] = (sum >> 8) & 0xff;
        return out;
      }

      this.msgIt += 1;
      const mac = this.computeMac(packet, this.msgIt);
      const enc = this.cryptoNext(body, this.msgIt);
      const out = new Uint8Array(3 + enc.length + 6);
      out.set(header, 0);
      out.set(enc, 3);
      out.set(mac, 3 + enc.length);
      out[3 + enc.length + 4] = (this.msgIt >> 8) & 0xff;
      out[3 + enc.length + 5] = this.msgIt & 0xff;

      if (packet.length >= 23 && packet[2] === 16 && packet[3] === 62 && packet[5] === 92 && packet[6] === 0) {
        this.appData = packet.slice(7, 23);
      }
      return out;
    }

    decrypt(raw) {
      if (raw.length < 9 || raw[0] !== 0x5a || raw[1] !== 0xa5) return null;

      let t = this.msgIt;
      const n = ((raw[raw.length - 2] << 8) | raw[raw.length - 1]) & 0xffff;
      if ((t & 0x8000) && !(raw[raw.length - 2] >> 7)) t += 0x10000;
      const counter = ((t & 0xffff0000) | n) >>> 0;

      const len = raw.length - 9;
      const encPayload = raw.subarray(3, 3 + len);
      const out = new Uint8Array(3 + len);
      out.set(raw.subarray(0, 3), 0);

      if (counter === 0) {
        const dec = this.cryptoFirst(encPayload);
        out.set(dec, 3);
        if (out.length >= 23 && out[2] >= 22 && out[4] === 62 && out[5] === 91 && out[6] === 1) {
          this.bleData = out.slice(7, 23);
          this.peerAddr = out[3];
          if (out.length >= 37) this.initialKeyTail = out.slice(23, 37);
          this.key = this.appData.some((b) => b !== 0)
            ? deriveKey(this.appData, this.bleData)
            : deriveKey(this.nameData, this.bleData);
          this.initialKeyReceived = true;
        }
        return out;
      }

      const dec = this.cryptoNext(encPayload, counter);
      out.set(dec, 3);

      if (out.length >= 23 && out[2] === 16 && out[3] === 62 && out[5] === 92 && out[6] === 0) {
        this.appData = out.slice(7, 23);
      }
      if (out.length >= 7 && out[2] === 0 && out[4] === 62 && out[5] === 92 && out[6] === 1) {
        this.key = deriveKey(this.appData, this.bleData);
        this.recalcReceived = true;
      }
      if (out.length >= 7 && out[2] === 0 && out[4] === 62 && out[5] === 93 && out[6] === 1) {
        this.pairedReceived = true;
      }
      this.msgIt = counter;
      return out;
    }
  }

  global.G3Crypto = { sha1, aesBlock, deriveKey, pad16, Nbc, JO, toHex };
})(typeof window !== 'undefined' ? window : globalThis);
