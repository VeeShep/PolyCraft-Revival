'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { checkpoint, measure, validateCheckpointTiming } = require('../desktop/performance.js');
const { Saves, emptyState } = require('../desktop/saves.cjs');

test('checkpoint timing preserves capture/write order and returns without waiting for telemetry', { timeout: 5000 }, async () => {
  const bridge = { state: { privateIsland: 'not-logged' } }, slot = { id: 'private-id' }, events = [], reports = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const controls = { onlineWorld: {}, async checkpoint(value, timing) {
    assert.equal(value, bridge); events.push('capture');
    return measure(timing, 'captureMs', () => measure(timing, 'serializeMs', () => bridge.state));
  } };
  const saving = checkpoint(controls, bridge, async state => { assert.equal(state, bridge.state); events.push('write'); await gate; return slot; }, timing => { reports.push(timing); return new Promise(() => {}); });
  await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(events, ['capture', 'write']); assert.equal(reports.length, 0);
  release(); assert.equal(await saving, slot); assert.equal(reports.length, 1);
  const report = validateCheckpointTiming(reports[0]); assert.equal(report.mode, 'host'); assert.equal(report.outcome, 'ok'); assert.equal(report.phase, 'persist');
  assert.equal(JSON.stringify(report).includes('private'), false);
});

test('capture/write errors retain identity and stage even if reporting throws or rejects', async () => {
  for (const phase of ['capture', 'persist']) for (const asyncReport of [false, true]) {
    const original = new Error('private failure'), reports = [];
    const controls = { async checkpoint() { if (phase === 'capture') throw original; return {}; } };
    await assert.rejects(checkpoint(controls, {}, async () => { throw original; }, timing => {
      reports.push(timing); if (asyncReport) return Promise.reject(new Error('diagnostic failure')); throw new Error('diagnostic failure');
    }), error => error === original);
    const report = validateCheckpointTiming(reports[0]); assert.equal(report.outcome, 'failed'); assert.equal(report.phase, phase); assert.equal(report.mode, 'solo');
    if (phase === 'capture') assert.equal(report.persistMs, 0);
  }
  await new Promise(resolve => setImmediate(resolve));
});

test('performance report trust boundary accepts only fixed labels and bounded numeric fields', () => {
  const valid = { version: 1, mode: 'solo', outcome: 'ok', phase: 'persist', checkpointMs: 5, captureMs: 1, serializeMs: 2, persistMs: 3, totalMs: 8 };
  const copy = validateCheckpointTiming(valid); assert.deepEqual(copy, valid); assert.notEqual(copy, valid);
  for (const change of [{ mode: 'guest' }, { version: 2 }, { outcome: 'private-text' }, { phase: 'private-text' }, { state: { password: 'private' } }, { totalMs: -1 }, { totalMs: Infinity }, { totalMs: NaN }, { totalMs: '8' }, { totalMs: 86400001 }]) {
    assert.throws(() => validateCheckpointTiming({ ...valid, ...change }), /Invalid save performance/);
  }
  const missing = { ...valid }; delete missing.captureMs;
  for (const value of [missing, null, [], 'private']) assert.throws(() => validateCheckpointTiming(value), /Invalid save performance/);
});

test('browser timing module loads before its consumers and exposes the same guarded API', () => {
  const html = fs.readFileSync(path.join(__dirname, '../desktop/index.html'), 'utf8'), root = {};
  const timingScript = html.indexOf('src="performance.js"'); assert.ok(timingScript >= 0);
  for (const consumer of ['controls.js', 'online-world.js', 'host.js']) assert.ok(timingScript < html.indexOf('src="' + consumer + '"'));
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../desktop/performance.js'), 'utf8'), { globalThis: root });
  assert.deepEqual(Object.keys(root.PolycraftPerformance), ['measure', 'checkpoint', 'validateCheckpointTiming']);
});

test('storage timing covers durable commits/readback without persisting telemetry or leaking island data', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'polycraft-performance-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const reports = [], saves = new Saves(directory, undefined, report => { reports.push(report); throw new Error('log unavailable'); });
  const slot = saves.create('private island'); saves.save(slot.id, slot.state);
  assert.equal(reports.length, 1); const report = reports[0]; assert.equal(report.outcome, 'ok'); assert.equal(report.phase, 'readback');
  assert.equal(report.bytes, fs.statSync(saves.file(slot.id)).size);
  for (const key of ['prepareMs', 'serializeMs', 'commitMs', 'readbackMs', 'totalMs']) assert.ok(Number.isFinite(report[key]) && report[key] >= 0);
  assert.equal(JSON.stringify(report).includes('private'), false); assert.equal(JSON.stringify(saves.load(slot.id)).includes('prepareMs'), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(saves.file(slot.id) + '.bak')).state, slot.state);
  saves.onPerformance = () => Promise.reject(new Error('async logger unavailable'));
  assert.equal(saves.save(slot.id, slot.state).id, slot.id); await new Promise(resolve => setImmediate(resolve));
});

test('failed durable storage keeps its original error/recovery and reports the failed phase', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'polycraft-performance-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let fail = false; const original = new Error('private disk failure'), reports = [];
  const io = { ...fs, renameSync(from, to) { if (fail && to.endsWith('.json')) throw original; fs.renameSync(from, to); } };
  const saves = new Saves(directory, io, report => { reports.push(report); throw new Error('log failure'); });
  const slot = saves.create('private'); fail = true; const state = emptyState(); state.cheats.enabled = true;
  assert.throws(() => saves.save(slot.id, state), error => error === original);
  assert.equal(reports[0].outcome, 'failed'); assert.equal(reports[0].phase, 'commit'); assert.equal(reports[0].readbackMs, 0);
  assert.equal(saves.load(slot.id).state.cheats.everEnabled, true); assert.equal(saves.load(slot.id).state.cheats.enabled, false);
  assert.equal(JSON.stringify(reports).includes('private'), false);
});

test('real solo checkpoint timings preserve pause restoration, cloning and capture error identity', async () => {
  const { Controls } = require('../desktop/controls.js');
  for (const fail of [false, true]) {
    const controls = new Controls(), pauses = [], bridge = { state: { unchanged: 1 } }, timing = {}, original = new Error('capture unavailable');
    controls.ready = () => true; controls.manager = () => ({}); controls.paused = false;
    controls.pause = value => { pauses.push(value); controls.paused = value; }; controls.settle = async () => {};
    controls.writeCheckpoint = () => { if (fail) throw original; };
    if (fail) await assert.rejects(controls.checkpoint(bridge, timing), error => error === original);
    else { const state = await controls.checkpoint(bridge, timing); assert.deepEqual(state, bridge.state); assert.notEqual(state, bridge.state); assert.ok(Number.isFinite(timing.serializeMs)); }
    assert.deepEqual(pauses, [true, false]); assert.equal(controls.paused, false); assert.ok(Number.isFinite(timing.captureMs)); assert.deepEqual(bridge.state, { unchanged: 1 });
  }
});
