/**
 * FlowNote Core — theme tokens, syntax highlighter, timeline math, presets.
 * Ported from conductor's cross-platform app/shared core (fn_theme, fn_highlight,
 * fn_timeline, fn_examples). Zero external dependencies.
 */
(function (global) {
  'use strict';

  function rgb(r, g, b, a) {
    return a === undefined ? 'rgb(' + r + ',' + g + ',' + b + ')' : 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
  }

  function withAlpha(arr, alpha) {
    var a = Math.max(0, Math.min(1, alpha));
    return 'rgba(' + arr[0] + ',' + arr[1] + ',' + arr[2] + ',' + a.toFixed(3) + ')';
  }

  var THEME_LIGHT = {
    editorBg: [255, 255, 255],
    panelSurface: [245, 246, 248],
    statusBar: [241, 242, 245],
    hairline: [216, 218, 224],
    errorAccent: [216, 48, 49],
    okAccent: [32, 156, 86],

    prWhiteRow: [250, 250, 252],
    prBlackRow: [240, 242, 247],
    prOctaveLine: [198, 204, 218],
    prBarLine: [196, 201, 214],
    prBeatLine: [224, 227, 235],
    prSubBeatLine: [236, 238, 244],
    prKeyWhite: [252, 252, 252],
    prKeyBlack: [46, 50, 60],
    prKeyBorder: [205, 210, 220],

    staffBg: [250, 248, 243],
    staffLineInk: [148, 144, 134],
    staffNoteInk: [28, 30, 36],
    staffSubtleInk: [115, 118, 128],
    rulerBg: [242, 243, 246],
    rulerText: [92, 97, 110],
    sectionPillBg: [226, 233, 248],
    sectionPillText: [42, 78, 158],

    playhead: [255, 77, 79],
    cursorHalo: [245, 184, 65],
    directive: [14, 128, 152],
    white: [255, 255, 255],
    label: [28, 30, 36],
    secondaryLabel: [108, 113, 126],
    whiteKeyLabel: [61, 69, 84]
  };

  var THEME_DARK = {
    editorBg: [24, 26, 32],
    panelSurface: [29, 32, 40],
    statusBar: [22, 24, 30],
    hairline: [46, 51, 63],
    errorAccent: [255, 102, 102],
    okAccent: [62, 207, 142],

    prWhiteRow: [26, 29, 36],
    prBlackRow: [21, 23, 29],
    prOctaveLine: [58, 65, 82],
    prBarLine: [62, 68, 84],
    prBeatLine: [40, 44, 56],
    prSubBeatLine: [32, 35, 45],
    prKeyWhite: [224, 227, 234],
    prKeyBlack: [33, 36, 44],
    prKeyBorder: [52, 57, 70],

    staffBg: [26, 29, 36],
    staffLineInk: [82, 88, 104],
    staffNoteInk: [232, 235, 242],
    staffSubtleInk: [138, 145, 162],
    rulerBg: [24, 27, 34],
    rulerText: [152, 158, 174],
    sectionPillBg: [48, 60, 88],
    sectionPillText: [155, 188, 255],

    playhead: [255, 77, 79],
    cursorHalo: [245, 184, 65],
    directive: [86, 204, 224],
    white: [255, 255, 255],
    label: [236, 239, 245],
    secondaryLabel: [148, 154, 170],
    whiteKeyLabel: [61, 69, 84]
  };

  var CHANNEL_LIGHT = [
    [46, 125, 232], [16, 163, 127], [142, 82, 224], [224, 86, 126],
    [22, 152, 188], [198, 138, 28], [96, 106, 228], [102, 156, 46],
    [208, 92, 68], [188, 78, 188], [58, 146, 138], [142, 118, 86]
  ];
  var CHANNEL_DARK = [
    [90, 162, 255], [62, 207, 162], [178, 130, 255], [255, 118, 158],
    [68, 198, 232], [240, 182, 72], [138, 148, 255], [148, 204, 88],
    [244, 128, 102], [224, 124, 224], [96, 196, 186], [186, 162, 126]
  ];
  var DRUM_LIGHT = [214, 122, 42];
  var DRUM_DARK = [242, 158, 76];

  function getTheme(dark) {
    return dark ? THEME_DARK : THEME_LIGHT;
  }

  function channelColorArr(ch, dark) {
    if (ch === 9) return dark ? DRUM_DARK : DRUM_LIGHT;
    var idx = (ch < 0 ? 0 : ch) % 12;
    return dark ? CHANNEL_DARK[idx] : CHANNEL_LIGHT[idx];
  }

  function channelColor(ch, dark, alpha) {
    var arr = channelColorArr(ch, dark);
    return alpha === undefined ? rgb(arr[0], arr[1], arr[2]) : withAlpha(arr, alpha);
  }

  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  function midiNoteName(n) {
    var clamped = Math.max(0, Math.min(127, n | 0));
    return NOTE_NAMES[clamped % 12] + (Math.floor(clamped / 12) - 1);
  }

  var DRUM_MAP = {
    35: { name: 'Kick', staffPos: 1, isX: false, openRing: false },
    36: { name: 'Kick', staffPos: 1, isX: false, openRing: false },
    37: { name: 'Stick', staffPos: 5, isX: true, openRing: false },
    38: { name: 'Snare', staffPos: 5, isX: false, openRing: false },
    39: { name: 'Clap', staffPos: 6, isX: true, openRing: false },
    40: { name: 'Snare', staffPos: 5, isX: false, openRing: false },
    42: { name: 'CHat', staffPos: 9, isX: true, openRing: false },
    44: { name: 'PHat', staffPos: 9, isX: true, openRing: false },
    46: { name: 'OHat', staffPos: 9, isX: true, openRing: true },
    49: { name: 'Crash', staffPos: 10, isX: true, openRing: false },
    57: { name: 'Crash2', staffPos: 10, isX: true, openRing: false },
    82: { name: 'Shaker', staffPos: 8, isX: true, openRing: false }
  };

  function drumKeyInfo(midi) {
    return DRUM_MAP[midi] || null;
  }

  function drumNameForKey(midi) {
    var info = DRUM_MAP[midi];
    return info ? info.name : midiNoteName(midi);
  }

  // ——— Syntax Highlighter (ported from fn_highlight.cpp) ———
  function isPitchChar(ch) {
    var c = ch.charCodeAt(0);
    return (c >= 97 && c <= 103) || (c >= 65 && c <= 71);
  }
  function isIdentStart(ch) {
    var c = ch.charCodeAt(0);
    return (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
  }
  function isIdentChar(ch) {
    var c = ch.charCodeAt(0);
    return isIdentStart(ch) || (c >= 48 && c <= 57) || ch === '_' || ch === '.';
  }
  function isDigit(ch) {
    var c = ch.charCodeAt(0);
    return c >= 48 && c <= 57;
  }
  function skipBlanks(src, p) {
    while (p < src.length && (src[p] === ' ' || src[p] === '\t')) p++;
    return p;
  }
  function scanIdent(src, p) {
    if (p >= src.length || !isIdentStart(src[p])) return { text: '', end: p };
    var start = p;
    while (p < src.length && isIdentChar(src[p])) p++;
    return { text: src.slice(start, p), end: p };
  }

  function tokenize(src) {
    var len = src.length;
    if (!len) return [];
    var spans = [];
    function emit(start, spanLen, kind) {
      if (spanLen > 0 && start + spanLen <= len) {
        spans.push([start, start + spanLen, kind]);
      }
    }

    // Pass 1: discover declared part ids (@id = ...)
    var partIds = Object.create(null);
    var p = 0;
    while (p < len) {
      var scan = skipBlanks(src, p);
      if (scan < len && src[scan] === '@') {
        var id = scanIdent(src, scan + 1);
        if (id.text) {
          var eq = skipBlanks(src, id.end);
          if (eq < len && src[eq] === '=') partIds[id.text] = true;
        }
      }
      while (p < len && src[p] !== '\n') p++;
      if (p < len) p++;
    }

    // Pass 2: tokenize
    var pos = 0;
    var lineStart = true;
    var inPartLine = false;
    var hadWhitespace = true;

    while (pos < len) {
      var c = src[pos];
      if (c === '\n') {
        pos++;
        lineStart = true;
        hadWhitespace = true;
        continue;
      }
      if (c === ' ' || c === '\t' || c === '\r') {
        pos++;
        hadWhitespace = true;
        continue;
      }

      if (lineStart) {
        if (c === '@') {
          var idRes = scanIdent(src, pos + 1);
          var eqPos = skipBlanks(src, idRes.end);
          if (idRes.text && eqPos < len && src[eqPos] === '=') {
            inPartLine = false;
            emit(pos, idRes.end - pos, 'part');
            emit(eqPos, 1, 'delim');
            var instStart = skipBlanks(src, eqPos + 1);
            var instRes = scanIdent(src, instStart);
            if (instRes.end > instStart) emit(instStart, instRes.end - instStart, 'inst');
            pos = instRes.end > instStart ? instRes.end : eqPos + 1;
            if (pos < len && src[pos] === '(') {
              var modStart = pos;
              var depth = 1;
              pos++;
              while (pos < len && depth > 0 && src[pos] !== '\n') {
                if (src[pos] === '(') depth++;
                else if (src[pos] === ')') depth--;
                pos++;
              }
              emit(modStart, pos - modStart, 'prop');
            }
            lineStart = false;
            hadWhitespace = false;
            continue;
          }
        }

        if (c === '[') {
          var close = pos + 1;
          while (close < len && src[close] !== ']' && src[close] !== '\n') close++;
          if (close < len && src[close] === ']') {
            inPartLine = false;
            emit(pos, close - pos + 1, 'section');
            pos = close + 1;
            lineStart = false;
            hadWhitespace = false;
            continue;
          }
        }

        if (isIdentStart(c)) {
          var kwRes = scanIdent(src, pos);
          var colonPos = skipBlanks(src, kwRes.end);
          if (colonPos < len && src[colonPos] === ':') {
            if (kwRes.text === 'score') {
              inPartLine = false;
              emit(pos, colonPos - pos + 1, 'score');
              pos = colonPos + 1;
              while (pos < len && src[pos] !== '\n') {
                if (src[pos] === '/' && pos + 1 < len && src[pos + 1] === '/') break;
                if (src[pos] === ' ' || src[pos] === '\t' || src[pos] === '\r') { pos++; continue; }
                var sRes = scanIdent(src, pos);
                if (sRes.end > pos) {
                  emit(pos, sRes.end - pos, 'section');
                  pos = sRes.end;
                  if (pos < len && src[pos] === '*') {
                    var repS = pos;
                    pos++;
                    while (pos < len && isDigit(src[pos])) pos++;
                    emit(repS, pos - repS, 'dur');
                  }
                } else {
                  pos++;
                }
              }
              lineStart = false;
              hadWhitespace = false;
              continue;
            }
            if (partIds[kwRes.text]) {
              inPartLine = true;
              emit(pos, colonPos - pos + 1, 'part');
              pos = colonPos + 1;
              lineStart = false;
              hadWhitespace = false;
              continue;
            }
          }
        }
        lineStart = false;
      }

      // Comments & Directives
      if (c === '/' && pos + 1 < len && src[pos + 1] === '/') {
        var cStart = pos;
        while (pos < len && src[pos] !== '\n') pos++;
        var body = src.slice(cStart + 2, pos).trim();
        var isDir = body.indexOf('TEMPO:') === 0 || body.indexOf('TIME:') === 0;
        emit(cStart, pos - cStart, isDir ? 'dir' : 'comment');
        hadWhitespace = false;
        continue;
      }

      // Quoted alias
      if (c === '"') {
        var aStart = pos;
        pos++;
        while (pos < len && src[pos] !== '"' && src[pos] !== '\n') pos++;
        if (pos < len && src[pos] === '"') pos++;
        emit(aStart, pos - aStart, 'alias');
        hadWhitespace = false;
        continue;
      }

      // Dynamics / Key / Pedal / Tempo marks {...}
      if (c === '{') {
        var bStart = pos;
        pos++;
        while (pos < len && src[pos] !== '}' && src[pos] !== '\n') pos++;
        if (pos < len && src[pos] === '}') pos++;
        var inside = src.slice(bStart + 1, pos - (src[pos - 1] === '}' ? 1 : 0)).trim();
        var isExpr = inside === 'ped' || inside === '/ped' || inside === 'rit' || inside === 'accel' ||
                     inside.slice(-1) === 'M' || inside.slice(-2) === '-m' || inside.slice(-1) === 'm';
        emit(bStart, pos - bStart, isExpr ? 'dir' : 'dyn');
        hadWhitespace = false;
        continue;
      }

      // Properties [...]
      if (c === '[') {
        var pStart = pos;
        pos++;
        while (pos < len && src[pos] !== ']' && src[pos] !== '\n') pos++;
        if (pos < len && src[pos] === ']') pos++;
        emit(pStart, pos - pStart, 'prop');
        hadWhitespace = false;
        continue;
      }

      // Instrument @name or @"alias"
      if (c === '@') {
        var iStart = pos;
        pos++;
        if (pos < len && src[pos] === '"') {
          pos++;
          while (pos < len && src[pos] !== '"' && src[pos] !== '\n') pos++;
          if (pos < len && src[pos] === '"') pos++;
        } else {
          while (pos < len && isIdentChar(src[pos])) pos++;
        }
        emit(iStart, pos - iStart, 'inst');
        if (pos < len && src[pos] === '(') {
          var pmStart = pos;
          var d = 1;
          pos++;
          while (pos < len && d > 0 && src[pos] !== '\n') {
            if (src[pos] === '(') d++;
            else if (src[pos] === ')') d--;
            pos++;
          }
          emit(pmStart, pos - pmStart, 'prop');
        }
        hadWhitespace = false;
        continue;
      }

      // Glissando
      if (c === 'g' && src.slice(pos, pos + 6) === 'gliss(') {
        var gStart = pos;
        pos += 6;
        while (pos < len && src[pos] !== ')' && src[pos] !== '\n') pos++;
        if (pos < len && src[pos] === ')') pos++;
        emit(gStart, pos - gStart, 'art');
        hadWhitespace = false;
        continue;
      }

      // Hairpins
      if (c === '<' || c === '>') {
        emit(pos, 1, 'dyn');
        pos++;
        hadWhitespace = false;
        continue;
      }

      // Delimiters
      if (c === '|' || c === '(' || c === ')' || c === '&' || c === '=') {
        emit(pos, 1, 'delim');
        pos++;
        hadWhitespace = false;
        continue;
      }

      // Repeat *n
      if (c === '*') {
        var rStart = pos;
        pos++;
        while (pos < len && isDigit(src[pos])) pos++;
        emit(rStart, pos - rStart, 'dur');
        hadWhitespace = false;
        continue;
      }

      // Explicit duration /n.
      if (c === '/') {
        var dStart = pos;
        pos++;
        while (pos < len && isDigit(src[pos])) pos++;
        while (pos < len && src[pos] === '.') pos++;
        emit(dStart, pos - dStart, 'dur');
        hadWhitespace = false;
        continue;
      }

      // Rest
      if (c === 'r' && (hadWhitespace || pos === 0 || '(|&'.indexOf(src[pos - 1]) !== -1)) {
        var nextC = pos + 1 < len ? src[pos + 1] : '';
        if (!nextC || !isIdentStart(nextC)) {
          emit(pos, 1, 'rest');
          pos++;
          if (pos < len && (src[pos] === '/' || isDigit(src[pos]) || src[pos] === '.')) {
            var rdS = pos;
            if (src[pos] === '/') pos++;
            while (pos < len && isDigit(src[pos])) pos++;
            while (pos < len && src[pos] === '.') pos++;
            emit(rdS, pos - rdS, 'dur');
          }
          if (pos < len && src[pos] === '^') {
            emit(pos, 1, 'art');
            pos++;
          }
          hadWhitespace = false;
          continue;
        }
      }

      // Pitch / Chord
      if (isPitchChar(c)) {
        emit(pos, 1, 'pitch');
        pos++;
        if (pos < len && (src[pos] === '#' || src[pos] === '-')) {
          emit(pos, 1, 'acc');
          pos++;
        }
        var octS = pos;
        while (pos < len && (src[pos] === "'" || src[pos] === ',')) pos++;
        if (pos > octS) emit(octS, pos - octS, 'oct');
        hadWhitespace = false;
        continue;
      }

      // Trailing duration digits or dot
      if (isDigit(c) || c === '.') {
        var nStart = pos;
        while (pos < len && isDigit(src[pos])) pos++;
        while (pos < len && src[pos] === '.') pos++;
        emit(nStart, pos - nStart, 'dur');
        hadWhitespace = false;
        continue;
      }

      // Articulation / tie / fermata
      if (c === '!' || c === ':' || c === '_' || c === '^') {
        emit(pos, 1, 'art');
        pos++;
        hadWhitespace = false;
        continue;
      }

      // Group octave shift
      if (c === "'" || c === ',') {
        emit(pos, 1, 'oct');
        pos++;
        hadWhitespace = false;
        continue;
      }

      pos++;
      hadWhitespace = false;
    }

    return spans;
  }

  function escHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function highlightToHtml(source) {
    var spans = tokenize(source);
    var out = [];
    var cursor = 0;
    for (var i = 0; i < spans.length; i++) {
      var sp = spans[i];
      if (sp[0] > cursor) out.push(escHtml(source.slice(cursor, sp[0])));
      if (sp[0] < cursor) continue;
      out.push('<span class="fn-tok-' + sp[2] + '">' + escHtml(source.slice(sp[0], sp[1])) + '</span>');
      cursor = sp[1];
    }
    if (cursor < source.length) out.push(escHtml(source.slice(cursor)));
    // Trailing newline keeps <pre> height synchronized with <textarea>
    if (source.endsWith('\n') || source.length === 0) out.push('\n');
    return out.join('');
  }

  // ——— Timeline helpers (ported from fn_timeline.cpp) ———
  var MAX_MEASURES = 4096;

  function buildMeasures(score, minEndBeat) {
    var targetEnd = Math.max(minEndBeat || 0, score ? (score.total_beats || 0) : 0);
    if (targetEnd <= 0) return [];
    var timeSigs = (score && score.time_sigs) || [];
    var keySigs = (score && score.key_sigs) || [];
    var tsIdx = 0;
    var ksIdx = 0;
    var curNum = 4, curDen = 4;
    if (timeSigs.length > 0 && timeSigs[0][0] <= 1e-6) {
      curNum = timeSigs[0][1];
      curDen = timeSigs[0][2];
      tsIdx = 1;
    }
    var curSharps = 0, curMinor = 0;
    if (keySigs.length > 0 && keySigs[0][0] <= 1e-6) {
      curSharps = keySigs[0][1];
      curMinor = keySigs[0][2];
      ksIdx = 1;
    }

    var measures = [];
    var curBeat = 0;
    var barNum = 1;
    while (curBeat < targetEnd - 1e-6 && barNum <= MAX_MEASURES) {
      var tsChanged = barNum === 1;
      while (tsIdx < timeSigs.length && timeSigs[tsIdx][0] <= curBeat + 1e-6) {
        if (timeSigs[tsIdx][1] !== curNum || timeSigs[tsIdx][2] !== curDen) {
          curNum = timeSigs[tsIdx][1];
          curDen = timeSigs[tsIdx][2];
          tsChanged = true;
        }
        tsIdx++;
      }
      var ksChanged = false;
      while (ksIdx < keySigs.length && keySigs[ksIdx][0] <= curBeat + 1e-6) {
        if (keySigs[ksIdx][1] !== curSharps || keySigs[ksIdx][2] !== curMinor) {
          curSharps = keySigs[ksIdx][1];
          curMinor = keySigs[ksIdx][2];
          ksChanged = true;
        }
        ksIdx++;
      }
      var barBeats = Math.max(0.25, curNum * 4.0 / Math.max(1, curDen));
      var nextBeat = curBeat + barBeats;
      if (tsIdx < timeSigs.length && timeSigs[tsIdx][0] < nextBeat - 1e-6) {
        nextBeat = timeSigs[tsIdx][0];
      }
      measures.push({
        startBeat: curBeat,
        endBeat: nextBeat,
        barNum: barNum,
        tsNum: curNum,
        tsDen: curDen,
        tsChanged: tsChanged,
        keySharps: curSharps,
        keyMinor: curMinor,
        ksChanged: ksChanged
      });
      curBeat = nextBeat;
      barNum++;
    }
    return measures;
  }

  function firstMeasureForBeat(measures, beat) {
    var lo = 0, hi = measures.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (measures[mid].endBeat < beat) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function firstNoteForBeat(notes, beat) {
    var lo = 0, hi = notes.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (notes[mid][0] < beat) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function lcdPosition(score, beat) {
    var safeBeat = Math.max(0, beat || 0);
    var bpm = (score && score.bpm) || 120;
    var bar = 1;
    var beatInBar = safeBeat + 1.0;
    var tsNum = 4, tsDen = 4;
    var timeSigs = (score && score.time_sigs) || [];

    if (timeSigs.length > 0) {
      var curBeat = 0;
      var tsIdx = 0;
      tsNum = timeSigs[0][1];
      tsDen = timeSigs[0][2];
      if (timeSigs[0][0] <= 1e-6) tsIdx = 1;
      while (bar < MAX_MEASURES) {
        while (tsIdx < timeSigs.length && timeSigs[tsIdx][0] <= curBeat + 1e-6) {
          tsNum = timeSigs[tsIdx][1];
          tsDen = timeSigs[tsIdx][2];
          tsIdx++;
        }
        var barBeats = Math.max(0.25, tsNum * 4.0 / Math.max(1, tsDen));
        var nextBeat = curBeat + barBeats;
        if (tsIdx < timeSigs.length && timeSigs[tsIdx][0] < nextBeat - 1e-6) {
          nextBeat = timeSigs[tsIdx][0];
        }
        if (safeBeat < nextBeat - 1e-6) {
          var beatUnit = 4.0 / Math.max(1, tsDen);
          beatInBar = 1.0 + (safeBeat - curBeat) / beatUnit;
          break;
        }
        curBeat = nextBeat;
        bar++;
      }
    } else {
      bar = Math.floor(safeBeat / 4.0) + 1;
      beatInBar = (safeBeat - (bar - 1) * 4.0) + 1.0;
    }

    var bInt = Math.max(1, Math.floor(beatInBar));
    var padBar = ('000' + bar).slice(-3);
    return {
      bar: bar,
      beat: bInt,
      bpm: bpm,
      tsNum: tsNum,
      tsDen: tsDen,
      text: 'BAR ' + padBar + '.' + bInt + ' \u00B7 ' + bpm + ' BPM \u00B7 ' + tsNum + '/' + tsDen
    };
  }

  function formatDurationLabel(beats) {
    if (beats >= 3.75) return '1/1';
    if (beats >= 2.75) return '1/2.';
    if (beats >= 1.8) return '1/2';
    if (beats >= 1.35) return '1/4.';
    if (beats >= 0.85) return '1/4';
    if (beats >= 0.65) return '1/8.';
    if (beats >= 0.42) return '1/8';
    if (beats >= 0.2) return '1/16';
    return '1/32';
  }

  // ——— Curated Presets (from fn_examples.cpp + Twinkle & Kick) ———
  var EXAMPLES = [
    {
      id: 'chamber',
      title: 'Chamber Sketch',
      source: [
        '// TEMPO: 92',
        '// TIME: 4/4',
        '',
        '@vln    = violin',
        '@pno.rh = piano',
        '@pno.lh = piano',
        '@vc     = cello',
        '',
        '[A]',
        'vln:    {mp} e\'/2 d\'/4 c\' | b/2. c\'/4 | < d\'/4 e\' f\' d\' | {f} e\'/1 |',
        'pno.rh: {p} r/2 eg/2 | r/2 dg/2 | r/2 df/4 dg | r/2 eg/2 |',
        'pno.lh: {p} (c, g,)/8*4 | (g,, d,)*4 | (d, a,)*2 (g,, d,)*2 | (c, g,)*4 |',
        'vc:     {p} c,/1 | g,, | d,/2 g,, | c,/1 |',
        '',
        '[B]',
        'vln:    {mf} g\'/4 a\' g\' e\' | f\'/2 d\' | e\'/4 c\' d\' b | c\'/1 |',
        'pno.rh: {mp} ce\'g\'/2 c\'e\'g\'/2 | df\'a\'/2 bd\'g\'/2 | c\'e\'g\'/2 bd\'g\'/2 | c\'e\'g\'/1 |',
        'pno.lh: {mp} (c, g, c)/4 g,/4 | (d, a, d)/4 g,,/4 | (c, g,)/4 (g,, d,)/4 | c,/1 |',
        'vc:     {mp} c,/2 e, | d, g,, | c, g,, | c,/1 |',
        '',
        'score: A B A',
        ''
      ].join('\n')
    },
    {
      id: 'dnb',
      title: 'Drum & Bass Groove',
      source: [
        '// TEMPO: 118',
        '// TIME: 4/4',
        '',
        '@lead = synth(timbre: saw, attack: 0.01, release: 0.14)',
        '@bass = bass',
        '@kick = kick',
        '@snare = snare',
        '@hat = hat',
        '@ohat = ohat',
        '',
        '[Intro]',
        'lead:  {mp} r/1 | r/1 |',
        'bass:  {mf} c,/8 r/8 c,/8 e-,/8 g,/4 f,/4 | e-,/8 r/8 d,/8 c,/8 g,,/2 |',
        'kick:  {ff} (c/4 r c c/8 r |)*2',
        'snare: {f}  (r/4 c r c |)*2',
        'hat:   {mp} (c/8 c c c c c c c |)*2',
        'ohat:  {mp} (r/2. r/8 c |)*2',
        '',
        '[Drop]',
        'lead:  {f} c\'/8! e-\' g\' c\'\'/4 b-\'/8 g\' f\' | e-\'/4 c\'/8 d\'/4. g/4 |',
        'bass:  {f} c,/8 c, e-, g, c/4 b-,/8 g, | a-,/4 f,/8 g,/4. g,,/4 |',
        'kick:  {ff} c/4 r/8 c r/8 c c/4 | c/4 r/8 c r/4 c/8 c |',
        'snare: {f}  r/4 c r c! | r/4 c r c/8 c |',
        'hat:   {mf} (c/8 c c c c c c c |)*2',
        'ohat:  {mp} r/2. r/8 c | r/2. r/8 c |',
        '',
        'score: Intro Drop*2',
        ''
      ].join('\n')
    },
    {
      id: 'arp',
      title: 'Arpeggio Prelude',
      source: [
        '// TEMPO: 84',
        '// TIME: 4/4',
        '',
        '"arp1" = | {ped} c/8 e g c\' e\' g c\' e\' {/ped} |',
        '"arp2" = | {ped} d/8 f a d\' f\' a d\' f\' {/ped} |',
        '"arp3" = | {ped} g,/8 d g b f\' g b f\' {/ped} |',
        '',
        '|',
        '  {p} "arp1"*2 < "arp2"*2 "arp3"*2 {f} "arp1" cegc\'/1^',
        '  &',
        '  {p} c,/1 c,/1 d,/1 d,/1 g,,/1 g,,/1 c,/1 c,/1^',
        '|@piano',
        ''
      ].join('\n')
    },
    {
      id: 'scale',
      title: 'Scale Etude (G Major)',
      source: [
        '// TEMPO: 120',
        '// TIME: 4/4',
        '',
        '{GM}',
        'g/8 a b c\' d\' e\' f#\' g\' g\'/4 f#\'/8 e\' d\' c\' b a g/2 bdg\'/2 g/1',
        ''
      ].join('\n')
    },
    {
      id: 'twinkle',
      title: 'Twinkle & Kick',
      source: [
        '// TEMPO: 108',
        '// Twinkle, twinkle: melody over a simple bass',
        '"melody" = |c/4 c g g a a g/2 f/4 f e e d d c/2|@piano',
        '"bass"   = |c,/2 e, f, e, d, g, b,, e,|@strings',
        '"kick"   = |c,,/4|*16 @drums',
        '',
        '"melody" & "bass" & "kick"',
        ''
      ].join('\n')
    }
  ];

  var QUICK_REFERENCE = [
    'PITCHES & OCTAVES',
    '  c d e f g a b       C4 .. B4 (lowercase)',
    '  C D E F G A B       C5 .. B5 (uppercase)',
    '  c#  b-              Sharp (#) or Flat (-) right after letter',
    '  c\'  c,              Octave up (\') or down (,) after accidental',
    '  ceg  dfa            Chord (adjacent letters without spaces)',
    '  r                   Rest (inherits sticky duration)',
    '',
    'DURATIONS & ARTICULATION (sticky once set)',
    '  c/4  c4  /8         1/4 note, 1/8 note (/ is optional)',
    '  c/4.  c.            Dotted duration (standalone . = dotted quarter)',
    '  c0                  Repeat active sticky duration',
    '  c_c                 Tie across same pitch',
    '  c!  c:  c^          Accent (!), Staccato (:), Fermata (^ = +50%)',
    '  c/4[arpeggio]       Properties: [arpeggio], [trill=d], [tremolo]',
    '',
    'DYNAMICS & EXPRESSION',
    '  {ppp} {pp} {p} {mp} {mf} {f} {ff} {fff}',
    '  <  >                Hairpin crescendo / decrescendo',
    '  {GM} {Am} {f#-m}    Key signatures (M = major, -m = minor)',
    '  {ped}  {/ped}       Sustain pedal on / off',
    '  {rit}  {accel}      Tempo marks',
    '  gliss(c, c\')/2      Glissando',
    '',
    'GROUPS, PHRASES & PARALLEL',
    '  (c d e f)/8*2       Group with sticky modifier & repeat (*n)',
    '  | c d & c,/1 |@fl   Phrase with parallel track (&) & instrument',
    '  "riff" = | ... |    Reusable alias',
    '',
    'ENSEMBLE SCORE LAYOUT',
    '  // TEMPO: 96        Tempo directive',
    '  // TIME: 3/4        Meter directive',
    '  @vln = violin       Declare part (pno.rh & pno.lh share one track)',
    '  @kick = kick        Drums (kick, snare, clap, hat, ohat, crash, shaker)',
    '  [A 3/4]             Section header (optional meter)',
    '  vln: c d e | f g a |  Checked bar lines inside part lines',
    '  score: A B A*2      Playback order'
  ].join('\n');

  global.FlowNoteCore = {
    rgb: rgb,
    withAlpha: withAlpha,
    getTheme: getTheme,
    channelColorArr: channelColorArr,
    channelColor: channelColor,
    midiNoteName: midiNoteName,
    drumKeyInfo: drumKeyInfo,
    drumNameForKey: drumNameForKey,
    tokenize: tokenize,
    highlightToHtml: highlightToHtml,
    buildMeasures: buildMeasures,
    firstMeasureForBeat: firstMeasureForBeat,
    firstNoteForBeat: firstNoteForBeat,
    lcdPosition: lcdPosition,
    formatDurationLabel: formatDurationLabel,
    EXAMPLES: EXAMPLES,
    QUICK_REFERENCE: QUICK_REFERENCE
  };
  if (typeof global.__flownoteTryBoot === 'function') global.__flownoteTryBoot();
})(window);
