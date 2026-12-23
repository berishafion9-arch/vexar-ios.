'use strict';

/* VEXAR — Bluetooth-Schicht (Web Bluetooth).
 *  - Max G3: NUS-Dienst, Encryption2-Sitzung, Ziel VCU 0x16
 *  - Klassisch (ZT3 Pro / F3 Pro / E3 / unbekannt): NUS, Rahmen 5A A5, Klartext
 * Die Schicht kennt kein DOM. Die App bekommt Ereignisse über configure().
 */
window.X3BT = (function () {
  const UUID = {
    nus: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
    nusNotify: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
    nbCustom: '6e400001-0000-0000-006e-696e626f74'.replace('6e696e626f74', '6e696e65626f74'),
    nbCustomNotify: '6e400004-0000-0000-006e-696e65626f74',
  };
  const SRC_APP = 0x3e;

  const st = {
    device: null,
    server: null,
    write: null,
    notify: null,
    service: null,
    session: null,
    plain: [],
    pending: new Map(),
    protocol: null,
    modelId: null,
    autoModel: false,
    connected: false,
    demo: false,
    busy: false,
    polling: false,
    flashing: false,
    serial: null,
    fw: { mcu: null, vcu: null, ble: null, bms: null },
    fwRaw: { mcu: null, vcu: null, ble: null, bms: null },
    values: {},
    deviceName: '',
    rtt: null,
    rttAvg: null,
    errors: 0,
    frames: 0,
    lastRx: 0,
    raw: null,
    pairState: 'idle',
    services: [],
    readOnly: true,
    iapWaiter: null,
    rawWaiter: null,
    frameWaiter: null,
  };

  let cbs = { onLog: function () {}, onChange: function () {}, onPair: function () {} };

  function cfg(c) {
    if (c.onLog) cbs.onLog = c.onLog;
    if (c.onChange) cbs.onChange = c.onChange;
    if (c.onPair) cbs.onPair = c.onPair;
  }

  function emit() {
    try { cbs.onChange(); } catch (e) { /* Anzeige darf nichts blockieren */ }
  }

  function sleep(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  function toHex(b) {
    return Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join(' ').toUpperCase();
  }

  function model() {
    return st.modelId && window.X3Models ? window.X3Models[st.modelId] || null : null;
  }

  function log(kind, text) {
    cbs.onLog(kind, text);
  }

  /* ---------------- Demo-Roller ----------------
     Simuliert einen verbundenen Max G3. Die Werte sind erfunden und in der App
     sichtbar als Demo markiert. Es entsteht keine Bluetooth-Verbindung.
     Schreiben ändert nur den Demo-Speicher. Flashen und Entsperren bleiben gesperrt. */
  var demo = null;

  function demoKey(dst, reg) {
    return (dst == null ? 0x16 : dst) + ':' + reg;
  }

  function demoBlocked() {
    var e = new Error('Demo-Modus: Das geht nur mit einem echten Roller.');
    e.code = 'DEMO';
    return e;
  }

  function demoRead(dst, reg, len) {
    var arr = demo && demo.regs[demoKey(dst, reg)];
    var n = len || (arr ? arr.length : 2);
    var out = [];
    for (var i = 0; i < n; i++) out.push(arr && arr[i] != null ? arr[i] : 0);
    return out;
  }

  function demoPut(dst, reg, bytes) {
    if (demo) demo.regs[demoKey(dst, reg)] = bytes.slice();
  }

  /* Versions-Text wie 1.6.6 in zwei Register-Bytes (0x66, 0x01). */
  function demoVerBytes(v) {
    var digits = String(v || '').replace(/[^0-9]/g, '');
    if (!digits) return null;
    var n = parseInt(digits, 16);
    if (!isFinite(n)) return null;
    return [n & 255, (n >> 8) & 255];
  }

  function demoPoll() {
    if (!st.demo || !demo) return;
    var now = Date.now();
    var dt = Math.min(3, Math.max(0, (now - demo.last) / 1000));
    demo.last = now;
    var t = ((now - demo.t0) / 1000) % 24;
    var speed;
    if (t < 3) speed = 22 * (t / 3);
    else if (t < 12) speed = 22 + 1.5 * Math.sin(t * 1.7);
    else if (t < 15) speed = 22 * (1 - (t - 12) / 3);
    else speed = 0;
    speed = Math.max(0, Math.round(speed * 10) / 10);
    var km = speed * dt / 3600;
    demo.odo += km;
    demo.range = Math.max(0, demo.range - km);
    demo.batt = Math.max(5, demo.batt - km * 0.45);
    demo.temp = 31 + speed * 0.18 + Math.sin(now / 9000) * 0.4;
    st.values.speed = speed;
    st.values.batt = Math.round(demo.batt);
    st.values.range = Math.round(demo.range * 100) / 100;
    st.values.temp = Math.round(demo.temp * 10) / 10;
    st.values.odo = Math.round(demo.odo * 10) / 10;
    st.values.modeRaw = 5;
    st.values.modeKey = 'mode.drive';
    st.values.errRaw = 0;
    st.values.err = 'ok';
    st.frames += 7;
    st.lastRx = now;
    emit();
  }

  function startDemo() {
    if (st.connected || st.busy) return false;
    demo = { t0: Date.now(), last: Date.now(), odo: 1248.6, range: 38.5, batt: 78, temp: 31, regs: {} };
    var sn = '1CGDEMO0000001';
    demoPut(0x16, 0x10, Array.prototype.map.call(sn, function (c) { return c.charCodeAt(0); }));
    demoPut(0x16, 0x18, [0x60, 0x01]); /* MCU 1.6.0 */
    demoPut(0x16, 0x17, [0x66, 0x01]); /* VCU 1.6.6 */
    /* Startwerte für Tune, gleiche Spannen wie in der Oberfläche. */
    demoPut(0x16, 0x47, [16, 25]);  /* Eco 16, Drive 25 */
    demoPut(0x16, 0x48, [0, 25]);   /* Sport 25 */
    demoPut(0x16, 0x42, [0, 0]);    /* Anfahren 0 */
    demoPut(0x16, 0x70, [0, 0]);    /* KERS aus */
    demoPut(0x16, 0x5f, [60, 0]);   /* Reichweite 60 km */
    demoPut(0x16, 0x1d, [0x01, 0x00]); /* Flag A: TCS */
    demoPut(0x16, 0x1e, [0x00, 0x00]);
    demoPut(0x16, 0x1f, [0x00, 0x00]);
    demoPut(0x16, 0x49, [5, 0]);    /* Ausschalten 5 min */
    demoPut(0x16, 0x76, [60, 0]);   /* Lautstärke 60 % */
    demoPut(0x07, 0x82, [100, 0]);  /* Ladegrenze 100 % */
    demoPut(0x16, 0xE4, [0x63, 0x66, 0x77, 0x2e, 0x73, 0x68]); /* Gate "cfw.sh" */
    demoPut(0x16, 0xDA, [0x44, 0x45, 0x4D, 0x4F, 0x55, 0x49, 0x44, 0x30, 0x30, 0x30, 0x30, 0x31]); /* UID "DEMOUID00001" */
    st.demo = true;
    st.device = null;
    st.deviceName = 'Demo Max G3';
    st.autoModel = false;
    st.modelId = 'g3';
    st.protocol = 'g3';
    st.session = { demo: true };
    st.pairState = 'paired';
    st.service = 'Demo';
    st.connected = true;
    st.busy = false;
    st.flashing = false;
    st.polling = false;
    st.serial = sn;
    st.fw = { mcu: '1.6.0', vcu: '1.6.6', ble: null, bms: null };
    st.fwRaw = { mcu: 0x0160, vcu: 0x0166, ble: null, bms: null };
    st.values = {};
    st.raw = null;
    st.rtt = 24;
    st.rttAvg = 24;
    st.errors = 0;
    st.frames = 0;
    st.lastRx = Date.now();
    st.services = [];
    log('sys', 'Demo-Roller gestartet: Max G3 simuliert, keine Bluetooth-Verbindung.');
    emit();
    demoPoll();
    return true;
  }

  function demoStop() {
    demo = null;
    st.demo = false;
    st.connected = false;
    st.busy = false;
    st.polling = false;
    st.flashing = false;
    st.session = null;
    st.pairState = 'idle';
    st.write = null;
    st.notify = null;
    st.server = null;
    st.device = null;
    st.deviceName = '';
    st.service = null;
    st.values = {};
    st.fw = { mcu: null, vcu: null, ble: null, bms: null };
    st.fwRaw = { mcu: null, vcu: null, ble: null, bms: null };
    st.serial = null;
    st.raw = null;
    st.rtt = null;
    st.rttAvg = null;
    st.errors = 0;
    st.frames = 0;
    st.lastRx = 0;
    log('sys', 'Demo-Roller beendet.');
    emit();
  }

  /* ---------------- Rahmen (Klartext) ---------------- */

  function checksum(bytes) {
    let sum = 0;
    for (let i = 0; i < bytes.length; i++) sum += bytes[i];
    const ck = (sum ^ 0xffff) & 0xffff;
    return [ck & 0xff, (ck >> 8) & 0xff];
  }

  function frameNinebot(cmd, arg, payload, dst) {
    const body = [SRC_APP, dst == null ? 0x20 : dst, cmd, arg].concat(payload);
    return new Uint8Array([0x5a, 0xa5, payload.length].concat(body, checksum([payload.length].concat(body))));
  }

  /* Klassische X3-Modelle (ZT3 Pro, F3 Pro) sprechen den VCU direkt unter 0x16 an.
     E3 und unbekannte Modelle behalten das alte Ziel 0x20. */
  function classicDst() {
    const m = model();
    return m && m.x3 ? 0x16 : 0x20;
  }

  function abortClassic(reason) {
    const w = st.iapWaiter;
    if (w) {
      st.iapWaiter = null;
      clearTimeout(w.timer);
      const e = new Error(reason || 'Verbindung getrennt');
      e.code = 'IAP_DISCONNECTED';
      w.reject(e);
    }
    const r = st.rawWaiter;
    if (r) {
      st.rawWaiter = null;
      clearTimeout(r.timer);
      const er = new Error(reason || 'Verbindung getrennt');
      er.code = 'NO_DEVICE';
      r.reject(er);
    }
    const f = st.frameWaiter;
    if (f) {
      st.frameWaiter = null;
      clearTimeout(f.timer);
      const ef = new Error(reason || 'Verbindung getrennt');
      ef.code = 'NO_DEVICE';
      f.reject(ef);
    }
  }

  /* Freier Rahmen im Klartext (z. B. MCU-ROP 0xAD an 0x02). Antwort wird über
     Quelle und erwartete Befehle zugeordnet; Daten bleiben roh. */
  function classicFrameRequest(dst, cmd, arg, data, expected, timeout) {
    return new Promise(function (resolve, reject) {
      if (!st.write) {
        const e = new Error('Nicht verbunden');
        e.code = 'NO_DEVICE';
        reject(e);
        return;
      }
      if (st.frameWaiter) {
        const busy = new Error('Rahmen-Anfrage läuft bereits');
        busy.code = 'NO_ANSWER';
        reject(busy);
        return;
      }
      const timer = setTimeout(function () {
        if (st.frameWaiter && st.frameWaiter.timer === timer) {
          st.frameWaiter = null;
          st.errors++;
          emit();
          const e = new Error('keine Antwort auf Befehl 0x' + cmd.toString(16).toUpperCase());
          e.code = 'NO_ANSWER';
          reject(e);
        }
      }, timeout || 2500);
      st.frameWaiter = { dst: dst, cmds: expected || null, resolve: resolve, reject: reject, timer: timer };
      log('tx', 'Rahmen 0x' + cmd.toString(16).toUpperCase() + ' an 0x' + dst.toString(16).toUpperCase() + ' · ' + (data ? data.length : 0) + ' Byte');
      writeRaw(frameNinebot(cmd, arg, Array.prototype.slice.call(data || []), dst), true).catch(function (err) {
        if (st.frameWaiter && st.frameWaiter.timer === timer) {
          clearTimeout(timer);
          st.frameWaiter = null;
          reject(err);
        }
      });
    });
  }

  /* IAP-Rahmen im Klartext (ZT3 Pro / F3 Pro): Antwort ist ACK 0x0B mit Status in ARG. */
  function classicIapRequest(dst, cmd, arg, data, expected, timeout) {
    return new Promise(function (resolve, reject) {
      if (!st.write) {
        const e = new Error('Nicht verbunden');
        e.code = 'NO_DEVICE';
        reject(e);
        return;
      }
      if (st.iapWaiter) {
        const busy = new Error('IAP läuft bereits');
        busy.code = 'IAP_BUSY';
        reject(busy);
        return;
      }
      const timer = setTimeout(function () {
        if (st.iapWaiter && st.iapWaiter.timer === timer) {
          st.iapWaiter = null;
          st.errors++;
          emit();
          const e = new Error('keine IAP-Antwort auf 0x' + cmd.toString(16).toUpperCase());
          e.code = 'IAP_TIMEOUT';
          e.step = cmd;
          reject(e);
        }
      }, timeout);
      st.iapWaiter = { src: dst, cmds: expected || [0x0b], resolve: resolve, reject: reject, timer: timer };
      log('tx', 'IAP 0x' + cmd.toString(16).toUpperCase().padStart(2, '0') + ' · arg ' + arg + ' · ' + data.length + ' Byte');
      writeRaw(frameNinebot(cmd, arg, Array.prototype.slice.call(data || []), dst), true).catch(function (err) {
        if (st.iapWaiter && st.iapWaiter.timer === timer) {
          clearTimeout(timer);
          st.iapWaiter = null;
          reject(err);
        }
      });
    });
  }

  function classicSendNoReply(dst, cmd, arg, data) {
    return writeRaw(frameNinebot(cmd, arg, Array.prototype.slice.call(data || []), dst), true);
  }

  function detectModel(name) {
    const n = (name || '').toUpperCase();
    if (!window.X3Models) return null;
    const models = window.X3Models;
    for (const id in models) {
      const m = models[id];
      if (m.match && m.match.test(n)) return id;
    }
    /* Name enthält oft den Roller-Namen vor der Seriennummer (z. B. "Ninebot 1K1..."). */
    const tokens = n.split(/[^A-Z0-9]+/);
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].length < 4) continue;
      for (const id in models) {
        const m = models[id];
        if (m.match && m.match.test(tokens[i])) return id;
      }
    }
    return null;
  }

  async function pickTransport(server) {
    const known = [UUID.nus, UUID.nbCustom];
    const services = await server.getPrimaryServices();
    const ordered = services.slice().sort(function (a, b) {
      const ia = known.indexOf(a.uuid), ib = known.indexOf(b.uuid);
      return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib);
    });
    let fallback = null;
    for (const svc of ordered) {
      let chars = [];
      try { chars = await svc.getCharacteristics(); } catch (e) { continue; }
      const write = chars.find(function (c) { return c.properties.write || c.properties.writeWithoutResponse; });
      let notify = chars.find(function (c) { return c.properties.notify || c.properties.indicate; });
      if (svc.uuid === UUID.nus) notify = chars.find(function (c) { return c.uuid === UUID.nusNotify; }) || notify;
      if (svc.uuid === UUID.nbCustom) notify = chars.find(function (c) { return c.uuid === UUID.nbCustomNotify; }) || notify;
      if (write && notify) {
        const pair = { write: write, notify: notify, uuid: svc.uuid };
        if (svc.uuid === UUID.nus) return pair;
        if (!fallback) fallback = pair;
      }
    }
    return fallback;
  }

  async function writeRaw(frame, chunked) {
    const ch = st.write;
    if (!ch) return;
    if (chunked) {
      const max = Math.max(20, Math.min(ch.maxWriteWithoutResponse || 20, 180));
      for (let i = 0; i < frame.length; i += max) {
        const part = frame.slice(i, i + max);
        if (ch.properties.writeWithoutResponse && ch.writeValueWithoutResponse) await ch.writeValueWithoutResponse(part);
        else await ch.writeValue(part);
        if (i + max < frame.length) await sleep(15);
      }
      return;
    }
    if (ch.writeValueWithResponse) await ch.writeValueWithResponse(frame);
    else await ch.writeValue(frame);
  }

  /* ---------------- G3: verschlüsselte Sitzung ---------------- */

  class G3Session {
    constructor(name, writeChar) {
      this.nbc = new window.G3Crypto.Nbc(name);
      this.writeChar = writeChar;
      this.buf = [];
      this.pending = new Map();
      this.iapWaiter = null;
      this.frameWaiter = null;
    }

    feed(bytes) {
      for (let i = 0; i < bytes.length; i++) this.buf.push(bytes[i]);
      while (this.buf.length >= 3) {
        let start = -1;
        for (let i = 0; i < this.buf.length - 1; i++) {
          if (this.buf[i] === 0x5a && this.buf[i + 1] === 0xa5) { start = i; break; }
        }
        if (start < 0) { this.buf = this.buf.slice(-1); return; }
        if (start > 0) this.buf.splice(0, start);
        if (this.buf.length < 3) return;
        const total = 3 + this.buf[2] + 10;
        if (this.buf.length < total) return;
        const raw = new Uint8Array(this.buf.splice(0, total));
        this.handleWire(raw);
      }
    }

    handleWire(raw) {
      let inner;
      try { inner = this.nbc.decrypt(raw); } catch (err) {
        st.errors++;
        log('err', 'Entschlüsseln fehlgeschlagen: ' + err.message);
        emit();
        return;
      }
      if (!inner || inner.length < 7) return;

      st.frames++;
      st.lastRx = Date.now();
      const len = inner[2];
      const src = inner[3], cmd = inner[5], arg = inner[6];
      const data = inner.slice(7, 7 + len);

      if (cmd === 0x5b || cmd === 0x5c || cmd === 0x5d) {
        log('rx', 'Handshake 0x' + cmd.toString(16).toUpperCase() + ' · ' + data.length + ' Byte');
        return;
      }
      log('rx', 'src 0x' + src.toString(16) + ' · cmd 0x' + cmd.toString(16) + ' · reg 0x' + arg.toString(16) + ' · ' + toHex(data));

      if (this.iapWaiter && src === this.iapWaiter.src && this.iapWaiter.cmds.indexOf(cmd) >= 0) {
        const w = this.iapWaiter;
        this.iapWaiter = null;
        clearTimeout(w.timer);
        log('sys', 'IAP-Antwort 0x' + cmd.toString(16).toUpperCase() + ' · Status ' + arg);
        w.resolve({ cmd: cmd, arg: arg, data: data });
        return;
      }

      if (this.frameWaiter && src === this.frameWaiter.dst && (!this.frameWaiter.cmds || this.frameWaiter.cmds.indexOf(cmd) >= 0)) {
        const fw = this.frameWaiter;
        this.frameWaiter = null;
        clearTimeout(fw.timer);
        log('sys', 'Rahmen-Antwort 0x' + cmd.toString(16).toUpperCase() + ' · arg ' + arg + ' · ' + data.length + ' Byte');
        fw.resolve({ cmd: cmd, arg: arg, data: data });
        return;
      }

      const p = this.pending.get(arg);
      if (p) {
        clearTimeout(p.timer);
        this.pending.delete(arg);
        recordRtt(p.t0);
        p.resolve(data);
      }
    }

    async send(dst, cmd, arg, data) {
      data = data || [];
      const inner = new Uint8Array([0x5a, 0xa5, data.length, SRC_APP, dst, cmd, arg].concat(data));
      const frame = this.nbc.encrypt(inner);
      log('tx', toHex(inner) + '   → verschlüsselt: ' + toHex(frame));
      await writeRaw(frame, false);
    }

    /* IAP-Rahmen werden nicht im Klartext protokolliert (128-Byte-Seiten). */
    async sendIap(dst, cmd, arg, data) {
      data = data || [];
      const inner = new Uint8Array([0x5a, 0xa5, data.length, SRC_APP, dst, cmd, arg].concat(Array.prototype.slice.call(data)));
      const frame = this.nbc.encrypt(inner);
      log('tx', 'IAP 0x' + cmd.toString(16).toUpperCase().padStart(2, '0') + ' · arg ' + arg + ' · ' + data.length + ' Byte');
      await writeRaw(frame, false);
    }

    iapRequest(dst, cmd, arg, data, expected, timeout) {
      const self = this;
      return new Promise(function (resolve, reject) {
        if (self.iapWaiter) {
          const busy = new Error('IAP läuft bereits');
          busy.code = 'IAP_BUSY';
          reject(busy);
          return;
        }
        const timer = setTimeout(function () {
          if (self.iapWaiter && self.iapWaiter.timer === timer) {
            self.iapWaiter = null;
            st.errors++;
            emit();
            const e = new Error('keine IAP-Antwort auf 0x' + cmd.toString(16).toUpperCase());
            e.code = 'IAP_TIMEOUT';
            e.step = cmd;
            reject(e);
          }
        }, timeout);
        self.iapWaiter = { src: dst, cmds: expected || [cmd, 0x0b], resolve: resolve, reject: reject, timer: timer };
        self.sendIap(dst, cmd, arg, data).catch(function (err) {
          if (self.iapWaiter && self.iapWaiter.timer === timer) {
            clearTimeout(timer);
            self.iapWaiter = null;
            reject(err);
          }
        });
      });
    }

    abortIap(reason) {
      const w = this.iapWaiter;
      if (!w) return;
      this.iapWaiter = null;
      clearTimeout(w.timer);
      const e = new Error(reason || 'Verbindung getrennt');
      e.code = 'IAP_DISCONNECTED';
      w.reject(e);
    }

    abortFrame(reason) {
      const f = this.frameWaiter;
      if (!f) return;
      this.frameWaiter = null;
      clearTimeout(f.timer);
      const e = new Error(reason || 'Verbindung getrennt');
      e.code = 'NO_DEVICE';
      f.reject(e);
    }

    /* Freier Rahmen (z. B. VCU-ROP 0xFC an 0x16, MCU-ROP 0xAD an 0x02).
       Antwort wird über Quelle und erwartete Befehle zugeordnet. */
    frameRequest(dst, cmd, arg, data, expected, timeout) {
      const self = this;
      return new Promise(function (resolve, reject) {
        if (self.frameWaiter) {
          const busy = new Error('Rahmen-Anfrage läuft bereits');
          busy.code = 'NO_ANSWER';
          reject(busy);
          return;
        }
        const timer = setTimeout(function () {
          if (self.frameWaiter && self.frameWaiter.timer === timer) {
            self.frameWaiter = null;
            st.errors++;
            emit();
            const e = new Error('keine Antwort auf Befehl 0x' + cmd.toString(16).toUpperCase());
            e.code = 'NO_ANSWER';
            reject(e);
          }
        }, timeout || 2500);
        self.frameWaiter = { dst: dst, cmds: expected || null, resolve: resolve, reject: reject, timer: timer };
        self.send(dst, cmd, arg, Array.prototype.slice.call(data || [])).catch(function (err) {
          if (self.frameWaiter && self.frameWaiter.timer === timer) {
            clearTimeout(timer);
            self.frameWaiter = null;
            reject(err);
          }
        });
      });
    }

    request(dst, cmd, arg, data, expected, timeout) {
      const self = this;
      return new Promise(function (resolve, reject) {
        const timer = setTimeout(function () {
          self.pending.delete(arg);
          st.errors++;
          emit();
          const e = new Error('keine Antwort auf Register 0x' + arg.toString(16).toUpperCase());
          e.code = 'NO_ANSWER';
          reject(e);
        }, timeout);
        self.pending.set(arg, { resolve: resolve, timer: timer, t0: Date.now() });
        self.send(dst, cmd, arg, data).catch(function (err) {
          clearTimeout(timer);
          self.pending.delete(arg);
          reject(err);
        });
      });
    }

    /* Lesen nach N-SAK-Referenz: cmd 1, ARG = Register, Daten = Länge (2 Byte LE). */
    async read(dst, reg, len, timeout) {
      const data = await this.request(dst, 0x01, reg, [len & 0xff, (len >> 8) & 0xff], null, timeout || 1200);
      if (data.length !== len) log('err', 'Länge für 0x' + reg.toString(16).toUpperCase() + ' ist ' + data.length + ', erwartet ' + len);
      return data;
    }

    /* Schreiben nach Hydra-/G3-Protokoll: Ziel (z. B. VCU 0x16 oder BMS 0x07), cmd 0x02, Register, Bytes.
       Antwortet der Roller mit einem Fehlercode (2 Byte ungleich 0), gilt der Schreibvorgang als abgelehnt. */
    async writeAt(dst, reg, bytes, timeout) {
      try {
        const data = await this.request(dst, 0x02, reg, bytes, null, timeout || 2000);
        if (data && data.length >= 2 && (data[0] | (data[1] << 8)) !== 0) {
          log('err', 'Schreiben 0x' + reg.toString(16).toUpperCase() + ' abgelehnt: Code ' + (data[0] | (data[1] << 8)));
          emit();
          return false;
        }
        log('sys', '0x' + reg.toString(16).toUpperCase() + ' bestätigt: ' + toHex(data || []));
        return true;
      } catch (err) {
        log('err', 'Schreiben 0x' + reg.toString(16).toUpperCase() + ' ohne Antwort');
        emit();
        return false;
      }
    }

    async write(reg, bytes, timeout) {
      return this.writeAt(0x16, reg, bytes, timeout);
    }

    async pair(name) {
      const self = this;
      const dst = /^1CG/.test(name) ? 0x04 : 0x21;

      for (let i = 0; i < 4 && !self.nbc.initialKeyReceived; i++) {
        await self.send(dst, 0x5b, 0x00, []);
        const until = Date.now() + 1500;
        while (Date.now() < until && !self.nbc.initialKeyReceived) await sleep(100);
      }
      if (!self.nbc.initialKeyReceived) {
        st.pairState = 'failed';
        emit();
        const e = new Error('Roller antwortet nicht auf den Handshake (0x5B)');
        e.code = 'NO_HANDSHAKE';
        throw e;
      }
      log('sys', 'Handshake 0x5B beantwortet.');

      const sn = String.fromCharCode.apply(null, self.nbc.initialKeyTail).replace(/[^\x20-\x7e]/g, '');
      log('sys', 'Seriennummer aus Handshake: ' + sn);
      if (sn) { st.serial = sn; emit(); }

      const appData = Uint8Array.from({ length: 16 }, function (_, i) { return i; });
      self.nbc.setAppData(appData);

      const target = self.nbc.peerAddr || dst;
      log('sys', 'Warte auf Tastendruck am Roller (bis 60 s) …');
      st.pairState = 'waiting';
      emit();
      cbs.onPair(true);
      const start = Date.now();
      while (!self.nbc.recalcReceived && Date.now() - start < 60000) {
        await self.send(target, 0x5c, 0x00, Array.prototype.slice.call(appData));
        const until = Date.now() + 800;
        while (Date.now() < until && !self.nbc.recalcReceived) await sleep(100);
      }
      cbs.onPair(false);
      if (!self.nbc.recalcReceived) {
        st.pairState = 'failed';
        emit();
        const e = new Error('Pairing nicht bestätigt. Power-Taste am Roller drücken.');
        e.code = 'NO_PAIR';
        throw e;
      }
      st.pairState = 'confirmed';
      emit();
      log('sys', 'Power-Taste bestätigt.');

      for (let i = 0; i < 6 && !self.nbc.pairedReceived; i++) {
        await self.send(target, 0x5d, 0x00, Array.prototype.slice.call(self.nbc.initialKeyTail));
        const until = Date.now() + 700;
        while (Date.now() < until && !self.nbc.pairedReceived) await sleep(100);
      }
      if (!self.nbc.pairedReceived) {
        st.pairState = 'failed';
        emit();
        const e = new Error('Anmeldung (0x5D) nicht bestätigt');
        e.code = 'NO_PAIR';
        throw e;
      }
      st.pairState = 'paired';
      emit();
      log('sys', 'Verbunden und angemeldet (0x5D beantwortet).');
    }
  }

  function recordRtt(t0) {
    const ms = Date.now() - t0;
    st.rtt = ms;
    st.rttAvg = st.rttAvg == null ? ms : Math.round(st.rttAvg * 0.7 + ms * 0.3);
    emit();
  }

  /* ---------------- Auswertung ---------------- */

  function versionText(p) {
    const v = p[0] | (p[1] << 8);
    if (!v) return '0.0.0';
    const hex = v.toString(16).padStart(4, '0').split('');
    if (hex[0] === '0') hex.shift();
    return hex.join('.');
  }

  function decode(payload, len, signed) {
    if (len === 4) return ((payload[0] | (payload[1] << 8) | (payload[2] << 16) | (payload[3] << 24)) >>> 0);
    if (len === 2) {
      const v = payload[0] | (payload[1] << 8);
      return signed && v > 0x7fff ? v - 0x10000 : v;
    }
    return payload[0];
  }

  function resolvePending(reg) {
    const p = st.pending.get(reg);
    if (p) {
      clearTimeout(p.timer);
      st.pending.delete(reg);
      if (p.t0) recordRtt(p.t0);
      p.resolve(true);
    }
  }

  function onRegister(dst, reg, payload, cmd) {
    st.frames++;
    st.lastRx = Date.now();
    st.raw = { dst: dst, reg: reg, bytes: Array.prototype.slice.call(payload), hex: toHex(payload) };
    const m = model();

        if (st.rawWaiter && st.rawWaiter.dst === dst && st.rawWaiter.reg === reg) {
      const rw = st.rawWaiter;
      st.rawWaiter = null;
      clearTimeout(rw.timer);
      rw.resolve(Array.prototype.slice.call(payload));
    }

    if (reg === 0x10 && (dst === 0x16 || dst === 0x20)) {
      const sn = String.fromCharCode.apply(null, payload).replace(/[^\x20-\x7e]/g, '').trim();
      if (sn.length >= 6) {
        st.serial = sn;
        const bySn = detectModel(sn);
        if (bySn && bySn !== st.modelId) {
          const bm = window.X3Models && window.X3Models[bySn];
          const proto = bm ? bm.protocol : 'classic';
          const sessionProto = st.session ? 'g3' : 'classic';
          /* Ohne Modell: Seriennummer setzt das Modell. Bei automatischer
             Erkennung korrigiert die Seriennummer den Namen, aber nur wenn
             das Protokoll zur laufenden Verbindung passt. */
          if (!st.modelId || (st.autoModel && proto === sessionProto)) {
            st.modelId = bySn;
            st.protocol = proto;
            log('sys', 'Modell aus Seriennummer erkannt: ' + (bm ? bm.name : bySn));
          }
        }
        emit();
      }
      resolvePending(reg);
      return;
    }

    if (m) {
      if (m.fw.mcu === reg) {
        st.fwRaw.mcu = payload[0] | (payload[1] << 8);
        st.fw.mcu = versionText(payload);
        emit();
        resolvePending(reg);
        return;
      }
      if (m.fw.vcu === reg) {
        st.fwRaw.vcu = payload[0] | (payload[1] << 8);
        st.fw.vcu = versionText(payload);
        emit();
        resolvePending(reg);
        return;
      }
      if (m.fw.bms != null && dst === 0x16 && reg === m.fw.bms) {
        st.fwRaw.bms = payload[0] | (payload[1] << 8);
        st.fw.bms = versionText(payload);
        emit();
        resolvePending(reg);
        return;
      }
      if (m.fw.ble != null && dst === 0x04 && reg === m.fw.ble) {
        st.fwRaw.ble = payload[0] | (payload[1] << 8);
        st.fw.ble = versionText(payload);
        emit();
        resolvePending(reg);
        return;
      }
      if (dst === 0x04) { resolvePending(reg); return; }

      for (const key in m.metrics) {
        const def = m.metrics[key];
        if (def.reg !== reg) continue;
        if (key === 'mode') {
          const raw = payload[0];
          st.values.modeRaw = raw;
          const found = (m.modes || []).find(function (x) { return x.v === raw; });
          st.values.modeKey = found ? found.key : null;
        } else if (key === 'err') {
          const v = decode(payload, def.len, false);
          st.values.errRaw = v;
          st.values.err = v === 0 ? 'ok' : '0x' + v.toString(16).toUpperCase().padStart(2, '0');
        } else {
          st.values[key] = decode(payload, def.len, def.signed) * def.scale;
        }
        emit();
        resolvePending(reg);
        return;
      }
    }
    resolvePending(reg);
  }

  /* ---------------- Verbindung ---------------- */

  function onNotify(event) {
    const view = event.target.value;
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    if (st.session) { st.session.feed(bytes); return; }
    for (let i = 0; i < bytes.length; i++) st.plain.push(bytes[i]);
    parsePlain();
  }

  function parsePlain() {
    const buf = st.plain;
    while (buf.length >= 9) {
      let start = -1;
      for (let i = 0; i < buf.length - 1; i++) {
        if (buf[i] === 0x5a && buf[i + 1] === 0xa5) { start = i; break; }
      }
      if (start < 0) { st.plain = []; return; }
      if (start > 0) buf.splice(0, start);
      if (buf.length < 3) return;
      const len = buf[2];
      const total = 9 + len;
      if (buf.length < total) return;
      const frame = new Uint8Array(buf.splice(0, total));
      const src = frame[3];
      const cmd = frame[5];
      const arg = frame[6];
      const payload = frame.slice(7, 7 + len);
      if (cmd === 0x0b) {
        /* IAP-ACK: ARG ist der Status (0 = OK). */
        if (st.iapWaiter && st.iapWaiter.src === src && st.iapWaiter.cmds.indexOf(cmd) >= 0) {
          const w = st.iapWaiter;
          st.iapWaiter = null;
          clearTimeout(w.timer);
          log('sys', 'IAP-Antwort 0x0B · Status ' + arg);
          w.resolve({ cmd: cmd, arg: arg, data: Array.prototype.slice.call(payload) });
        }
        continue;
      }
      if ((cmd === 0x07 || cmd === 0x08 || cmd === 0x09) && st.iapWaiter && st.iapWaiter.src === src && st.iapWaiter.cmds.indexOf(cmd) >= 0) {
        const w = st.iapWaiter;
        st.iapWaiter = null;
        clearTimeout(w.timer);
        w.resolve({ cmd: cmd, arg: arg, data: Array.prototype.slice.call(payload) });
        continue;
      }
      log('rx', toHex(frame));
      if (st.frameWaiter && src === st.frameWaiter.dst && (!st.frameWaiter.cmds || st.frameWaiter.cmds.indexOf(cmd) >= 0)) {
        const fw = st.frameWaiter;
        st.frameWaiter = null;
        clearTimeout(fw.timer);
        fw.resolve({ cmd: cmd, arg: arg, data: Array.prototype.slice.call(payload) });
        continue;
      }
      if (cmd === 0x04 && payload.length) onRegister(src, arg, payload, cmd);
    }
  }

  async function attach(device, choice) {
    st.device = device;
    st.deviceName = device.name || device.id;
    if (!device._x3bound) {
      device.addEventListener('gattserverdisconnected', onDisconnected);
      device._x3bound = true;
    }
    st.session = null;
    st.plain = [];
    st.values = {};
    st.fw = { mcu: null, vcu: null, ble: null, bms: null };
    st.fwRaw = { mcu: null, vcu: null, ble: null, bms: null };
    st.serial = null;
    st.raw = null;
    st.rtt = null;
    st.rttAvg = null;
    st.errors = 0;
    st.frames = 0;
    st.lastRx = 0;
    st.pairState = 'idle';
    st.services = [];
    log('sys', 'Verbinde mit ' + st.deviceName + ' (' + device.id + ') …');

    st.server = await device.gatt.connect();
    let svcs = [];
    try { svcs = await st.server.getPrimaryServices(); } catch (e) { log('err', 'Dienste nicht lesbar: ' + e.message); }
    st.services = svcs.map(function (s) { return s.uuid; });
    log('sys', 'Gefundene Dienste: ' + (st.services.length ? st.services.join(', ') : 'keine'));

    const pair = await pickTransport(st.server);
    if (!pair) throw new Error('Kein Dienst mit Schreiben und Melden gefunden');

    st.write = pair.write;
    st.notify = pair.notify;
    st.service = pair.uuid;

    await pair.notify.startNotifications();
    pair.notify.addEventListener('characteristicvaluechanged', onNotify);
    log('sys', 'Dienst ' + pair.uuid + ' bereit. Melden gestartet.');

    /* Automatisch erkennen: Gerätename (Web Bluetooth) und danach die
       Seriennummer vom Roller (Register 0x10). Eine manuelle Modellwahl
       überschreibt die Erkennung. */
    const auto = choice === 'auto';
    const mid = auto ? (detectModel(device.name) || null) : choice;
    const m = mid && window.X3Models[mid] ? window.X3Models[mid] : null;
    st.autoModel = auto;
    st.modelId = mid;
    st.protocol = m ? m.protocol : 'classic';
    if (mid) log('sys', 'Modell erkannt: ' + (m ? m.name : mid));
    else log('sys', 'Modell noch nicht erkannt. Warte auf Seriennummer.');
    emit();

    if (st.protocol === 'g3') {
      st.session = new G3Session(device.name || '', pair.write);
      st.pairState = 'handshake';
      emit();
      log('sys', 'Pairing: Handshake 0x5B an Ziel 0x' + (/^1CG/.test(device.name || '') ? '04' : '21') + ' …');
      await st.session.pair(device.name || '');
      st.connected = true;
      emit();
      await readReg(0x10, 14, 2000);
      await sleep(150);
      await readReg(m.fw.mcu, 2);
      await sleep(150);
      await readReg(m.fw.vcu, 2);
      if (m.fw.bms != null) { await sleep(150); await readReg(m.fw.bms, 2); }
      if (m.fw.ble != null) { await sleep(150); await readFrom(0x04, m.fw.ble, 2); }
    } else {
      st.session = null;
      st.plain = [];
      st.connected = true;
      emit();
      const ok = await readReg(0x10, 14, 2500);
      if (ok) {
        await sleep(150);
        const fwRegs = m ? m.fw : { mcu: 0x1a, vcu: 0x67 };
        await readReg(fwRegs.mcu, 2);
        await sleep(150);
        await readReg(fwRegs.vcu, 2);
        if (fwRegs.bms != null) { await sleep(150); await readReg(fwRegs.bms, 2); }
        if (fwRegs.ble != null) { await sleep(150); await readFrom(0x04, fwRegs.ble, 2); }
      } else {
        log('err', 'Keine Antwort im Klartext. Modell prüfen oder Max G3 wählen.');
      }
    }
  }

  async function connect(choice, allDevices) {
    if (!navigator.bluetooth || !navigator.bluetooth.requestDevice) {
      const e = new Error('kein Web-Bluetooth');
      e.name = 'NotSupportedError';
      throw e;
    }
    if (st.connected || st.busy) {
      const e = new Error('busy');
      e.name = 'InvalidStateError';
      throw e;
    }
    st.busy = true;
    emit();
    try {
      const device = await navigator.bluetooth.requestDevice(Object.assign(
        allDevices
          ? { acceptAllDevices: true }
          : { filters: [
              /* Seriennummern-Anfänge der unterstützten Roller (models.js):
                 Max G3 1CG/03S, F3/F3 Pro 1EF, ZT3 Pro 1K1. Dazu Herstellername. */
              { namePrefix: '1CG' }, { namePrefix: '03S' }, { namePrefix: '1EF' }, { namePrefix: '1K1' },
              { namePrefix: 'Ninebot' }, { namePrefix: 'Segway' },
            ] },
        { optionalServices: [UUID.nus, UUID.nbCustom, '0000fe95-0000-1000-8000-00805f9b34fb'] }
      ));
      await attach(device, choice);
    } catch (err) {
      cleanup();
      throw err;
    } finally {
      st.busy = false;
      emit();
    }
  }

  async function reconnect(choice) {
    if (!st.device) {
      const e = new Error('kein Gerät gemerkt');
      e.code = 'NO_DEVICE';
      throw e;
    }
    if (st.connected || st.busy) return;
    st.busy = true;
    emit();
    try {
      log('sys', 'Wiederverbindung mit ' + st.deviceName + ' …');
      await attach(st.device, choice);
    } catch (err) {
      cleanup();
      throw err;
    } finally {
      st.busy = false;
      emit();
    }
  }

  function cleanup() {
    if (st.session && st.session.abortIap) st.session.abortIap('Verbindung getrennt');
    abortClassic('Verbindung getrennt');
    st.flashing = false;
    st.connected = false;
    st.pairState = 'idle';
    st.write = null;
    st.notify = null;
    st.server = null;
    st.session = null;
    st.plain = [];
    st.pending.clear();
    try { if (st.device && st.device.gatt && st.device.gatt.connected) st.device.gatt.disconnect(); } catch (e) { /* egal */ }
  }

  function onDisconnected() {
    log('sys', 'Verbindung getrennt (gattserverdisconnected).');
    if (st.session && st.session.abortIap) st.session.abortIap('Verbindung getrennt');
    if (st.session && st.session.abortFrame) st.session.abortFrame('Verbindung getrennt');
    abortClassic('Verbindung getrennt');
    st.flashing = false;
    st.connected = false;
    st.busy = false;
    st.pairState = 'idle';
    st.write = null;
    st.notify = null;
    st.server = null;
    st.session = null;
    st.plain = [];
    st.pending.clear();
    st.values = {};
    emit();
  }

  async function disconnect() {
    /* Während eines Firmware-Flashs wird die Verbindung nicht getrennt. */
    if (st.flashing) { log('err', 'Trennen während des Flashs gesperrt.'); return; }
    if (st.demo) { demoStop(); return; }
    try {
      if (st.notify) await st.notify.stopNotifications().catch(function () {});
      if (st.device && st.device.gatt && st.device.gatt.connected) st.device.gatt.disconnect();
    } catch (e) { /* egal */ }
    onDisconnected();
  }

  /* ---------------- Lesen / Schreiben ---------------- */

  function readReg(reg, len, timeout) {
    return new Promise(function (resolve) {
      if (st.demo) {
        var db = demoRead(0x16, reg, len);
        setTimeout(function () { onRegister(0x16, reg, db, 0x04); resolve(true); }, 15);
        return;
      }
      if (!st.write) { resolve(false); return; }
      if (st.session) {
        st.session.read(0x16, reg, len, timeout || 1200).then(function (data) {
          onRegister(0x16, reg, data, 0x04);
          resolve(true);
        }).catch(function (err) {
          log('err', err.message);
          resolve(false);
        });
        return;
      }
      const timer = setTimeout(function () {
        st.pending.delete(reg);
        st.errors++;
        emit();
        resolve(false);
      }, timeout || 1200);
      st.pending.set(reg, { resolve: resolve, timer: timer, t0: Date.now() });
      writeRaw(frameNinebot(0x01, reg, [len & 0xff, (len >> 8) & 0xff], classicDst()), true).then(function () {
        log('tx', 'lesen 0x' + reg.toString(16).toUpperCase() + ' (' + len + ' Byte)');
      }).catch(function (err) {
        clearTimeout(timer);
        st.pending.delete(reg);
        st.errors++;
        emit();
        log('err', 'Senden fehlgeschlagen: ' + (err && err.message ? err.message : err));
        resolve(false);
      });
    });
  }

  /* Register schreiben: nur mit G3-Sitzung (verschlüsselt, Ziel 0x16). Klassische Modelle bleiben gesperrt. */
  async function writeReg(reg, bytes, timeout) {
    return writeRegAt(0x16, reg, bytes, timeout);
  }

  async function writeRegAt(dst, reg, bytes, timeout) {
    if (!st.connected || st.flashing) {
      log('err', 'Schreiben 0x' + reg.toString(16).toUpperCase() + ' gesperrt: nicht verbunden oder Flash läuft.');
      return false;
    }
    if (st.demo) {
      var arr = Array.prototype.slice.call(bytes || []);
      demoPut(dst == null ? 0x16 : dst, reg, arr);
      log('tx', 'Demo: Wert 0x' + reg.toString(16).toUpperCase() + ' = ' + toHex(arr) + ' (simuliert)');
      return true;
    }
    if (st.session) return st.session.writeAt(dst, reg, bytes, timeout);
    /* Klassische X3-Modelle (ZT3 Pro, F3 Pro): Schreiben im Klartext, Befehl 0x02.
       Antwort ist ein ACK (0x05) oder ein Register-Echo (0x04); der Aufrufer liest
       den Wert danach immer zurück. Nicht an F3 Pro / ZT3 Pro getestet. */
    if (st.protocol === 'classic' && st.write) {
      var target = dst == null ? 0x16 : dst;
      try {
        var data = Array.prototype.slice.call(bytes || []);
        await classicFrameRequest(target, 0x02, reg, data, [0x05, 0x04], timeout || 1800);
        log('tx', 'schreiben 0x' + reg.toString(16).toUpperCase() + ' = ' + toHex(data) + ' (Klartext)');
        return true;
      } catch (e) {
        log('err', 'Schreiben 0x' + reg.toString(16).toUpperCase() + ' fehlgeschlagen: ' + (e && e.message ? e.message : e));
        return false;
      }
    }
    log('err', 'Schreiben 0x' + reg.toString(16).toUpperCase() + ' gesperrt: keine Sitzung.');
    return false;
  }

  function classicReadRaw(dst, reg, len, timeout) {
    return new Promise(function (resolve, reject) {
      if (!st.write) {
        const e = new Error('Nicht verbunden');
        e.code = 'NO_DEVICE';
        reject(e);
        return;
      }
      if (st.rawWaiter) {
        const busy = new Error('Lesen läuft bereits');
        busy.code = 'NO_ANSWER';
        reject(busy);
        return;
      }
      const timer = setTimeout(function () {
        if (st.rawWaiter && st.rawWaiter.timer === timer) {
          st.rawWaiter = null;
          st.errors++;
          emit();
          const e = new Error('keine Antwort auf Register 0x' + reg.toString(16).toUpperCase());
          e.code = 'NO_ANSWER';
          reject(e);
        }
      }, timeout || 1200);
      st.rawWaiter = { dst: dst, reg: reg, resolve: resolve, timer: timer };
      writeRaw(frameNinebot(0x01, reg, [len & 0xff, (len >> 8) & 0xff], dst), true).then(function () {
        log('tx', 'lesen 0x' + reg.toString(16).toUpperCase() + ' an 0x' + dst.toString(16).toUpperCase() + ' (' + len + ' Byte)');
      }).catch(function (err) {
        if (st.rawWaiter && st.rawWaiter.timer === timer) {
          clearTimeout(timer);
          st.rawWaiter = null;
          reject(err);
        }
      });
    });
  }

  /* Rohes Register lesen (z. B. MCU 0x02, Register 0xF0, 22 Byte). Gibt die Bytes zurück. */
  async function readRaw(dst, reg, len, timeout) {
    if (st.demo) {
      if (!st.connected) { var e = new Error('Nicht verbunden'); e.code = 'NO_DEVICE'; throw e; }
      return demoRead(dst == null ? 0x16 : dst, reg, len);
    }
    if (st.session) return st.session.read(dst, reg, len, timeout || 1200);
    if (st.write && st.connected) return classicReadRaw(dst, reg, len, timeout || 1200);
    var e = new Error('Nicht verbunden');
    e.code = 'NO_DEVICE';
    throw e;
  }

  /* Lesen von einem anderen Ziel als dem VCU (BLE 0x04, Register 0x01 = BLE-Version). */
  function readFrom(dst, reg, len, timeout) {
    return new Promise(function (resolve) {
      if (st.demo) {
        var db = demoRead(dst, reg, len);
        setTimeout(function () { onRegister(dst, reg, db, 0x04); resolve(true); }, 15);
        return;
      }
      if (!st.write) { resolve(false); return; }
      if (st.session) {
        st.session.read(dst, reg, len, timeout || 1200).then(function (data) {
          onRegister(dst, reg, data, 0x04);
          resolve(true);
        }).catch(function (err) {
          log('err', err.message);
          resolve(false);
        });
        return;
      }
      classicReadRaw(dst, reg, len, timeout || 1200).then(function (data) {
        onRegister(dst, reg, data, 0x04);
        resolve(true);
      }).catch(function (err) {
        log('err', err.message);
        resolve(false);
      });
    });
  }

  async function poll() {
    if (st.demo) { demoPoll(); return; }
    if (!st.connected || st.polling || st.busy) return;
    const m = model();
    if (!m) return;
    st.polling = true;
    try {
      for (const key of m.pollKeys) {
        const def = m.metrics[key];
        if (!def) continue;
        if (!st.connected || st.busy) break;
        await readReg(def.reg, def.len, st.session ? 1200 : 900);
        await sleep(st.session ? 120 : 90);
        if (!st.connected || st.busy) break;
      }
    } finally {
      st.polling = false;
    }
  }

  async function identify() {
    const m = model();
    const ok = await readReg(0x10, 14, 2000);
    if (!ok) return false;
    await sleep(150);
    const fwRegs = m ? m.fw : { mcu: 0x1a, vcu: 0x67 };
    await readReg(fwRegs.mcu, 2);
    await sleep(150);
    await readReg(fwRegs.vcu, 2);
    if (fwRegs.bms != null) { await sleep(150); await readReg(fwRegs.bms, 2); }
    if (fwRegs.ble != null) { await sleep(150); await readFrom(0x04, fwRegs.ble, 2); }
    return true;
  }

  /* ---------------- BLE-Unlock: Region / Seriennummer (Max G3, ZT3 Pro, F3 Pro) ----------------
     Ablauf wie in N-SAK (öffentliche Web-App) und Laufbursche sw-unlock:
     - G3 / F3: cmd 0x04 (SN in den SRAM schreiben) → zurücklesen → cmd 0x80 (in den NVRAM sichern).
     - ZT3 Pro: cmd 0x18 mit 14 Byte SN + 4 Byte Auth (aus alter SN, neuer SN und VCU-UID 0xDA).
     - Danach optional VCU-Neustart über cmd 0x16, Daten [05 01 10 01] (Watchdog).
     Ziel ist immer der VCU (0x16). Kein Firmware-Flash und keine Signaturprüfung. */

  function snPrefix(id) {
    return id === 'g3' ? '1CG' : id === 'zt3' ? '1K1' : id === 'f3' ? '1EF' : '';
  }

  function snClean(v) {
    return String(v == null ? '' : v).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  }

  function snText(data) {
    var arr = Array.prototype.slice.call(data || []);
    var end = arr.length;
    while (end > 0 && (arr[end - 1] === 0 || arr[end - 1] === 0xff)) end--;
    var out = '';
    for (var i = 0; i < end; i++) {
      var c = arr[i];
      if (c >= 0x20 && c <= 0x7e) out += String.fromCharCode(c);
    }
    return out.trim();
  }

  /* Portiert aus N-SAK (Gu in scooter-*.js): 4-Byte-Auth für den ZT3-SN-Befehl 0x18. */
  function zt3SnAuth(oldSn, newSn, uidWords) {
    if (!uidWords || uidWords.length < 6) throw new Error('VCU-UID fehlt oder ist unvollständig');
    var a = ((uidWords[5] & 0xffff) << 16) | (uidWords[4] & 0xffff);
    var r = new TextEncoder().encode(oldSn);
    var i = new TextEncoder().encode(newSn);
    if (r.length < 14 || i.length < 14) throw new Error('Seriennummern müssen 14 Zeichen haben');
    var o = 0;
    for (var k = 0; k < 14; k++) {
      var t = (r[k] << 24) >> 24;
      var n = (i[k] << 24) >> 24;
      o = Math.imul(o + t, n) | 0;
    }
    var s = (Math.imul(a, 17) + o) | 0;
    if (s < 0) s = -s | 0;
    var c = ((s % 1000000) + 1000000) % 1000000;
    return new Uint8Array([c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff, (c >>> 24) & 0xff]);
  }

  async function readVcuSerial(timeout) {
    if (st.demo) return snText(demoRead(0x16, 0x10, 14));
    var data;
    if (st.session) data = await st.session.read(0x16, 0x10, 14, timeout || 1800);
    else data = await classicReadRaw(0x16, 0x10, 14, timeout || 1800);
    return snText(data);
  }

  async function x3NoReply(cmd, arg, data) {
    var arr = Array.prototype.slice.call(data || []);
    if (st.session) return st.session.send(0x16, cmd, arg, arr);
    return writeRaw(frameNinebot(cmd, arg, arr, 0x16), true);
  }

  /* Schreibt eine neue Seriennummer (14 Zeichen) über BLE. Region = erste 4 Zeichen.
     opts.onPhase(text), opts.reboot (Standard true), opts.onReboot().
     Rückgabe: { ok, persisted, verified, before, after, written, stage }. */
  async function writeSerialX3(newSn, opts) {
    opts = opts || {};
    var id = st.modelId;
    if (!st.connected || (!st.write && !st.demo)) { var e0 = new Error('Nicht verbunden'); e0.code = 'NO_DEVICE'; throw e0; }
    if (id !== 'g3' && id !== 'zt3' && id !== 'f3') { var e1 = new Error('Nur Max G3, ZT3 Pro und F3 Pro'); e1.code = 'SN_MODEL'; throw e1; }
    if (st.flashing || st.busy) { var e2 = new Error('Beschäftigt'); e2.code = 'SN_BUSY'; throw e2; }
    if (st.session && st.pairState !== 'paired') { var e3 = new Error('Nicht angemeldet'); e3.code = 'SN_PAIR'; throw e3; }
    var target = snClean(newSn);
    var prefix = snPrefix(id);
    if (!/^[A-Z0-9]{14}$/.test(target)) { var e4 = new Error('Seriennummer muss genau 14 Zeichen haben (A–Z, 0–9)'); e4.code = 'SN_FORMAT'; throw e4; }
    if (target.indexOf(prefix) !== 0) { var e5 = new Error('Seriennummer muss mit ' + prefix + ' beginnen'); e5.code = 'SN_PREFIX'; throw e5; }
    var phase = opts.onPhase || function () {};
    if (st.demo) {
      var dBefore = await readVcuSerial(2000);
      phase('read');
      await sleep(200);
      phase('write');
      demoPut(0x16, 0x10, Array.prototype.map.call(target, function (c) { return c.charCodeAt(0); }));
      st.serial = target;
      emit();
      await sleep(400);
      phase('verify');
      var dAfter = await readVcuSerial(1800);
      if (dAfter !== target) return { ok: false, persisted: false, verified: false, stage: 'readback', before: dBefore, after: dAfter, written: target };
      phase('persist');
      await sleep(300);
      var dRes = { ok: true, persisted: true, verified: true, stage: 'persisted', before: dBefore, after: dAfter, written: target, rebooted: false };
      if (opts.reboot !== false) {
        phase('reboot');
        dRes.rebooted = true;
        dRes.verified = false;
        if (opts.onReboot) { try { opts.onReboot(); } catch (err) { /* egal */ } }
        await sleep(500);
        var dRead = await readVcuSerial(1600);
        if (dRead) { dRes.after = dRead; if (dRead === target) dRes.verified = true; }
      }
      log('sys', 'Demo: Seriennummer ' + dBefore + ' → ' + target + ' simuliert geschrieben.');
      emit();
      return dRes;
    }
    var bytes = new TextEncoder().encode(target);

    phase('read');
    var before = await readVcuSerial(2000);

    phase('write');
    if (id === 'zt3') {
      var uidRaw = await readRaw(0x16, 0xda, 12, 2000);
      var uidBytes = Array.prototype.slice.call(uidRaw || []);
      if (uidBytes.length < 12) throw new Error('VCU-UID (Register 0xDA) nicht lesbar');
      var words = [];
      for (var wi = 0; wi < 6; wi++) words.push(((uidBytes[wi * 2] | (uidBytes[wi * 2 + 1] << 8)) >>> 0));
      var auth = zt3SnAuth(before, target, words);
      var frameData = new Uint8Array(18);
      frameData.set(bytes, 0);
      frameData.set(auth, 14);
      await x3NoReply(0x18, 0x10, frameData);
      await sleep(120);
      await x3NoReply(0x18, 0x10, frameData);
      await sleep(600);
    } else {
      await x3NoReply(0x04, 0x10, bytes);
      await sleep(400);
    }

    phase('verify');
    var after = '';
    try { after = await readVcuSerial(1800); } catch (err) { after = ''; }
    if (after !== target) {
      return { ok: false, persisted: false, verified: false, stage: 'readback', before: before, after: after, written: target };
    }

    if (id !== 'zt3') {
      phase('persist');
      await x3NoReply(0x80, 0x00, []);
      await sleep(400);
    }

    var res = { ok: true, persisted: true, verified: true, stage: 'persisted', before: before, after: after, written: target, rebooted: false };
    if (opts.reboot !== false) {
      phase('reboot');
      try { await x3NoReply(0x16, 0x00, [5, 1, 16, 1]); } catch (err) { /* Neustart kann die Verbindung trennen */ }
      res.rebooted = true;
      res.verified = false;
      if (opts.onReboot) { try { opts.onReboot(); } catch (err) { /* egal */ } }
      var until = Date.now() + 20000;
      while (Date.now() < until && st.connected) {
        await sleep(1500);
        if (!st.connected) break;
        try {
          var r = await readVcuSerial(1600);
          if (r) { res.after = r; if (r === target) { res.verified = true; break; } }
        } catch (err) { /* VCU startet noch */ }
      }
    }
    return res;
  }

  /* ---------------- Firmware-Flash (IAP v2, Max G3 MCU / VCU / BLE) ---------------- */

  /* Parameter aus SHU-Modell (tx_addr) und N-SAK/HeckerHeckt-Referenz:
     MCU 0x02 (128 B, 9/6 s, 15 ms – im Browser 40 ms), VCU 0x16 (128 B, 5/2 s),
     BLE 0x04 (128 B, High-Density 8er-Gruppen mit MD5 im BEGIN, 5/5 s). */
  const FLASH_PART = {
    mcu: { name: 'MCU', dst: 0x02, hd: false, pageSize: 128, startTimeout: 9000, pageTimeout: 6000, csTimeout: 10000, interPageDelay: 40, postWait: 8000 },
    vcu: { name: 'VCU', dst: 0x16, hd: false, pageSize: 128, startTimeout: 5000, pageTimeout: 2000, csTimeout: 10000, interPageDelay: 40, postWait: 8000 },
    ble: { name: 'BLE', dst: 0x04, hd: true, pageSize: 128, startTimeout: 5000, pageTimeout: 5000, csTimeout: 10000, interPageDelay: 0, postWait: 8000 },
  };

  /* payload: bereits verschlüsselte Nutzlast (NinebotTEA/XTEA, Länge % 8 == 0).
     opts.part: 'mcu' | 'vcu' | 'ble'. opts.md5: MD5-Hex der Nutzlast (nur BLE nötig).
     Nur der IAP-Ablauf; Entsperren, Signaturprüfung oder Cipher-Wahl finden hier nicht statt. */
  async function flashFirmware(payload, opts) {
    opts = opts || {};
    function fail(code, msg) {
      const e = new Error(msg || code);
      e.code = code;
      return e;
    }
    const part = String(opts.part || 'mcu').toLowerCase();
    const fc = FLASH_PART[part];
    if (!fc) throw fail('FLASH_PART', 'Unbekanntes Flash-Ziel');
    const classic = !st.session;
    const x3Classic = classic && (st.modelId === 'zt3' || st.modelId === 'f3');
    if (!st.connected || (!st.session && !x3Classic)) throw fail('NO_DEVICE', 'Nicht verbunden');
    if (!(st.modelId === 'g3' && st.session) && !x3Classic) throw fail('FLASH_MODEL', 'Nur Max G3, ZT3 Pro, F3 Pro');
    if (!classic && st.pairState !== 'paired') throw fail('FLASH_PAIR', 'Nicht angemeldet');
    if (st.flashing || st.busy) throw fail('FLASH_BUSY', 'Beschäftigt');
    const bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
    if (!bytes.length || bytes.length % 8 !== 0) throw fail('FLASH_PAYLOAD', 'Ungültige Nutzlast');
    if (st.demo) {
      const total = Math.max(1, Math.ceil(bytes.length / (opts.pageSize || fc.pageSize)));
      st.flashing = true;
      st.busy = true;
      emit();
      try {
        if (opts.onPhase) opts.onPhase('begin');
        await sleep(150);
        if (opts.onPhase) opts.onPhase('pages');
        const step = Math.max(1, Math.ceil(total / 40));
        for (let p = 0; p < total; p++) {
          if (p % step === 0 || p === total - 1) {
            if (opts.onProgress) opts.onProgress(p + 1, total);
            await sleep(22);
          }
        }
        if (opts.onPhase) opts.onPhase('checksum');
        await sleep(120);
        if (opts.onPhase) opts.onPhase('reset');
        await sleep(100);
        if (opts.onPhase) opts.onPhase('wait');
        await sleep(300);
        if (opts.version) {
          var vb = demoVerBytes(opts.version);
          if (part === 'mcu') { st.fw.mcu = opts.version; if (vb) { st.fwRaw.mcu = vb[0] | (vb[1] << 8); demoPut(0x16, 0x18, vb); } }
          else if (part === 'vcu') { st.fw.vcu = opts.version; if (vb) { st.fwRaw.vcu = vb[0] | (vb[1] << 8); demoPut(0x16, 0x17, vb); } }
          else if (part === 'ble') { st.fw.ble = opts.version; if (vb) { st.fwRaw.ble = vb[0] | (vb[1] << 8); demoPut(0x04, 0x01, vb); } }
          emit();
        }
        if (opts.onPhase) opts.onPhase('done');
        log('sys', 'Demo: ' + fc.name + '-Flash simuliert (' + total + ' Seiten, ' + bytes.length + ' Byte). Nichts wurde geschrieben.');
      } finally {
        st.flashing = false;
        st.busy = false;
        emit();
      }
      return { pages: total, bytes: bytes.length, checksum: [0, 0] };
    }

    st.flashing = true;
    st.busy = true;
    emit();
    /* Einen laufenden Abfrage-Zyklus abwarten, damit keine Registeranfragen zwischen die IAP-Seiten geraten. */
    const waitStart = Date.now();
    while (st.polling && Date.now() - waitStart < 5000) await sleep(40);
    const sess = st.session;
    const cfg = {
      dst: fc.dst,
      pageSize: opts.pageSize || fc.pageSize,
      trimLastPage: !!opts.pageSize,
      hd: fc.hd,
      md5: opts.md5 || null,
      startTimeout: fc.startTimeout,
      pageTimeout: fc.pageTimeout,
      csTimeout: fc.csTimeout,
      interPageDelay: fc.interPageDelay,
      postWait: fc.postWait,
      maxBytes: 4 * 1024 * 1024,
      /* Klartext-IAP (ZT3 Pro / F3 Pro): der Controller antwortet nur mit ACK 0x0B. */
      startExpected: classic ? [0x0b] : [0x07, 0x0b],
      pageExpected: classic ? [0x0b] : [0x08, 0x0b],
      csExpected: classic ? [0x0b] : [0x09, 0x0b],
      beforePage: function () {
        if (!st.connected || st.session !== sess) {
          const e = new Error('Verbindung getrennt');
          e.code = 'IAP_DISCONNECTED';
          throw e;
        }
      },
    };
    const io = classic ? {
      request: function (cmd, arg, data, expected, timeout) { return classicIapRequest(cfg.dst, cmd, arg, data, expected, timeout); },
      sendNoReply: function (cmd, arg, data) { return classicSendNoReply(cfg.dst, cmd, arg, data); },
      sleep: sleep,
    } : {
      request: function (cmd, arg, data, expected, timeout) { return sess.iapRequest(cfg.dst, cmd, arg, data, expected, timeout); },
      sendNoReply: function (cmd, arg, data) { return sess.sendIap(cfg.dst, cmd, arg, data); },
      sleep: sleep,
    };

    try {
      const res = await window.X3IAP.flash(io, bytes, cfg, opts.onProgress, opts.onPhase);
      log('sys', 'IAP abgeschlossen: ' + res.pages + ' Seiten, ' + res.bytes + ' Byte. ' + fc.name + ' startet neu …');
      await sleep(1500);
      if (part !== 'ble' && st.connected && st.session === sess) {
        try { await readReg(part === 'vcu' ? 0x17 : 0x18, 2, 2500); } catch (e) { /* Roller noch nicht bereit */ }
      }
      st.flashing = false;
      st.busy = false;
      emit();
      return res;
    } catch (err) {
      st.flashing = false;
      st.busy = false;
      emit();
      throw err;
    }
  }

  /* Nur-Lese-Versuch für den MCU-Schlüssel auf dem dokumentierten Register 0xF0.
     Reihenfolge: 22 Byte (OpenX3), dann 16, 32, 6 Byte und noch einmal 22 Byte.
     So wird geprüft, ob eine gesperrte Firmware nur eine bestimmte Länge blockt.
     Gibt alle Versuche roh zurück; es wird nichts geschrieben und nichts geraten. */
  async function readMcuKeyProbe(timeout) {
    const lengths = [22, 16, 32, 6, 22];
    const out = [];
    for (let i = 0; i < lengths.length; i++) {
      const len = lengths[i];
      const entry = { len: len, ok: false, bytes: [], error: null };
      try {
        const data = await readRaw(0x02, 0xF0, len, timeout || 1800);
        const bytes = Array.prototype.slice.call(data || []);
        const zero = bytes.length > 0 && bytes.every(function (b) { return b === 0 || b === 0xFF; });
        entry.bytes = bytes;
        entry.ok = bytes.length >= 16 && !zero;
      } catch (err) {
        entry.error = err && err.message ? err.message : String(err);
      }
      out.push(entry);
      if (entry.ok) break;
      if (i < lengths.length - 1) await sleep(150);
    }
    return out;
  }

  /* ---------------- VCU: Flash-Gate, UID und Aktivierung ----------------
     Datenbasis OpenX3 / N-SAK: Register 0xE4 = Flash-Gate (6 Byte), 0xDA = UID (12 Byte).
     Aktivierung: Token = ~(w0+w1+w2), ~(w0*w1*w2), 00 00 (je 32 Bit LE) aus 0xDA.
     Befehl 0x59 (an) bzw. 0x58 (aus), je 2x ohne Antwort an VCU 0x16. */
  async function readVcuGate(timeout) {
    var raw = await readRaw(0x16, 0xE4, 6, timeout || 1800);
    var bytes = Array.prototype.slice.call(raw || []);
    var hex = toHex(bytes);
    if (!bytes.length) return { open: false, kind: 'empty', bytes: [], hex: '', marker: '', text: '' };
    var allFF = bytes.every(function (b) { return b === 0xFF; });
    var all00 = bytes.every(function (b) { return b === 0x00; });
    var end = bytes.length;
    while (end > 0 && (bytes[end - 1] === 0 || bytes[end - 1] === 0xFF)) end--;
    var marker = '';
    for (var i = 0; i < end; i++) marker += String.fromCharCode(bytes[i]);
    var printable = /^[\x20-\x7e]*$/.test(marker);
    if (allFF) return { open: true, kind: 'ff', bytes: bytes, hex: hex, marker: marker, text: marker };
    if (all00) return { open: true, kind: 'zero', bytes: bytes, hex: hex, marker: marker, text: marker };
    if (printable && marker === 'cfw.sh') return { open: true, kind: 'cfw', bytes: bytes, hex: hex, marker: marker, text: marker };
    return { open: false, kind: 'marker', bytes: bytes, hex: hex, marker: printable ? marker : '', text: printable ? marker : hex };
  }

  async function readVcuUid(timeout) {
    var raw = await readRaw(0x16, 0xDA, 12, timeout || 1800);
    return Array.prototype.slice.call(raw || []);
  }

  function vcuTokenFromUid(uid) {
    var b = Array.prototype.slice.call(uid || []);
    if (b.length < 12) throw new Error('VCU-UID braucht 12 Byte');
    function u32(off) {
      return (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0;
    }
    var w0 = u32(0), w1 = u32(4), w2 = u32(8);
    var sum = (w0 + w1 + w2) >>> 0;
    var prod = Math.imul(Math.imul(w0, w1), w2) >>> 0;
    var a = (~sum) >>> 0, c = (~prod) >>> 0;
    var out = new Uint8Array(10);
    out[0] = a & 255; out[1] = (a >>> 8) & 255; out[2] = (a >>> 16) & 255; out[3] = (a >>> 24) & 255;
    out[4] = c & 255; out[5] = (c >>> 8) & 255; out[6] = (c >>> 16) & 255; out[7] = (c >>> 24) & 255;
    out[8] = 0; out[9] = 0;
    return out;
  }

  async function setVcuActivation(enable, opts) {
    opts = opts || {};
    if (st.demo) {
      var duid = await readVcuUid(2000);
      if (duid.length < 12) throw new Error('VCU-UID (Register 0xDA) nicht lesbar');
      var dtok = vcuTokenFromUid(duid);
      var dcmd = enable ? 0x59 : 0x58;
      var dpayload = enable ? dtok : dtok.slice(0, 8);
      await sleep(250);
      log('sys', 'Demo: VCU ' + (enable ? 'Aktivierung (0x59)' : 'Deaktivierung (0x58)') + ' simuliert.');
      return { ok: true, enable: !!enable, cmd: dcmd, uid: duid, token: dtok, payload: dpayload };
    }
    if (!st.connected || !st.write) { var e0 = new Error('Nicht verbunden'); e0.code = 'NO_DEVICE'; throw e0; }
    var id = st.modelId;
    if (id !== 'g3' && id !== 'zt3' && id !== 'f3') { var e1 = new Error('Nur Max G3, ZT3 Pro und F3 Pro'); e1.code = 'VCU_MODEL'; throw e1; }
    if (st.flashing || st.busy) { var e2 = new Error('Beschäftigt'); e2.code = 'VCU_BUSY'; throw e2; }
    if (st.session && st.pairState !== 'paired') { var e3 = new Error('Nicht angemeldet'); e3.code = 'VCU_PAIR'; throw e3; }
    var uid = await readVcuUid(opts.timeout || 2000);
    if (uid.length < 12) throw new Error('VCU-UID (Register 0xDA) nicht lesbar');
    var token = vcuTokenFromUid(uid);
    var cmd = enable ? 0x59 : 0x58;
    var payload = enable ? token : token.slice(0, 8);
    await x3NoReply(cmd, 0x00, payload);
    await sleep(opts.gapMs || 250);
    await x3NoReply(cmd, 0x00, payload);
    await sleep(250);
    return { ok: true, enable: !!enable, cmd: cmd, uid: uid, token: token, payload: payload };
  }

  /* ---------------- Key-Leser per ROP (VCU 1.6.2–1.6.4, MCU 1.6.0) ----------------
     Portiert aus N-SAK (scooter-*.js, Funktionen Nd/Fd/zd/Qy/Df/wf/vf/Cf).
     Der Leseweg schreibt einen kurzen ROP-Stub in den RAM des Controllers.
     Das kann den Controller neu starten oder die Verbindung trennen. */

  var VCU_KEY_PROFILES = {
    'g3-162': {
      id: 'internal-162', label: 'G3 VCU 1.6.2 (TEA)', cipher: 'tea', keyLen: 22, dataOffLr: 38,
      keyRam: 536885944, keyFlash: 134222880, keyMarker: 'SCOOTER_VCU_xxG3', appBase: 134221824,
      redirectPlaceholder: 134225111, replyContext: 536870920, ropPopGadget: 134225111,
      replyBlSite: 134229201, replyDrain: 134243077, replyBxIpGadget: 134277383, replyFunc: 134242475,
      replyRetSpin: 134222225, ropAddSpWords: 6, ropEpiloguePopWords: 4,
    },
    'g3-163': {
      id: 'internal-163', label: 'G3 VCU 1.6.3 (XTEA)', cipher: 'xtea', keyLen: 16, dataOffLr: 38,
      keyRam: 536886040, keyFlash: 134222912, keyFlashLegacy: 134222880, keyMarker: 'SCOOTER_VCU_xxG3', appBase: 134221824,
      redirectPlaceholder: 134225139, replyContext: 536870920, ropPopGadget: 134225139,
      replyBlSite: 134229229, replyDrain: 134243093, replyBxIpGadget: 134277647, replyFunc: 134242487,
      replyRetSpin: 134222225, ropAddSpWords: 6, ropEpiloguePopWords: 4,
    },
    'g3-164': {
      id: 'internal-164', label: 'G3 VCU 1.6.4 (XTEA)', cipher: 'xtea', keyLen: 16, dataOffLr: 38,
      keyRam: 536886040, keyFlash: 134222912, keyFlashLegacy: 134222880, keyMarker: 'SCOOTER_VCU_xxG3', appBase: 134221824,
      redirectPlaceholder: 134225139, replyContext: 536870920, ropPopGadget: 134225139,
      replyBlSite: 134229229, replyDrain: 134243093, replyBxIpGadget: 134277615, replyFunc: 134242487,
      replyRetSpin: 134222225, ropAddSpWords: 6, ropEpiloguePopWords: 4,
    },
    'f3-164': {
      id: 'f3-internal-164', label: 'F3 VCU 1.6.4 (XTEA)', cipher: 'xtea', keyLen: 16, dataOffLr: 30,
      keyRam: 134222912, keyFlash: 134222912, keyFlashLegacy: 134222880, keyMarker: 'SCOOTER_VCU_xxF3', appBase: 134221824,
      redirectPlaceholder: 134225189, replyContext: 536870924, ropPopGadget: 134225189,
      replyBlSite: 134252315, replyDrain: 134242705, replyBxIpGadget: 134276271, replyFunc: 134242127,
      replyRetSpin: 134222225, ropAddSpWords: 5, ropEpiloguePopWords: 5,
    },
  };

  function vcuKeyProfile(modelId, rawVcu) {
    if (modelId === 'g3') {
      if (rawVcu === 0x0162) return VCU_KEY_PROFILES['g3-162'];
      if (rawVcu === 0x0163) return VCU_KEY_PROFILES['g3-163'];
      if (rawVcu === 0x0164) return VCU_KEY_PROFILES['g3-164'];
    }
    if (modelId === 'f3' && rawVcu === 0x0164) return VCU_KEY_PROFILES['f3-164'];
    return null;
  }

  function ropWrite32(arr, off, val) {
    arr[off] = val & 255; arr[off + 1] = (val >>> 8) & 255;
    arr[off + 2] = (val >>> 16) & 255; arr[off + 3] = (val >>> 24) & 255;
  }

  function bytesPrintable(bytes) {
    var b = Array.prototype.slice.call(bytes || []);
    if (!b.length) return null;
    var s = '';
    for (var i = 0; i < b.length; i++) {
      if (b[i] < 33 || b[i] > 126) return null;
      s += String.fromCharCode(b[i]);
    }
    return s;
  }

  function tailFromMarker(marker) {
    var t = String(marker == null ? '' : marker).replace(/^\s+|\s+$/g, '');
    if (t.length !== 6 || t === 'cfw.sh') return null;
    if (!/^[\x21-\x7e]{6}$/.test(t)) return null;
    return t;
  }

  function scanKeyInBytes(data, tailHint) {
    var b = Array.prototype.slice.call(data || []);
    for (var t = 0; t + 16 <= b.length; t++) {
      var key = bytesPrintable(b.slice(t, t + 16));
      if (!key) continue;
      var tail = t + 22 <= b.length ? bytesPrintable(b.slice(t + 16, t + 22)) : null;
      return { key16: key, tail6: tail || tailHint || null, raw: b };
    }
    return { key16: null, tail6: tailHint || null, raw: b };
  }

  function buildVcuRop(profile) {
    var keyLen = profile.keyLen || 22;
    var r = profile.dataOffLr == null ? 38 : profile.dataOffLr;
    var out = new Uint8Array(r + 4 + 168);
    ropWrite32(out, r, profile.ropPopGadget >>> 0);
    var replyBl = (profile.replyBlSite != null ? profile.replyBlSite : profile.replyFunc) >>> 0;
    var drain = (profile.replyDrain || 0) >>> 0;
    var bxip = (profile.replyBxIpGadget || 0) >>> 0;
    var spin = (profile.replyRetSpin != null ? profile.replyRetSpin : 134230417) >>> 0;
    var resume = (profile.replyResume != null ? profile.replyResume : spin) >>> 0;
    var resumeR4 = (profile.replyResumeR4 || 0) >>> 0;
    var resumeR5 = (profile.replyResumeR5 || 0) >>> 0;
    var resumeR6 = (profile.replyResumeR6 || 0) >>> 0;
    var pop = profile.ropPopGadget >>> 0;
    var addSp = profile.ropAddSpWords == null ? 6 : profile.ropAddSpWords;
    var epilogue = profile.ropEpiloguePopWords == null ? 4 : profile.ropEpiloguePopWords;
    var extra = Math.max(0, addSp - 3);
    var last = (bxip && drain) ? pop : resume;
    var words = [
      profile.replyContext >>> 0, 22, 62, keyLen >>> 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      replyBl, 4, 0, profile.keyRam >>> 0,
    ];
    for (var i = 0; i < extra; i++) words.push(0);
    for (var j = 0; j < epilogue - 1; j++) words.push(0);
    words.push(last);
    if (bxip && drain) words.push(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, drain, bxip, resumeR4, resumeR5, resumeR6, resume);
    var pos = r + 4;
    for (var k = 0; k < words.length && pos + 4 <= out.length; k++) {
      ropWrite32(out, pos, words[k] >>> 0);
      pos += 4;
    }
    return out;
  }

  function mcuShellcode(modelId) {
    var rf = modelId === 'zt3' ? 134252965 : (modelId === 'f3' ? 134252941 : 134252945);
    var af = modelId === 'zt3' ? 134275465 : (modelId === 'f3' ? 134275469 : 134275445);
    return Uint8Array.from([
      32, 121, 2, 149, 6, 235, 64, 1, 1, 145, 0, 144, 98, 121, 97, 120, 160, 120,
      4, 35, 2, 79, 184, 71, 2, 79, 56, 71, 0, 191,
      rf & 255, (rf >>> 8) & 255, (rf >>> 16) & 255, (rf >>> 24) & 255,
      af & 255, (af >>> 8) & 255, (af >>> 16) & 255, (af >>> 24) & 255,
    ]);
  }

  function buildMcuRop(neutralizer, base, pc) {
    var t = new Uint8Array(41);
    t[0] = neutralizer & 255;
    ropWrite32(t, 9, 536878984);
    ropWrite32(t, 13, 1);
    ropWrite32(t, 17, base >>> 0);
    ropWrite32(t, 21, 0);
    ropWrite32(t, 25, 0);
    ropWrite32(t, 29, 0);
    ropWrite32(t, 33, 0);
    ropWrite32(t, 37, pc >>> 0);
    return t;
  }

  async function x3FrameRequest(dst, cmd, arg, data, expected, timeout) {
    if (st.demo) throw demoBlocked();
    if (st.session) return st.session.frameRequest(dst, cmd, arg, data, expected, timeout);
    if (st.write && st.connected) return classicFrameRequest(dst, cmd, arg, data, expected, timeout);
    var e = new Error('Nicht verbunden');
    e.code = 'NO_DEVICE';
    throw e;
  }

  async function ropBegin() {
    if (st.demo) throw demoBlocked();
    if (!st.connected || !st.write) { var e0 = new Error('Nicht verbunden'); e0.code = 'NO_DEVICE'; throw e0; }
    var id = st.modelId;
    if (id !== 'g3' && id !== 'zt3' && id !== 'f3') { var e1 = new Error('Nur Max G3, ZT3 Pro und F3 Pro'); e1.code = 'KEY_MODEL'; throw e1; }
    if (st.flashing || st.busy) { var e2 = new Error('Beschäftigt'); e2.code = 'KEY_BUSY'; throw e2; }
    if (id === 'g3') {
      if (st.protocol !== 'g3' || st.pairState !== 'paired' || !st.session) { var e3 = new Error('Nicht angemeldet'); e3.code = 'KEY_PAIR'; throw e3; }
    } else if (st.protocol !== 'classic') {
      var e4 = new Error('Protokoll nicht klassisch'); e4.code = 'KEY_PROTO'; throw e4;
    }
    st.busy = true;
    emit();
    var start = Date.now();
    while (st.polling && Date.now() - start < 3000) await sleep(40);
    await sleep(120);
  }

  async function readVcuKey(timeout) {
    var id = st.modelId;
    var prof = vcuKeyProfile(id, st.fwRaw ? st.fwRaw.vcu : null);
    if (!prof) {
      var ev = new Error('Kein VCU-Schlüssel-Profil für diese Version (nur G3 1.6.2–1.6.4, F3 1.6.4)');
      ev.code = 'KEY_VCU_VER';
      throw ev;
    }
    await ropBegin();
    try {
      var marker = '';
      try { var g = await readVcuGate(1800); marker = g && g.marker ? g.marker : ''; } catch (e) { /* Gate bleibt optional */ }
      var hint = tailFromMarker(marker);
      var payload = buildVcuRop(prof);
      var resp = await x3FrameRequest(0x16, 0xFC, 0, payload, [4, 252, 253, 5, 35, 1, 0], timeout || 8000);
      var hit = scanKeyInBytes(resp.data, hint);
      if (!hit.key16) {
        var withArg = new Uint8Array(1 + resp.data.length);
        withArg[0] = resp.arg & 255;
        withArg.set(resp.data, 1);
        hit = scanKeyInBytes(withArg, hint);
      }
      if (!hit.key16) throw new Error('Kein druckbarer Schlüssel in der ROP-Antwort');
      return {
        ok: true, part: 'VCU', key16: hit.key16, tail6: hit.tail6 || null,
        cipher: prof.cipher, keyLen: prof.keyLen, channel: 'vcu-rop', profile: prof.id,
        version: st.fw.vcu || '', rawHex: toHex(resp.data), respArg: resp.arg,
      };
    } finally {
      st.busy = false;
      emit();
    }
  }

  async function readMcuKeyRop(timeout) {
    if (st.demo) {
      await sleep(400);
      log('sys', 'Demo: MCU-Schlüssel simuliert gelesen.');
      return { ok: true, part: 'MCU', key16: 'DEMO-MCU-KEY-001', tail6: null, cipher: 'xtea', keyLen: 16, channel: 'demo', profile: 'demo', version: st.fw.mcu || '', rawHex: '', respArg: 0xF0 };
    }
    var id = st.modelId;
    if (id !== 'g3' && id !== 'zt3' && id !== 'f3') { var em = new Error('Nur Max G3, ZT3 Pro und F3 Pro'); em.code = 'KEY_MODEL'; throw em; }
    if (!st.fwRaw || st.fwRaw.mcu !== 0x0160) {
      var ev = new Error('Nur MCU 1.6.0 (XtEA) wird per ROP gelesen');
      ev.code = 'KEY_MCU_VER';
      throw ev;
    }
    await ropBegin();
    try {
      /* 1) Einfacher Weg zuerst: Register 0xF0 nur lesen (wie N-SAK _d).
            Kein RAM-Stub, kein Neustart-Risiko. */
      try {
        var reg = await readRaw(0x02, 0xF0, 22, 1800);
        var rb = Array.prototype.slice.call(reg || []);
        var rkey = rb.length >= 16 ? bytesPrintable(rb.slice(0, 16)) : null;
        if (rkey) {
          var rtail = rb.length >= 22 ? bytesPrintable(rb.slice(16, 22)) : null;
          if (rtail === 'cfw.sh') rtail = null;
          return {
            ok: true, part: 'MCU', key16: rkey, tail6: rtail,
            cipher: 'xtea', keyLen: 16, channel: 'mcu-reg-f0', profile: 'reg-0xF0',
            version: st.fw.mcu || '', rawHex: toHex(rb), respArg: 0xF0,
          };
        }
      } catch (e0) { /* 0xF0 leer oder gesperrt → ROP */ }

      /* 2) ROP-Weg wie N-SAK wf(): Neutralisierer, 0xFC, 0xFF (Shellcode), 0xAD.
            Schreib-ACK ist Befehl 0x05. Bei Timeout einmal neu versuchen. */
      var lastErr = null;
      for (var attempt = 0; attempt < 2; attempt++) {
        try {
          var neut = await x3FrameRequest(0x02, 174, 255, [1], [174], 2500);
          if (!neut.data || !neut.data.length) throw new Error('MCU-Neutralisierer leer');
          var n = neut.data[0];
          var hf = new Uint8Array([0, 0x3e, 0x02, 0, 0, 16]);
          try {
            await x3FrameRequest(0x02, 0x02, 252, hf, [5], 10000);
          } catch (e1) {
            throw new Error('Schreiben 0xFC: ' + (e1 && e1.message ? e1.message : String(e1)));
          }
          await sleep(60);
          try {
            await x3FrameRequest(0x02, 0x02, 255, mcuShellcode(id), [5], 10000);
          } catch (e2) {
            throw new Error('Schreiben 0xFF (Shellcode): ' + (e2 && e2.message ? e2.message : String(e2)));
          }
          await sleep(60);
          var payload = buildMcuRop(n, 134222912, 536878991);
          var resp = await x3FrameRequest(0x02, 173, 255, payload, [4], timeout || 4000);
          var key = bytesPrintable(Array.prototype.slice.call(resp.data || []).slice(0, 16));
          if (!key) throw new Error('Kein druckbarer MCU-Schlüssel');
          var tail6 = null;
          try {
            var gate = await readRaw(0x16, 0xE4, 6, 1500);
            tail6 = tailFromMarker(bytesPrintable(gate));
          } catch (e3) { /* Tail bleibt leer */ }
          return {
            ok: true, part: 'MCU', key16: key, tail6: tail6,
            cipher: 'xtea', keyLen: 16, channel: 'mcu-rop', profile: 'redirect-160',
            version: st.fw.mcu || '', rawHex: toHex(resp.data), respArg: resp.arg,
          };
        } catch (e4) {
          lastErr = e4;
          if (attempt === 0) await sleep(700);
        }
      }
      throw lastErr;
    } finally {
      st.busy = false;
      emit();
    }
  }

  async function flashMcu(payload, opts) {
    return flashFirmware(payload, Object.assign({}, opts || {}, { part: 'mcu' }));
  }

  return {
    state: st,
    cfg: cfg,
    startDemo: startDemo,
    connect: connect,
    reconnect: reconnect,
    disconnect: disconnect,
    readReg: readReg,
    readFrom: readFrom,
    readRaw: readRaw,
    readMcuKeyProbe: readMcuKeyProbe,
    readVcuKey: readVcuKey,
    readMcuKeyRop: readMcuKeyRop,
    vcuKeyProfile: vcuKeyProfile,
    readVcuGate: readVcuGate,
    readVcuUid: readVcuUid,
    vcuTokenFromUid: vcuTokenFromUid,
    setVcuActivation: setVcuActivation,
    writeReg: writeReg,
    writeRegAt: writeRegAt,
    readSerial: readVcuSerial,
    writeSerial: writeSerialX3,
    identify: identify,
    flashMcu: flashMcu,
    flashFirmware: flashFirmware,
    FLASH_PART: FLASH_PART,
    poll: poll,
    toHex: toHex,
    sleep: sleep,
    detectModel: detectModel,
  };
})();
