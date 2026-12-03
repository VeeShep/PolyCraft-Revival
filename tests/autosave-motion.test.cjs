'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), path = require('node:path');
const { verifyMotion, installMotionFrames } = require('./coop-autosave-motion.cjs');
test('moving autosave acceptance requires four participants, actual travel, completed normal save and overlapping held input', () => {
  const valid = { participants: 4, distance: 7, inputs: [{ startedAt: 90, endedAt: 150 }], guestFrames: [{ milliseconds: 17 }], timing: { records: [{ phase: 'checkpoint', startedAt: 100, endedAt: 120 }], frames: [17], status: [{ text: 'Saving…' }, { text: 'Saved locally at 12:00' }] } };
  verifyMotion(valid);
  for (const mutate of [f => { f.participants = 1; }, f => { f.distance = 0; }, f => { f.inputs[0].endedAt = 100; }, f => { f.inputs[0].startedAt = 120; }, f => { f.timing.records = []; }, f => { f.timing.status.pop(); }, f => { f.guestFrames = []; }]) {
    const value = structuredClone(valid); mutate(value); assert.throws(() => verifyMotion(value), assert.AssertionError);
  }
});
test('passive moving frame observation stops without changing game updates and bounds its samples', () => {
  let next; const window = {};
  vm.runInNewContext('(' + installMotionFrames.toString() + ')()', { window, requestAnimationFrame(callback) { next = callback; } });
  next(0); next(17); assert.equal(window.autosaveMotionFrames.frames[0].milliseconds, 17);
  for (let i = 0; i < 8100; i++) next(34 + i * 17);
  assert.equal(window.autosaveMotionFrames.frames.length, 8000);
  next(200000); assert.equal(window.autosaveMotionFrames.count, 8102); assert.ok(window.autosaveMotionFrames.maxMilliseconds > 1000, 'Late slow frames remain observable after raw samples fill.');
  window.autosaveMotionFrames.running = false; const pending = next; next = null; pending(200000); assert.equal(next, null);
});
test('moving autosave CLI refuses missing co-op or earned campaign mode before fixture reads and game launch', () => {
  const { spawnSync } = require('node:child_process');
  for (const flags of [['--autosave-motion'], ['--coop', '--autosave-motion'], ['--coop', '--natural-outpost', '--autosave-motion'], ['--natural-campaign', '--autosave-motion']]) {
    const result = spawnSync(process.execPath, [path.join(__dirname, 'worker-reload-smoke.cjs'), ...flags], { encoding: 'utf8', env: { ...process.env, POLYCRAFT_WORKER_FIXTURE: '/missing-motion-fixture' } });
    assert.equal(result.status, 1); assert.match(result.stderr, /Autosave motion requires/); assert.doesNotMatch(result.stderr, /ENOENT|electron.launch/);
  }
});

test('host frame and Saving UI samples retain wall-clock windows for save-hitch attribution', () => {
  const { installSaveTiming } = require('./save-timing.cjs'); let next, mutation, now = 100;
  const element = { textContent: 'Saving…' }, window = { polycraft: { controls: { manager: () => ({ saveLevel() {} }), checkpoint() {}, writeCheckpoint() {} } } };
  vm.runInNewContext('(' + installSaveTiming.toString() + ')()', { window, performance: { now: () => now }, Date: { now: () => now }, document: { getElementById: () => element }, requestAnimationFrame(callback) { next = callback; }, MutationObserver: class { constructor(callback) { mutation = callback; } observe() {} disconnect() {} } });
  next(0); now = 120; mutation(); now = 400; next(300);
  assert.deepEqual(JSON.parse(JSON.stringify(window.saveTiming.frameIntervals)), [{ startedAt: 100, endedAt: 400, milliseconds: 300 }]);
  assert.equal(window.saveTiming.status[0].wallTime, 120); assert.equal(window.saveTiming.status[0].text, 'Saving…'); window.saveTiming.restore();
});

test('prolonged acceptance refuses a short or sparsely saved sample', () => {
  const value = { observationMs: 900000, elapsedMs: 900000, participants: 4, distance: 100,
    inputs: [{ startedAt: 0, endedAt: 900001 }], guestFrames: [{ milliseconds: 17 }],
    timing: { records: Array.from({ length: 25 }, (_, i) => ({ phase: 'checkpoint', startedAt: (i + 1) * 30000, endedAt: (i + 1) * 30000 + 20 })), frames: [17], status: [{ text: 'Saving…' }, { text: 'Saved locally at 12:00' }] } };
  verifyMotion(value);
  for (const mutate of [v => { v.elapsedMs = 899999; }, v => { v.timing.records.pop(); }]) {
    const invalid = structuredClone(value); mutate(invalid); assert.throws(() => verifyMotion(invalid), assert.AssertionError);
  }
});
test('prolonged CLI requires the earned WebRTC room flow before fixture access', () => {
  const { spawnSync } = require('node:child_process');
  for (const flags of [['--endurance'], ['--coop', '--autosave-motion', '--endurance'], ['--coop', '--natural-campaign', '--autosave-motion', '--room-code', '--endurance']]) {
    const result = spawnSync(process.execPath, [path.join(__dirname, 'worker-reload-smoke.cjs'), ...flags], { encoding: 'utf8', env: { ...process.env, POLYCRAFT_WORKER_FIXTURE: '/missing-endurance-fixture' } });
    assert.equal(result.status, 1); assert.match(result.stderr, /Prolonged acceptance requires/); assert.doesNotMatch(result.stderr, /ENOENT|electron.launch/);
  }
});

test('movement failure reports the actual blocking predicates without forcing focus or masking the guard', async () => {
  const canvas = {}, world = { movement: { available: () => true, nativeFocused: true, canvas }, controls: { paused: false, app: { globals: { camera: { matrix: [1,0,0,0,0,0,0,0,1] } } } },
    identity: { entity: 'hero' }, scene: { snapshot: {}, entities: new Map([['hero', { record: { location: [0,0,0] } }]]) }, connection: { state: 'connected', closed: false }, lifeState: { phase: 'normal' }, localMenu: () => false };
  const document = { hasFocus: () => true, activeElement: canvas, querySelector: () => null, getElementById: () => ({ hidden: true }) };
  const window = { guestWorld: world, desktop: { windowFocused: async () => true } };
  const read = vm.runInNewContext('(' + require('./coop-autosave-motion.cjs').movementKey.toString() + ')', { window, document });
  assert.equal(await read([10,0,0]), 'd');
  world.movement.available = () => false; world.resyncing = true;
  for (const native of [true, null]) {
    if (native === null) window.desktop.windowFocused = async () => { throw new Error('private native detail'); };
    await assert.rejects(read([10,0,0]), error => {
      assert.match(error.message, /^Moving autosave input unavailable:/);
      const details = JSON.parse(error.message.slice(error.message.indexOf(':') + 1));
      assert.equal(details.resyncing, true); assert.equal(details.documentFocused, true); assert.equal(details.nativeFocused, true); assert.equal(details.nativeWindowFocused, native);
      assert.equal(details.canvasFocused, true); assert.equal(details.dialogOpen, false); assert.equal(details.launcherVisible, false); assert.doesNotMatch(error.message, /private native detail/); return true;
    });
  }
});
