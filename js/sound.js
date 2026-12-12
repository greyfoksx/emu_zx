/*
 * ZXSpin Lite — звук (beeper + AY) через AudioWorklet с фолбэком на ScriptProcessor.
 *
 * Главное отличие от «наивной» схемы: эмулятор производит фиксированные
 * 882 сэмпла на кадр (50.08 Гц), а звуковая карта воспроизводит их в реальном
 * времени. Если машина работает на 60 кадрах в секунду, продюсер уходит вперёд,
 * очередь растёт, и звук «захлёбывается». Поэтому здесь кольцевой буфер на
 * 1 секунду: продюсер пишет, worklet читает со своей позиции, а раз в 250 мс
 * продюсер сверяет заполнение и либо притормаживает, либо дописывает тишину,
 * держа задержку около 150 мс.
 */
(function (global) {
  'use strict';

  var CAPACITY = 1 << 16;          // 65536 сэмплов ≈ 1.5 с при 44.1 кГц
  var TARGET_FILL = 0.130;         // целевая задержка ≈ 130 мс: запас для слабых машин
  var TRIM_EVERY = 200;            // мс между сверками

  function Beeper() {
    this.ctx = null;
    this.sb = null;                // SharedArrayBuffer (общая шина)
    this.ctl = null;               // Int32Array: [0]=read, [1]=write
    this.data = null;              // Float32Array сэмплов
    this.node = null;
    this.ready = false;
    this.muted = false;
    this.volume = 0.40;
    this.mode = null;              // 'worklet' | 'script'
    this.lastTrim = 0;
    this.sent = 0;
    this.sampleRate = 44100;
    this.nodeFill = 0;
  }

  var WORKLET_SRC = `
  class ZXBeeper extends AudioWorkletProcessor {
    constructor(opts) {
      super();
      const o = opts.processorOptions || {};
      /* Кольцо живёт ВНУТРИ процессора. Данные приходят сообщениями — так
         работает и без SharedArrayBuffer (обычная страница без COOP/COEP).
         Шаг обработки 128 сэмплов (~3 мс) вместо 2048 у ScriptProcessor:
         буфер не успевает опустеть, треска нет. */
      this.CAP = o.capacity;
      this.MASK = o.capacity - 1;
      this.buf = new Float32Array(o.capacity);
      this.rd = 0;
      this.wr = 0;
      this.level = 0;
      this.starve = 0;
      this.underruns = 0;
      this.port.onmessage = (e) => {
        const d = e.data;
        if (d === 'clear') { this.rd = this.wr; return; }
        if (d === 'stats') { this.port.postMessage({ fill: this.wr - this.rd, underruns: this.underruns }); return; }
        if (d.buf) { this.write(d.buf); }
      };
    }
    write(src) {
      let wr = this.wr;
      const cap = this.CAP, mask = this.MASK;
      /* не переполняем: если очередь больше секунды — срезаем старьё */
      if (wr - this.rd > cap - src.length - 128) this.rd = wr - Math.round(cap * 0.25);
      for (let i = 0; i < src.length; i++) { this.buf[wr & mask] = src[i]; wr++; }
      this.wr = wr;
    }
    process(inputs, outputs) {
      const out = outputs[0][0];
      let rd = this.rd;
      const wr = this.wr;
      for (let i = 0; i < out.length; i++) {
        if (rd !== wr) {
          this.level = this.buf[rd & this.MASK];
          rd++;
          this.starve = 0;
        } else {
          /* Данные не успели. Держим последний уровень ~3 мс — для уха это
             тишина (постоянное напряжение), щелчка нет. Дальше плавно в ноль. */
          this.starve++;
          if (this.starve > 132) {
            this.level *= 0.999;
            if (this.level < 1e-4 && this.level > -1e-4) this.level = 0;
          }
          if (this.starve === 1) this.underruns++;
        }
        out[i] = this.level;
      }
      this.rd = rd;
      return true;
    }
  }
  registerProcessor('zx-beeper', ZXBeeper);
  `;

  Beeper.prototype.init = function (onReady) {
    if (this.ctx) { if (onReady) onReady(); return; }
    var Ctx = global.AudioContext || global.webkitAudioContext;
    if (!Ctx) return;
    var self = this;
    try { this.ctx = new Ctx({ latencyHint: 'playback' }); } catch (e) { this.ctx = new Ctx(); }
    var start = function () {
      if (self.ctx.state === 'suspended') self.ctx.resume();
      if (onReady) onReady();
    };
    syncRate(this);

    /* Быстрый путь: есть SharedArrayBuffer — общая память, без копирования. */
    if (global.SharedArrayBuffer && global.crossOriginIsolated) {
      try {
        this.sb = new SharedArrayBuffer(8 + CAPACITY * 4);
        this.ctl = new Int32Array(this.sb, 0, 2);
        this.data = new Float32Array(this.sb, 8);
      } catch (e) { this.sb = null; this.ctl = null; this.data = null; }
    }
    if (this.ctl) {
      try {
        var blobS = new Blob([WORKLET_SRC.replace('this.buf = new Float32Array(o.capacity);',
          'this.ctl = new Int32Array(0); this.sabMode = true;')], { type: 'application/javascript' });
        var urlS = URL.createObjectURL(blobS);
        this.ctx.audioWorklet.addModule(urlS).then(function () {
          self.startNode({ sab: self.sb, mask: CAPACITY - 1, capacity: CAPACITY }, start);
        }).catch(function () { self.sabModeOff(); self.initScript(start); });
        return;
      } catch (e) { this.sabModeOff(); }
    }

    /* Обычный путь: ворклёт с общим кольцом внутри и передачей по порту. */
    try {
      var blob = new Blob([WORKLET_SRC], { type: 'application/javascript' });
      var url = URL.createObjectURL(blob);
      this.ctx.audioWorklet.addModule(url).then(function () {
        self.startNode({ capacity: CAPACITY }, start);
      }).catch(function () { self.initScript(start); });
    } catch (e) {
      this.initScript(start);
    }
  };

  /* сброс SAB-режима, если что-то пошло не так */
  Beeper.prototype.sabModeOff = function () {
    this.sb = null; this.ctl = null; this.data = null;
  };

  Beeper.prototype.startNode = function (opts, start) {
    var self = this;
    var node = new AudioWorkletNode(this.ctx, 'zx-beeper', {
      outputChannelCount: [1],
      processorOptions: opts
    });
    this.node = node;
    this.gain = this.ctx.createGain();
    this.gain.gain.value = this.muted ? 0 : this.volume;
    node.connect(this.gain);
    this.gain.connect(this.ctx.destination);
    this.mode = opts.sab ? 'worklet-sab' : 'worklet';
    node.port.onmessage = function (e) { if (e.data && 'fill' in e.data) self.nodeFill = e.data.fill; };
    try { this.ctx.audioWorklet; } catch (e) {}
    node.onprocessorerror = function () { self.initScript(start); };
    this.ready = true;
    start();
  };

  function syncRate(b) {
    if (b.ctx && b.ctx.sampleRate) b.sampleRate = b.ctx.sampleRate;
  }

  /* Запасной тракт: нет AudioWorklet (старый Safari) — ScriptProcessor.
     Работает кусками по 2048 сэмплов, поэтому задержку держим больше. */
  Beeper.prototype.initScript = function (start) {
    var self = this;
    this.sp = this.ctx.createScriptProcessor(2048, 0, 1);
    this.gain = this.ctx.createGain();
    this.gain.gain.value = this.muted ? 0 : this.volume;
    this.ring = new Float32Array(CAPACITY);
    this.rd = 0; this.wr = 0;
    this.sp.onaudioprocess = function (e) {
      var out = e.outputBuffer.getChannelData(0);
      var rd = self.rd, wr = self.wr;
      for (var i = 0; i < out.length; i++) {
        if (rd !== wr) { out[i] = self.ring[rd & (CAPACITY - 1)]; rd++; }
        else out[i] = 0;
      }
      self.rd = rd;
    };
    this.sp.connect(this.gain);
    this.gain.connect(this.ctx.destination);
    this.mode = 'script';
    this.ready = true;
    if (start) start();
  };

  Beeper.prototype.setMuted = function (m) {
    this.muted = m;
    if (this.gain) this.gain.gain.value = m ? 0 : this.volume;
  };

  Beeper.prototype.resume = function () {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
      var pr = this.ctx.resume();
      if (pr && pr.catch) pr.catch(function () {});
    }
  };

  Beeper.prototype.setVolume = function (v) {
    this.volume = v;
    if (this.gain && !this.muted) this.gain.gain.value = v;
  };

  /* сколько сэмплов ещё не проиграно (оценка для пейсинга) */
  Beeper.prototype.filled = function () {
    if (this.ctl) return Atomics.load(this.ctl, 1) - Atomics.load(this.ctl, 0);
    if (this.mode === 'script') return this.wr - this.rd;
    /* ворклёт: держим собственный счётчик отправленного и вычтенного по времени */
    var sr = this.sampleRate || 44100;
    var now = this.now();
    if (this.playedAt === undefined) { this.playedAt = now; this.playedBase = this.sent | 0; }
    var played = this.playedBase + Math.round((now - this.playedAt) * sr / 1000);
    var f = (this.sent | 0) - played;
    if (f < 0) f = 0;
    if (f > CAPACITY) f = CAPACITY;
    return f;
  };

  /* сколько сэмплов реально можно записать прямо сейчас */
  Beeper.prototype.room = function () {
    var f = this.filled();
    if (f < 0) f = 0;
    return CAPACITY - 256 - f;
  };

  Beeper.prototype.now = function () {
    return this.ctx ? this.ctx.currentTime * 1000 : 0;
  };

  /* Выравнивание задержки: держим около TARGET_FILL. */
  Beeper.prototype.trim = function () {
    var t = this.now();
    if (t - this.lastTrim < TRIM_EVERY) return;
    this.lastTrim = t;
    var sr = this.sampleRate || 44100;
    var want = Math.round(sr * TARGET_FILL);
    var f = this.filled();
    /* база для оценки «проиграно» подтягивается, чтобы не уехала */
    if (!this.ctl && this.mode === 'worklet') {
      this.playedAt = t;
      this.playedBase = (this.sent | 0) - f;
    }
    if (f < want * 0.30) {
      this.pushSilence(Math.min(want - f, this.room()));
    }
  };

  /* полностью очистить очередь (после долгой паузы/подвисания) */
  Beeper.prototype.clear = function () {
    if (this.ctl) {
      var wr = Atomics.load(this.ctl, 1);
      Atomics.store(this.ctl, 0, wr);
    } else if (this.mode === 'script') {
      this.rd = this.wr;
    } else if (this.node) {
      this.node.port.postMessage('clear');
      this.sent = 0; this.playedBase = 0; this.playedAt = this.now();
    }
  };

  Beeper.prototype.pushSilence = function (n) {
    if (n <= 0) return;
    if (this.ctl || this.mode === 'script') {
      var ring = this.ctl ? this.data : this.ring;
      if (this.ctl) {
        var wr = Atomics.load(this.ctl, 1);
        for (var i = 0; i < n && i < CAPACITY; i++) ring[(wr + i) & (CAPACITY - 1)] = 0;
        Atomics.store(this.ctl, 1, wr + n);
      } else {
        for (var j = 0; j < n; j++) { ring[this.wr & (CAPACITY - 1)] = 0; this.wr++; }
      }
      return;
    }
    if (this.node) { this.send(new Float32Array(n)); }
  };

  /* отправка в ворклёт по порту */
  Beeper.prototype.send = function (buf) {
    if (!this.node || !this.node.port) return;
    /* Устройства с большим числом сэмплов на кадр отправляем одним куском.
       Передача отдельной копией: буфер не должен меняться после отправки. */
    this.node.port.postMessage({ buf: buf });
    this.sent = (this.sent | 0) + buf.length;
  };

  /* записать блок сэмплов; лишнее отбрасываем, чтобы не копить задержку */
  Beeper.prototype.push = function (samples) {
    if (!this.ready || this.muted) return;
    var n = samples.length;
    var room = this.room();
    if (room <= 0) return;
    if (n > room) n = room;

    if (this.ctl) {
      var wr = Atomics.load(this.ctl, 1);
      for (var i = 0; i < n; i++) this.data[(wr + i) & (CAPACITY - 1)] = samples[i];
      Atomics.store(this.ctl, 1, wr + n);
      return;
    }
    if (this.mode === 'script') {
      for (var j = 0; j < n; j++) { this.ring[this.wr & (CAPACITY - 1)] = samples[j]; this.wr++; }
      return;
    }
    if (this.node) {
      var out = (n === samples.length) ? samples : samples.slice(0, n);
      this.send(out);
    }
  };

  Beeper.CAPACITY = CAPACITY;
  global.Beeper = Beeper;
})(window);
