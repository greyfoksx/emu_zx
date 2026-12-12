/*
 * ZXSpin Lite — UI: CRT-экран, панель-клавиатура в духе ZXSpin,
 * подключение клавиатуры планшета/физической, звук, загрузка .sna/.z80
 */
(function () {
  'use strict';

  var TSTATES_PER_SEC = 3500000;
  var SAMPLE_RATE = 44100;      // будет заменена реальной частотой устройства

  var machine, cpu, beeper, canvas, ctx2d, imgData;
  var running = true;
  var turbo = false;
  var showAboveKeys = 0;   // 0 = нет, 1 = ZX-клавиатура, 2 = Sinclair BASIC
  var capsShift = false, symShift = false;

  /* ---------- инициализация ---------- */
  function boot() {
    machine = new Spectrum();
    /* оба ПЗУ: 48K и 128K (32 КБ = редактор + 48 BASIC) */
    function decode(b64) {
      var bin = atob(b64), u = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      return u;
    }
    var rom48 = window.ZX_ROM_48 ? decode(window.ZX_ROM_48) : null;
    var rom128 = window.ZX_ROM_128 ? decode(window.ZX_ROM_128) : null;
    machine.setROMs(rom48, rom128);
    machine.setModel(128);
    if (!rom48) {
      fetch('roms/48.rom').then(function (r) { return r.arrayBuffer(); })
        .then(function (b) { machine.setROMs(new Uint8Array(b), null); cpu.reset(); });
    }
    cpu = new ZXCore(machine.mem, machine);
    cpu.reset();
    machine.reset();

    canvas = document.getElementById('screen');
    ctx2d = canvas.getContext('2d', { alpha: false });
    imgData = ctx2d.createImageData(352, 288);

    beeper = new Beeper();

    // для отладки/тестов из консоли
    window.zx = { machine: machine, cpu: cpu, beeper: beeper, KEYS: KEYS, runOneFrame: runOneFrame };

    buildKeyboard();
    armAudioUnlock();
    bindPhysicalKeyboard();
    bindJoystick();
    bindModelSwitch();
    bindToolbar();
    bindResize();
    updateStatus();
    buildModeBadge();
    requestAnimationFrame(mainLoop);
  }

  /* ---------- индикатор режима ввода (K/L/C/E/G), как на ZX Spectrum ----------
     Режим хранит сам ROM в FLAGS (23617): биты 3-5 — номер режима.
     Показываем его, чтобы было видно, почему клавиша даёт слово, а не букву. */
  var MODE_NAMES = { 0: 'K', 1: 'L', 2: 'C', 3: 'E', 4: 'G' };
  var modeBadge = null;
  function buildModeBadge() {
    var bar = document.querySelector('.charbar');
    if (!bar) return;
    modeBadge = el('span', 'modebadge');
    modeBadge.title = 'Режим ввода: K — ключевые слова, L — буквы, C — команды, E — расширенный, G — псевдографика';
    bar.insertBefore(modeBadge, bar.firstChild);
    setInterval(updateModeBadge, 250);
    updateModeBadge();
  }
  function updateModeBadge() {
    if (!modeBadge || !machine) return;
    // FLAGS (23611 = 0x5C3B), биты 3–5 — текущий режим ввода
    var mode = (machine.mem[0x5C3B] >> 3) & 7;
    var name = MODE_NAMES[mode] || '?';
    if (modeBadge.textContent !== 'Режим ' + name) {
      modeBadge.textContent = 'Режим ' + name;
      modeBadge.className = 'modebadge m' + name;
    }
  }

  /* ---------- главный цикл ---------- */
  var lastTime = 0, acc = 0, frames = 0, fpsTime = 0;
  var audioBuf = new Float32Array(0);
  var audioPos = 0;
  var samplePerTstate = SAMPLE_RATE / TSTATES_PER_SEC;   // см. syncSampleRate()
  var nextSampleT = 0;

  function mainLoop(now) {
    requestAnimationFrame(mainLoop);
    if (!lastTime) lastTime = now;
    var dt = Math.min(100, now - lastTime);
    lastTime = now;

    if (!running) return;

    /* Звук задаёт темп: если очередь сэмплов уже длиннее ~400 мс, кадры
       не догоняем — иначе буфер переполняется и звук «захлёбывается». */
    var soundBacklog = 0;
    if (beeper && beeper.ready && beeper.ctx && !beeper.muted && beeper.ctx.state === 'running') {
      var sr = beeper.ctx.sampleRate || 44100;
      soundBacklog = beeper.filled() / sr;      // секунды
      /* аварийный сброс: буфер распух (вкладка подвисла) — не даём машине встать */
      if (soundBacklog > 1.2) { beeper.clear && beeper.clear(); soundBacklog = 0; }
    }
    /* Сколько кадров эмуляции нужно, чтобы догнать реальное время.
       Раньше был жёсткий максимум 1 кадр за кадр анимации: при 30 Гц (слабый
       ноутбук, энергосбережение, вкладка не в фокусе) машина не выдавала
       50 кадров в секунду, очередь сэмплов пустела — и слышался треск,
       как счётчик Гейгера. Теперь догоняем накопленное время. */
    acc += dt / (1000 / 50);
    /* Насколько отстаём. Бюджет подстраивается: на медленном устройстве
       (или когда браузер отдаёт 10–20 кадров вместо 60) нужно выполнить
       несколько кадров эмуляции за один вызов, иначе машина не выдаёт свои
       50 Гц и звук голодает. */
    var need = Math.ceil(acc);
    var budget = turbo ? 12 : Math.max(1, Math.min(6, need));
    if (soundBacklog > 0.40) budget = 0;        // звук и так опережает — не гнать
    else if (soundBacklog > 0.22 && budget > 1) budget = 1;   // буфер полноват — по одному
    var ran = 0;
    while (acc >= 1 && ran < budget) {
      acc -= 1;
      runOneFrame();
      ran++;
    }
    /* Отстали слишком сильно (>0.5 с): не пытаемся догнать, просто сбрасываем,
       иначе картинка «прыгает» и звук дёргается */
    if (acc > 25) acc = 0;
    if (beeper && beeper.ready) beeper.trim && beeper.trim();

    frames++;
    if (now - fpsTime > 500) {
      document.getElementById('fps').textContent = Math.round(frames * 1000 / (now - fpsTime)) + ' fps';
      frames = 0; fpsTime = now;
      updateStatus();
    }
  }

  /* ---------- кадр ---------- */
  var soundAcc = 0;
  var soundLevel = 0;

  function runOneFrame() {
    pumpHeldKeys();
    var startT = cpu.tstates;
    var transitionsBefore = machine.transitions.length;
    machine.runFrame(cpu);
    paint();
    buildAudio(startT, machine.frameTstates);
  }

  function paint() {
    var scr = machine.render();
    var d = imgData.data;
    for (var i = 0, p = 0; i < scr.length; i++, p += 4) {
      var v = scr[i];
      d[p] = v & 0xFF;
      d[p + 1] = (v >> 8) & 0xFF;
      d[p + 2] = (v >> 16) & 0xFF;
      d[p + 3] = 255;
    }
    ctx2d.putImageData(imgData, 0, 0);
  }

  /* ---------- звук: бипер + переходы ----------
     Браузеры не дают запускать звук без действия пользователя, поэтому
     AudioContext поднимается на первом же касании клавиатуры/экрана. */
  var audioWoken = false;
  function wakeAudio() {
    if (!beeper) return;
    if (audioWoken) { beeper.resume && beeper.resume(); return; }   // контекст мог уснуть
    audioWoken = true;
    beeper.init(function () {
      beeper.resume && beeper.resume();
      syncSampleRate();
      machine.transitions.length = 0;   // старые метки не нужны — начинаем с чистого листа
      soundLevel = 0;
      if (beeper && beeper.pushSilence && beeper.ctx) {
        // стартовый запас тишины: даём карте что читать, пока нет звука с машины
        beeper.pushSilence(Math.round(beeper.ctx.sampleRate * 0.12));
      }
      var btn = document.getElementById('btn-sound');
      if (btn) btn.textContent = beeper.muted ? '🔇 Звук' : '🔊 Звук';
    });
  }

  /* Звук в Chrome/Android стартует только из пользовательского жеста.
     Раньше будили лишь тап по клавише/значку, и до первого такого тапа
     звук молчал целиком (а кнопка «Звук» при этом успевала показать 🔊).
     Теперь дозваем от любого касания, включая экран и панель. */
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && beeper && beeper.ctx) {
      beeper.resume && beeper.resume();
      syncSampleRate();
      machine.transitions.length = 0;
      lastTime = 0;
    }
  });

  function armAudioUnlock() {
    var evs = ['pointerdown', 'touchend', 'click', 'keydown'];
    function once() {
      wakeAudio();
      evs.forEach(function (ev) { document.removeEventListener(ev, once, true); });
    }
    evs.forEach(function (ev) { document.addEventListener(ev, once, true); });
  }

  /* Приводим счётчик сэмплов к реальной частоте контекста.
     Раньше частота была жёстко 44100: на устройствах с 48000 Гц браузер
     ресемплировал поток, эмулятор производил больше сэмплов, чем успевал
     проигрывать, очередь росла — и звук «захлёбывался» до следующего тычка. */
  function syncSampleRate() {
    if (!beeper || !beeper.ctx) return;
    var sr = beeper.ctx.sampleRate | 0;
    if (sr > 0 && sr !== SAMPLE_RATE) {
      SAMPLE_RATE = sr;
      samplePerTstate = SAMPLE_RATE / TSTATES_PER_SEC;
    }
  }

  /* ---------- звук: бипер + переходы ---------- */
  var ayPrev = 0, ayDcY = 0;      // состояние DC-фильтра AY

  function buildAudio(frameStart, frameLen) {
    if (!beeper || !beeper.ready || beeper.muted) { machine.transitions.length = 0; soundLevel = 0; return; }
    syncSampleRate();
    /* Защита от «убегания»: если переходов накопилось на много секунд
       (вкладка была в фоне, звук стоял), старые выбрасываем. */
    if (machine.transitions.length > 12000) {
      machine.transitions.splice(0, machine.transitions.length - 4000);
    }
    var tr = machine.transitions;
    var totalSamples = Math.round(frameLen * samplePerTstate);
    var out = new Float32Array(totalSamples);
    var lvl = soundLevel;
    var ti = 0;
    var amp = 0.62;          // бипер: с запасом, чтобы сумма с AY не уходила в клиппинг
    /* AY: в 128K AY уже отработал за кадр внутри runFrame — берём готовые сэмплы
       на границах 8-тактовых шагов и линейно интерполируем. */
    var ayBuf = null, ayPeriod = 8, ayLen = 0;
    if (machine.model !== 48 && machine.aySamples && machine.ayCount > 2) {
      ayBuf = machine.aySamples;
      ayPeriod = machine.ayStepTstates || 8;
      ayLen = machine.ayCount;
    }
    for (var s = 0; s < totalSamples; s++) {
      var t = s / samplePerTstate;
      // код уровня: 0/1 — бипер, 2/3 — лента (бит 3 порта, им пишет SAVE)
      while (ti < tr.length && tr[ti] <= t) {
        var code = tr[ti + 1] | 0;
        lvl = (code & 1) ? amp : -amp;
        ti += 2;
      }
      var v = lvl;
      if (ayBuf) {
        var idx = (t / ayPeriod) | 0;
        if (idx < 0) idx = 0;
        if (idx > ayLen - 1) idx = ayLen - 1;
        /* AY выдаёт 0..1 с постоянной составляющей: жёсткий DC-фильтр
           (одно-полюсный high-pass) убирает смещение — при молчащем чипе
           на выходе ровно ноль, при звуке остаётся чистый сигнал */
        var ax = ayBuf[idx];
        ayDcY = ax - ayPrev + 0.996 * ayDcY;
        ayPrev = ax;
        v += ayDcY * 1.5;
      }
      /* мягкое ограничение: пики поджимаем, а не срезаем «ступенькой» */
      if (v > 0.8) v = 0.8 + (v - 0.8) * 0.45;
      else if (v < -0.8) v = -0.8 + (v + 0.8) * 0.45;
      if (v > 1) v = 1; else if (v < -1) v = -1;
      out[s] = v;
    }
    soundLevel = lvl;
    // удалить использованные переходы
    machine.transitions.splice(0, ti);
    beeper.push(out);
  }

  /* ---------- клавиатура Spectrum ---------- */
  // [row, bit, caps-символ, sym-символ, подпись-token]
  var KEYS = {
    '1': [3, 0, '1', 'EDIT', 'DEF FN'],
    '2': [3, 1, '2', 'CAPS LOCK', 'FN'],
    '3': [3, 2, '3', 'TRUE VIDEO', 'LINE'],
    '4': [3, 3, '4', 'INV VIDEO', 'OPEN #'],
    '5': [3, 4, '5', '←', 'CLOSE #'],
    '6': [4, 4, '6', '↓', 'MOVE'],
    '7': [4, 3, '7', '↑', 'ERASE'],
    '8': [4, 2, '8', '→', 'POINT'],
    '9': [4, 1, '9', 'GRAPHICS', 'CAT'],
    '0': [4, 0, '0', 'DELETE', 'FORMAT'],
    'Q': [2, 0, 'Q', 'PLOT', 'SIN'],
    'W': [2, 1, 'W', 'DRAW', 'COS'],
    'E': [2, 2, 'E', 'REM', 'TAN'],
    'R': [2, 3, 'R', 'RUN', 'INT'],
    'T': [2, 4, 'T', 'RAND', 'RND'],
    'Y': [5, 4, 'Y', 'RETURN', 'STR$'],
    'U': [5, 3, 'U', 'IF', 'CHR$'],
    'I': [5, 2, 'I', 'INPUT', 'CODE'],
    'O': [5, 1, 'O', 'POKE', 'PEEK'],
    'P': [5, 0, 'P', 'PRINT', 'TAB'],
    'A': [1, 0, 'A', 'NEW', 'READ'],
    'S': [1, 1, 'S', 'SAVE', 'RESTORE'],
    'D': [1, 2, 'D', 'DIM', 'DATA'],
    'F': [1, 3, 'F', 'FOR', 'SGN'],
    'G': [1, 4, 'G', 'GOTO', 'ABS'],
    'H': [6, 4, 'H', 'GOSUB', 'SQR'],
    'J': [6, 3, 'J', 'LOAD', 'VAL'],
    'K': [6, 2, 'K', 'LIST', 'LEN'],
    'L': [6, 1, 'L', 'LET', 'USR'],
    'Z': [0, 1, 'Z', 'COPY', 'LN'],
    'X': [0, 2, 'X', 'CLEAR', 'EXP'],
    'C': [0, 3, 'C', 'CONT', 'LPRINT'],
    'V': [0, 4, 'V', 'CLS', 'LLIST'],
    'B': [7, 4, 'B', 'BORDER', 'BIN'],
    'N': [7, 3, 'N', 'NEXT', 'IN KEY$'],
    'M': [7, 2, 'M', 'PAUSE', 'PI'],
    ' ': [7, 0, ' ', null, null],
    'ENTER': [6, 0, null, null, null],
    'CAPS': [0, 0, null, null, null],
    'SYM': [7, 1, null, null, null]
  };
  var TOKEN_KEYS = { 'DEF FN': '1', 'FN': '2', 'LINE': '3', 'OPEN #': '4', 'CLOSE #': '5', 'MOVE': '6', 'ERASE': '7', 'POINT': '8', 'CAT': '9', 'FORMAT': '0' };

  /* ---------- ввод: матрица клавиш, удержание в кадрах ----------
     Каждая группа клавиш (например CAPS SHIFT + K) удерживается несколько
     кадров эмуляции — ROM гарантированно успевает опросить матрицу, и символ
     не теряется и не дублируется (нет зависимости от таймеров браузера). */
  var holdQueue = [];
  var activeHold = null;
  var HOLD_FRAMES = 3;

  function applyKey(name, down) {
    var k = KEYS[name];
    if (k) machine.setKey(k[0], k[1], down ? 1 : 0);
  }
  function queuePress(names, frames) {
    holdQueue.push({ keys: names.slice(), framesLeft: Math.max(1, frames || HOLD_FRAMES) });
  }
  // вызывается после каждого кадра эмуляции
  var PAUSE_FRAMES = 5;   // пауза «все клавиши отпущены» между нажатиями
  var idleFrames = 0;
  function pumpHeldKeys() {
    if (activeHold) {
      if (--activeHold.framesLeft <= 0) {
        activeHold.keys.forEach(function (n) { applyKey(n, false); });
        activeHold = null;
        idleFrames = PAUSE_FRAMES;   // даём ROM увидеть «ничего не нажато»
      }
      return;
    }
    if (idleFrames > 0) { idleFrames--; return; }
    if (holdQueue.length) {
      activeHold = holdQueue.shift();
      activeHold.keys.forEach(function (n) { applyKey(n, true); });
    }
  }
  function releaseAllKeys() {
    holdQueue.length = 0;
    if (activeHold) { activeHold.keys.forEach(function (n) { applyKey(n, false); }); activeHold = null; }
    for (var k in KEYS) applyKey(k, false);
  }

  /* символ → клавиши Spectrum. Таблица снята экспериментально с 48K ROM:
     обычный режим (K) — ключевые слова, режим L (после кавычки) — буквы/знаки,
     SYMBOL SHIFT — символы. */
  var SYM_CHARS = {
    '?': 'C', '`': 'X', '/': 'V', ';': 'O', "'": '7', '&': '6',
    '(': '8', ')': '9', '>': 'T', '<': 'R', '=': 'L', '+': 'K', '-': 'J',
    '^': 'H', '"': 'P', ':': 'Z', '$': 'U', ',': 'N', '.': 'M', '*': 'B',
    '!': '1', '@': '2', '#': '3', '\\': 'D'
  };

  /* нажатие одиночной клавиши панели (Q, A, 1 …) */
  function tapKey(name) { setGraphics(false); queuePress([name], HOLD_FRAMES); }

  /* E-режим (extended): нажать оба шифта вместе, отпустить, затем клавишу.
     Так набираются слова, которых нет на клавишах: BEEP, INK, PAPER, CIRCLE…
     withShift — то же слово со сдвигом (красная подпись под буквой). */
  function pressExtended(letter, withShift) {
    setGraphics(false);
    holdQueue.push({ keys: ['CAPS', 'SYM'], framesLeft: 2 });                       // войти в E
    holdQueue.push({ keys: withShift ? ['CAPS', letter] : [letter], framesLeft: HOLD_FRAMES });
  }
  /* ---- полный набор символов Spectrum ----
     Мембрана даёт не всё: знаки вроде + * / = ( ) и псевдографику приходится
     собирать. Здесь — точные комбинации (проверены на ROM и по мануалу).
     'c:8' = CAPS SHIFT и клавиша 8, 's:Q' = SYMBOL SHIFT и Q. */
  var CHAR_CODES = {
    // знаки, которых нет на клавишах как отдельные символы
    '!': 's:1', '#': 's:3', '$': 's:4', '%': 's:5', '&': 's:6',
    '+': 's:K', '-': 's:J', '*': 's:B', '/': 's:V', '=': 's:L',
    '<': 's:R', '>': 's:T', '≤': 's:Q', '≥': 's:E', '<>': 's:W',
    '(': 's:8', ')': 's:9', '£': 's:X', '©': 'e:s:P', '?': 's:C',
    ':': 's:Z', ';': 's:O', '~': 's:A', '|': 's:S', '\\': 's:D',
    '{': 's:F', '}': 's:G', '[': 's:Y', ']': 's:U', '^': 's:H',
    '_': 's:0', "'": 's:7', ',': 's:N', '.': 's:M', '@': 's:2', '"': 's:P',
    // токены цифр
    'DEF FN': 'c:s:1', 'FN': 'c:s:2', 'LINE': 'c:s:3', 'OPEN #': 'c:s:4',
    'CLOSE #': 'c:s:5', 'MOVE': 'c:s:6', 'ERASE': 'c:s:7', 'POINT': 'c:s:8',
    'CAT': 'c:s:9', 'FORMAT': 'c:s:0',
    // управляющие (печатаются как пробел/команда — полезно знать)
    'EDIT': 'c:1', 'CAPS LOCK': 'c:2', 'TRUE VIDEO': 'c:3', 'INV VIDEO': 'c:4'
  };
  /* Псевдографика Spectrum: 8 сочетаний из четырёх квадрантов.
     Снято с ROM: G+1 = левый верхний, G+2 = правый верхний, G+3 = верх,
     G+4 = левый нижний, G+5 = левая половина, G+6 = TR+BL, G+7 = верх+BL,
     G+8 = пусто. CAPS SHIFT + цифра даёт инверсию (всё, кроме этих квадрантов). */
  var BLOCK_QUADS = {
    1: ['tl'], 2: ['tr'], 3: ['tl', 'tr'], 4: ['bl'],
    5: ['tl', 'bl'], 6: ['tr', 'bl'], 7: ['tl', 'tr', 'bl'], 8: []
  };

  /* выполнить код вида 's:K', 'c:8', 'c:s:1' */
  function pressCode(code) {
    setGraphics(false);
    var parts = code.split(':');
    var ext = false;
    if (parts[0] === 'e') { ext = true; parts.shift(); }      // e = сначала E-режим
    var keys = [];
    parts.forEach(function (x) {
      if (x === 's') keys.push('SYM');
      else if (x === 'c') keys.push('CAPS');
      else keys.push(x);
    });
    if (ext) {
      queuePress(['CAPS', 'SYM'], 3);                        // войти в E
      holdQueue.push({ keys: [], framesLeft: 8 });           // дать ROM зафиксировать E
      queuePress(keys, HOLD_FRAMES);
      return;
    }
    if (keys.indexOf('CAPS') >= 0 && keys.indexOf('SYM') >= 0) {
      // CAPS+SYM+X одним нажатием ROM читает как E-режим — жмём ступенями
      queuePress(['CAPS'], 3);
      holdQueue.push({ keys: [], framesLeft: 3 });
      queuePress(keys, HOLD_FRAMES);
      return;
    }
    queuePress(keys, HOLD_FRAMES);
  }
  /* GRAPHICS — это переключатель в ROM, поэтому держим его состояние сами:
     входим один раз перед блоком, а выходим только когда печатается что-то ещё.
     Иначе два быстрых нажатия CAPS+9 подряд сливаются в одно. */
  var gMode = false;
  function setGraphics(on) {
    if (gMode === on) return;
    gMode = on;
    queuePress(['CAPS', '9'], HOLD_FRAMES + 2);
  }
  /* блок псевдографики: GRAPHICS, затем цифра (со сдвигом или нет) */
  function pressBlock(digit, inverse) {
    setGraphics(true);
    holdQueue.push({ keys: inverse ? ['CAPS', digit] : [digit], framesLeft: HOLD_FRAMES });
  }

  /* карта «слово E-режима → клавиша» заполняется в buildKeyboard() */

  /* нажатие символа */
  function pressChar(ch) {
    if (ch === ' ') { queuePress([' '], HOLD_FRAMES); return; }
    if (/[0-9]/.test(ch)) {
      // 1..9 при включённом letterMode — обычные цифры, в режиме команд — EDIT/CAPS LOCK и т.д.
      queuePress([ch], HOLD_FRAMES);
      return;
    }
    if (/[A-Za-z]/.test(ch)) {
      // Буква — как на настоящем Spectrum: без модификаторов. ROM сам решает,
      // что ввести: ключевое слово (режим K) или букву (режим L после кавычки).
      queuePress([ch.toUpperCase()], HOLD_FRAMES);
      return;
    }
    var key = SYM_CHARS[ch];
    if (key) {
      // после открывающей кавычки ROM сам переходит в L-режим, но подстрахуемся
      queuePress(['SYM', key], HOLD_FRAMES);
    }
  }

  /* keyword одной клавишей */
  function pressToken(token) {
    var key = TOKEN_KEYS[token];
    if (key) queuePress([key], HOLD_FRAMES);
  }

  /* ---------- экранная клавиатура: канон 48K ----------
     40 клавиш, 4 ряда по 10, все одного размера — как на настоящей мембране.
     Подписи каждого ключа (проверены прогоном через ROM и по мануалу Sinclair):
       · над цифрами — имя цвета, под ним функция CAPS SHIFT (EDIT, CAPS LOCK, …);
       · под цифрами — слово, которое даёт CAPS+SYMBOL SHIFT (E-режим): DEF FN, FN, LINE…
       · на клавише — буква/цифра + красный символ SYMBOL SHIFT + белое ключевое слово;
       · зелёная строка над буквами — слово E-режима (SIN, COS, TAN…);
       · красная строка под буквами — слово E-режима со сдвигом (ASN, ACS, ATN…). */
  var COLORS_HEX = ['#5f8bff', '#ff5555', '#e255e2', '#5fdd5f', '#4fe0e0', '#ffe94d', '#ffffff', '#ffffff', '#ffffff', '#d8d8d8'];

  // [клавиша, цвет, функция CAPS SHIFT, символ SYMBOL SHIFT, слово CAPS+SYMBOL SHIFT]
  var DIGITS = [
    ['1', 'BLUE',    'EDIT',       '!', 'DEF FN'],
    ['2', 'RED',     'CAPS LOCK',  '@', 'FN'],
    ['3', 'MAGENTA', 'TRUE VIDEO', '#', 'LINE'],
    ['4', 'GREEN',   'INV VIDEO',  '$', 'OPEN #'],
    ['5', 'CYAN',    '\u25c0',     '%', 'CLOSE #'],
    ['6', 'YELLOW',  '\u25bc',     '&', 'MOVE'],
    ['7', 'WHITE',   '\u25b2',     "'", 'ERASE'],
    ['8', 'WHITE',   '\u25b6',     '(', 'POINT'],
    ['9', 'WHITE',   'GRAPHICS',   ')', 'CAT'],
    ['0', 'BLACK',   'DELETE',     '_', 'FORMAT']
  ];

  // буква, символ SYMBOL SHIFT (красный на клавише), ключевое слово (K-режим),
  // слово E-режима (зелёное сверху), слово E+сдвиг (красное снизу)
  var LETTERS = [
    ['Q', '\u2264', 'PLOT',   'SIN',      'ASN'],
    ['W', '<>',     'DRAW',   'COS',      'ACS'],
    ['E', '\u2265', 'REM',    'TAN',      'ATN'],
    ['R', '<',      'RUN',    'INT',      'VERIFY'],
    ['T', '>',      'RAND',   'RND',      'MERGE'],
    ['Y', '[',      'RETURN', 'STR$',     '['],
    ['U', ']',      'IF',     'CHR$',     ']'],
    ['I', 'AT',     'INPUT',  'CODE',     'IN'],
    ['O', ';',      'POKE',   'PEEK',     'OUT'],
    ['P', '"',      'PRINT',  'TAB',      '\u00a9'],
    ['A', '~',      'NEW',    'READ',     'STOP'],
    ['S', '|',      'SAVE',   'RESTORE',  'NOT'],
    ['D', '\\',     'DIM',    'DATA',     'STEP'],
    ['F', '{',      'FOR',    'SGN',      'TO'],
    ['G', '}',      'GOTO',   'ABS',      'THEN'],
    ['H', '^',      'GOSUB',  'SQR',      'CIRCLE'],
    ['J', '-',      'LOAD',   'VAL',      'VAL$'],
    ['K', '+',      'LIST',   'LEN',      'SCREEN$'],
    ['L', '=',      'LET',    'USR',      'ATTR'],
    ['Z', ':',      'COPY',   'LN',       'BEEP'],
    ['X', '\u00a3', 'CLEAR',  'EXP',      'INK'],
    ['C', '?',      'CONT',   'LPRINT',   'PAPER'],
    ['V', '/',      'CLS',    'LLIST',    'FLASH'],
    ['B', '*',      'BORDER', 'BIN',      'BRIGHT'],
    ['N', ',',      'NEXT',   'IN KEY$',  'OVER'],
    ['M', '.',      'PAUSE',  'PI',       'INVERSE']
  ];

  /* маленькая мозаика 2×2 (как блок GRAPHICS в ROM) */
  function mosaicEl(quads, inverse, cls) {
    var box = el('i', 'mos' + (cls ? ' ' + cls : ''));
    ['tl', 'tr', 'bl', 'br'].forEach(function (q) {
      var on = inverse ? quads.indexOf(q) === -1 : quads.indexOf(q) !== -1;
      box.appendChild(el('i', 'mq ' + q + (on ? ' on' : '')));
    });
    return box;
  }

  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }

  /* клавиша: буква + красный символ SYMBOL SHIFT + белое ключевое слово */
  function mkKey(opts) {
    var b = el('button', 'zx-key' + (opts.cls ? ' ' + opts.cls : ''));
    var html = '<span class="letter">' + opts.big;
    if (opts.sym) html += '<span class="sym">' + opts.sym + '</span>';
    html += '</span>';
    if (opts.kw) html += '<span class="kw">' + opts.kw + '</span>';
    b.innerHTML = html;
    // значок псевдографики в правом верхнем углу клавиши (как на мембране)
    if (opts.quads) b.appendChild(mosaicEl(opts.quads, false, 'corner'));
    if (opts.ch) b.dataset.ch = opts.ch;
    var handler = opts.onTap || function () { tapKey(opts.ch); };
    var longTimer = null, usedLong = false;

    b.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      wakeAudio();
      b.classList.add('active');
      usedLong = false;
      // тап по значку псевдографики в углу — сразу вставить этот блок
      if (opts.quads && e.target && e.target.closest && e.target.closest('.mos')) {
        usedLong = true;
        pressBlock(opts.ch, false);
        b.classList.add('mosactive');
        setTimeout(function () { b.classList.remove('mosactive'); }, 200);
        return;
      }
      // долгое нажатие: буква на клавише даёт слово E-режима (BEEP, INK, PAPER…)
      if (opts.ext) {
        longTimer = setTimeout(function () {
          usedLong = true;
          pressExtended(opts.ch, true);
          b.classList.add('longpressed');
          setTimeout(function () { b.classList.remove('longpressed'); }, 260);
        }, 380);
      }
      if (!opts.ext) handler();
    });

    function release() {
      b.classList.remove('active');
      if (longTimer) { clearTimeout(longTimer); longTimer = null; }
      if (opts.ext && !usedLong) handler();
    }
    var mos = b.querySelector('.mos');
    if (mos && opts.quads) mos.title = 'Тап — вставить блок GRAPHICS + ' + opts.ch;
    b.addEventListener('pointerup', release);
    b.addEventListener('pointercancel', function () {
      if (longTimer) { clearTimeout(longTimer); longTimer = null; }
      b.classList.remove('active');
    });
    b.addEventListener('pointerleave', function () {
      if (longTimer && !usedLong) { clearTimeout(longTimer); longTimer = null; }
    });
    return b;
  }

  /* ряд: строка подписей сверху, клавиши, строка подписей снизу */
  function mkRow(cols) {
    var wrap = el('div', 'zx-row');
    var above = el('div', 'zx-above');
    var keys = el('div', 'zx-keys');
    var below = el('div', 'zx-below');
    [above, keys, below].forEach(function (c) {
      c.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
    });
    wrap.appendChild(above); wrap.appendChild(keys); wrap.appendChild(below);
    return { wrap: wrap, above: above, keys: keys, below: below };
  }

  /* слово E-режима → [клавиша, со сдвигом?] — строится из LETTERS */
  var EXT_SYM = {};
  function buildExtMap() {
    EXT_SYM = {};
    LETTERS.forEach(function (L) {
      if (L[3] && !EXT_SYM[L[3]]) EXT_SYM[L[3]] = [L[0], false];
      if (L[4] && !EXT_SYM[L[4]]) EXT_SYM[L[4]] = [L[0], true];
    });
  }
  function typeToken(token) {
    var t = EXT_SYM[token];
    if (!t) return false;
    pressExtended(t[0], t[1]);
    return true;
  }

  /* отладочный ввод: строка → нажатия (используется в тестах) */
  function zxType(str) {
    for (var i = 0; i < str.length; i++) {
      var ch = str[i];
      if (ch === ' ') { tapKey(' '); }
      else if (/[0-9A-Za-z]/.test(ch)) { tapKey(ch.toUpperCase()); }
      else if (SYM_CHARS[ch]) { queuePress(['SYM', SYM_CHARS[ch]], HOLD_FRAMES); }
    }
  }
  function zxToken(word) {
    if (typeToken(word)) return true;            // слова E-режима: BEEP, INK…
    var k = TOKEN_KEYS[word];
    if (k) { tapKey(k); return true; }           // DEF FN, LINE, OPEN #…
    return false;
  }

  function buildKeyboard() {
    var board = document.getElementById('zx-board');
    if (!board) return;
    buildExtMap();
    window.typeToken = typeToken;
    board.innerHTML = '';
    window.EXT_SYM = EXT_SYM;
    window.queuePress = queuePress;
    window.zxType = zxType;
    window.zxToken = zxToken;
    window.pressBlock = pressBlock;
    window.pressCode = pressCode;
    window.pressChar = function (ch) { if (CHAR_CODES[ch]) pressCode(CHAR_CODES[ch]); };
    window.CHAR_CODES = CHAR_CODES;
    buildCharPanel();

    /* ---- ряд 1: цифры ---- */
    var r1 = mkRow(10);
    DIGITS.forEach(function (d, i) {
      var cell = el('div', 'cell');
      var nm = el('span', 'cname', d[1]);
      nm.style.color = COLORS_HEX[i] || '#dbe6f5';
      cell.appendChild(nm);
      cell.appendChild(el('span', 'ccaps', d[2]));
      r1.above.appendChild(cell);
      var digit = parseInt(d[0], 10);
      r1.keys.appendChild(mkKey({ ch: d[0], big: d[0], sym: d[3], quads: BLOCK_QUADS[digit] }));
      r1.below.appendChild(el('span', 'cshift', d[4]));
    });
    board.appendChild(r1.wrap);

    /* ---- ряды 2–3: QWERTYUIOP и ASDFGHJKL + ENTER ---- */
    [LETTERS.slice(0, 10), LETTERS.slice(10, 19)].forEach(function (row, idx) {
      var r = mkRow(10);
      row.forEach(function (L) {
        r.above.appendChild(el('span', 'cext', L[3]));
        r.keys.appendChild(mkKey({ ch: L[0], big: L[0], sym: L[1], kw: L[2], ext: true }));
        r.below.appendChild(el('span', 'cshift', L[4]));
      });
      if (idx === 1) {   // ENTER замыкает третий ряд, как на железе
        r.above.appendChild(el('span', '', ''));
        r.keys.appendChild(mkKey({ big: 'ENTER', cls: 'wide', onTap: function () { tapKey('ENTER'); } }));
        r.below.appendChild(el('span', '', ''));
      }
      board.appendChild(r.wrap);
    });

    /* ---- ряд 4: CAPS SHIFT · Z X C V B N M · SYMBOL SHIFT · SPACE ---- */
    var r4 = mkRow(10);
    var capsBtn = el('button', 'zx-key fn caps', 'CAPS<span class="sm">SHIFT</span>');
    capsBtn.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      wakeAudio();
      capsShift = !capsShift;
      capsBtn.classList.toggle('latched', capsShift);
      machine.setKey(0, 0, capsShift ? 1 : 0);
    });
    r4.above.appendChild(el('span', '', ''));
    r4.keys.appendChild(capsBtn);
    r4.below.appendChild(el('span', '', ''));

    LETTERS.slice(19, 26).forEach(function (L) {
      r4.above.appendChild(el('span', 'cext', L[3]));
      r4.keys.appendChild(mkKey({ ch: L[0], big: L[0], sym: L[1], kw: L[2], ext: true }));
      r4.below.appendChild(el('span', 'cshift', L[4]));
    });

    var symBtn = el('button', 'zx-key fn sym', 'SYMBOL<span class="sm">SHIFT</span>');
    symBtn.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      wakeAudio();
      symShift = !symShift;
      symBtn.classList.toggle('latched', symShift);
      machine.setKey(7, 1, symShift ? 1 : 0);
    });
    r4.above.appendChild(el('span', '', ''));
    r4.keys.appendChild(symBtn);
    r4.below.appendChild(el('span', '', ''));

    var spaceBtn = el('button', 'zx-key fn space', 'SPACE');
    spaceBtn.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      wakeAudio();
      if (capsShift) { queuePress(['CAPS', ' '], 4); }   // BREAK = CAPS SHIFT + SPACE
      else tapKey(' ');
      spaceBtn.classList.add('active');
    });
    spaceBtn.addEventListener('pointerup', function () { spaceBtn.classList.remove('active'); });
    r4.above.appendChild(el('span', '', 'BREAK'));
    r4.keys.appendChild(spaceBtn);
    r4.below.appendChild(el('span', '', ''));
    board.appendChild(r4.wrap);
  }

  /* ---------- панель «Символы и псевдографика» ---------- */
  function buildCharPanel() {
    var body = document.getElementById('charmode-body');
    if (!body || body.dataset.built) return;
    body.dataset.built = '1';
    body.innerHTML = '';

    // 1. блоки
    var g = el('div', 'cm-group');
    g.appendChild(el('div', 'cm-title', 'Псевдографика — GRAPHICS (CAPS SHIFT + 9) и цифра'));
    var grid = el('div', 'cm-grid blocks');
    var order = [1, 2, 3, 4, 5, 6, 7, 8, 1, 2, 3, 4, 5, 6, 7, 8];
    order.forEach(function (digit, i) {
      var inverse = i >= 8;
      var btn = el('button', 'cm-key block');
      var quads = BLOCK_QUADS[digit] || [];
      ['tl', 'tr', 'bl', 'br'].forEach(function (q) {
        var on = inverse ? quads.indexOf(q) === -1 : quads.indexOf(q) !== -1;
        btn.appendChild(el('i', 'q ' + q + (on ? ' on' : '')));
      });
      btn.title = 'GRAPHICS ' + (inverse ? '+ CAPS SHIFT + ' : '+ ') + digit;
      btn.addEventListener('pointerdown', function (ev) {
        ev.preventDefault(); wakeAudio(); pressBlock(String(digit), inverse);
        btn.classList.add('active'); setTimeout(function () { btn.classList.remove('active'); }, 130);
      });
      grid.appendChild(btn);
    });
    g.appendChild(grid);
    body.appendChild(g);

    // 2. символы
    var g2 = el('div', 'cm-group');
    g2.appendChild(el('div', 'cm-title', 'Символы — SYMBOL SHIFT + клавиша'));
    var grid2 = el('div', 'cm-grid symbols');
    ['!','"','#','$','%','&',"'",'(',')','_','+','-','*','/','=','<','>','≤','≥','<>',
     '£','©','?',':',';','~','|','\\','{','}','[',']','^',',','.','@','AT'].forEach(function (c) {
      var btn = el('button', 'cm-key', c);
      var code = CHAR_CODES[c];
      if (code) {
        btn.addEventListener('pointerdown', function (ev) {
          ev.preventDefault(); wakeAudio(); setGraphics(false); pressCode(code);
          btn.classList.add('active'); setTimeout(function () { btn.classList.remove('active'); }, 130);
        });
      }
      grid2.appendChild(btn);
    });
    g2.appendChild(grid2);
    body.appendChild(g2);

    // 3. токены цифр (CAPS SHIFT + SYMBOL SHIFT + цифра)
    var g3 = el('div', 'cm-group');
    g3.appendChild(el('div', 'cm-title', 'Служебные — CAPS SHIFT + SYMBOL SHIFT + цифра'));
    var grid3 = el('div', 'cm-grid tokens');
    ['DEF FN','FN','LINE','OPEN #','CLOSE #','MOVE','ERASE','POINT','CAT','FORMAT',
     'EDIT','CAPS LOCK','TRUE VIDEO','INV VIDEO'].forEach(function (t) {
      var btn = el('button', 'cm-key wide', t);
      btn.addEventListener('pointerdown', function (ev) {
        ev.preventDefault(); wakeAudio(); pressCode(CHAR_CODES[t]);
        btn.classList.add('active'); setTimeout(function () { btn.classList.remove('active'); }, 130);
      });
      grid3.appendChild(btn);
    });
    g3.appendChild(grid3);
    body.appendChild(g3);

    var btnChars = document.getElementById('btn-chars');
    var mode = document.getElementById('charmode');
    var close = document.getElementById('charmode-close');
    function toggle(on) {
      var show = on === undefined ? mode.hasAttribute('hidden') : on;
      if (show) mode.removeAttribute('hidden'); else mode.setAttribute('hidden', '');
      btnChars.classList.toggle('on', show);
      setTimeout(fitScreen, 60);
    }
    btnChars.addEventListener('click', function () { toggle(); });
    close.addEventListener('click', function () { toggle(false); });
    mode.addEventListener('pointerdown', function (e) { wakeAudio(); }, true);
  }

  /* ---------- физическая клавиатура ---------- */
  function bindPhysicalKeyboard() {
    window.addEventListener('keydown', function (e) {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      var k = e.key;
      if (k === 'Enter') { tapKey('ENTER'); e.preventDefault(); return; }
      if (k === ' ') { tapKey(' '); e.preventDefault(); return; }
      if (k === 'Escape') { reset(); return; }
      if (k === 'Backspace') { queuePress(['CAPS', '0'], HOLD_FRAMES); e.preventDefault(); return; }   // DELETE
      if (k === 'ArrowLeft') { queuePress(['CAPS', '5'], HOLD_FRAMES); e.preventDefault(); return; }
      if (k === 'ArrowDown') { queuePress(['CAPS', '6'], HOLD_FRAMES); e.preventDefault(); return; }
      if (k === 'ArrowUp') { queuePress(['CAPS', '7'], HOLD_FRAMES); e.preventDefault(); return; }
      if (k === 'ArrowRight') { queuePress(['CAPS', '8'], HOLD_FRAMES); e.preventDefault(); return; }
      if (k.length === 1) {
        pressChar(k);
        e.preventDefault();
      }
    });
  }

  /* ---------- экранный джойстик ----------
     Режим KEMPSTON пишет прямо в порт джойстика (игра его и ждёт),
     режим КЛАВИШИ жмёт CAPS+стрелки. В обоих случаях клавиша держится
     пока палец на кнопке — без «шагов» по одному кадру. */
  var joyMode = 'kempston';
  var JOY_BITS = { up: 0x08, down: 0x04, left: 0x02, right: 0x01, fire: 0x10 };
  var JOY_ARROWS = { up: '7', down: '6', left: '5', right: '8' };

  function bindJoystick() {
    var wrap = document.querySelector('.joy-wrap');
    if (!wrap) return;

    function joyDown(dir) {
      if (joyMode === 'kempston') {
        machine.kempston |= JOY_BITS[dir];
      } else {
        machine.setKey(0, 0, 1);                       // CAPS SHIFT
        var a = JOY_ARROWS[dir];
        if (a) { var k = KEYS[a]; machine.setKey(k[0], k[1], 1); }
        if (dir === 'fire') machine.setKey(KEYS['ENTER'][0], KEYS['ENTER'][1], 1);
      }
    }
    function joyUp(dir) {
      if (joyMode === 'kempston') {
        machine.kempston &= ~JOY_BITS[dir] & 0xFF;
      } else {
        var a = JOY_ARROWS[dir];
        if (a) { var k = KEYS[a]; machine.setKey(k[0], k[1], 0); }
        if (dir === 'fire') machine.setKey(KEYS['ENTER'][0], KEYS['ENTER'][1], 0);
        if (!Object.keys(JOY_ARROWS).some(function (d) { return isHeld(d); }) &&
            !isHeld('fire')) machine.setKey(0, 0, 0);
      }
    }
    var held = {};
    function isHeld(d) { return !!held[d]; }

    function attach(btn) {
      var dir = btn.dataset.joy;
      btn.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        wakeAudio();
        try { btn.setPointerCapture(e.pointerId); } catch (_) {}
        btn.classList.add('active');
        held[dir] = true;
        joyDown(dir);
      });
      function up(e) {
        if (!held[dir]) return;
        held[dir] = false;
        btn.classList.remove('active');
        joyUp(dir);
      }
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
      btn.addEventListener('lostpointercapture', up);
      btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    }
    var btns = wrap.querySelectorAll('[data-joy]');
    for (var i = 0; i < btns.length; i++) attach(btns[i]);

    /* Крестовина по умолчанию — Kempston (порт 0x1F), как и ждёт большинство ПО.
       Второй режим нужен только для игр, которые джойстика не знают вовсе:
       они слушают клавиши. Держим его скрытым — долгое нажатие на FIRE
       переключает режим, без лишних кнопок на панели. */
    var fireBtn = wrap.querySelector('.joy-fire');
    if (fireBtn) {
      var fireTimer = null;
      fireBtn.addEventListener('pointerdown', function () {
        clearTimeout(fireTimer);
        fireTimer = setTimeout(function () {
          joyMode = (joyMode === 'kempston') ? 'keys' : 'kempston';
          fireBtn.classList.add('switched');
          setTimeout(function () { fireBtn.classList.remove('switched'); }, 260);
          toast(joyMode === 'kempston'
            ? 'Джойстик: Kempston (порт 0x1F)'
            : 'Джойстик: клавиши-стрелки (для игр без Kempston)');
        }, 550);
      });
      ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture'].forEach(function (ev) {
        fireBtn.addEventListener(ev, function () { clearTimeout(fireTimer); });
      });
    }

    /* отпустить всё, если палец ушёл с панели */
    window.addEventListener('blur', function () {
      for (var d in held) if (held[d]) { held[d] = false; joyUp(d); }
      machine.kempston = 0;
    });
  }

  /* ---------- переключатель модели 48K / 128K ---------- */
  function bindModelSwitch() {
    var box = document.getElementById('model-switch');
    if (!box) return;
    var btns = box.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      (function (b) {
        b.addEventListener('click', function () {
          var m = parseInt(b.dataset.model, 10);
          if (machine.model === m) return;
          machine.setModel(m);
          reset();
          for (var k = 0; k < btns.length; k++) btns[k].classList.toggle('on', btns[k] === b);
          toast(m === 128 ? 'Машина: ZX Spectrum 128K' : 'Машина: ZX Spectrum 48K');
        });
      })(btns[i]);
    }
  }

  /* ---------- панель инструментов ---------- */
  function bindToolbar() {
    document.getElementById('btn-pause').addEventListener('click', function () {
      running = !running;
      this.textContent = running ? '⏸ Пауза' : '▶ Пуск';
      if (running) lastTime = 0;
    });
    document.getElementById('btn-reset').addEventListener('click', reset);
    document.getElementById('btn-sound').addEventListener('click', function () {
      wakeAudio();
      beeper.resume && beeper.resume();
      if (!beeper.ready) return;          // тракт ещё поднимается — включится сам
      var on = beeper.muted;              // включаем, если были выключены
      beeper.setMuted(!on);
      if (on) {
        // включаемся с чистой задержкой: без старых сэмплов и «рваного» начала
        machine.transitions.length = 0;
        soundLevel = 0;
        if (beeper.ctx) beeper.pushSilence(Math.round(beeper.ctx.sampleRate * 0.12));
      }
      this.textContent = beeper.muted ? '🔇 Звук' : '🔊 Звук';
    });
    document.getElementById('btn-save').addEventListener('click', function () {
      var data = machine.saveSNA(cpu);
      var blob = new Blob([data], { type: 'application/octet-stream' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'snapshot-' + machine.model + 'k-' + Date.now() + '.sna';
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      toast('Снимок сохранён (.sna 48K)');
    });
    document.getElementById('btn-upload').addEventListener('click', function () {
      document.getElementById('file').click();
    });
    document.getElementById('file').addEventListener('change', function (ev) {
      var f = ev.target.files[0];
      if (!f) return;
      var r = new FileReader();
      r.onload = function () {
        var buf = new Uint8Array(r.result);
        if (machine.loadSNA(buf, cpu)) {
          toast('Загружен снимок: ' + f.name);
        } else {
          // угадаем .z80? пока просто положим в память
          toast('Формат не распознан — поддерживается .sna (48K)');
        }
      };
      r.readAsArrayBuffer(f);
    });
    document.getElementById('btn-full').addEventListener('click', toggleFullscreen);
    document.getElementById('faux-exit').addEventListener('click', exitFauxFull);
    document.getElementById('faux-kb').addEventListener('click', function () {
      document.getElementById('panel').classList.toggle('hidden-panel');
      setTimeout(function () { measurePanel(); fitScreen(); }, 80);
    });
    // двойной тап по экрану — тоже полный экран
    var lastTap = 0;
    canvas.addEventListener('pointerup', function () {
      var now = Date.now();
      if (now - lastTap < 320) toggleFullscreen();
      lastTap = now;
    });
    document.getElementById('btn-help').addEventListener('click', function () {
      document.getElementById('help').classList.toggle('open');
    });
  }

  /* ---------- подгонка экрана под окно ---------- */
  function fitScreen() {
    var wrap = document.querySelector('.screen-wrap');
    var fit = document.querySelector('.screen-fit');
    if (!wrap || !fit) return;
    var cs = getComputedStyle(wrap);
    var availW = wrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    var availH = wrap.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (availW <= 0 || availH <= 0) return;
    var scale = Math.min(availW / 352, availH / 288);
    var w = Math.floor(352 * scale), h = Math.floor(288 * scale);
    fit.style.width = w + 'px';
    fit.style.height = h + 'px';
  }
  function bindResize() {
    window.addEventListener('resize', function () {
      if (document.body.classList.contains('fauxfull')) measurePanel();
      fitScreen();
    });
    window.addEventListener('orientationchange', function () { setTimeout(fitScreen, 250); });
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(fitScreen);
      ro.observe(document.querySelector('.screen-wrap'));
    }
    fitScreen();
  }

  /* ---------- полный экран ---------- */
  function isFull() {
    return document.fullscreenElement || document.webkitFullscreenElement || false;
  }
  function toggleFullscreen() {
    if (document.body.classList.contains('fauxfull')) { exitFauxFull(); return; }
    var el = document.documentElement;
    if (!isFull()) {
      var req = el.requestFullscreen || el.webkitRequestFullscreen || el.webkitRequestFullScreen || el.msRequestFullscreen;
      if (req) {
        var ok = false;
        try {
          var pr = req.call(el, { navigationUI: 'hide' });
          if (pr && pr.then) {
            pr.then(function () { ok = true; }).catch(function () { if (!ok) enterFauxFull(); });
          } else ok = true;
        } catch (e) { enterFauxFull(); }
        // если API молча проигнорировался (рамка предпросмотра) — через 400 мс проверим
        setTimeout(function () { if (!isFull() && !ok) enterFauxFull(); }, 420);
      } else {
        enterFauxFull();
      }
    } else {
      var ex = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
      if (ex) ex.call(document);
    }
  }
  /* резервный «максимум» — работает даже когда браузер/рамка запрещает fullscreen */
  function measurePanel() {
    var panel = document.getElementById('panel');
    var h = panel.classList.contains('hidden-panel') ? 0 : panel.getBoundingClientRect().height;
    document.documentElement.style.setProperty('--panel-h', Math.round(h) + 'px');
  }

  function enterFauxFull() {
    if (document.body.classList.contains('fauxfull')) return;
    document.body.classList.add('fauxfull');
    document.getElementById('panel').classList.remove('hidden-panel');
    var btn = document.getElementById('btn-full');
    if (btn) btn.textContent = '⛶ Выйти';
    lastTime = 0;
    setTimeout(function () { measurePanel(); fitScreen(); }, 150);
    toast('Режим «максимум». Настоящий полный экран — только при открытии в отдельной вкладке Chrome');
  }
  function exitFauxFull() {
    document.body.classList.remove('fauxfull');
    document.getElementById('panel').classList.remove('hidden-panel');
    document.documentElement.style.setProperty('--panel-h', '0px');
    var btn = document.getElementById('btn-full');
    if (btn) btn.textContent = '⛶ Во весь экран';
    lastTime = 0;
    setTimeout(fitScreen, 120);
  }

  function onFullChange() {
    var btn = document.getElementById('btn-full');
    document.body.classList.toggle('fullscreen', !!isFull());
    if (btn) btn.textContent = isFull() ? '⛶ Выйти' : '⛶ Во весь экран';
    // дать браузеру пересчитать размеры, потом подогнать canvas
    setTimeout(function () {
      if (typeof fitScreen === 'function') fitScreen();
      lastTime = 0;
    }, 120);
  }
  document.addEventListener('fullscreenchange', onFullChange);
  document.addEventListener('webkitfullscreenchange', onFullChange);

  function reset() {
    releaseAllKeys();
    if (beeper) beeper.resume && beeper.resume();
    capsShift = symShift = false;
    machine.reset();
    cpu.reset();
    running = true;
    document.getElementById('btn-pause').textContent = '⏸ Пауза';
    lastTime = 0;
    toast('Сброс / загрузка ROM');
  }

  function toast(msg) {
    var t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    setTimeout(function () { t.classList.remove('show'); }, 2200);
  }

  function updateStatus() {
    document.getElementById('regs').textContent =
      (function () {
        var r = cpu.regs();
        return 'PC ' + hex(r.pc, 4) + '  SP ' + hex(r.sp, 4) + '  HL ' + hex((r.h << 8) | r.l, 4) +
          '  DE ' + hex((r.d << 8) | r.e, 4) + '  BC ' + hex((r.b << 8) | r.c, 4);
      })();
  }
  function hex(v, n) { var s = (v >>> 0).toString(16).toUpperCase(); while (s.length < n) s = '0' + s; return s; }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
