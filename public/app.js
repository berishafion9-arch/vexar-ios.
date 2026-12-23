'use strict';

/* VEXAR — Oberfläche und Abläufe. Bluetooth liegt in bt.js, Modelle in models.js. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var bt = window.X3BT;
  var M = window.X3Models;

  /* ---------------- Lokale Daten ---------------- */
  var LS = {
    get: function (k, d) {
      try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; }
    },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* voll/gesperrt */ } },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) { /* egal */ } },
  };

  var lang = 'de';
  var deSnap = {};
  var errs = [];
  var trips = [];
  var fwSeen = [];
  var pairing = false;
  var diagBusy = false;

  var gps = {
    active: false, watch: null, pos: null, center: null, zoom: 16, follow: true,
    tiles: {}, trip: null, badge: '', drag: null, lastDraw: 0, raf: 0,
  };
  var blog = [];
  var wasConnected = false;
  var fwFiles = [];
  var origLog = [];
  var connHist = [];
  var lastFwAnalysis = null;
  var lastFlashPkg = null;
  var fwFlash = { active: false, phase: '', pct: 0, page: 0, pages: 0, result: null, error: null, direct: false };
  var mcuKeyBusy = false;
  var mcuKeyState = '';
  var vcuKeyState = '';
  var keyReadBusy = false;
  var keyReadState = '';
  var readVcuKeyInfo = null;
  var readMcuKeyInfo = null;
  var flashExportState = '';
  var unlockSnBusy = false;
  var unlockSnState = '';
  var unlockSelModel = null;
  var vcuUnlockBusy = false;
  var vcuUnlockState = '';
  var vcuGateInfo = null;
  var vcuUidHex = '';
  var libFilter = null;
  var selectedLibId = null;
  var libCache = {};
  var libLoading = null;
  var libNotice = '';
  var libModelSeen = null;
  var lastReport = '';
  var lastConnError = null;

  /* ---------------- Sprache ---------------- */
  function snapshotDe() {
    var els = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < els.length; i++) {
      deSnap[els[i].getAttribute('data-i18n')] = els[i].textContent;
    }
  }

  function T(key, vars) {
    var s;
    if (lang === 'en') s = (window.X3EN && window.X3EN[key]) || (window.X3TXT.en && window.X3TXT.en[key]);
    else s = deSnap[key] || (window.X3TXT.de && window.X3TXT.de[key]);
    if (!s) s = key;
    if (vars) {
      s = s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] == null ? m : vars[k]; });
    }
    return s;
  }

  function applyLang() {
    document.documentElement.lang = lang;
    var els = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < els.length; i++) {
      els[i].textContent = T(els[i].getAttribute('data-i18n'));
    }
    $('setLang').value = lang;
  }

  function txt(id, v) { var el = $(id); if (el) el.textContent = v; }

  function fmt(v, digits) {
    if (v == null || isNaN(v)) return '–';
    return Number(v).toLocaleString(lang === 'en' ? 'en-US' : 'de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* ---------------- Modell-Zugriff ---------------- */
  function activeId() {
    if (bt.state.connected && bt.state.modelId) return bt.state.modelId;
    var v = $('modelSel').value;
    return v === 'auto' ? 'g3' : v;
  }

  function model() {
    var id = activeId();
    return (id && M[id]) ? M[id] : null;
  }

  function modelName() {
    if (bt.state.connected && !bt.state.modelId) return T('unknownModel');
    var m = model();
    return m ? m.name : T('unknownModel');
  }

  function connectedModel() {
    if (!bt.state.connected) return null;
    return bt.state.modelId && M[bt.state.modelId] ? M[bt.state.modelId] : null;
  }

  /* Modell aus der Seriennummer (nur die belegten Muster aus models.js). */
  function modelBySn(sn) {
    var v = String(sn || '').toUpperCase();
    if (!v || !M) return '';
    for (var id in M) {
      var mm = M[id] && M[id].match;
      if (mm && mm.test(v)) return id;
    }
    return '';
  }

  function modeLabel(raw, key) {
    if (raw == null) return '–';
    return key ? T(key) : T('mode.unknown');
  }

  /* ---------------- Log und Fehler ---------------- */
  function timeStr(d, withSeconds) {
    var o = { hour: '2-digit', minute: '2-digit' };
    if (withSeconds !== false) o.second = '2-digit';
    return d.toLocaleTimeString(lang === 'en' ? 'en-GB' : 'de-DE', o);
  }

  function log(kind, text) {
    var el = $('log');
    var t = timeStr(new Date());
    var mark = kind === 'tx' ? '→' : kind === 'rx' ? '←' : kind === 'err' ? '!' : '·';
    var lineText = '[' + t + '] ' + mark + ' ' + text;
    if (el) {
      var line = document.createElement('div');
      line.className = kind;
      line.textContent = lineText;
      el.appendChild(line);
      while (el.children.length > 300) el.removeChild(el.firstChild);
      el.scrollTop = el.scrollHeight;
    }
    blog.push(lineText);
    if (blog.length > 200) blog.shift();
    if (kind === 'err') {
      errs.push({ t: t, text: text });
      if (errs.length > 30) errs.shift();
      renderErrLog();
    }
    renderBtDiag();
  }

  function setNa(id, text, ok) {
    var el = $(id);
    if (!el) return;
    el.textContent = ok ? text : T('na');
    el.className = ok ? '' : 'na';
  }

  function renderErrLog() {
    var el = $('errLog');
    if (!el) return;
    if (!errs.length) {
      el.innerHTML = '<li class="ok"><span>' + esc(T('diag.nolog')) + '</span></li>';
      return;
    }
    var html = '';
    for (var i = errs.length - 1; i >= 0; i--) {
      html += '<li class="no"><span>' + esc(errs[i].text) + '</span><b>' + esc(errs[i].t) + '</b></li>';
    }
    el.innerHTML = html;
  }

  function renderBtDiag() {
    var s = bt.state;
    if (!$('bdName')) return;
    txt('bdName', s.deviceName || T('na'));
    txt('bdId', s.device && s.device.id ? s.device.id : T('na'));
    txt('bdSvc', s.service || T('na'));
    txt('bdState', s.connected ? T(s.demo ? 'st.demo' : 'st.on') : (s.busy ? T('st.busy') : T('st.off')));
    txt('bdPair', s.pairState && s.pairState !== 'idle' ? T('pair.st.' + s.pairState) : T('pair.st.idle'));
    txt('bdRtt', s.rttAvg == null ? T('na') : s.rttAvg + ' ms');
    txt('bdFrames', String(s.frames));
    txt('bdLastRx', s.lastRx ? timeStr(new Date(s.lastRx)) : T('na'));
    txt('bdErr', String(s.errors));

    var hasValues = Object.keys(s.values).length > 0;
    var checks = [
      { k: 'search', ok: !!s.deviceName },
      { k: 'conn', ok: !!s.connected },
      { k: 'pair', ok: s.protocol === 'g3' ? s.pairState === 'paired' : !!s.connected },
      { k: 'svc', ok: !!s.service },
      { k: 'serial', ok: !!s.serial },
      { k: 'fw', ok: !!(s.fw.mcu || s.fw.vcu) },
      { k: 'values', ok: hasValues },
      { k: 'write', ok: false, unsup: true },
    ];
    var html = '';
    checks.forEach(function (c) {
      var badge = c.unsup
        ? '<b class="badge no">' + esc(T('badge.unsup')) + '</b>'
        : '<b class="badge ' + (c.ok ? 'ok' : 'no') + '">' + esc(T(c.ok ? 'bd.works' : 'bd.noworks')) + '</b>';
      html += '<li class="' + (c.ok ? 'ok' : 'no') + '"><span>' + esc(T('bd.c.' + c.k)) + '</span>' + badge + '</li>';
    });
    $('bdChecks').innerHTML = html;
    $('bdLog').textContent = blog.join('\n');
    $('bdLog').scrollTop = $('bdLog').scrollHeight;
  }

  function showError(title, text) {
    /* Rote Fehlerbox ist ausgeblendet. Fehler stehen weiter im Log und in der Historie. */
    try { console.warn(title + ': ' + text); } catch (e) { /* egal */ }
  }

  function clearError() { var b = $('errBox'); if (b) b.hidden = true; }

  /* ---------------- Umgebung ---------------- */
  function browserName() {
    var ua = navigator.userAgent;
    if (/Bluefy/i.test(ua)) return 'Bluefy';
    if (/SamsungBrowser/i.test(ua)) return 'Samsung Internet';
    if (/Edg\//.test(ua)) return 'Edge';
    if (/CriOS/.test(ua)) return 'Chrome (iOS)';
    if (/OPR\/|Opera/.test(ua)) return 'Opera';
    if (/Chrome/.test(ua)) return 'Chrome';
    if (/Firefox/.test(ua)) return 'Firefox';
    if (/Safari/.test(ua)) return 'Safari';
    return 'unbekannt';
  }

  function isIOS() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function checkEnv() {
    var hasBt = !!(navigator.bluetooth && navigator.bluetooth.requestDevice);
    var secure = location.protocol === 'https:' || location.hostname === 'localhost';
    var framed = window.self !== window.top;
    var browser = browserName();
    var bluefy = browser === 'Bluefy';

    function set(id, text, ok) {
      var el = $(id);
      if (!el) return;
      el.textContent = text;
      el.className = ok ? 'ok' : 'bad';
    }
    set('envBt', hasBt ? 'ja' : 'nein', hasBt);
    set('envHttps', secure ? 'ja' : 'nein', secure);
    set('envFrame', framed ? 'ja' : 'nein', !framed);
    set('envBluefy', bluefy ? 'ja' : 'nein', bluefy);
    set('envBrowser', browser, hasBt);

    var verdict;
    if (framed) verdict = T('env.v.frame');
    else if (!secure) verdict = T('env.v.https');
    else if (hasBt) verdict = T('env.v.ok');
    else if (bluefy) verdict = T('env.v.bluefy');
    else if (isIOS() && browser === 'Safari') verdict = T('env.v.safari');
    else if (browser === 'Samsung Internet') verdict = T('env.v.samsung');
    else if (browser === 'Firefox') verdict = T('env.v.firefox');
    else verdict = T('env.v.other');
    txt('envVerdict', verdict);
    return hasBt;
  }

  function errorText(err) {
    var code = err && err.code;
    var name = err && err.name;
    if (code === 'NO_DEVICE') return T('err.noDevice');
    if (code === 'NO_HANDSHAKE') return T('err.noHandshake');
    if (code === 'NO_PAIR') return T('err.noPair');
    if (name === 'NotFoundError') return T('err.notfound');
    if (name === 'SecurityError' || name === 'NotAllowedError') return T('err.denied');
    if (name === 'NotSupportedError') return T('err.unsupported');
    if (name === 'NetworkError') return T('err.network');
    if (name === 'InvalidStateError') return T('err.busy');
    return T('err.generic', { m: err && err.message ? err.message : String(err) });
  }

  /* ---------------- Anzeigen: Kopf, Verbindung ---------------- */
  function renderStatus() {
    var s = bt.state;
    var chip = $('btChip');
    var txtEl = $('btChipText');
    chip.className = 'chip';
    if (s.flashing) {
      chip.classList.add('pair');
      txtEl.textContent = T('flash.running');
    } else if (pairing) {
      chip.classList.add('pair');
      txtEl.textContent = T('st.pair');
    } else if (s.connected) {
      chip.classList.add('on');
      txtEl.textContent = s.demo ? T('st.demo') : T('st.on');
    } else if (s.busy) {
      txtEl.textContent = T('st.busy');
    } else {
      txtEl.textContent = T('st.off');
    }
    $('btnConnect').disabled = s.connected || s.busy;
    $('btnDisconnect').disabled = !s.connected || s.busy || s.flashing;

    txt('devName', s.deviceName || '–');
    txt('devModel', modelName());
    var m = connectedModel() || model();
    txt('devProto', m ? T(m.protocol === 'g3' ? 'prov.g3' : 'prov.classic') : '–');
    txt('devSerial', s.serial || '–');
    txt('devSvc', s.service || '–');

    var q;
    if (!s.connected) q = T('q.none');
    else if (s.rttAvg == null) q = T('q.none');
    else if (s.rttAvg < 250) q = T('q.good');
    else if (s.rttAvg < 700) q = T('q.mid');
    else q = T('q.bad');
    txt('qState', q);
    $('qState').className = s.connected && s.rttAvg != null ? (s.rttAvg < 250 ? 'ok' : (s.rttAvg < 700 ? '' : 'bad')) : '';
    txt('qRtt', s.rttAvg == null ? '–' : s.rttAvg + ' ms');
    txt('qErr', String(s.errors));

    txt('hModel', modelName());
    txt('dBtState', s.connected ? T(s.demo ? 'st.demo' : 'st.on') : T('st.off'));
  }

  /* ---------------- Anzeigen: Werte ---------------- */
  function renderValues() {
    var v = bt.state.values;
    var s = bt.state;
    var m = model();

    setNa('dSpeed', fmt(Math.max(0, v.speed == null ? 0 : v.speed), 1), v.speed != null);
    setNa('dBatt', v.batt == null ? '' : String(Math.round(v.batt)), v.batt != null);
    $('dBattFill').style.width = (v.batt == null ? 0 : Math.max(0, Math.min(100, v.batt))) + '%';
    setNa('dRange', fmt(v.range, m && m.metrics.range ? m.metrics.range.digits : 1), v.range != null);
    setNa('dTempMotor', fmt(v.temp, 1), v.temp != null);
    setNa('dTempCtrl', '', false);
    setNa('dOdo', fmt(v.odo, 1), v.odo != null);
    setNa('dDay', todayStats().dist.toFixed(1), true);
    setNa('dMode', v.modeRaw == null ? '' : modeLabel(v.modeRaw, v.modeKey), v.modeRaw != null);
    setNa('dModel', modelName(), true);
    setNa('dFw', s.fw.mcu || '', !!s.fw.mcu);
    setNa('dFwVcu', s.fw.vcu || '', !!s.fw.vcu);
    /* Spannung: kein belegtes Register, darum immer „Nicht verfügbar“. */
    setNa('dBattVolt', '', false);
    var dc = $('dConn');
    if (dc) {
      dc.textContent = s.connected ? T(s.demo ? 'st.demo' : 'st.on') : T('st.off');
      dc.className = s.connected ? 'conn-on' : 'na';
    }
    txt('dFrames', String(s.frames));

    setNa('hBatt', v.batt == null ? '' : String(Math.round(v.batt)), v.batt != null);
    setNa('hSpeed', fmt(Math.max(0, v.speed == null ? 0 : v.speed), 1), v.speed != null);
    setNa('hOdo', fmt(v.odo, 1), v.odo != null);
    setNa('hFw', s.fw.mcu || '', !!s.fw.mcu);

    /* Roller-Daten auf Home: direkt aus dem gelesenen Zustand.
       Ohne Verbindung bleiben die Felder leer (keine alten Werte eines anderen Rollers). */
    var live = !!s.connected;
    setNa('homeLiveMcu', s.fw.mcu || '', live && !!s.fw.mcu);
    setNa('homeLiveVcu', s.fw.vcu || '', live && !!s.fw.vcu);
    setNa('homeLiveBle', s.fw.ble || '', live && !!s.fw.ble);

    /* Motor-Seite: dieselben echten Werte wie im Dashboard. */
    [['dSpeed','motSpeed'],['dMode','motMode'],['dTempMotor','motTempMotor'],['dTempCtrl','motTempCtrl'],['dBatt','motBatt'],['dBattVolt','motBattVolt']].forEach(function (pair) {
      var src = $(pair[0]), dst = $(pair[1]);
      if (!src || !dst) return;
      dst.textContent = src.textContent;
      dst.className = src.className;
    });
    setNa('homeLiveBms', s.fw.bms || '', live && !!s.fw.bms);
    setNa('homeLiveOdo', fmt(v.odo, 1), live && v.odo != null);
    setNa('homeLiveSerial', s.serial || '', live && !!s.serial);
    /* Region = erste 4 Zeichen der Seriennummer, Name aus der Regionstabelle
       (wie im Unlock-Tab). Ohne Verbindung leer. */
    var regTxt = '';
    if (live && s.serial) {
      var regSn = snClean(s.serial);
      var regId = (s.modelId && M[s.modelId]) ? s.modelId : modelBySn(s.serial);
      var regCode = regSn.length >= 4 ? regSn.slice(0, 4) : '';
      var regInfo = regCode ? regionEntry(regId, regCode) : null;
      if (regCode) regTxt = regCode + (regInfo ? ' · ' + regionText(regInfo) : '');
    }
    setNa('homeLiveRegion', regTxt, !!regTxt);
    var liveState = $('homeLiveState');
    if (liveState) {
      if (!s.connected) { liveState.textContent = T('home.liveOff'); liveState.className = 'livestate off'; }
      else if (s.demo) { liveState.textContent = T('home.liveDemo'); liveState.className = 'livestate on'; }
      else if (s.fw.mcu || s.fw.vcu || s.fw.ble || s.fw.bms) { liveState.textContent = T('home.liveOn'); liveState.className = 'livestate on'; }
      else { liveState.textContent = T('home.liveWait'); liveState.className = 'livestate wait'; }
    }
  }

  /* ---------------- Anzeigen: Tuning ---------------- */

  /* Max-G3-Tune: Register und Bitbelegung aus der öffentlichen Hydra-Web-App (hydracfw.com/app).
     Alle Schreibwege nutzen die verschlüsselte G3-Sitzung (Ziel VCU 0x16, BMS 0x07) und lesen
     jeden Wert danach zurück. Nur für den Max G3; klassische Modelle bleiben gesperrt. */
  var G3_T = {
    reg: { ecoDrive: 0x47, sport: 0x48, start: 0x42, kers: 0x70, range: 0x5f, offTimer: 0x49, volume: 0x76, chargeLimit: 0x82 },
    flagReg: { A: 0x1d, B: 0x1e, C: 0x1f },
    BMS: 0x07,
    flags: {
      tcs: ['A', 0], unlockSports: ['A', 1], imperial: ['A', 3], walkMode: ['A', 4],
      parkOnSlope: ['A', 5], boostFunc: ['A', 10], turnSounds: ['A', 11], alarm: ['A', 15],
      appSounds: ['B', 0], uphillAssist: ['B', 2], downhillBrake: ['B', 4], driveModeEn: ['B', 7], sportsModeEn: ['B', 8],
      autoHeadlight: ['C', 0], tailBreathing: ['C', 1], underglow: ['C', 2], chargeNow: ['C', 7],
      powerOffOnFold: ['C', 8], disableAlarmOnFold: ['C', 9], frontPositionLamp: ['C', 11],
    },
  };
  var g3SportPos = LS.get('x3.g3sportpos', 'hi') === 'lo' ? 'lo' : 'hi';
  var g3TuneBusy = false;
  var g3UiIds = ['g3Eco', 'g3Drive', 'g3Sport', 'g3Start', 'g3Range', 'g3ChargeLimit', 'g3OffTimer', 'g3Volume'];
  var g3BtnIds = ['btnG3Apply', 'btnG3Read', 'btnG3Range', 'btnG3LightWrite', 'btnG3LightRead', 'btnG3RideWrite', 'btnG3RideRead', 'btnG3BattWrite', 'btnG3BattRead', 'btnG3SysWrite', 'btnG3SysRead', 'btnPanicArm', 'btnPanicFire', 'btnPanicRestore', 'btnG3FwPatch'];

  /* Tune ist für Max G3, F3 Pro und ZT3 Pro freigeschaltet. Max G3 nutzt die
     verschlüsselte Sitzung, F3 Pro und ZT3 Pro schreiben im Klartext (Befehl 0x02). */
  function g3Connected() {
    var m = connectedModel();
    if (!bt.state.connected || !m || bt.state.flashing) return false;
    if (m.id === 'g3') return !!bt.state.session;
    if (m.id === 'f3' || m.id === 'zt3') return !!(m.caps.tune && bt.state.protocol === 'classic');
    return false;
  }

  function clampInt(v, lo, hi) {
    var n = Math.round(Number(v));
    if (!isFinite(n)) n = lo;
    return Math.max(lo, Math.min(hi, n));
  }

  function syncTuneControls() {
    var map = [
      ['g3Eco', 'g3EcoOut', ' km/h'], ['g3Drive', 'g3DriveOut', ' km/h'], ['g3Sport', 'g3SportOut', ' km/h'],
      ['g3Start', 'g3StartOut', ' km/h'], ['g3Range', 'g3RangeOut', ' km'], ['g3ChargeLimit', 'g3ChargeLimitOut', ' %'],
      ['g3OffTimer', 'g3OffTimerOut', ' min'], ['g3Volume', 'g3VolumeOut', ' %'],
    ];
    map.forEach(function (x) {
      var el = $(x[0]);
      if (!el) return;
      var min = Number(el.min), max = Number(el.max);
      el.style.setProperty('--p', ((el.value - min) / (max - min) * 100) + '%');
      txt(x[1], el.value + x[2]);
    });
    var pre = document.querySelectorAll('#g3Presets [data-preset]');
    for (var i = 0; i < pre.length; i++) {
      var sp = $('g3Sport');
      pre[i].classList.toggle('on', !!sp && Number(pre[i].getAttribute('data-preset')) === Number(sp.value));
    }
  }

  function setTuneInputs(on) {
    g3UiIds.forEach(function (id) { var el = $(id); if (el) el.disabled = !on; });
    var boxes = document.querySelectorAll('#page-tuning [data-flag], #g3Kers');
    for (var i = 0; i < boxes.length; i++) boxes[i].disabled = !on;
    var pre = document.querySelectorAll('#g3Presets [data-preset]');
    for (var j = 0; j < pre.length; j++) pre[j].disabled = !on;
    g3BtnIds.forEach(function (id) { var el = $(id); if (el) el.disabled = !on; });
  }

  function renderTune() {
    var m = model();
    var g3 = g3Connected();
    setTuneInputs(g3 && !g3TuneBusy && !fwFlash.active);
    /* Lightshow/Lichthupe: nur als Patch für die Max-G3-VCU 1.6.6. */
    var patchBtn = $('btnG3FwPatch');
    if (patchBtn && !(m && m.id === 'g3')) patchBtn.disabled = true;
    var patchNote = $('g3FwPatchStatus');
    if (patchNote) {
      if (!(m && m.id === 'g3')) {
        if (!patchNote.textContent || patchNote.getAttribute('data-auto') === '1') {
          patchNote.textContent = T('tune.patchNeedG3');
          patchNote.setAttribute('data-auto', '1');
        }
      } else if (patchNote.getAttribute('data-auto') === '1') {
        patchNote.textContent = '';
        patchNote.removeAttribute('data-auto');
      }
    }

    txt('tuneModeHint', !bt.state.connected ? T('tune.off')
      : (m && m.modes && m.modes.length ? T('mode.ro') : T('mode.unsup')));

    renderModeButtons($('tuneModes'), 'seg');
    renderModeButtons($('modeList'), 'big');
    $('btnOrigRead').disabled = !g3;

    var mh;
    if (!bt.state.connected) mh = T('mode.needConn');
    else if (!m || !m.modes || !m.modes.length) mh = T('mode.unsup');
    else mh = T('mode.ro') + ' ' + T('st.on') + ': ' + modeLabel(bt.state.values.modeRaw, bt.state.values.modeKey);
    txt('modeHint', mh);

    if (!g3) {
      ['g3SpeedStatus', 'g3LightStatus', 'g3RideStatus', 'g3BattStatus', 'g3SysStatus'].forEach(function (id) {
        if ($(id) && !$(id).textContent) txt(id, T('tune.needG3'));
      });
    }
    renderTuneSetups();
  }

  function tuneRes(list, name, ok) {
    list.push(T(ok ? 'tune.okItem' : 'tune.diffItem', { n: name }));
    return ok;
  }

  /* Ein Tune-Vorgang exklusiv: Polling kurz anhalten, Schreiben nur nacheinander. */
  async function g3Run(statusId, fn) {
    if (!g3Connected()) { txt(statusId, T('tune.needG3')); return; }
    if (g3TuneBusy) { txt(statusId, T('tune.busy')); return; }
    g3TuneBusy = true;
    setTuneInputs(false);
    txt(statusId, '…');
    try {
      while (bt.state.polling) await bt.sleep(60);
      if (bt.state.busy) { txt(statusId, T('tune.busy')); return; }
      bt.state.busy = true;
      try { await fn(); } finally { bt.state.busy = false; }
    } catch (e) {
      var msg = (e && e.message) ? e.message : String(e);
      txt(statusId, T('tune.err', { m: msg }));
      log('err', 'Tune: ' + msg);
    } finally {
      g3TuneBusy = false;
      renderTune();
    }
  }

  async function g3ReadBytes(reg, dst) {
    var d = await bt.readRaw(dst == null ? 0x16 : dst, reg, 2, 1600);
    if (!d || d.length < 2) throw new Error(T('tune.errRead', { r: '0x' + reg.toString(16).toUpperCase() }));
    return d;
  }

  async function g3ReadU16(reg, dst) {
    var d = await g3ReadBytes(reg, dst);
    return d[0] | (d[1] << 8);
  }

  async function g3WriteBytes(reg, bytes, dst) {
    var ok = await bt.writeRegAt(dst == null ? 0x16 : dst, reg, bytes);
    if (!ok) return { ok: false, back: null };
    await bt.sleep(140);
    var back = null;
    try { back = await g3ReadBytes(reg, dst); } catch (e) { back = null; }
    var same = !!(back && back.length >= bytes.length && bytes.every(function (b, i) { return back[i] === b; }));
    return { ok: same, back: back };
  }

  async function g3WriteU16(reg, value, dst) {
    var r = await g3WriteBytes(reg, [value & 0xff, (value >> 8) & 0xff], dst);
    return r.ok;
  }

  function g3BitValue(regName, fromUi, cur) {
    var val = fromUi ? 0 : (cur & 0xffff);
    var els = document.querySelectorAll('#page-tuning [data-flag]');
    for (var i = 0; i < els.length; i++) {
      var def = G3_T.flags[els[i].getAttribute('data-flag')];
      if (!def || def[0] !== regName) continue;
      if (fromUi ? els[i].checked : ((val >> def[1]) & 1)) val |= (1 << def[1]);
      else val &= ~(1 << def[1]) & 0xffff;
    }
    return val & 0xffff;
  }

  function g3SetFlagUi(regName, value) {
    var els = document.querySelectorAll('#page-tuning [data-flag]');
    for (var i = 0; i < els.length; i++) {
      var def = G3_T.flags[els[i].getAttribute('data-flag')];
      if (!def || def[0] !== regName) continue;
      els[i].checked = !!((value >> def[1]) & 1);
    }
  }

  /* Ändert nur die angezeigten Bits; unbekannte Bits im Register bleiben erhalten. */
  async function g3WriteFlagReg(regName, res) {
    var reg = G3_T.flagReg[regName];
    var cur = await g3ReadU16(reg);
    var want = g3BitValue(regName, true, cur);
    if (want === cur) { if (res) tuneRes(res, 'Flags ' + regName, true); return true; }
    var ok = await g3WriteU16(reg, want);
    if (res) tuneRes(res, 'Flags ' + regName, ok);
    return ok;
  }

  function g3SportFrom(sm) {
    if (!sm || sm.length < 2) return null;
    if (sm[0] === 0 && sm[1] > 0) return { v: sm[1], pos: 'hi' };
    if (sm[1] === 0 && sm[0] > 0) return { v: sm[0], pos: 'lo' };
    return { v: sm[1] || sm[0], pos: 'hi' };
  }

  async function g3ReadInto(group) {
    var fails = 0;
    var r2 = async function (reg, dst) {
      try { return await g3ReadBytes(reg, dst); } catch (e) { fails++; log('err', 'Tune lesen 0x' + reg.toString(16).toUpperCase() + ': ' + e.message); return null; }
    };
    var all = group === 'all';
    if (all || group === 'speed') {
      var ed = await r2(G3_T.reg.ecoDrive);
      if (ed) { $('g3Eco').value = String(clampInt(ed[0], 1, 16)); $('g3Drive').value = String(clampInt(ed[1], 10, 25)); }
      var sm = await r2(G3_T.reg.sport);
      if (sm) { var s = g3SportFrom(sm); if (s) { $('g3Sport').value = String(clampInt(s.v, 15, 127)); g3SportPos = s.pos; LS.set('x3.g3sportpos', s.pos); } }
      var st = await r2(G3_T.reg.start);
      if (st) $('g3Start').value = String(clampInt(st[0], 0, 5));
      var kr = await r2(G3_T.reg.kers);
      if (kr) $('g3Kers').checked = kr[0] > 0;
      var rg = await r2(G3_T.reg.range);
      if (rg) $('g3Range').value = String(clampInt(rg[0] | (rg[1] << 8), 1, 99));
    }
    if (all || group === 'light' || group === 'batt') {
      var fc = await r2(G3_T.flagReg.C);
      if (fc) g3SetFlagUi('C', fc[0] | (fc[1] << 8));
    }
    if (all || group === 'ride') {
      var fa = await r2(G3_T.flagReg.A);
      if (fa) g3SetFlagUi('A', fa[0] | (fa[1] << 8));
      var fb = await r2(G3_T.flagReg.B);
      if (fb) g3SetFlagUi('B', fb[0] | (fb[1] << 8));
      var k2 = await r2(G3_T.reg.kers);
      if (k2) $('g3Kers').checked = k2[0] > 0;
    }
    if (all || group === 'batt') {
      var cl = await r2(G3_T.reg.chargeLimit, G3_T.BMS);
      if (cl) $('g3ChargeLimit').value = String(clampInt(cl[0] | (cl[1] << 8), 80, 100));
    }
    if (all || group === 'system') {
      var fa2 = await r2(G3_T.flagReg.A);
      if (fa2) g3SetFlagUi('A', fa2[0] | (fa2[1] << 8));
      var fc2 = await r2(G3_T.flagReg.C);
      if (fc2) g3SetFlagUi('C', fc2[0] | (fc2[1] << 8));
      var ot = await r2(G3_T.reg.offTimer);
      if (ot) $('g3OffTimer').value = String(clampInt(ot[0] | (ot[1] << 8), 1, 30));
      var vo = await r2(G3_T.reg.volume);
      if (vo) $('g3Volume').value = String(clampInt(vo[0] | (vo[1] << 8), 5, 100));
    }
    syncTuneControls();
    return fails;
  }

  function g3ReadButton(group, statusId) {
    return g3Run(statusId, async function () {
      var fails = await g3ReadInto(group);
      txt(statusId, fails ? T('tune.readPartial', { n: fails }) : T(bt.state.demo ? 'tune.readDemo' : 'tune.readOk'));
    });
  }

  async function g3ApplySpeed(statusId) {
    return g3Run(statusId, async function () {
      var eco = clampInt($('g3Eco').value, 1, 16);
      var drive = clampInt($('g3Drive').value, 10, 25);
      var sport = clampInt($('g3Sport').value, 15, 127);
      var start = clampInt($('g3Start').value, 0, 5);
      var kers = $('g3Kers').checked ? 1 : 0;
      var res = [];
      var r = await g3WriteBytes(G3_T.reg.ecoDrive, [eco, drive]);
      tuneRes(res, 'Eco ' + eco + ' / Drive ' + drive, r.ok);

      var base = [0, 0];
      try { var cur = await g3ReadBytes(G3_T.reg.sport); if (cur) base = [cur[0], cur[1]]; } catch (e) { /* egal */ }
      var tryPos = async function (pos) {
        var b = [base[0], base[1]];
        var idx = pos === 'hi' ? 1 : 0;
        b[idx] = sport & 0xff;
        var rr = await g3WriteBytes(G3_T.reg.sport, b);
        return { ok: rr.ok && !!rr.back && rr.back[idx] === (sport & 0xff), back: rr.back };
      };
      var tp = await tryPos(g3SportPos);
      if (tp.ok && tp.back) base = [tp.back[0], tp.back[1]];
      if (!tp.ok) {
        var alt = g3SportPos === 'hi' ? 'lo' : 'hi';
        tp = await tryPos(alt);
        if (tp.ok) { g3SportPos = alt; LS.set('x3.g3sportpos', alt); }
      }
      tuneRes(res, 'Sport ' + sport, tp.ok);

      if (sport > 25) {
        try {
          var ca = await g3ReadU16(G3_T.flagReg.A);
          var wa = (ca | (1 << 1)) & 0xffff;
          if (wa !== ca) await g3WriteU16(G3_T.flagReg.A, wa);
          $('g3UnlockSports').checked = true;
        } catch (e) { res.push(T('tune.diffItem', { n: 'Sport freischalten' })); }
      }

      var rs = await g3WriteBytes(G3_T.reg.start, [start, 0]);
      tuneRes(res, 'Anfahren ' + start, rs.ok);
      var rk = await g3WriteBytes(G3_T.reg.kers, [kers, 0]);
      tuneRes(res, 'KERS ' + (kers ? 'an' : 'aus'), rk.ok);

      txt(statusId, res.join(' · '));
      log('sys', 'Tune Tempo: ' + res.join(' · '));
    });
  }

  async function g3ApplyRange(statusId) {
    return g3Run(statusId, async function () {
      var v = clampInt($('g3Range').value, 1, 99);
      var ok = await g3WriteU16(G3_T.reg.range, v);
      txt(statusId, T(ok ? 'tune.okItem' : 'tune.diffItem', { n: 'Reichweite ' + v + ' km' }));
    });
  }

  async function g3ApplyLight(statusId) {
    return g3Run(statusId, async function () {
      var res = [];
      await g3WriteFlagReg('C', res);
      var fails = await g3ReadInto('light');
      txt(statusId, res.join(' · ') + (fails ? ' · ' + T('tune.readPartial', { n: fails }) : ''));
    });
  }

  /* Lightshow/Lichthupe: Patch in VCU 1.6.6 (Max G3) schreiben und zum Flashen vorbereiten.
     Patch-Regeln aus der öffentlichen Hydra-Web-App, siehe vcufw.js. Hier wird nur die Datei
     gebaut und zurückgelesen; geflasht wird erst auf der Firmware-Seite nach Bestätigung. */
  function g3PatchLabel() {
    var kEl = $('g3LhKey'), rEl = $('g3LhRate');
    var kt = kEl && kEl.selectedOptions && kEl.selectedOptions[0] ? kEl.selectedOptions[0].textContent : '–';
    var rt = rEl && rEl.selectedOptions && rEl.selectedOptions[0] ? rEl.selectedOptions[0].textContent : '–';
    return 'Lichthupe: ' + kt + ' · ' + rt;
  }

  async function g3PatchVcuFlash() {
    var statusId = 'g3FwPatchStatus';
    if (!g3Connected() || !model() || model().id !== 'g3') { txt(statusId, T('tune.patchNeedG3')); return; }
    if (g3TuneBusy || fwFlash.active || bt.state.flashing) { txt(statusId, T('tune.busy')); return; }
    var lsEl = $('g3LsMode'), lhEl = $('g3LhKey'), lrEl = $('g3LhRate');
    var ls = parseInt(lsEl && lsEl.value, 10) || 0;
    var lh = parseInt(lhEl && lhEl.value, 10) || 0;
    var lhRate = parseInt(lrEl && lrEl.value, 10);
    if (isNaN(lhRate)) lhRate = 7;
    if (!ls && !lh) { txt(statusId, T('tune.patchNeed')); return; }
    txt(statusId, '…');
    try {
      var cat = window.X3FirmwareCatalog, vf = window.X3VcuFw;
      if (!cat || !vf || !window.X3FlashPkg) throw new Error(T('tune.patchNoBase'));
      var entry = null;
      for (var i = 0; i < cat.FILES.length; i++) {
        var f = cat.FILES[i];
        if (f.model === 'g3' && f.comp === 'VCU' && f.version === '1.6.6' && !f.shfw) { entry = f; break; }
      }
      if (!entry || !entry.zip) throw new Error(T('tune.patchNoBase'));
      var bytes = libCache[entry.id];
      if (!bytes) {
        var res = await fetch(cat.localUrl(entry), { cache: 'force-cache' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        bytes = new Uint8Array(await res.arrayBuffer());
        libCache[entry.id] = bytes;
      }
      var pkg = await window.X3FlashPkg.analyze(entry.zip.filename, bytes, 'g3');
      if (!pkg || !pkg.ok) throw new Error(fpErrText(pkg && pkg.error));
      var fw = pkg.fw.slice();
      var notes = [];
      if (ls) {
        fw = vf.applyLightshow(fw);
        if (!vf.hasLightshow(fw)) throw new Error(T('tune.patchCheck'));
        notes.push(lsEl && lsEl.selectedOptions[0] ? lsEl.selectedOptions[0].textContent : 'Lightshow');
      }
      if (lh) {
        fw = vf.applyLichthupe(fw, lh, lhRate);
        var rb = vf.readLichthupe(fw);
        if (!rb || rb.key !== lh || rb.rate !== lhRate) throw new Error(T('tune.patchCheck'));
        notes.push(g3PatchLabel());
      }
      var noteTxt = notes.join(' + ');
      var sha = window.X3FlashPkg.sha256Hex ? await window.X3FlashPkg.sha256Hex(fw) : null;
      resetFlashRun();
      lastFlashPkg = {
        ok: true, name: 'g3-VCU-1.6.6-patch.bin', size: fw.length, kind: 'bin', fw: fw,
        comp: 'VCU', gen: pkg.gen, cipher: pkg.cipher, model: 'g3', version: pkg.version,
        board: pkg.board, flags: pkg.flags || [], entry: pkg.entry, flashable: true,
        sha256: sha, sha: sha, fwSha: sha, fwSize: fw.length, md5: null,
        checks: pkg.checks, patched: true, patchNotes: notes,
      };
      lastFwAnalysis = {
        name: T('tune.patchName') + ' · ' + noteTxt, size: fw.length, sha: sha, fwSize: fw.length, fwSha: sha,
        model: 'g3', part: 'VCU', type: 'VCU', version: pkg.version, cipher: pkg.cipher, gen: pkg.gen, kind: 'bin',
        board: pkg.board, flags: pkg.flags, flagLabel: 'VCU', flashable: true, md5: null, entryId: entry.id,
        tableHit: matchFwVersion(pkg.version, 'g3'), compatible: true, verified: false, patched: true, patchNotes: notes,
        checks: pkg.checks, at: Date.now(),
      };
      addFwFileRecord(lastFwAnalysis);
      log('sys', 'VCU-Patch gebaut: ' + noteTxt + ' (Basis VCU 1.6.6 · ' + fw.length + ' Byte, nicht mit dem Katalog-Hash geprüft).');
      txt(statusId, T('tune.patchBuilt'));
      var pre = flashPrereq(true);
      if (!pre.ok) { txt(statusId, pre.msg); return; }
      await startFlash({ direct: true });
      if (!fwFlash.active && !fwFlash.result && !fwFlash.error) txt(statusId, T('tune.patchCancel'));
    } catch (e) {
      var msg = (e && e.message) ? e.message : String(e);
      txt(statusId, T('tune.err', { m: msg }));
      log('err', 'VCU-Patch: ' + msg);
    }
  }

  async function g3ApplyRide(statusId) {
    return g3Run(statusId, async function () {
      var res = [];
      await g3WriteFlagReg('A', res);
      await g3WriteFlagReg('B', res);
      var k = await g3WriteBytes(G3_T.reg.kers, [$('g3Kers').checked ? 1 : 0, 0]);
      tuneRes(res, 'KERS ' + ($('g3Kers').checked ? 'an' : 'aus'), k.ok);
      await g3ReadInto('ride');
      txt(statusId, res.join(' · '));
      log('sys', 'Tune Fahren: ' + res.join(' · '));
    });
  }

  async function g3ApplyBatt(statusId) {
    return g3Run(statusId, async function () {
      var res = [];
      await g3WriteFlagReg('C', res);
      var v = clampInt($('g3ChargeLimit').value, 80, 100);
      var ok = await g3WriteU16(G3_T.reg.chargeLimit, v, G3_T.BMS);
      tuneRes(res, 'Ladegrenze ' + v + ' %', ok);
      await g3ReadInto('batt');
      txt(statusId, res.join(' · '));
      log('sys', 'Tune Akku: ' + res.join(' · '));
    });
  }

  async function g3ApplySystem(statusId) {
    return g3Run(statusId, async function () {
      var res = [];
      await g3WriteFlagReg('A', res);
      await g3WriteFlagReg('C', res);
      var ot = clampInt($('g3OffTimer').value, 1, 30);
      var o1 = await g3WriteU16(G3_T.reg.offTimer, ot);
      tuneRes(res, 'Auto-Aus ' + ot + ' min', o1);
      var vo = clampInt($('g3Volume').value, 5, 100);
      var o2 = await g3WriteU16(G3_T.reg.volume, vo);
      tuneRes(res, 'Lautstärke ' + vo + ' %', o2);
      await g3ReadInto('system');
      txt(statusId, res.join(' · '));
      log('sys', 'Tune System: ' + res.join(' · '));
    });
  }

  /* Panik: merkt sich Eco/Drive/Sport und setzt auf Werkswerte (16 / 25 / 25) zurück. */
  function panicGet() { return LS.get('x3.panic', null); }

  async function g3PanicArm(statusId) {
    return g3Run(statusId, async function () {
      var ed = await g3ReadBytes(G3_T.reg.ecoDrive);
      var sm = await g3ReadBytes(G3_T.reg.sport);
      var s = g3SportFrom(sm);
      var saved = { eco: ed[0], drive: ed[1], sport: s ? s.v : 25, pos: s ? s.pos : g3SportPos, armed: true, at: Date.now() };
      LS.set('x3.panic', saved);
      txt(statusId, T('tune.panicArmed', { e: saved.eco, d: saved.drive, s: saved.sport }));
    });
  }

  async function g3PanicFire(statusId) {
    return g3Run(statusId, async function () {
      var s = panicGet();
      if (!s) { txt(statusId, T('tune.panicNone')); return; }
      var res = [];
      var r1 = await g3WriteBytes(G3_T.reg.ecoDrive, [16, 25]);
      tuneRes(res, 'Eco 16 / Drive 25', r1.ok);
      var base = [0, 0];
      try { var cur = await g3ReadBytes(G3_T.reg.sport); if (cur) base = [cur[0], cur[1]]; } catch (e) { /* egal */ }
      var idx = (s.pos === 'lo' || g3SportPos === 'lo') ? 0 : 1;
      var b = [base[0], base[1]]; b[idx] = 25;
      var r2 = await g3WriteBytes(G3_T.reg.sport, b);
      tuneRes(res, 'Sport 25', r2.ok);
      s.armed = false; LS.set('x3.panic', s);
      txt(statusId, T('tune.panicFired') + ' ' + res.join(' · '));
    });
  }

  async function g3PanicRestore(statusId) {
    return g3Run(statusId, async function () {
      var s = panicGet();
      if (!s) { txt(statusId, T('tune.panicNone')); return; }
      var res = [];
      var r1 = await g3WriteBytes(G3_T.reg.ecoDrive, [s.eco, s.drive]);
      tuneRes(res, 'Eco ' + s.eco + ' / Drive ' + s.drive, r1.ok);
      var base = [0, 0];
      try { var cur = await g3ReadBytes(G3_T.reg.sport); if (cur) base = [cur[0], cur[1]]; } catch (e) { /* egal */ }
      var idx = s.pos === 'lo' ? 0 : 1;
      var b = [base[0], base[1]]; b[idx] = s.sport & 0xff;
      var r2 = await g3WriteBytes(G3_T.reg.sport, b);
      tuneRes(res, 'Sport ' + s.sport, r2.ok);
      LS.del('x3.panic');
      txt(statusId, T('tune.panicRestored') + ' ' + res.join(' · '));
    });
  }

  /* ---------------- Setups (lokal im Browser) ---------------- */
  function g3Setups() {
    var v = LS.get('x3.setups', {});
    return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
  }

  function g3CollectSetup() {
    var flags = {};
    var els = document.querySelectorAll('#page-tuning [data-flag]');
    for (var i = 0; i < els.length; i++) flags[els[i].getAttribute('data-flag')] = !!els[i].checked;
    return {
      v: 1, eco: clampInt($('g3Eco').value, 1, 16), drive: clampInt($('g3Drive').value, 10, 25),
      sport: clampInt($('g3Sport').value, 15, 127), start: clampInt($('g3Start').value, 0, 5),
      range: clampInt($('g3Range').value, 1, 99), kers: !!$('g3Kers').checked, flags: flags,
      offTimer: clampInt($('g3OffTimer').value, 1, 30), volume: clampInt($('g3Volume').value, 5, 100),
      chargeLimit: clampInt($('g3ChargeLimit').value, 80, 100),
    };
  }

  function g3ApplySetup(s) {
    if (!s || typeof s !== 'object') return;
    $('g3Eco').value = String(clampInt(s.eco, 1, 16));
    $('g3Drive').value = String(clampInt(s.drive, 10, 25));
    $('g3Sport').value = String(clampInt(s.sport, 15, 127));
    $('g3Start').value = String(clampInt(s.start, 0, 5));
    $('g3Range').value = String(clampInt(s.range, 1, 99));
    $('g3Kers').checked = !!s.kers;
    $('g3OffTimer').value = String(clampInt(s.offTimer, 1, 30));
    $('g3Volume').value = String(clampInt(s.volume, 5, 100));
    $('g3ChargeLimit').value = String(clampInt(s.chargeLimit, 80, 100));
    var fl = s.flags || {};
    var els = document.querySelectorAll('#page-tuning [data-flag]');
    for (var i = 0; i < els.length; i++) {
      var k = els[i].getAttribute('data-flag');
      if (typeof fl[k] === 'boolean') els[i].checked = fl[k];
    }
    syncTuneControls();
  }

  var g3SetupSig = '';
  function renderTuneSetups() {
    var sel = $('g3SetupSel');
    if (!sel) return;
    var all = g3Setups();
    var names = Object.keys(all);
    var sig = names.join('|');
    if (sig === g3SetupSig) return;
    g3SetupSig = sig;
    var keep = sel.value;
    sel.innerHTML = '';
    if (!names.length) {
      var o = document.createElement('option');
      o.value = ''; o.textContent = T('tune.setupEmpty');
      sel.appendChild(o);
      return;
    }
    names.forEach(function (n) {
      var op = document.createElement('option');
      op.value = n; op.textContent = n;
      sel.appendChild(op);
    });
    if (keep && names.indexOf(keep) >= 0) sel.value = keep;
  }

  function g3SetupSaveUi() {
    var nameEl = $('g3SetupName');
    var name = String(nameEl && nameEl.value || '').trim();
    if (!name) { txt('g3SetupStatus', T('tune.setupNameNeed')); return; }
    if (name.length > 40) name = name.slice(0, 40);
    var all = g3Setups();
    all[name] = g3CollectSetup();
    LS.set('x3.setups', all);
    g3SetupSig = '';
    renderTuneSetups();
    $('g3SetupSel').value = name;
    txt('g3SetupStatus', T('tune.setupSaved', { n: name }));
  }

  function g3SetupLoadUi() {
    var name = $('g3SetupSel').value;
    var all = g3Setups();
    if (!name || !all[name]) { txt('g3SetupStatus', T('tune.setupEmpty')); return; }
    g3ApplySetup(all[name]);
    txt('g3SetupStatus', T('tune.setupLoaded', { n: name }));
  }

  function g3SetupDelUi() {
    var name = $('g3SetupSel').value;
    var all = g3Setups();
    if (!name || !all[name]) { txt('g3SetupStatus', T('tune.setupEmpty')); return; }
    delete all[name];
    LS.set('x3.setups', all);
    g3SetupSig = '';
    renderTuneSetups();
    txt('g3SetupStatus', T('tune.setupDeleted', { n: name }));
  }

  function g3SetupExportUi() {
    var all = g3Setups();
    var data = JSON.stringify({ app: 'x3ride-setups', v: 1, at: new Date().toISOString(), setups: all }, null, 2);
    var url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    var a = document.createElement('a');
    a.href = url; a.download = 'x3ride-setups.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    txt('g3SetupStatus', T('tune.setupExported', { n: Object.keys(all).length }));
  }

  function g3SetupImportUi(file) {
    if (!file) return;
    var rd = new FileReader();
    rd.onload = function () {
      try {
        var j = JSON.parse(rd.result);
        var inc = (j && j.setups && typeof j.setups === 'object') ? j.setups : (j && typeof j === 'object' && !Array.isArray(j) ? j : null);
        if (!inc) throw new Error('kein Setup-Format');
        var all = g3Setups();
        var n = 0;
        Object.keys(inc).forEach(function (k) {
          var s = inc[k];
          if (!s || typeof s !== 'object' || typeof s.eco !== 'number' || typeof s.sport !== 'number') return;
          all[String(k).slice(0, 40)] = s; n++;
        });
        if (!n) throw new Error('keine gültigen Setups');
        LS.set('x3.setups', all);
        g3SetupSig = '';
        renderTuneSetups();
        txt('g3SetupStatus', T('tune.importOk', { n: n }));
      } catch (e) {
        txt('g3SetupStatus', T('tune.importFail', { m: e.message }));
      }
    };
    rd.readAsText(file);
  }

  function renderModeButtons(container, kind) {
    if (!container) return;
    var m = model();
    var modes = (m && m.modes) || [];
    var v = bt.state.values;
    var can = false; /* Nur-Lese-Version: Modi werden nicht geschrieben */
    container.innerHTML = '';
    if (kind === 'big' && (!modes.length)) {
      container.innerHTML = '';
      return;
    }
    modes.forEach(function (md) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = T(md.key);
      if (v.modeRaw === md.v) b.classList.add('on');
      b.disabled = !can;
      b.addEventListener('click', function () { setMode(md.v); });
      container.appendChild(b);
    });
  }

  /* ---------------- Fahrprofile / Originalstand ---------------- */

  function renderProfiles() {
    var el = $('tuneProfiles');
    if (!el) return;
    var m = model();
    var v = bt.state.values;
    var html = '<tr><th>' + esc(T('pf.col.mode')) + '</th><th>' + esc(T('pf.col.settings')) + '</th><th>' + esc(T('pf.col.state')) + '</th></tr>';
    if (!m || !m.modes || !m.modes.length) {
      html += '<tr><td colspan="3">' + esc(T('pf.unsup')) + '</td></tr>';
    } else {
      m.modes.forEach(function (md) {
        var lim = '–';
        if (md.key === 'mode.eco' || md.key === 'mode.drive') lim = T('pf.limit1');
        else if (md.key === 'mode.sport') lim = T('pf.limit2');
        var on = v.modeRaw === md.v;
        html += '<tr><td>' + esc(T(md.key)) + '</td><td>' + esc(lim) + '</td><td><span class="badge ' + (on ? 'ok' : 'g3') + '">' + esc(T(on ? 'pf.active' : 'pf.read')) + '</span></td></tr>';
      });
    }
    el.innerHTML = html;
  }

  function renderOrig() {
    var el = $('origList');
    if (!el) return;
    var hintEl = $('origHint');
    if (hintEl) {
      var ready = bt.state.connected && connectedModel() && ['g3', 'f3', 'zt3'].indexOf(connectedModel().id) >= 0;
      if (!ready) hintEl.textContent = T('orig.hintOff');
      else if (hintEl.textContent === T('orig.hintOff') || hintEl.textContent === '–') hintEl.textContent = '';
    }
    if (!origLog.length) {
      el.innerHTML = '<li class="ok"><span>' + esc(T('orig.empty')) + '</span></li>';
      return;
    }
    var html = '';
    origLog.forEach(function (x) {
      var d = new Date(x.at);
      var date = d.toLocaleDateString(lang === 'en' ? 'en-GB' : 'de-DE') + ' ' + timeStr(d, false);
      var vals = Object.keys(x.values).map(function (r) { return r + '=' + x.values[r]; }).join(' · ');
      html += '<li class="ok"><span>' + esc(T('orig.item', { date: date, vals: vals })) + '</span></li>';
    });
    el.innerHTML = html;
  }

  /* Liest die angenommenen Tuning-Register und speichert sie als Originalstand. Schreibt nichts. */
  async function readOriginals() {
    var m = connectedModel();
    if (!bt.state.connected || !m || ['g3', 'f3', 'zt3'].indexOf(m.id) < 0) { txt('origHint', T('orig.hintOff')); return; }
    txt('origHint', T('orig.reading'));
    $('btnOrigRead').disabled = true;
    var regs = [0x47, 0x48, 0x5a, 0x70, 0x5d];
    var vals = {};
    var okAny = false;
    try {
      for (var i = 0; i < regs.length; i++) {
        var reg = regs[i];
        var ok = await bt.readReg(reg, 2, 1500);
        var key = '0x' + reg.toString(16).toUpperCase();
        if (ok && bt.state.raw && bt.state.raw.reg === reg) {
          vals[key] = bt.state.raw.hex;
          okAny = true;
        } else {
          vals[key] = T('na');
        }
        await bt.sleep(120);
      }
    } finally {
      $('btnOrigRead').disabled = false;
    }
    if (!okAny) { txt('origHint', T('orig.fail')); return; }
    origLog.unshift({ at: Date.now(), values: vals });
    if (origLog.length > 8) origLog.pop();
    LS.set('x3.orig', origLog);
    txt('origHint', T('orig.done'));
    log('sys', 'Originalstand gelesen: ' + Object.keys(vals).map(function (r) { return r + '=' + vals[r]; }).join(' · '));
    renderOrig();
  }

  /* ---------------- MCU / VCU Unlock ---------------- */

  /* Interne Chiffre-Zuordnung für die Erkennung. Wird nicht als Tabelle angezeigt.
     Datenbasis: SHU-Modellkonfiguration (zt3.json: VCU 0x17, MCU 0x18) und N-SAK-
     Versionslisten (VCU 1.6.2/1.6.3/1.6.4 + MCU 1.6.0, F3 VCU 1.6.3/1.6.4, ZT3 VCU ab 1.5.9). */
  var FW_KNOWN = [
    { part: 'MCU', version: '1.4 – 1.5.x', cipher: 'TEA', range: [0x0100, 0x015F], models: ['g3', 'f3', 'zt3'] },
    { part: 'MCU', version: '1.6.0+', cipher: 'XTEA', range: [0x0160, 0x01FF], models: ['g3', 'f3', 'zt3'] },
    { part: 'VCU', version: '1.6.3 – 1.6.x', cipher: 'XTEA', range: [0x0163, 0x01FF], models: ['g3', 'f3'] },
    { part: 'VCU', version: '2.x (EXT_FLASH)', cipher: 'TEA', range: [0x0200, 0x03FF], models: ['g3'] },
    { part: 'VCU', version: '1.4 – 1.6.2', cipher: 'TEA', range: [0x0100, 0x0162], models: ['g3', 'f3'] },
    { part: 'VCU', version: '1.5.9 – 1.5.x', cipher: 'XTEA', range: [0x0159, 0x015F], models: ['zt3'] },
    { part: 'VCU', version: '1.4 – 1.5.8', cipher: 'TEA', range: [0x0100, 0x0158], models: ['zt3'] },
  ];

  function fwFirmwareBase() {
    return FW_KNOWN;
  }

  /* Übertragungs-Chiffre der LAUFENDEN Version, modellabhängig:
     MCU: XTEA ab 1.6.0; VCU: XTEA ab 1.6.3 (G3, F3) bzw. ab 1.5.9 (ZT3); BLE: TEA. */
  function genFor(modelId, part, raw) {
    if (raw == null) return null;
    if (part === 'BLE') return 'tea';
    if (part === 'MCU') return (raw >= 0x0160 && raw < 0x0200) ? 'xtea' : 'tea';
    if (part === 'VCU') {
      var from = modelId === 'zt3' ? 0x0159 : 0x0163;
      return (raw >= from && raw < 0x0200) ? 'xtea' : 'tea';
    }
    return null;
  }

  function cipherFor(part, raw) {
    if (raw == null) return null;
    var g = genFor(activeId(), part, raw);
    return g ? g.toUpperCase() : null;
  }

  /* ---------------- BLE-Unlock: Region / Seriennummer ----------------
     Regionstabelle aus der öffentlichen N-SAK-Web-App (motortuning-Modul).
     Der Schreibweg ist derselbe wie in N-SAK und Laufbursche sw-unlock und
     wurde nicht an einem echten Roller getestet. */
  var UNLOCK_REGIONS = {
    g3: [
      { code: '1CGC', de: 'US Standard', en: 'US Standard' },
      { code: '1CGA', de: 'EU · 25 km/h', en: 'EU · 25 km/h' },
      { code: '1CGB', de: 'DE · 20 km/h', en: 'DE · 20 km/h' },
      { code: '1CGD', de: 'AU · 25/45 km/h', en: 'AU · 25/45 km/h' },
      { code: '1CGE', de: 'US · 45 km/h', en: 'US · 45 km/h' },
      { code: '1CGI', de: 'EU · 25 km/h (alt)', en: 'EU · 25 km/h (alt)' },
    ],
    zt3: [
      { code: '1K1U', de: 'US', en: 'US' },
      { code: '1K1E', de: 'EU · 25 km/h', en: 'EU · 25 km/h' },
      { code: '1K1D', de: 'DE · 20 km/h', en: 'DE · 20 km/h' },
      { code: '1K1A', de: 'Region A (unbestätigt)', en: 'Region A (unconfirmed)' },
      { code: '1K1Z', de: 'Region Z (unbestätigt)', en: 'Region Z (unconfirmed)' },
    ],
    f3: [
      { code: '1EFJ', de: 'DE/EU · 20 km/h (ab Werk)', en: 'DE/EU · 20 km/h (as shipped)' },
      { code: '1EFD', de: 'DE/EU · 20 km/h', en: 'DE/EU · 20 km/h' },
      { code: '1EFC', de: '35 km/h', en: '35 km/h' },
      { code: '1EFH', de: '35 km/h', en: '35 km/h' },
      { code: '1EFA', de: 'Unlocked (alle Funktionen)', en: 'Unlocked (full features)' },
      { code: '1EFF', de: 'Unlocked (alle Funktionen)', en: 'Unlocked (full features)' },
      { code: '1EFE', de: 'Werkseinstellung (Cruise & Underglow aus)', en: 'Factory default (cruise & underglow off)' },
      { code: '1EFK', de: 'Werkseinstellung (Cruise & Underglow aus)', en: 'Factory default (cruise & underglow off)' },
      { code: '1EFB', de: 'Standardregion (alle Funktionen)', en: 'Default region (full features)' },
      { code: '1EFG', de: 'Standardregion (alle Funktionen)', en: 'Default region (full features)' },
      { code: '1EFI', de: 'Standardregion (alle Funktionen)', en: 'Default region (full features)' },
    ],
  };

  function snPrefixFor(id) {
    return id === 'g3' ? '1CG' : id === 'zt3' ? '1K1' : id === 'f3' ? '1EF' : '';
  }

  function snClean(v) {
    return String(v == null ? '' : v).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  }

  function regionEntry(id, code) {
    var list = UNLOCK_REGIONS[id] || [];
    for (var i = 0; i < list.length; i++) if (list[i].code === code) return list[i];
    return null;
  }

  function regionText(r) {
    return r ? (lang === 'en' ? r.en : r.de) : '';
  }

  function snValidFor(id, sn) {
    var s = snClean(sn);
    var p = snPrefixFor(id);
    return !!p && /^[A-Z0-9]{14}$/.test(s) && s.indexOf(p) === 0;
  }

  function renderUnlockSn() {
    var s = bt.state;
    var id = (s.modelId && M[s.modelId]) ? s.modelId : activeId();
    var x3 = id === 'g3' || id === 'zt3' || id === 'f3';
    var cur = snClean(s.serial || '');
    var reg = cur.length >= 4 ? cur.slice(0, 4) : '';
    var info = reg ? regionEntry(id, reg) : null;
    txt('unlockSnCur', cur || '–');
    txt('unlockSnRegion', reg ? (reg + (info ? ' · ' + regionText(info) : '')) : '–');

    var sel = $('unlockSnSel');
    var can = !!(s.connected && x3 && !unlockSnBusy && !s.flashing && !s.busy);
    if (sel) {
      if (unlockSelModel !== id) {
        unlockSelModel = id;
        var list = UNLOCK_REGIONS[id] || [];
        var html = '<option value="">' + esc(T('unlock.snPick')) + '</option>';
        list.forEach(function (r) {
          html += '<option value="' + esc(r.code) + '">' + esc(r.code + ' · ' + regionText(r)) + '</option>';
        });
        sel.innerHTML = html;
        sel.value = '';
      }
      sel.disabled = !can || !(UNLOCK_REGIONS[id] || []).length;
    }

    var input = $('unlockSnInput');
    var chk = $('unlockSnRisk');
    var btn = $('btnSnWrite');
    var rb = $('btnSnRestore');
    if (input) {
      input.disabled = !can;
      var p = snPrefixFor(id) || '14';
      input.placeholder = p + '… (14 ' + (lang === 'en' ? 'characters' : 'Zeichen') + ')';
    }
    if (chk) chk.disabled = !can;
    if (btn) {
      btn.textContent = unlockSnBusy ? T('unlock.snBusyBtn') : T('unlock.snWrite');
      btn.disabled = !(can && input && snValidFor(id, input.value) && chk && chk.checked);
    }
    var orig = LS.get('x3.snOrig', {});
    var hasOrig = !!(orig && typeof orig === 'object' && orig[id]);
    if (rb) rb.disabled = !can || !hasOrig;
    txt('unlockSnState', unlockSnState || T('unlock.snReady'));
  }

  async function writeSnFromUi() {
    if (unlockSnBusy) return;
    var s = bt.state;
    var id = s.modelId;
    if (!s.connected || !(id === 'g3' || id === 'zt3' || id === 'f3')) {
      unlockSnState = T('unlock.snNeedConn');
      renderUnlock();
      return;
    }
    if (s.session && s.pairState !== 'paired') {
      unlockSnState = T('unlock.snNeedPair');
      renderUnlock();
      return;
    }
    var input = $('unlockSnInput');
    var sn = snClean(input ? input.value : '');
    if (input) input.value = sn;
    if (!snValidFor(id, sn)) {
      unlockSnState = T('unlock.snBad', { p: snPrefixFor(id) });
      renderUnlock();
      return;
    }
    var chk = $('unlockSnRisk');
    if (!(chk && chk.checked)) {
      unlockSnState = T('unlock.needRisk');
      renderUnlock();
      return;
    }
    var oldSn = snClean(s.serial || '');
    if (!confirm(T('unlock.confirm1', { old: oldSn || '–', sn: sn }))) return;
    if (!confirm(T('unlock.confirm2'))) return;
    unlockSnBusy = true;
    unlockSnState = T('unlock.snBusyRead');
    renderUnlock();
    try {
      var res = await bt.writeSerial(sn, {
        reboot: true,
        onPhase: function (ph) {
          if (ph === 'write') unlockSnState = T('unlock.snBusyWrite');
          else if (ph === 'verify') unlockSnState = T('unlock.snBusyVerify');
          else if (ph === 'persist') unlockSnState = T('unlock.snBusyPersist');
          else if (ph === 'reboot') unlockSnState = T('unlock.snBusyReboot');
          renderUnlock();
        },
      });
      if (!res.ok) {
        unlockSnState = T('unlock.snFailReadback', { want: sn, got: res.after || '–' });
        log('err', 'BLE-Unlock: Seriennummer nicht übernommen. VCU liest: ' + (res.after || '–'));
      } else {
        if (res.before && res.before !== sn) {
          var orig = LS.get('x3.snOrig', {});
          if (!orig || typeof orig !== 'object') orig = {};
          if (!orig[id]) { orig[id] = res.before; LS.set('x3.snOrig', orig); }
        }
        s.serial = sn;
        unlockSnState = (bt.state.demo ? 'Demo: ' : '') + (res.verified
          ? T('unlock.snOk', { sn: res.after || sn })
          : T('unlock.snOkReboot', { sn: sn }));
        log('sys', (bt.state.demo ? 'Demo: ' : '') + 'BLE-Unlock: Seriennummer simuliert geschrieben (' + (res.before || '–') + ' → ' + sn + ').');
      }
    } catch (err) {
      unlockSnState = T('unlock.snFail', { m: err && err.message ? err.message : String(err) });
      log('err', unlockSnState);
    } finally {
      unlockSnBusy = false;
      renderUnlock();
    }
  }

  function restoreSnFromUi() {
    var s = bt.state;
    var id = s.modelId;
    var orig = LS.get('x3.snOrig', {});
    var sn = orig && typeof orig === 'object' ? snClean(orig[id] || '') : '';
    if (!sn) {
      unlockSnState = T('unlock.noOrig');
      renderUnlock();
      return;
    }
    var input = $('unlockSnInput');
    if (input) input.value = sn;
    unlockSnState = T('unlock.snRestored', { sn: sn });
    renderUnlock();
  }

  function vcuX3(id) {
    return id === 'g3' || id === 'zt3' || id === 'f3';
  }

  function vcuPairedOk(s, id) {
    if (!vcuX3(id)) return false;
    return id === 'g3' ? (s.protocol === 'g3' && s.pairState === 'paired') : (s.protocol === 'classic');
  }

  function vcuActionReady() {
    var s = bt.state;
    var id = (s.modelId && M[s.modelId]) ? s.modelId : activeId();
    return !!(s.connected && vcuX3(id) && vcuPairedOk(s, id) && !s.flashing && !s.busy);
  }

  function vcuGateLabel(info) {
    if (!info) return '–';
    if (info.kind === 'ff') return T('unlock.vcuGateErased');
    if (info.kind === 'zero') return T('unlock.vcuGateZero');
    if (info.kind === 'cfw') return T('unlock.vcuGateCfw');
    if (info.kind === 'empty') return T('unlock.vcuGateEmpty');
    return T('unlock.vcuGateLocked', { m: info.marker || info.hex || '?' });
  }

  function unlockVersionNoteText(s, id) {
    if (!vcuX3(id)) return '';
    var raw = s.fwRaw || {};
    var lines = [];
    if (raw.vcu == null) lines.push(T('unlock.verNoVer'));
    else if (id === 'zt3') lines.push(raw.vcu >= 0x0159 ? T('unlock.verVcuZt3New', { v: s.fw.vcu || '?' }) : T('unlock.verVcuZt3Old', { v: s.fw.vcu || '?' }));
    else lines.push(raw.vcu >= 0x0164 ? T('unlock.verVcuNew', { v: s.fw.vcu || '?' }) : T('unlock.verVcuOld', { v: s.fw.vcu || '?' }));
    if (raw.mcu != null) lines.push(raw.mcu >= 0x0157 ? T('unlock.verMcuNew', { v: s.fw.mcu || '?' }) : T('unlock.verMcuOld', { v: s.fw.mcu || '?' }));
    lines.push(T('unlock.verAdvice'));
    return lines.join(' ');
  }

  async function readVcuGateFromUi() {
    if (vcuUnlockBusy) return;
    if (!vcuActionReady() || !bt.readVcuGate) {
      vcuUnlockState = T('unlock.vcuNeed');
      renderUnlock();
      return;
    }
    vcuUnlockBusy = true;
    vcuUnlockState = T('unlock.vcuGateBusy');
    renderUnlock();
    try {
      var gate = await bt.readVcuGate(1800);
      vcuGateInfo = gate;
      var uid = [];
      try { uid = await bt.readVcuUid(1800); } catch (e) { uid = []; }
      vcuUidHex = uid.length ? bt.toHex(uid) : '';
      vcuUnlockState = uid.length
        ? T('unlock.vcuGateOk', { g: vcuGateLabel(gate), uid: vcuUidHex })
        : T('unlock.vcuGateOkNoUid', { g: vcuGateLabel(gate) });
      log('sys', 'VCU-Gate 0xE4: ' + gate.hex + ' → ' + vcuGateLabel(gate) + (uid.length ? ' · UID 0xDA: ' + vcuUidHex : ''));
    } catch (err) {
      vcuUnlockState = T('unlock.vcuGateFail', { m: err && err.message ? err.message : String(err) });
      log('err', vcuUnlockState);
    } finally {
      vcuUnlockBusy = false;
      renderUnlock();
    }
  }

  async function setVcuActivationFromUi(enable) {
    if (vcuUnlockBusy) return;
    if (!vcuActionReady() || !bt.setVcuActivation) {
      vcuUnlockState = T('unlock.vcuNeed');
      renderUnlock();
      return;
    }
    if (!confirm(enable ? T('unlock.vcuConfirmAct') : T('unlock.vcuConfirmDeact1'))) return;
    if (!enable && !confirm(T('unlock.vcuConfirmDeact2'))) return;
    vcuUnlockBusy = true;
    vcuUnlockState = T(enable ? 'unlock.vcuActBusy' : 'unlock.vcuDeactBusy');
    renderUnlock();
    try {
      var res = await bt.setVcuActivation(enable, { gapMs: 250 });
      vcuUidHex = bt.toHex(res.uid);
      var payloadHex = bt.toHex(res.payload);
      vcuUnlockState = (bt.state.demo ? 'Demo: ' : '') + T(enable ? 'unlock.vcuActDone' : 'unlock.vcuDeactDone', { uid: vcuUidHex, token: payloadHex });
      log('sys', (bt.state.demo ? 'Demo: ' : '') + 'VCU ' + (enable ? 'Aktivierung (0x59)' : 'Deaktivierung (0x58)') + ' simuliert. UID ' + vcuUidHex + ' → Token ' + payloadHex + ' (' + res.payload.length + ' Byte)');
      try { vcuGateInfo = await bt.readVcuGate(1600); } catch (e) { /* Gate bleibt alt */ }
    } catch (err) {
      vcuUnlockState = T('unlock.vcuActFail', { m: err && err.message ? err.message : String(err) });
      log('err', vcuUnlockState);
    } finally {
      vcuUnlockBusy = false;
      renderUnlock();
    }
  }

  function vcuKeySupportInfo() {
    var s = bt.state;
    var id = (s.modelId && M[s.modelId]) ? s.modelId : activeId();
    if (!bt.vcuKeyProfile || !s.fwRaw) return null;
    return bt.vcuKeyProfile(id, s.fwRaw.vcu);
  }

  function mcuKeyRopSupportOk() {
    return !!(bt.state.fwRaw && bt.state.fwRaw.mcu === 0x0160);
  }

  async function readVcuKeyFromUi(source) {
    if (keyReadBusy) return;
    if (!vcuActionReady() || !bt.readVcuKey) {
      keyReadState = T('unlock.keyNeed');
      vcuKeyState = keyReadState;
      renderUnlock(); renderFwAnalysis();
      return;
    }
    var prof = vcuKeySupportInfo();
    if (!prof) {
      keyReadState = T('unlock.keyVcuNoProfile');
      vcuKeyState = keyReadState;
      renderUnlock(); renderFwAnalysis();
      return;
    }
    if (!confirm(T('unlock.keyConfirmVcu', { v: bt.state.fw.vcu || '?' }))) return;
    keyReadBusy = true;
    keyReadState = T('unlock.keyVcuBusy');
    vcuKeyState = keyReadState;
    renderUnlock(); renderFwAnalysis();
    try {
      var res = await bt.readVcuKey(9000);
      readVcuKeyInfo = { key16: res.key16, tail6: res.tail6, cipher: res.cipher, profile: res.profile, keyLen: res.keyLen, version: res.version, model: bt.state.modelId, at: Date.now() };
      var input = $('flashVcuKey');
      if (input) input.value = (res.keyLen === 22 && res.tail6) ? (res.key16 + res.tail6) : res.key16;
      var msg = res.tail6
        ? T('unlock.keyVcuOk', { key: res.key16, tail: res.tail6 })
        : T('unlock.keyVcuOkNoTail', { key: res.key16 });
      keyReadState = msg;
      vcuKeyState = msg;
      log('sys', 'VCU-Schlüssel per ROP gelesen (' + prof.label + ', ' + res.keyLen + ' Byte): ' + res.key16 + (res.tail6 ? ' · Rest ' + res.tail6 : ''));
    } catch (err) {
      keyReadState = T('unlock.keyVcuFail', { m: err && err.message ? err.message : String(err) });
      vcuKeyState = keyReadState;
      log('err', keyReadState);
    } finally {
      keyReadBusy = false;
      renderAll();
    }
  }

  async function readMcuKeyRopFromUi(source) {
    if (keyReadBusy) return;
    if (!vcuActionReady() || !bt.readMcuKeyRop) {
      keyReadState = T('unlock.keyNeed');
      mcuKeyState = keyReadState;
      renderUnlock(); renderFwAnalysis();
      return;
    }
    if (!mcuKeyRopSupportOk()) {
      keyReadState = T('unlock.keyMcuNoProfile');
      mcuKeyState = keyReadState;
      renderUnlock(); renderFwAnalysis();
      return;
    }
    if (!confirm(T('unlock.keyConfirmMcu', { v: bt.state.fw.mcu || '?' }))) return;
    keyReadBusy = true;
    keyReadState = T('unlock.keyMcuBusy');
    mcuKeyState = keyReadState;
    renderUnlock(); renderFwAnalysis();
    try {
      var res = await bt.readMcuKeyRop(9000);
      readMcuKeyInfo = { key16: res.key16, tail6: res.tail6, cipher: res.cipher, profile: res.profile, keyLen: res.keyLen, version: res.version, model: bt.state.modelId, at: Date.now() };
      var input = $('flashMcuKey');
      if (input) input.value = res.key16;
      var msg = res.tail6
        ? T('unlock.keyMcuOk', { key: res.key16, tail: res.tail6 })
        : T('unlock.keyMcuOkNoTail', { key: res.key16 });
      keyReadState = msg;
      mcuKeyState = msg;
      log('sys', 'MCU-Schlüssel per ROP gelesen (MCU ' + (res.version || '?') + ', XTEA-16): ' + res.key16 + (res.tail6 ? ' · Rest ' + res.tail6 : ''));
    } catch (err) {
      keyReadState = T('unlock.keyMcuFail', { m: err && err.message ? err.message : String(err) });
      mcuKeyState = keyReadState;
      log('err', keyReadState);
    } finally {
      keyReadBusy = false;
      renderAll();
    }
  }

  function renderUnlock() {
    var s = bt.state;
    /* Sperrstatus ist nicht lesbar: kein Register ist belegt. */
    setNa('unlockMcuLock', '', false);
    setNa('unlockVcuLock', '', false);
    setNa('unlockMcuCipher', s.fwRaw.mcu != null ? (cipherFor('MCU', s.fwRaw.mcu) || T('fw.unassignedShort')) : '', s.fwRaw.mcu != null);
    setNa('unlockVcuCipher', s.fwRaw.vcu != null ? (cipherFor('VCU', s.fwRaw.vcu) || T('fw.unassignedShort')) : '', s.fwRaw.vcu != null);

    var m = model();
    var stText;
    if (!s.connected) stText = T('unlock.needConn');
    else if (!m || !(m.id === 'g3' || m.id === 'zt3' || m.id === 'f3')) stText = T('unlock.onlyG3');
    else {
      var mc = s.fwRaw.mcu != null ? (cipherFor('MCU', s.fwRaw.mcu) || T('fw.unassignedShort')) : T('na');
      var vc = s.fwRaw.vcu != null ? (cipherFor('VCU', s.fwRaw.vcu) || T('fw.unassignedShort')) : T('na');
      stText = T('unlock.detected', { mcu: s.fw.mcu || T('na'), mc: mc, vcu: s.fw.vcu || T('na'), vc: vc });
    }
    txt('unlockState', stText);
    var idNow = (s.modelId && M[s.modelId]) ? s.modelId : activeId();
    var canVcu = !!(s.connected && vcuX3(idNow) && vcuPairedOk(s, idNow) && !vcuUnlockBusy && !s.flashing && !s.busy);
    txt('unlockVcuGate', vcuGateInfo ? vcuGateLabel(vcuGateInfo) : '–');
    txt('unlockVcuUid', vcuUidHex || '–');
    txt('unlockVcuState', vcuUnlockState || T('unlock.vcuReady'));
    ['btnVcuGate', 'btnVcuActivate', 'btnVcuDeactivate'].forEach(function (bid) {
      var b = $(bid);
      if (b) b.disabled = !canVcu;
    });
    var riskEl = $('unlockKeyRisk');
    var keyReady = !!(canVcu && !keyReadBusy && riskEl && riskEl.checked);
    var vprof = vcuKeySupportInfo();
    var bVcuKey = $('btnReadVcuKey');
    if (bVcuKey) bVcuKey.disabled = !(keyReady && !!vprof);
    var bMcuKey = $('btnReadMcuKeyRop');
    if (bMcuKey) bMcuKey.disabled = !(keyReady && mcuKeyRopSupportOk());
    txt('unlockVcuKeyOut', keyInfoText(readVcuKeyInfo));
    txt('unlockMcuKeyOut', keyInfoText(readMcuKeyInfo));
    txt('unlockKeyState', keyReadState || T('unlock.keyReady'));
    txt('unlockVersionNote', unlockVersionNoteText(s, idNow));
    renderUnlockSn();
  }

  /* ---------------- Firmware-Datei analysieren ---------------- */

  function scanStrings(bytes) {
    var n = Math.min(bytes.length, 262144);
    var chunks = [];
    var cur = '';
    for (var i = 0; i < n; i++) {
      var b = bytes[i];
      if (b >= 0x20 && b <= 0x7e) {
        cur += String.fromCharCode(b);
      } else {
        if (cur.length >= 3) chunks.push(cur);
        cur = '';
      }
    }
    if (cur.length >= 3) chunks.push(cur);
    return chunks.join(' ');
  }

  async function sha256Hex(bytes) {
    try {
      if (!(window.crypto && window.crypto.subtle && window.crypto.subtle.digest)) return null;
      var buf = await window.crypto.subtle.digest('SHA-256', bytes);
      return Array.prototype.map.call(new Uint8Array(buf), function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
    } catch (e) { return null; }
  }

  function matchFwVersion(version, modelId) {
    var code = verCode(version);
    if (isNaN(code)) return null;
    var base = fwFirmwareBase();
    for (var i = 0; i < base.length; i++) {
      if (fwMatches(base[i], code, modelId || activeId())) return base[i];
    }
    return null;
  }

  /* Heuristische Analyse einer lokalen Datei. Klartext-Suche nach Version und Steuergerät.
     Signatur und Freigabe kann die App nicht prüfen; beides wird ehrlich als fehlend gemeldet. */
  async function analyzeFirmware(name, bytes) {
    var info = { name: String(name || 'datei'), size: bytes.length, sha: null, part: null, version: null, cipher: null, tableHit: null, compatible: false, checks: [], at: Date.now() };
    if (bytes.length < 512) {
      info.checks.push({ k: 'size', s: 'fail' });
      return info;
    }
    info.sha = await sha256Hex(bytes);
    var text = scanStrings(bytes);
    var mcuHit = /\bMCU\b/i.test(text) || /\bESC\b/.test(text);
    var vcuHit = /\bVCU\b/i.test(text);
    if (mcuHit && !vcuHit) info.part = 'MCU';
    else if (vcuHit && !mcuHit) info.part = 'VCU';

    var re = /\b\d\.\d\.\d\b/g;
    var vers = [];
    var mm;
    while ((mm = re.exec(text)) && vers.length < 30) {
      if (vers.indexOf(mm[0]) < 0) vers.push(mm[0]);
    }
    var hit = null;
    for (var i = 0; i < vers.length; i++) {
      var h = matchFwVersion(vers[i]);
      if (h && (!info.part || h.part === info.part)) { hit = h; info.version = vers[i]; break; }
    }
    if (!info.version && vers.length) info.version = vers[0];
    if (!hit && info.version) hit = matchFwVersion(info.version);
    if (hit) {
      info.tableHit = hit;
      info.cipher = hit.cipher;
      if (!info.part) info.part = hit.part;
    }
    info.compatible = !!(hit && hit.part === info.part);
    var devOk = ['g3', 'f3', 'zt3'].indexOf(activeId()) >= 0;
    info.checks = [
      { k: 'size', s: 'ok' },
      { k: 'hash', s: info.sha ? 'ok' : 'na' },
      { k: 'part', s: info.part ? 'ok' : 'fail' },
      { k: 'version', s: info.version ? 'ok' : 'fail' },
      { k: 'table', s: info.tableHit ? 'ok' : 'fail' },
      { k: 'cipher', s: info.cipher ? 'ok' : 'fail' },
      { k: 'verify', s: info.sha ? 'fail' : 'na' },
      { k: 'sign', s: 'na' },
      { k: 'release', s: 'na' },
      { k: 'device', s: devOk ? 'ok' : 'fail' },
    ];
    info.verified = false;
    return info;
  }

  function statusBadge(s) {
    var cls = s === 'ok' ? 'ok' : s === 'fail' ? 'no' : s === 'wait' ? 'assumed' : 'dim';
    return '<span class="badge ' + cls + '">' + esc(T('dstat.' + s)) + '</span>';
  }

  function fpErrText(code) {
    var k = 'fp.err.' + code;
    var s = T(k);
    return s === k ? T('fp.err.zipInvalid') : s;
  }

  function flashPhaseText(phase) {
    var keys = {
      encrypt: 'flash.ph.encrypt', begin: 'flash.ph.begin', pages: 'flash.ph.pages',
      checksum: 'flash.ph.checksum', reset: 'flash.ph.reset', wait: 'flash.ph.wait', done: 'flash.ph.done',
    };
    return T(keys[phase] || 'flash.ph.begin');
  }

  /* ---------------- Flash-Overlay ---------------- */
  var flashFxHideT = null;

  function flashFxSet(pct, phaseTxt, sub) {
    var el = $('flashFx');
    if (!el) return;
    var p = Math.max(0, Math.min(100, Math.round(pct || 0)));
    if ($('flashFxRing')) $('flashFxRing').style.setProperty('--p', String(p));
    txt('flashFxPct', String(p));
    if ($('flashFxBar')) $('flashFxBar').style.width = p + '%';
    if (phaseTxt != null) txt('flashFxPhase', phaseTxt);
    if (sub != null) txt('flashFxSub', sub);
  }

  function flashFxStart(part, demo) {
    var el = $('flashFx');
    if (!el) return;
    if (flashFxHideT) { clearTimeout(flashFxHideT); flashFxHideT = null; }
    el.hidden = false;
    el.classList.remove('ok', 'err');
    if ($('flashFxMark')) $('flashFxMark').textContent = '';
    txt('flashFxTitle', 'Flash · ' + part);
    if ($('flashFxDemo')) $('flashFxDemo').hidden = !demo;
    txt('flashFxMsg', '');
    flashFxSet(0, flashPhaseText('encrypt'), '0 / 0');
  }

  function flashFxFinish(ok, msg) {
    var el = $('flashFx');
    if (!el) return;
    el.classList.remove('ok', 'err');
    el.classList.add(ok ? 'ok' : 'err');
    if ($('flashFxMark')) $('flashFxMark').textContent = ok ? '✓' : '✕';
    if (ok) flashFxSet(100, T('flash.fx.done'), '100 %');
    else txt('flashFxPhase', T('flash.fx.fail'));
    txt('flashFxMsg', msg || '');
    if (flashFxHideT) clearTimeout(flashFxHideT);
    flashFxHideT = setTimeout(function () {
      var e2 = $('flashFx');
      if (e2) e2.hidden = true;
      flashFxHideT = null;
    }, ok ? 2300 : 3200);
  }

  function flashStepText(err) {
    if (err && err.step === 'start_update') return T('flash.step.start');
    if (err && err.step === 'update_checksum') return T('flash.step.cs');
    var n = err && err.page ? err.page : ((fwFlash.page || 0) + 1);
    return T('flash.step.page', { n: n });
  }

  function flashErrorText(err) {
    var code = err && err.code;
    if (code === 'IAP_ACK') {
      if (err.ack === 1) return T('flash.errAck1');
      if (err.ack === 7) return T('flash.errAck7', { step: flashStepText(err) });
      if (err.ack === 255) return T('flash.errAck255');
      return T('flash.errAck', { c: String(err.ack) });
    }
    if (code === 'IAP_TIMEOUT') return T('flash.errTimeout');
    if (code === 'IAP_DISCONNECTED' || code === 'NO_DEVICE' || (err && err.name === 'NetworkError')) return T('flash.errDisconnected');
    if (code === 'FLASH_PAIR') return T('flash.needPair');
    return T('flash.errGeneric', { m: String(err && err.message ? err.message : err) });
  }

  /* Board und Übertragungs-Cipher richten sich nach der LAUFENDEN Version:
   *   MCU: XTEA wenn 1.6.0 <= v < 2.0.0, sonst TEA; Board x3_MCU_AT32.
   *   VCU: XTEA wenn 1.6.3 <= v < 2.0.0, sonst TEA; Board g3_VCU_AT32_EXT_FLASH bei 2.0.0–3.255.x.
   *   BLE: TEA; Board g3_BLE. */
  function flashVersionText(comp) {
    var s = bt.state;
    if (comp === 'MCU') return s.fw.mcu || '–';
    if (comp === 'VCU') return s.fw.vcu || '–';
    return T('flash.bleVer');
  }

  function boardForCurrent(comp) {
    var s = bt.state;
    var mid = (s.connected && s.modelId) ? s.modelId : activeId();
    if (comp === 'MCU') return 'x3_MCU_AT32';
    if (comp === 'BLE') return mid === 'zt3' ? 'zt3_BLE' : (mid === 'f3' ? 'f3_BLE' : 'g3_BLE');
    if (comp === 'VCU') {
      if (mid === 'zt3') return 'zt3_VCU_AT32';
      if (mid === 'f3') return 'f3_VCU_AT32';
      var raw = s.fwRaw.vcu;
      if (raw == null) return null;
      return (raw >= 0x200 && raw <= 0x3FF) ? 'g3_VCU_AT32_EXT_FLASH' : 'g3_VCU_AT32';
    }
    return null;
  }

  function flashGenForCurrent(comp) {
    var s = bt.state;
    var mid = (s.connected && s.modelId) ? s.modelId : activeId();
    if (comp === 'BLE') return genFor(mid, comp, 0);
    var raw = comp === 'MCU' ? s.fwRaw.mcu : s.fwRaw.vcu;
    if (raw == null) return null;
    return genFor(mid, comp, raw);
  }

  function flashPrereq(direct) {
    if (!lastFlashPkg || !lastFlashPkg.ok) return { ok: false, msg: T('flash.onlyVerified') };
    if (lastFlashPkg.flashable === false) return { ok: false, msg: T('flash.shfwOnly') };
    if (lastFlashPkg.customBle) {
      if (lastFlashPkg.model !== 'g3' || lastFlashPkg.comp !== 'BLE') return { ok: false, msg: T('blec.onlyG3') };
      if (bt.state.connected && bt.state.modelId && bt.state.modelId !== 'g3') return { ok: false, msg: T('blec.onlyG3') };
    }
    if (fwFlash.active || bt.state.flashing) return { ok: false, msg: T('flash.running') };
    var s = bt.state;
    if (!s.connected) {
      if (s.pairState === 'waiting') return { ok: false, msg: T('flash.pressPower') };
      if (s.pairState === 'handshake' || s.pairState === 'confirmed') return { ok: false, msg: T('flash.pairing') };
      return { ok: false, msg: T('flash.needConn') };
    }
    var mid = s.modelId;
    if (!mid || ['g3', 'f3', 'zt3'].indexOf(mid) < 0) return { ok: false, msg: T('flash.onlyG3') };
    if (mid === 'g3') {
      if (s.protocol !== 'g3') return { ok: false, msg: T('flash.onlyG3') };
      if (s.pairState !== 'paired') return { ok: false, msg: s.pairState === 'waiting' ? T('flash.pressPower') : T('flash.needPair') };
    } else if (s.protocol !== 'classic') {
      return { ok: false, msg: T('flash.onlyG3') };
    }
    if (lastFlashPkg.model && lastFlashPkg.model !== mid) {
      return { ok: false, msg: T('flash.wrongModel', { pkg: T('model.' + lastFlashPkg.model), dev: T('model.' + mid) }) };
    }
    var comp = lastFlashPkg.comp;
    /* F3 VCU: Firmware über 61312 Byte überschreibt laut N-SAK die Fahrzeugkonfiguration. */
    if (mid === 'f3' && comp === 'VCU' && lastFlashPkg.fwSize > 61312) {
      return { ok: false, msg: T('flash.f3VcuTooBig', { n: lastFlashPkg.fwSize }) };
    }
    if ((comp === 'MCU' && s.fwRaw.mcu == null) || (comp === 'VCU' && s.fwRaw.vcu == null)) {
      return { ok: false, msg: T('flash.needVer', { part: comp }) };
    }
    var gen = flashGenForCurrent(comp);
    if (!gen) return { ok: false, msg: T('flash.verUnknown', { part: comp, v: flashVersionText(comp) }) };
    var pkgGen = String((lastFlashPkg && lastFlashPkg.gen) || (lastFlashPkg && lastFlashPkg.entry && lastFlashPkg.entry.gen) || '').toLowerCase();
    /* Entsperrter XTEA-Controller (VCU oder MCU): TEA-Paket wird mit XTEA umgepackt (Downgrade). */
    var wrapTea = !!(gen === 'xtea' && pkgGen === 'tea' && (comp === 'VCU' || comp === 'MCU'));
    if (pkgGen && pkgGen !== gen && !wrapTea) {
      return { ok: false, msg: T('flash.genMismatch', { part: comp, cur: flashVersionText(comp), curgen: gen.toUpperCase(), v: lastFlashPkg.version, pkgGen: pkgGen.toUpperCase() }) };
    }
    var wantBoard = boardForCurrent(comp);
    if (wantBoard && lastFlashPkg.board && lastFlashPkg.board !== wantBoard) {
      return {
        ok: false, msg: T('flash.boardMismatch', {
          part: comp, cur: flashVersionText(comp), board: wantBoard, pkgBoard: lastFlashPkg.board, v: lastFlashPkg.version,
        }),
      };
    }
    var r = $('flashChkRisk'), u = $('flashChkUnlocked'), p = $('flashChkPower');
    if (!direct && !(r && r.checked && u && u.checked && p && p.checked)) return { ok: false, msg: T('flash.needChk') };
    var keyTxt = flashMcuKeyText();
    var vcuKeyTxt = flashVcuKeyText();
    var sameGen = !!(pkgGen && pkgGen === gen);
    var teaSame = !!(comp === 'MCU' && gen === 'tea' && pkgGen === 'tea');
    var mcuKeyRelevant = !!(comp === 'MCU' && (wrapTea || sameGen));
    var vcuKeyRelevant = !!(comp === 'VCU' && (wrapTea || sameGen));
    if (mcuKeyRelevant && keyTxt && !flashMcuKeyParse(keyTxt).ok) {
      return { ok: false, msg: T('flash.mcuKeyBad') };
    }
    if (vcuKeyRelevant && vcuKeyTxt && !flashVcuKeyParse(vcuKeyTxt).ok) {
      return { ok: false, msg: T('flash.vcuKeyBad') };
    }
    if (comp === 'MCU') {
      if (keyTxt && (wrapTea || sameGen || teaSame)) {
        var mk = wrapTea ? 'flash.readyWrapKey' : (sameGen && gen === 'xtea' ? 'flash.readyKeyMcu' : 'flash.readyTeaKey');
        return { ok: true, msg: T(mk, { part: comp, cur: flashVersionText(comp), v: lastFlashPkg.version, c: gen.toUpperCase() }) };
      }
      if (wrapTea) return { ok: true, msg: T('flash.readyWrap', { part: comp, cur: flashVersionText(comp), v: lastFlashPkg.version, c: gen.toUpperCase(), pkg: pkgGen.toUpperCase() }) };
    } else if (comp === 'VCU') {
      if (vcuKeyTxt && (wrapTea || sameGen)) {
        var vk = wrapTea ? 'flash.readyWrapKeyVcu' : 'flash.readyKeyVcu';
        return { ok: true, msg: T(vk, { part: comp, cur: flashVersionText(comp), v: lastFlashPkg.version, c: gen.toUpperCase() }) };
      }
      if (wrapTea) return { ok: true, msg: T('flash.readyWrap', { part: comp, cur: flashVersionText(comp), v: lastFlashPkg.version, c: gen.toUpperCase(), pkg: pkgGen.toUpperCase() }) };
    }
    return { ok: true, msg: T('flash.ready', { part: comp, cur: flashVersionText(comp), v: lastFlashPkg.version, c: gen.toUpperCase() }) };
  }

  /* Optionaler MCU-Schlüssel des Rollers: 16 Zeichen oder 32 Hex (16 Byte).
     Nur im Speicher, nie gespeichert. Quelle z. B. Register 0xF0 (wie OpenX3) oder KeyDB. */
  function flashMcuKeyText() {
    var el = $('flashMcuKey');
    return el ? String(el.value || '').replace(/^\s+|\s+$/g, '') : '';
  }

  function flashMcuKeyParse(t) {
    t = String(t == null ? '' : t).replace(/^\s+|\s+$/g, '');
    if (!t) return { ok: true, empty: true, bytes: null };
    if (/^[0-9a-fA-F]{32}$/.test(t)) {
      var b = new Uint8Array(16);
      for (var i = 0; i < 16; i++) b[i] = parseInt(t.substr(i * 2, 2), 16);
      return { ok: true, empty: false, bytes: b };
    }
    if (t.length === 16) {
      var c = new Uint8Array(16);
      for (var j = 0; j < 16; j++) c[j] = t.charCodeAt(j) & 0xFF;
      return { ok: true, empty: false, bytes: c };
    }
    return { ok: false, empty: false, bytes: null };
  }

  function flashMcuKeyBytes() {
    var p = flashMcuKeyParse(flashMcuKeyText());
    return p.ok && !p.empty ? p.bytes : null;
  }

  /* VCU-Schlüssel: 16 Zeichen, 32 Hex oder 22 Zeichen (16 Byte TEA + 6 Byte Rest). */
  function flashVcuKeyText() {
    var el = $('flashVcuKey');
    return el ? String(el.value || '').replace(/^\s+|\s+$/g, '') : '';
  }

  function flashVcuKeyParse(t) {
    t = String(t == null ? '' : t).replace(/^\s+|\s+$/g, '');
    if (!t) return { ok: true, empty: true, bytes: null, tail6: null };
    if (/^[0-9a-fA-F]{32}$/.test(t)) {
      var b = new Uint8Array(16);
      for (var i = 0; i < 16; i++) b[i] = parseInt(t.substr(i * 2, 2), 16);
      return { ok: true, empty: false, bytes: b, tail6: null };
    }
    if (t.length === 16 || t.length === 22) {
      var c = new Uint8Array(16);
      for (var j = 0; j < 16; j++) c[j] = t.charCodeAt(j) & 0xFF;
      return { ok: true, empty: false, bytes: c, tail6: t.length === 22 ? t.slice(16) : null };
    }
    return { ok: false, empty: false, bytes: null, tail6: null };
  }

  function flashVcuKeyBytes() {
    var p = flashVcuKeyParse(flashVcuKeyText());
    return p.ok && !p.empty ? p.bytes : null;
  }

  function keyInfoText(info) {
    if (!info) return '–';
    return info.key16 + (info.tail6 ? ' · ' + info.tail6 : '');
  }

  /* Liest den MCU-Schlüsselblock über BLE: Ziel MCU 0x02, Register 0xF0.
     Erst 22 Byte (16 Byte Schlüssel + 6 Byte Rest, wie OpenX3). Bleibt das
     leer oder fehlschlägt es, folgen Leseversuche auf demselben dokumentierten
     Register mit anderen Längen (16, 32, 6 Byte) und eine Wiederholung mit
     22 Byte. Reiner Lesevorgang – kein Schreiben, kein Unlock. */
  async function readMcuKeyFromScooter() {
    if (mcuKeyBusy) return;
    var s = bt.state;
    var x3 = s.modelId === 'g3' || s.modelId === 'f3' || s.modelId === 'zt3';
    var pairedOk = s.modelId === 'g3' ? (s.protocol === 'g3' && s.pairState === 'paired') : (s.protocol === 'classic');
    if (!s.connected || !x3 || !pairedOk || !bt.readRaw) {
      mcuKeyState = T('flash.readKeyNeed');
      renderFwAnalysis();
      return;
    }
    mcuKeyBusy = true;
    mcuKeyState = T('flash.readKeyProbeBusy');
    renderFwAnalysis();
    try {
      var tries = [];
      if (typeof bt.readMcuKeyProbe === 'function') {
        tries = await bt.readMcuKeyProbe(1800);
      } else {
        var raw = await bt.readRaw(0x02, 0xF0, 22, 2200);
        var rawBytes = Array.prototype.slice.call(raw || []);
        var rawZero = rawBytes.length > 0 && rawBytes.every(function (b) { return b === 0 || b === 0xFF; });
        tries = [{ len: 22, ok: rawBytes.length >= 16 && !rawZero, bytes: rawBytes, error: null }];
      }
      var found = null;
      var parts = [];
      tries.forEach(function (t) {
        var tb = Array.prototype.slice.call(t.bytes || []);
        var res;
        if (t.ok) res = T('flash.readKeyProbeOk', { n: tb.length });
        else if (t.error) res = t.error;
        else if (tb.length === 0) res = T('flash.readKeyProbeNoAnswer');
        else if (tb.length < 16) res = T('flash.readKeyProbeShort', { n: tb.length });
        else res = T('flash.readKeyProbeEmpty', { n: tb.length });
        parts.push(T('flash.readKeyProbeTry', { len: t.len, res: res }));
        log(t.ok ? 'sys' : 'err', 'MCU 0xF0 (' + t.len + ' Byte): ' + res);
        if (t.ok && !found) found = t;
      });
      if (found) {
        var data = Array.prototype.slice.call(found.bytes || []);
        var key = data.slice(0, 16);
        var tail = data.slice(16, 22);
        var ascii = String.fromCharCode.apply(null, key);
        var printable = /^[\x20-\x7e]{16}$/.test(ascii);
        var hexKey = bt.toHex(key);
        var tailHex = tail.length ? bt.toHex(tail) : '–';
        var input = $('flashMcuKey');
        if (input) input.value = printable ? ascii : hexKey.replace(/\s+/g, '');
        mcuKeyState = found.len === 22
          ? (printable ? T('flash.readKeyOk', { key: ascii, tail: tailHex }) : T('flash.readKeyOkHex', { key: hexKey, tail: tailHex }))
          : T('flash.readKeyOkAlt', { n: data.length, key: printable ? ascii : hexKey, tail: tailHex });
        log('sys', 'MCU-Schlüssel über BLE gelesen (' + data.length + ' Byte, Länge ' + found.len + '). Er bleibt nur im Speicher.');
      } else {
        mcuKeyState = T('flash.readKeyProbeFail', { tries: parts.join(' · ') });
        log('err', mcuKeyState);
      }
    } catch (err) {
      mcuKeyState = T('flash.readKeyFail', { m: err && err.message ? err.message : String(err) });
      log('err', mcuKeyState);
    } finally {
      mcuKeyBusy = false;
      renderFwAnalysis();
    }
  }

  function resetFlashRun() {
    fwFlash.active = false;
    fwFlash.phase = '';
    fwFlash.pct = 0;
    fwFlash.page = 0;
    fwFlash.pages = 0;
    fwFlash.result = null;
    fwFlash.error = null;
    fwFlash.direct = false;
    mcuKeyState = '';
    vcuKeyState = '';
    flashExportState = '';
    ['flashChkRisk', 'flashChkUnlocked', 'flashChkPower'].forEach(function (id) {
      var el = $(id);
      if (el) el.checked = false;
    });
  }

  function flashFactsHtml(a) {
    function row(k, v) { return '<div><dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd></div>'; }
    var nf = lang === 'en' ? 'en-US' : 'de-DE';
    var html = row(T('file.facts.name'), a.name) + row(T('file.facts.size'), (a.size || 0).toLocaleString(nf) + ' Byte');
    if (a.kind === 'zip') {
      html += row(T('file.facts.sha'), a.sha || T('na'));
      html += row(T('file.facts.fwsize'), (a.fwSize || 0).toLocaleString(nf) + ' Byte');
      html += row(T('fp.facts.fwsha'), a.fwSha || T('na'));
    } else {
      html += row(T('fp.facts.fwsha'), a.fwSha || a.sha || T('na'));
    }
    html += row(T('file.facts.part'), a.part || '–');
    html += row(T('fw.version'), a.version + (a.flagLabel ? ' · ' + a.flagLabel : ''));
    html += row(T('fp.facts.gen'), T('flash.gen.' + a.gen) + ' · ' + a.cipher);
    html += row(T('fp.facts.board'), a.board || '–');
    html += row(T('file.facts.install'), a.flashable === false ? T('file.installShfw') : T('file.installVerified'));
    return html;
  }

  function renderFwAnalysis() {
    var factsEl = $('fwFileFacts');
    var checksEl = $('fwFileChecks');
    if (!factsEl || !checksEl) return;
    var a = lastFwAnalysis;
    var pkg = lastFlashPkg && lastFlashPkg.ok ? lastFlashPkg : null;
    var isVerified = !!(a && a.verified && pkg);
    var isPatched = !!(a && a.patched && pkg);
    var isCustom = !!(a && a.custom);
    var isFlashable = !!((isVerified || isPatched || isCustom) && pkg && pkg.flashable !== false);
    if (!a) {
      factsEl.hidden = true;
      factsEl.innerHTML = '';
      checksEl.innerHTML = '';
    } else if (a.err) {
      factsEl.hidden = false;
      factsEl.innerHTML = '<div><dt>' + esc(T('file.facts.name')) + '</dt><dd>' + esc(a.name) + '</dd></div>';
      checksEl.innerHTML = '<li class="no"><span>' + esc(T(a.err === 'tooBig' ? 'file.tooBig' : 'file.readErr')) + '</span>' + statusBadge('fail') + '</li>';
    } else if (isCustom) {
      var cnf = lang === 'en' ? 'en-US' : 'de-DE';
      factsEl.hidden = false;
      var cErr = a.pkgError ? T('blec.err.' + a.pkgError) : '';
      if (cErr === 'blec.err.' + a.pkgError) cErr = T('blec.err.zipInvalid');
      factsEl.innerHTML = '<div><dt>' + esc(T('file.facts.name')) + '</dt><dd>' + esc(a.name) + '</dd></div>'
        + '<div><dt>' + esc(T('file.facts.size')) + '</dt><dd>' + esc((a.size || 0).toLocaleString(cnf) + ' Byte') + '</dd></div>'
        + '<div><dt>' + esc(T('blec.fact.base')) + '</dt><dd>' + esc(a.customBase || '–') + '</dd></div>'
        + '<div><dt>' + esc(T('file.facts.part')) + '</dt><dd>' + esc(a.part || 'BLE') + '</dd></div>'
        + '<div><dt>' + esc(T('fw.version')) + '</dt><dd>' + esc(a.version || '–') + '</dd></div>'
        + '<div><dt>' + esc(T('blec.fact.md5')) + '</dt><dd>' + esc(a.md5 || T('na')) + '</dd></div>'
        + '<div><dt>' + esc(T('fp.facts.fwsha')) + '</dt><dd>' + esc(a.fwSha || T('na')) + '</dd></div>'
        + '<div><dt>' + esc(T('fp.facts.board')) + '</dt><dd>' + esc(a.board || '–') + '</dd></div>';
      var cch = '';
      (a.checks || []).forEach(function (c) {
        var cls = c.s === 'ok' ? 'ok' : c.s === 'fail' ? 'no' : '';
        cch += '<li class="' + cls + '"><span>' + esc(T('blec.chk.' + c.k)) + '</span>' + statusBadge(c.s) + '</li>';
      });
      cch += '<li class="' + (a.verified ? 'ok' : 'no') + '"><span>' + esc(a.verified ? T('blec.installOk') : (cErr || T('blec.installNo'))) + '</span></li>';
      checksEl.innerHTML = cch;
    } else if (a.pkgError) {
      factsEl.hidden = false;
      factsEl.innerHTML = '<div><dt>' + esc(T('file.facts.name')) + '</dt><dd>' + esc(a.name) + '</dd></div>'
        + '<div><dt>' + esc(T('file.facts.size')) + '</dt><dd>' + esc(a.size.toLocaleString(lang === 'en' ? 'en-US' : 'de-DE') + ' Byte') + '</dd></div>';
      checksEl.innerHTML = '<li class="no"><span>' + esc(fpErrText(a.pkgError)) + '</span>' + statusBadge('fail') + '</li>';
    } else if (a.checks.length === 1 && a.checks[0].k === 'size' && a.checks[0].s === 'fail') {
      factsEl.hidden = false;
      factsEl.innerHTML = '<div><dt>' + esc(T('file.facts.name')) + '</dt><dd>' + esc(a.name) + '</dd></div>';
      checksEl.innerHTML = '<li class="no"><span>' + esc(T('file.tooSmall')) + '</span>' + statusBadge('fail') + '</li>';
    } else if (isPatched) {
      factsEl.hidden = false;
      var pnf = lang === 'en' ? 'en-US' : 'de-DE';
      var pnotes = (a.patchNotes || []).join(' · ');
      factsEl.innerHTML = '<div><dt>' + esc(T('file.facts.name')) + '</dt><dd>' + esc(a.name) + '</dd></div>'
        + '<div><dt>' + esc(T('file.facts.size')) + '</dt><dd>' + esc((a.fwSize || a.size || 0).toLocaleString(pnf) + ' Byte') + '</dd></div>'
        + '<div><dt>' + esc(T('file.facts.part')) + '</dt><dd>' + esc(a.part || '–') + '</dd></div>'
        + '<div><dt>' + esc(T('fw.version')) + '</dt><dd>' + esc(a.version || '–') + '</dd></div>'
        + '<div><dt>' + esc(T('fp.facts.fwsha')) + '</dt><dd>' + esc(a.fwSha || a.sha || T('na')) + '</dd></div>'
        + '<div><dt>' + esc(T('fp.facts.board')) + '</dt><dd>' + esc(a.board || '–') + '</dd></div>';
      checksEl.innerHTML = '<li class="ok"><span>' + esc(T('tune.patchChkBack') + (pnotes ? ': ' + pnotes : '')) + '</span></li>'
        + '<li class="no"><span>' + esc(T('tune.patchChkHash')) + '</span></li>';
    } else if (isVerified) {
      factsEl.hidden = false;
      factsEl.innerHTML = flashFactsHtml(a);
      var fch = '';
      a.checks.forEach(function (c) {
        var cls = c.s === 'ok' ? 'ok' : c.s === 'fail' ? 'no' : '';
        fch += '<li class="' + cls + '"><span>' + esc(T('fp.chk.' + c.k)) + '</span>' + statusBadge(c.s) + '</li>';
      });
      if (pkg.flashable === false) {
        fch += '<li class="no"><span>' + esc(T('flash.shfwOnly')) + '</span>' + statusBadge('fail') + '</li>';
      }
      checksEl.innerHTML = fch;
    } else {
      factsEl.hidden = false;
      var sizeTxt = a.size.toLocaleString(lang === 'en' ? 'en-US' : 'de-DE') + ' Byte';
      var rows = [
        [T('file.facts.name'), a.name],
        [T('file.facts.size'), sizeTxt],
        [T('file.facts.sha'), a.sha || T('na')],
        [T('file.facts.part'), a.part || T('file.unknownPart')],
        [T('fw.version'), a.version || T('fw.noversion')],
        [T('fw.cipher'), a.cipher || T('fw.unassignedShort')],
        [T('file.facts.compat'), a.tableHit ? T('file.compatOk') : T('file.compatNo')],
        [T('file.facts.install'), T('file.installState')],
      ];
      var dh = '';
      rows.forEach(function (r) { dh += '<div><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>'; });
      factsEl.innerHTML = dh;
      var ch = '';
      a.checks.forEach(function (c) {
        var label = T('file.chk.' + c.k);
        if (c.k === 'hash' && c.s === 'na') label = T('file.chk.hashNa');
        if (c.k === 'device' && c.s === 'fail') label = T('file.chk.deviceNo');
        var cls2 = c.s === 'ok' ? 'ok' : c.s === 'fail' ? 'no' : '';
        ch += '<li class="' + cls2 + '"><span>' + esc(label) + '</span>' + statusBadge(c.s) + '</li>';
      });
      checksEl.innerHTML = ch;
    }

    var gate = $('flashGate');
    if (gate) gate.hidden = !isFlashable;
    var locked = fwFlash.active || bt.state.flashing;
    ['flashChkRisk', 'flashChkUnlocked', 'flashChkPower'].forEach(function (id) {
      var el = $(id);
      if (el) el.disabled = !isFlashable || locked;
    });
    if ($('fwFile')) $('fwFile').disabled = locked;
    var keyWrap = $('flashMcuKeyWrap');
    var keyInput = $('flashMcuKey');
    var curMcuGen = flashGenForCurrent('MCU');
    var curVcuGen = flashGenForCurrent('VCU');
    var pkgGenNow = pkg ? String(pkg.gen || '').toLowerCase() : '';
    var showKey = !!(isFlashable && pkg && pkg.comp === 'MCU' && (pkgGenNow === 'tea' || (pkgGenNow === 'xtea' && curMcuGen === 'xtea')) && (curMcuGen === 'xtea' || curMcuGen === 'tea'));
    if (keyWrap) keyWrap.hidden = !showKey;
    if (keyInput) keyInput.disabled = !showKey || locked || mcuKeyBusy || keyReadBusy;
    var keyBtn = $('btnReadMcuKey');
    var canReadKey = !!(bt.state.connected && ['g3', 'f3', 'zt3'].indexOf(bt.state.modelId) >= 0 && (bt.state.modelId !== 'g3' || bt.state.pairState === 'paired'));
    if (keyBtn) {
      keyBtn.disabled = !showKey || locked || mcuKeyBusy || keyReadBusy || !canReadKey;
      keyBtn.textContent = mcuKeyBusy ? T('flash.readKeyBusy') : T('flash.readKeyBtn');
    }
    var keyStateEl = $('flashMcuKeyState');
    if (keyStateEl) {
      keyStateEl.hidden = !(showKey && mcuKeyState);
      keyStateEl.textContent = showKey ? mcuKeyState : '';
    }
    var mcuRopBtn = $('btnReadMcuKeyRopFlash');
    if (mcuRopBtn) {
      mcuRopBtn.disabled = !showKey || locked || keyReadBusy || !canReadKey || !mcuKeyRopSupportOk();
      mcuRopBtn.textContent = T('flash.readMcuRopBtn');
    }
    var vcuKeyWrap = $('flashVcuKeyWrap');
    var vcuKeyInput = $('flashVcuKey');
    var showVcuKey = !!(isFlashable && pkg && pkg.comp === 'VCU' && (pkgGenNow === 'tea' || pkgGenNow === 'xtea') && (curVcuGen === 'tea' || curVcuGen === 'xtea'));
    if (vcuKeyWrap) vcuKeyWrap.hidden = !showVcuKey;
    if (vcuKeyInput) vcuKeyInput.disabled = !showVcuKey || locked || keyReadBusy;
    var vcuKeyBtn = $('btnReadVcuKeyFlash');
    if (vcuKeyBtn) {
      vcuKeyBtn.disabled = !showVcuKey || locked || keyReadBusy || !canReadKey || !vcuKeySupportInfo();
      vcuKeyBtn.textContent = T('flash.readVcuKeyBtn');
    }
    var vcuKeyStateEl = $('flashVcuKeyState');
    if (vcuKeyStateEl) {
      vcuKeyStateEl.hidden = !(showVcuKey && vcuKeyState);
      vcuKeyStateEl.textContent = showVcuKey ? vcuKeyState : '';
    }
    var exportBtn = $('btnExportFlashFile');
    if (exportBtn) exportBtn.disabled = !(isFlashable && !locked && !keyReadBusy);
    txt('fwExportState', flashExportState);

    if (fwFlash.direct && $('g3FwPatchStatus')) {
      var wrapT = $('g3FwPatchBar');
      var barT = $('g3FwPatchProgress');
      if (fwFlash.active) {
        if (wrapT) wrapT.hidden = false;
        if (barT) barT.style.width = Math.max(0, Math.min(100, fwFlash.pct)) + '%';
        var phT = flashPhaseText(fwFlash.phase);
        var prgT = fwFlash.pages ? T('flash.progress', { pct: fwFlash.pct, page: fwFlash.page, pages: fwFlash.pages }) : '';
        txt('g3FwPatchStatus', prgT ? (phT + ' · ' + prgT) : phT);
      } else if (fwFlash.result || fwFlash.error) {
        if (wrapT) wrapT.hidden = false;
        if (barT) barT.style.width = (fwFlash.result ? 100 : (fwFlash.pct || 0)) + '%';
        txt('g3FwPatchStatus', fwFlash.error || fwFlash.result);
      }
    }
    if ($('cfwStatus')) {
      var cw = $('cfwFlashBar'), cb = $('cfwFlashProgress');
      if (fwFlash.active && fwFlash.direct && cfwBusy) {
        if (cw) cw.hidden = false;
        if (cb) cb.style.width = Math.max(0, Math.min(100, fwFlash.pct)) + '%';
        var cph = flashPhaseText(fwFlash.phase);
        var cprg = fwFlash.pages ? T('flash.progress', { pct: fwFlash.pct, page: fwFlash.page, pages: fwFlash.pages }) : '';
        txt('cfwStatus', cprg ? (cph + ' · ' + cprg) : cph);
      } else if (fwFlash.direct && cfwBusy && (fwFlash.result || fwFlash.error)) {
        if (cw) cw.hidden = false;
        if (cb) cb.style.width = (fwFlash.result ? 100 : (fwFlash.pct || 0)) + '%';
        txt('cfwStatus', fwFlash.error || fwFlash.result);
      }
      var cfb = $('btnCfwFlash');
      if (cfb) cfb.disabled = !(cfwBuilt && !fwFlash.active && !bt.state.flashing && !cfwBusy);
    }
    if ($('cfwVcuStatus')) {
      var vw = $('cfwVcuFlashBar'), vb = $('cfwVcuFlashProgress');
      if (fwFlash.active && fwFlash.direct && cfwVcuBusy) {
        if (vw) vw.hidden = false;
        if (vb) vb.style.width = Math.max(0, Math.min(100, fwFlash.pct)) + '%';
        var vph = flashPhaseText(fwFlash.phase);
        var vprg = fwFlash.pages ? T('flash.progress', { pct: fwFlash.pct, page: fwFlash.page, pages: fwFlash.pages }) : '';
        txt('cfwVcuStatus', vprg ? (vph + ' · ' + vprg) : vph);
      } else if (fwFlash.direct && cfwVcuBusy && (fwFlash.result || fwFlash.error)) {
        if (vw) vw.hidden = false;
        if (vb) vb.style.width = (fwFlash.result ? 100 : (fwFlash.pct || 0)) + '%';
        txt('cfwVcuStatus', fwFlash.error || fwFlash.result);
      }
      var vfb = $('btnCfwVcuFlash');
      if (vfb) vfb.disabled = !(cfwVcuBuilt && !fwFlash.active && !bt.state.flashing && !cfwVcuBusy);
    }
    if ($('cfwPageStatus')) cfwPageMirror();

    var btn = $('btnFwFlash');
    var bar = $('fwProgress');
    var ptxt = $('fwProgressTxt');
    var pre = flashPrereq();
    if (btn) {
      btn.textContent = T('fw.flash');
      if (fwFlash.active || bt.state.flashing) {
        btn.textContent = T('flash.running');
        btn.disabled = true;
      } else {
        btn.disabled = !(isFlashable && pre.ok);
      }
    }
    if (fwFlash.active) {
      if (bar) bar.style.width = Math.max(0, Math.min(100, fwFlash.pct)) + '%';
      var ph = flashPhaseText(fwFlash.phase);
      var prg = fwFlash.pages ? T('flash.progress', { pct: fwFlash.pct, page: fwFlash.page, pages: fwFlash.pages }) : '';
      txt('fwFlashState', ph);
      txt('fwProgressTxt', prg ? (ph + ' · ' + prg) : ph);
    } else {
      if (bar) bar.style.width = (fwFlash.result ? 100 : (fwFlash.pct || 0)) + '%';
      var readyMsg = pre.msg;
      if (pkg && pkg.customBle && pre.ok) readyMsg = T('blec.ready', { v: pkg.version });
      txt('fwFlashState', isFlashable ? readyMsg : (pkg && pkg.flashable === false ? T('flash.shfwOnly') : (a && a.pkgError ? fpErrText(a.pkgError) : T('flash.onlyVerified'))));
      txt('fwProgressTxt', fwFlash.error || fwFlash.result || '');
    }
  }

  /* Reihenfolge der Firmware-Bibliothek: beste Version oben, dann neuste bis älteste.
     Beste Version (vom Nutzer bestätigt): Max G3 VCU 1.6.6. Andere Typen/Modelle:
     neuste Version oben. SHFW-Betas stehen am Ende, weil VEXAR sie nicht flasht. */
  var LIB_BEST = { g3: { VCU: '1.6.6' } };
  /* Aus der Bibliothek ausgeblendet (Nutzerwunsch): Max G3 VCU 2.1.8 und 2.1.7. */
  var LIB_HIDE = { g3: { VCU: ['2.1.8', '2.1.7'] } };
  function libHidden(f) {
    var h = LIB_HIDE[f.model] && LIB_HIDE[f.model][f.comp];
    return !!(h && h.indexOf(String(f.version)) >= 0);
  }
  function libVerNum(v) {
    var m = String(v || '').match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
    return m ? ((+m[1] * 10000) + (+m[2] * 100) + (+(m[3] || 0))) : -1;
  }
  function libSortList(list, mid, filter) {
    var compOrder = { VCU: 0, MCU: 1, BLE: 2, BMS: 3 };
    return list.slice().sort(function (a, b) {
      if (!!a.shfw !== !!b.shfw) return a.shfw ? 1 : -1;
      if (filter === 'ALL' && a.comp !== b.comp) {
        return (compOrder[a.comp] != null ? compOrder[a.comp] : 9) - (compOrder[b.comp] != null ? compOrder[b.comp] : 9);
      }
      var best = LIB_BEST[mid] && LIB_BEST[mid][a.comp];
      if (best && a.comp === b.comp) {
        if (a.version === best && b.version !== best) return -1;
        if (b.version === best && a.version !== best) return 1;
      }
      return libVerNum(b.version) - libVerNum(a.version);
    });
  }

  function renderFwLibrary() {
    var el = $('fwLibrary');
    var typeEl = $('fwTypeList');
    if (!el || !typeEl) return;
    var cat = window.X3FirmwareCatalog;
    if (!cat) { el.innerHTML = ''; typeEl.innerHTML = '<p class="hint">–</p>'; return; }
    var termsEl = $('fwLibTerms');
    if (termsEl) termsEl.textContent = cat.TERMS;
    var s = bt.state;
    /* Verbundenes Modell hat Vorrang. Erst wenn es nicht erkannt wird, gilt die
       Modellwahl. Dadurch zeigt die Bibliothek immer nur Dateien des Rollers,
       der gerade verbunden ist (Max G3, F3 Pro oder ZT3 Pro). */
    var connModel = '';
    if (s.connected) {
      connModel = (s.modelId && ['g3', 'f3', 'zt3'].indexOf(s.modelId) >= 0) ? s.modelId : modelBySn(s.serial);
    }
    var mid = connModel;
    if (!mid) {
      if (s.connected) {
        var picked = $('modelSel') ? $('modelSel').value : 'auto';
        if (['g3', 'f3', 'zt3'].indexOf(picked) >= 0) mid = picked;
      } else {
        mid = activeId();
        if (['g3', 'f3', 'zt3'].indexOf(mid) < 0) mid = 'g3';
      }
    }
    /* Beim Modellwechsel alten Typ-Filter vergessen, damit keine leere Liste bleibt. */
    if (libModelSeen !== mid) { libModelSeen = mid; libFilter = null; libNotice = ''; }
    var modelLabel = mid ? cat.modelName(mid) : '';
    var head = $('fwLibHead');
    if (head) head.textContent = mid ? T('fw.libTitleOne', { m: modelLabel }) : T('fw.libTitle');
    var intro = $('fwLibIntro');
    if (intro) {
      var introTxt = mid ? T('fw.libIntroOne', { m: modelLabel }) : T('fw.libIntro');
      if (mid && s.connected) introTxt += ' ' + T('fw.libConnected', { m: modelLabel });
      intro.textContent = introTxt;
    }
    var backRow = $('fwLibBackRow');
    var filters = $('fwLibFilters');
    if (!mid) {
      typeEl.hidden = false;
      el.hidden = true;
      if (backRow) backRow.hidden = true;
      if (filters) filters.hidden = true;
      typeEl.innerHTML = '<p class="hint">' + esc(T('fw.libPickModel')) + '</p>';
      return;
    }

    /* Erste Ansicht wie in der Segway-App: Liste der Firmware-Typen mit Anzahl
       der passenden Versionen. Erst nach dem Antippen eines Typs kommen die
       Versionen. BMS hat im Katalog keine Dateien und bleibt darum bei 0. */
    if (libFilter == null) {
      typeEl.hidden = false;
      el.hidden = true;
      if (backRow) backRow.hidden = true;
      if (filters) filters.hidden = true;
      var th = '<p class="hint">' + esc(T('fw.type.for', { m: modelLabel })) + '</p>'
        + '<div class="typehead">' + esc(T('fw.type.pick')) + '</div>';
      ['BLE', 'BMS', 'MCU', 'VCU'].forEach(function (comp) {
        var n = cat.FILES.filter(function (f) { return f.model === mid && f.comp === comp && !f.shfw && !libHidden(f); }).length;
        var cnt = n === 1 ? T('fw.type.count1') : T('fw.type.count', { n: n });
        if (comp === 'BMS' && !n) cnt = T('fw.type.bmsNone');
        var dim = n === 0;
        th += '<button type="button" class="typeitem' + (dim ? ' dim' : '') + '" data-libtype="' + comp + '"' + (dim ? ' disabled' : '') + '>'
          + '<span class="typeicon">' + comp + '</span>'
          + '<span class="typebody"><b>' + comp + '</b><small>' + esc(cnt) + '</small></span></button>';
      });
      th += '<button type="button" class="btn ghost typeall" data-libtype="ALL">' + esc(T('fw.type.all')) + '</button>';
      typeEl.innerHTML = th;
      return;
    }

    typeEl.hidden = true;
    el.hidden = false;
    if (backRow) backRow.hidden = false;
    if (filters) filters.hidden = false;
    var typeName = $('fwLibTypeName');
    if (typeName) typeName.textContent = (libFilter === 'ALL' ? T('fw.lib.all') : libFilter) + ' · ' + modelLabel;
    var g3conn = s.connected && s.modelId === mid && ['g3', 'f3', 'zt3'].indexOf(mid) >= 0;
    var countBtn = document.querySelector('#fwLibFilters [data-libfilter="ALL"]');
    if (countBtn) countBtn.textContent = T('fw.lib.all') + ' (' + cat.FILES.filter(function (f) { return f.model === mid && !f.shfw && !libHidden(f); }).length + ')';
    var html = '';
    var shown = 0;
    var libList = cat.FILES.filter(function (f) {
      if (f.model !== mid || f.shfw || libHidden(f)) return false;
      if (libFilter !== 'ALL' && f.comp !== libFilter) return false;
      return true;
    });
    libList = libSortList(libList, mid, libFilter);
    libList.forEach(function (f) {
      shown++;
      var flagCls = f.shfw ? 'assumed' : (f.flags.indexOf('mod') >= 0 ? 'assumed' : 'g3');
      var flagText = cat.flagLabel(f);
      var flagBadge = flagText ? '<span class="badge ' + flagCls + '">' + esc(flagText) + '</span>' : '';
      var boardBadge = '';
      if (g3conn && !f.shfw) {
        var want = boardForCurrent(f.comp);
        if (want) {
          boardBadge = f.board === want
            ? '<span class="badge ok">' + esc(T('lib.boardOk')) + '</span>'
            : '<span class="badge no">' + esc(T('lib.boardNo')) + '</span>';
        }
      }
      var sel = selectedLibId === f.id ? ' sel' : '';
      var loading = libLoading === f.id;
      var state = '';
      if (f.shfw) state = '<span class="libstate no">' + esc(T('lib.shfwOnly')) + '</span>';
      else if (loading) state = '<span class="libstate">' + esc(T('lib.loading')) + ' …</span>';
      else if (lastFlashPkg && lastFlashPkg.ok && lastFlashPkg.entry && lastFlashPkg.entry.id === f.id) state = '<span class="libstate ok">' + esc(T('lib.loaded')) + '</span>';
      else state = '<span class="libstate">' + esc(T('lib.tap')) + '</span>';
      var sizeKb = Math.round(f.size / 1024);
      html += '<button type="button" class="libitem' + sel + (f.shfw ? ' shfw' : '') + '" data-libflash="' + esc(f.id) + '">'
        + '<div class="librow"><span class="badge g3">' + esc(f.comp) + '</span>'
        + '<b class="libver">' + esc(f.version) + (f.shfw ? ' ' + esc(f.channel || 'Beta') : '') + '</b>'
        + flagBadge + boardBadge
        + '<span class="libsize">' + sizeKb + ' KB</span></div>'
        + '<div class="libmeta">' + esc(f.board) + ' · SHA-256 ' + esc(f.sha256.slice(0, 16)) + '…</div>'
        + '<div class="librow2">' + state + '</div>'
        + '</button>';
    });
    if (!shown) html = '<p class="hint">' + esc(T('lib.empty')) + '</p>';
    if (libNotice) html = '<p class="hint" id="fwLibNotice">' + esc(libNotice) + '</p>' + html;
    el.innerHTML = html;
    var fb = document.querySelectorAll('#fwLibFilters [data-libfilter]');
    Array.prototype.forEach.call(fb, function (b) {
      b.classList.toggle('on', b.getAttribute('data-libfilter') === libFilter);
    });
  }

  function flashAnalysisFromPkg(fname, pkg) {
    var hit = matchFwVersion(pkg.version, pkg.model);
    var cat = window.X3FirmwareCatalog;
    return {
      name: fname, size: pkg.size, sha: pkg.sha256, fwSize: pkg.fwSize, fwSha: pkg.fwSha, model: pkg.model,
      part: pkg.comp, type: pkg.comp, version: pkg.version, cipher: pkg.cipher, gen: pkg.gen, kind: pkg.kind,
      board: pkg.board, flags: pkg.flags, flagLabel: cat && pkg.entry ? cat.flagLabel(pkg.entry) : pkg.comp,
      flashable: pkg.flashable !== false, md5: pkg.md5, entryId: pkg.entry && pkg.entry.id,
      tableHit: hit, compatible: !!hit, verified: true, checks: pkg.checks, at: Date.now(),
    };
  }

  /* Direktes Flashen aus der Bibliothek: Paket liegt in der App (public/fw),
     wird per fetch in den Speicher geladen, lokal geprüft und dann geflasht.
     Kein Download-Dialog, kein Datei-Auswählen. */
  async function loadLibPackage(id) {
    if (fwFlash.active || bt.state.flashing) return;
    var cat = window.X3FirmwareCatalog;
    var entry = cat && cat.byId ? cat.byId(id) : null;
    if (!entry) return;
    if (entry.shfw) {
      libNotice = T('flash.shfwOnly');
      renderFwLibrary();
      return;
    }
    if (lastFlashPkg && lastFlashPkg.customBle && lastFlashPkg.ok) {
      /* Custom-BLE-Import ersetzen: Bibliotheksdatei hat Vorrang. */
      lastFlashPkg = null;
      lastFwAnalysis = null;
      resetFlashRun();
    }
    if (lastFlashPkg && lastFlashPkg.ok && lastFlashPkg.entry && lastFlashPkg.entry.id === id) {
      libNotice = '';
      renderFwLibrary();
      var facts0 = $('fwFileFacts');
      if (facts0 && facts0.scrollIntoView) facts0.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (flashPrereq().ok) await startFlash();
      return;
    }
    libNotice = '';
    selectedLibId = id;
    libLoading = id;
    resetFlashRun();
    lastFlashPkg = null;
    renderAll();
    try {
      var url = cat.localUrl(entry);
      if (!url) throw new Error('noLocal');
      var bytes = libCache[id];
      if (!bytes) {
        var res = await fetch(url, { cache: 'force-cache' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        bytes = new Uint8Array(await res.arrayBuffer());
        libCache[id] = bytes;
      }
      var pkg = window.X3FlashPkg ? await window.X3FlashPkg.analyze(entry.zip.filename, bytes, entry.model) : { ok: false, error: 'zipInvalid' };
      if (!pkg.ok) throw new Error(fpErrText(pkg.error));
      lastFlashPkg = pkg;
      lastFwAnalysis = flashAnalysisFromPkg(entry.zip.filename, pkg);
      addFwFileRecord(lastFwAnalysis);
      log('sys', 'Firmware-Paket aus Bibliothek geladen: ' + entry.comp + ' ' + entry.version + ' · SHA-256 stimmt.');
      libLoading = null;
      renderAll();
      var facts = $('fwFileFacts');
      if (facts && facts.scrollIntoView) facts.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (flashPrereq().ok) await startFlash();
    } catch (err) {
      libLoading = null;
      lastFlashPkg = null;
      lastFwAnalysis = { name: entry.zip.filename, size: 0, sha: null, part: entry.comp, version: entry.version, cipher: null, gen: null, tableHit: null, compatible: false, verified: false, pkgError: 'loadFailed', checks: [], at: Date.now() };
      libNotice = T('lib.loadErr');
      log('err', 'Bibliotheks-Paket konnte nicht geladen werden: ' + entry.comp + ' ' + entry.version + ' · ' + (err && err.message ? err.message : err));
      renderAll();
    }
  }

  function renderFwFiles() {
    var el = $('fwFileList');
    if (!el) return;
    if (!fwFiles.length) {
      el.innerHTML = '<li class="ok"><span>' + esc(T('file.empty')) + '</span></li>';
      return;
    }
    var html = '';
    fwFiles.forEach(function (x) {
      var d = new Date(x.at);
      var date = d.toLocaleDateString(lang === 'en' ? 'en-GB' : 'de-DE') + ' ' + timeStr(d, false);
      var badge = x.verified
        ? '<b class="badge ok">' + esc(T('flash.verifiedShort')) + '</b>'
        : '<b class="badge ' + (x.compatible ? 'g3' : 'dim') + '">' + esc(T('file.installShort')) + '</b>';
      html += '<li class="' + (x.compatible ? 'ok' : 'no') + '"><span>' + esc(T('file.item', { name: x.name, part: x.part || T('file.unknownPart'), ver: x.version || T('fw.noversion'), date: date })) + '</span>' + badge + '</li>';
    });
    el.innerHTML = html;
  }

  async function onFwFile() {
    var input = $('fwFile');
    var f = input && input.files && input.files[0];
    if (!f) return;
    if (fwFlash.active || bt.state.flashing) { input.value = ''; return; }
    resetFlashRun();
    lastFlashPkg = null;
    try {
      if (f.size > 4 * 1024 * 1024) {
        lastFwAnalysis = { name: f.name, size: f.size, sha: null, part: null, version: null, cipher: null, tableHit: null, compatible: false, checks: [], err: 'tooBig', at: Date.now() };
      } else {
        var buf = await f.arrayBuffer();
        var bytes = new Uint8Array(buf);
        var pkg = window.X3FlashPkg ? await window.X3FlashPkg.analyze(f.name, bytes, activeId()) : { ok: false, error: 'zipInvalid' };
        if (pkg.ok) {
          lastFlashPkg = pkg;
          var hit = matchFwVersion(pkg.version, pkg.model);
          var cat = window.X3FirmwareCatalog;
          lastFwAnalysis = {
            name: f.name, size: pkg.size, sha: pkg.sha256, fwSize: pkg.fwSize, fwSha: pkg.fwSha, model: pkg.model,
            part: pkg.comp, type: pkg.comp, version: pkg.version, cipher: pkg.cipher, gen: pkg.gen, kind: pkg.kind,
            board: pkg.board, flags: pkg.flags, flagLabel: cat && pkg.entry ? cat.flagLabel(pkg.entry) : pkg.comp,
            flashable: pkg.flashable !== false, md5: pkg.md5, entryId: pkg.entry && pkg.entry.id,
            tableHit: hit, compatible: !!hit, verified: true, checks: pkg.checks, at: Date.now(),
          };
          if (pkg.entry) selectedLibId = pkg.entry.id;
        } else {
          lastFlashPkg = pkg;
          lastFwAnalysis = {
            name: f.name, size: pkg.size || f.size, sha: pkg.sha256 || null, fwSize: pkg.fwSize || null, fwSha: pkg.fwSha || null,
            part: null, version: null, cipher: null, gen: null, kind: pkg.kind || null, tableHit: null, compatible: false,
            verified: false, pkgError: pkg.error, checks: [], at: Date.now(),
          };
        }
      }
    } catch (e) {
      lastFwAnalysis = { name: f.name, size: f.size || 0, sha: null, part: null, version: null, cipher: null, tableHit: null, compatible: false, checks: [], err: 'readErr', at: Date.now() };
    }
    input.value = '';
    if (lastFwAnalysis && !lastFwAnalysis.err) {
      if (lastFwAnalysis.verified) {
        addFwFileRecord(lastFwAnalysis);
        log('sys', 'Firmware-Paket geprüft: ' + lastFwAnalysis.name + ' · ' + lastFwAnalysis.part + ' ' + lastFwAnalysis.version + ' · ' + lastFwAnalysis.cipher + ' · SHA-256 stimmt.');
      } else if (lastFwAnalysis.pkgError) {
        log('err', 'Firmware-Datei abgelehnt: ' + lastFwAnalysis.name + ' · ' + fpErrText(lastFwAnalysis.pkgError));
      } else {
        addFwFileRecord(lastFwAnalysis);
        log('sys', 'Firmware-Datei analysiert (nicht freigegeben): ' + lastFwAnalysis.name + (lastFwAnalysis.version ? ' · Version ' + lastFwAnalysis.version : ''));
      }
    }
    renderFwAnalysis();
    renderFwFiles();
    renderFwLibrary();
  }

  async function onBleCustomFile() {
    var input = $('bleCustomFile');
    var f = input && input.files && input.files[0];
    if (!f) return;
    if (fwFlash.active || bt.state.flashing) { input.value = ''; return; }
    resetFlashRun();
    lastFlashPkg = null;
    selectedLibId = null;
    try {
      if (f.size > 4 * 1024 * 1024) {
        lastFwAnalysis = { name: f.name, size: f.size, custom: true, customBase: null, part: 'BLE', version: null, md5: null, fwSha: null, board: 'g3_BLE', verified: false, pkgError: 'tooBig', checks: [], at: Date.now() };
      } else {
        var bytes = new Uint8Array(await f.arrayBuffer());
        var pkg = window.X3BleCustom ? await window.X3BleCustom.analyze(f.name, bytes) : { ok: false, error: 'zipInvalid', checks: [] };
        lastFlashPkg = pkg.ok ? pkg : null;
        lastFwAnalysis = {
          name: f.name, size: pkg.size || f.size, sha: pkg.sha256 || null, fwSize: pkg.fwSize || null, fwSha: pkg.fwSha || null,
          model: 'g3', part: 'BLE', type: 'BLE', version: pkg.ok ? pkg.version : null, baseVersion: pkg.baseVersion || null,
          customBase: pkg.baseVersion || null, cipher: pkg.ok ? pkg.cipher : null, gen: pkg.ok ? pkg.gen : null, kind: 'zip',
          board: 'g3_BLE', flags: [], flagLabel: 'Custom BLE', custom: true, flashable: !!pkg.ok, md5: pkg.md5 || null,
          tableHit: null, compatible: !!pkg.ok, verified: !!pkg.ok, checks: pkg.checks || [], pkgError: pkg.ok ? null : (pkg.error || 'zipInvalid'), at: Date.now(),
        };
        if (pkg.ok) log('sys', T('blec.logOk', { name: f.name, v: pkg.version }));
        else log('err', T('blec.logFail', { name: f.name, m: T('blec.err.' + pkg.error) }));
      }
    } catch (e) {
      lastFlashPkg = null;
      lastFwAnalysis = { name: f.name, size: f.size || 0, custom: true, customBase: null, part: 'BLE', version: null, md5: null, fwSha: null, board: 'g3_BLE', verified: false, pkgError: 'readErr', checks: [], at: Date.now() };
      log('err', T('blec.logFail', { name: f.name, m: T('blec.err.readErr') }));
    }
    input.value = '';
    if (lastFwAnalysis && lastFwAnalysis.verified) addFwFileRecord(lastFwAnalysis);
    renderAll();
    var facts = $('fwFileFacts');
    if (facts && facts.scrollIntoView) facts.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function flashBuildPayload(pkg) {
    if (!pkg || !pkg.ok || !pkg.fw || !window.NinebotTEA) return { ok: false, error: 'noPkg' };
    var comp = pkg.comp;
    var gen = flashGenForCurrent(comp);
    if (!gen) return { ok: false, error: 'noGen' };
    var pkgGen = String(pkg.gen || '').toLowerCase();
    var wrapTea = !!(gen === 'xtea' && pkgGen === 'tea' && (comp === 'VCU' || comp === 'MCU'));
    var sameGen = !!(pkgGen && pkgGen === gen);
    var wrapPageSize = (comp === 'MCU' && wrapTea) ? 120 : null;
    var ownKey = comp === 'MCU' ? flashMcuKeyBytes() : (comp === 'VCU' ? flashVcuKeyBytes() : null);
    var useOwnKey = !!(ownKey && (wrapTea || sameGen));
    /* VCU: Wenn der volle 22-Byte-Schlüssel vorliegt (z. B. per ROP gelesen), wird er in den
       Schlüsselplatz des Bildes geschrieben (wie N-SAK Bh) und das Ergebnis geprüft (wie N-SAK Kh). */
    var image = pkg.fw;
    var vcuKey22 = null;
    if (comp === 'VCU' && useOwnKey && (pkg.model === 'g3' || pkg.model === 'f3') && window.X3FlashPkg && window.X3FlashPkg.injectVcuKey) {
      var vp = flashVcuKeyParse(flashVcuKeyText());
      if (vp.ok && !vp.empty && vp.tail6) {
        var k22 = new Uint8Array(22);
        k22.set(vp.bytes, 0);
        for (var ti = 0; ti < 6; ti++) k22[16 + ti] = vp.tail6.charCodeAt(ti) & 0xFF;
        var inj = window.X3FlashPkg.injectVcuKey(pkg.fw, k22, pkg.model);
        if (!inj.ok) return { ok: false, error: 'vcuSlot' };
        image = inj.image;
        vcuKey22 = k22;
      }
    }
    var payload = window.NinebotTEA.encrypt(image, gen, useOwnKey ? ownKey : undefined, wrapPageSize ? { pageSize: wrapPageSize } : undefined);
    if (vcuKey22 && window.X3FlashPkg && window.X3FlashPkg.checkVcuKeySlot) {
      var back;
      try { back = window.NinebotTEA.decrypt(payload, gen, ownKey); } catch (e) { return { ok: false, error: 'selfCheck' }; }
      if (!window.X3FlashPkg.checkVcuKeySlot(back, vcuKey22, pkg.model)) return { ok: false, error: 'selfCheck' };
    }
    var keyFp = vcuKey22 && window.X3IAP && window.X3IAP.md5Hex ? String(window.X3IAP.md5Hex(vcuKey22) || '').slice(0, 8) : '';
    return { ok: true, payload: payload, gen: gen, wrapTea: wrapTea, wrapPageSize: wrapPageSize, useOwnKey: useOwnKey, comp: comp, vcuScoped: !!vcuKey22, keyFp: keyFp };
  }

  function exportFlashFile() {
    if (fwFlash.active || bt.state.flashing) return;
    var pkg = lastFlashPkg;
    if (!pkg || !pkg.ok) {
      flashExportState = T('flash.exportNeed');
      renderFwAnalysis();
      return;
    }
    var comp = pkg.comp;
    var keyTxt = comp === 'VCU' ? flashVcuKeyText() : flashMcuKeyText();
    if (keyTxt) {
      var p = comp === 'VCU' ? flashVcuKeyParse(keyTxt) : flashMcuKeyParse(keyTxt);
      if (!p.ok) {
        flashExportState = T(comp === 'VCU' ? 'flash.vcuKeyBad' : 'flash.mcuKeyBad');
        renderFwAnalysis();
        return;
      }
    }
    try {
      var built = flashBuildPayload(pkg);
      if (!built.ok) {
        flashExportState = T(built.error === 'noPkg' || built.error === 'noGen' ? 'flash.exportNeed' : 'flash.buildFail');
        if (built.error === 'buildFail' || built.error === 'vcuSlot' || built.error === 'selfCheck') log('err', flashExportState);
        renderFwAnalysis();
        return;
      }
      var name = (pkg.model || activeId() || 'x3') + '_' + comp + '_' + String(pkg.version || 'fw').replace(/[^0-9A-Za-z._-]/g, '_') + '_' + built.gen.toUpperCase() + (built.useOwnKey ? '_key' : '') + (built.vcuScoped && built.keyFp ? '_scoped-' + built.keyFp : '') + '.bin';
      var blob = new Blob([built.payload], { type: 'application/octet-stream' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) { /* egal */ } if (a.parentNode) a.parentNode.removeChild(a); }, 1000);
      flashExportState = T('flash.exportDone', { name: name, n: built.payload.length, key: built.useOwnKey ? T('flash.exportOwnKey') : T('flash.exportDefaultKey') });
      log('sys', 'Flash-Datei erzeugt: ' + name + ' (' + built.payload.length + ' Byte, ' + (built.useOwnKey ? 'eigener Schlüssel' : 'Standardschlüssel') + (built.vcuScoped ? ', Schlüsselplatz auf Roller-Schlüssel gesetzt und geprüft' : '') + ').');
    } catch (err) {
      flashExportState = T('flash.exportFail', { m: err && err.message ? err.message : String(err) });
      log('err', flashExportState);
    }
    renderFwAnalysis();
  }

  async function startFlash(opts) {
    var direct = !!(opts && opts.direct);
    var pre = flashPrereq(direct);
    if (!pre.ok || fwFlash.active || !lastFlashPkg || !window.NinebotTEA) return;
    var pkg = lastFlashPkg;
    var comp = pkg.comp;
    var part = String(comp || 'MCU').toLowerCase();
    var gen = flashGenForCurrent(comp);
    if (!gen) return;
    var pkgGen = String(pkg.gen || '').toLowerCase();
    var wrapTea = !!(gen === 'xtea' && pkgGen === 'tea' && (comp === 'VCU' || comp === 'MCU'));
    /* MCU-Downgrade: XTEA-Umhüllung mit 120-Byte-Seiten (N-SAK-Referenz).
       Optional mit dem 16-Zeichen-XTEA-Schlüssel des Rollers (werkseitig gesperrter MCU),
       sonst mit dem Standardschlüssel. */
    var wrapPageSize = (comp === 'MCU' && wrapTea) ? 120 : null;
    var sameGen = !!(pkgGen && pkgGen === gen);
    var ownKey = comp === 'MCU' ? flashMcuKeyBytes() : (comp === 'VCU' ? flashVcuKeyBytes() : null);
    var useOwnKey = !!(ownKey && (wrapTea || sameGen));
    var keyName = comp === 'VCU' ? 'VCU' : 'MCU';
    var confText = T('flash.confirm', { part: comp, v: pkg.version, c: gen.toUpperCase(), cur: flashVersionText(comp) });
    if (pkg.customBle) confText = T('blec.confirm', { v: pkg.version, cur: flashVersionText(comp) });
    if (pkg.patched) confText += '\n\n' + T('tune.patchConfirm');
    if (wrapTea) confText += '\n\n' + T(useOwnKey ? (comp === 'VCU' ? 'flash.wrapNoteKeyVcu' : 'flash.wrapNoteKey') : 'flash.wrapNote');
    else if (useOwnKey) confText += '\n\n' + T(comp === 'VCU' ? 'flash.keyNoteVcu' : 'flash.keyNoteMcu');
    if (!confirm(confText)) return;
    fwFlash.active = true;
    fwFlash.direct = direct;
    fwFlash.phase = 'encrypt';
    fwFlash.pct = 0;
    fwFlash.page = 0;
    fwFlash.pages = 0;
    fwFlash.result = null;
    fwFlash.error = null;
    flashFxStart(comp, bt.state.demo);
    renderAll();

    var built = flashBuildPayload(pkg);
    if (!built.ok) {
      fwFlash.active = false;
      var bErr = built.error === 'selfCheck' || built.error === 'vcuSlot' ? T('flash.buildFail') : T('flash.exportNeed');
      flashFxFinish(false, bErr);
      log('err', comp + '-Flash abgebrochen: ' + bErr);
      flashExportState = bErr;
      ['flashChkRisk', 'flashChkUnlocked', 'flashChkPower'].forEach(function (id) {
        var el = $(id);
        if (el) el.checked = false;
      });
      renderAll();
      return;
    }
    var wakeLock = null;
    try { if (navigator.wakeLock && navigator.wakeLock.request) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* egal */ }
    log('sys', comp + '-Flash startet: ' + pkg.version + ' (' + gen.toUpperCase() + '-Übertragung' + (wrapTea ? ', TEA-Paket mit XTEA umgepackt' + (useOwnKey ? ' und eigenem ' + keyName + '-Schlüssel' : '') : (useOwnKey ? ', mit eigenem ' + keyName + '-Schlüssel' : '')) + (built.vcuScoped ? ', Schlüsselplatz auf Roller-Schlüssel gesetzt und geprüft' : '') + ').');
    try {
      if (!bt.state.connected || bt.state.modelId !== (pkg.model || activeId())) {
        var e = new Error('Nicht verbunden'); e.code = 'NO_DEVICE'; throw e;
      }
      var payload = built.payload;
      var md5 = part === 'ble' && window.X3IAP && window.X3IAP.md5Hex ? window.X3IAP.md5Hex(payload) : null;
      fwFlash.phase = 'begin';
      renderFwAnalysis();
      var res = await bt.flashFirmware(payload, {
        part: part,
        version: pkg.version,
        hd: part === 'ble',
        md5: md5,
        pageSize: wrapPageSize || undefined,
        onProgress: function (done, total) {
          fwFlash.pct = Math.round(done * 100 / total);
          fwFlash.page = done;
          fwFlash.pages = total;
          fwFlash.phase = 'pages';
          flashFxSet(fwFlash.pct, flashPhaseText('pages'), done + ' / ' + total);
          renderFwAnalysis();
        },
        onPhase: function (phase) {
          fwFlash.phase = phase;
          flashFxSet(fwFlash.pct, flashPhaseText(phase), null);
          renderFwAnalysis();
        },
      });
      fwFlash.active = false;
      fwFlash.pct = 100;
      fwFlash.result = T(bt.state.demo ? 'flash.doneDemo' : 'flash.done', { part: comp, v: pkg.version });
      log('sys', (bt.state.demo ? 'Demo: ' : '') + comp + '-Flash auf ' + pkg.version + ' ' + (bt.state.demo ? 'simuliert' : 'bestätigt') + ' (' + res.pages + ' Seiten, ' + res.bytes + ' Byte).');
      addHist('ok', T(bt.state.demo ? 'flash.histDemo' : 'flash.histOk', { part: comp, v: pkg.version }));
      flashFxFinish(true, fwFlash.result);
    } catch (err) {
      fwFlash.active = false;
      fwFlash.error = flashErrorText(err);
      log('err', comp + '-Flash fehlgeschlagen: ' + fwFlash.error);
      addHist('no', T('flash.histFail', { part: comp, m: fwFlash.error }));
      flashFxFinish(false, fwFlash.error);
    } finally {
      try { if (wakeLock && wakeLock.release) await wakeLock.release(); } catch (e) { /* egal */ }
      /* Jede weitere Übertragung braucht eine neue Bestätigung. */
      ['flashChkRisk', 'flashChkUnlocked', 'flashChkPower'].forEach(function (id) {
        var el = $(id);
        if (el) el.checked = false;
      });
      renderAll();
    }
  }

  function addFwFileRecord(a) {
    fwFiles.unshift({ name: a.name, size: a.size, sha: a.sha, part: a.part, version: a.version, cipher: a.cipher, compatible: a.compatible, verified: !!a.verified, at: a.at });
    if (fwFiles.length > 20) fwFiles.pop();
    LS.set('x3.fwfiles', fwFiles);
  }

  /* ---------------- Prüfpunkte, Verbindungshistorie, Bericht ---------------- */

  function addHist(kind, text) {
    connHist.unshift({ kind: kind, t: Date.now(), text: text });
    if (connHist.length > 30) connHist.pop();
    renderConnHist();
  }

  function renderConnHist() {
    var el = $('connHist');
    if (!el) return;
    if (!connHist.length) {
      el.innerHTML = '<li class="ok"><span>' + esc(T('rep.none')) + '</span></li>';
      return;
    }
    var html = '';
    connHist.forEach(function (x) {
      html += '<li class="' + (x.kind === 'ok' ? 'ok' : 'no') + '"><span>' + esc(x.text) + '</span><b>' + esc(timeStr(new Date(x.t))) + '</b></li>';
    });
    el.innerHTML = html;
  }

  function diagStatuses() {
    var s = bt.state;
    var v = s.values;
    var m = connectedModel();
    var hasBt = !!(navigator.bluetooth && navigator.bluetooth.requestDevice);
    var base = fwFirmwareBase();
    function inTable(part, raw) {
      return base.some(function (e) { return e.part === part && fwMatches(e, raw, m ? m.id : activeId()); });
    }
    var rawPresent = s.fwRaw.mcu != null || s.fwRaw.vcu != null;
    var matches = [];
    if (s.fwRaw.mcu != null) matches.push(inTable('MCU', s.fwRaw.mcu));
    if (s.fwRaw.vcu != null) matches.push(inTable('VCU', s.fwRaw.vcu));
    var cipherKnown = matches.some(Boolean);
    var compatOk = matches.length > 0 && matches.every(Boolean);
    return [
      { k: 'device', s: s.deviceName ? 'ok' : (hasBt ? 'wait' : 'na') },
      { k: 'conn', s: s.connected ? 'ok' : (s.busy ? 'wait' : (lastConnError ? 'fail' : 'wait')) },
      { k: 'rx', s: s.frames > 0 ? 'ok' : (s.connected ? (s.errors > 0 ? 'fail' : 'wait') : 'wait') },
      { k: 'speed', s: v.speed != null ? 'ok' : 'wait' },
      { k: 'batt', s: v.batt != null ? 'ok' : 'wait' },
      { k: 'mcu', s: s.fw.mcu ? 'ok' : (s.connected && s.errors > 0 ? 'fail' : 'wait') },
      { k: 'vcu', s: s.fw.vcu ? 'ok' : (s.connected && s.errors > 0 ? 'fail' : 'wait') },
      { k: 'compat', s: !rawPresent ? 'wait' : (s.connected && m && ['g3', 'f3', 'zt3'].indexOf(m.id) < 0 ? 'na' : (compatOk ? 'ok' : 'fail')) },
      { k: 'cipher', s: !rawPresent ? 'wait' : (cipherKnown ? 'ok' : 'fail') },
      { k: 'quality', s: s.rttAvg == null ? 'wait' : (s.rttAvg < 700 ? 'ok' : 'fail') },
      { k: 'write', s: 'na' },
    ];
  }

  function renderDiagChecks() {
    var el = $('diagChecks');
    if (!el) return;
    var html = '';
    diagStatuses().forEach(function (c) {
      var cls = c.s === 'ok' ? 'ok' : c.s === 'fail' ? 'no' : '';
      html += '<li class="' + cls + '"><span>' + esc(T('diag.p.' + c.k)) + '</span>' + statusBadge(c.s) + '</li>';
    });
    el.innerHTML = html;
  }

  function buildReport() {
    var s = bt.state;
    var v = s.values;
    var d = new Date();
    var L = [];
    L.push(T('rep.title'));
    L.push(T('rep.date') + ': ' + d.toLocaleDateString(lang === 'en' ? 'en-GB' : 'de-DE') + ' ' + timeStr(d));
    L.push(T('rep.app') + ': VEXAR v1.3 · ' + T('rep.readOnly'));
    L.push('');
    L.push('── ' + T('bt.deviceCard') + ' ──');
    L.push(T('bt.dev.name') + ': ' + (s.deviceName || T('na')));
    L.push(T('bd.id') + ': ' + (s.device && s.device.id ? s.device.id : T('na')));
    L.push(T('bt.dev.model') + ': ' + modelName());
    L.push(T('bt.dev.svc') + ': ' + (s.service || T('na')));
    L.push(T('bd.state') + ': ' + (s.connected ? T('st.on') : T('st.off')));
    L.push(T('bd.pair') + ': ' + (s.pairState && s.pairState !== 'idle' ? T('pair.st.' + s.pairState) : T('pair.st.idle')));
    L.push(T('bt.q.rtt') + ': ' + (s.rttAvg == null ? T('na') : s.rttAvg + ' ms'));
    L.push(T('bd.frames') + ': ' + s.frames);
    L.push(T('bd.lastRx') + ': ' + (s.lastRx ? timeStr(new Date(s.lastRx)) : T('na')));
    L.push(T('diag.fail') + ': ' + s.errors);
    L.push('');
    L.push('── MCU / VCU ──');
    L.push(T('dash.fw') + ': ' + (s.fw.mcu || T('na')));
    L.push(T('dash.fwvcu') + ': ' + (s.fw.vcu || T('na')));
    L.push('MCU: ' + fwAssign('MCU'));
    L.push('VCU: ' + fwAssign('VCU'));
    L.push('');
    L.push('── ' + T('dash.speed') + ' / ' + T('dash.batt') + ' ──');
    L.push(T('dash.speed') + ': ' + (v.speed == null ? T('na') : fmt(v.speed, 1) + ' km/h'));
    L.push(T('dash.batt') + ': ' + (v.batt == null ? T('na') : Math.round(v.batt) + ' %'));
    L.push(T('dash.range') + ': ' + (v.range == null ? T('na') : fmt(v.range, 1) + ' km'));
    L.push(T('dash.motorTemp') + ': ' + (v.temp == null ? T('na') : fmt(v.temp, 1) + ' °C'));
    L.push(T('dash.ctrlTemp') + ': ' + T('na'));
    L.push(T('dash.odo') + ': ' + (v.odo == null ? T('na') : fmt(v.odo, 1) + ' km'));
    L.push(T('diag.err') + ': ' + (v.err == null ? T('na') : v.err));
    L.push('');
    L.push('── ' + T('diag.checksTitle') + ' ──');
    diagStatuses().forEach(function (c) { L.push('- ' + T('diag.p.' + c.k) + ': ' + T('dstat.' + c.s)); });
    L.push('');
    L.push('── ' + T('diag.log') + ' ──');
    if (!errs.length) L.push(T('rep.none'));
    else errs.slice().reverse().forEach(function (e) { L.push('[' + e.t + '] ' + e.text); });
    L.push('');
    L.push('── ' + T('diag.histTitle') + ' ──');
    if (!connHist.length) L.push(T('rep.none'));
    else connHist.forEach(function (h) { L.push('[' + timeStr(new Date(h.t)) + '] ' + h.text); });
    return L.join('\n');
  }

  function makeReport() {
    lastReport = buildReport();
    var el = $('diagReport');
    if (el) el.textContent = lastReport;
    return lastReport;
  }

  function exportReport() {
    if (!lastReport) makeReport();
    var blob = new Blob([lastReport], { type: 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    a.href = url;
    a.download = 'x3-ride-diagnosebericht-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + '.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  async function setMode(v) {
    /* Nur-Lese-Version: kein Schreiben. */
    if (bt.state.readOnly !== false) return;
    var m = connectedModel();
    if (!m || !m.caps.tune || !m.settings.mode) return;
    if (!confirm(T('confirm.mode'))) return;
    var ok = await bt.writeReg(m.settings.mode.reg, [v, 0]);
    await bt.sleep(250);
    await bt.readReg(m.settings.mode.reg, 2, 1500);
    var raw = bt.state.values.modeRaw;
    var name = modeLabel(raw, bt.state.values.modeKey);
    var msg = T(ok && raw === v ? 'mode.set' : 'mode.fail', { r: name });
    txt('modeHint', msg);
    txt('tuneModeHint', msg);
    renderAll();
  }

  function u16le(n) { return [n & 0xff, (n >> 8) & 0xff]; }

  function verifyRow(kind, text) {
    var list = $('verifyList');
    var li = document.createElement('li');
    li.className = kind;
    var sp = document.createElement('span');
    sp.textContent = text;
    li.appendChild(sp);
    list.appendChild(li);
  }

  /* ---------------- Anzeigen: Licht ---------------- */
  function renderLights() {
    var m = connectedModel();
    /* Nur-Lese-Version: Licht wird nicht geschaltet. */
    $('lightTail').disabled = true;
    $('btnApplyLights').disabled = true;
    $('lightFront').disabled = true;
    txt('btnApplyLights', T('ro.apply'));
    var hint;
    if (!bt.state.connected) hint = T('tune.off');
    else if (!m || !m.verified) hint = T('tune.readyClassic', { m: modelName() });
    else hint = T('ro.lights');
    txt('lightHint', hint);
  }

  async function applyLights() {
    /* Nur-Lese-Version: kein Schreiben. */
    if (bt.state.readOnly !== false) { txt('lightHint', T('ro.lights')); return; }
    var m = connectedModel();
    if (!m || !m.settings.tail || !m.features.tailLight || !bt.state.connected) return;
    if (!confirm(T('confirm.light'))) return;
    var val = $('lightTail').checked ? 1 : 0;
    var ok = await bt.writeReg(m.settings.tail.reg, [val, 0]);
    await bt.sleep(200);
    var got = ok ? await bt.readReg(m.settings.tail.reg, 2, 1500) : false;
    var raw = (bt.state.raw && bt.state.raw.reg === m.settings.tail.reg) ? bt.state.raw.bytes : null;
    if (!got || !raw) { txt('lightHint', T('light.fail')); return; }
    if (raw[0] === val) {
      txt('lightHint', T('light.ok', { v: String(val) }));
      if ($('tuneTail')) $('tuneTail').checked = !!val;
    } else {
      txt('lightHint', T('light.diff', { v: String(val), r: bt.toHex(raw) }));
      if ($('lightTail')) $('lightTail').checked = !!raw[0];
    }
    renderAll();
  }

  /* ---------------- Anzeigen: Advanced ---------------- */
  function settingLabel(m, key) {
    if (key === 'limit1') return T(m.limitLabels ? m.limitLabels[0] : 'tune.limit1.g3');
    if (key === 'limit2') return T(m.limitLabels ? m.limitLabels[1] : 'tune.limit2.g3');
    if (key === 'mode') return T('tune.modes');
    if (key === 'kers') return T('tune.kers');
    if (key === 'tail') return T('tune.tail');
    if (key === 'frontLight') return T('lights.front');
    if (key === 'brakeLight') return T('lights.brake');
    if (key === 'indicators') return T('lights.indicators');
    if (key === 'autoLight') return T('lights.auto');
    if (key === 'accel') return T('tune.accel');
    if (key === 'customMode') return T('tune.custom');
    if (key === 'cruise') return T('tune.cruise');
    return key;
  }

  function renderAdvanced() {
    var m = model();
    var html = '<tr><th>' + esc(T('mx.col.setting')) + '</th><th>' + esc(T('mx.col.reg')) + '</th><th>' + esc(T('mx.col.status')) + '</th><th>' + esc(T('mx.col.val')) + '</th></tr>';
    var v = bt.state.values;
    if (!m) {
      html += '<tr><td colspan="4">' + esc(T('mx.unknown')) + '</td></tr>';
    } else if (!m.caps.tune) {
      html += '<tr><td colspan="4">' + esc(T('mx.classic', { m: m.name })) + '</td></tr>';
    } else {
      Object.keys(m.settings).forEach(function (key) {
        var def = m.settings[key];
        var cur = '–';
        if (key === 'mode') cur = v.modeRaw == null ? '–' : modeLabel(v.modeRaw, v.modeKey);
        var badge = '<span class="badge ' + (def.status === 'verified' ? 'ok' : 'assumed') + '">' + esc(T('mx.' + def.status)) + '</span>';
        html += '<tr><td>' + esc(settingLabel(m, key)) + '</td><td>0x' + def.reg.toString(16).toUpperCase().padStart(2, '0') + '</td><td>' + badge + '</td><td>' + esc(cur) + '</td></tr>';
      });
      Object.keys(m.features).forEach(function (f) {
        if (m.features[f] || f === 'tailLight' || f === 'lock') return;
        html += '<tr><td>' + esc(settingLabel(m, f)) + '</td><td>–</td><td><span class="badge no">' + esc(T('mx.unsupported')) + '</span></td><td>–</td></tr>';
      });
    }
    $('advMatrix').innerHTML = html;

    var rawOk = !!(connectedModel() && connectedModel().caps.raw && bt.state.connected);
    $('btnRawRead').disabled = !rawOk;
    $('btnRawWrite').disabled = true;
    txt('btnRawWrite', T('ro.rawWrite'));
  }

  function parseHexBytes(text) {
    var parts = String(text || '').trim().split(/[\s,]+/).filter(Boolean);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].replace(/^0x/i, '');
      if (!/^[0-9a-fA-F]{1,2}$/.test(p)) return null;
      out.push(parseInt(p, 16));
    }
    return out.length ? out : null;
  }

  async function rawRead() {
    var addr = parseInt(String($('rawAddr').value || '').replace(/^0x/i, '').trim(), 16);
    if (isNaN(addr)) { txt('rawOut', 'Register?'); return; }
    txt('rawOut', '…');
    var ok = await bt.readReg(addr, 4, 1500);
    if (ok && bt.state.raw && bt.state.raw.reg === addr) txt('rawOut', '0x' + addr.toString(16).toUpperCase() + ' = ' + bt.state.raw.hex);
    else txt('rawOut', T('v.fail', { name: '0x' + addr.toString(16).toUpperCase(), v: '', r: '' }));
  }

  async function rawWrite() {
    /* Nur-Lese-Version: kein Schreiben. */
    txt('rawOut', T('ro.rawWrite'));
    return;
    var addr = parseInt(String($('rawAddr').value || '').replace(/^0x/i, '').trim(), 16);
    var bytes = parseHexBytes($('rawValue').value);
    if (isNaN(addr) || !bytes) { txt('rawOut', 'Hex?'); return; }
    if (!confirm(T('confirm.raw', { r: addr.toString(16).toUpperCase() }))) return;
    var ok = await bt.writeReg(addr, bytes);
    if (!ok) { txt('rawOut', T('v.fail', { name: '0x' + addr.toString(16).toUpperCase(), v: bt.toHex(bytes), r: '' })); return; }
    await bt.sleep(200);
    await bt.readReg(addr, 4, 1500);
    var raw = (bt.state.raw && bt.state.raw.reg === addr) ? bt.state.raw.hex : '–';
    txt('rawOut', '0x' + addr.toString(16).toUpperCase() + ' → ' + raw);
  }

  /* ---------------- Firmware ---------------- */
  function verCode(str) {
    var d = String(str).replace(/[^0-9a-fA-F]/g, '');
    return d ? parseInt(d, 16) : NaN;
  }

  function fwMatches(entry, raw, modelId) {
    if (raw == null) return null;
    var mid = modelId || activeId();
    if (entry.models && entry.models.indexOf(mid) < 0) return false;
    if (entry.range) return raw >= entry.range[0] && raw <= entry.range[1];
    return raw === verCode(entry.version);
  }

  function recordFwSeen() {
    if (!bt.state.connected || ['g3', 'f3', 'zt3'].indexOf(bt.state.modelId) < 0) return;
    var changed = false;
    ['mcu', 'vcu'].forEach(function (part) {
      var v = bt.state.fw[part];
      if (!v) return;
      var exists = fwSeen.some(function (x) { return x.part === part && x.version === v; });
      if (!exists) {
        fwSeen.unshift({ part: part.toUpperCase(), version: v, at: Date.now() });
        if (fwSeen.length > 20) fwSeen.pop();
        changed = true;
      }
    });
    if (changed) LS.set('x3.fwseen', fwSeen);
  }

  function fwBadge(part, entry) {
    var raw = part === 'MCU' ? bt.state.fwRaw.mcu : bt.state.fwRaw.vcu;
    if (raw == null) return '<span class="badge assumed">' + esc(T('na')) + '</span>';
    return fwMatches(entry, raw)
      ? '<span class="badge ok">' + esc(T('fw.match')) + '</span>'
      : '<span class="badge no">' + esc(T('fw.nomatch')) + '</span>';
  }

  /* Ordnet die gelesene Version der Nutzer-Tabelle zu. Unbekannt = Nicht zugeordnet. */
  function fwAssign(part) {
    var raw = part === 'MCU' ? bt.state.fwRaw.mcu : bt.state.fwRaw.vcu;
    if (raw == null) return T('na');
    var shown = part === 'MCU' ? bt.state.fw.mcu : bt.state.fw.vcu;
    var base = fwFirmwareBase();
    var hit = null;
    var mid = activeId();
    for (var i = 0; i < base.length; i++) {
      if (base[i].part === part && fwMatches(base[i], raw, mid)) { hit = base[i]; break; }
    }
    return hit ? T('fw.assigned', { v: shown, cipher: hit.cipher }) : T('fw.unassigned', { v: shown });
  }

  function fwUnmatchedRows(cols) {
    var html = '';
    [['MCU', bt.state.fwRaw.mcu, bt.state.fw.mcu], ['VCU', bt.state.fwRaw.vcu, bt.state.fw.vcu]].forEach(function (row) {
      if (row[1] == null) return;
      var base = fwFirmwareBase();
      var mid = activeId();
      var hit = base.some(function (e) { return e.part === row[0] && fwMatches(e, row[1], mid); });
      if (hit) return;
      if (cols === 4) {
        html += '<tr><td>' + esc(row[0]) + '</td><td>' + esc(row[2]) + '</td><td>–</td><td><span class="badge no">' + esc(T('fw.unassignedShort')) + '</span></td></tr>';
      } else {
        html += '<tr><td>' + esc(row[0]) + '</td><td>' + esc(row[2]) + '</td><td><span class="badge no">' + esc(T('fw.unassignedShort')) + '</span></td></tr>';
      }
    });
    return html;
  }

  function renderFirmware() {
    setNa('fwMcu', bt.state.fw.mcu || '', !!bt.state.fw.mcu);
    setNa('fwVcu', bt.state.fw.vcu || '', !!bt.state.fw.vcu);
    setNa('fwSerial', bt.state.serial || '', !!bt.state.serial);
    txt('fwMcuAssign', 'MCU: ' + fwAssign('MCU'));
    txt('fwVcuAssign', 'VCU: ' + fwAssign('VCU'));

    var hist = '';
    if (!fwSeen.length) {
      hist = '<li class="ok"><span>' + esc(T('fw.histEmpty')) + '</span></li>';
    } else {
      fwSeen.forEach(function (x) {
        var d = new Date(x.at);
        var date = d.toLocaleDateString(lang === 'en' ? 'en-GB' : 'de-DE') + ' ' + timeStr(d, false);
        hist += '<li class="ok"><span>' + esc(T('fw.histItem', { part: x.part, v: x.version, date: date })) + '</span></li>';
      });
    }
    $('fwHistory').innerHTML = hist;
  }

  function renderChips() {
    var s = bt.state;
    setNa('mcuVer', s.fw.mcu || '', !!s.fw.mcu);
    setNa('vcuVer', s.fw.vcu || '', !!s.fw.vcu);
    txt('mcuState', 'MCU: ' + fwAssign('MCU'));
    txt('vcuState', 'VCU: ' + fwAssign('VCU'));

  }

  /* ---------------- Diagnose ---------------- */
  function renderDiag() {
    var s = bt.state;
    var v = s.values;
    txt('diagErr', v.err == null ? T('na') : v.err);
    var meaning;
    if (v.errRaw == null) meaning = T('na');
    else if (v.errRaw === 0) meaning = T('diag.noerr');
    else meaning = T('diag.errUnknown');
    txt('diagErrText', meaning);
    setNa('diagBatt', v.batt == null ? '' : Math.round(v.batt) + ' %', v.batt != null);
    setNa('diagTemp', v.temp == null ? '' : fmt(v.temp, 1) + ' °C', v.temp != null);
    setNa('diagMotor', v.temp == null ? '' : fmt(v.temp, 1) + ' °C', v.temp != null);
    setNa('diagCtrl', '', false);
    setNa('diagFw', (s.fw.mcu || s.fw.vcu) ? ('MCU ' + (s.fw.mcu || T('na')) + ' · VCU ' + (s.fw.vcu || T('na'))) : '', !!(s.fw.mcu || s.fw.vcu));
    setNa('diagSvc', s.service || '', !!s.service);
    setNa('diagRtt', s.rttAvg == null ? '' : s.rttAvg + ' ms', s.rttAvg != null);
    txt('diagFail', String(s.errors));
    renderErrLog();
    renderBtDiag();
    renderDiagChecks();
    renderConnHist();
  }

  async function diagRead() {
    if (!bt.state.connected || diagBusy) return;
    diagBusy = true;
    txt('diagStatus', '…');
    try {
      var m = connectedModel();
      await bt.readReg(0x10, 14, 1500);
      if (m) {
        await bt.sleep(120);
        await bt.readReg(m.fw.mcu, 2, 1200);
        await bt.sleep(120);
        await bt.readReg(m.fw.vcu, 2, 1200);
        for (var i = 0; i < m.pollKeys.length; i++) {
          var def = m.metrics[m.pollKeys[i]];
          if (!def) continue;
          await bt.sleep(110);
          await bt.readReg(def.reg, def.len, 1200);
        }
      }
      txt('diagStatus', T('diag.ready'));
    } finally {
      diagBusy = false;
      renderAll();
    }
  }

  /* ---------------- GPS, Karte, Fahrten ---------------- */
  function haversine(la1, lo1, la2, lo2) {
    var R = 6371000, rad = Math.PI / 180;
    var dLa = (la2 - la1) * rad, dLo = (lo2 - lo1) * rad;
    var a = Math.sin(dLa / 2) * Math.sin(dLa / 2) + Math.cos(la1 * rad) * Math.cos(la2 * rad) * Math.sin(dLo / 2) * Math.sin(dLo / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function isToday(ts) {
    var a = new Date(ts), b = new Date();
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  function todayStats() {
    var dist = 0, max = 0, dur = 0, wsum = 0, count = 0;
    trips.forEach(function (t) {
      if (!isToday(t.start)) return;
      count++;
      dist += t.dist || 0;
      if ((t.max || 0) > max) max = t.max || 0;
      dur += t.dur || 0;
      wsum += (t.avg || 0) * (t.dur || 0);
    });
    return { dist: dist, max: max, dur: dur, avg: dur ? wsum / dur : 0, count: count };
  }

  function mmss(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    var m = Math.floor(sec / 60), s = sec % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function renderTrips() {
    var el = $('tripList');
    if (!trips.length) {
      el.innerHTML = '<li class="emptylist"><span>' + esc(T('stats.empty')) + '</span></li>';
      return;
    }
    var html = '';
    trips.slice().sort(function (a, b) { return b.start - a.start; }).forEach(function (t) {
      var d = new Date(t.start);
      var date = d.toLocaleDateString(lang === 'en' ? 'en-GB' : 'de-DE') + ' ' + d.toLocaleTimeString(lang === 'en' ? 'en-GB' : 'de-DE', { hour: '2-digit', minute: '2-digit' });
      html += '<li><div><span>' + esc(T('stats.tripRow', { km: (t.dist || 0).toFixed(2), avg: (t.avg || 0).toFixed(1), max: (t.max || 0).toFixed(1) })) + '</span>'
        + '<small>' + esc(T('stats.tripMeta', { date: date, dur: Math.max(1, Math.round((t.dur || 0) / 60)) })) + '</small></div>'
        + '<button data-del="' + t.id + '">' + esc(T('stats.del')) + '</button></li>';
    });
    el.innerHTML = html;
  }

  function renderStats() {
    var st = todayStats();
    txt('sDayKm', st.dist.toFixed(2) + ' km');
    txt('sAvg', st.avg ? st.avg.toFixed(1) + ' km/h' : '–');
    txt('sMax', st.max ? st.max.toFixed(1) + ' km/h' : '–');
    txt('sTime', mmss(st.dur));
    txt('sTrips', String(st.count));
  }

  function saveTrips() { LS.set('x3.trips', trips); }

  function renderStorage() {
    txt('setStorage', T('set.storage', { trips: trips.length, lang: lang === 'en' ? 'English' : 'Deutsch' }));
  }

  function startGeo() {
    if (!navigator.geolocation) { gps.badge = T('gps.unsupported'); renderGps(); return; }
    if (gps.active) return;
    gps.active = true;
    gps.badge = T('gps.waiting');
    renderGps();
    gps.watch = navigator.geolocation.watchPosition(onPos, onGeoErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  }

  function onGeoErr(err) {
    gps.badge = (err && err.code === 1) ? T('gps.denied') : T('gps.nofix');
    gps.active = false;
    renderGps();
  }

  function onPos(pos) {
    var c = pos.coords;
    var p = {
      lat: c.latitude, lon: c.longitude, acc: c.accuracy, t: Date.now(),
      speed: (c.speed != null && c.speed >= 0) ? c.speed * 3.6 : null,
    };
    gps.pos = p;
    if (gps.follow) gps.center = { lat: p.lat, lon: p.lon };
    else if (!gps.center) gps.center = { lat: p.lat, lon: p.lon };

    var tr = gps.trip;
    if (tr) {
      var now = p.t;
      if (tr.lastPos) {
        var d = haversine(tr.lastPos.lat, tr.lastPos.lon, p.lat, p.lon);
        var dt = (now - tr.lastT) / 1000;
        if (dt > 0.4 && dt < 30 && d < 200 && (!p.acc || p.acc <= 60)) {
          tr.dist += d;
          tr.dur += dt;
          var sp = p.speed != null ? p.speed : (d / dt) * 3.6;
          if (sp > tr.max) tr.max = sp;
          tr.sumSpeed += sp * dt;
        }
      }
      tr.lastPos = { lat: p.lat, lon: p.lon };
      tr.lastT = now;
      if (!tr.points || !tr.points.length) tr.points = [];
      var lastPt = tr.points[tr.points.length - 1];
      if (!lastPt || haversine(lastPt[0], lastPt[1], p.lat, p.lon) > 4) {
        tr.points.push([p.lat, p.lon]);
        if (tr.points.length > 3000) tr.points.shift();
      }
    }
    gps.badge = tr ? T('gps.tripping') : T('gps.live');
    renderGps();
    mapSoon();
  }

  function startTrip() {
    if (!gps.pos) { txt('gpsHint', T('gps.needStart')); return; }
    gps.trip = { start: Date.now(), dist: 0, max: 0, sumSpeed: 0, dur: 0, lastPos: { lat: gps.pos.lat, lon: gps.pos.lon }, lastT: gps.pos.t, points: [[gps.pos.lat, gps.pos.lon]] };
    gps.badge = T('gps.tripping');
    renderGps();
    mapSoon();
  }

  function stopTrip() {
    var tr = gps.trip;
    if (!tr) return;
    var km = tr.dist / 1000;
    trips.push({
      id: String(Date.now()),
      start: tr.start,
      end: Date.now(),
      dist: km,
      max: tr.max,
      avg: tr.dur ? tr.sumSpeed / tr.dur : 0,
      dur: tr.dur,
    });
    saveTrips();
    gps.trip = null;
    gps.badge = gps.active ? T('gps.live') : T('gps.nogps');
    txt('gpsHint', T('gps.saved', { km: km.toFixed(2) }));
    renderAll();
    mapSoon();
  }

  function renderGps() {
    var tr = gps.trip;
    var p = gps.pos;
    txt('gDist', (tr ? tr.dist / 1000 : 0).toFixed(2));
    txt('gSpeed', p ? (p.speed != null ? p.speed.toFixed(1) : '–') : '–');
    txt('gAvg', tr && tr.dur ? (tr.sumSpeed / tr.dur).toFixed(1) : '–');
    txt('gMax', tr ? tr.max.toFixed(1) : '–');
    txt('gTime', mmss(tr ? tr.dur : 0));
    txt('gAcc', p && p.acc != null ? Math.round(p.acc) + ' m' : '–');
    var badge = gps.badge || T('gps.nogps');
    txt('mapBadge', badge);
    $('btnTripStart').disabled = !p || !!tr;
    $('btnTripStop').disabled = !tr;
    $('btnGeo').disabled = gps.active;
  }

  /* ---------------- Karte (Web Mercator, OSM-Kacheln) ---------------- */
  function proj(lat, lon, z) {
    var s = Math.sin(lat * Math.PI / 180);
    var n = Math.pow(2, z) * 256;
    return { x: (lon + 180) / 360 * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
  }

  function unproj(x, y, z) {
    var n = Math.pow(2, z) * 256;
    var lon = x / n * 360 - 180;
    var s = Math.PI * (1 - 2 * y / n);
    return { lat: Math.atan(Math.sinh(s)) * 180 / Math.PI, lon: lon };
  }

  function renderMap() {
    var wrap = $('mapWrap');
    if (!wrap || !wrap.clientWidth) return;
    var w = wrap.clientWidth, h = wrap.clientHeight;
    var tilesEl = $('mapTiles'), cv = $('mapOverlay');
    var c = gps.center || gps.pos;
    if (gps.follow && gps.pos) c = gps.pos;
    cv.width = w; cv.height = h;
    var ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, w, h);

    if (!c) {
      tilesEl.innerHTML = '';
      gps.tiles = {};
      return;
    }
    var z = gps.zoom;
    var p = proj(c.lat, c.lon, z);
    var ox = p.x - w / 2, oy = p.y - h / 2;
    var n = Math.pow(2, z);
    var t0x = Math.floor(ox / 256), t1x = Math.floor((ox + w) / 256);
    var t0y = Math.floor(oy / 256), t1y = Math.floor((oy + h) / 256);
    var keep = {};

    for (var ty = t0y; ty <= t1y; ty++) {
      if (ty < 0 || ty >= n) continue;
      for (var tx = t0x; tx <= t1x; tx++) {
        if (tx < 0 || tx >= n) continue;
        var key = z + '/' + tx + '/' + ty;
        keep[key] = 1;
        var img = gps.tiles[key];
        if (!img) {
          img = document.createElement('img');
          img.alt = '';
          img.decoding = 'async';
          img.src = 'https://tile.openstreetmap.org/' + key + '.png';
          img.addEventListener('error', function () { this.style.visibility = 'hidden'; });
          gps.tiles[key] = img;
          tilesEl.appendChild(img);
        }
        img.style.left = Math.round(tx * 256 - ox) + 'px';
        img.style.top = Math.round(ty * 256 - oy) + 'px';
      }
    }
    Object.keys(gps.tiles).forEach(function (key) {
      if (!keep[key]) {
        if (gps.tiles[key].parentNode) gps.tiles[key].parentNode.removeChild(gps.tiles[key]);
        delete gps.tiles[key];
      }
    });

    function toScreen(lat, lon) {
      var q = proj(lat, lon, z);
      return { x: q.x - ox, y: q.y - oy };
    }

    if (gps.trip && gps.trip.points && gps.trip.points.length > 1) {
      ctx.save();
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(0,212,255,0.95)';
      ctx.shadowColor = 'rgba(0,212,255,0.85)';
      ctx.shadowBlur = 10;
      ctx.beginPath();
      gps.trip.points.forEach(function (pt, i) {
        var s = toScreen(pt[0], pt[1]);
        if (i === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
      ctx.restore();
    }

    if (gps.pos) {
      var m = toScreen(gps.pos.lat, gps.pos.lon);
      ctx.save();
      ctx.shadowColor = 'rgba(168,85,247,0.9)';
      ctx.shadowBlur = 16;
      ctx.fillStyle = 'rgba(168,85,247,0.95)';
      ctx.beginPath();
      ctx.arc(m.x, m.y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(m.x, m.y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (!wrap.querySelector('.mapattr')) {
      var attr = document.createElement('div');
      attr.className = 'mapattr';
      attr.textContent = '© OpenStreetMap';
      attr.style.position = 'absolute';
      attr.style.right = '8px';
      attr.style.bottom = '8px';
      attr.style.fontSize = '10px';
      attr.style.color = 'rgba(190,210,240,0.75)';
      attr.style.background = 'rgba(4,8,18,0.6)';
      attr.style.padding = '2px 6px';
      attr.style.borderRadius = '6px';
      wrap.appendChild(attr);
    }
  }

  function mapSoon() {
    if (!$('page-gps').classList.contains('on')) return;
    if (Date.now() - gps.lastDraw < 350) return;
    gps.lastDraw = Date.now();
    renderMap();
  }

  function initMap() {
    var wrap = $('mapWrap');
    $('mapZoomIn').addEventListener('click', function () {
      gps.zoom = Math.min(19, gps.zoom + 1);
      renderMap();
    });
    $('mapZoomOut').addEventListener('click', function () {
      gps.zoom = Math.max(3, gps.zoom - 1);
      renderMap();
    });
    $('mapCenter').addEventListener('click', function () {
      gps.follow = true;
      if (gps.pos) gps.center = { lat: gps.pos.lat, lon: gps.pos.lon };
      renderMap();
    });

    wrap.addEventListener('pointerdown', function (e) {
      if (!gps.center) return;
      var p = proj(gps.center.lat, gps.center.lon, gps.zoom);
      gps.drag = { x: e.clientX, y: e.clientY, wx: p.x, wy: p.y };
      try { wrap.setPointerCapture(e.pointerId); } catch (err) { /* egal */ }
    });
    wrap.addEventListener('pointermove', function (e) {
      var d = gps.drag;
      if (!d) return;
      gps.follow = false;
      var c = unproj(d.wx - (e.clientX - d.x), d.wy - (e.clientY - d.y), gps.zoom);
      gps.center = c;
      renderMap();
    });
    var end = function () { gps.drag = null; };
    wrap.addEventListener('pointerup', end);
    wrap.addEventListener('pointercancel', end);

    window.addEventListener('resize', function () {
      if ($('page-gps').classList.contains('on')) renderMap();
    });
  }

  /* ---------------- Verbinden / Trennen ---------------- */
  async function onConnect() {
    if (bt.state.flashing) return;
    clearError();
    lastConnError = null;
    if (!checkEnv()) {
      showError(T('err.title'), $('envVerdict').textContent);
      return;
    }
    try {
      await bt.connect($('modelSel').value, $('allDevices').checked);
      log('sys', 'Verbunden mit ' + (bt.state.deviceName || 'Roller') + '.');
      $('pairHint').hidden = true;
      showReconnect(false);
      renderAll();
    } catch (err) {
      lastConnError = err;
      log('err', 'Verbindung fehlgeschlagen: ' + (err && err.name ? err.name + ' · ' : '') + (err && err.message ? err.message : err));
      addHist('no', T('hist.failed', { m: errorText(err) }));
      showError(T('err.title'), errorText(err));
      $('pairHint').hidden = true;
      pairing = false;
      renderAll();
    }
  }

  async function onDisconnect() {
    if (bt.state.flashing) return;
    await bt.disconnect();
    renderAll();
  }

  function onPair(waiting) {
    pairing = !!waiting;
    var hint = $('pairHint');
    hint.hidden = false;
    hint.textContent = waiting ? T('pair.wait') : T('pair.done');
    renderStatus();
  }

  function showReconnect(show) {
    var b = $('reconnectBox');
    if (b) b.hidden = !show;
  }

  /* Wiederverbindung startet nur, wenn der Nutzer den Knopf drückt. */
  async function onReconnect() {
    clearError();
    showReconnect(false);
    try {
      await bt.reconnect($('modelSel').value);
      log('sys', 'Wiederverbindung erfolgreich.');
    } catch (err) {
      lastConnError = err;
      log('err', 'Wiederverbindung fehlgeschlagen: ' + (err && err.message ? err.message : err));
      addHist('no', T('hist.failed', { m: errorText(err) }));
      showError(T('err.title'), errorText(err));
      if (bt.state.device) showReconnect(true);
    }
    renderAll();
  }

  /* ---------------- Alles neu zeichnen ---------------- */
  function renderAll() {
    renderStatus();
    renderBtDiag();
    renderValues();
    renderTune();
    renderProfiles();
    renderOrig();
    renderUnlock();
    renderLights();
    renderAdvanced();
    renderFirmware();
    renderFwAnalysis();
    renderFwFiles();
    renderFwLibrary();
    if ($('cfwModel')) cfwSyncModel();
    renderChips();
    renderDiag();
    renderGps();
    renderTrips();
    renderStats();
    renderStorage();
    renderHomeModels();
    renderScooterStage();
  }

  /* ---------------- Roller-Auswahl auf Home ----------------
     Reihenfolge der Plätze je Roller in der Mitte:
     Max G3:  links F3 Pro,  rechts ZT3 Pro (Standard)
     F3 Pro:  links Max G3,  rechts ZT3 Pro
     ZT3 Pro: links Max G3,  rechts F3 Pro
     Die Mitte zeigt nur ein erfolgreich verbundenes Modell (sonst Max G3). */
  var SC_STAGE = {
    g3: { f3: 'left', g3: 'center', zt3: 'right' },
    f3: { f3: 'center', g3: 'left', zt3: 'right' },
    zt3: { zt3: 'center', g3: 'left', f3: 'right' },
  };

  function scooterCenter() {
    var s = bt.state;
    if (s.connected && s.modelId && SC_STAGE[s.modelId]) return s.modelId;
    return 'g3';
  }

  function renderScooterStage() {
    var stage = $('scStage');
    if (!stage) return;
    var s = bt.state;
    var slots = SC_STAGE[scooterCenter()];
    var cards = stage.querySelectorAll('.sc-card');
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var id = card.getAttribute('data-model');
      var slot = slots[id] || 'right';
      card.classList.remove('pos-left', 'pos-center', 'pos-right');
      card.classList.add('pos-' + slot);
      var live = !!(s.connected && s.modelId === id);
      card.classList.toggle('is-connected', live);
      card.classList.toggle('is-demo', !!(live && s.demo));
      var st = card.querySelector('.sc-state');
      if (st) {
        if (live) {
          st.textContent = T(s.demo ? 'sc.demo' : 'sc.connected');
          st.hidden = false;
        } else {
          st.textContent = '';
          st.hidden = true;
        }
      }
    }
  }

  function renderHomeModels() {
    var el = $('homeModels');
    if (!el) return;
    var html = '';
    Object.keys(M).forEach(function (id) {
      var m = M[id];
      html += '<li><span>' + esc(m.name) + '</span><b class="badge ' + (m.verified ? 'ok' : 'assumed') + '">' + esc(T(m.verified ? 'models.ok' : 'models.read')) + '</b></li>';
    });
    el.innerHTML = html;
  }

  /* ---------------- Verdrahtung ---------------- */
  function wire() {
    $('btnConnect').addEventListener('click', onConnect);
    var hc = $('hConnect');
    if (hc) {
      hc.addEventListener('click', function () {
        /* Home-Knopf verbindet direkt, ohne Umweg über den Bluetooth-Tab. */
        if (bt.state.connected || bt.state.busy || bt.state.flashing) return;
        onConnect();
      });
    }
    var hd = $('hDemo');
    if (hd) {
      hd.addEventListener('click', function () {
        if (bt.state.connected) return;
        clearError();
        if (bt.startDemo && bt.startDemo()) {
          log('sys', 'Demo-Roller: Max G3 simuliert. Es ist kein Roller verbunden.');
          renderAll();
        }
      });
    }
    $('btnDisconnect').addEventListener('click', onDisconnect);
    $('btnReconnect').addEventListener('click', onReconnect);
    $('btnClearLog').addEventListener('click', function () { $('log').innerHTML = ''; });
    $('modelSel').addEventListener('change', renderAll);
    $('allDevices').addEventListener('change', function () { /* nur Option */ });

    g3UiIds.forEach(function (id) {
      var el = $(id);
      if (el) { el.addEventListener('input', syncTuneControls); el.addEventListener('change', syncTuneControls); }
    });
    var preBox = $('g3Presets');
    if (preBox) preBox.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-preset]') : null;
      if (!b || b.disabled) return;
      $('g3Sport').value = b.getAttribute('data-preset');
      syncTuneControls();
      txt('g3SpeedStatus', T('tune.presetSet', { v: b.getAttribute('data-preset') }));
    });
    if ($('btnG3Read')) $('btnG3Read').addEventListener('click', function () { g3ReadButton('all', 'g3SpeedStatus'); });
    if ($('btnG3Apply')) $('btnG3Apply').addEventListener('click', function () { g3ApplySpeed('g3SpeedStatus'); });
    if ($('btnG3Range')) $('btnG3Range').addEventListener('click', function () { g3ApplyRange('g3SpeedStatus'); });
    if ($('btnPanicArm')) $('btnPanicArm').addEventListener('click', function () { g3PanicArm('g3SpeedStatus'); });
    if ($('btnPanicFire')) $('btnPanicFire').addEventListener('click', function () { g3PanicFire('g3SpeedStatus'); });
    if ($('btnPanicRestore')) $('btnPanicRestore').addEventListener('click', function () { g3PanicRestore('g3SpeedStatus'); });
    if ($('btnG3LightRead')) $('btnG3LightRead').addEventListener('click', function () { g3ReadButton('light', 'g3LightStatus'); });
    if ($('btnG3LightWrite')) $('btnG3LightWrite').addEventListener('click', function () { g3ApplyLight('g3LightStatus'); });
    if ($('btnG3FwPatch')) $('btnG3FwPatch').addEventListener('click', g3PatchVcuFlash);
    if ($('btnG3RideRead')) $('btnG3RideRead').addEventListener('click', function () { g3ReadButton('ride', 'g3RideStatus'); });
    if ($('btnG3RideWrite')) $('btnG3RideWrite').addEventListener('click', function () { g3ApplyRide('g3RideStatus'); });
    if ($('btnG3BattRead')) $('btnG3BattRead').addEventListener('click', function () { g3ReadButton('batt', 'g3BattStatus'); });
    if ($('btnG3BattWrite')) $('btnG3BattWrite').addEventListener('click', function () { g3ApplyBatt('g3BattStatus'); });
    if ($('btnG3SysRead')) $('btnG3SysRead').addEventListener('click', function () { g3ReadButton('system', 'g3SysStatus'); });
    if ($('btnG3SysWrite')) $('btnG3SysWrite').addEventListener('click', function () { g3ApplySystem('g3SysStatus'); });
    if ($('btnG3SetupSave')) $('btnG3SetupSave').addEventListener('click', g3SetupSaveUi);
    if ($('btnG3SetupLoad')) $('btnG3SetupLoad').addEventListener('click', g3SetupLoadUi);
    if ($('btnG3SetupDel')) $('btnG3SetupDel').addEventListener('click', g3SetupDelUi);
    if ($('btnG3SetupExport')) $('btnG3SetupExport').addEventListener('click', g3SetupExportUi);
    if ($('btnG3SetupImport')) $('btnG3SetupImport').addEventListener('click', function () { $('g3SetupFile').click(); });
    if ($('g3SetupFile')) $('g3SetupFile').addEventListener('change', function () {
      var f = this.files && this.files[0];
      g3SetupImportUi(f);
      this.value = '';
    });
    $('btnApplyLights').addEventListener('click', applyLights);
    $('btnRawRead').addEventListener('click', rawRead);
    $('btnRawWrite').addEventListener('click', rawWrite);
    $('btnDiagRead').addEventListener('click', diagRead);
    $('btnOrigRead').addEventListener('click', readOriginals);
    $('fwFile').addEventListener('change', onFwFile);
    if ($('bleCustomFile')) $('bleCustomFile').addEventListener('change', onBleCustomFile);
    $('btnFwFlash').addEventListener('click', startFlash);
    var libBox = $('fwLibrary');
    if (libBox) {
      libBox.addEventListener('click', function (e) {
        var pick = e.target && e.target.closest ? e.target.closest('[data-libflash]') : null;
        if (!pick) return;
        if (fwFlash.active || bt.state.flashing) return;
        loadLibPackage(pick.getAttribute('data-libflash'));
      });
    }
    var libFilters = $('fwLibFilters');
    if (libFilters) {
      libFilters.addEventListener('click', function (e) {
        var b = e.target && e.target.closest ? e.target.closest('[data-libfilter]') : null;
        if (!b) return;
        libFilter = b.getAttribute('data-libfilter') || 'ALL';
        renderFwLibrary();
      });
    }
    var typeList = $('fwTypeList');
    if (typeList) {
      typeList.addEventListener('click', function (e) {
        var b = e.target && e.target.closest ? e.target.closest('[data-libtype]') : null;
        if (!b || b.disabled) return;
        libFilter = b.getAttribute('data-libtype') || 'ALL';
        renderFwLibrary();
      });
    }
    var libBack = $('fwLibBack');
    if (libBack) {
      libBack.addEventListener('click', function () {
        libFilter = null;
        renderFwLibrary();
      });
    }
    ['flashChkRisk', 'flashChkUnlocked', 'flashChkPower'].forEach(function (id) {
      var el = $(id);
      if (el) el.addEventListener('change', renderFwAnalysis);
    });
    if ($('flashMcuKey')) $('flashMcuKey').addEventListener('input', function () { mcuKeyState = ''; flashExportState = ''; renderFwAnalysis(); });
    if ($('flashVcuKey')) $('flashVcuKey').addEventListener('input', function () { vcuKeyState = ''; flashExportState = ''; renderFwAnalysis(); });
    if ($('btnReadMcuKey')) $('btnReadMcuKey').addEventListener('click', readMcuKeyFromScooter);
    if ($('btnReadMcuKeyRopFlash')) $('btnReadMcuKeyRopFlash').addEventListener('click', function () { readMcuKeyRopFromUi('flash'); });
    if ($('btnReadVcuKeyFlash')) $('btnReadVcuKeyFlash').addEventListener('click', function () { readVcuKeyFromUi('flash'); });
    if ($('btnReadVcuKey')) $('btnReadVcuKey').addEventListener('click', function () { readVcuKeyFromUi('unlock'); });
    if ($('btnReadMcuKeyRop')) $('btnReadMcuKeyRop').addEventListener('click', function () { readMcuKeyRopFromUi('unlock'); });
    if ($('unlockKeyRisk')) $('unlockKeyRisk').addEventListener('change', renderUnlock);
    if ($('btnExportFlashFile')) $('btnExportFlashFile').addEventListener('click', exportFlashFile);
    if ($('btnSnWrite')) $('btnSnWrite').addEventListener('click', writeSnFromUi);
    if ($('btnSnRestore')) $('btnSnRestore').addEventListener('click', restoreSnFromUi);
    if ($('btnVcuGate')) $('btnVcuGate').addEventListener('click', readVcuGateFromUi);
    if ($('btnVcuActivate')) $('btnVcuActivate').addEventListener('click', function () { setVcuActivationFromUi(true); });
    if ($('btnVcuDeactivate')) $('btnVcuDeactivate').addEventListener('click', function () { setVcuActivationFromUi(false); });
    if ($('unlockSnRisk')) $('unlockSnRisk').addEventListener('change', renderUnlockSn);
    if ($('unlockSnInput')) $('unlockSnInput').addEventListener('input', function () {
      var el = $('unlockSnInput');
      var v = snClean(el.value).slice(0, 14);
      if (el.value !== v) el.value = v;
      renderUnlockSn();
    });
    if ($('unlockSnSel')) $('unlockSnSel').addEventListener('change', function () {
      var code = $('unlockSnSel').value;
      if (!code) return;
      var input = $('unlockSnInput');
      var base = input ? snClean(input.value) : '';
      if (base.length !== 14) base = snClean(bt.state.serial || '');
      if (input) input.value = base.length === 14 ? (code + base.slice(4)) : code;
      unlockSnState = '';
      renderUnlockSn();
    });
    window.addEventListener('beforeunload', function (e) {
      if (bt.state.flashing || fwFlash.active) { e.preventDefault(); e.returnValue = ''; }
    });
    $('btnDiagReport').addEventListener('click', makeReport);
    $('btnDiagExport').addEventListener('click', exportReport);

    $('btnGeo').addEventListener('click', startGeo);
    $('btnTripStart').addEventListener('click', startTrip);
    $('btnTripStop').addEventListener('click', stopTrip);

    $('tripList').addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('[data-del]') : null;
      if (!t) return;
      var id = t.getAttribute('data-del');
      trips = trips.filter(function (x) { return x.id !== id; });
      saveTrips();
      renderAll();
    });
    $('btnClearTrips').addEventListener('click', function () {
      if (!trips.length) return;
      trips = [];
      saveTrips();
      renderAll();
    });

    $('setLang').addEventListener('change', function () {
      lang = $('setLang').value === 'en' ? 'en' : 'de';
      LS.set('x3.lang', lang);
      applyLang();
      renderAll();
    });
    $('btnResetData').addEventListener('click', function () {
      if (!confirm(T('set.confirmReset'))) return;
      LS.del('x3.trips'); LS.del('x3.fwseen'); LS.del('x3.lang'); LS.del('x3.fwfiles'); LS.del('x3.orig'); LS.del('x3.snOrig');
      trips = []; fwSeen = []; fwFiles = []; origLog = []; connHist = []; lastFwAnalysis = null; lastFlashPkg = null; lastReport = ''; lang = 'de'; errs = []; libFilter = null; selectedLibId = null; libCache = {}; libLoading = null; libNotice = '';
      unlockSnBusy = false; unlockSnState = ''; unlockSelModel = null; vcuUnlockBusy = false; vcuUnlockState = ''; vcuGateInfo = null; vcuUidHex = '';
      keyReadBusy = false; keyReadState = ''; readVcuKeyInfo = null; readMcuKeyInfo = null; vcuKeyState = ''; flashExportState = '';
      if ($('flashMcuKey')) $('flashMcuKey').value = '';
      if ($('flashVcuKey')) $('flashVcuKey').value = '';
      resetFlashRun();
      txt('diagReport', '');
      renderFwAnalysis();
      applyLang();
      renderAll();
    });

    initMap();
  }

  function boot() {
    snapshotDe();
    cfwInitUi();
    lang = LS.get('x3.lang', 'de') === 'en' ? 'en' : 'de';
    var savedTrips = LS.get('x3.trips', []);
    trips = Array.isArray(savedTrips) ? savedTrips : [];
    var savedFw = LS.get('x3.fwseen', []);
    fwSeen = Array.isArray(savedFw) ? savedFw : [];
    var savedFiles = LS.get('x3.fwfiles', []);
    fwFiles = Array.isArray(savedFiles) ? savedFiles : [];
    var savedOrig = LS.get('x3.orig', []);
    origLog = Array.isArray(savedOrig) ? savedOrig : [];

    bt.cfg({
      onLog: log,
      onPair: onPair,
      onChange: function () {
        recordFwSeen();
        var s = bt.state;
        if (wasConnected && !s.connected && s.device && !s.busy) showReconnect(true);
        if (s.connected) showReconnect(false);
        if (s.connected && !wasConnected) addHist('ok', T('hist.connected', { name: s.deviceName || 'Roller' }));
        if (!s.connected && wasConnected) addHist('no', T('hist.disconnected'));
        wasConnected = s.connected;
        renderAll();
      },
    });

    wire();
    $('modelSel').value = 'auto';
    $('allDevices').checked = false;
    applyLang();
    syncTuneControls();
    checkEnv();
    renderAll();

    setInterval(function () {
      if (bt.state.connected && !bt.state.busy) bt.poll();
    }, 1400);
  }

  /* ---------------- CFW Builder (Motor / MCU) ----------------
     Baut aus einer offiziellen MCU-Basis ein geändertes Image (Regeln aus Hydra, siehe mcufw.js).
     Das Ergebnis wird wie ein Patch-Paket in lastFlashPkg gelegt und kann direkt geflasht werden.
     Aufbau und Bedienung wie Hydras Builder: Hardware-Rad, Werte, Basis & Bauen. */
  var cfwBuilt = null;
  var cfwBusy = false;
  var cfwVcuBuilt = null;
  var cfwPfCode = [];
  var cfwVcuBusy = false;
  var cfwBaseKind = {};
  var cfwTarget = 'vcu';
  var cfwBaseTire = null;

  function cfwModel() { var el = $('cfwModel'); return el ? el.value : 'g3'; }

  function cfwPfShow() {
    var c = $('cfwVcuPfCount');
    if (c) c.textContent = cfwPfCode.length + '/10';
    var clear = $('cfwVcuPfClear');
    if (clear) clear.disabled = !cfwPfCode.length;
    var undo = $('cfwVcuPfUndo');
    if (undo) undo.disabled = !cfwPfCode.length;
    var prev = $('cfwVcuPfPreview');
    if (prev) {
      var names = { 4: '↓', 5: '↑', 6: '←', 7: '→' };
      prev.textContent = cfwPfCode.length ? cfwPfCode.map(function (k) { return names[k] || k; }).join(' ') : 'noch kein Code';
      prev.classList.toggle('empty', !cfwPfCode.length);
    }
  }

  var cfwSegs = [
    ['bw-lh-key', 'cfwVcuLh', 'data-lh'],
    ['bw-lh-rate', 'cfwVcuLhRate', 'data-lhr'],
    ['builder-mcu-gas-schaerfe', 'cfwSchaerfe', 'data-gs'],
    ['builder-mcu-gas-weg', 'cfwWeg', 'data-gw']
  ];
  function cfwSegSync(groupId, selectId, attr) {
    var grp = $(groupId), sel = $(selectId);
    if (!grp || !sel) return;
    Array.prototype.forEach.call(grp.querySelectorAll('button[' + attr + ']'), function (b) {
      var on = String(b.getAttribute(attr)) === String(sel.value);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function cfwSegAll() {
    cfwSegs.forEach(function (x) { cfwSegSync(x[0], x[1], x[2]); });
    var vf = window.X3VcuFw;
    if (vf) {
      var lh = $('cfwVcuLh');
      if ($('cfwVcuLhSum')) $('cfwVcuLhSum').textContent = (lh && vf.lichthupeKeys[lh.value]) || 'Aus';
    }
    if ($('cfwVcuRlSum')) $('cfwVcuRlSum').textContent = ($('cfwVcuRl') && $('cfwVcuRl').checked) ? 'An' : 'Standard';
  }

  var cfwOutList = [
    ['cfwVcuEco', 'cfwVcuEcoOut'], ['cfwVcuDrive', 'cfwVcuDriveOut'], ['cfwVcuSport', 'cfwVcuSportOut'],
    ['cfwVcuSplitPE', 'cfwVcuSplitPEOut'], ['cfwVcuSplitAE', 'cfwVcuSplitAEOut'], ['cfwVcuSplitPD', 'cfwVcuSplitPDOut'], ['cfwVcuSplitAD', 'cfwVcuSplitADOut'], ['cfwVcuSplitPS', 'cfwVcuSplitPSOut'], ['cfwVcuSplitAS', 'cfwVcuSplitASOut'],
    ['cfwCap', 'cfwCapOut'], ['cfwEngage', 'cfwEngageOut'], ['cfwScale', 'cfwScaleOut'], ['cfwTire', 'cfwTireOut'],
    ['cfwIq', 'cfwIqOut'], ['cfwBoostLevel', 'cfwBoostLevelOut'], ['cfwVcuWbA', 'cfwVcuWbAOut'], ['cfwVcuWbS', 'cfwVcuWbSOut'], ['cfwVcuWbV', 'cfwVcuWbVOut']
  ];
  function cfwSyncOutputs() {
    cfwOutList.forEach(function (p) {
      var i = $(p[0]), o = $(p[1]);
      if (!i || !o) return;
      var v = Number(i.value);
      if (p[0] === 'cfwTire') o.textContent = isFinite(v) ? v.toFixed(1).replace('.', ',') : '–';
      else if (p[0] === 'cfwVcuWbV') o.textContent = isFinite(v) ? String(Math.round(v * 10) / 10).replace('.', ',') : '–';
      else o.textContent = i.value;
      if (i.type === 'range') {
        var mn = +i.min || 0, mx = +i.max || 100;
        i.style.setProperty('--p', Math.round(((v - mn) / (mx - mn || 1)) * 100) + '%');
      }
    });
    if ($('cfwIqMeta')) {
      var w = cfwNum('cfwIq', 1920, 8640);
      if (w != null) { var a = Math.round(w / 48); $('cfwIqMeta').textContent = w + ' W = ' + a + ' A' + (a === 115 ? ' (Werk)' : ''); }
    }
    cfwPfShow();
    cfwTireMeta();
  }

  function cfwTireMeta() {
    var meta = $('builder-tire-meta');
    if (!meta) return;
    var on = $('cfwTireOn') && $('cfwTireOn').checked;
    var inch = Math.round((+($('cfwTire') ? $('cfwTire').value : 11)) * 10) / 10;
    if (!cfwBaseTire) {
      meta.textContent = on ? (inch.toFixed(1).replace('.', ',') + '″ · Radkonstante wird beim Bauen geprüft.') : 'Aus = Radkonstante der Basis bleibt unverändert.';
      return;
    }
    var stockMm = Math.round(cfwBaseTire.value * 1000);
    if (!on) { meta.textContent = 'Aus = Radkonstante der Basis bleibt (' + stockMm + ' mm).'; return; }
    var mm = Math.max(2, Math.min(550, inch * (cfwBaseTire.value * 1000) / 11));
    meta.textContent = inch.toFixed(1).replace('.', ',') + '″ = ' + Math.round(mm) + ' mm (Basis ' + stockMm + ' mm) · Tacho ×' + (mm / stockMm).toFixed(3).replace('.', ',') + '.';
  }
  async function cfwLoadBaseTire() {
    cfwBaseTire = null;
    var id = ($('cfwBase') || {}).value;
    var cat = window.X3FirmwareCatalog, mf = window.X3McuFw, pkgApi = window.X3FlashPkg;
    cfwTireMeta();
    if (!id || !cat || !mf || !pkgApi) return;
    var entry = cat.byId ? cat.byId(id) : null;
    if (!entry || !entry.zip || entry.model === 'f3') return;
    try {
      var bytes = libCache[entry.id];
      if (!bytes) {
        var res = await fetch(cat.localUrl(entry), { cache: 'force-cache' });
        if (!res.ok) return;
        bytes = new Uint8Array(await res.arrayBuffer());
        libCache[entry.id] = bytes;
      }
      var pkg = await pkgApi.analyze(entry.zip.filename, bytes, entry.model);
      if (!pkg || !pkg.ok) return;
      if (($('cfwBase') || {}).value !== id) return;
      var r = mf.inspect(pkg.fw);
      if (r && r.tire && isFinite(r.tire.value)) { cfwBaseTire = { value: r.tire.value }; cfwTireMeta(); }
    } catch (e) { /* Radkonstante nur Anzeige */ }
  }

  /* Reagiert auf jede Auswahl: Hardware-Rad, Modell, Schalter und Segmente. */
  function cfwRefreshBuilder() {
    if (!$('page-builder')) return;
    var m = cfwModel(), t = cfwTarget;
    var g3 = m === 'g3', zt3 = m === 'zt3', f3 = m === 'f3';
    var show = function (id, on) { var el = $(id); if (el) el.hidden = !on; };
    Array.prototype.forEach.call(document.querySelectorAll('#builder-targets [data-builder-target]'), function (x) {
      var on = x.getAttribute('data-builder-target') === t;
      x.classList.toggle('active', on);
      x.setAttribute('aria-checked', on ? 'true' : 'false');
      x.tabIndex = on ? 0 : -1;
    });
    var svg = document.querySelector('#builder-targets [data-builder-target="' + t + '"] svg');
    if (svg && $('bw-hub-ico')) $('bw-hub-ico').innerHTML = svg.outerHTML;
    if ($('bw-hub-name')) $('bw-hub-name').textContent = t.toUpperCase();
    var desc = {
      vcu: 'Steuergerät: Tempo und Patches aus einer offiziellen Basis bauen.',
      mcu: 'Motorregler: Feldschwächung, Gas und Radgröße aus einer offiziellen Basis bauen.',
      ble: 'Display (BLE): kein Image-Bau in VEXAR.',
      bms: 'Akku (BMS): kein Image-Bau in VEXAR.'
    };
    if ($('builder-target-hint')) $('builder-target-hint').textContent = desc[t] || '';
    show('builder-werte', true);
    show('builder-vcu-config', t === 'vcu');
    show('builder-mcu-config', t === 'mcu');
    show('builder-ble-config', t === 'ble');
    show('builder-bms-config', t === 'bms');
    show('builder-basis', t === 'vcu' || t === 'mcu');
    show('builder-vcu-actions', t === 'vcu');
    show('builder-mcu-actions', t === 'mcu');
    show('cfwVcuBase', t === 'vcu');
    show('cfwBase', t === 'mcu');

    var pfOn = t === 'vcu' && g3 && !!($('cfwVcuPfOn') && $('cfwVcuPfOn').checked);
    show('builder-row-eco', !pfOn);
    show('builder-row-drive', !pfOn);
    show('builder-row-sport', !pfOn);
    show('blk-profile-fw', pfOn);
    show('cfwVcuSplitFields', g3 && !!($('cfwVcuSplitOn') && $('cfwVcuSplitOn').checked));
    show('cfwVcuWbFields', !!($('cfwVcuWbOn') && $('cfwVcuWbOn').checked));
    show('builder-row-tire', !!($('cfwTireOn') && $('cfwTireOn').checked));

    var cat = window.X3FirmwareCatalog;
    var baseTitle = t === 'mcu' ? 'MCU-Basis' : 'VCU-Basis';
    var baseSrc = 'Offizielle Datei aus der Firmware-Bibliothek.';
    if (t === 'mcu') {
      baseSrc = 'Offizielle Datei aus der Firmware-Bibliothek. Jede Stelle wird geprüft und zurückgelesen.';
    } else {
      if (f3) { baseSrc = 'F3 Pro: keine VCU-Basis in der Bibliothek – der VCU-Builder ist gesperrt.'; }
      else if (zt3) { baseSrc = 'ZT3 Pro: offizielle VCU-Basis. Auf ZT3-Basen baut der VCU-Builder nur das Tempo.'; }
      else { baseSrc = 'Max G3, Basis 1.6.6. Schreibt die drei Tempi und alle gewählten Patches.'; }
    }
    var baseSel = t === 'mcu' ? $('cfwBase') : (t === 'vcu' ? $('cfwVcuBase') : null);
    var baseEntry = (cat && baseSel && baseSel.value && cat.byId) ? cat.byId(baseSel.value) : null;
    if (baseEntry && (t === 'vcu' || t === 'mcu')) {
      var sha = baseEntry.sha256 || baseEntry.sha || '';
      baseSrc += ' · Version ' + baseEntry.version + (sha ? ' · SHA-256 ' + String(sha).slice(0, 12) + '…' : '');
    }
    if ($('builder-base-title')) $('builder-base-title').textContent = baseTitle;
    if ($('builder-base-source')) $('builder-base-source').textContent = baseSrc;
    if ($('builder-build-hint')) {
      $('builder-build-hint').textContent = f3 ? 'F3 Pro: keine VCU-Basis in VEXAR.' :
        (zt3 ? 'Schreibt Eco, Drive und Sport (je 0–100 km/h).' : 'Schreibt die drei Tempi und alle gewählten Patches.');
    }
    if ($('builder-mcu-hint')) $('builder-mcu-hint').textContent = 'Basis MCU ' + (baseEntry ? baseEntry.version : '–') + '. Jede Stelle wird geprüft und zurückgelesen.';
    if ($('btnCfwVcuBuild')) $('btnCfwVcuBuild').disabled = f3 || !baseSel || !baseSel.value || cfwVcuBusy;
    if ($('btnCfwBuild')) $('btnCfwBuild').disabled = !$('cfwBase') || !$('cfwBase').value || cfwBusy;
    if ($('btnCfwVcuSave')) $('btnCfwVcuSave').disabled = !cfwVcuBuilt;
    if ($('btnCfwSave')) $('btnCfwSave').disabled = !cfwBuilt;
    if ($('builder-foot-note')) $('builder-foot-note').hidden = !(t === 'vcu' || t === 'mcu');
    if ($('bwConnHint')) $('bwConnHint').hidden = !!bt.state.connected;
    if ($('builder-row-split')) $('builder-row-split').hidden = !g3;
    if ($('panel-ruecklicht')) $('panel-ruecklicht').hidden = !g3;
    cfwSegAll();
    cfwSyncOutputs();
  }

  function cfwClearBuilt() {
    cfwBuilt = null; cfwVcuBuilt = null;
    if ($('btnCfwSave')) $('btnCfwSave').disabled = true;
    if ($('btnCfwVcuSave')) $('btnCfwVcuSave').disabled = true;
    cfwRenderReport(null); cfwVcuRenderReport(null);
    txt('cfwStatus', '–'); txt('cfwVcuStatus', '–');
    if ($('cfwFlashBar')) $('cfwFlashBar').hidden = true;
    if ($('cfwVcuFlashBar')) $('cfwVcuFlashBar').hidden = true;
  }

  function cfwSetTarget(t) {
    if (['vcu', 'mcu', 'ble', 'bms'].indexOf(t) < 0) return;
    if (t !== cfwTarget) { cfwClearBuilt(); cfwTarget = t; }
    cfwRefreshBuilder();
  }

  function cfwModelChanged() {
    cfwClearBuilt();
    cfwFillBases();
    cfwVcuModelUi();
    cfwLoadBaseTire();
    cfwRefreshBuilder();
  }

  function cfwVcuModelUi() {
    var m = cfwModel();
    var sel = $('cfwVcuBase'), cat = window.X3FirmwareCatalog;
    if (sel && cat) {
      var prev = sel.value;
      sel.innerHTML = '';
      var list = cat.FILES.filter(function (f) {
        if (m === 'f3') return false;
        return f.model === m && f.comp === 'VCU' && f.zip && !f.shfw && (m !== 'g3' || f.version === '1.6.6');
      });
      list.sort(function (a, b) { return String(a.version).localeCompare(String(b.version), undefined, { numeric: true }); });
      list.forEach(function (f) { var o = document.createElement('option'); o.value = f.id; o.textContent = 'VCU ' + f.version; sel.appendChild(o); });
      if (prev && Array.prototype.some.call(sel.options, function (o) { return o.value === prev; })) sel.value = prev;
      else if (m === 'zt3' && sel.options.length) sel.value = sel.options[sel.options.length - 1].value;
      if (!list.length) {
        var o2 = document.createElement('option'); o2.value = '';
        o2.textContent = m === 'f3' ? 'keine VCU-Basis für F3 Pro' : 'keine VCU-Basis in der Bibliothek';
        sel.appendChild(o2);
      }
    }
    var g3 = m === 'g3', zt3 = m === 'zt3', f3 = m === 'f3';
    if ($('cfwVcuG3Only')) $('cfwVcuG3Only').hidden = !g3;
    if ($('cfwVcuZt3Only')) $('cfwVcuZt3Only').hidden = !zt3;
    if ($('cfwVcuF3Only')) $('cfwVcuF3Only').hidden = !f3;
    ['cfwVcuEco', 'cfwVcuDrive'].forEach(function (id) { var el = $(id); if (el) el.max = zt3 ? '100' : '250'; });
    var sEl = $('cfwVcuSport');
    if (sEl) {
      sEl.max = zt3 ? '100' : '300';
      if (+sEl.value > +sEl.max) sEl.value = sEl.max;
    }
    if ($('cfwVcuEcoHint')) $('cfwVcuEcoHint').textContent = zt3 ? '0–100 km/h' : '0–250 km/h · über 127 mit Tempo-Fix';
    if ($('cfwVcuDriveHint')) $('cfwVcuDriveHint').textContent = zt3 ? '0–100 km/h' : '0–250 km/h · über 127 mit Tempo-Fix';
    if ($('cfwVcuSportHint')) $('cfwVcuSportHint').textContent = zt3 ? '0–100 km/h' : '0–300 km/h · über 127 mit Tempo-Fix';
    var tE = $('pf-tun-eco'), tD = $('pf-tun-drive'), tS = $('pf-tun-sport');
    if (tE) tE.max = zt3 ? '100' : '250';
    if (tD) tD.max = zt3 ? '100' : '250';
    if (tS) { tS.max = zt3 ? '100' : '300'; if (+tS.value > +tS.max) tS.value = tS.max; }
    cfwRefreshBuilder();
  }

  /* Verbundenes Modell in die Builder-Auswahl übernehmen. */
  function cfwSyncModel() {
    var s = bt.state;
    if (!s.connected) { if ($('bwConnHint')) $('bwConnHint').hidden = false; return; }
    var mid = (s.modelId && ['g3', 'f3', 'zt3'].indexOf(s.modelId) >= 0) ? s.modelId : modelBySn(s.serial);
    var cm = $('cfwModel');
    if (cm && ['g3', 'f3', 'zt3'].indexOf(mid) >= 0 && cm.value !== mid) {
      cm.value = mid;
      cfwModelChanged();
    }
    if ($('bwConnHint')) $('bwConnHint').hidden = true;
  }

  function cfwFillBases() {
    var sel = $('cfwBase');
    if (!sel) return;
    sel.innerHTML = '';
    cfwBaseKind = {};
    var cat = window.X3FirmwareCatalog;
    if (!cat) return;
    var m = cfwModel();
    var want = m === 'zt3' ? '1.5.2' : '1.6.0';
    var list = cat.FILES.filter(function (f) { return f.model === m && f.comp === 'MCU' && f.zip && !f.shfw; });
    var pref = list.filter(function (f) { return f.version === want; });
    if (pref.length) list = pref;
    list.forEach(function (f) {
      var o = document.createElement('option');
      o.value = f.id; o.textContent = 'MCU ' + f.version;
      sel.appendChild(o);
      cfwBaseKind[f.id] = m === 'g3' ? (f.version === '1.6.0' ? 'g3n' : 'g3') : m;
    });
    if (!list.length) {
      var o2 = document.createElement('option'); o2.value = '';
      o2.textContent = 'keine MCU-Basis für ' + m.toUpperCase();
      sel.appendChild(o2);
    }
  }

  function cfwNum(id, lo, hi) {
    var el = $(id);
    if (!el || el.value === '' || el.value == null) return null;
    var v = Number(el.value);
    if (!isFinite(v)) return null;
    return Math.max(lo, Math.min(hi, v));
  }

  function cfwRenderReport(r) {
    var card = $('cfwReportCard'), tbl = $('cfwReport');
    if (!card || !tbl) return;
    if (!r) { card.hidden = true; tbl.innerHTML = ''; return; }
    var rows = (r.report || []).concat([['Notiz', r.note || '']]);
    var html = '';
    rows.forEach(function (kv) {
      html += '<tr><td>' + esc(String(kv[0])) + '</td><td>' + esc(String(kv[1])) + '</td></tr>';
    });
    tbl.innerHTML = html;
    card.hidden = false;
  }

  async function cfwBuild() {
    if (cfwBusy) return;
    var statusId = 'cfwStatus';
    if (fwFlash.active || bt.state.flashing) { txt(statusId, T('tune.busy')); return; }
    var cat = window.X3FirmwareCatalog, mf = window.X3McuFw, pkgApi = window.X3FlashPkg;
    if (!cat || !mf || !pkgApi) { txt(statusId, 'CFW-Builder nicht geladen.'); return; }
    var entry = cat.byId($('cfwBase') && $('cfwBase').value);
    if (!entry || !entry.zip) { txt(statusId, 'Keine MCU-Basis gewählt.'); return; }
    var m = cfwModel();
    var opt = {
      cap: cfwNum('cfwCap', 1, 200), engage: cfwNum('cfwEngage', 0, 200), scale: cfwNum('cfwScale', 1, 65535),
      iq: (function () { var w = cfwNum('cfwIq', 1920, 8640); return w == null ? null : Math.round(w / 48); })(),
      isense: cfwNum('cfwIsense', 1550, 4091),
      tireInch: ($('cfwTireOn') && $('cfwTireOn').checked) ? cfwNum('cfwTire', 8, 14) : null,
      schaerfe: parseInt(($('cfwSchaerfe') || {}).value, 10), weg: parseInt(($('cfwWeg') || {}).value, 10),
    };
    if (isNaN(opt.schaerfe)) opt.schaerfe = 1;
    if (isNaN(opt.weg)) opt.weg = 0;
    if ($('cfwHitze') && $('cfwHitze').checked) opt.hitze = 'spaet';
    if ($('cfwSpannung') && $('cfwSpannung').checked) opt.spannung = 'spaet';
    if ($('cfwGasDirekt') && $('cfwGasDirekt').checked) opt.gas = 'direkt';
    if ($('cfwMotorbremse') && $('cfwMotorbremse').checked) opt.motorbremse = 'aus';
    opt.luft = true;
    cfwBusy = true;
    txt(statusId, 'Basis wird geladen …');
    try {
      var bytes = libCache[entry.id];
      if (!bytes) {
        var res = await fetch(cat.localUrl(entry), { cache: 'force-cache' });
        if (!res.ok) throw new Error('Basis konnte nicht geladen werden (HTTP ' + res.status + ').');
        bytes = new Uint8Array(await res.arrayBuffer());
        libCache[entry.id] = bytes;
      }
      var pkg = await pkgApi.analyze(entry.zip.filename, bytes, m);
      if (!pkg || !pkg.ok) throw new Error('MCU-Basis nicht geprüft: ' + fpErrText(pkg && pkg.error));
      if (pkg.comp !== 'MCU' || pkg.model !== m) throw new Error('Die gewählte Datei ist keine MCU-Basis für dieses Modell.');
      txt(statusId, 'Image wird gebaut …');
      var r = mf.build(pkg.fw, opt, { model: m, base: cfwBaseKind[entry.id] || m });
      var sha = pkgApi.sha256Hex ? await pkgApi.sha256Hex(r.body) : null;
      var notes = [r.note];
      resetFlashRun();
      lastFlashPkg = {
        ok: true, name: 'cfw-' + m + '-MCU-' + pkg.version + '.bin', size: r.body.length, kind: 'bin', fw: r.body,
        comp: 'MCU', gen: pkg.gen, cipher: pkg.cipher, model: m, version: pkg.version,
        board: pkg.board, flags: pkg.flags || [], entry: pkg.entry, flashable: true,
        sha256: sha, sha: sha, fwSha: sha, fwSize: r.body.length, md5: null,
        checks: pkg.checks, patched: true, patchNotes: notes, cfw: true,
      };
      lastFwAnalysis = {
        name: 'CFW MCU · ' + m.toUpperCase() + ' ' + pkg.version, size: r.body.length, sha: sha, fwSize: r.body.length, fwSha: sha,
        model: m, part: 'MCU', type: 'MCU', version: pkg.version, cipher: pkg.cipher, gen: pkg.gen, kind: 'bin',
        board: pkg.board, flags: pkg.flags, flagLabel: 'MCU · CFW', flashable: true, md5: null, entryId: entry.id,
        tableHit: matchFwVersion(pkg.version, m), compatible: true, verified: false, patched: true, patchNotes: notes,
        checks: pkg.checks, at: Date.now(),
      };
      addFwFileRecord(lastFwAnalysis);
      cfwBuilt = { body: r.body, name: lastFlashPkg.name, sha: sha, model: m, version: pkg.version };
      var saveBtn = $('btnCfwSave');
      if (saveBtn) saveBtn.disabled = false;
      cfwRenderReport(r);
      log('sys', 'CFW MCU gebaut: ' + r.note + ' (Basis MCU ' + pkg.version + ' · ' + r.body.length + ' Byte, nicht mit dem Katalog-Hash geprüft).');
      txt(statusId, 'Image gebaut und zurückgelesen (' + r.body.length + ' B' + (sha ? ' · SHA-256 ' + sha.slice(0, 16) + '…' : '') + ').');
      renderAll();
    } catch (e) {
      cfwBuilt = null;
      var saveBtn2 = $('btnCfwSave');
      if (saveBtn2) saveBtn2.disabled = true;
      cfwRenderReport(null);
      var msg = (e && e.message) ? e.message : String(e);
      txt(statusId, 'Kein Build: ' + msg);
      log('err', 'CFW MCU: ' + msg);
    } finally {
      cfwBusy = false;
      renderAll();
      cfwRefreshBuilder();
    }
  }

  async function cfwFlash() {
    if (!cfwBuilt || !lastFlashPkg || !lastFlashPkg.cfw) { txt('cfwStatus', 'Zuerst ein Image bauen.'); return; }
    if (fwFlash.active || bt.state.flashing) { txt('cfwStatus', T('tune.busy')); return; }
    var pre = flashPrereq(true);
    if (!pre.ok) { txt('cfwStatus', pre.msg); return; }
    cfwBusy = true;
    resetFlashRun();
    try {
      await startFlash({ direct: true });
      if (fwFlash.result) txt('cfwStatus', fwFlash.result);
      else if (fwFlash.error) txt('cfwStatus', fwFlash.error);
      else if (!fwFlash.active) txt('cfwStatus', 'Flash abgebrochen.');
    } finally {
      cfwBusy = false;
      renderAll();
    }
  }

  function cfwSave() {
    if (!cfwBuilt) return;
    try {
      var blob = new Blob([cfwBuilt.body], { type: 'application/octet-stream' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = cfwBuilt.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    } catch (e) { log('err', 'CFW speichern: ' + (e && e.message ? e.message : e)); }
  }

  /* ---------------- CFW Builder (VCU, Max G3 1.6.6) ---------------- */
  function cfwVcuRenderReport(r) {
    var wrap = $('cfwVcuReportWrap'), tbl = $('cfwVcuReport');
    if (!wrap || !tbl) return;
    if (!r) { wrap.hidden = true; tbl.innerHTML = ''; return; }
    var rows = (r.report || []).concat([['Notiz', r.note || '']]);
    var html = '';
    rows.forEach(function (kv) { html += '<tr><td>' + esc(String(kv[0])) + '</td><td>' + esc(String(kv[1])) + '</td></tr>'; });
    tbl.innerHTML = html;
    wrap.hidden = false;
  }

  async function cfwVcuBuild() {
    if (cfwVcuBusy) return;
    var statusId = 'cfwVcuStatus';
    if (fwFlash.active || bt.state.flashing) { txt(statusId, T('tune.busy')); return; }
    var cat = window.X3FirmwareCatalog, vb = window.X3VcuBuild, pkgApi = window.X3FlashPkg;
    if (!cat || !vb || !pkgApi) { txt(statusId, 'VCU-Builder nicht geladen.'); return; }
    var vcuModel = cfwModel();
    if (vcuModel === 'f3') { txt(statusId, 'F3 Pro: keine VCU-Basis in der Bibliothek – der VCU-Builder ist für F3 Pro nicht verfügbar.'); return; }
    var entry = cat.byId ? cat.byId(($('cfwVcuBase') || {}).value) : null;
    if (!entry) { txt(statusId, 'Keine VCU-Basis gewählt.'); return; }
    if (entry.model !== vcuModel || entry.comp !== 'VCU' || !entry.zip) { txt(statusId, 'Die gewählte VCU-Basis passt nicht zum Modell.'); return; }
    var opt = {
      eco: cfwNum('cfwVcuEco', 0, vcuModel === 'zt3' ? 100 : 250),
      drive: cfwNum('cfwVcuDrive', 0, vcuModel === 'zt3' ? 100 : 250),
      sport: cfwNum('cfwVcuSport', 0, vcuModel === 'zt3' ? 100 : 300),
    };
    if (vcuModel === 'g3') {
    opt.resetTempo = !!($('cfwVcuResetTempo') && $('cfwVcuResetTempo').checked);
    opt.ruecklicht = !!($('cfwVcuRl') && $('cfwVcuRl').checked);
    opt.lightshow = ($('cfwVcuLightshow') && $('cfwVcuLightshow').checked) ? 15 : 0;
    opt.hupe = !!($('cfwVcuHupe') && $('cfwVcuHupe').checked);
    opt.lichthupe = parseInt(($('cfwVcuLh') || {}).value, 10) || 0;
    opt.lichthupeRate = parseInt(($('cfwVcuLhRate') || {}).value, 10);
    opt.akkuFrei = !!($('cfwVcuAkkuFrei') && $('cfwVcuAkkuFrei').checked);
    opt.socVoll = !!($('cfwVcuSocVoll') && $('cfwVcuSocVoll').checked);
    if (isNaN(opt.lichthupeRate)) opt.lichthupeRate = 7;
    var sp = (($('spoof-version') || {}).value || '').trim();
    if (sp) opt.spoof = sp;
    }
    if (vcuModel === 'g3' && $('cfwVcuSplitOn') && $('cfwVcuSplitOn').checked) {
      opt.split = {
        power: [cfwNum('cfwVcuSplitPE', 10, 250), cfwNum('cfwVcuSplitPD', 10, 250), cfwNum('cfwVcuSplitPS', 10, 250)],
        amps: [cfwNum('cfwVcuSplitAE', 5, 127), cfwNum('cfwVcuSplitAD', 5, 127), cfwNum('cfwVcuSplitAS', 5, 127)],
      };
    }
    if (vcuModel === 'g3' && $('cfwVcuPfOn') && $('cfwVcuPfOn').checked) {
      var pfRaw = function (id) { var el = $(id); return el && el.value !== '' ? Number(el.value) : NaN; };
      opt.profile = {
        code: cfwPfCode.slice(),
        std: { eco: pfRaw('cfwVcuPfStdEco'), drive: pfRaw('cfwVcuPfStdDrive'), sport: pfRaw('cfwVcuPfStdSport') },
        panicDouble: !!($('cfwVcuPfPanic') && $('cfwVcuPfPanic').checked),
      };
    }
    if (vcuModel === 'g3') {
    var anf = ($('cfwVcuAnfahr') || {}).value;
    opt.anfahr = (anf === '' || anf == null) ? null : parseInt(anf, 10);
    }
    if (vcuModel === 'g3' && $('cfwVcuWbOn') && $('cfwVcuWbOn').checked) {
      var vSec = cfwNum('cfwVcuWbV', 0.1, 10);
      opt.werksBoost = {
        a: cfwNum('cfwVcuWbA', 46, 150), s: cfwNum('cfwVcuWbS', 1, 120),
        v: Math.round((vSec == null ? 2.5 : vSec) * 100),
        fahrt: !!($('cfwVcuWbFahrt') && $('cfwVcuWbFahrt').checked),
        taste: parseInt(($('cfwVcuWbTaste') || {}).value, 10) || 0,
      };
    } else if (vcuModel === 'g3') opt.werksBoost = null;
    cfwVcuBusy = true;
    txt(statusId, 'Basis wird geladen …');
    try {
      var bytes = libCache[entry.id];
      if (!bytes) {
        var res = await fetch(cat.localUrl(entry), { cache: 'force-cache' });
        if (!res.ok) throw new Error('Basis konnte nicht geladen werden (HTTP ' + res.status + ').');
        bytes = new Uint8Array(await res.arrayBuffer());
        libCache[entry.id] = bytes;
      }
      var pkg = await pkgApi.analyze(entry.zip.filename, bytes, vcuModel);
      if (!pkg || !pkg.ok) throw new Error('VCU-Basis nicht geprüft: ' + fpErrText(pkg && pkg.error));
      if (pkg.comp !== 'VCU' || pkg.model !== vcuModel) throw new Error('Die geladene Datei ist keine ' + (vcuModel === 'zt3' ? 'ZT3-Pro' : 'Max-G3') + '-VCU.');
      var mLabel = vcuModel === 'zt3' ? 'ZT3 Pro' : (vcuModel === 'f3' ? 'F3 Pro' : 'Max G3');
      txt(statusId, 'Image wird gebaut …');
      var r = vb.build(pkg.fw, opt);
      var sha = pkgApi.sha256Hex ? await pkgApi.sha256Hex(r.body) : null;
      var notes = [r.note];
      var flashPkg = {
        ok: true, name: 'cfw-' + vcuModel + '-VCU-' + pkg.version + '.bin', size: r.body.length, kind: 'bin', fw: r.body,
        comp: 'VCU', gen: pkg.gen, cipher: pkg.cipher, model: vcuModel, version: pkg.version,
        board: pkg.board, flags: pkg.flags || [], entry: pkg.entry, flashable: true,
        sha256: sha, sha: sha, fwSha: sha, fwSize: r.body.length, md5: null,
        checks: pkg.checks, patched: true, patchNotes: notes, cfw: true, cfwVcu: true,
      };
      var ana = {
        name: 'CFW VCU · ' + mLabel + ' ' + pkg.version, size: r.body.length, sha: sha, fwSize: r.body.length, fwSha: sha,
        model: vcuModel, part: 'VCU', type: 'VCU', version: pkg.version, cipher: pkg.cipher, gen: pkg.gen, kind: 'bin',
        board: pkg.board, flags: pkg.flags, flagLabel: 'VCU · CFW', flashable: true, md5: null, entryId: entry.id,
        tableHit: matchFwVersion(pkg.version, vcuModel), compatible: true, verified: false, patched: true, patchNotes: notes,
        checks: pkg.checks, at: Date.now(),
      };
      resetFlashRun();
      lastFlashPkg = flashPkg;
      lastFwAnalysis = ana;
      addFwFileRecord(ana);
      cfwVcuBuilt = { body: r.body, name: flashPkg.name, sha: sha, pkg: flashPkg, ana: ana };
      var saveBtn = $('btnCfwVcuSave');
      if (saveBtn) saveBtn.disabled = false;
      cfwVcuRenderReport(r);
      log('sys', 'CFW VCU gebaut: ' + r.note + ' (Basis VCU ' + pkg.version + ' · ' + r.body.length + ' Byte, nicht mit dem Katalog-Hash geprüft).');
      txt(statusId, 'Image gebaut und zurückgelesen (' + r.body.length + ' B' + (sha ? ' · SHA-256 ' + sha.slice(0, 16) + '…' : '') + ').');
      renderAll();
    } catch (e) {
      cfwVcuBuilt = null;
      var sb = $('btnCfwVcuSave');
      if (sb) sb.disabled = true;
      cfwVcuRenderReport(null);
      var msg = (e && e.message) ? e.message : String(e);
      txt(statusId, 'Kein Build: ' + msg);
      log('err', 'CFW VCU: ' + msg);
    } finally {
      cfwVcuBusy = false;
      renderAll();
      cfwRefreshBuilder();
    }
  }

  async function cfwVcuFlash() {
    if (!cfwVcuBuilt || !cfwVcuBuilt.pkg) { txt('cfwVcuStatus', 'Zuerst ein Image bauen.'); return; }
    if (fwFlash.active || bt.state.flashing) { txt('cfwVcuStatus', T('tune.busy')); return; }
    lastFlashPkg = cfwVcuBuilt.pkg;
    lastFwAnalysis = cfwVcuBuilt.ana;
    renderAll();
    var pre = flashPrereq(true);
    if (!pre.ok) { txt('cfwVcuStatus', pre.msg); return; }
    cfwVcuBusy = true;
    resetFlashRun();
    try {
      await startFlash({ direct: true });
      if (fwFlash.result) txt('cfwVcuStatus', fwFlash.result);
      else if (fwFlash.error) txt('cfwVcuStatus', fwFlash.error);
      else if (!fwFlash.active) txt('cfwVcuStatus', 'Flash abgebrochen.');
    } finally {
      cfwVcuBusy = false;
      renderAll();
    }
  }

  function cfwVcuSave() {
    if (!cfwVcuBuilt) return;
    try {
      var blob = new Blob([cfwVcuBuilt.body], { type: 'application/octet-stream' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = cfwVcuBuilt.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    } catch (e) { log('err', 'CFW VCU speichern: ' + (e && e.message ? e.message : e)); }
  }

  function cfwPageMirror() {
    var row = cfwVcuBusy ? ['cfwVcuFlashBar', 'cfwVcuFlashProgress', 'cfwVcuStatus'] : (cfwBusy ? ['cfwFlashBar', 'cfwFlashProgress', 'cfwStatus'] : null);
    if (!row || !$('cfwPageStatus')) return;
    var w = $(row[0]), p = $(row[1]), s = $(row[2]);
    if (w && p && $('cfwPageBar')) { $('cfwPageBar').hidden = w.hidden; $('cfwPageProgress').style.width = p.style.width; }
    if (s) txt('cfwPageStatus', s.textContent);
  }

  function cfwPageInit() {
    var pg = $('page-cfw');
    if (!pg || pg.dataset.cfwPageBound) return;
    pg.dataset.cfwPageBound = '1';
    if ($('btnCfwPageMcu')) $('btnCfwPageMcu').addEventListener('click', async function () {
      await cfwFlash();
      if ($('cfwPageBar')) $('cfwPageBar').hidden = false;
      if ($('cfwPageProgress')) $('cfwPageProgress').style.width = (fwFlash.result ? 100 : (fwFlash.pct || 0)) + '%';
      txt('cfwPageStatus', $('cfwStatus') ? $('cfwStatus').textContent : '–');
    });
    if ($('btnCfwPageVcu')) $('btnCfwPageVcu').addEventListener('click', async function () {
      await cfwVcuFlash();
      if ($('cfwPageBar')) $('cfwPageBar').hidden = false;
      if ($('cfwPageProgress')) $('cfwPageProgress').style.width = (fwFlash.result ? 100 : (fwFlash.pct || 0)) + '%';
      txt('cfwPageStatus', $('cfwVcuStatus') ? $('cfwVcuStatus').textContent : '–');
    });
  }

  /* Assistent wie in Hydra: Gefühl / Reichweite / Endtempo → Feldschwächung, Engage, Scale. */
  function cfwWizardValues(feel, rng, spd) {
    var engage = 28, cap = 115, scale = 2300, iq = 115;
    if (feel === 'chill') { engage = 32; cap = 60; scale = 1500; iq = 100; }
    if (feel === 'punch') { engage = 26; cap = 160; scale = 2600; iq = 150; }
    if (rng === 'yes') { if (feel === 'chill') { cap = 45; scale = 1300; } else if (feel === 'balanced') { cap = 100; scale = 2000; } else { cap = 150; scale = 2400; } }
    if (spd === 'yes') { scale = Math.min(4000, Math.round(scale * 1.3)); cap = Math.min(170, cap + 25); iq = Math.min(180, iq + 45); }
    return { engage: engage, cap: cap, scale: scale, iq: iq };
  }
  function cfwWizardShow() {
    var out = $('cfwWizOut');
    if (!out) return;
    var feel = ($('cfwWizFeel') || {}).value, rng = ($('cfwWizRange') || {}).value, spd = ($('cfwWizSpeed') || {}).value;
    var w = cfwWizardValues(feel, rng, spd);
    var fl = feel === 'chill' ? 'Sanft' : (feel === 'punch' ? 'Kräftig' : 'Ausgewogen');
    out.textContent = fl + (rng === 'yes' ? ', Reichweite zuerst' : '') + (spd === 'yes' ? ', mehr Endtempo' : '') + ': ' + w.cap + ' A · Engage ' + w.engage + ' · Scale ' + w.scale + ' · ' + (w.iq * 48) + ' W.';
  }

  function cfwInitUi() {
    var pg = $('page-builder');
    if (!pg || !$('cfwModel')) return;
    var vf = window.X3VcuFw, vbuild = window.X3VcuBuild, mf = window.X3McuFw;
    var lhSel = $('cfwVcuLh'), lrSel = $('cfwVcuLhRate'), wtSel = $('cfwVcuWbTaste');
    if (vf && lhSel && !lhSel.options.length) Object.keys(vf.lichthupeKeys).forEach(function (k) { var o = document.createElement('option'); o.value = k; o.textContent = vf.lichthupeKeys[k]; lhSel.appendChild(o); });
    if (vf && lrSel && !lrSel.options.length) [7, 6, 8, 9, 0].forEach(function (k) { if (vf.lichthupeRates[k] === undefined) return; var o = document.createElement('option'); o.value = k; o.textContent = vf.lichthupeRates[k] + (k === 7 ? ' (Werk)' : ''); lrSel.appendChild(o); });
    if (vbuild && wtSel && !wtSel.options.length) vbuild.werksBoostTasten.forEach(function (n, i) { var o = document.createElement('option'); o.value = i; o.textContent = n; wtSel.appendChild(o); });
    if (vf && lhSel && !lhSel.querySelector('option[value="0"]')) { var lh0 = document.createElement('option'); lh0.value = '0'; lh0.textContent = vf.lichthupeKeys[0] || 'Aus'; lhSel.insertBefore(lh0, lhSel.firstChild); }
    if (lrSel && !lrSel.value) lrSel.value = '7';
    if (lhSel && !lhSel.value) lhSel.value = '0';
    var ssel = $('cfwSchaerfe'), wsel = $('cfwWeg');
    if (mf && ssel && !ssel.options.length) {
      mf.gasNames.schaerfe.forEach(function (n, i) { var o = document.createElement('option'); o.value = i; o.textContent = ((i === 1 && n !== 'Werk') ? n + ' (Werk)' : n); ssel.appendChild(o); });
      ssel.value = '1';
    }
    if (mf && wsel && !wsel.options.length) {
      mf.gasNames.weg.forEach(function (n, i) { var o = document.createElement('option'); o.value = i; o.textContent = n; wsel.appendChild(o); });
      wsel.value = '0';
    }

    if (!pg.dataset.bwBound) {
      pg.dataset.bwBound = '1';
      /* Hardware-Auswahlrad */
      Array.prototype.forEach.call(pg.querySelectorAll('#builder-targets [data-builder-target]'), function (b) {
        b.addEventListener('click', function () { cfwSetTarget(b.getAttribute('data-builder-target')); });
        b.addEventListener('keydown', function (ev) {
          if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft' && ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
          ev.preventDefault();
          var all = Array.prototype.slice.call(pg.querySelectorAll('#builder-targets [data-builder-target]'));
          var i = all.indexOf(b), n = (i + ((ev.key === 'ArrowRight' || ev.key === 'ArrowDown') ? 1 : all.length - 1)) % all.length;
          cfwSetTarget(all[n].getAttribute('data-builder-target'));
          all[n].focus();
        });
      });
      $('cfwModel').addEventListener('change', cfwModelChanged);
      if ($('cfwVcuBase')) $('cfwVcuBase').addEventListener('change', function () {
        cfwVcuBuilt = null; if ($('btnCfwVcuSave')) $('btnCfwVcuSave').disabled = true;
        cfwVcuRenderReport(null); txt('cfwVcuStatus', '–'); cfwRefreshBuilder();
      });
      if ($('cfwBase')) $('cfwBase').addEventListener('change', function () {
        cfwBuilt = null; if ($('btnCfwSave')) $('btnCfwSave').disabled = true;
        cfwRenderReport(null); txt('cfwStatus', '–'); cfwLoadBaseTire(); cfwRefreshBuilder();
      });
      if ($('bwConnect')) $('bwConnect').addEventListener('click', function () {
        var c = $('hConnect') || $('btnConnect') || document.querySelector('[data-page="bluetooth"]');
        if (c) c.click();
      });
      /* Segmente */
      cfwSegs.forEach(function (x) {
        var grp = $(x[0]), sel = $(x[1]);
        if (!grp || !sel) return;
        Array.prototype.forEach.call(grp.querySelectorAll('button[' + x[2] + ']'), function (b) {
          b.addEventListener('click', function () {
            if (b.disabled) return;
            sel.value = b.getAttribute(x[2]);
            cfwSegAll();
            cfwRefreshBuilder();
          });
        });
      });
      /* Eigene Presets (wie Hydra): MCU-Werte merken und laden. */
      function cfwPresetStore() { try { return JSON.parse(localStorage.getItem('x3_mcu_presets') || '{}') || {}; } catch (e) { return {}; } }
      function cfwPresetFill() {
        var sel = $('cfwMcuPresetList');
        if (!sel) return;
        var cur = sel.value, st = cfwPresetStore(), names = Object.keys(st).sort();
        sel.innerHTML = '';
        var o0 = document.createElement('option');
        o0.value = ''; o0.textContent = names.length ? '– Preset wählen –' : '– keine –'; sel.appendChild(o0);
        names.forEach(function (n) { var o = document.createElement('option'); o.value = n; o.textContent = n; sel.appendChild(o); });
        if (cur && st[cur]) sel.value = cur;
      }
      function cfwPresetValues() {
        return {
          cap: ($('cfwCap') || {}).value, engage: ($('cfwEngage') || {}).value, scale: ($('cfwScale') || {}).value,
          tireOn: !!($('cfwTireOn') && $('cfwTireOn').checked), tire: ($('cfwTire') || {}).value,
          gasDirekt: !!($('cfwGasDirekt') && $('cfwGasDirekt').checked),
          schaerfe: ($('cfwSchaerfe') || {}).value, weg: ($('cfwWeg') || {}).value,
          watt: ($('cfwIq') || {}).value, isense: ($('cfwIsense') || {}).value,
          hitze: !!($('cfwHitze') && $('cfwHitze').checked), spannung: !!($('cfwSpannung') && $('cfwSpannung').checked),
          motorbremse: !!($('cfwMotorbremse') && $('cfwMotorbremse').checked)
        };
      }
      function cfwPresetApply(v) {
        if (!v) return;
        if ($('cfwCap') && v.cap != null) $('cfwCap').value = v.cap;
        if ($('cfwEngage') && v.engage != null) $('cfwEngage').value = v.engage;
        if ($('cfwScale') && v.scale != null) $('cfwScale').value = v.scale;
        if ($('cfwTire') && v.tire != null) $('cfwTire').value = v.tire;
        if ($('cfwTireOn')) $('cfwTireOn').checked = !!v.tireOn;
        if ($('cfwGasDirekt')) $('cfwGasDirekt').checked = !!v.gasDirekt;
        if ($('cfwSchaerfe') && v.schaerfe != null) $('cfwSchaerfe').value = v.schaerfe;
        if ($('cfwWeg') && v.weg != null) $('cfwWeg').value = v.weg;
        if ($('cfwIq') && v.watt != null) $('cfwIq').value = v.watt;
        if ($('cfwIsense')) $('cfwIsense').value = v.isense == null ? '' : v.isense;
        if ($('cfwHitze')) $('cfwHitze').checked = !!v.hitze;
        if ($('cfwSpannung')) $('cfwSpannung').checked = !!v.spannung;
        if ($('cfwMotorbremse')) $('cfwMotorbremse').checked = !!v.motorbremse;
        cfwSyncOutputs();
        cfwRefreshBuilder();
        cfwClearBuilt();
      }
      if ($('cfwMcuPresetList')) $('cfwMcuPresetList').addEventListener('change', function () {
        if (this.value && $('cfwMcuPresetName')) $('cfwMcuPresetName').value = this.value;
      });
      if ($('cfwMcuPresetLoad')) $('cfwMcuPresetLoad').addEventListener('click', function () {
        var sel = $('cfwMcuPresetList'), st = cfwPresetStore();
        var n = sel ? sel.value : '';
        if (!n || !st[n]) { txt('boost-strength-hint', 'Kein Preset gewählt.'); return; }
        cfwPresetApply(st[n]);
        txt('boost-strength-hint', 'Preset „' + n + '“ geladen.');
      });
      if ($('cfwMcuPresetSave')) $('cfwMcuPresetSave').addEventListener('click', function () {
        var st = cfwPresetStore();
        var nameEl = $('cfwMcuPresetName'), sel = $('cfwMcuPresetList');
        var n = ((nameEl && nameEl.value) || '').trim() || (sel && sel.value) || ('Preset ' + (Object.keys(st).length + 1));
        n = n.slice(0, 24);
        st[n] = cfwPresetValues();
        try { localStorage.setItem('x3_mcu_presets', JSON.stringify(st)); } catch (e) {}
        cfwPresetFill();
        if (sel) sel.value = n;
        if (nameEl) nameEl.value = n;
        txt('boost-strength-hint', 'Preset „' + n + '“ gespeichert.');
      });
      if ($('cfwMcuPresetDel')) $('cfwMcuPresetDel').addEventListener('click', function () {
        var sel = $('cfwMcuPresetList'), st = cfwPresetStore();
        var n = sel ? sel.value : '';
        if (!n || !st[n]) { txt('boost-strength-hint', 'Kein Preset gewählt.'); return; }
        delete st[n];
        try { localStorage.setItem('x3_mcu_presets', JSON.stringify(st)); } catch (e) {}
        cfwPresetFill();
        if ($('cfwMcuPresetName')) $('cfwMcuPresetName').value = '';
        txt('boost-strength-hint', 'Preset „' + n + '“ gelöscht.');
      });
      cfwPresetFill();
      /* Boost-Stärke (wie Hydra): 0–60 % → cap 70 A, iq 115 A, isense 4091 als Werk-Anker. */
      var bl = $('cfwBoostLevel');
      if (bl) {
        var blSync = function () {
          var o = $('cfwBoostLevelOut');
          if (o) o.textContent = bl.value;
          if (bl.type === 'range') bl.style.setProperty('--p', Math.round((+bl.value / 60) * 100) + '%');
          try {
            var bp = JSON.parse(localStorage.getItem('x3_boost_prefs') || '{}') || {};
            bp.lvl = +bl.value;
            localStorage.setItem('x3_boost_prefs', JSON.stringify(bp));
          } catch (e) {}
        };
        try {
          var bp0 = JSON.parse(localStorage.getItem('x3_boost_prefs') || '{}') || {};
          if (bp0.lvl != null && +bp0.lvl >= 0 && +bp0.lvl <= 60) bl.value = String(bp0.lvl);
        } catch (e) {}
        bl.addEventListener('input', blSync);
        blSync();
      }
      if ($('btnBoostStrength')) $('btnBoostStrength').addEventListener('click', async function () {
        var lvlEl = $('cfwBoostLevel');
        var pct = Math.max(0, Math.min(60, +(lvlEl && lvlEl.value) || 0));
        var f = 1 + pct / 100;
        var capA = Math.round(Math.min(255, 70 * f));
        var iqA = Math.round(Math.min(180, 115 * f));
        var isenseA = Math.round(Math.max(1550, 4091 / f));
        if ($('cfwCap')) $('cfwCap').value = Math.min(200, capA);
        if ($('cfwEngage')) $('cfwEngage').value = 30;
        if ($('cfwScale')) $('cfwScale').value = 1638;
        if ($('cfwIq')) $('cfwIq').value = iqA * 48;
        if ($('cfwIsense')) $('cfwIsense').value = isenseA;
        if ($('cfwHitze')) $('cfwHitze').checked = true;
        if ($('cfwSpannung')) $('cfwSpannung').checked = true;
        cfwSyncOutputs();
        cfwRefreshBuilder();
        cfwClearBuilt();
        txt('boost-strength-hint', 'Baue MCU mit +' + pct + ' % …');
        await cfwBuild();
        if (!cfwBuilt) { txt('boost-strength-hint', 'MCU nicht gebaut – siehe Status.'); return; }
        txt('boost-strength-hint', 'MCU gebaut (+' + pct + ' %): Feldschwächung ' + capA + ' A · Strom ' + iqA + ' A · iSense ' + isenseA + ' übernommen. Flashe MCU …');
        await cfwFlash();
        txt('boost-strength-hint', bt.state.connected ? ('MCU geflasht (+' + pct + ' %).') : 'MCU-Image gebaut. Nicht verbunden – verbinden und „MCU flashen“ drücken.');
      });
      /* Regler */
      cfwOutList.forEach(function (p) {
        var i = $(p[0]);
        if (!i) return;
        i.addEventListener('input', function () {
          if (p[0] === 'cfwVcuEco' || p[0] === 'cfwVcuDrive' || p[0] === 'cfwVcuSport') {
            var t = $({ cfwVcuEco: 'pf-tun-eco', cfwVcuDrive: 'pf-tun-drive', cfwVcuSport: 'pf-tun-sport' }[p[0]]);
            if (t) t.value = i.value;
          }
          cfwSyncOutputs();
        });
        i.addEventListener('change', cfwSyncOutputs);
      });
      ['pf-tun-eco', 'pf-tun-drive', 'pf-tun-sport'].forEach(function (id, idx) {
        var el = $(id); if (!el) return;
        el.addEventListener('input', function () {
          if (el.value === '') return;
          var src = $(['cfwVcuEco', 'cfwVcuDrive', 'cfwVcuSport'][idx]);
          if (!src) return;
          var v = Number(el.value);
          if (!isFinite(v)) return;
          src.value = Math.max(+src.min, Math.min(+src.max, v));
          cfwSyncOutputs();
        });
      });
      /* Schalter */
      ['cfwVcuSplitOn', 'cfwVcuPfOn', 'cfwTireOn', 'cfwVcuWbOn', 'cfwVcuRl'].forEach(function (id) {
        var el = $(id);
        if (el) el.addEventListener('change', function () { cfwRefreshBuilder(); });
      });
      /* Assistent */
      ['cfwWizFeel', 'cfwWizRange', 'cfwWizSpeed'].forEach(function (id) { var el = $(id); if (el) el.addEventListener('change', cfwWizardShow); });
      if ($('btnCfwWizard')) $('btnCfwWizard').addEventListener('click', function () {
        var w = cfwWizardValues(($('cfwWizFeel') || {}).value, ($('cfwWizRange') || {}).value, ($('cfwWizSpeed') || {}).value);
        if ($('cfwCap')) $('cfwCap').value = w.cap;
        if ($('cfwEngage')) $('cfwEngage').value = w.engage;
        if ($('cfwScale')) $('cfwScale').value = w.scale;
        if ($('cfwIq')) $('cfwIq').value = w.iq * 48;
        cfwSyncOutputs();
        txt('cfwWizOut', 'Übernommen: ' + w.cap + ' A · Engage ' + w.engage + ' · Scale ' + w.scale + ' · ' + (w.iq * 48) + ' W.');
        txt('cfwStatus', 'Assistent übernommen: ' + w.cap + ' A · Engage ' + w.engage + ' · Scale ' + w.scale + '. Erst „Image bauen“, dann flashen.');
      });
      /* Tastencode-Profil */
      Array.prototype.forEach.call(pg.querySelectorAll('.cfw-pk'), function (b) {
        b.addEventListener('click', function () {
          if (cfwPfCode.length >= 10) return;
          cfwPfCode.push(parseInt(b.getAttribute('data-pf-key'), 10));
          cfwPfShow();
        });
      });
      if ($('cfwVcuPfUndo')) $('cfwVcuPfUndo').addEventListener('click', function () { cfwPfCode.pop(); cfwPfShow(); });
      if ($('cfwVcuPfClear')) $('cfwVcuPfClear').addEventListener('click', function () { cfwPfCode = []; cfwPfShow(); });
      if ($('cfwVcuPfCheck')) $('cfwVcuPfCheck').addEventListener('click', function () {
        var st = $('cfwVcuPfStatus');
        if (!st) return;
        if (!cfwPfCode.length) { st.textContent = 'Noch kein Tastencode. Ohne Code bleibt Standard aktiv.'; return; }
        var glyph = { 4: '↓', 5: '↑', 6: '←', 7: '→' };
        var ns = cfwPfCode.map(function (k) { return glyph[k] || k; }).join(' ');
        var tun = ['pf-tun-eco', 'pf-tun-drive', 'pf-tun-sport'].map(function (id) { return Number(($(id) || {}).value); });
        var std = ['cfwVcuPfStdEco', 'cfwVcuPfStdDrive', 'cfwVcuPfStdSport'].map(function (id) { return Number(($(id) || {}).value); });
        var okS = std.every(function (v) { return v >= 5 && v <= 255; });
        var okT = tun.every(function (v, i) { return v >= 5 && v <= (i === 2 ? 300 : 250); });
        st.textContent = 'Tastencode ' + ns + ' (' + cfwPfCode.length + ' Tasten) · Standard ' + std.join(' / ') + ' · Tuning ' + tun.join(' / ') + (okS && okT ? ' · gültig.' : ' · außerhalb des gültigen Bereichs.');
      });
      if ($('cfwVcuPfDownload')) $('cfwVcuPfDownload').addEventListener('click', async function () {
        await cfwVcuBuild();
        if (cfwVcuBuilt) cfwVcuSave();
      });
      if ($('cfwVcuPfFlash')) $('cfwVcuPfFlash').addEventListener('click', async function () {
        await cfwVcuBuild();
        if (cfwVcuBuilt) await cfwVcuFlash();
      });
      /* Gemeldete Firmware-Version */
      if ($('spoof-version')) $('spoof-version').addEventListener('input', function () {
        cfwVcuBuilt = null; if ($('btnCfwVcuSave')) $('btnCfwVcuSave').disabled = true;
        cfwVcuRenderReport(null); txt('cfwVcuStatus', '–');
      });
      if ($('version-reset')) $('version-reset').addEventListener('click', function () {
        if ($('spoof-version')) $('spoof-version').value = '';
        cfwVcuBuilt = null; if ($('btnCfwVcuSave')) $('btnCfwVcuSave').disabled = true;
        cfwVcuRenderReport(null); txt('cfwVcuStatus', '–');
      });
      /* Bauen / Flashen / Speichern */
      if ($('btnCfwVcuBuild')) $('btnCfwVcuBuild').addEventListener('click', cfwVcuBuild);
      if ($('btnCfwVcuFlash')) $('btnCfwVcuFlash').addEventListener('click', cfwVcuFlash);
      if ($('btnCfwVcuSave')) $('btnCfwVcuSave').addEventListener('click', cfwVcuSave);
      if ($('btnCfwBuild')) $('btnCfwBuild').addEventListener('click', cfwBuild);
      if ($('btnCfwFlash')) $('btnCfwFlash').addEventListener('click', cfwFlash);
      if ($('btnCfwSave')) $('btnCfwSave').addEventListener('click', cfwSave);
    }
    cfwWizardShow();
    cfwSyncModel();
    cfwFillBases();
    cfwVcuModelUi();
    cfwLoadBaseTire();
    cfwRefreshBuilder();
    cfwSegAll();
    cfwPfShow();
  }

  window.X3App = {
    onPage: function (name) {
      if (name === 'gps') { renderMap(); }
      if (name === 'bluetooth') checkEnv();
      if (name === 'diag') renderDiag();
      if (name === 'builder') cfwInitUi();
      if (name === 'cfw') cfwPageInit();
    },
    render: renderAll,
    T: T,
    analyzeFirmware: async function (name, bytes) {
      lastFwAnalysis = await analyzeFirmware(name, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
      if (lastFwAnalysis && !lastFwAnalysis.err) addFwFileRecord(lastFwAnalysis);
      renderFwAnalysis();
      renderFwFiles();
      return lastFwAnalysis;
    },
    buildReport: makeReport,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
