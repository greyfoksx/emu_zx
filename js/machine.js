/*
 * ZXSpin Lite — ZX Spectrum 48K / 128K (+2)
 * ULA + память и банки (0x7FFD) + клавиатура + Kempston + бипер + AY-3-8912
 */
(function (global) {
  'use strict';

  var FRAME_48 = 69888;      // 48K: 3.5 МГц / 50.08 Гц
  var FRAME_128 = 70908;     // 128K: на 1020 тактов больше
  var LINES = 312, T_PER_LINE = 224;

  var COL = [
    [0x00, 0x00, 0x00], [0x00, 0x00, 0xD7], [0xD7, 0x00, 0x00], [0xD7, 0x00, 0xD7],
    [0x00, 0xD7, 0x00], [0x00, 0xD7, 0xD7], [0xD7, 0xD7, 0x00], [0xD7, 0xD7, 0xD7],
    [0x00, 0x00, 0x00], [0x00, 0x00, 0xFF], [0xFF, 0x00, 0x00], [0xFF, 0x00, 0xFF],
    [0x00, 0xFF, 0x00], [0x00, 0xFF, 0xFF], [0xFF, 0xFF, 0x00], [0xFF, 0xFF, 0xFF]
  ];

  function buildPalette() {
    var p = new Uint32Array(32);
    for (var bright = 0; bright < 2; bright++) {
      for (var i = 0; i < 8; i++) {
        var c = COL[i + bright * 8];
        p[i + bright * 8] = 0xFF000000 | (c[2] << 16) | (c[1] << 8) | c[0];
      }
    }
    return p;
  }

  /* ================== AY-3-8912 ==================
     Шаг ворклета = 8 тактов CPU. При такой сетке тон переключается
     каждые TP шагов (f = clock/(16*TP), clock = 1.7734 МГц). */
  function AY() {
    this.reset();
  }
  AY.prototype.reset = function () {
    this.tone = [1, 1, 1];
    this.noise = 1;
    this.cnt = [0, 0, 0];
    this.cntN = 0;
    this.out = [0, 0, 0];
    this.outN = 1;
    this.mixer = 0x38;
    this.vol = [0, 0, 0];
    this.envPeriod = 1;
    this.envShape = 0;
    this.envCnt = 0;
    this.envStep = 0;
    this.envHold = false;
  };
  /* Период тона: 16*N тактов AY = 32*N тактов CPU. Шаг сетки — 8 тактов CPU,
     значит переключаться нужно каждые 2*N шагов, а полный период = 4*N шагов.
     Раньше множитель 2 потерялся, и AY звучал ровно на октаву выше. */
  AY.prototype.setTone = function (ch, v) { this.tone[ch] = (v ? v : 1) * 2; };
  AY.prototype.step = function () {
    for (var c = 0; c < 3; c++) {
      if (--this.cnt[c] <= 0) { this.cnt[c] = this.tone[c]; this.out[c] ^= 1; }
    }
    if (--this.cntN <= 0) {
      this.cntN = this.noise * 2;
      var bit = ((this.outN & 1) ^ ((this.outN >> 1) & 1)) & 1;
      this.outN = ((this.outN >> 1) | (bit << 16)) & 0x1FFFF;
    }
    if (!this.envHold && --this.envCnt <= 0) {
      this.envCnt = this.envPeriod * 32;
      this.envStep = (this.envStep + 1) & 31;
    }
  };
  AY.prototype.envLevel = function () {
    var shape = this.envShape, s = this.envStep & 15;
    var cont = (shape >> 3) & 1, att = (shape >> 2) & 1,
        alt = (shape >> 1) & 1, hold = shape & 1;
    var v;
    if (!alt) v = att ? (15 - s) : s;
    else v = ((s & 8) ? (s & 7) : (7 - s)) + ((att) ? 8 : 0);
    if (!cont && s >= 15) { this.envHold = true; }
    if (hold && this.envHold) v = att ? 0 : 15;
    return (v < 0 ? 0 : v > 15 ? 15 : v);
  };
  AY.prototype.level = function (ch) {
    var v = this.vol[ch];
    if (v & 0x10) v = this.envLevel();
    else v = v & 15;
    var toneDis = (this.mixer >> ch) & 1;
    var noiseDis = (this.mixer >> (3 + ch)) & 1;
    var t = toneDis ? 1 : this.out[ch];
    var n = noiseDis ? 1 : (this.outN & 1);
    return (t && n) ? v : 0;
  };
  AY.prototype.mix = function () {
    return (this.level(0) + this.level(1) + this.level(2)) / 45;
  };

  /* ================== Машина ================== */
  function Spectrum() {
    this.ram = new Uint8Array(8 * 0x4000);          // 8 банков по 16 КБ
    this.mem = new Uint8Array(0x10000);             // окно, в которое смотрит Z80
    this.roms = [new Uint8Array(0x4000), new Uint8Array(0x4000)];  // ROM0 = 128K редактор, ROM1 = 48 BASIC
    this.plug48 = new Uint8Array(0x4000);           // отдельное ПЗУ 48K
    this.romLoaded = false;
    this.model = 128;
    this.frameTstates = FRAME_128;

    this.p7ffd = 0;
    this.pagingLocked = false;
    this.romCur = 1;
    this.ramBank = 0;
    this.screenBank = 5;

    this.border = 7;
    this.borderLine = new Uint8Array(LINES).fill(7);
    this.line = 0;
    this.ear = 1;
    this.beeper = 0;
    this.mic = 0;
    this.transitions = [];
    this.keys = new Uint8Array(8);
    this.kempston = 0;
    this.flashPhase = 0;
    this.frameCount = 0;
    this.screen = new Uint32Array(352 * 288);
    this.palette = buildPalette();
    this.paused = false;
    this.onFrame = null;
    this.lastOut = 0xFF;

    this.ay = new AY();
    this.ayRegs = new Uint8Array(16);
    this.aySelected = 0;
    this.ayAcc = 0;

    this.buildWindows();
  }

  /* Чтение/запись сквозь окно: запись обязана попадать в сам банк ОЗУ,
     иначе экран (его рисуем прямо из банка 5) не обновляется. */
  Spectrum.prototype.memRead = function (a) {
    a &= 0xFFFF;
    if (a >= 0x4000) {
      var off = a - 0x4000;
      if (a < 0x8000) return this.ram[(5 * 0x4000) + off];
      if (a < 0xC000) return this.ram[(2 * 0x4000) + (off - 0x4000)];
      var bank = (this.model === 48) ? 0 : this.ramBank;
      return this.ram[bank * 0x4000 + (off - 0x8000)];
    }
    return this.mem[a];
  };
  Spectrum.prototype.memWrite = function (a, v) {
    a &= 0xFFFF; v &= 0xFF;
    if (a < 0x4000) return;                       // ПЗУ только для чтения
    var off = a - 0x4000;
    if (a < 0x8000) { this.ram[(5 * 0x4000) + off] = v; }
    else if (a < 0xC000) { this.ram[(2 * 0x4000) + (off - 0x4000)] = v; }
    else {
      var bank = (this.model === 48) ? 0 : this.ramBank;
      this.ram[bank * 0x4000 + (off - 0x8000)] = v;
    }
    this.mem[a] = v;
  };

  /* --- сборка окна памяти --- */
  Spectrum.prototype.buildWindows = function () {
    var m = this.mem;
    var romSrc = (this.model === 48) ? this.plug48 : this.roms[this.romCur & 1];
    m.set(romSrc, 0x0000);
    m.set(this.ram.subarray(5 * 0x4000, 6 * 0x4000), 0x4000);   // банк 5 хранит экран
    m.set(this.ram.subarray(2 * 0x4000, 3 * 0x4000), 0x8000);   // банк 2
    var bank = (this.model === 48) ? 0 : this.ramBank;
    m.set(this.ram.subarray(bank * 0x4000, (bank + 1) * 0x4000), 0xC000);
  };

  Spectrum.prototype.reset = function () {
    var seed = 0x2A3B, i;
    for (i = 0; i < this.ram.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF;
      this.ram[i] = (seed >> 16) & 0xFF;
    }
    this.border = 7;
    this.borderLine.fill(7);
    this.keys.fill(0);
    this.flashPhase = 0;
    this.transitions.length = 0;
    this.beeper = 0;
    this.mic = 0;
    this.frameCount = 0;
    this.line = 0;
    this.p7ffd = 0;
    this.pagingLocked = false;
    this.romCur = 0;   // после сброса активен ROM0 (128-й редактор)
    this.ramBank = 0;
    this.screenBank = 5;
    this.ayRegs.fill(0);
    this.ay.reset();
    this.ayAcc = 0;
    this.buildWindows();
  };

  Spectrum.prototype.setModel = function (m) {
    this.model = (m === 48) ? 48 : 128;
    this.frameTstates = (this.model === 48) ? FRAME_48 : FRAME_128;
    this.reset();
  };

  /* Загрузить оба ПЗУ разом: 48K (16 КБ) и 128K (32 КБ) */
  Spectrum.prototype.setROMs = function (r48, r128) {
    if (r48 && r48.length >= 0x4000) {
      this.plug48.set(r48.subarray(0, 0x4000));
      this.roms[1].set(r48.subarray(0, 0x4000));
      this.romLoaded = true;
    }
    if (r128 && r128.length >= 0x8000) {
      this.roms[0].set(r128.subarray(0, 0x4000));
      this.roms[1].set(r128.subarray(0x4000, 0x8000));
      this.romLoaded = true;
    }
    this.buildWindows();
  };

  /* 16 КБ → ПЗУ 48K; 32 КБ → ROM0+ROM1 (128K) */
  Spectrum.prototype.loadROM = function (buf) {
    var d = new Uint8Array(buf);
    if (d.length >= 0x8000) {
      this.roms[0].set(d.subarray(0, 0x4000));
      this.roms[1].set(d.subarray(0x4000, 0x8000));
      this.romLoaded = true;
    } else if (d.length >= 0x4000) {
      this.plug48.set(d.subarray(0, 0x4000));
      this.roms[1].set(d.subarray(0, 0x4000));
      this.romLoaded = true;
    }
    this.buildWindows();
  };

  /* Z80 передаёт адрес порта как (A<<8)|n — как на железе */
  Spectrum.prototype.portIn = function (port) {
    var lo = port & 0xFF;
    var hi = (port >> 8) & 0xFF;
    /* Kempston декодируется по старшим битам A7..A5 = 0 (порт 0x1F):
       проверять только младший байт нельзя — его у 0x1F нет вовсе. */
    if ((hi & 0xE0) === 0x00) {
      return this.kempston & 0x1F;
    }
    var res = 0xFF;
    if ((lo & 1) === 0) {
      for (var r = 0; r < 8; r++) {
        if (!(hi & (1 << r))) res &= (~this.keys[r]) & 0xFF;
      }
      res |= 0xA0;
      if (this.ear) res |= 0x40; else res &= ~0x40;
    }
    return res & 0xFF;
  };

  Spectrum.prototype.portOut = function (port, val) {
    if ((port & 1) === 0) {
      var t = (this.cpu ? this.cpu.tstates : 0) | 0;

      /* AY: 0xFFFD — выбор регистра, 0xBFFD — данные */
      if (this.model !== 48 && (port & 0x8000) === 0) {
        if ((port & 0x4000) === 0) this.aySelected = val & 15;
        else this.ayWrite(this.aySelected, val & 0xFF);
      }

      var b = val & 7;
      if (b !== this.border) {
        this.border = b;
        var ln = Math.min(LINES - 1, t / T_PER_LINE | 0);
        for (var i = ln; i < LINES; i++) this.borderLine[i] = b;
      }
      var nb = (val & 0x10) ? 1 : 0;
      if (nb !== this.beeper) {
        this.beeper = nb;
        this.transitions.push(t, nb);
      }
      var micBit = (val & 0x08) ? 1 : 0;
      if (micBit !== this.mic) {
        this.mic = micBit;
        this.transitions.push(t, micBit ? 3 : 2);
      }
      if (this.transitions.length > 12000) this.transitions.splice(0, 4000);
      this.lastOut = val;
    }

    /* переключение банков 128K — порт 0x7FFD (декод: A15=0, A1=0) */
    if (this.model !== 48 && (port & 0x8002) === 0) {
      if (!this.pagingLocked) {
        this.p7ffd = val & 0xFF;
        this.ramBank = val & 7;
        this.screenBank = (val & 0x08) ? 7 : 5;
        this.romCur = (val & 0x10) ? 1 : 0;
        this.pagingLocked = !!(val & 0x20);
        this.buildWindows();
      }
    }

    /* переключение 48/128 — порт 0x7FFD бит 4 = 0 → ROM0, но реальный
       «48K-режим» на 128K задаётся загрузкой 48 BASIC; отдельного порта нет */
  };

  Spectrum.prototype.ayWrite = function (reg, val) {
    if (reg > 15) return;
    this.ayRegs[reg] = val;
    var a = this.ay;
    a.setTone(0, this.ayRegs[0] | (this.ayRegs[1] << 8));
    a.setTone(1, this.ayRegs[2] | (this.ayRegs[3] << 8));
    a.setTone(2, this.ayRegs[4] | (this.ayRegs[5] << 8));
    a.noise = (this.ayRegs[6] & 31) || 1;
    a.mixer = this.ayRegs[7];
    a.vol[0] = this.ayRegs[8];
    a.vol[1] = this.ayRegs[9];
    a.vol[2] = this.ayRegs[10];
    a.envPeriod = ((this.ayRegs[11] | (this.ayRegs[12] << 8)) || 1);
    a.envShape = this.ayRegs[13] & 15;
  };

  Spectrum.prototype.setKey = function (row, bit, down) {
    if (down) this.keys[row] |= (1 << bit);
    else this.keys[row] &= ~(1 << bit) & 0xFF;
  };
  Spectrum.prototype.releaseAll = function () { this.keys.fill(0); };

  /* ---- кадр ---- */
  Spectrum.prototype.runFrame = function (cpu) {
    this.cpu = cpu;
    var target = this.frameTstates;
    this.borderLine.fill(this.border);
    this.line = 0;
    var last = 0, is128 = (this.model !== 48), ay = this.ay;
    /* сэмплы AY за этот кадр: значения через каждые 8 тактов CPU */
    if (is128) {
      if (!this.aySamples || this.aySamples.length < (target / 8 + 4) * 2) {
        this.aySamples = new Float32Array(target / 8 + 16);
      }
      this.ayStepTstates = 8;
      this.ayStartT = 0;
      this.ayCount = 0;
    }
    while (cpu.tstates < target) {
      cpu.step();
      if (is128) {
        var now = cpu.tstates | 0;
        this.ayAcc += now - last;
        last = now;
        while (this.ayAcc >= 8) {
          ay.step(); this.ayAcc -= 8;
          this.aySamples[this.ayCount++] = ay.mix();
        }
      }
      var ln = (cpu.tstates / T_PER_LINE) | 0;
      if (ln >= LINES) ln = LINES - 1;
      this.line = ln;
    }
    if (is128) {
      this.ayAcc += (target - last);
      while (this.ayAcc >= 8) {
        ay.step(); this.ayAcc -= 8;
        this.aySamples[this.ayCount++] = ay.mix();
      }
      /* длину менять нельзя (Float32Array) — храним счётчик отдельно */
    }
    cpu.tstates -= target;
    cpu.intRequest = true;
    this.frameCount++;
    if ((this.frameCount & 15) === 0) this.flashPhase ^= 1;
  };

  /* ---- отрисовка (экран берём прямо из банка 5 или 7) ---- */
  Spectrum.prototype.render = function () {
    var pal = this.palette, out = this.screen;
    var W = 352, H = 288, BX = 48, BY = 48;
    var bank = (this.model === 48) ? 5 : this.screenBank;
    var scr = this.ram.subarray(bank * 0x4000, (bank + 1) * 0x4000);
    for (var y = 0; y < H; y++) {
      var bcol = pal[this.borderLine[(y * LINES / H) | 0] & 7];
      var rowOff = y * W;
      var yin = y - BY;
      if (yin >= 0 && yin < 192) {
        var addr = ((yin & 0xC0) << 5) | ((yin & 7) << 8) | ((yin & 0x38) << 2);
        var attrAddr = 0x1800 + (((yin >> 3) << 5));
        var x;
        for (x = 0; x < BX; x++) out[rowOff + x] = bcol;
        for (var cx = 0; cx < 32; cx++) {
          var attr = scr[attrAddr + cx];
          var bright = (attr & 0x40) ? 8 : 0;
          var ink = pal[(attr & 7) + bright];
          var paper = pal[((attr >> 3) & 7) + bright];
          if ((attr & 0x80) && this.flashPhase) { var tmp = ink; ink = paper; paper = tmp; }
          var bits = scr[addr + cx];
          var d = rowOff + BX + cx * 8;
          out[d]     = (bits & 0x80) ? ink : paper;
          out[d + 1] = (bits & 0x40) ? ink : paper;
          out[d + 2] = (bits & 0x20) ? ink : paper;
          out[d + 3] = (bits & 0x10) ? ink : paper;
          out[d + 4] = (bits & 0x08) ? ink : paper;
          out[d + 5] = (bits & 0x04) ? ink : paper;
          out[d + 6] = (bits & 0x02) ? ink : paper;
          out[d + 7] = (bits & 0x01) ? ink : paper;
        }
        for (x = BX + 256; x < W; x++) out[rowOff + x] = bcol;
      } else {
        for (var x3 = 0; x3 < W; x3++) out[rowOff + x3] = bcol;
      }
    }
    return this.screen;
  };

  /* ================= снимки ================= */
  function unpackF(f, dst) {
    dst.S = (f >> 7) & 1; dst.Z = (f >> 6) & 1;
    dst.Y = (f >> 5) & 1; dst.H = (f >> 4) & 1;
    dst.X = (f >> 3) & 1; dst.P = (f >> 2) & 1;
    dst.N = (f >> 1) & 1; dst.C = f & 1;
  }

  Spectrum.prototype.loadSNA = function (buf, cpu) {
    var d = new Uint8Array(buf);
    if (d.length === 49179) return this.loadSNA48(d, cpu);
    if (d.length === 131103) return this.loadSNA128(d, cpu);
    return false;
  };

  Spectrum.prototype.readHeader = function (d, cpu) {
    var st = cpu.getState(), p = 0;
    st.i = d[p++];
    st.l_prime = d[p++]; st.h_prime = d[p++];
    st.e_prime = d[p++]; st.d_prime = d[p++];
    st.c_prime = d[p++]; st.b_prime = d[p++];
    var fPrime = d[p++];
    st.a_prime = d[p++];
    st.l = d[p++]; st.h = d[p++];
    st.e = d[p++]; st.d = d[p++];
    st.c = d[p++]; st.b = d[p++];
    st.iy = d[p++] | (d[p++] << 8);
    st.ix = d[p++] | (d[p++] << 8);
    var iff2 = (d[p++] & 4) ? 1 : 0;
    st.iff1 = iff2; st.iff2 = iff2;
    st.r = d[p++];
    var fMain = d[p++];
    st.a = d[p++];
    st.sp = d[p++] | (d[p++] << 8);
    st.imode = d[p++] & 3;
    this.border = d[p++] & 7;
    unpackF(fMain, st.flags);
    unpackF(fPrime, st.flags_prime);
    return { st: st, p: p };
  };

  Spectrum.prototype.loadSNA48 = function (d, cpu) {
    var h = this.readHeader(d, cpu), st = h.st;
    if (this.model !== 48) this.setModel(48);
    this.ram.set(d.subarray(h.p, h.p + 0x4000), 5 * 0x4000);              // 0x4000
    this.ram.set(d.subarray(h.p + 0x4000, h.p + 0x8000), 2 * 0x4000);     // 0x8000
    this.ram.set(d.subarray(h.p + 0x8000, h.p + 0xC000), 0);              // 0xC000
    this.p7ffd = 0; this.pagingLocked = false; this.ramBank = 0;
    this.romCur = 0; this.screenBank = 5;
    this.buildWindows();
    var sp = st.sp;
    st.pc = this.mem[sp] | (this.mem[(sp + 1) & 0xFFFF] << 8);
    st.sp = (sp + 2) & 0xFFFF;
    cpu.setState(st);
    this.borderLine.fill(this.border);
    return true;
  };

  Spectrum.prototype.loadSNA128 = function (d, cpu) {
    var h = this.readHeader(d, cpu), st = h.st, p = h.p;
    if (this.model !== 128) this.setModel(128);
    /* после setModel — снова разложить заголовок, т.к. reset сбросил cpu-состояние */
    h = this.readHeader(d, cpu); st = h.st; p = h.p;

    var bankAtC000 = 0;
    /* 128K .sna: 48K ОЗУ (банк5, банк2, банк в окне 0xC000), затем PC, 0x7FFD, AY, банки */
    this.ram.set(d.subarray(p, p + 0x4000), 5 * 0x4000);
    this.ram.set(d.subarray(p + 0x4000, p + 0x8000), 2 * 0x4000);
    var pcOff = p + 0xC000;
    var pc = d[pcOff] | (d[pcOff + 1] << 8);
    var q = pcOff + 2;
    if (q + 2 + 16 <= d.length) {
      this.p7ffd = d[q]; q += 1;
      this.aySelected = d[q]; q += 1;
      for (var i = 0; i < 16; i++) { this.ayRegs[i] = d[q + i]; this.ayWrite(i, this.ayRegs[i]); }
      q += 16;
      this.ramBank = this.p7ffd & 7;
      this.screenBank = (this.p7ffd & 0x08) ? 7 : 5;
      this.romCur = (this.p7ffd & 0x10) ? 1 : 0;
      this.pagingLocked = !!(this.p7ffd & 0x20);
      bankAtC000 = this.ramBank;
      /* третий блок 16К лежит в банке, активном в окне 0xC000 */
      this.ram.set(d.subarray(p + 0x8000, p + 0xC000), bankAtC000 * 0x4000);
      /* остальные банки — по порядку 0,1,3,4,6,7 (кроме 5, 2 и текущего) */
      var order = [0, 1, 3, 4, 6, 7];
      for (var k = 0; k < order.length; k++) {
        if (q + 0x4000 > d.length) break;
        if (order[k] === 5 || order[k] === 2 || order[k] === bankAtC000) { q += 0x4000; continue; }
        this.ram.set(d.subarray(q, q + 0x4000), order[k] * 0x4000);
        q += 0x4000;
      }
    }
    this.buildWindows();
    st.pc = pc;
    cpu.setState(st);
    this.borderLine.fill(this.border);
    return true;
  };

  /* ---- сохранение снимка 48K ---- */
  Spectrum.prototype.saveSNA = function (cpu) {
    var st = cpu.getState();
    var d = new Uint8Array(49179), p = 0;
    d[p++] = st.i & 0xFF;
    d[p++] = st.l_prime; d[p++] = st.h_prime;
    d[p++] = st.e_prime; d[p++] = st.d_prime;
    d[p++] = st.c_prime; d[p++] = st.b_prime;
    var fP = (st.flags_prime.S << 7) | (st.flags_prime.Z << 6) | (st.flags_prime.Y << 5) |
             (st.flags_prime.H << 4) | (st.flags_prime.X << 3) | (st.flags_prime.P << 2) |
             (st.flags_prime.N << 1) | st.flags_prime.C;
    d[p++] = fP & 0xFF;
    d[p++] = st.a_prime;
    d[p++] = st.l; d[p++] = st.h;
    d[p++] = st.e; d[p++] = st.d;
    d[p++] = st.c; d[p++] = st.b;
    d[p++] = st.iy & 0xFF; d[p++] = (st.iy >> 8) & 0xFF;
    d[p++] = st.ix & 0xFF; d[p++] = (st.ix >> 8) & 0xFF;
    d[p++] = st.iff1 ? 4 : 0;
    d[p++] = st.r & 0xFF;
    var f = (st.flags.S << 7) | (st.flags.Z << 6) | (st.flags.Y << 5) | (st.flags.H << 4) |
            (st.flags.X << 3) | (st.flags.P << 2) | (st.flags.N << 1) | st.flags.C;
    d[p++] = f & 0xFF;
    d[p++] = st.a;
    /* PC кладём в стек — при загрузке он снимается оттуда */
    var sp = (st.sp - 2) & 0xFFFF;
    this.mem[sp] = st.pc & 0xFF;
    this.mem[(sp + 1) & 0xFFFF] = (st.pc >> 8) & 0xFF;
    d[p++] = sp & 0xFF; d[p++] = (sp >> 8) & 0xFF;
    d[p++] = st.imode & 3;
    d[p++] = this.border & 7;
    /* ОЗУ: банк 5 → 0x4000, банк 2 → 0x8000, банк 0 → 0xC000 */
    d.set(this.ram.subarray(5 * 0x4000, 6 * 0x4000), p);
    d.set(this.ram.subarray(2 * 0x4000, 3 * 0x4000), p + 0x4000);
    d.set(this.ram.subarray(0, 0x4000), p + 0x8000);
    return d;
  };

  global.Spectrum = Spectrum;
  global.AY = AY;
})(typeof window !== 'undefined' ? window : globalThis);
