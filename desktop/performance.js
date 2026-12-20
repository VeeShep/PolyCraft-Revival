'use strict';
(function (root) {
  const durations = ['checkpointMs', 'captureMs', 'serializeMs', 'persistMs', 'totalMs'];
  function validateCheckpointTiming(value) {
    const keys = ['version', 'mode', 'outcome', 'phase', ...durations];
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key)) ||
        value.version !== 1 || !['solo', 'host'].includes(value.mode) || !['ok', 'failed'].includes(value.outcome) || !['capture', 'persist'].includes(value.phase) ||
        durations.some(key => !Number.isFinite(value[key]) || value[key] < 0 || value[key] > 86400000)) throw new Error('Invalid save performance report.');
    return Object.fromEntries(keys.map(key => [key, value[key]]));
  }
  function measure(timing, phase, read) {
    if (!timing) return read();
    const start = performance.now();
    try { return read(); }
    finally { timing[phase] = (timing[phase] || 0) + performance.now() - start; }
  }
  async function checkpoint(controls, bridge, persist, report) {
    const timing = { version: 1, mode: controls.onlineWorld ? 'host' : 'solo', outcome: 'failed', phase: 'capture',
      checkpointMs: 0, captureMs: 0, serializeMs: 0, persistMs: 0, totalMs: 0 };
    const start = performance.now();
    try {
      const captureStart = performance.now();
      let state;
      try { state = await controls.checkpoint(bridge, timing); }
      finally { timing.checkpointMs = performance.now() - captureStart; }
      timing.phase = 'persist';
      const persistStart = performance.now();
      try { const slot = await persist(state); timing.outcome = 'ok'; return slot; }
      finally { timing.persistMs = performance.now() - persistStart; }
    } finally {
      timing.totalMs = performance.now() - start;
      // Telemetry cannot delay an acknowledgement or replace a save error.
      try { Promise.resolve(report(timing)).catch(() => {}); } catch { /* Diagnostics are best effort. */ }
    }
  }
  const api = { measure, checkpoint, validateCheckpointTiming };
  if (typeof module !== 'undefined') module.exports = api;
  else root.PolycraftPerformance = api;
})(globalThis);
