'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), path = require('node:path');
const { bindHost, bindGuest, focusWindow, observeHero } = require('./coop-room-code.cjs');
test('room rejoin observation reads native hero state without capturing, settling or changing progress', () => {
  const progress = Object.freeze({ xp: 430 }), economy = Object.freeze({ resource: Object.freeze([300, 133]), softCurrency: 61 }), position = Object.freeze([10, 1, 20]);
  const components = { ECResourceCarrier: { getResource: type => [0, 0][type] }, ECFirearm: { mainWeaponName: 'wp_h_shotgun', getAmmo: () => 2 },
    ECInventory: { getHeldWeapon: () => 'wp_h_shotgun' }, ECHealth: { getHealth: () => 50, getMaxHealth: () => 50 } };
  const players = { active: new Map([['saved-hero', { model: { progress }, hero: { getv3Location: () => position, getEC: name => components[name] } }]]),
    registry: { data: { players: [{ id: 'host' }, { id: 'saved-hero' }], economy } }, captureHero() { assert.fail('Observing must not settle or capture a hero.'); } };
  const root = { hostWorld: { players } }, read = vm.runInNewContext('(' + observeHero.toString() + ')', { window: root });
  const result = JSON.parse(JSON.stringify(read('saved-hero')));
  assert.deepEqual(result, { progress: { xp: 430 }, location: [10, 1, 20], health: { current: 50, maximum: 50 },
    inventory: { weapon: 'wp_h_shotgun', mainWeapon: 'wp_h_shotgun', ammo: 2, temporaryAmmo: 0, carried: [0, 0] }, ids: ['host', 'saved-hero'], economy: { resource: [300, 133], softCurrency: 61 }, active: 1 });
  assert.throws(() => read('missing-hero')); assert.equal(players.active.size, 1); assert.equal(progress.xp, 430);
});
test('room UI observation binds the actual host world and forwards transport errors without changing their result', () => {
  const failure = new Error('native error'), calls = [], transport = { onError(...args) { assert.equal(this, transport); calls.push(args); throw failure; } };
  const previous = transport.onError, world = { players: {}, transport }, root = { polycraft: { controls: { onlineWorld: world } } };
  vm.runInNewContext('(' + bindHost.toString() + ')()', { window: root });
  assert.equal(root.hostWorld, world); assert.equal(root.hostSession, transport);
  assert.throws(() => transport.onError('peer', failure, 'extra'), error => error === failure); assert.deepEqual(calls, [['peer', failure, 'extra']]); assert.deepEqual(Array.from(root.workerConnectionErrors), ['native error']);
  root.restoreWorkerRoomErrors(); assert.equal(transport.onError, previous); assert.equal(root.restoreWorkerRoomErrors, undefined);
});
test('room UI observation refuses missing/closed worlds and duplicate observers, and preserves later error handlers', () => {
  for (const world of [null, {}, { players: {}, closed: true }]) assert.throws(() => bindHost({ polycraft: { controls: { onlineWorld: world } } }), /fresh UI-hosted/);
  const world = { players: {}, transport: {} }, root = { polycraft: { controls: { onlineWorld: world } } };
  bindHost(root); assert.throws(() => bindHost(root), /fresh UI-hosted/);
  const later = () => {}; world.transport.onError = later; root.restoreWorkerRoomErrors(); assert.equal(world.transport.onError, later);
});
test('room UI guest binding requires an actual snapshot, live connection and the assigned saved identity', () => {
  const world = { scene: { snapshot: {} }, identity: { playerId: 'saved-hero' }, connection: { closed: false } }, root = { polycraft: { controls: { guestWorld: world } } };
  for (const mutate of [w => { w.scene.snapshot = null; }, w => { w.identity.playerId = 'other-hero'; }, w => { w.connection.closed = true; }]) {
    const bad = structuredClone(world), denied = { polycraft: { controls: { guestWorld: bad } } }; mutate(bad);
    assert.throws(() => bindGuest({ hero: 'saved-hero', root: denied }), /exact saved guest/); assert.equal(denied.guestWorld, undefined); assert.equal(denied.connection, undefined);
  }
  vm.runInNewContext('(' + bindGuest.toString() + ')({hero:"saved-hero"})', { window: root }); assert.equal(root.guestWorld, world); assert.equal(root.connection, world.connection);
});
test('room-code CLI is restricted to the isolated earned four-player motion phase before fixture reads or launch', () => {
  const { spawnSync } = require('node:child_process');
  for (const flags of [['--room-code'], ['--coop', '--room-code'], ['--coop', '--natural-campaign', '--room-code'], ['--coop', '--natural-outpost', '--room-code']]) {
    const result = spawnSync(process.execPath, [path.join(__dirname, 'worker-reload-smoke.cjs'), ...flags], { encoding: 'utf8', env: { ...process.env, POLYCRAFT_WORKER_FIXTURE: '/missing-room-ui-fixture' } });
    assert.equal(result.status, 1); assert.match(result.stderr, /Room-code acceptance requires/); assert.doesNotMatch(result.stderr, /ENOENT|electron.launch/);
  }
});
test('WebRTC room CLI refuses unrelated phases before fixture access or game launch', () => {
  const { spawnSync } = require('node:child_process');
  for (const flags of [['--room-webrtc'], ['--coop', '--room-webrtc'], ['--coop', '--natural-campaign', '--autosave-motion', '--room-webrtc']]) {
    const result = spawnSync(process.execPath, [path.join(__dirname, 'worker-reload-smoke.cjs'), ...flags], { encoding: 'utf8', env: { ...process.env, POLYCRAFT_WORKER_FIXTURE: '/missing-room-ui-fixture' } });
    assert.equal(result.status, 1); assert.match(result.stderr, /WebRTC room acceptance requires --room-code/); assert.doesNotMatch(result.stderr, /ENOENT|electron.launch/);
  }
});

test('room test activates real window/content APIs while retaining native focus refusal and bounded observations', () => {
  const calls = [], window = { id: 7, show: () => calls.push('show'), moveTop: () => calls.push('top'), focus: () => calls.push('window-focus'), isFocused: () => false, isVisible: () => true, isMinimized: () => false,
    webContents: { focus: () => calls.push('contents-focus'), isFocused: () => true } };
  const modules = { app: { focus: options => { assert.equal(options.steal, true); calls.push('app-focus'); } }, BrowserWindow: { getAllWindows: () => [window], getFocusedWindow: () => null } };
  const focus = vm.runInNewContext('(' + focusWindow.toString() + ')');
  const result = focus(modules); assert.deepEqual(calls, ['app-focus', 'show', 'top', 'window-focus', 'contents-focus']); assert.equal(result.focused, false); assert.equal(result.contentsFocused, true); assert.equal(result.focusedWindow, null);
  for (let i = 0; i < 15; i++) focus(modules); assert.equal(window.roomFocusAttempts.length, 10); assert.ok(window.roomFocusAttempts.every(row => row.focused === false));
});
