/* VEXAR — iOS-Brücke (wird nur in der AltStore-App injiziert, vor den Seiten-Skripten).
 *  - navigator.bluetooth als Ersatz für Web Bluetooth (läuft über CoreBluetooth in der App)
 *  - Speichern von Export-Dateien (Blob-Download) über das iOS-Teilen-Menü
 * Die Web-App selbst merkt nichts davon: sie spricht weiter die Web-Bluetooth-API.
 */
(function () {
  'use strict';
  var B = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.x3ride;
  if (!B) return;

  var seq = 0;
  var pending = {};
  var devices = {};
  var notifyChars = {};

  function post(action, payload) {
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      pending[id] = { resolve: resolve, reject: reject };
      try { B.postMessage({ id: id, action: action, payload: payload || {} }); }
      catch (e) { delete pending[id]; reject(e); }
    });
  }

  function makeError(info) {
    var e = new Error((info && info.message) || 'Bluetooth-Fehler');
    e.name = (info && info.name) || 'NetworkError';
    return e;
  }

  function u8ToB64(u8) {
    var s = '';
    for (var i = 0; i < u8.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }

  function b64ToU8(b64) {
    var bin = atob(b64 || '');
    var u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i) & 0xff;
    return u;
  }

  function fullUuid(u) {
    u = String(u || '').toLowerCase();
    if (u.length === 4) return '0000' + u + '-0000-1000-8000-00805f9b34fb';
    if (u.length === 8) return u + '-0000-1000-8000-00805f9b34fb';
    return u;
  }

  function Emitter() { this._l = {}; }
  Emitter.prototype.addEventListener = function (type, fn) {
    if (!fn) return;
    (this._l[type] = this._l[type] || []).push(fn);
  };
  Emitter.prototype.removeEventListener = function (type, fn) {
    var a = this._l[type];
    if (!a) return;
    var i = a.indexOf(fn);
    if (i >= 0) a.splice(i, 1);
  };
  Emitter.prototype._fire = function (type, ev) {
    var a = (this._l[type] || []).slice();
    ev = ev || {};
    if (!ev.target) ev.target = this;
    ev.type = type;
    for (var i = 0; i < a.length; i++) {
      try { a[i].call(this, ev); } catch (e) { if (window.console) console.error(e); }
    }
  };

  /* ---------------- Web-Bluetooth-Objekte ---------------- */

  function Characteristic(dev, svcUuid, info) {
    Emitter.call(this);
    this._dev = dev;
    this._svc = fullUuid(svcUuid);
    this.uuid = fullUuid(info.uuid);
    this.service = { uuid: this._svc };
    var p = info.properties || {};
    this.properties = {
      broadcast: !!p.broadcast,
      read: !!p.read,
      writeWithoutResponse: !!p.writeWithoutResponse,
      write: !!p.write,
      notify: !!p.notify,
      indicate: !!p.indicate,
      authenticatedSignedWrites: !!p.authenticatedSignedWrites,
      reliableWrite: false,
      writableAuxiliaries: false
    };
    this.value = null;
    this.maxWriteWithoutResponse = info.maxWriteWithoutResponse || 20;
  }
  Characteristic.prototype = Object.create(Emitter.prototype);
  Characteristic.prototype.constructor = Characteristic;
  Characteristic.prototype._key = function () {
    return this._dev.id + '|' + this._svc + '|' + this.uuid;
  };
  Characteristic.prototype._write = function (u8, mode) {
    var data;
    if (u8 instanceof Uint8Array) data = u8;
    else if (ArrayBuffer.isView(u8)) data = new Uint8Array(u8.buffer, u8.byteOffset, u8.byteLength);
    else if (u8 instanceof ArrayBuffer) data = new Uint8Array(u8);
    else data = Uint8Array.from(u8 || []);
    return post('write', {
      id: this._dev.id,
      service: this._svc,
      char: this.uuid,
      mode: mode,
      data: u8ToB64(data)
    }).then(function () { return undefined; });
  };
  Characteristic.prototype.writeValue = function (u8) {
    return this._write(u8, this.properties.write ? 'with' : 'without');
  };
  Characteristic.prototype.writeValueWithResponse = function (u8) {
    return this._write(u8, 'with');
  };
  Characteristic.prototype.writeValueWithoutResponse = function (u8) {
    return this._write(u8, 'without');
  };
  Characteristic.prototype.startNotifications = function () {
    var self = this;
    notifyChars[this._key()] = this;
    return post('notify', { id: this._dev.id, service: this._svc, char: this.uuid, enable: true }).catch(function (e) {
      delete notifyChars[self._key()];
      throw e;
    }).then(function () { return self; });
  };
  Characteristic.prototype.stopNotifications = function () {
    var self = this;
    delete notifyChars[this._key()];
    return post('notify', { id: this._dev.id, service: this._svc, char: this.uuid, enable: false }).then(function () { return self; });
  };

  function Service(dev, info) {
    var svcUuid = fullUuid(info.uuid);
    this._dev = dev;
    this.uuid = svcUuid;
    this.isPrimary = true;
    this._chars = (info.characteristics || []).map(function (c) {
      return new Characteristic(dev, svcUuid, c);
    });
  }
  Service.prototype.getCharacteristics = function () {
    return Promise.resolve(this._chars.slice());
  };

  function Device(info) {
    Emitter.call(this);
    var self = this;
    this.id = info.id;
    this.name = info.name || '';
    this._connected = false;
    this._services = null;
    this.gatt = {
      get connected() { return !!self._connected; },
      connect: function () {
        return post('connect', { id: self.id }).then(function (res) {
          if (res.name) self.name = res.name;
          self._connected = true;
          self._services = (res.services || []).map(function (s) { return new Service(self, s); });
          return {
            connected: true,
            device: self,
            getPrimaryServices: function () { return Promise.resolve(self._services.slice()); },
            getPrimaryService: function (uuid) {
              var want = fullUuid(uuid);
              var hit = self._services.filter(function (s) { return s.uuid === want; })[0];
              return hit ? Promise.resolve(hit) : Promise.reject(makeError({ name: 'NotFoundError', message: 'Dienst nicht gefunden' }));
            },
            disconnect: function () { return self.gatt.disconnect(); }
          };
        }, function (err) {
          self._connected = false;
          throw err;
        });
      },
      disconnect: function () {
        self._connected = false;
        return post('disconnect', { id: self.id }).then(function () {}, function () {});
      }
    };
  }
  Device.prototype = Object.create(Emitter.prototype);
  Device.prototype.constructor = Device;

  var bluetooth = {
    requestDevice: function (opts) {
      opts = opts || {};
      var prefixes = [];
      var hasFilters = false;
      if (opts.filters && opts.filters.length) {
        hasFilters = true;
        opts.filters.forEach(function (f) {
          if (f && f.namePrefix) prefixes.push(String(f.namePrefix));
        });
      }
      var all = !!opts.acceptAllDevices || !hasFilters;
      return post('requestDevice', { all: all, prefixes: prefixes }).then(function (res) {
        var dev = devices[res.id];
        if (!dev) dev = devices[res.id] = new Device(res);
        if (res.name) dev.name = res.name;
        return dev;
      });
    },
    getAvailability: function () { return Promise.resolve(true); }
  };
  try {
    Object.defineProperty(navigator, 'bluetooth', { value: bluetooth, configurable: true, enumerable: true });
  } catch (e) {
    try { navigator.bluetooth = bluetooth; } catch (e2) { /* egal */ }
  }

  /* ---------------- Rückrufe aus der App ---------------- */

  window.__x3rideNativeReply = function (msg) {
    if (!msg || !msg.id) return;
    var p = pending[msg.id];
    if (!p) return;
    delete pending[msg.id];
    if (msg.ok) p.resolve(msg.result || {});
    else p.reject(makeError(msg.error));
  };

  window.__x3rideNativeEvent = function (name, data) {
    data = data || {};
    if (name === 'disconnected') {
      var dev = devices[data.id];
      if (!dev) return;
      dev._connected = false;
      dev._services = null;
      dev._fire('gattserverdisconnected', { target: dev });
      return;
    }
    if (name === 'notification') {
      var key = data.id + '|' + fullUuid(data.service) + '|' + fullUuid(data.char);
      var ch = notifyChars[key];
      if (!ch) return;
      var bytes = b64ToU8(data.data);
      ch.value = new DataView(bytes.buffer);
      ch._fire('characteristicvaluechanged', { target: ch });
    }
  };

  /* ---------------- Export-Dateien über das Teilen-Menü ---------------- */

  document.addEventListener('click', function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[download]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (href.indexOf('blob:') !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    var name = a.getAttribute('download') || 'x3ride-datei';
    fetch(href).then(function (r) { return r.blob(); }).then(function (blob) {
      return new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload = function () {
          var s = String(fr.result || '');
          var i = s.indexOf(',');
          resolve({ name: name, mime: blob.type || 'application/octet-stream', data: i >= 0 ? s.slice(i + 1) : '' });
        };
        fr.onerror = function () { reject(fr.error || new Error('Datei nicht lesbar')); };
        fr.readAsDataURL(blob);
      });
    }).then(function (payload) {
      return post('save', payload);
    }).catch(function (e) {
      if (window.console) console.error('X3RIDE Speichern:', e);
    });
  }, true);
})();
