/**
 * FlowNote Mini-DAW — web-native client backed by conductor-api + SpessaSynth.
 *
 * Features:
 *  - Syntax-highlighted editor with line numbers, active/error line & cursor sync
 *  - HTML5 Canvas 2D Piano Roll (ruler, section pills, keyboard audition, velocity lane)
 *  - HTML5 Canvas 2D Staff Notation (treble/bass/grand/percussion, beams, accidentals, ties)
 *  - Per-track Hide / Mute / Solo wired live to SpessaSynth channels
 *  - Debounced live preview via POST /api/preview (LRU cached on server, zero DB writes)
 *  - Drag & drop .fn / .mid (decompile) / .sf2|.sf3 (local SoundFont)
 *  - Optional Web MIDI output, .mid (full/modular) & .fn export, 24h share links
 *  - Idempotent across HTMX page swaps, zero npm/framework dependencies
 */
(function () {
  'use strict';

  function boot() {
    if (typeof window.__flownoteInitViews === 'function') window.__flownoteInitViews();
    var Core = window.FlowNoteCore;
    var Views = window.FlowNoteViews;
    var app = document.getElementById('fn-app');
    if (!Core || !Views || !app) return;
    if (app.dataset.fnBooted === '1') return;
    app.dataset.fnBooted = '1';

    // Teardown any previous instance (e.g. after HTMX swap)
    if (typeof window.__flownoteCleanup === 'function') {
      window.__flownoteCleanup();
    }

  var DRAFT_KEY = 'flownote-draft';
  var API_STORAGE = 'flownote-api-base';
  var DEFAULT_API = 'https://conductor.joshsi.com';
  var SOUNDFONT = '/soundfonts/MuseScore_General.sf3';
  var WORKER_URL = '/js/flownote-worker.js?v=2026-12-29b';
  var API_TIMEOUT = 15000;
  var WORKER_TIMEOUT = 2500;
  var DEBOUNCE_MS = 50;
  var DEFAULT_HINT = 'Click note to jump to source \u00B7 Alt+Scroll to zoom \u00B7 Ctrl/Cmd+Enter to play';

  var api = new URLSearchParams(location.search).get('api');
  try {
    if (api) localStorage.setItem(API_STORAGE, api);
    api = api || localStorage.getItem(API_STORAGE) || DEFAULT_API;
  } catch (_) {
    api = api || DEFAULT_API;
  }
  api = api.replace(/\/+$/, '');

  // ——— DOM Elements ———
  var $ = function (id) { return document.getElementById(id); };
  var els = {
    app: app,
    play: $('fn-play'),
    stop: $('fn-stop'),
    loop: $('fn-loop'),
    follow: $('fn-follow'),
    lcd: $('fn-lcd'),
    bpm: $('fn-bpm'),
    preset: $('fn-preset'),
    viewBtns: app.querySelectorAll('[data-fn-view]'),
    outputMode: $('fn-output-mode'),
    midiPort: $('fn-midi-port'),
    importBtn: $('fn-import-btn'),
    importFile: $('fn-import-file'),
    exportMidi: $('fn-export-midi'),
    exportMod: $('fn-export-mod'),
    exportFn: $('fn-export-fn'),
    share: $('fn-share'),
    refToggle: $('fn-ref-toggle'),
    refDrawer: $('fn-ref-drawer'),
    refPre: $('fn-ref-pre'),
    refClose: $('fn-ref-close'),

    workspace: $('fn-workspace'),
    editorPane: $('fn-editor-pane'),
    mainSplitter: $('fn-main-splitter'),
    rightPane: $('fn-right-pane'),

    gutter: $('fn-gutter'),
    highlightPre: $('fn-highlight'),
    activeLineBg: $('fn-active-line-bg'),
    errorLineBg: $('fn-error-line-bg'),
    source: $('fn-source'),
    cursorPos: $('fn-cursor-pos'),
    wrapToggle: $('fn-wrap-toggle'),
    autoToggle: $('fn-auto-toggle'),
    compileBtn: $('fn-compile-btn'),
    compileStatus: $('fn-compile-status'),
    errorBar: $('fn-error-bar'),

    trackBar: $('fn-track-bar'),
    musicContainer: $('fn-music-container'),
    prWrap: $('fn-pr-wrap'),
    prCanvas: $('fn-pr-canvas'),
    musicSplitter: $('fn-music-splitter'),
    staffWrap: $('fn-staff-wrap'),
    staffCanvas: $('fn-staff-canvas'),

    hoverInfo: $('fn-hover-info'),
    velBtn: $('fn-vel-btn'),
    fitBtn: $('fn-fit-btn'),
    zoomSlider: $('fn-zoom-slider'),
    toast: $('fn-toast'),
    dropOverlay: $('fn-drop-overlay')
  };

  // Populate presets & quick reference
  if (els.preset) {
    els.preset.innerHTML = '<option value="">Examples\u2026</option>' + Core.EXAMPLES.map(function (ex) {
      return '<option value="' + ex.id + '">' + ex.title + '</option>';
    }).join('');
  }
  if (els.refPre) {
    els.refPre.textContent = Core.QUICK_REFERENCE;
  }

  // ——— State ———
  var state = {
    score: null,          // JSON score from /api/preview or /api/compile
    midiBytes: null,      // Uint8Array of compiled full MIDI
    midiLoadedKey: '',    // source+bpm key currently loaded in sequencer
    lastKey: '',          // source+bpm key of last good preview
    lastShareId: null,
    bpm: 120,
    errorLine: 0,
    activeLine: 1,
    activeCol: 1,

    viewMode: 'split',    // 'pianoroll' | 'staff' | 'split'
    showVelocity: true,
    looping: false,
    followPlayhead: true,
    autoCompile: true,
    wordWrap: false,
    playing: false,
    playheadBeat: 0,

    mutedMask: 0,
    hiddenMask: 0,
    soloChannel: -1,
    preSoloMutedMask: 0,

    outputMode: 'synth',  // 'synth' | 'midi'
    midiAccess: null,
    midiOutputs: [],
    selectedMidiPort: null,
    customSfName: null
  };

  var player = null;          // {ctx, synth, seq, lib}
  var playerPromise = null;
  var quickAudioCtx = null;   // lightweight fallback ctx for instant audition before SF3 loads
  var previewAbort = null;
  var debounceTimer = null;
  var toastTimer = null;
  var rafId = null;
  var drawQueued = false;
  var scrollSyncing = false;
  var destroyed = false;
  var darkMq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  // ——— Client-side WebAssembly Compiler Worker (with server fallback) ———
  var wasmWorker = null;
  var wasmDisabled = !(typeof Worker === 'function' && typeof WebAssembly === 'object');
  var workerReqId = 0;
  var pendingWorker = Object.create(null);

  function resetWasmWorker(reason, fallback) {
    if (wasmWorker) {
      try { wasmWorker.terminate(); } catch (_) {}
      wasmWorker = null;
    }
    var keys = Object.keys(pendingWorker);
    for (var i = 0; i < keys.length; i++) {
      var p = pendingWorker[keys[i]];
      clearTimeout(p.timer);
      delete pendingWorker[keys[i]];
      var err = new Error(reason || 'Compiler reset');
      if (fallback) err.wasmInitFailed = true;
      p.reject(err);
    }
  }

  function ensureWasmWorker() {
    if (wasmDisabled) return null;
    if (wasmWorker) return wasmWorker;
    try {
      wasmWorker = new Worker(WORKER_URL);
      wasmWorker.onmessage = function (ev) {
        var data = ev.data || {};
        var p = pendingWorker[data.id];
        if (!p) return;
        clearTimeout(p.timer);
        delete pendingWorker[data.id];
        if (data.wasmInitFailed) {
          wasmDisabled = true;
          resetWasmWorker();
          var err = new Error(data.error || 'WASM init failed');
          err.wasmInitFailed = true;
          p.reject(err);
          return;
        }
        p.resolve(data);
      };
      wasmWorker.onerror = function () {
        wasmDisabled = true;
        resetWasmWorker('WebAssembly worker error', true);
      };
      return wasmWorker;
    } catch (_) {
      wasmDisabled = true;
      return null;
    }
  }

  function runWorkerTask(payload, transfer) {
    return new Promise(function (resolve, reject) {
      var w = ensureWasmWorker();
      if (!w) {
        var e = new Error('WASM unavailable');
        e.wasmInitFailed = true;
        return reject(e);
      }
      var id = ++workerReqId;
      payload.id = id;
      var timer = setTimeout(function () {
        delete pendingWorker[id];
        resetWasmWorker('Compilation timed out');
        reject(new Error('The score took too long or is too complex to compile.'));
      }, WORKER_TIMEOUT);
      pendingWorker[id] = { resolve: resolve, reject: reject, timer: timer };
      w.postMessage(payload, transfer || []);
    });
  }

  function compileLocalOrRemote(source, bpm, mode, signal) {
    if (!wasmDisabled) {
      var t0 = performance.now();
      return runWorkerTask({ type: 'compile', source: source, bpm: bpm, mode: mode }).then(function (data) {
        if (!data.ok) {
          var e = new Error(data.error || 'Compilation failed.');
          e.line = data.line || 0;
          throw e;
        }
        data._compileMs = Math.max(0.1, performance.now() - t0);
        return data;
      }).catch(function (err) {
        if (err && err.wasmInitFailed) {
          return compileRemote(source, bpm, mode, signal);
        }
        throw err;
      });
    }
    return compileRemote(source, bpm, mode, signal);
  }

  function compileRemote(source, bpm, mode, signal) {
    var body = { source: source, mode: mode };
    if (bpm !== null) body.bpm = bpm;
    return request('/api/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal
    }).then(function (res) {
      if (!res.ok) return errorFrom(res).then(function (e) { throw e; });
      return res.json();
    });
  }

  function decompileLocalOrRemote(arrayBuffer) {
    if (!wasmDisabled) {
      var copy = new Uint8Array(arrayBuffer.slice(0));
      return runWorkerTask({ type: 'decompile', midiBytes: copy }, [copy.buffer]).then(function (data) {
        if (!data.ok) throw new Error(data.error || 'MIDI import failed.');
        return data;
      }).catch(function (err) {
        if (err && err.wasmInitFailed) {
          return request('/api/decompile', {
            method: 'POST',
            headers: { 'Content-Type': 'audio/midi' },
            body: arrayBuffer
          }).then(function (res) {
            if (!res.ok) return errorFrom(res).then(function (e) { throw e; });
            return res.json();
          });
        }
        throw err;
      });
    }
    return request('/api/decompile', {
      method: 'POST',
      headers: { 'Content-Type': 'audio/midi' },
      body: arrayBuffer
    }).then(function (res) {
      if (!res.ok) return errorFrom(res).then(function (e) { throw e; });
      return res.json();
    });
  }

  function isDark() {
    return !!(darkMq && darkMq.matches);
  }

  // ——— Helpers ———
  function showToast(msg, kind, sticky) {
    clearTimeout(toastTimer);
    if (!els.toast) return;
    els.toast.textContent = msg || '';
    els.toast.className = 'fn-toast' + (kind ? ' fn-toast-' + kind : '') + (msg ? ' is-visible' : '');
    if (msg && !sticky) {
      toastTimer = setTimeout(function () {
        els.toast.classList.remove('is-visible');
      }, 3600);
    }
  }

  function sourceNow() {
    return els.source.value.replace(/\r\n?/g, '\n');
  }

  function bpmOverrideNow() {
    var raw = els.bpm.value.trim();
    if (!raw) return null;
    var n = Number(raw);
    return Number.isInteger(n) ? n : NaN;
  }

  function compileKey(src, bpm) {
    return (bpm === null ? 'auto' : String(bpm)) + '\0' + src;
  }

  function b64ToUint8(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function request(path, options) {
    var controller = options && options.signal ? null : (window.AbortController ? new AbortController() : null);
    var timer = controller ? setTimeout(function () { controller.abort(); }, API_TIMEOUT) : null;
    options = options || {};
    if (controller) options.signal = controller.signal;
    return fetch(api + path, options).finally(function () { if (timer) clearTimeout(timer); });
  }

  function errorFrom(res) {
    return res.json().then(function (body) {
      var e = new Error((body && body.error) || 'Request failed (' + res.status + ')');
      e.line = body && body.line;
      return e;
    }, function () {
      return new Error('Request failed (' + res.status + ')');
    });
  }

  function saveDraft() {
    try { localStorage.setItem(DRAFT_KEY, els.source.value); } catch (_) { /* ignore */ }
  }

  function secondsFromBeat(beat) {
    return Math.max(0, beat) * 60.0 / Math.max(20, state.bpm || 120);
  }

  function beatFromSeconds(sec) {
    return Math.max(0, sec) * (state.bpm || 120) / 60.0;
  }

  // ——— Canvas Views ———
  function queueDraw() {
    if (drawQueued || destroyed) return;
    drawQueued = true;
    requestAnimationFrame(function () {
      drawQueued = false;
      if (destroyed) return;
      renderCanvases();
    });
  }

  function renderCanvases() {
    var dark = isDark();
    if (state.viewMode !== 'staff') {
      prView.mutedMask = state.mutedMask;
      prView.hiddenMask = state.hiddenMask;
      prView.playheadBeat = state.playheadBeat;
      prView.isPlaying = state.playing;
      prView.highlightedSourceLine = state.activeLine;
      prView.showVelocityLane = state.showVelocity;
      prView.draw(dark);
    }
    if (state.viewMode !== 'pianoroll') {
      staffView.mutedMask = state.mutedMask;
      staffView.hiddenMask = state.hiddenMask;
      staffView.playheadBeat = state.playheadBeat;
      staffView.isPlaying = state.playing;
      staffView.highlightedSourceLine = state.activeLine;
      staffView.draw(dark);
    }
  }

  function makeViewCallbacks(sourceName) {
    return {
      onSeek: function (beat) {
        seekToBeat(beat);
      },
      onSelectSource: function (line, col) {
        jumpToLineCol(line, col);
      },
      onAudition: function (ch, midi, vel) {
        auditionNote(ch, midi, vel);
      },
      onHoverInfo: function (text) {
        els.hoverInfo.textContent = text || DEFAULT_HINT;
      },
      onScrollZoom: function (scrollBeat, ppb) {
        if (scrollSyncing) return;
        scrollSyncing = true;
        if (sourceName !== 'pr') prView.setScroll(scrollBeat, ppb, false);
        if (sourceName !== 'staff') staffView.setScroll(scrollBeat, ppb, false);
        els.zoomSlider.value = String(Math.round(ppb));
        scrollSyncing = false;
        queueDraw();
      },
      onRequestDraw: queueDraw
    };
  }

  var prView = new Views.PianoRollView(els.prCanvas, makeViewCallbacks('pr'));
  var staffView = new Views.StaffView(els.staffCanvas, makeViewCallbacks('staff'));

  function updateLCD() {
    var pos = Core.lcdPosition(state.score, state.playheadBeat);
    els.lcd.textContent = pos.text;
  }

  // ——— Editor Rendering & Sync ———
  var cachedLineCount = 0;
  function updateEditorVisuals() {
    var src = els.source.value;
    els.highlightPre.innerHTML = Core.highlightToHtml(src);
    var lines = src.split('\n');
    if (lines.length !== cachedLineCount) {
      cachedLineCount = lines.length;
      var nums = [];
      for (var i = 1; i <= lines.length; i++) nums.push(i);
      els.gutter.textContent = nums.join('\n');
    }
    updateCaretMetrics();
  }

  function getLineHeightPx() {
    var lh = parseFloat(getComputedStyle(els.source).lineHeight);
    return lh || 21;
  }

  function updateLineBands() {
    var lh = getLineHeightPx();
    var padTop = parseFloat(getComputedStyle(els.source).paddingTop) || 10;
    var scrollTop = els.source.scrollTop;
    if (els.activeLineBg) {
      var topA = padTop + (state.activeLine - 1) * lh - scrollTop;
      els.activeLineBg.style.transform = 'translateY(' + topA + 'px)';
      els.activeLineBg.style.height = lh + 'px';
    }
    if (els.errorLineBg) {
      if (state.errorLine > 0) {
        var topE = padTop + (state.errorLine - 1) * lh - scrollTop;
        els.errorLineBg.hidden = false;
        els.errorLineBg.style.transform = 'translateY(' + topE + 'px)';
        els.errorLineBg.style.height = lh + 'px';
      } else {
        els.errorLineBg.hidden = true;
      }
    }
  }

  function syncEditorScroll() {
    els.highlightPre.scrollTop = els.source.scrollTop;
    els.highlightPre.scrollLeft = els.source.scrollLeft;
    els.gutter.scrollTop = els.source.scrollTop;
    updateLineBands();
  }

  function updateCaretMetrics() {
    var pos = els.source.selectionStart || 0;
    var before = els.source.value.slice(0, pos);
    var lastNl = before.lastIndexOf('\n');
    var line = 1;
    for (var i = 0; i < before.length; i++) if (before.charCodeAt(i) === 10) line++;
    var col = pos - lastNl;
    var changed = line !== state.activeLine;
    state.activeLine = line;
    state.activeCol = col;
    els.cursorPos.textContent = 'Ln ' + line + ', Col ' + col;
    updateLineBands();
    if (changed) queueDraw();
  }

  function jumpToLineCol(line, col) {
    var lines = els.source.value.split('\n');
    if (!line || line < 1) return;
    line = Math.min(line, lines.length);
    var offset = 0;
    for (var i = 0; i < line - 1; i++) offset += lines[i].length + 1;
    var lineLen = lines[line - 1].length;
    var c = Math.max(0, Math.min(lineLen, (col || 1) - 1));
    els.source.focus();
    els.source.setSelectionRange(offset + c, offset + Math.min(lineLen, c + 4));
    var lh = getLineHeightPx();
    var targetScroll = Math.max(0, (line - 4) * lh);
    els.source.scrollTop = targetScroll;
    syncEditorScroll();
    updateCaretMetrics();
  }

  function setError(message, line) {
    state.errorLine = line || 0;
    updateLineBands();
    if (message) {
      els.errorBar.hidden = false;
      els.errorBar.textContent = (line ? 'Line ' + line + ': ' : '') + message;
      els.errorBar.dataset.line = String(line || 0);
      els.compileStatus.textContent = 'Error';
      els.compileStatus.className = 'fn-badge fn-badge-err';
    } else {
      els.errorBar.hidden = true;
      els.errorBar.textContent = '';
    }
  }

  // ——— Track Bar ———
  function renderTrackBar() {
    var tracks = (state.score && state.score.tracks) || [];
    if (!tracks.length) {
      els.trackBar.innerHTML = '<span class="fn-track-empty">No tracks yet</span>';
      return;
    }
    var dark = isDark();
    els.trackBar.innerHTML = '';
    tracks.forEach(function (tr) {
      var ch = tr.channel;
      var bit = 1 << (ch & 15);
      var isMuted = (state.mutedMask & bit) !== 0;
      var isHidden = (state.hiddenMask & bit) !== 0;
      var isSoloed = state.soloChannel === ch;
      var c = Core.channelColor(ch, dark);
      var cBg = Core.channelColor(ch, dark, isMuted ? 0.08 : 0.16);
      var cBorder = Core.channelColor(ch, dark, isMuted ? 0.35 : 0.58);

      var chip = document.createElement('div');
      chip.className = 'fn-track-chip' + (isHidden ? ' is-hidden' : '') + (isMuted ? ' is-muted' : '');
      if (!isHidden) {
        chip.style.backgroundColor = cBg;
        chip.style.borderColor = cBorder;
      }
      chip.title = 'Click to hide/show track \u00B7 Alt+Click to solo (' + tr.note_count + ' notes)';

      var dot = document.createElement('span');
      dot.className = 'fn-track-dot';
      dot.style.backgroundColor = isHidden ? '' : c;

      var nameEl = document.createElement('span');
      nameEl.className = 'fn-track-name';
      nameEl.textContent = tr.name;

      var muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = 'fn-track-btn fn-track-mute' + (isMuted ? ' is-on' : '');
      muteBtn.textContent = 'M';
      muteBtn.title = isMuted ? 'Unmute track' : 'Mute track';
      muteBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleTrackMute(ch);
      });

      var soloBtn = document.createElement('button');
      soloBtn.type = 'button';
      soloBtn.className = 'fn-track-btn fn-track-solo' + (isSoloed ? ' is-on' : '');
      soloBtn.textContent = 'S';
      soloBtn.title = isSoloed ? 'Unsolo track' : 'Solo track';
      if (isSoloed) soloBtn.style.backgroundColor = c;
      soloBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleTrackSolo(ch);
      });

      chip.addEventListener('click', function (e) {
        if (e.altKey) toggleTrackSolo(ch);
        else toggleTrackVisibility(ch);
      });

      chip.appendChild(dot);
      chip.appendChild(nameEl);
      chip.appendChild(muteBtn);
      chip.appendChild(soloBtn);
      els.trackBar.appendChild(chip);
    });
  }

  function applyChannelMutesToSynth() {
    if (!player || !player.synth || !player.synth.midiChannels) return;
    for (var ch = 0; ch < Math.min(16, player.synth.midiChannels.length); ch++) {
      var muted = (state.mutedMask & (1 << ch)) !== 0;
      try {
        player.synth.midiChannels[ch].setSystemParameter('isMuted', muted);
      } catch (_) { /* ignore */ }
    }
  }

  function toggleTrackMute(ch) {
    state.soloChannel = -1;
    state.mutedMask ^= (1 << (ch & 15));
    applyChannelMutesToSynth();
    renderTrackBar();
    queueDraw();
  }

  function toggleTrackSolo(ch) {
    var tracks = (state.score && state.score.tracks) || [];
    if (state.soloChannel === ch) {
      state.soloChannel = -1;
      state.mutedMask = state.preSoloMutedMask;
    } else {
      if (state.soloChannel === -1) state.preSoloMutedMask = state.mutedMask;
      state.soloChannel = ch;
      var mask = 0;
      for (var i = 0; i < tracks.length; i++) {
        if (tracks[i].channel !== ch) mask |= (1 << (tracks[i].channel & 15));
      }
      state.mutedMask = mask;
    }
    applyChannelMutesToSynth();
    renderTrackBar();
    queueDraw();
  }

  function toggleTrackVisibility(ch) {
    state.hiddenMask ^= (1 << (ch & 15));
    renderTrackBar();
    queueDraw();
  }

  // ——— Compile / Preview ———
  function applyCompiledResult(data, key, refit) {
    state.lastKey = key;
    state.bpm = data.bpm || 120;
    if (data.midi_b64) {
      state.midiBytes = b64ToUint8(data.midi_b64);
    }
    if (data.score) {
      state.score = data.score;
      prView.setScore(state.score, refit);
      staffView.setScore(state.score, refit);
    }
    setError('', 0);
    var nNotes = state.score ? (state.score.notes ? state.score.notes.length : 0) : 0;
    var nTracks = state.score ? (state.score.tracks ? state.score.tracks.length : 0) : 0;
    var msTag = typeof data._compileMs === 'number' ? ' \u00B7 ' + Math.round(data._compileMs) + 'ms' : '';
    els.compileStatus.textContent = nNotes + ' notes \u00B7 ' + nTracks + (nTracks === 1 ? ' track' : ' tracks') + msTag;
    els.compileStatus.className = 'fn-badge fn-badge-ok';
    els.exportMidi.disabled = !state.midiBytes;
    els.exportMod.disabled = false;
    els.share.disabled = false;
    renderTrackBar();
    updateLCD();
    queueDraw();
  }

  function runPreview(force, refit) {
    var src = sourceNow();
    var bpm = bpmOverrideNow();
    if (!src.trim()) {
      setError('Write a score first.', 0);
      return Promise.reject(new Error('Write a score first.'));
    }
    if (Number.isNaN(bpm) || (bpm !== null && (bpm < 20 || bpm > 400))) {
      setError('Tempo must be a whole number from 20 to 400, or blank.', 0);
      return Promise.reject(new Error('Invalid tempo'));
    }
    var key = compileKey(src, bpm);
    if (!force && state.lastKey === key && state.score && state.midiBytes) {
      return Promise.resolve();
    }

    if (previewAbort) previewAbort.abort();
    previewAbort = window.AbortController ? new AbortController() : null;
    if (wasmDisabled) {
      els.compileStatus.textContent = 'Compiling\u2026';
      els.compileStatus.className = 'fn-badge';
    }

    var myAbort = previewAbort;
    var mySeq = ++compileSeq;

    return compileLocalOrRemote(src, bpm, 'full', myAbort ? myAbort.signal : undefined).then(function (data) {
      if (destroyed || mySeq !== compileSeq) return;
      var wasFirst = !state.score;
      applyCompiledResult(data, key, refit || wasFirst);
      // If user edited while playing, reload song smoothly at current beat
      if (state.playing && player && state.midiBytes) {
        loadMidiIntoSequencer(state.playheadBeat, true);
      }
    }).catch(function (e) {
      if (destroyed || mySeq !== compileSeq) return;
      if (e && e.name === 'AbortError') return;
      setError((e && e.message) || 'Compilation failed.', e && e.line);
      throw e;
    });
  }
  var compileSeq = 0;

  function scheduleAutoCompile() {
    clearTimeout(debounceTimer);
    if (!state.autoCompile) return;
    debounceTimer = setTimeout(function () {
      runPreview(false, false).catch(function () { /* shown in errorBar */ });
    }, DEBOUNCE_MS);
  }

  // ——— Audio / SpessaSynth / Web MIDI ———
  function loadSoundFont(onProgress) {
    return fetch(api + SOUNDFONT).then(function (res) {
      if (!res.ok) throw new Error('Could not load instrument sounds (' + res.status + ').');
      var total = Number(res.headers.get('Content-Length')) || 0;
      if (!res.body || !res.body.getReader) return res.arrayBuffer();
      var reader = res.body.getReader();
      var chunks = [];
      var got = 0;
      return (function pump() {
        return reader.read().then(function (r) {
          if (r.done) {
            var out = new Uint8Array(got);
            var off = 0;
            for (var i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].length; }
            return out.buffer;
          }
          chunks.push(r.value);
          got += r.value.length;
          onProgress(got, total);
          return pump();
        });
      })();
    });
  }

  function ensurePlayer(customSfBuffer) {
    if (player) {
      if (customSfBuffer) {
        return player.synth.soundBankManager.addSoundBank(customSfBuffer, 'main').then(function () {
          return player;
        });
      }
      return Promise.resolve(player);
    }
    if (playerPromise) return playerPromise;

    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx || !window.AudioWorkletNode) {
      return Promise.reject(new Error('This browser cannot run Web AudioWorklet synth. You can still export MIDI.'));
    }
    var ctx = new Ctx();
    var lib;

    playerPromise = Promise.all([
      import('/js/vendor/spessasynth.js'),
      ctx.audioWorklet.addModule('/js/vendor/spessasynth_processor.min.js')
    ]).then(function (r) {
      lib = r[0];
      if (customSfBuffer) return customSfBuffer;
      return loadSoundFont(function (got, total) {
        var mb = function (n) { return (n / 1048576).toFixed(0); };
        showToast('Loading SoundFont\u2026 ' + mb(got) + (total ? ' / ' + mb(total) : '') + ' MB (cached after first load)', null, true);
      });
    }).then(function (sf) {
      showToast('Preparing synthesizer\u2026', null, true);
      var synth = new lib.WorkletSynthesizer(ctx);
      synth.connect(ctx.destination);
      return synth.soundBankManager.addSoundBank(sf, 'main').then(function () {
        return synth.isReady;
      }).then(function () {
        var seq = new lib.Sequencer(synth);
        seq.loopCount = state.looping ? Infinity : 0;
        seq.eventHandler.addEvent('songEnded', 'flownote-daw', onSongEnded);
        player = { ctx: ctx, synth: synth, seq: seq, lib: lib };
        applyChannelMutesToSynth();
        if (state.outputMode === 'midi' && state.selectedMidiPort) {
          seq.connectMIDIOutput(state.selectedMidiPort);
        }
        showToast(state.customSfName ? 'Loaded SoundFont: ' + state.customSfName : 'SoundFont ready', 'ok');
        return player;
      });
    }).catch(function (e) {
      playerPromise = null;
      try { ctx.close(); } catch (_) { /* ignore */ }
      throw e;
    });

    return playerPromise;
  }

  function loadMidiIntoSequencer(startBeat, autoplay) {
    if (!player || !state.midiBytes) return;
    player.seq.loadNewSongList([{ binary: state.midiBytes.slice(0).buffer, fileName: 'score.mid' }]);
    player.seq.loopCount = state.looping ? Infinity : 0;
    state.midiLoadedKey = state.lastKey;
    var sec = secondsFromBeat(startBeat);
    if (sec > 0) player.seq.currentTime = sec;
    applyChannelMutesToSynth();
    if (autoplay) player.seq.play();
  }

  function onSongEnded() {
    if (state.looping) return;
    state.playing = false;
    stopPlayheadLoop();
    state.playheadBeat = 0;
    updateTransportUI();
    updateLCD();
    queueDraw();
  }

  function startPlayheadLoop() {
    stopPlayheadLoop();
    function tick() {
      if (destroyed || !state.playing) return;
      if (player) {
        var t = player.seq.currentHighResolutionTime;
        if (typeof t !== 'number' || isNaN(t)) t = player.seq.currentTime || 0;
        var totalBeats = (state.score && state.score.total_beats) || 0;
        var b = beatFromSeconds(t);
        if (totalBeats > 0 && state.looping) b = b % totalBeats;
        state.playheadBeat = Math.max(0, b);
        if (state.followPlayhead) {
          if (state.viewMode !== 'staff') prView.ensurePlayheadVisible();
          else staffView.ensurePlayheadVisible();
        }
        updateLCD();
        renderCanvases();
      }
      rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);
  }

  function stopPlayheadLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function updateTransportUI() {
    els.play.textContent = state.playing ? '\u23F8 Pause' : '\u25B6 Play';
    els.play.classList.toggle('is-active', state.playing);
    els.loop.classList.toggle('is-active', state.looping);
    els.loop.setAttribute('aria-pressed', String(state.looping));
    els.follow.classList.toggle('is-active', state.followPlayhead);
    els.follow.setAttribute('aria-pressed', String(state.followPlayhead));
  }

  function togglePlayPause() {
    if (state.playing) {
      state.playing = false;
      stopPlayheadLoop();
      if (player) {
        player.seq.pause();
        player.synth.stopAll(false);
      }
      updateTransportUI();
      queueDraw();
      return;
    }

    // Start player init immediately inside user gesture
    var pAudio = ensurePlayer();
    pAudio.catch(function () { /* handled below */ });

    var pPreview = runPreview(false, false);

    Promise.all([pPreview, pAudio]).then(function (res) {
      var p = res[1];
      if (!p || !state.midiBytes) return;
      return p.ctx.resume().then(function () {
        var total = (state.score && state.score.total_beats) || 0;
        if (total > 0 && state.playheadBeat >= total - 0.05) {
          state.playheadBeat = 0;
        }
        if (state.midiLoadedKey !== state.lastKey) {
          loadMidiIntoSequencer(state.playheadBeat, true);
        } else {
          p.seq.loopCount = state.looping ? Infinity : 0;
          p.seq.currentTime = secondsFromBeat(state.playheadBeat);
          applyChannelMutesToSynth();
          p.seq.play();
        }
        state.playing = true;
        updateTransportUI();
        startPlayheadLoop();
      });
    }).catch(function (e) {
      if (e && e.name === 'AbortError') return;
      showToast((e && e.message) || 'Could not start playback.', 'error', true);
    });
  }

  function stopPlayback() {
    state.playing = false;
    stopPlayheadLoop();
    if (player) {
      player.seq.pause();
      player.synth.stopAll(true);
      player.seq.currentTime = 0;
    }
    state.playheadBeat = 0;
    updateTransportUI();
    updateLCD();
    queueDraw();
  }

  function seekToBeat(beat) {
    var total = (state.score && state.score.total_beats) || 0;
    state.playheadBeat = Math.max(0, total > 0 ? Math.min(total, beat) : beat);
    if (player && state.midiLoadedKey === state.lastKey) {
      player.seq.currentTime = secondsFromBeat(state.playheadBeat);
    }
    updateLCD();
    queueDraw();
  }

  // Instant audition: uses SpessaSynth if loaded, else ultra-light Web Audio synth
  function auditionNote(ch, midi, vel) {
    vel = Math.max(20, Math.min(127, vel || 96));
    if (player && player.ctx && player.synth) {
      player.ctx.resume();
      if (state.score && state.score.tracks && ch !== 9) {
        for (var i = 0; i < state.score.tracks.length; i++) {
          if (state.score.tracks[i].channel === ch && state.score.tracks[i].program >= 0) {
            player.synth.programChange(ch, state.score.tracks[i].program);
            break;
          }
        }
      }
      player.synth.noteOn(ch, midi, vel);
      setTimeout(function () {
        if (player && player.synth) player.synth.noteOff(ch, midi);
      }, 300);
      return;
    }

    // Zero-latency fallback preview before SoundFont is downloaded
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!quickAudioCtx) quickAudioCtx = new Ctx();
      if (quickAudioCtx.state === 'suspended') quickAudioCtx.resume();
      var now = quickAudioCtx.currentTime;
      var gain = quickAudioCtx.createGain();
      var amp = (vel / 127) * 0.16;
      gain.gain.setValueAtTime(amp, now);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + (ch === 9 ? 0.12 : 0.32));
      gain.connect(quickAudioCtx.destination);
      var osc = quickAudioCtx.createOscillator();
      if (ch === 9) {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(midi <= 37 ? 130 : 320, now);
        osc.frequency.exponentialRampToValueAtTime(40, now + 0.1);
      } else {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(440 * Math.pow(2, (midi - 69) / 12), now);
      }
      osc.connect(gain);
      osc.start(now);
      osc.stop(now + (ch === 9 ? 0.13 : 0.34));
    } catch (_) { /* ignore */ }
  }

  // ——— Web MIDI Output ———
  function initWebMidiIfRequested() {
    if (!navigator.requestMIDIAccess) {
      showToast('Web MIDI is not supported in this browser.', 'error');
      els.outputMode.value = 'synth';
      state.outputMode = 'synth';
      return;
    }
    navigator.requestMIDIAccess().then(function (access) {
      state.midiAccess = access;
      refreshMidiPorts();
      access.onstatechange = refreshMidiPorts;
    }).catch(function () {
      showToast('Web MIDI access was denied.', 'error');
      els.outputMode.value = 'synth';
      state.outputMode = 'synth';
    });
  }

  function refreshMidiPorts() {
    if (!state.midiAccess) return;
    state.midiOutputs = Array.from(state.midiAccess.outputs.values());
    els.midiPort.innerHTML = '';
    if (!state.midiOutputs.length) {
      els.midiPort.innerHTML = '<option value="">No MIDI outputs</option>';
      state.selectedMidiPort = null;
    } else {
      state.midiOutputs.forEach(function (port, idx) {
        var opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = port.name || ('MIDI Port ' + (idx + 1));
        els.midiPort.appendChild(opt);
      });
      state.selectedMidiPort = state.midiOutputs[0];
    }
    els.midiPort.hidden = state.outputMode !== 'midi';
    if (player && player.seq) {
      player.seq.connectMIDIOutput(state.outputMode === 'midi' ? state.selectedMidiPort : undefined);
    }
  }

  // ——— View Modes & Resizable Splitters ———
  function setViewMode(mode) {
    state.viewMode = mode;
    els.viewBtns.forEach(function (btn) {
      var active = btn.getAttribute('data-fn-view') === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    els.prWrap.hidden = mode === 'staff';
    els.staffWrap.hidden = mode === 'pianoroll';
    els.musicSplitter.hidden = mode !== 'split';
    els.velBtn.disabled = mode === 'staff';
    if (mode === 'split') {
      if (!els.prWrap.style.flexBasis) {
        els.prWrap.style.flex = '0 0 56%';
        els.staffWrap.style.flex = '1 1 44%';
      }
    } else {
      els.prWrap.style.flex = '1 1 100%';
      els.staffWrap.style.flex = '1 1 100%';
    }
    queueDraw();
  }

  function wireSplitter(splitter, isHorizontal, firstEl, containerEl, minA, minB) {
    splitter.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      splitter.setPointerCapture(e.pointerId);
      splitter.classList.add('is-dragging');
      function onMove(ev) {
        var rect = containerEl.getBoundingClientRect();
        if (isHorizontal) {
          var x = ev.clientX - rect.left;
          var clamped = Math.max(minA, Math.min(rect.width - minB, x));
          var pct = (clamped / Math.max(1, rect.width)) * 100;
          firstEl.style.flex = '0 0 ' + pct.toFixed(2) + '%';
        } else {
          var y = ev.clientY - rect.top;
          var clampedY = Math.max(minA, Math.min(rect.height - minB, y));
          var pctY = (clampedY / Math.max(1, rect.height)) * 100;
          firstEl.style.flex = '0 0 ' + pctY.toFixed(2) + '%';
        }
        queueDraw();
      }
      function onUp() {
        splitter.classList.remove('is-dragging');
        splitter.removeEventListener('pointermove', onMove);
        splitter.removeEventListener('pointerup', onUp);
        splitter.removeEventListener('pointercancel', onUp);
      }
      splitter.addEventListener('pointermove', onMove);
      splitter.addEventListener('pointerup', onUp);
      splitter.addEventListener('pointercancel', onUp);
    });
  }

  // ——— Import / Export / Share ———
  function triggerBlobDownload(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function exportMidi(mode) {
    if (mode === 'full' && state.midiBytes && state.lastKey === compileKey(sourceNow(), bpmOverrideNow())) {
      triggerBlobDownload(new Blob([state.midiBytes], { type: 'audio/midi' }), 'flownote.mid');
      showToast('Downloaded flownote.mid', 'ok');
      return;
    }
    var src = sourceNow();
    var bpm = bpmOverrideNow();
    if (!src.trim() || Number.isNaN(bpm)) return;
    showToast('Exporting ' + mode + ' MIDI\u2026', null, true);
    compileLocalOrRemote(src, bpm, mode).then(function (data) {
      var bytes = b64ToUint8(data.midi_b64);
      triggerBlobDownload(new Blob([bytes], { type: 'audio/midi' }), mode === 'modular' ? 'flownote-modular.mid' : 'flownote.mid');
      showToast('Downloaded ' + (mode === 'modular' ? 'flownote-modular.mid' : 'flownote.mid'), 'ok');
    }).catch(function (e) {
      showToast((e && e.message) || 'Export failed.', 'error');
    });
  }

  function encodeHashShare(source, bpm) {
    var payload = JSON.stringify(bpm !== null ? { s: source, b: bpm } : { s: source });
    var bytes = new TextEncoder().encode(payload);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodeHashShare(token) {
    var b64 = token.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function copyUrlToClipboard(url, okMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () {
        showToast(okMsg, 'ok');
      }, function () {
        showToast(url, null, true);
      });
    } else {
      showToast(url, null, true);
    }
  }

  function shareScore() {
    var src = sourceNow();
    var bpm = bpmOverrideNow();
    if (!src.trim() || Number.isNaN(bpm)) return;
    els.share.disabled = true;
    showToast('Creating 24-hour share link\u2026', null, true);
    var body = { source: src };
    if (bpm !== null) body.bpm = bpm;
    request('/api/share', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      if (!res.ok) return errorFrom(res).then(function (e) { throw e; });
      return res.json();
    }).then(function (info) {
      state.lastShareId = info.id;
      var cleanPath = location.pathname.replace(/\.html$/, '');
      var url = location.origin + cleanPath + '?s=' + encodeURIComponent(info.id);
      try { history.replaceState(null, '', location.pathname + '?s=' + encodeURIComponent(info.id)); } catch (_) { /* ignore */ }
      copyUrlToClipboard(url, 'Short share link copied (valid 24 hours).');
    }).catch(function () {
      // Offline / server fallback: self-contained URL hash link
      try {
        var cleanPath = location.pathname.replace(/\.html$/, '');
        var hashUrl = location.origin + cleanPath + '#code=' + encodeHashShare(src, bpm);
        copyUrlToClipboard(hashUrl, 'Self-contained share link copied.');
      } catch (e) {
        showToast((e && e.message) || 'Could not create link.', 'error');
      }
    }).finally(function () {
      els.share.disabled = false;
    });
  }

  function handleImportedFile(file) {
    if (!file) return;
    var name = (file.name || '').toLowerCase();
    if (name.endsWith('.fn') || name.endsWith('.txt')) {
      file.text().then(function (txt) {
        loadSourceText(txt, true);
        showToast('Opened ' + file.name, 'ok');
      });
    } else if (name.endsWith('.mid') || name.endsWith('.midi')) {
      showToast('Decompiling ' + file.name + '\u2026', null, true);
      file.arrayBuffer().then(function (buf) {
        return decompileLocalOrRemote(buf);
      }).then(function (data) {
        loadSourceText(data.source, true);
        showToast('Imported MIDI: ' + file.name, 'ok');
      }).catch(function (e) {
        showToast((e && e.message) || 'MIDI import failed.', 'error', true);
      });
    } else if (name.endsWith('.sf2') || name.endsWith('.sf3')) {
      state.customSfName = file.name;
      showToast('Loading SoundFont ' + file.name + '\u2026', null, true);
      file.arrayBuffer().then(function (buf) {
        return ensurePlayer(buf);
      }).then(function () {
        showToast('Using SoundFont: ' + file.name, 'ok');
      }).catch(function (e) {
        showToast((e && e.message) || 'Could not load SoundFont.', 'error', true);
      });
    } else {
      showToast('Supported files: .fn, .mid, .midi, .sf2, .sf3', 'error');
    }
  }

  function loadSourceText(text, refit) {
    stopPlayback();
    state.mutedMask = 0;
    state.hiddenMask = 0;
    state.soloChannel = -1;
    els.source.value = text;
    els.bpm.value = '';
    saveDraft();
    updateEditorVisuals();
    runPreview(true, refit !== false).catch(function () { /* shown in errorBar */ });
  }

  function loadSharedScore(id) {
    showToast('Loading shared score\u2026', null, true);
    request('/api/score/' + encodeURIComponent(id)).then(function (res) {
      if (res.status === 404) throw new Error('That link has expired (links last 24 hours).');
      if (!res.ok) return errorFrom(res).then(function (e) { throw e; });
      return res.json();
    }).then(function (data) {
      els.source.value = data.source;
      els.bpm.value = (data.mode === 'share' && data.bpm) ? String(data.bpm) : '';
      saveDraft();
      updateEditorVisuals();
      if (data.score) {
        state.score = data.score;
        state.bpm = data.bpm || 120;
        prView.setScore(state.score, true);
        staffView.setScore(state.score, true);
        renderTrackBar();
        updateLCD();
        queueDraw();
      }
      runPreview(true, true).then(function () {
        showToast('Loaded shared score.', 'ok');
      }).catch(function () {});
    }).catch(function (e) {
      showToast((e && e.message) || 'Could not load shared score.', 'error', true);
    });
  }

  // ——— Event Wiring ———
  els.play.addEventListener('click', togglePlayPause);
  els.stop.addEventListener('click', stopPlayback);
  els.loop.addEventListener('click', function () {
    state.looping = !state.looping;
    if (player && player.seq) player.seq.loopCount = state.looping ? Infinity : 0;
    updateTransportUI();
  });
  els.follow.addEventListener('click', function () {
    state.followPlayhead = !state.followPlayhead;
    updateTransportUI();
  });

  els.bpm.addEventListener('input', function () {
    scheduleAutoCompile();
  });

  els.preset.addEventListener('change', function () {
    var id = els.preset.value;
    if (!id) return;
    for (var i = 0; i < Core.EXAMPLES.length; i++) {
      if (Core.EXAMPLES[i].id === id) {
        loadSourceText(Core.EXAMPLES[i].source, true);
        showToast('Loaded preset: ' + Core.EXAMPLES[i].title, 'ok');
        break;
      }
    }
    els.preset.value = '';
  });

  els.viewBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      setViewMode(btn.getAttribute('data-fn-view'));
    });
  });

  if (els.outputMode) {
    if (!navigator.requestMIDIAccess) {
      var midiOpt = els.outputMode.querySelector('option[value="midi"]');
      if (midiOpt) midiOpt.disabled = true;
    }
    els.outputMode.addEventListener('change', function () {
      state.outputMode = els.outputMode.value;
      if (state.outputMode === 'midi') {
        initWebMidiIfRequested();
      } else {
        els.midiPort.hidden = true;
        if (player && player.seq) player.seq.connectMIDIOutput(undefined);
      }
    });
  }

  if (els.midiPort) {
    els.midiPort.addEventListener('change', function () {
      var idx = Number(els.midiPort.value);
      state.selectedMidiPort = state.midiOutputs[idx] || null;
      if (player && player.seq && state.outputMode === 'midi') {
        player.seq.connectMIDIOutput(state.selectedMidiPort || undefined);
      }
    });
  }

  els.importBtn.addEventListener('click', function () { els.importFile.click(); });
  els.importFile.addEventListener('change', function () {
    if (els.importFile.files && els.importFile.files[0]) {
      handleImportedFile(els.importFile.files[0]);
      els.importFile.value = '';
    }
  });

  els.exportMidi.addEventListener('click', function () { exportMidi('full'); });
  els.exportMod.addEventListener('click', function () { exportMidi('modular'); });
  els.exportFn.addEventListener('click', function () {
    triggerBlobDownload(new Blob([sourceNow()], { type: 'text/plain;charset=utf-8' }), 'score.fn');
    showToast('Downloaded score.fn', 'ok');
  });
  els.share.addEventListener('click', shareScore);

  els.refToggle.addEventListener('click', function () {
    els.refDrawer.hidden = !els.refDrawer.hidden;
    els.refToggle.classList.toggle('is-active', !els.refDrawer.hidden);
  });
  els.refClose.addEventListener('click', function () {
    els.refDrawer.hidden = true;
    els.refToggle.classList.remove('is-active');
  });

  // Editor events
  els.source.addEventListener('input', function () {
    saveDraft();
    updateEditorVisuals();
    scheduleAutoCompile();
  });
  els.source.addEventListener('scroll', syncEditorScroll);
  els.source.addEventListener('click', updateCaretMetrics);
  els.source.addEventListener('keyup', updateCaretMetrics);
  els.source.addEventListener('keydown', function (e) {
    if (e.key === 'Tab') {
      e.preventDefault();
      var start = els.source.selectionStart;
      var end = els.source.selectionEnd;
      var val = els.source.value;
      els.source.value = val.slice(0, start) + '  ' + val.slice(end);
      els.source.selectionStart = els.source.selectionEnd = start + 2;
      saveDraft();
      updateEditorVisuals();
      scheduleAutoCompile();
    }
  });

  els.errorBar.addEventListener('click', function () {
    var ln = Number(els.errorBar.dataset.line || 0);
    if (ln > 0) jumpToLineCol(ln, 1);
  });

  els.wrapToggle.addEventListener('click', function () {
    state.wordWrap = !state.wordWrap;
    els.editorPane.classList.toggle('fn-wrap', state.wordWrap);
    els.wrapToggle.classList.toggle('is-active', state.wordWrap);
    syncEditorScroll();
  });

  els.autoToggle.addEventListener('click', function () {
    state.autoCompile = !state.autoCompile;
    els.autoToggle.classList.toggle('is-active', state.autoCompile);
    if (state.autoCompile) runPreview(false, false).catch(function () {});
  });

  els.compileBtn.addEventListener('click', function () {
    runPreview(true, false).then(function () { showToast('Compiled', 'ok'); }).catch(function () {});
  });

  // Music status bar controls
  els.velBtn.addEventListener('click', function () {
    state.showVelocity = !state.showVelocity;
    els.velBtn.classList.toggle('is-active', state.showVelocity);
    queueDraw();
  });

  els.fitBtn.addEventListener('click', function () {
    prView.fitScore(true);
    staffView.fitScore(false);
    queueDraw();
  });

  els.zoomSlider.addEventListener('input', function () {
    var ppb = Number(els.zoomSlider.value);
    prView.setScroll(prView.scrollBeat, ppb, false);
    staffView.setScroll(staffView.scrollBeat, ppb, false);
    queueDraw();
  });

  // Splitters
  wireSplitter(els.mainSplitter, true, els.editorPane, els.workspace, 260, 320);
  wireSplitter(els.musicSplitter, false, els.prWrap, els.musicContainer, 120, 120);

  // Drag & drop files anywhere on the app
  var dragDepth = 0;
  app.addEventListener('dragenter', function (e) {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') !== -1) {
      e.preventDefault();
      dragDepth++;
      els.dropOverlay.hidden = false;
    }
  });
  app.addEventListener('dragover', function (e) {
    if (dragDepth > 0) e.preventDefault();
  });
  app.addEventListener('dragleave', function () {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.dropOverlay.hidden = true;
  });
  app.addEventListener('drop', function (e) {
    e.preventDefault();
    dragDepth = 0;
    els.dropOverlay.hidden = true;
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleImportedFile(e.dataTransfer.files[0]);
    }
  });

  // Global keyboard shortcuts
  function onKeyDown(e) {
    if (destroyed) return;
    var mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === 'Enter') {
      e.preventDefault();
      togglePlayPause();
    } else if (mod && e.key === '.') {
      e.preventDefault();
      stopPlayback();
    } else if (mod && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      els.loop.click();
    } else if (mod && e.key === '1') {
      e.preventDefault();
      setViewMode('pianoroll');
    } else if (mod && e.key === '2') {
      e.preventDefault();
      setViewMode('staff');
    } else if (mod && e.key === '3') {
      e.preventDefault();
      setViewMode('split');
    } else if (e.key === ' ' && document.activeElement !== els.source && document.activeElement !== els.bpm &&
               document.activeElement.tagName !== 'SELECT' && document.activeElement.tagName !== 'BUTTON') {
      e.preventDefault();
      togglePlayPause();
    }
  }
  document.addEventListener('keydown', onKeyDown);

  // Responsive redraw on resize & color-scheme change
  var ro = window.ResizeObserver ? new ResizeObserver(queueDraw) : null;
  if (ro) ro.observe(els.musicContainer);
  window.addEventListener('resize', queueDraw);
  function onThemeChange() { renderTrackBar(); queueDraw(); }
  if (darkMq && darkMq.addEventListener) darkMq.addEventListener('change', onThemeChange);

  // ——— Cleanup on HTMX navigation ———
  function cleanup() {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(debounceTimer);
    clearTimeout(toastTimer);
    if (previewAbort) previewAbort.abort();
    resetWasmWorker();
    stopPlayheadLoop();
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', queueDraw);
    if (ro) ro.disconnect();
    if (darkMq && darkMq.removeEventListener) darkMq.removeEventListener('change', onThemeChange);
    if (player) {
      try { player.seq.pause(); player.synth.stopAll(true); player.ctx.close(); } catch (_) {}
      player = null;
      playerPromise = null;
    }
    if (quickAudioCtx) {
      try { quickAudioCtx.close(); } catch (_) {}
      quickAudioCtx = null;
    }
  }
  window.__flownoteCleanup = cleanup;

  if (window.__flownoteSwap) document.body.removeEventListener('htmx:afterSwap', window.__flownoteSwap);
  window.__flownoteSwap = function () {
    if (document.getElementById('fn-app')) return;
    cleanup();
    document.body.removeEventListener('htmx:afterSwap', window.__flownoteSwap);
    window.__flownoteSwap = null;
  };
  document.body.addEventListener('htmx:afterSwap', window.__flownoteSwap);

  // ——— Initialize ———
  updateTransportUI();
  setViewMode('split');
  els.velBtn.classList.add('is-active');
  els.autoToggle.classList.add('is-active');
  els.hoverInfo.textContent = DEFAULT_HINT;

  var shared = new URLSearchParams(location.search).get('s');
  var hashMatch = location.hash && location.hash.match(/^#code=([A-Za-z0-9_-]+)$/);
  var draft = null;
  try { draft = localStorage.getItem(DRAFT_KEY); } catch (_) {}
  if (shared) {
    loadSharedScore(shared);
  } else if (hashMatch) {
    try {
      var decoded = decodeHashShare(hashMatch[1]);
      els.source.value = decoded.s || Core.EXAMPLES[0].source;
      els.bpm.value = decoded.b ? String(decoded.b) : '';
      updateEditorVisuals();
      runPreview(true, true).then(function () { showToast('Loaded shared score.', 'ok'); }).catch(function () {});
    } catch (_) {
      els.source.value = (draft && draft.trim()) ? draft : Core.EXAMPLES[0].source;
      updateEditorVisuals();
      runPreview(true, true).catch(function () {});
    }
  } else {
    els.source.value = (draft && draft.trim()) ? draft : Core.EXAMPLES[0].source;
    updateEditorVisuals();
    runPreview(true, true).catch(function () {});
  }
  } // end boot()

  window.__flownoteTryBoot = boot;
  boot();
})();
