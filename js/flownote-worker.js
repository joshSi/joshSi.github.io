/**
 * FlowNote Compiler Web Worker — runs conductor_wasm.wasm off the main thread.
 *
 * Messages in:
 *   { id, type: 'compile', source, bpm, mode }  -> { id, ok, bpm, events, score, midi_b64 } | { id, ok:false, error, line? }
 *   { id, type: 'decompile', midiBytes }        -> { id, ok, source } | { id, ok:false, error }
 */
'use strict';

importScripts('/js/vendor/conductor_wasm.js?v=2026-12-29');

var wasmReady = ConductorWasm({
  locateFile: function (path) {
    return '/js/vendor/' + path + '?v=2026-12-29';
  }
});

function callCompile(mod, source, bpm, mode) {
  var byteLen = mod.lengthBytesUTF8(source) + 1;
  var srcPtr = mod._malloc(byteLen);
  if (!srcPtr) return { ok: false, error: 'Out of memory in compiler' };
  var resPtr = 0;
  try {
    mod.stringToUTF8(source, srcPtr, byteLen);
    var bpmInt = (typeof bpm === 'number' && bpm > 0) ? (bpm | 0) : 0;
    var fullInt = (mode === 'modular') ? 0 : 1;
    resPtr = mod._fn_wasm_compile(srcPtr, bpmInt, fullInt);
    if (!resPtr) return { ok: false, error: 'Compiler returned no output' };
    return JSON.parse(mod.UTF8ToString(resPtr));
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'Compilation failed' };
  } finally {
    mod._free(srcPtr);
    if (resPtr) mod._fn_wasm_free(resPtr);
  }
}

function callDecompile(mod, bytes) {
  var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  var ptr = mod._malloc(u8.length);
  if (!ptr) return { ok: false, error: 'Out of memory importing MIDI' };
  var resPtr = 0;
  try {
    mod.HEAPU8.set(u8, ptr);
    resPtr = mod._fn_wasm_decompile(ptr, u8.length);
    if (!resPtr) return { ok: false, error: 'MIDI import returned no output' };
    return JSON.parse(mod.UTF8ToString(resPtr));
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'MIDI import failed' };
  } finally {
    mod._free(ptr);
    if (resPtr) mod._fn_wasm_free(resPtr);
  }
}

self.onmessage = function (ev) {
  var msg = ev.data || {};
  wasmReady.then(function (mod) {
    var result;
    if (msg.type === 'compile') {
      result = callCompile(mod, String(msg.source || ''), msg.bpm, msg.mode);
    } else if (msg.type === 'decompile') {
      result = callDecompile(mod, msg.midiBytes);
    } else {
      result = { ok: false, error: 'Unknown worker command' };
    }
    result.id = msg.id;
    self.postMessage(result);
  }).catch(function (err) {
    self.postMessage({
      id: msg.id,
      ok: false,
      wasmInitFailed: true,
      error: (err && err.message) || 'Failed to initialize WebAssembly compiler'
    });
  });
};
