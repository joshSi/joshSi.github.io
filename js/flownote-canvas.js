/**
 * FlowNote Canvas Views — HTML5 Canvas 2D Piano Roll & Staff Notation.
 * Ported from conductor's app/shared/fn_pianoroll.cpp and fn_staff.cpp.
 * Pure vanilla JS, zero external dependencies, high-DPI, on-demand redraws.
 */
(function (global) {
  'use strict';

  function initViews() {
    var Core = global.FlowNoteCore;
    if (!Core || global.FlowNoteViews) return;

  var RULER_H = 28;
  var KEYBOARD_W = 58;
  var VEL_H = 48;
  var STAFF_MARGIN_W = 112;
  var LINE_SPACE = 8;
  var ZOOM_MIN = 20;
  var ZOOM_MAX = 240;

  function isBlackKey(midi) {
    var pc = ((midi % 12) + 12) % 12;
    return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
  }

  function isMaskSet(mask, ch) {
    return (mask & (1 << (ch & 15))) !== 0;
  }

  function ptInRect(x, y, r) {
    return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function col(arr, a) {
    return a === undefined ? Core.rgb(arr[0], arr[1], arr[2]) : Core.withAlpha(arr, a);
  }

  function setupCanvasSize(canvas) {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var rect = canvas.getBoundingClientRect();
    var w = Math.max(1, Math.floor(rect.width));
    var h = Math.max(1, Math.floor(rect.height));
    var pw = Math.floor(w * dpr);
    var ph = Math.floor(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: ctx, w: w, h: h };
  }

  // =========================================================================
  // PIANO ROLL VIEW
  // =========================================================================
  function PianoRollView(canvas, callbacks) {
    this.canvas = canvas;
    this.cb = callbacks || {};
    this.score = null;
    this.measures = [];
    this.mutedMask = 0;
    this.hiddenMask = 0;
    this.playheadBeat = 0;
    this.isPlaying = false;
    this.highlightedSourceLine = 0;
    this.scrollBeat = 0;
    this.pixelsPerBeat = 60;
    this.rowHeight = 13;
    this.showVelocityLane = true;
    this.scrollPitchY = (127 - 78) * 13;
    this.dark = false;
    this.width = 0;
    this.height = 0;

    this.dragMode = 0; // 0=none, 1=ruler, 2=keyboard
    this.lastAuditionPitch = -1;
    this.hoveredNoteIdx = -1;
    this.sectionHits = [];
    this.dirty = true;
    this._bindEvents();
  }

  PianoRollView.prototype.gridRect = function () {
    var velH = this.showVelocityLane ? VEL_H : 0;
    return {
      x: KEYBOARD_W,
      y: RULER_H,
      w: Math.max(0, this.width - KEYBOARD_W),
      h: Math.max(0, this.height - RULER_H - velH)
    };
  };

  PianoRollView.prototype.velocityRect = function () {
    if (!this.showVelocityLane) return { x: 0, y: 0, w: 0, h: 0 };
    return {
      x: KEYBOARD_W,
      y: this.height - VEL_H,
      w: Math.max(0, this.width - KEYBOARD_W),
      h: VEL_H
    };
  };

  PianoRollView.prototype.totalGridBeats = function () {
    return this.score ? Math.max(16, Math.ceil(this.score.total_beats || 0) + 8) : 32;
  };

  PianoRollView.prototype.clampScroll = function () {
    var g = this.gridRect();
    var visBeats = this.pixelsPerBeat > 0 ? g.w / this.pixelsPerBeat : 0;
    var maxB = Math.max(0, this.totalGridBeats() - visBeats);
    this.scrollBeat = Math.max(0, Math.min(maxB, this.scrollBeat));
    var maxY = Math.max(0, 128 * this.rowHeight - g.h);
    this.scrollPitchY = Math.max(0, Math.min(maxY, this.scrollPitchY));
  };

  PianoRollView.prototype.setScore = function (score, refit) {
    this.score = score;
    this.measures = Core.buildMeasures(score, (score ? score.total_beats : 0) + 32);
    this.hoveredNoteIdx = -1;
    if (refit) this.fitScore(false);
    else this.clampScroll();
    this.dirty = true;
  };

  PianoRollView.prototype.setScroll = function (scrollBeat, ppb, notify) {
    this.pixelsPerBeat = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, ppb));
    this.scrollBeat = scrollBeat;
    this.clampScroll();
    this.dirty = true;
    if (notify && this.cb.onScrollZoom) this.cb.onScrollZoom(this.scrollBeat, this.pixelsPerBeat);
  };

  PianoRollView.prototype.fitScore = function (notify) {
    var rect = this.canvas.getBoundingClientRect();
    this.width = rect.width || this.width || 600;
    this.height = rect.height || this.height || 360;
    var g = this.gridRect();
    var sc = this.score;
    if (sc && sc.notes && sc.notes.length > 0) {
      var minP = 127, maxP = 0, found = false;
      var tracks = sc.tracks || [];
      for (var i = 0; i < tracks.length; i++) {
        if (!isMaskSet(this.hiddenMask, tracks[i].channel)) {
          minP = Math.min(minP, tracks[i].min_note);
          maxP = Math.max(maxP, tracks[i].max_note);
          found = true;
        }
      }
      if (!found) {
        minP = sc.min_pitch;
        maxP = sc.max_pitch;
      }
      var span = Math.max(14, (maxP - minP) + 8);
      if (g.h > 40) {
        this.rowHeight = Math.max(9, Math.min(20, g.h / span));
      }
      var centerPitch = (minP + maxP) * 0.5;
      var centerRow = 127 - centerPitch;
      this.scrollPitchY = centerRow * this.rowHeight - g.h * 0.5;
    } else {
      this.rowHeight = 13;
      this.scrollPitchY = (127 - 66) * this.rowHeight - g.h * 0.5;
    }
    this.scrollBeat = 0;
    this.clampScroll();
    this.dirty = true;
    if (notify !== false && this.cb.onScrollZoom) {
      this.cb.onScrollZoom(this.scrollBeat, this.pixelsPerBeat);
    }
  };

  PianoRollView.prototype.ensurePlayheadVisible = function () {
    var g = this.gridRect();
    var visBeats = this.pixelsPerBeat > 0 ? g.w / this.pixelsPerBeat : 0;
    if (visBeats <= 0) return;
    if (this.playheadBeat < this.scrollBeat || this.playheadBeat > this.scrollBeat + visBeats * 0.88) {
      this.setScroll(Math.max(0, this.playheadBeat - visBeats * 0.15), this.pixelsPerBeat, true);
    }
  };

  PianoRollView.prototype.onlyDrumsVisible = function () {
    var sc = this.score;
    if (!sc || !sc.tracks || !sc.tracks.length) return false;
    var hasDrum = false;
    for (var i = 0; i < sc.tracks.length; i++) {
      var tr = sc.tracks[i];
      if (isMaskSet(this.hiddenMask, tr.channel)) continue;
      if (!tr.is_drum) return false;
      hasDrum = true;
    }
    return hasDrum;
  };

  PianoRollView.prototype.auditionChannel = function () {
    var sc = this.score;
    if (!sc || !sc.tracks || !sc.tracks.length) return 0;
    for (var i = 0; i < sc.tracks.length; i++) {
      if (!isMaskSet(this.hiddenMask, sc.tracks[i].channel)) return sc.tracks[i].channel;
    }
    return sc.tracks[0].channel;
  };

  PianoRollView.prototype.trackNameForChannel = function (ch) {
    var sc = this.score;
    if (sc && sc.tracks) {
      for (var i = 0; i < sc.tracks.length; i++) {
        if (sc.tracks[i].channel === ch) return sc.tracks[i].name;
      }
    }
    return 'ch ' + (ch + 1);
  };

  PianoRollView.prototype.noteIndexAt = function (x, y) {
    var sc = this.score;
    if (!sc || !sc.notes || !sc.notes.length) return -1;
    var g = this.gridRect();
    if (!ptInRect(x, y, g)) return -1;
    var beat = this.scrollBeat + (x - g.x) / this.pixelsPerBeat;
    var row = Math.floor((y - g.y + this.scrollPitchY) / this.rowHeight);
    var midi = 127 - row;
    var notes = sc.notes;
    var start = Core.firstNoteForBeat(notes, beat - (sc.max_note_duration || 4) - 0.1);
    var best = -1;
    for (var i = start; i < notes.length; i++) {
      var n = notes[i];
      if (n[0] > beat + 0.05) break;
      if (isMaskSet(this.hiddenMask, n[2])) continue;
      if (n[3] !== midi) continue;
      var nx = g.x + (n[0] - this.scrollBeat) * this.pixelsPerBeat;
      var nw = Math.max(4, n[1] * this.pixelsPerBeat);
      if (x >= nx - 1 && x <= nx + nw + 1) best = i;
    }
    return best;
  };

  PianoRollView.prototype.draw = function (dark) {
    this.dark = !!dark;
    var dim = setupCanvasSize(this.canvas);
    var ctx = dim.ctx;
    this.width = dim.w;
    this.height = dim.h;
    this.clampScroll();

    var T = Core.getTheme(this.dark);
    var g = this.gridRect();
    var velRect = this.velocityRect();
    var ppb = this.pixelsPerBeat;
    var visStart = this.scrollBeat;
    var visEnd = visStart + g.w / ppb;
    var sc = this.score;

    // Background
    ctx.fillStyle = col(T.panelSurface);
    ctx.fillRect(0, 0, this.width, this.height);
    if (g.w <= 0 || g.h <= 0) return;

    // 1. Pitch rows inside grid
    var firstRow = Math.max(0, Math.floor(this.scrollPitchY / this.rowHeight));
    var lastRow = Math.min(127, Math.ceil((this.scrollPitchY + g.h) / this.rowHeight));

    ctx.save();
    ctx.beginPath();
    ctx.rect(g.x, g.y, g.w, g.h);
    ctx.clip();

    for (var row = firstRow; row <= lastRow; row++) {
      var midi = 127 - row;
      var y = g.y + row * this.rowHeight - this.scrollPitchY;
      ctx.fillStyle = isBlackKey(midi) ? col(T.prBlackRow) : col(T.prWhiteRow);
      ctx.fillRect(g.x, y, g.w, this.rowHeight);
      if (midi % 12 === 0) {
        ctx.fillStyle = col(T.prOctaveLine);
        ctx.fillRect(g.x, Math.round(y + this.rowHeight) - 1, g.w, 1);
      } else {
        ctx.fillStyle = col(T.prSubBeatLine);
        ctx.fillRect(g.x, Math.round(y + this.rowHeight) - 0.5, g.w, 0.5);
      }
    }

    // 2. Measure / beat / sub-beat vertical grid lines
    var measures = this.measures;
    if (measures.length === 0 || measures[measures.length - 1].endBeat < visEnd + 8) {
      measures = Core.buildMeasures(sc, visEnd + 16);
      this.measures = measures;
    }
    var firstM = Core.firstMeasureForBeat(measures, visStart - 4);
    for (var m = firstM; m < measures.length; m++) {
      var mi = measures[m];
      if (mi.startBeat > visEnd + 1) break;
      var bx = Math.round(g.x + (mi.startBeat - visStart) * ppb) + 0.5;
      ctx.fillStyle = col(T.prBarLine);
      ctx.fillRect(bx - 0.5, g.y, 1, g.h);

      var beatStep = 4.0 / Math.max(1, mi.tsDen);
      var subStep = ppb >= 70 ? beatStep * 0.25 : (ppb >= 36 ? beatStep * 0.5 : 0);
      for (var b = mi.startBeat + beatStep; b < mi.endBeat - 1e-4; b += beatStep) {
        if (b < visStart - 1 || b > visEnd + 1) continue;
        var bbx = Math.round(g.x + (b - visStart) * ppb);
        ctx.fillStyle = col(T.prBeatLine);
        ctx.fillRect(bbx, g.y, 1, g.h);
      }
      if (subStep > 0) {
        ctx.fillStyle = col(T.prSubBeatLine);
        for (var sb = mi.startBeat + subStep; sb < mi.endBeat - 1e-4; sb += subStep) {
          if (Math.abs((sb - mi.startBeat) % beatStep) < 1e-4) continue;
          if (sb < visStart - 1 || sb > visEnd + 1) continue;
          ctx.fillRect(Math.round(g.x + (sb - visStart) * ppb), g.y, 0.75, g.h);
        }
      }
    }

    // 3. Sustain pedal ribbon
    if (sc && sc.pedals && sc.pedals.length) {
      var pedY = g.y + g.h - 6;
      ctx.fillStyle = col(T.directive, 0.42);
      for (var pi = 0; pi < sc.pedals.length; pi++) {
        var ped = sc.pedals[pi];
        if (isMaskSet(this.hiddenMask, ped[2])) continue;
        if (ped[1] < visStart || ped[0] > visEnd) continue;
        var px1 = Math.max(g.x, g.x + (ped[0] - visStart) * ppb);
        var px2 = Math.min(g.x + g.w, g.x + (ped[1] - visStart) * ppb);
        if (px2 > px1) ctx.fillRect(px1, pedY, px2 - px1, 4);
      }
    }

    // 4. Notes
    var sounding = new Int8Array(128);
    sounding.fill(-1);
    if (sc && sc.notes && sc.notes.length) {
      var notes = sc.notes;
      var maxDur = sc.max_note_duration || 4;
      var startIdx = Core.firstNoteForBeat(notes, visStart - maxDur - 0.1);
      var showText = this.rowHeight >= 11;
      ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textBaseline = 'middle';

      for (var ni = startIdx; ni < notes.length; ni++) {
        var n = notes[ni];
        var nStart = n[0], nDur = n[1], nCh = n[2], nMidi = n[3], nVel = n[4], nLine = n[5];
        if (nStart > visEnd + 0.1) break;
        if (isMaskSet(this.hiddenMask, nCh)) continue;
        if (nStart + nDur < visStart - 0.1) continue;

        var isMuted = isMaskSet(this.mutedMask, nCh);
        var isSounding = !isMuted && this.playheadBeat >= nStart && this.playheadBeat < nStart + nDur;
        if (isSounding && nMidi >= 0 && nMidi < 128) sounding[nMidi] = nCh;

        var nrow = 127 - nMidi;
        if (nrow < firstRow - 1 || nrow > lastRow + 1) continue;
        var ny = g.y + nrow * this.rowHeight - this.scrollPitchY + 1;
        var nh = Math.max(3, this.rowHeight - 2);
        var nx = g.x + (nStart - visStart) * ppb;
        var nw = Math.max(3.5, nDur * ppb - 1);

        var isCursor = this.highlightedSourceLine > 0 && nLine === this.highlightedSourceLine;
        var isHover = ni === this.hoveredNoteIdx;

        var velNorm = Math.max(0.25, Math.min(1, nVel / 127));
        var alpha = isMuted ? 0.25 : (isSounding ? 1.0 : (0.58 + 0.42 * velNorm));
        var chArr = Core.channelColorArr(nCh, this.dark);

        if (isCursor) {
          roundRectPath(ctx, nx - 1.5, ny - 1.5, nw + 3, nh + 3, 3.5);
          ctx.strokeStyle = col(T.cursorHalo, 0.95);
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }

        roundRectPath(ctx, nx, ny, nw, nh, Math.min(3, nh * 0.35));
        ctx.fillStyle = col(chArr, alpha);
        ctx.fill();

        if (isSounding) {
          ctx.fillStyle = 'rgba(255,255,255,0.28)';
          ctx.fill();
        }
        if (isHover) {
          ctx.strokeStyle = col(T.white, 0.92);
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        if (showText && nw >= 24) {
          var lbl = nCh === 9 ? Core.drumNameForKey(nMidi) : Core.midiNoteName(nMidi);
          ctx.fillStyle = isMuted ? col(T.secondaryLabel, 0.8) : 'rgba(255,255,255,0.94)';
          ctx.fillText(lbl, nx + 3.5, ny + nh * 0.5 + 0.5);
        }
      }
    }

    // Playhead inside grid
    var phX = g.x + (this.playheadBeat - visStart) * ppb;
    if (phX >= g.x - 1 && phX <= g.x + g.w + 1) {
      ctx.fillStyle = col(T.playhead);
      ctx.fillRect(phX - 0.75, g.y, 1.5, g.h);
    }
    ctx.restore();

    // 5. Left Keyboard
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, g.y, KEYBOARD_W, g.h);
    ctx.clip();
    ctx.fillStyle = col(T.panelSurface);
    ctx.fillRect(0, g.y, KEYBOARD_W, g.h);

    var drumsOnly = this.onlyDrumsVisible();
    ctx.font = '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';

    for (var krow = firstRow; krow <= lastRow; krow++) {
      var kmidi = 127 - krow;
      var ky = g.y + krow * this.rowHeight - this.scrollPitchY;
      var black = isBlackKey(kmidi);
      var sCh = sounding[kmidi];
      if (sCh >= 0) {
        ctx.fillStyle = Core.channelColor(sCh, this.dark, 0.9);
        ctx.fillRect(0, ky, KEYBOARD_W - 1, this.rowHeight);
      } else {
        ctx.fillStyle = black ? col(T.prKeyBlack) : col(T.prKeyWhite);
        ctx.fillRect(0, ky, KEYBOARD_W - 1, this.rowHeight);
      }
      ctx.fillStyle = col(T.prKeyBorder);
      ctx.fillRect(0, Math.round(ky + this.rowHeight) - 0.5, KEYBOARD_W - 1, 0.5);

      if (drumsOnly) {
        var dInfo = Core.drumKeyInfo(kmidi);
        if (dInfo && this.rowHeight >= 8) {
          ctx.fillStyle = sCh >= 0 ? '#fff' : (black ? '#d4d8e2' : col(T.whiteKeyLabel));
          ctx.fillText(dInfo.name, 5, ky + this.rowHeight * 0.5 + 0.5);
        }
      } else if (kmidi % 12 === 0 && this.rowHeight >= 8) {
        ctx.fillStyle = sCh >= 0 ? '#fff' : col(T.whiteKeyLabel);
        ctx.fillText('C' + (Math.floor(kmidi / 12) - 1), KEYBOARD_W - 22, ky + this.rowHeight * 0.5 + 0.5);
      }
    }
    ctx.fillStyle = col(T.hairline);
    ctx.fillRect(KEYBOARD_W - 1, g.y, 1, g.h);
    ctx.restore();

    // 6. Top-left corner + Ruler
    ctx.fillStyle = col(T.rulerBg);
    ctx.fillRect(0, 0, KEYBOARD_W, RULER_H);
    ctx.fillStyle = col(T.hairline);
    ctx.fillRect(KEYBOARD_W - 1, 0, 1, RULER_H);
    ctx.fillRect(0, RULER_H - 1, KEYBOARD_W, 1);

    this._drawRuler(ctx, { x: KEYBOARD_W, y: 0, w: g.w, h: RULER_H }, measures, firstM, visStart, visEnd, T);

    // 7. Velocity Lane
    if (this.showVelocityLane && velRect.h > 0) {
      // Bottom-left label cell
      ctx.fillStyle = col(T.statusBar);
      ctx.fillRect(0, velRect.y, KEYBOARD_W, velRect.h);
      ctx.fillStyle = col(T.hairline);
      ctx.fillRect(0, velRect.y, KEYBOARD_W, 1);
      ctx.fillRect(KEYBOARD_W - 1, velRect.y, 1, velRect.h);
      ctx.fillStyle = col(T.secondaryLabel);
      ctx.font = '600 9px system-ui, -apple-system, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText('VEL', 18, velRect.y + velRect.h * 0.5);

      ctx.save();
      ctx.beginPath();
      ctx.rect(velRect.x, velRect.y, velRect.w, velRect.h);
      ctx.clip();
      ctx.fillStyle = col(T.statusBar);
      ctx.fillRect(velRect.x, velRect.y, velRect.w, velRect.h);
      ctx.fillStyle = col(T.hairline);
      ctx.fillRect(velRect.x, velRect.y, velRect.w, 1);
      ctx.fillStyle = col(T.hairline, 0.5);
      ctx.fillRect(velRect.x, velRect.y + velRect.h * 0.5, velRect.w, 0.5);

      if (sc && sc.notes && sc.notes.length) {
        var vNotes = sc.notes;
        var vStart = Core.firstNoteForBeat(vNotes, visStart - 0.1);
        var usableH = Math.max(6, velRect.h - 10);
        for (var vi = vStart; vi < vNotes.length; vi++) {
          var vn = vNotes[vi];
          if (vn[0] > visEnd + 0.1) break;
          if (isMaskSet(this.hiddenMask, vn[2])) continue;
          var vx = velRect.x + (vn[0] - visStart) * ppb;
          var frac = Math.max(0.05, Math.min(1, vn[4] / 127));
          var stemH = frac * usableH;
          var topY = velRect.y + velRect.h - 4 - stemH;
          var mutedV = isMaskSet(this.mutedMask, vn[2]);
          var hoverV = vi === this.hoveredNoteIdx;
          var cArr = Core.channelColorArr(vn[2], this.dark);
          ctx.fillStyle = col(cArr, mutedV ? 0.25 : (hoverV ? 1.0 : 0.78));
          ctx.fillRect(vx - 1, topY, 2, stemH);
          ctx.beginPath();
          ctx.arc(vx, topY, hoverV ? 3.2 : 2.3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      if (phX >= velRect.x - 1 && phX <= velRect.x + velRect.w + 1) {
        ctx.fillStyle = col(T.playhead);
        ctx.fillRect(phX - 0.75, velRect.y, 1.5, velRect.h);
      }
      ctx.restore();
    }

    this.dirty = false;
  };

  PianoRollView.prototype._drawRuler = function (ctx, rect, measures, firstM, visStart, visEnd, T) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();
    ctx.fillStyle = col(T.rulerBg);
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.fillStyle = col(T.hairline);
    ctx.fillRect(rect.x, rect.y + rect.h - 1, rect.w, 1);

    var ppb = this.pixelsPerBeat;
    var lastLblX = -1000;
    ctx.font = '500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'alphabetic';
    for (var m = firstM; m < measures.length; m++) {
      var mi = measures[m];
      if (mi.startBeat > visEnd + 1) break;
      var bx = Math.round(rect.x + (mi.startBeat - visStart) * ppb);
      ctx.fillStyle = col(T.prBarLine);
      ctx.fillRect(bx, rect.y + rect.h - 10, 1, 10);
      if (bx - lastLblX >= 28) {
        ctx.fillStyle = col(T.rulerText);
        ctx.fillText(String(mi.barNum), bx + 4, rect.y + rect.h - 3);
        lastLblX = bx;
      }
    }

    this.sectionHits = [];
    var sc = this.score;
    if (sc && sc.sections && sc.sections.length) {
      ctx.font = '600 9.5px system-ui, -apple-system, sans-serif';
      ctx.textBaseline = 'middle';
      for (var i = 0; i < sc.sections.length; i++) {
        var sec = sc.sections[i];
        if (sec.start_beat + sec.length_beats < visStart || sec.start_beat > visEnd) continue;
        var sx = rect.x + (sec.start_beat - visStart) * ppb;
        var title = '[' + sec.name + ']';
        var tw = ctx.measureText(title).width;
        var pr = { x: sx + 2, y: 2, w: tw + 10, h: 13 };
        roundRectPath(ctx, pr.x, pr.y, pr.w, pr.h, 3.5);
        ctx.fillStyle = col(T.sectionPillBg);
        ctx.fill();
        ctx.fillStyle = col(T.sectionPillText);
        ctx.fillText(title, pr.x + 5, pr.y + pr.h * 0.5 + 0.5);
        this.sectionHits.push({ rect: pr, startBeat: sec.start_beat, sourceLine: sec.source_line });
      }
    }

    var phX = rect.x + (this.playheadBeat - visStart) * ppb;
    if (phX >= rect.x - 6 && phX <= rect.x + rect.w + 6) {
      ctx.fillStyle = col(T.playhead);
      ctx.beginPath();
      ctx.moveTo(phX - 5, rect.y + rect.h - 10);
      ctx.lineTo(phX + 5, rect.y + rect.h - 10);
      ctx.lineTo(phX, rect.y + rect.h);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  };

  PianoRollView.prototype._canvasPos = function (e) {
    var rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  PianoRollView.prototype._bindEvents = function () {
    var self = this;
    this.canvas.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      var p = self._canvasPos(e);
      var g = self.gridRect();

      // Ruler click -> section pill or seek
      if (p.y < RULER_H && p.x >= KEYBOARD_W) {
        for (var i = 0; i < self.sectionHits.length; i++) {
          if (ptInRect(p.x, p.y, self.sectionHits[i].rect)) {
            if (self.cb.onSeek) self.cb.onSeek(self.sectionHits[i].startBeat);
            if (self.sectionHits[i].sourceLine > 0 && self.cb.onSelectSource) {
              self.cb.onSelectSource(self.sectionHits[i].sourceLine, 1);
            }
            return;
          }
        }
        self.dragMode = 1;
        self.canvas.setPointerCapture(e.pointerId);
        var beat = Math.max(0, self.scrollBeat + (p.x - g.x) / self.pixelsPerBeat);
        if (self.cb.onSeek) self.cb.onSeek(beat);
        return;
      }

      // Keyboard click -> audition
      if (p.x < KEYBOARD_W && p.y >= g.y && p.y < g.y + g.h) {
        self.dragMode = 2;
        self.canvas.setPointerCapture(e.pointerId);
        var row = Math.floor((p.y - g.y + self.scrollPitchY) / self.rowHeight);
        var midi = Math.max(0, Math.min(127, 127 - row));
        self.lastAuditionPitch = midi;
        if (self.cb.onAudition) self.cb.onAudition(self.auditionChannel(), midi, 96);
        return;
      }

      // Note click -> jump to source & audition
      var idx = self.noteIndexAt(p.x, p.y);
      if (idx >= 0 && self.score && self.score.notes[idx]) {
        var n = self.score.notes[idx];
        if (self.cb.onAudition) self.cb.onAudition(n[2], n[3], n[4]);
        if (n[5] > 0 && self.cb.onSelectSource) self.cb.onSelectSource(n[5], n[6] || 1);
        return;
      }

      // Empty grid click -> seek playhead
      if (ptInRect(p.x, p.y, g)) {
        self.dragMode = 1;
        self.canvas.setPointerCapture(e.pointerId);
        var b2 = Math.max(0, self.scrollBeat + (p.x - g.x) / self.pixelsPerBeat);
        if (self.cb.onSeek) self.cb.onSeek(b2);
      }
    });

    this.canvas.addEventListener('pointermove', function (e) {
      var p = self._canvasPos(e);
      var g = self.gridRect();
      if (self.dragMode === 1) {
        var beat = Math.max(0, self.scrollBeat + (p.x - g.x) / self.pixelsPerBeat);
        if (self.cb.onSeek) self.cb.onSeek(beat);
        return;
      }
      if (self.dragMode === 2) {
        var row = Math.floor((p.y - g.y + self.scrollPitchY) / self.rowHeight);
        var midi = Math.max(0, Math.min(127, 127 - row));
        if (midi !== self.lastAuditionPitch) {
          self.lastAuditionPitch = midi;
          if (self.cb.onAudition) self.cb.onAudition(self.auditionChannel(), midi, 96);
        }
        return;
      }

      var idx = self.noteIndexAt(p.x, p.y);
      if (idx !== self.hoveredNoteIdx) {
        self.hoveredNoteIdx = idx;
        self.dirty = true;
        if (self.cb.onRequestDraw) self.cb.onRequestDraw();
        if (self.cb.onHoverInfo) {
          if (idx >= 0 && self.score && self.score.notes[idx]) {
            var n = self.score.notes[idx];
            var pname = n[2] === 9 ? Core.drumNameForKey(n[3]) : Core.midiNoteName(n[3]);
            var lcd = Core.lcdPosition(self.score, n[0]);
            var info = pname + ' \u00B7 ' + self.trackNameForChannel(n[2]) +
                       ' \u00B7 Bar ' + lcd.bar + '.' + lcd.beat +
                       ' \u00B7 dur ' + Core.formatDurationLabel(n[1]) +
                       ' \u00B7 vel ' + n[4] +
                       (n[5] > 0 ? ' \u00B7 line ' + n[5] : '');
            self.cb.onHoverInfo(info);
          } else {
            self.cb.onHoverInfo('');
          }
        }
      }
      self.canvas.style.cursor = idx >= 0 || (p.y < RULER_H && p.x >= KEYBOARD_W) || (p.x < KEYBOARD_W && p.y >= g.y && p.y < g.y + g.h)
        ? 'pointer' : 'default';
    });

    this.canvas.addEventListener('pointerup', function () {
      self.dragMode = 0;
      self.lastAuditionPitch = -1;
    });

    this.canvas.addEventListener('pointerleave', function () {
      if (self.hoveredNoteIdx !== -1) {
        self.hoveredNoteIdx = -1;
        self.dirty = true;
        if (self.cb.onRequestDraw) self.cb.onRequestDraw();
        if (self.cb.onHoverInfo) self.cb.onHoverInfo('');
      }
    });

    this.canvas.addEventListener('wheel', function (e) {
      e.preventDefault();
      var p = self._canvasPos(e);
      var g = self.gridRect();
      if (e.altKey || e.ctrlKey || e.metaKey) {
        var factor = Math.pow(1.0025, -e.deltaY);
        var nextPpb = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, self.pixelsPerBeat * factor));
        var anchorX = Math.max(0, p.x - g.x);
        var beatAtCursor = self.scrollBeat + anchorX / self.pixelsPerBeat;
        self.pixelsPerBeat = nextPpb;
        self.scrollBeat = beatAtCursor - anchorX / nextPpb;
        self.clampScroll();
        self.dirty = true;
        if (self.cb.onScrollZoom) self.cb.onScrollZoom(self.scrollBeat, self.pixelsPerBeat);
        if (self.cb.onRequestDraw) self.cb.onRequestDraw();
      } else if (e.shiftKey) {
        var delta = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY);
        self.scrollBeat += delta / self.pixelsPerBeat;
        self.clampScroll();
        self.dirty = true;
        if (self.cb.onScrollZoom) self.cb.onScrollZoom(self.scrollBeat, self.pixelsPerBeat);
        if (self.cb.onRequestDraw) self.cb.onRequestDraw();
      } else {
        if (e.deltaX) {
          self.scrollBeat += e.deltaX / self.pixelsPerBeat;
          if (self.cb.onScrollZoom) self.cb.onScrollZoom(self.scrollBeat, self.pixelsPerBeat);
        }
        if (e.deltaY) {
          self.scrollPitchY += e.deltaY * 0.8;
        }
        self.clampScroll();
        self.dirty = true;
        if (self.cb.onRequestDraw) self.cb.onRequestDraw();
      }
    }, { passive: false });
  };

  // =========================================================================
  // STAFF NOTATION VIEW
  // =========================================================================
  var SHARP_SPELLING = [
    [0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [3, 0],
    [3, 1], [4, 0], [4, 1], [5, 0], [5, 1], [6, 0]
  ];
  var FLAT_SPELLING = [
    [0, 0], [1, -1], [1, 0], [2, -1], [2, 0], [3, 0],
    [4, -1], [4, 0], [5, -1], [5, 0], [6, -1], [6, 0]
  ];
  var SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6]; // F C G D A E B
  var FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3];  // B E A D G C F
  var SHARP_TREBLE_POS = [8, 5, 9, 6, 3, 7, 4];
  var SHARP_BASS_POS = [6, 3, 7, 4, 1, 5, 2];
  var FLAT_TREBLE_POS = [4, 7, 3, 6, 2, 5, 1];
  var FLAT_BASS_POS = [2, 5, 1, 4, 0, 3, -1];

  function spellMidi(midi, preferFlat) {
    var oct = Math.floor(midi / 12) - 1;
    var pc = ((midi % 12) + 12) % 12;
    var pair = preferFlat ? FLAT_SPELLING[pc] : SHARP_SPELLING[pc];
    return { diatonic: (oct + 1) * 7 + pair[0], acc: pair[1] };
  }

  function keyDefaultAcc(diatonic, keySharps) {
    var letter = ((diatonic % 7) + 7) % 7;
    if (keySharps > 0) {
      var cnt = Math.min(7, keySharps);
      for (var i = 0; i < cnt; i++) if (SHARP_ORDER[i] === letter) return 1;
    } else if (keySharps < 0) {
      var cnt2 = Math.min(7, -keySharps);
      for (var j = 0; j < cnt2; j++) if (FLAT_ORDER[j] === letter) return -1;
    }
    return 0;
  }

  function classifyDuration(beats) {
    // returns { cls: 0=whole,1=half,2=quarter,3=eighth,4=16th, dotted: bool }
    if (beats >= 3.6) return { cls: 0, dotted: false };
    if (beats >= 2.75) return { cls: 1, dotted: true };
    if (beats >= 1.75) return { cls: 1, dotted: false };
    if (beats >= 1.35) return { cls: 2, dotted: true };
    if (beats >= 0.85) return { cls: 2, dotted: false };
    if (beats >= 0.65) return { cls: 3, dotted: true };
    if (beats >= 0.4) return { cls: 3, dotted: false };
    if (beats >= 0.3) return { cls: 4, dotted: true };
    return { cls: 4, dotted: false };
  }

  function drawAccidentalGlyph(ctx, acc, cx, cy, color, sc) {
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    if (acc === 1) {
      ctx.lineWidth = 1.1 * sc;
      ctx.beginPath();
      ctx.moveTo(cx - 1.7 * sc, cy - 5 * sc); ctx.lineTo(cx - 1.7 * sc, cy + 5 * sc);
      ctx.moveTo(cx + 1.7 * sc, cy - 5.5 * sc); ctx.lineTo(cx + 1.7 * sc, cy + 4.5 * sc);
      ctx.stroke();
      ctx.lineWidth = 1.8 * sc;
      ctx.beginPath();
      ctx.moveTo(cx - 3.6 * sc, cy - 1.4 * sc); ctx.lineTo(cx + 3.6 * sc, cy - 2.6 * sc);
      ctx.moveTo(cx - 3.6 * sc, cy + 2.2 * sc); ctx.lineTo(cx + 3.6 * sc, cy + 1.0 * sc);
      ctx.stroke();
    } else if (acc === -1) {
      ctx.lineWidth = 1.3 * sc;
      ctx.beginPath();
      ctx.moveTo(cx - 2 * sc, cy - 6.8 * sc);
      ctx.lineTo(cx - 2 * sc, cy + 3.6 * sc);
      ctx.bezierCurveTo(cx + 3.8 * sc, cy + 2.2 * sc, cx + 3.4 * sc, cy - 2.0 * sc, cx - 2 * sc, cy - 0.6 * sc);
      ctx.stroke();
    } else if (acc === 0) {
      ctx.lineWidth = 1.1 * sc;
      ctx.beginPath();
      ctx.moveTo(cx - 1.8 * sc, cy - 5.5 * sc); ctx.lineTo(cx - 1.8 * sc, cy + 2.2 * sc);
      ctx.moveTo(cx + 1.8 * sc, cy - 2.2 * sc); ctx.lineTo(cx + 1.8 * sc, cy + 5.5 * sc);
      ctx.stroke();
      ctx.lineWidth = 1.7 * sc;
      ctx.beginPath();
      ctx.moveTo(cx - 1.8 * sc, cy - 1.4 * sc); ctx.lineTo(cx + 1.8 * sc, cy - 2.2 * sc);
      ctx.moveTo(cx - 1.8 * sc, cy + 2.2 * sc); ctx.lineTo(cx + 1.8 * sc, cy + 1.4 * sc);
      ctx.stroke();
    }
  }

  function drawClef(ctx, kind, x, bottomY, color) {
    // kind: 0=treble, 1=bass, 2=percussion
    if (kind === 2) {
      var midY = bottomY - 2 * LINE_SPACE;
      ctx.fillStyle = color;
      ctx.fillRect(x + 2, midY - 7, 2.8, 14);
      ctx.fillRect(x + 7.2, midY - 7, 2.8, 14);
      return;
    }
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineCap = 'round';
    if (kind === 0) {
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(x + 9, bottomY + 7);
      ctx.lineTo(x + 9, bottomY - 35);
      ctx.bezierCurveTo(x + 17, bottomY - 28, x + 2, bottomY - 19, x + 3, bottomY - 11);
      ctx.bezierCurveTo(x + 4, bottomY - 2, x + 16, bottomY - 3, x + 15, bottomY - 11);
      ctx.bezierCurveTo(x + 14, bottomY - 17, x + 6, bottomY - 16, x + 6, bottomY - 10);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x + 7.5, bottomY + 7, 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      var fY = bottomY - 3 * LINE_SPACE;
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.arc(x + 5, fY, 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x + 4, fY);
      ctx.bezierCurveTo(x + 16, fY - 10, x + 17, bottomY - 6, x + 2, bottomY - 1);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x + 16.5, fY - 3.5, 1.5, 0, Math.PI * 2);
      ctx.arc(x + 16.5, fY + 3.5, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawKeySig(ctx, sharps, isBass, x, bottomY, color) {
    if (!sharps) return;
    var count = Math.min(7, Math.abs(sharps));
    for (var i = 0; i < count; i++) {
      var pos = sharps > 0 ? (isBass ? SHARP_BASS_POS[i] : SHARP_TREBLE_POS[i])
                           : (isBass ? FLAT_BASS_POS[i] : FLAT_TREBLE_POS[i]);
      var cy = bottomY - pos * (LINE_SPACE * 0.5);
      drawAccidentalGlyph(ctx, sharps > 0 ? 1 : -1, x + i * 6.5, cy, color, 0.85);
    }
  }

  function drawTimeSig(ctx, num, den, x, bottomY, color) {
    ctx.fillStyle = color;
    ctx.font = '700 13px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(num), x + 5, bottomY - 3 * LINE_SPACE);
    ctx.fillText(String(den), x + 5, bottomY - 1 * LINE_SPACE);
    ctx.textAlign = 'left';
  }

  function StaffView(canvas, callbacks) {
    this.canvas = canvas;
    this.cb = callbacks || {};
    this.score = null;
    this.measures = [];
    this.mutedMask = 0;
    this.hiddenMask = 0;
    this.playheadBeat = 0;
    this.isPlaying = false;
    this.highlightedSourceLine = 0;
    this.scrollBeat = 0;
    this.pixelsPerBeat = 60;
    this.scrollY = 0;
    this.totalStaffH = 0;
    this.dark = false;
    this.width = 0;
    this.height = 0;
    this.hoveredNoteIdx = -1;
    this.dragRuler = false;
    this.sectionHits = [];
    this.noteHits = [];
    this.dirty = true;
    this._bindEvents();
  }

  StaffView.prototype.buildRows = function () {
    var sc = this.score;
    if (!sc || !sc.tracks || !sc.tracks.length) return [];
    var rows = [];
    var y = 38;
    for (var i = 0; i < sc.tracks.length; i++) {
      var tr = sc.tracks[i];
      if (isMaskSet(this.hiddenMask, tr.channel)) continue;
      var isDrum = !!tr.is_drum;
      var isGrand = !isDrum && (tr.program <= 7 || (tr.min_note < 55 && tr.max_note > 64));
      var isBass = !isDrum && !isGrand && ((tr.min_note + tr.max_note) * 0.5 < 58);
      var trebleBot = y + 4 * LINE_SPACE;
      var bassBot = isGrand ? trebleBot + 62 : trebleBot;
      rows.push({
        channel: tr.channel,
        name: tr.name,
        isDrum: isDrum,
        isGrand: isGrand,
        isBass: isBass,
        trebleBot: trebleBot,
        bassBot: bassBot
      });
      y = bassBot + 54;
    }
    this.totalStaffH = y + 20;
    return rows;
  };

  StaffView.prototype.totalGridBeats = function () {
    return this.score ? Math.max(16, Math.ceil(this.score.total_beats || 0) + 8) : 32;
  };

  StaffView.prototype.clampScroll = function () {
    var cw = Math.max(1, this.width - STAFF_MARGIN_W);
    var visBeats = this.pixelsPerBeat > 0 ? cw / this.pixelsPerBeat : 0;
    this.scrollBeat = Math.max(0, Math.min(Math.max(0, this.totalGridBeats() - visBeats), this.scrollBeat));
    var ch = Math.max(1, this.height - RULER_H);
    this.scrollY = Math.max(0, Math.min(Math.max(0, this.totalStaffH - ch), this.scrollY));
  };

  StaffView.prototype.setScore = function (score, refit) {
    this.score = score;
    this.measures = Core.buildMeasures(score, (score ? score.total_beats : 0) + 32);
    this.hoveredNoteIdx = -1;
    if (refit) this.scrollBeat = 0;
    this.scrollY = 0;
    this.dirty = true;
  };

  StaffView.prototype.setScroll = function (scrollBeat, ppb, notify) {
    this.pixelsPerBeat = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, ppb));
    this.scrollBeat = scrollBeat;
    this.clampScroll();
    this.dirty = true;
    if (notify && this.cb.onScrollZoom) this.cb.onScrollZoom(this.scrollBeat, this.pixelsPerBeat);
  };

  StaffView.prototype.fitScore = function (notify) {
    this.scrollBeat = 0;
    this.scrollY = 0;
    this.clampScroll();
    this.dirty = true;
    if (notify !== false && this.cb.onScrollZoom) this.cb.onScrollZoom(this.scrollBeat, this.pixelsPerBeat);
  };

  StaffView.prototype.ensurePlayheadVisible = function () {
    var cw = Math.max(0, this.width - STAFF_MARGIN_W);
    var visBeats = this.pixelsPerBeat > 0 ? cw / this.pixelsPerBeat : 0;
    if (visBeats <= 0) return;
    if (this.playheadBeat < this.scrollBeat || this.playheadBeat > this.scrollBeat + visBeats * 0.88) {
      this.setScroll(Math.max(0, this.playheadBeat - visBeats * 0.15), this.pixelsPerBeat, true);
    }
  };

  StaffView.prototype.draw = function (dark) {
    this.dark = !!dark;
    var dim = setupCanvasSize(this.canvas);
    var ctx = dim.ctx;
    this.width = dim.w;
    this.height = dim.h;

    var T = Core.getTheme(this.dark);
    var rows = this.buildRows();
    this.clampScroll();

    var canvasRect = { x: STAFF_MARGIN_W, y: RULER_H, w: Math.max(0, this.width - STAFF_MARGIN_W), h: Math.max(0, this.height - RULER_H) };
    var ppb = this.pixelsPerBeat;
    var visStart = this.scrollBeat;
    var visEnd = visStart + canvasRect.w / ppb;
    var sc = this.score;

    ctx.fillStyle = col(T.staffBg);
    ctx.fillRect(0, 0, this.width, this.height);
    if (canvasRect.w <= 0 || canvasRect.h <= 0) return;

    var measures = this.measures;
    if (measures.length === 0 || measures[measures.length - 1].endBeat < visEnd + 8) {
      measures = Core.buildMeasures(sc, visEnd + 16);
      this.measures = measures;
    }
    var firstM = Core.firstMeasureForBeat(measures, visStart - 4);
    var lastM = firstM;
    while (lastM < measures.length && measures[lastM].startBeat <= visEnd + 2) lastM++;

    this.noteHits = [];

    // 1. Scrolling staff canvas
    ctx.save();
    ctx.beginPath();
    ctx.rect(canvasRect.x, canvasRect.y, canvasRect.w, canvasRect.h);
    ctx.clip();

    var lineInk = col(T.staffLineInk);
    var noteInk = col(T.staffNoteInk);
    var subtleInk = col(T.staffSubtleInk);

    for (var ri = 0; ri < rows.length; ri++) {
      var row = rows[ri];
      var tBot = RULER_H + row.trebleBot - this.scrollY;
      var bBot = RULER_H + row.bassBot - this.scrollY;
      if (bBot + 40 < canvasRect.y || tBot - 50 > canvasRect.y + canvasRect.h) continue;

      // Five staff lines
      ctx.fillStyle = lineInk;
      for (var l = 0; l < 5; l++) {
        ctx.fillRect(canvasRect.x, Math.round(tBot - l * LINE_SPACE), canvasRect.w, 1);
        if (row.isGrand) ctx.fillRect(canvasRect.x, Math.round(bBot - l * LINE_SPACE), canvasRect.w, 1);
      }

      // Measure bar lines + mid-piece key/time changes
      for (var m = firstM; m < lastM; m++) {
        var mi = measures[m];
        var mx = Math.round(canvasRect.x + (mi.startBeat - visStart) * ppb);
        if (m > 0) {
          ctx.fillStyle = lineInk;
          ctx.fillRect(mx, tBot - 4 * LINE_SPACE, 1, (row.isGrand ? bBot : tBot) - (tBot - 4 * LINE_SPACE));
          if (mi.ksChanged && !row.isDrum) {
            if (row.isGrand) {
              drawKeySig(ctx, mi.keySharps, false, mx + 5, tBot, noteInk);
              drawKeySig(ctx, mi.keySharps, true, mx + 5, bBot, noteInk);
            } else {
              drawKeySig(ctx, mi.keySharps, row.isBass, mx + 5, tBot, noteInk);
            }
          }
          if (mi.tsChanged) {
            drawTimeSig(ctx, mi.tsNum, mi.tsDen, mx + 6, tBot, noteInk);
            if (row.isGrand) drawTimeSig(ctx, mi.tsNum, mi.tsDen, mx + 6, bBot, noteInk);
          }
        }
      }

      // Sustain pedal markings below row
      if (sc && sc.pedals && sc.pedals.length) {
        var pedY = (row.isGrand ? bBot : tBot) + 22;
        ctx.strokeStyle = subtleInk;
        ctx.fillStyle = subtleInk;
        ctx.font = 'italic 600 9.5px Georgia, serif';
        ctx.textBaseline = 'middle';
        for (var pi = 0; pi < sc.pedals.length; pi++) {
          var ped = sc.pedals[pi];
          if (ped[2] !== row.channel) continue;
          if (ped[1] < visStart || ped[0] > visEnd) continue;
          var px1 = canvasRect.x + (ped[0] - visStart) * ppb;
          var px2 = canvasRect.x + (ped[1] - visStart) * ppb;
          ctx.fillText('Ped.', px1 + 1, pedY);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(px1 + 22, pedY + 3);
          ctx.lineTo(Math.max(px1 + 24, px2 - 4), pedY + 3);
          ctx.lineTo(Math.max(px1 + 24, px2 - 4), pedY - 2);
          ctx.stroke();
        }
      }

      this._drawRowNotes(ctx, row, tBot, bBot, canvasRect, measures, firstM, lastM, visStart, visEnd, T);
    }

    // Playhead
    var phX = canvasRect.x + (this.playheadBeat - visStart) * ppb;
    if (phX >= canvasRect.x - 1 && phX <= canvasRect.x + canvasRect.w + 1) {
      ctx.fillStyle = col(T.playhead);
      ctx.fillRect(phX - 0.75, canvasRect.y, 1.5, canvasRect.h);
    }
    ctx.restore();

    // 2. Left Margin (track labels, clefs, initial key & time signatures)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, canvasRect.y, STAFF_MARGIN_W, canvasRect.h);
    ctx.clip();
    ctx.fillStyle = col(T.staffBg);
    ctx.fillRect(0, canvasRect.y, STAFF_MARGIN_W, canvasRect.h);

    var initSharps = measures.length ? measures[0].keySharps : 0;
    var initNum = measures.length ? measures[0].tsNum : 4;
    var initDen = measures.length ? measures[0].tsDen : 4;

    for (var li = 0; li < rows.length; li++) {
      var lrow = rows[li];
      var ltBot = RULER_H + lrow.trebleBot - this.scrollY;
      var lbBot = RULER_H + lrow.bassBot - this.scrollY;
      if (lbBot + 30 < canvasRect.y || ltBot - 40 > canvasRect.y + canvasRect.h) continue;

      var trCol = Core.channelColor(lrow.channel, this.dark);
      var pillTop = ltBot - 4 * LINE_SPACE;
      var pillBot = lrow.isGrand ? lbBot : ltBot;
      ctx.fillStyle = trCol;
      ctx.fillRect(4, pillTop, 3, pillBot - pillTop);

      ctx.fillStyle = lineInk;
      for (var ll = 0; ll < 5; ll++) {
        ctx.fillRect(10, Math.round(ltBot - ll * LINE_SPACE), STAFF_MARGIN_W - 11, 1);
        if (lrow.isGrand) ctx.fillRect(10, Math.round(lbBot - ll * LINE_SPACE), STAFF_MARGIN_W - 11, 1);
      }
      if (lrow.isGrand) {
        ctx.fillStyle = noteInk;
        ctx.fillRect(10, pillTop, 1.4, pillBot - pillTop);
      }

      ctx.fillStyle = trCol;
      ctx.font = '600 10.5px system-ui, -apple-system, sans-serif';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(lrow.name, 12, pillTop - 6);

      if (lrow.isDrum) {
        drawClef(ctx, 2, 16, ltBot, noteInk);
        drawTimeSig(ctx, initNum, initDen, 86, ltBot, noteInk);
      } else if (lrow.isGrand) {
        drawClef(ctx, 0, 14, ltBot, noteInk);
        drawClef(ctx, 1, 14, lbBot, noteInk);
        drawKeySig(ctx, initSharps, false, 38, ltBot, noteInk);
        drawKeySig(ctx, initSharps, true, 38, lbBot, noteInk);
        drawTimeSig(ctx, initNum, initDen, 90, ltBot, noteInk);
        drawTimeSig(ctx, initNum, initDen, 90, lbBot, noteInk);
      } else if (lrow.isBass) {
        drawClef(ctx, 1, 14, ltBot, noteInk);
        drawKeySig(ctx, initSharps, true, 38, ltBot, noteInk);
        drawTimeSig(ctx, initNum, initDen, 90, ltBot, noteInk);
      } else {
        drawClef(ctx, 0, 14, ltBot, noteInk);
        drawKeySig(ctx, initSharps, false, 38, ltBot, noteInk);
        drawTimeSig(ctx, initNum, initDen, 90, ltBot, noteInk);
      }
    }
    ctx.fillStyle = col(T.hairline);
    ctx.fillRect(STAFF_MARGIN_W - 1, canvasRect.y, 1, canvasRect.h);
    ctx.restore();

    // 3. Top-left corner + Ruler
    ctx.fillStyle = col(T.rulerBg);
    ctx.fillRect(0, 0, STAFF_MARGIN_W, RULER_H);
    ctx.fillStyle = col(T.hairline);
    ctx.fillRect(STAFF_MARGIN_W - 1, 0, 1, RULER_H);
    ctx.fillRect(0, RULER_H - 1, STAFF_MARGIN_W, 1);

    this._drawRuler(ctx, { x: STAFF_MARGIN_W, y: 0, w: canvasRect.w, h: RULER_H }, measures, firstM, lastM, visStart, visEnd, T);

    this.dirty = false;
  };

  StaffView.prototype._drawRowNotes = function (ctx, row, tBot, bBot, canvasRect, measures, firstM, lastM, visStart, visEnd, T) {
    var sc = this.score;
    if (!sc || !sc.notes || firstM >= lastM) return;
    var ppb = this.pixelsPerBeat;
    var isMuted = isMaskSet(this.mutedMask, row.channel);
    var noteInk = col(T.staffNoteInk, isMuted ? 0.35 : 1);
    var subtleInk = col(T.staffSubtleInk, isMuted ? 0.35 : 0.85);
    var lineInk = col(T.staffLineInk);
    var chArr = Core.channelColorArr(row.channel, this.dark);

    var notes = sc.notes;
    var queryStart = measures[firstM].startBeat - (sc.max_note_duration || 4) - 0.1;
    var queryEnd = measures[lastM - 1].endBeat + 0.1;
    var startIdx = Core.firstNoteForBeat(notes, queryStart);

    var segs = [];
    var measureHas = new Uint8Array((lastM - firstM) * 2);
    var activeAcc = [new Int8Array(128), new Int8Array(128)];
    var curAccBar = -1;

    for (var i = startIdx; i < notes.length; i++) {
      var n = notes[i];
      if (n[0] > queryEnd) break;
      if (n[2] !== row.channel) continue;
      var nEnd = n[0] + n[1];
      if (nEnd <= measures[firstM].startBeat + 1e-6) continue;

      var isActive = !isMuted && this.playheadBeat >= n[0] && this.playheadBeat < nEnd;
      var isCursor = this.highlightedSourceLine > 0 && n[5] === this.highlightedSourceLine;
      var isHover = i === this.hoveredNoteIdx;

      var m = firstM;
      while (m < lastM && measures[m].endBeat <= n[0] + 1e-6) m++;
      var segStart = Math.max(n[0], measures[firstM].startBeat);

      while (m < lastM && segStart < nEnd - 1e-6) {
        var mi = measures[m];
        if (mi.startBeat > nEnd - 1e-6) break;
        if (curAccBar !== m) {
          curAccBar = m;
          for (var s = 0; s < 2; s++) {
            for (var d = 0; d < 128; d++) activeAcc[s][d] = keyDefaultAcc(d, mi.keySharps);
          }
        }
        var segEnd = Math.min(nEnd, mi.endBeat);
        if (segEnd <= segStart + 1e-6) { m++; continue; }

        var subStaff = (row.isGrand && n[3] < 60) ? 1 : 0;
        var staffPos = 0, drawAcc = 99, isX = false, openRing = false;
        if (row.isDrum) {
          var dInfo = Core.drumKeyInfo(n[3]);
          staffPos = dInfo ? dInfo.staffPos : 5;
          isX = dInfo ? dInfo.isX : false;
          openRing = dInfo ? dInfo.openRing : false;
        } else {
          var sp = spellMidi(n[3], mi.keySharps < 0);
          var useBass = row.isBass || (row.isGrand && subStaff === 1);
          staffPos = sp.diatonic - (useBass ? 18 : 30);
          var dc = Math.max(0, Math.min(127, sp.diatonic));
          if (activeAcc[subStaff][dc] !== sp.acc) {
            drawAcc = sp.acc;
            activeAcc[subStaff][dc] = sp.acc;
          }
        }
        var dcInfo = classifyDuration(segEnd - segStart);
        segs.push({
          m: m,
          subStaff: subStaff,
          startBeat: segStart,
          endBeat: segEnd,
          tickBucket: Math.round(segStart * 192),
          durClass: dcInfo.cls,
          dotted: dcInfo.dotted,
          staffPos: staffPos,
          acc: drawAcc,
          isX: isX,
          openRing: openRing,
          tiedNext: nEnd > mi.endBeat + 1e-6,
          isActive: isActive,
          isCursor: isCursor,
          isHover: isHover,
          noteIndex: i,
          channel: n[2],
          midi: n[3],
          vel: n[4],
          line: n[5],
          col: n[6]
        });
        measureHas[(m - firstM) * 2 + subStaff] = 1;
        segStart = segEnd;
        m++;
      }
    }

    // Whole-measure rests for empty measures
    ctx.fillStyle = subtleInk;
    for (var rm = firstM; rm < lastM; rm++) {
      var rmi = measures[rm];
      var rcx = canvasRect.x + ((rmi.startBeat + rmi.endBeat) * 0.5 - visStart) * ppb;
      if (!measureHas[(rm - firstM) * 2]) ctx.fillRect(rcx - 5, tBot - 3 * LINE_SPACE, 10, 3.5);
      if (row.isGrand && !measureHas[(rm - firstM) * 2 + 1]) ctx.fillRect(rcx - 5, bBot - 3 * LINE_SPACE, 10, 3.5);
    }

    if (!segs.length) return;

    // Group simultaneous notes into chords (by subStaff + tickBucket)
    var chordMap = Object.create(null);
    var chords = [];
    for (var si = 0; si < segs.length; si++) {
      var sg = segs[si];
      var key = sg.subStaff + ':' + sg.tickBucket;
      var chObj = chordMap[key];
      if (!chObj) {
        chObj = {
          subStaff: sg.subStaff,
          m: sg.m,
          startBeat: sg.startBeat,
          durClass: sg.durClass,
          minPos: sg.staffPos,
          maxPos: sg.staffPos,
          items: []
        };
        chordMap[key] = chObj;
        chords.push(chObj);
      }
      chObj.items.push(sg);
      chObj.minPos = Math.min(chObj.minPos, sg.staffPos);
      chObj.maxPos = Math.max(chObj.maxPos, sg.staffPos);
      chObj.durClass = Math.max(chObj.durClass, sg.durClass);
    }
    chords.sort(function (a, b) { return a.subStaff !== b.subStaff ? a.subStaff - b.subStaff : a.startBeat - b.startBeat; });

    // Compute stem direction & geometry per chord, and group beams for 8th/16th notes
    for (var ci = 0; ci < chords.length; ci++) {
      var ch = chords[ci];
      var botY = ch.subStaff === 1 ? bBot : tBot;
      ch.cx = canvasRect.x + (ch.startBeat - visStart) * ppb + 6;
      var avgPos = (ch.minPos + ch.maxPos) * 0.5;
      ch.stemUp = row.isDrum ? true : (avgPos < 4);
      ch.stemX = ch.stemUp ? ch.cx + 4.3 : ch.cx - 4.3;
      var baseY = botY - (ch.stemUp ? ch.minPos : ch.maxPos) * (LINE_SPACE * 0.5);
      var extY = botY - (ch.stemUp ? ch.maxPos : ch.minPos) * (LINE_SPACE * 0.5);
      ch.stemStartY = baseY;
      ch.stemEndY = ch.stemUp ? Math.min(extY - 24, botY - 4 * LINE_SPACE) : Math.max(extY + 24, botY);
      ch.beamed = false;
    }

    // Beam runs (consecutive 8th/16th chords in the same beat & measure & subStaff)
    var bIdx = 0;
    while (bIdx < chords.length) {
      var c0 = chords[bIdx];
      if (c0.durClass < 3) { bIdx++; continue; }
      var beatGroup = Math.floor(c0.startBeat - measures[c0.m].startBeat + 1e-4);
      var bEnd = bIdx + 1;
      while (bEnd < chords.length) {
        var cn = chords[bEnd];
        if (cn.subStaff !== c0.subStaff || cn.m !== c0.m || cn.durClass < 3) break;
        var bg = Math.floor(cn.startBeat - measures[cn.m].startBeat + 1e-4);
        if (bg !== beatGroup || cn.cx - chords[bEnd - 1].cx > 80) break;
        bEnd++;
      }
      if (bEnd - bIdx >= 2) {
        var upVotes = 0;
        for (var k = bIdx; k < bEnd; k++) upVotes += chords[k].stemUp ? 1 : -1;
        var beamUp = row.isDrum ? true : upVotes >= 0;
        var beamY = beamUp ? 1e9 : -1e9;
        var bBotRef = c0.subStaff === 1 ? bBot : tBot;
        for (var k2 = bIdx; k2 < bEnd; k2++) {
          var ck = chords[k2];
          ck.stemUp = beamUp;
          ck.stemX = beamUp ? ck.cx + 4.3 : ck.cx - 4.3;
          ck.stemStartY = bBotRef - (beamUp ? ck.minPos : ck.maxPos) * (LINE_SPACE * 0.5);
          var tip = beamUp ? (bBotRef - ck.maxPos * (LINE_SPACE * 0.5) - 24) : (bBotRef - ck.minPos * (LINE_SPACE * 0.5) + 24);
          beamY = beamUp ? Math.min(beamY, tip) : Math.max(beamY, tip);
          ck.beamed = true;
        }
        for (var k3 = bIdx; k3 < bEnd; k3++) chords[k3].stemEndY = beamY;

        ctx.strokeStyle = noteInk;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(chords[bIdx].stemX, beamY);
        ctx.lineTo(chords[bEnd - 1].stemX, beamY);
        ctx.stroke();

        // Secondary beam for 16th notes
        var beamDir = beamUp ? 5 : -5;
        for (var k4 = bIdx; k4 < bEnd; k4++) {
          if (chords[k4].durClass >= 4) {
            var x1 = chords[k4].stemX;
            var x2 = (k4 + 1 < bEnd && chords[k4 + 1].durClass >= 4) ? chords[k4 + 1].stemX : (k4 > bIdx ? x1 - 7 : x1 + 7);
            ctx.lineWidth = 2.6;
            ctx.beginPath();
            ctx.moveTo(x1, beamY + beamDir);
            ctx.lineTo(x2, beamY + beamDir);
            ctx.stroke();
          }
        }
      }
      bIdx = bEnd;
    }

    // Draw stems, flags, ledger lines, noteheads, accidentals, dots, ties
    for (var di = 0; di < chords.length; di++) {
      var dch = chords[di];
      var dBot = dch.subStaff === 1 ? bBot : tBot;

      // Stem & unbeamed flags
      if (dch.durClass >= 1) {
        ctx.strokeStyle = noteInk;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(dch.stemX, dch.stemStartY);
        ctx.lineTo(dch.stemX, dch.stemEndY);
        ctx.stroke();

        if (!dch.beamed && dch.durClass >= 3) {
          var fDir = dch.stemUp ? 1 : -1;
          var flags = dch.durClass === 4 ? 2 : 1;
          for (var fl = 0; fl < flags; fl++) {
            var fy = dch.stemEndY + fl * 5 * fDir;
            ctx.beginPath();
            ctx.moveTo(dch.stemX, fy);
            ctx.quadraticCurveTo(dch.stemX + 8, fy + 4 * fDir, dch.stemX + 5, fy + 13 * fDir);
            ctx.stroke();
          }
        }
      }

      for (var ii = 0; ii < dch.items.length; ii++) {
        var it = dch.items[ii];
        var cy = dBot - it.staffPos * (LINE_SPACE * 0.5);
        var cx = dch.cx;

        // Ledger lines
        if (!row.isDrum) {
          ctx.fillStyle = lineInk;
          for (var lp = -2; lp >= it.staffPos; lp -= 2) {
            ctx.fillRect(cx - 7.5, Math.round(dBot - lp * (LINE_SPACE * 0.5)), 15, 1);
          }
          for (var hp = 10; hp <= it.staffPos; hp += 2) {
            ctx.fillRect(cx - 7.5, Math.round(dBot - hp * (LINE_SPACE * 0.5)), 15, 1);
          }
        }

        // Cursor sync halo
        if (it.isCursor) {
          ctx.strokeStyle = col(T.cursorHalo, 0.95);
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(cx, cy, 7.5, 0, Math.PI * 2);
          ctx.stroke();
        }

        var headCol = it.isActive ? col(chArr, 1.0) : (it.isHover ? col(chArr, 0.9) : noteInk);

        // Accidental
        if (it.acc !== 99) {
          drawAccidentalGlyph(ctx, it.acc, cx - 10.5, cy, headCol, 0.92);
        }

        // Notehead
        if (it.isX) {
          ctx.strokeStyle = headCol;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(cx - 4, cy - 3.5); ctx.lineTo(cx + 4, cy + 3.5);
          ctx.moveTo(cx - 4, cy + 3.5); ctx.lineTo(cx + 4, cy - 3.5);
          ctx.stroke();
          if (it.openRing) {
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.arc(cx, cy - 7, 2.5, 0, Math.PI * 2);
            ctx.stroke();
          }
        } else {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(-0.32);
          ctx.beginPath();
          ctx.ellipse(0, 0, it.durClass === 0 ? 5.6 : 4.8, 3.4, 0, 0, Math.PI * 2);
          if (it.durClass <= 1) {
            ctx.strokeStyle = headCol;
            ctx.lineWidth = 1.6;
            ctx.stroke();
          } else {
            ctx.fillStyle = headCol;
            ctx.fill();
          }
          ctx.restore();
        }

        // Dot
        if (it.dotted) {
          ctx.fillStyle = headCol;
          ctx.beginPath();
          ctx.arc(cx + 8, (it.staffPos % 2 === 0) ? cy - 2 : cy, 1.6, 0, Math.PI * 2);
          ctx.fill();
        }

        // Tie across barline
        if (it.tiedNext) {
          var tieW = Math.max(12, (it.endBeat - it.startBeat) * ppb - 4);
          var tieDir = dch.stemUp ? 1 : -1;
          ctx.strokeStyle = headCol;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(cx + 5, cy + tieDir * 3);
          ctx.quadraticCurveTo(cx + 5 + tieW * 0.5, cy + tieDir * 11, cx + 5 + tieW, cy + tieDir * 3);
          ctx.stroke();
        }

        this.noteHits.push({
          rect: { x: cx - 7, y: cy - 6, w: 14, h: 12 },
          noteIndex: it.noteIndex,
          channel: it.channel,
          midi: it.midi,
          vel: it.vel,
          line: it.line,
          col: it.col,
          startBeat: it.startBeat,
          dur: it.endBeat - it.startBeat,
          trackName: row.name
        });
      }
    }
  };

  StaffView.prototype._drawRuler = function (ctx, rect, measures, firstM, lastM, visStart, visEnd, T) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();
    ctx.fillStyle = col(T.rulerBg);
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.fillStyle = col(T.hairline);
    ctx.fillRect(rect.x, rect.y + rect.h - 1, rect.w, 1);

    var ppb = this.pixelsPerBeat;
    var lastLblX = -1000;
    ctx.font = '500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'alphabetic';
    for (var m = firstM; m < lastM && m < measures.length; m++) {
      var mx = Math.round(rect.x + (measures[m].startBeat - visStart) * ppb);
      ctx.fillStyle = col(T.prBarLine);
      ctx.fillRect(mx, rect.y + rect.h - 10, 1, 10);
      if (mx - lastLblX >= 28) {
        ctx.fillStyle = col(T.rulerText);
        ctx.fillText(String(measures[m].barNum), mx + 4, rect.y + rect.h - 3);
        lastLblX = mx;
      }
    }

    this.sectionHits = [];
    var sc = this.score;
    if (sc && sc.sections && sc.sections.length) {
      ctx.font = '600 9.5px system-ui, -apple-system, sans-serif';
      ctx.textBaseline = 'middle';
      for (var i = 0; i < sc.sections.length; i++) {
        var sec = sc.sections[i];
        if (sec.start_beat + sec.length_beats < visStart || sec.start_beat > visEnd) continue;
        var sx = rect.x + (sec.start_beat - visStart) * ppb;
        var title = '[' + sec.name + ']';
        var tw = ctx.measureText(title).width;
        var pr = { x: sx + 2, y: 2, w: tw + 10, h: 13 };
        roundRectPath(ctx, pr.x, pr.y, pr.w, pr.h, 3.5);
        ctx.fillStyle = col(T.sectionPillBg);
        ctx.fill();
        ctx.fillStyle = col(T.sectionPillText);
        ctx.fillText(title, pr.x + 5, pr.y + pr.h * 0.5 + 0.5);
        this.sectionHits.push({ rect: pr, startBeat: sec.start_beat, sourceLine: sec.source_line });
      }
    }

    var phX = rect.x + (this.playheadBeat - visStart) * ppb;
    if (phX >= rect.x - 6 && phX <= rect.x + rect.w + 6) {
      ctx.fillStyle = col(T.playhead);
      ctx.beginPath();
      ctx.moveTo(phX - 5, rect.y + rect.h - 10);
      ctx.lineTo(phX + 5, rect.y + rect.h - 10);
      ctx.lineTo(phX, rect.y + rect.h);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  };

  StaffView.prototype._canvasPos = function (e) {
    var rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  StaffView.prototype._hitNote = function (x, y) {
    for (var i = this.noteHits.length - 1; i >= 0; i--) {
      if (ptInRect(x, y, this.noteHits[i].rect)) return this.noteHits[i];
    }
    return null;
  };

  StaffView.prototype._bindEvents = function () {
    var self = this;
    this.canvas.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      var p = self._canvasPos(e);
      if (p.y < RULER_H && p.x >= STAFF_MARGIN_W) {
        for (var i = 0; i < self.sectionHits.length; i++) {
          if (ptInRect(p.x, p.y, self.sectionHits[i].rect)) {
            if (self.cb.onSeek) self.cb.onSeek(self.sectionHits[i].startBeat);
            if (self.sectionHits[i].sourceLine > 0 && self.cb.onSelectSource) {
              self.cb.onSelectSource(self.sectionHits[i].sourceLine, 1);
            }
            return;
          }
        }
        self.dragRuler = true;
        self.canvas.setPointerCapture(e.pointerId);
        if (self.cb.onSeek) self.cb.onSeek(Math.max(0, self.scrollBeat + (p.x - STAFF_MARGIN_W) / self.pixelsPerBeat));
        return;
      }

      var hit = self._hitNote(p.x, p.y);
      if (hit) {
        if (self.cb.onAudition) self.cb.onAudition(hit.channel, hit.midi, hit.vel);
        if (hit.line > 0 && self.cb.onSelectSource) self.cb.onSelectSource(hit.line, hit.col || 1);
        return;
      }

      if (p.x >= STAFF_MARGIN_W && p.y >= RULER_H) {
        self.dragRuler = true;
        self.canvas.setPointerCapture(e.pointerId);
        if (self.cb.onSeek) self.cb.onSeek(Math.max(0, self.scrollBeat + (p.x - STAFF_MARGIN_W) / self.pixelsPerBeat));
      }
    });

    this.canvas.addEventListener('pointermove', function (e) {
      var p = self._canvasPos(e);
      if (self.dragRuler) {
        if (self.cb.onSeek) self.cb.onSeek(Math.max(0, self.scrollBeat + (p.x - STAFF_MARGIN_W) / self.pixelsPerBeat));
        return;
      }
      var hit = self._hitNote(p.x, p.y);
      var idx = hit ? hit.noteIndex : -1;
      if (idx !== self.hoveredNoteIdx) {
        self.hoveredNoteIdx = idx;
        self.dirty = true;
        if (self.cb.onRequestDraw) self.cb.onRequestDraw();
        if (self.cb.onHoverInfo) {
          if (hit) {
            var pname = hit.channel === 9 ? Core.drumNameForKey(hit.midi) : Core.midiNoteName(hit.midi);
            var lcd = Core.lcdPosition(self.score, hit.startBeat);
            self.cb.onHoverInfo(
              pname + ' \u00B7 ' + hit.trackName + ' \u00B7 Bar ' + lcd.bar + '.' + lcd.beat +
              ' \u00B7 vel ' + hit.vel + (hit.line > 0 ? ' \u00B7 line ' + hit.line : '')
            );
          } else {
            self.cb.onHoverInfo('');
          }
        }
      }
      self.canvas.style.cursor = (hit || (p.y < RULER_H && p.x >= STAFF_MARGIN_W)) ? 'pointer' : 'default';
    });

    this.canvas.addEventListener('pointerup', function () {
      self.dragRuler = false;
    });

    this.canvas.addEventListener('pointerleave', function () {
      if (self.hoveredNoteIdx !== -1) {
        self.hoveredNoteIdx = -1;
        self.dirty = true;
        if (self.cb.onRequestDraw) self.cb.onRequestDraw();
        if (self.cb.onHoverInfo) self.cb.onHoverInfo('');
      }
    });

    this.canvas.addEventListener('wheel', function (e) {
      e.preventDefault();
      var p = self._canvasPos(e);
      if (e.altKey || e.ctrlKey || e.metaKey) {
        var factor = Math.pow(1.0025, -e.deltaY);
        var nextPpb = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, self.pixelsPerBeat * factor));
        var anchorX = Math.max(0, p.x - STAFF_MARGIN_W);
        var beatAtCursor = self.scrollBeat + anchorX / self.pixelsPerBeat;
        self.pixelsPerBeat = nextPpb;
        self.scrollBeat = beatAtCursor - anchorX / nextPpb;
        self.clampScroll();
        self.dirty = true;
        if (self.cb.onScrollZoom) self.cb.onScrollZoom(self.scrollBeat, self.pixelsPerBeat);
        if (self.cb.onRequestDraw) self.cb.onRequestDraw();
      } else if (e.shiftKey) {
        var d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY);
        self.scrollBeat += d / self.pixelsPerBeat;
        self.clampScroll();
        self.dirty = true;
        if (self.cb.onScrollZoom) self.cb.onScrollZoom(self.scrollBeat, self.pixelsPerBeat);
        if (self.cb.onRequestDraw) self.cb.onRequestDraw();
      } else {
        if (e.deltaX) {
          self.scrollBeat += e.deltaX / self.pixelsPerBeat;
          if (self.cb.onScrollZoom) self.cb.onScrollZoom(self.scrollBeat, self.pixelsPerBeat);
        }
        if (e.deltaY) self.scrollY += e.deltaY * 0.8;
        self.clampScroll();
        self.dirty = true;
        if (self.cb.onRequestDraw) self.cb.onRequestDraw();
      }
    }, { passive: false });
  };

  global.FlowNoteViews = {
    PianoRollView: PianoRollView,
    StaffView: StaffView
  };
  }
  global.__flownoteInitViews = initViews;
  initViews();
  if (typeof global.__flownoteTryBoot === 'function') global.__flownoteTryBoot();
})(window);
