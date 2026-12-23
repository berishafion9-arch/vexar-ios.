'use strict';

/* VEXAR — Custom-BLE-Import, nur Max G3.
 * Prüft eine eigene/angepasste BLE-/Display-Firmware (ZIP mit info.json + FIRM.bin)
 * lokal, bevor sie über den vorhandenen BLE-Weg (IAP v2, BLE High-Density) geflasht wird.
 * Kein Upload, keine erfundenen Daten. Alle Prüfungen sind an der Stock-Datei
 * g3-BLE-0.4.5 (get.cfw.sh) abgelesen:
 *   - ZIP-Aufbau: nur info.json und FIRM.bin (kein FIRM.bin.enc, keine weiteren Dateien)
 *   - info.json: schemaVersion 2, firmware.type = ble, models = nur g3, compatible enthält g3_BLE
 *   - MD5 in info.json = MD5(FIRM.bin)
 *   - RAW4TFT-Container: Magic "RAW4TFT", Nutzdaten-Offset 1024 (Feld 0x18),
 *     Nutzdaten-Länge (Feld 0x0C) = Dateiende - Offset, Länge = 1.845.164 Byte
 *     (Gesamtdatei 1.846.188 Byte = Stock Max G3 BLE 0.4.5)
 *   - MD5 der Nutzdaten = 16 Byte im Header ab 0x1C
 * F3 Pro und ZT3 Pro werden abgelehnt: models/board passen dort nicht.
 * Nicht im Firmware-Katalog, nicht von Segway signiert, nicht am echten Roller getestet.
 */
(function (global) {
  var LIMIT = { zip: 4 * 1024 * 1024, fw: 3 * 1024 * 1024, json: 64 * 1024 };
  var HEADER_SIZE = 1024;
  var PAYLOAD_SIZE = 1845164;   /* Stock Max G3 BLE 0.4.5, Nutzdaten */
  var FILE_SIZE = HEADER_SIZE + PAYLOAD_SIZE; /* 1.846.188 Byte */
  var MAGIC = 'RAW4TFT';

  function hex(buf) {
    var b = new Uint8Array(buf);
    var s = '';
    for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return s;
  }

  function u32(bytes, off) {
    return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
  }

  function md5Hex(bytes) {
    var iap = global.X3IAP;
    return iap && iap.md5Hex ? iap.md5Hex(bytes) : null;
  }

  async function sha256Hex(bytes) {
    var pkg = global.X3FlashPkg;
    return pkg && pkg.sha256Hex ? pkg.sha256Hex(bytes) : null;
  }

  function check(k, s) { return { k: k, s: s }; }

  /* Liefert immer { ok, error, checks, ... } zurück. checks: ok | fail | na. */
  async function analyze(name, input) {
    var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    var base = {
      name: name || 'custom-ble.zip', size: bytes.length, kind: 'zip',
      sha256: null, fwSize: null, fwSha: null, md5: null,
      checks: [
        check('zip', 'na'), check('g3', 'na'), check('type', 'na'), check('board', 'na'),
        check('md5', 'na'), check('raw', 'na'), check('hdr', 'na'), check('size', 'na'), check('payload', 'na'),
      ],
    };
    function set(k, s) {
      for (var i = 0; i < base.checks.length; i++) if (base.checks[i].k === k) base.checks[i].s = s;
    }
    function fail(code) {
      return Object.assign({ ok: false, error: code }, base);
    }
    function done(pkg) {
      return Object.assign(pkg, { ok: true, error: null }, base, { checks: base.checks });
    }

    if (bytes.length > LIMIT.zip) return fail('tooBig');
    if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4B) return fail('zipInvalid');
    var pkgMod = global.X3FlashPkg;
    if (!pkgMod || !pkgMod._readZip) return fail('zipInvalid');
    var entries;
    try { entries = await pkgMod._readZip(bytes); } catch (e) { return fail('zipInvalid'); }
    if (!entries || typeof entries !== 'object') return fail('zipInvalid');
    var names = Object.keys(entries);
    if (entries['FIRM.bin.enc']) return fail('encOnly');
    if (!entries['info.json'] || !entries['FIRM.bin']) return fail('noFiles');
    for (var i = 0; i < names.length; i++) {
      if (names[i] !== 'info.json' && names[i] !== 'FIRM.bin') return fail('extraFile');
    }
    var infoBytes = entries['info.json'];
    var fw = entries['FIRM.bin'];
    if (infoBytes.length > LIMIT.json || fw.length > LIMIT.fw) return fail('metaInvalid');
    base.fwSize = fw.length;
    set('zip', 'ok');

    var meta;
    try { meta = JSON.parse(new TextDecoder('utf-8').decode(infoBytes)); } catch (e) { return fail('metaInvalid'); }
    if (!meta || meta.schemaVersion !== 2 || !meta.firmware || typeof meta.firmware !== 'object' || Array.isArray(meta.firmware)) {
      return fail('metaInvalid');
    }
    var mf = meta.firmware;

    /* Nur Max G3: models muss genau ["g3"] sein (F3 Pro / ZT3 Pro gesperrt). */
    var models = Array.isArray(mf.models) ? mf.models : [];
    var onlyG3 = models.length === 1 && String(models[0]).toLowerCase() === 'g3';
    set('g3', onlyG3 ? 'ok' : 'fail');
    if (!onlyG3) return fail('wrongModel');

    var isBle = String(mf.type || '').toLowerCase() === 'ble';
    set('type', isBle ? 'ok' : 'fail');
    if (!isBle) return fail('wrongType');

    var compat = Array.isArray(mf.compatible) ? mf.compatible : [];
    var boardOk = compat.indexOf('g3_BLE') >= 0;
    set('board', boardOk ? 'ok' : 'fail');
    if (!boardOk) return fail('board');

    if (typeof mf.md5 !== 'string' || !/^[0-9a-fA-F]{32}$/.test(mf.md5)) return fail('metaInvalid');
    var fwMd5 = md5Hex(fw);
    if (!fwMd5) return fail('metaInvalid');
    base.md5 = fwMd5;
    var md5Ok = fwMd5 === mf.md5.toLowerCase();
    set('md5', md5Ok ? 'ok' : 'fail');
    if (!md5Ok) return fail('md5');

    /* RAW4TFT-Container. */
    var magic = '';
    for (var m = 0; m < MAGIC.length && m < fw.length; m++) magic += String.fromCharCode(fw[m]);
    var magicOk = magic === MAGIC;
    set('raw', magicOk ? 'ok' : 'fail');
    if (!magicOk) return fail('rawMagic');

    if (fw.length < 0x30) { set('hdr', 'fail'); return fail('rawHdr'); }
    var off = u32(fw, 0x18);
    var plen = u32(fw, 0x0C);
    var hdrOk = off === HEADER_SIZE && plen > 0 && off + plen === fw.length;
    set('hdr', hdrOk ? 'ok' : 'fail');
    if (!hdrOk) return fail('rawHdr');

    /* Größe: muss zur Stock-Basis Max G3 BLE 0.4.5 passen (gleiches Speicherlayout). */
    var sizeOk = fw.length === FILE_SIZE && plen === PAYLOAD_SIZE;
    set('size', sizeOk ? 'ok' : 'fail');
    if (!sizeOk) return fail('rawSize');

    var payload = fw.subarray(off, off + plen);
    var payloadMd5 = md5Hex(payload);
    var hdrMd5 = hex(fw.subarray(0x1C, 0x2C));
    var payloadOk = !!payloadMd5 && payloadMd5 === hdrMd5;
    set('payload', payloadOk ? 'ok' : 'fail');
    if (!payloadOk) return fail('rawMd5');

    var zipSha = await sha256Hex(bytes);
    var fwSha = await sha256Hex(fw);
    base.sha256 = zipSha;
    base.fwSha = fwSha;

    var baseVer = String(mf.displayName == null ? '0.4.5' : mf.displayName);
    return done({
      kind: 'zip', customBle: true, comp: 'BLE', type: 'BLE', model: 'g3', board: 'g3_BLE',
      flags: [], gen: 'tea', cipher: 'TEA',
      version: baseVer + ' (Custom)', baseVersion: baseVer,
      size: bytes.length, fwSize: fw.length, md5: fwMd5,
      fw: fw.slice(), entry: null, flashable: true, blockReason: null,
      info: { displayName: baseVer, type: 'BLE', model: 'g3', board: 'g3_BLE', md5: fwMd5 },
    });
  }

  global.X3BleCustom = { analyze: analyze, LIMIT: LIMIT, FILE_SIZE: FILE_SIZE, PAYLOAD_SIZE: PAYLOAD_SIZE, HEADER_SIZE: HEADER_SIZE };
})(window);
