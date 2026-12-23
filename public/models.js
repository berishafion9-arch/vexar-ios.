'use strict';

/* VEXAR — Modell-Registry.
 * Max G3: Encryption2-Sitzung (Ziel VCU 0x16), Protokoll aus offener Doku.
 * ZT3 Pro und F3 Pro: X3-Familie mit klassischem 5A-A5-Rahmen im Klartext
 * (SHU-Modellkonfiguration zt3.json: VCU 0x16, MCU 0x02, BLE 0x04; Register
 * 0x17 VCU, 0x18 MCU, 0x19 BMS, 0x01 BLE). Schreiben bleibt gesperrt;
 * Firmware geht nur über den geprüften IAP-Ablauf im Firmware-Tab.
 * E3 bleibt ein klassischer Leseversuch mit alten Registern.
 */
(function () {
  var CLASSIC_METRICS = {
    speed: { reg: 0x26, len: 2, scale: 0.1, digits: 1, signed: true },
    batt: { reg: 0x22, len: 2, scale: 1, digits: 0 },
    range: { reg: 0x25, len: 2, scale: 0.01, digits: 1, signed: true },
    temp: { reg: 0x3e, len: 2, scale: 0.1, digits: 1, signed: true },
    odo: { reg: 0x29, len: 4, scale: 0.001, digits: 1 },
    err: { reg: 0x1b, len: 2 },
  };

  function classicModel(id, name, short) {
    return {
      id: id, name: name, short: short,
      protocol: 'classic', verified: false,
      metrics: CLASSIC_METRICS,
      pollKeys: ['batt', 'speed', 'range', 'temp', 'odo', 'err'],
      fw: { mcu: 0x1a, vcu: 0x67 },
      serial: { reg: 0x10, len: 14 },
      modes: [],
      settings: {},
      features: {},
      caps: { tune: false, raw: false, lights: false, lock: false, flash: false },
    };
  }

  /* X3-Modelle mit klassischem 5A-A5-Rahmen (ZT3 Pro, F3 Pro). Register aus der
     SHU-Modellkonfiguration (zt3.json) und dem öffentlichen Protokollstand:
     gelesen wird am VCU-Ziel 0x16; BLE-Version am Ziel 0x04, Register 0x01.
     Tune nutzt dieselben Register wie der Max G3 (Hydra: "G3 / ZT3 Protokoll",
     G3_REG/G3_FLAGS für G3, ZT3 und F3). An F3 Pro und ZT3 Pro nicht getestet,
     darum steht in der Anzeige überall "angenommen". Geschrieben wird im
     Klartext (Befehl 0x02) und jeder Wert danach zurückgelesen. */
  function x3ClassicModel(id, name, short, match) {
    return {
      id: id, name: name, short: short,
      protocol: 'classic', x3: true, verified: false,
      match: match,
      metrics: CLASSIC_METRICS,
      pollKeys: ['batt', 'speed', 'range', 'temp', 'odo', 'err'],
      fw: { mcu: 0x18, vcu: 0x17, bms: 0x19, ble: 0x01 },
      serial: { reg: 0x10, len: 14 },
      modes: [],
      settings: {
        limit1: { reg: 0x47, status: 'assumed' },
        limit2: { reg: 0x48, status: 'assumed' },
        kers: { reg: 0x70, status: 'assumed' },
        tail: { reg: 0x5d, status: 'assumed' },
      },
      limitLabels: ['tune.limit1.g3', 'tune.limit2.g3'],
      features: {
        frontLight: false,
        tailLight: true,
        brakeLight: false,
        indicators: false,
        autoLight: false,
        accel: false,
        customMode: false,
        cruise: false,
        lock: false,
      },
      caps: { tune: true, raw: false, lights: false, lock: false, flash: true },
    };
  }

  window.X3Models = {
    g3: {
      id: 'g3',
      name: 'Segway Max G3',
      short: 'Max G3',
      protocol: 'g3',
      verified: true,
      match: /^1CG|^03S/i,
      metrics: {
        speed: { reg: 0x57, len: 2, scale: 0.1, digits: 1 },
        batt: { reg: 0x55, len: 2, scale: 1, digits: 0 },
        range: { reg: 0x5f, len: 2, scale: 0.01, digits: 1 },
        temp: { reg: 0x6b, len: 2, scale: 0.1, digits: 1 },
        odo: { reg: 0x62, len: 4, scale: 0.1, digits: 1 },
        mode: { reg: 0x5a, len: 2 },
        err: { reg: 0x58, len: 2 },
      },
      pollKeys: ['batt', 'speed', 'range', 'temp', 'odo', 'mode', 'err'],
      /* Max G3 (N-SAK-Referenz): MCU = Spiegel 0x18 am VCU, VCU = 0x17 am VCU,
         BMS = 0x19 am VCU, BLE = 0x01 am BLE-Ziel 0x04. */
      fw: { mcu: 0x18, vcu: 0x17, bms: 0x19, ble: 0x01 },
      serial: { reg: 0x10, len: 14 },
      modes: [
        { v: 1, key: 'mode.walk' },
        { v: 2, key: 'mode.eco' },
        { v: 3, key: 'mode.sport' },
        { v: 5, key: 'mode.drive' },
      ],
      /* status: verified = am G3 gelesen und geprüft,
         assumed = Register aus verwandter Baureihe, erst lesen, dann schreiben */
      settings: {
        limit1: { reg: 0x47, status: 'assumed' },
        limit2: { reg: 0x48, status: 'assumed' },
        mode: { reg: 0x5a, status: 'verified' },
        kers: { reg: 0x70, status: 'assumed' },
        tail: { reg: 0x5d, status: 'assumed' },
      },
      limitLabels: ['tune.limit1.g3', 'tune.limit2.g3'],
      features: {
        frontLight: false,
        tailLight: true,
        brakeLight: false,
        indicators: false,
        autoLight: false,
        accel: false,
        customMode: false,
        cruise: false,
        lock: false,
      },
      /* Flash: MCU, VCU und BLE mit SHA-256-geprüften Paketen (siehe flashpkg.js). */
      caps: { tune: true, raw: true, lights: true, lock: false, flash: true },
    },
    zt3: x3ClassicModel('zt3', 'Segway ZT3 Pro', 'ZT3 Pro', /^1K1/i),
    f3: x3ClassicModel('f3', 'Segway F3 Pro', 'F3 Pro', /^1EF/i),
    e3: classicModel('e3', 'Segway E3', 'E3'),
  };
})();
