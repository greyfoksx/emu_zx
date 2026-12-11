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
  var TARGET_FILL = 0.085;         // целевая задержка ≈ 85 мс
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
    this.scriptBuf = new Float32Array(8192);
    this.scriptW = 0;
  }

  var WORKLET_SRC = `
  class ZXBeeper extends AudioWorkletProcessor {
    constructor(opts) {
      super();
      const o = opts.processorOptions || {};
      this.ctl = new Int32Array(o.sab, 0, 2);
      this.buf = new Float32Array(o.sab, 8);
      this.MASK = o.mask;
      this.level = 0;
    }
    process(inputs, outputs) {
      const out = outputs[0][0];
      let rd = Atomics.load(this.ctl, 0);
      const wr = Atomics.load(this.ctl, 1);
      for (let i = 0; i < out.length; i++) {
        if (rd !== wr) {
          this.level = this.buf[rd & this.MASK];
          rd++;
        } else {
          /* нечего играть — плавно в тишину, чтобы не было «залипшего» тона */
          this.level *= 0.995;
          if (this.level < 1e-4 && this.level > -1e-4) this.level = 0;
        }
        out[i] = this.level;
      }
      Atomics.store(this.ctl, 0, rd);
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
    /* Частоту не навязываем: берём родную частоту устройства, иначе браузер
       ресемплирует поток и звук плывёт. */
    try { this.ctx = new Ctx({ latencyHint: 'playback' }); } catch (e) { this.ctx = new Ctx(); }
    var start = function () {
      if (self.ctx.state === 'suspended') self.ctx.resume();
      if (onReady) onReady();
    };

    // общая шина: [read, write] + кольцо сэмплов
    if (global.SharedArrayBuffer) {
      try {
        this.sb = new SharedArrayBuffer(8 + CAPACITY * 4);
        this.ctl = new Int32Array(this.sb, 0, 2);
        this.data = new Float32Array(this.sb, 8);
      } catch (e) { this.sb = null; }
    }
    // нет SharedArrayBuffer (не изолированный контекст) — обычная копия через postMessage
    if (!this.sb) { this.data = new Float32Array(CAPACITY); this.wr = 0; this.rd = 0; }

    if (!this.sb) { this.initScript(); start(); return; }
    try {
      var blob = new Blob([WORKLET_SRC], { type: 'application/javascript' });
      var url = URL.createObjectURL(blob);
      this.ctx.audioWorklet.addModule(url).then(function () {
        var node = new AudioWorkletNode(self.ctx, 'zx-beeper', {
          outputChannelCount: [1],
          processorOptions: { sab: self.sb, mask: CAPACITY - 1 }
        });
        self.node = node;
        self.gain = self.ctx.createGain();
        self.gain.gain.value = self.muted ? 0 : self.volume;
        node.connect(self.gain);
        self.gain.connect(self.ctx.destination);
        self.mode = 'worklet';
        self.ready = true;
        start();
      }).catch(function () { self.initScript(); start(); });
    } catch (e) {
      this.initScript();
      start();
    }
  };

  Beeper.prototype.initScript = function () {
    var self = this;
    this.sp = this.ctx.createScriptProcessor(2048, 0, 1);
    this.gain = this.ctx.createGain();
    this.gain.gain.value = this.muted ? 0 : this.volume;
    this.sp.onaudioprocess = function (e) {
      var out = e.outputBuffer.getChannelData(0);
      if (self.ctl) {
        var rd = Atomics.load(self.ctl, 0), wr = Atomics.load(self.ctl, 1);
        for (var i = 0; i < out.length; i++) {
          if (rd !== wr) { out[i] = self.data[rd & (CAPACITY - 1)]; rd++; }
          else out[i] = 0;
        }
        Atomics.store(self.ctl, 0, rd);
        return;
      }
      for (var j = 0; j < out.length; j++) {
        if (self.rd !== self.wr) { out[j] = self.data[self.rd & (CAPACITY - 1)]; self.rd++; }
        else out[j] = 0;
      }
    };
    this.sp.connect(this.gain);
    this.gain.connect(this.ctx.destination);
    this.mode = 'script';
    this.ready = true;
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

  /* сколько сэмплов ещё не проиграно */
  Beeper.prototype.filled = function () {
    if (this.ctl) return Atomics.load(this.ctl, 1) - Atomics.load(this.ctl, 0);
    return this.wr - this.rd;
  };

  /* сколько сэмплов реально можно записать прямо сейчас без переполнения */
  Beeper.prototype.room = function () {
    var f = this.filled();
    if (f < 0) f = 0;
    return CAPACITY - 64 - f;
  };

  Beeper.prototype.now = function () {
    return this.ctx ? this.ctx.currentTime * 1000 : 0;
  };

  /* Выравнивание задержки: если буфер ушёл ниже цели — досыпаем тишину,
     если сильно выше — срезаем старое. Вызывается раз в ~250 мс. */
  Beeper.prototype.trim = function () {
    var t = this.now();
    if (t - this.lastTrim < TRIM_EVERY) return;
    this.lastTrim = t;
    var sr = this.ctx ? this.ctx.sampleRate : 44100;
    var want = Math.round(sr * TARGET_FILL);
    var f = this.filled();
    if (f < want * 0.55) {
      var add = Math.min(want - f, this.room());
      if (add > 0) this.pushSilence(add);
    } else if (f > want * 2) {
      /* перебор: оставляем только целевой хвост очереди (без «рваного» скачка) */
      if (this.ctl) {
        var wr = Atomics.load(this.ctl, 1);
        Atomics.store(this.ctl, 0, wr - want);
      } else {
        this.rd = this.wr - want;
      }
    }
  };

  /* полностью очистить очередь (после долгой паузы/подвисания) */
  Beeper.prototype.clear = function () {
    if (this.ctl) {
      var wr = Atomics.load(this.ctl, 1);
      Atomics.store(this.ctl, 0, wr);
    } else { this.rd = this.wr; }
  };

  Beeper.prototype.pushSilence = function (n) {
    if (!this.data || n <= 0) return;
    if (this.ctl) {
      var wr = Atomics.load(this.ctl, 1);
      for (var i = 0; i < n && i < CAPACITY; i++) this.data[(wr + i) & (CAPACITY - 1)] = 0;
      Atomics.store(this.ctl, 1, wr + n);
    } else {
      for (var j = 0; j < n; j++) { this.data[this.wr & (CAPACITY - 1)] = 0; this.wr++; }
    }
  };

  /* записать блок сэмплов; лишнее отбрасываем, чтобы не копить задержку */
  Beeper.prototype.push = function (samples) {
    if (!this.ready || this.muted) return;
    if (!this.data) return;
    var n = samples.length;
    var room = this.room();
    if (room <= 0) return;
    if (n > room) n = room;
    if (this.ctl) {
      var wr = Atomics.load(this.ctl, 1);
      for (var i = 0; i < n; i++) this.data[(wr + i) & (CAPACITY - 1)] = samples[i];
      Atomics.store(this.ctl, 1, wr + n);
    } else {
      for (var j = 0; j < n; j++) { this.data[this.wr & (CAPACITY - 1)] = samples[j]; this.wr++; }
    }
  };

  Beeper.CAPACITY = CAPACITY;
  global.Beeper = Beeper;
})(window);
