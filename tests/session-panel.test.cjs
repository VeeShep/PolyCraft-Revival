'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { PlaytestSession, iceSettings } = require('../desktop/session-panel.js');
const { validateIceServers, connectionFailureDetails } = require('../desktop/multiplayer.js');
function fixture() {
  const calls = [], controls = { ready: () => true, manager: () => ({ getActiveGameState: () => ({ name: 'GamestatePlaying' }) }) };
  const registry = { data: { host: 'host', players: [{ id: 'host', name: 'Host' }] }, addPlayer(name) { const record = { id: 'guest-' + this.data.players.length, name }; this.data.players.push(record); return record; }, player(id) { return this.data.players.find(player => player.id === id); } };
  const runtime = { polycraft: { controls, bridge: {} }, desktop: { async onlineMode(value) { calls.push(['online', value]); } },
    PolycraftMultiplayer: { validateIceServers, connectionFailureDetails, HostSession: class {
      constructor(options) { this.options = options; this.pvp = options.pvp; this.peers = new Map(); calls.push(['transport', options]); }
      close() { calls.push(['transport-close']); }
      async acceptReply(reply) { calls.push(['reply', reply]); }
    }, PeerLink: { async join(invitation, options) {
      calls.push(['join', invitation, options]);
      const connection = { pvp: false, close() { calls.push(['peer-close']); options.onState('closed', {}); } };
      return { connection, reply: 'guest-reply' };
    } } },
    PolycraftOnlineWorld: { async startHostingWorld(_, transport) {
      calls.push(['host']); const world = { players: { registry }, peerPlayers: new Map(), guestSlots: new Map(),
        async enablePlayers() { calls.push(['enable']); }, async close() { calls.push(['host-close']); },
        async createPlayerInvitation(id) { calls.push(['invite', id]); return { peer: 'peer-' + id, invitation: 'offer-' + id }; } };
      return world;
    } },
    PolycraftGuestWorld: { GuestWorld: class { constructor(_, connection) { this.connection = connection; this.original = { paused: controls.paused }; runtime.lastGuest = this; calls.push(['guest-world']); } close() { if (this.closed) return; this.closed = true; controls.pause?.(this.original.paused); calls.push(['guest-close']); this.connection.close(); } } }
  };
  const session = new PlaytestSession(runtime);
  return { runtime, controls, session, calls, registry };
}
test('connection cancellation creates no transport, world or external-service access', async () => {
  for (const role of ['host', 'guest']) {
    const f = fixture(); assert.equal(await f.session.connect(role, {}, '', false), false); assert.deepEqual(f.calls, []);
  }
});
test('internet settings keep default LAN empty, validate separate STUN/TURN fields and do not accept credentials in URLs', () => {
  assert.deepEqual(iceSettings('', '', '', '', validateIceServers), []);
  const values = iceSettings(' stun:host:3478\n', 'turns:relay:5349?transport=tcp', 'user', 'secret', validateIceServers);
  assert.deepEqual(values, [{ urls: ['stun:host:3478'] }, { urls: ['turns:relay:5349?transport=tcp'], username: 'user', credential: 'secret' }]);
  for (const args of [['turn:a', '', '', ''], ['', 'stun:a', '', ''], ['', 'turn:relay', '', ''], ['stun:user:password@host', '', '', '']]) assert.throws(() => iceSettings(...args, validateIceServers));
});
test('host lifecycle retains selected saved identities, uses host invitation validation and preserves a session after save failure for retry', async () => {
  const f = fixture(); await f.session.connect('host', { pvp: true, iceServers: [] }, '', true);
  assert.equal(f.session.role, 'host'); assert.equal(f.session.transport.pvp, true);
  const id = f.session.addGuest('One'); await f.session.invite(id); assert.equal(f.session.outgoing, 'offer-' + id);
  const second = f.session.addGuest('Two'); await f.session.invite(second);
  f.session.selectGuest(id); assert.equal(f.session.outgoing, 'offer-' + id);
  f.session.transport.options.onState('peer-' + id, 'closed', { reason: 'timed out' }); assert.equal(f.session.outgoing, ''); assert.equal(f.session.offers.has(second), true);
  await f.session.accept('reply'); assert.deepEqual(f.calls.at(-1), ['reply', 'reply']);
  await assert.rejects(f.session.connect('guest', { iceServers: [] }, '', true), /end any current session/);
  const close = f.session.world.close; f.session.world.close = async () => { throw new Error('disk full'); };
  await assert.rejects(f.session.end(), /disk full/); assert.equal(f.session.role, 'host'); assert.equal(f.session.stopping, false);
  f.session.world.close = close; await f.session.end(); assert.equal(f.session.world, null); assert.equal(f.session.outgoing, '');
});
test('failed host initialization closes its world and guest failure restores background behavior without leaving a partial session', async () => {
  const f = fixture(), start = f.runtime.PolycraftOnlineWorld.startHostingWorld;
  f.runtime.PolycraftOnlineWorld.startHostingWorld = async (...args) => { const world = await start(...args); world.enablePlayers = async () => { throw new Error('invalid saved hero'); }; return world; };
  await assert.rejects(f.session.connect('host', { pvp: false, iceServers: [] }, '', true), /invalid saved hero/);
  assert.deepEqual(f.calls.at(-1), ['host-close']); assert.equal(f.session.world, undefined);
  f.runtime.PolycraftMultiplayer.PeerLink.join = async () => { throw new Error('expired invitation'); };
  await assert.rejects(f.session.connect('guest', { iceServers: [] }, 'offer', true), /expired/);
  assert.deepEqual(f.calls.slice(-2), [['online', true], ['online', false]]); assert.equal(f.session.world, undefined);
});
test('guest join supplies local ICE settings, installs the renderer before returning a reply and leaves without saving a solo island', async () => {
  const f = fixture(), servers = [{ urls: ['stun:host:3478'] }];
  await f.session.connect('guest', { iceServers: servers }, 'offer', true);
  assert.equal(f.session.outgoing, 'guest-reply'); assert.equal(f.session.role, 'guest');
  assert.deepEqual(f.calls.map(call => call[0]), ['online', 'join', 'guest-world']);
  assert.deepEqual(f.calls[1][2].iceServers, servers);
  await f.session.end(); assert.equal(f.session.role, null); assert.deepEqual(f.calls.at(-1), ['online', false]);
});
test('direct menu hosting waits for its listener, uses no reply and activates guests only after installing their world', async () => {
  const f = fixture();
  f.runtime.PolycraftDirect = { DirectHostSession: class extends f.runtime.PolycraftMultiplayer.HostSession {
    constructor(options) { super(options); this.kind = 'direct'; }
    async listen(options) { f.calls.push(['listen', options]); this.endpoint = { port: options.port, mapped: true, warning: '' }; }
    close() { super.close(); this.stopped = Promise.resolve(); }
  }, DirectPeer: { async join(text) {
    f.calls.push(['direct-join', text]);
    return { connection: { pvp: false, close() {}, activate() { assert.equal(f.calls.at(-1)[0], 'guest-world'); f.calls.push(['activate']); } }, reply: '' };
  } } };
  const direct = { address: '203.0.113.1', port: 37841, upnp: true };
  await f.session.connect('host', { direct, iceServers: [], pvp: false }, '', true);
  assert.deepEqual(f.calls.map(call => call[0]), ['transport', 'listen', 'host', 'enable']);
  assert.match(f.session.message, /UPnP mapping created/);
  const id = f.session.addGuest('One'); await f.session.invite(id); assert.match(f.session.message, /no reply/);
  await f.session.end();
  await f.session.connect('guest', { iceServers: [] }, 'polycraft-direct1.offer', true);
  assert.equal(f.session.outgoing, ''); assert.match(f.session.message, /No reply is needed/);
  await f.session.end();
  const failure = fixture(); failure.runtime.PolycraftDirect = { DirectHostSession: class extends failure.runtime.PolycraftMultiplayer.HostSession { async listen() { throw new Error('port already in use'); } } };
  await assert.rejects(failure.session.connect('host', { direct, iceServers: [] }, '', true), /port already/);
  assert.deepEqual(failure.calls.map(call => call[0]), ['transport', 'transport-close']);
});
test('menu cannot start a session from an original game menu or an existing externally started session', async () => {
  for (const setup of [f => { f.controls.onlineWorld = {}; }, f => { f.controls.ready = () => false; }, f => { f.controls.manager = () => ({ getActiveGameState: () => ({ name: 'GamestatePaused' }) }); }]) {
    const f = fixture(); setup(f); await assert.rejects(f.session.connect('host', { iceServers: [] }, '', true)); assert.deepEqual(f.calls, []);
  }
});
test('the real panel waits for the development disclaimer, supports cancellation and restores solo input on close', async t => {
  class Element {
    constructor() { this.listeners = new Map(); this.value = ''; this.children = []; this.open = false; }
    addEventListener(name, callback, options) { const entries = this.listeners.get(name) || []; entries.push({ callback, once: options?.once }); this.listeners.set(name, entries); }
    fire(name, event = {}) { const entries = [...(this.listeners.get(name) || [])]; return Promise.all(entries.map(entry => { if (entry.once) this.listeners.set(name, this.listeners.get(name).filter(item => item !== entry)); return entry.callback(event); })); }
    querySelectorAll() { return []; } replaceChildren(...values) { this.children = values; } get options() { return this.children; }
    focus() { context.document.activeElement = this; } select() { this.selected = true; } showModal() { this.open = true; } close(value) { this.returnValue = value; this.open = false; return this.fire('close'); }
  }
  const f = fixture(), elements = new Map(), get = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  f.controls.paused = false; f.controls.pause = value => { f.controls.paused = value; };
  f.runtime.polycraft.bridge.state = { cheats: { enabled: false } }; f.runtime.polycraft.runAction = callback => callback();
  const context = { ...f.runtime, document: { getElementById: get, createElement: () => new Element(), querySelector: () => null }, setInterval() {}, navigator: {} };
  f.runtime.desktop.direct = async (operation, options) => { f.calls.push(['direct-operation', operation, options]); return { address: '203.0.113.7' }; };
  vm.runInNewContext(fs.readFileSync('desktop/session-panel.js', 'utf8'), context);
  await t.test('password actions transfer focus before disabling connection fields, retaining secrets and normal canvas restoration', async () => {
    for (const [passwordId, buttonFocused] of [['room-password', true], ['turn-password', true], ['room-password', false], ['turn-password', false]]) {
      await get('multiplayer').fire('click');
      const textId = 'room-name';
      const password = get(passwordId), text = get(textId), originalFocus = text.focus, transitions = [];
      password.value = 'temporary-secret'; password.focus();
      if (buttonFocused) get('close-multiplayer').focus();
      text.focus = function () {
        assert.equal(get('connection-settings').disabled, false, 'Transfer focus while the text field is still enabled.');
        assert.equal(context.document.activeElement, buttonFocused ? get('close-multiplayer') : password); transitions.push(textId); originalFocus.call(this);
      };
      try {
        await get('close-multiplayer').fire('click');
        assert.deepEqual(transitions, [textId]);
        assert.equal(password.value, 'temporary-secret');
        assert.equal(context.document.activeElement, get('turbulenz_game_engine_canvas'));
        assert.equal(f.controls.paused, false);
      } finally { text.focus = originalFocus; }
    }
  });
  await get('multiplayer').fire('click'); assert.equal(f.controls.paused, true);
  let attempt = get('host-island').fire('click'); await Promise.resolve();
  assert.equal(get('multiplayer-warning').open, true); assert.deepEqual(f.calls, []);
  await get('multiplayer-warning').close('cancel'); await attempt; assert.deepEqual(f.calls, []);
  attempt = get('host-island').fire('click'); await Promise.resolve(); await get('multiplayer-warning').close('continue'); await attempt;
  assert.equal(f.calls.some(call => call[0] === 'host'), true); assert.equal(get('connection-settings').disabled, true);
  await get('copy-network-report').fire('click');
  assert.equal(JSON.parse(get('network-report').value).version, 1); assert.equal(get('network-report').hidden, false); assert.equal(get('network-report').selected, true);
  await get('close-multiplayer').fire('click'); assert.equal(f.controls.paused, false);
  await get('end-session').fire('click');
  await get('multiplayer').fire('click'); get('join-invitation').value = 'offer';
  attempt = get('join-island').fire('click'); await Promise.resolve(); await get('multiplayer-warning').close('continue'); await attempt;
  assert.equal(f.runtime.lastGuest.original.paused, false, 'Temporary connection-menu pause must not freeze solo after disconnect');
  assert.equal(get('cheats').hidden, true); assert.equal(get('slots').disabled, true); assert.equal(get('save-now').disabled, true);
  await get('close-multiplayer').fire('click');
  const join = f.calls.find(call => call[0] === 'join'); join[2].onState('closed', { reason: 'host left' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.controls.paused, false); assert.equal(get('slots').disabled, false); assert.equal(get('save-now').disabled, false);
  assert.match(get('multiplayer-status').textContent, /host left/);
  await get('multiplayer').fire('click'); get('join-invitation').value = 'another-offer';
  attempt = get('join-island').fire('click'); await Promise.resolve(); await get('multiplayer-warning').close('continue'); await attempt;
  await get('end-session').fire('click');
  assert.equal(f.controls.paused, true, 'Leaving with the dialog open must keep the restored solo game paused');
  await get('close-multiplayer').fire('click'); assert.equal(f.controls.paused, false);

  get('direct-port').value = '37841'; get('stun-urls').value = 'stun:custom.example:3478';
  await get('detect-direct-address').fire('click');
  assert.equal(f.calls.at(-1)[0], 'direct-operation'); assert.equal(f.calls.at(-1)[1], 'discover'); assert.equal(f.calls.at(-1)[2].server, 'stun:custom.example:3478');
  assert.equal(get('direct-address').value, '203.0.113.7'); assert.equal(get('direct-port').value, '37841');
  get('stun-urls').value = '';
  context.PolycraftRoomProtocol = require('../desktop/room-protocol.js');
  context.PolycraftAutoTransport = { AutoHostSession: class extends f.runtime.PolycraftMultiplayer.HostSession { async listen(options) { f.calls.push(['auto-listen', options]); } } };
  let mountedRoom;
  context.PolycraftAutoRooms = { AutoRoomSession: class {
    constructor(session) { mountedRoom = this; this.session = session; this.requests = new Map(); }
    async open(role, settings) { this.role = role; this.connected = true; f.calls.push(['room-open', role, settings, this.options]); }
    close() { f.calls.push(['room-close']); }
  } };
  get('room-server').value = 'wss://rooms.example/signaling'; get('room-name').value = 'poopedpants123'; get('room-password').value = 'giggle shits';
  attempt = get('host-room').fire('click'); await Promise.resolve(); await get('multiplayer-warning').close('cancel'); await attempt;
  assert.equal(f.calls.some(call => call[0] === 'room-open'), false);
  attempt = get('host-room').fire('click'); await Promise.resolve(); await get('multiplayer-warning').close('continue'); await attempt;
  const roomOpen = f.calls.find(call => call[0] === 'room-open'); assert.equal(roomOpen[2].room, 'poopedpants123'); assert.equal(roomOpen[2].password, 'giggle shits');
  const transportOptions = f.calls.filter(call => call[0] === 'transport').at(-1)[1];
  assert.equal(transportOptions.iceServers[0].urls[0], 'stun:stun.l.google.com:19302'); assert.equal(transportOptions.trickle, true);
  assert.equal(get('room-password').value, ''); assert.equal(get('manual-invite-tools').hidden, true);
  await t.test('changing the room request updates approval while retaining approved, pending and disconnected guards', async () => {
    mountedRoom.requests.set('approved', { id: 'approved', name: 'Already joined', peer: 'peer-one' });
    const waiting = { id: 'waiting', name: 'Second guest' }; mountedRoom.requests.set(waiting.id, waiting);
    get('room-request').value = 'approved'; mountedRoom.session.notify('Second guest wants to join.');
    assert.equal(get('approve-room-guest').disabled, true);
    get('room-request').value = waiting.id; await get('room-request').fire('change');
    assert.equal(get('approve-room-guest').disabled, false, 'Selecting the next waiting guest must enable approval immediately.');
    assert.equal(get('room-request').value, waiting.id);
    waiting.approving = true; await get('room-request').fire('change'); assert.equal(get('approve-room-guest').disabled, true);
    waiting.approving = false; mountedRoom.connected = false; await get('room-request').fire('change'); assert.equal(get('approve-room-guest').disabled, true);
    mountedRoom.connected = true; get('room-request').value = 'approved'; await get('room-request').fire('change'); assert.equal(get('approve-room-guest').disabled, true);
  });
  await get('end-session').fire('click'); assert.deepEqual(f.calls.at(-1), ['room-close']);
  get('room-password').value = 'giggle shits'; get('stun-urls').value = 'stun:custom.example:3478';
  attempt = get('join-room').fire('click'); await Promise.resolve(); await get('multiplayer-warning').close('continue'); await attempt;
  assert.equal(f.calls.at(-1)[3].iceServers[0].urls[0], 'stun:custom.example:3478');
  assert.equal(get('end-session').disabled, false, 'A pending room join can be cancelled before creating GuestWorld');
  assert.equal(get('slots').disabled, true); assert.equal(get('room-password').value, '');
  await get('end-session').fire('click'); assert.equal(get('slots').disabled, false);

  get('room-password').value = 'giggle shits'; get('stun-urls').value = ''; get('turn-urls').value = 'turn:relay.example:3478'; get('turn-user').value = 'user'; get('turn-password').value = 'temporary-secret';
  attempt = get('join-room').fire('click'); await Promise.resolve(); await get('multiplayer-warning').close('continue'); await attempt;
  const relaySettings = f.calls.at(-1)[3].iceServers;
  assert.equal(relaySettings[0].urls[0], 'stun:stun.l.google.com:19302', 'TURN-only settings retain the editable default STUN server');
  assert.equal(relaySettings[1].urls[0], 'turn:relay.example:3478'); assert.equal(get('turn-password').value, '');
  await get('end-session').fire('click');

  f.runtime.polycraft.runAction = async () => { throw new Error('Wait for the current save'); };
  await get('multiplayer').fire('click'); assert.equal(get('multiplayer-dialog').open, false); assert.equal(f.controls.paused, false);
});

test('connection reports contain only diagnostics, excluding names, saved identities, endpoint details and secrets', async () => {
  const f = fixture(); f.runtime.desktop.version = async () => '1.0.0-beta.9';
  await f.session.connect('host', { iceServers: [] }, '', true);
  const privateValue = 'do-not-export';
  const link = { state: 'connected', host: privateValue, token: privateValue, invitation: privateValue,
    setup: { role: 'host', stage: 'stun', outcome: 'connected', durationMs: 25, token: privateValue },
    async diagnostics() { return { path: 'direct', rttMs: 12, bufferedBytes: 0, password: privateValue }; },
    traffic() { return { sentBytes: 123, receivedBytes: 456, sentFrames: 2, receivedFrames: 3, durationMs: 2000 }; } };
  f.session.transport.peers.set('peer', link);
  f.session.room = { roomName: privateValue, password: privateValue, diagnostics: () => ({ role: 'host', attempts: [{ stage: 'stun', outcome: 'connected', durationMs: 25 }] }) };
  const report = await f.session.report();
  assert.equal(report.appVersion, '1.0.0-beta.9'); assert.equal(report.peers[0].traffic.sentBytes, 123); assert.equal(report.peers[0].setup.durationMs, 25);
  assert.equal(JSON.stringify(report).includes(privateValue), false); assert.equal(Object.hasOwn(report.peers[0], 'name'), false);
  link.diagnostics = async () => { throw new Error(privateValue); };
  assert.equal((await f.session.report()).peers[0].path, 'unknown');
});
test('native failures remain bounded, redacted and copy-isolated after the hosted session ends', async () => {
  const f = fixture(); await f.session.connect('host', { iceServers: [] }, '', true);
  const notify = f.session.transport.options.onError, secret = 'private-address-password';
  for (let code = 0; code < 10; code++) {
    const error = new Error(secret); error.rtcFailure = { role: 'host', errorDetail: 'sctp-failure', sctpCauseCode: code, channelState: 'closing', connectionState: 'connected', iceState: 'completed', message: secret, address: secret };
    notify('private-hero-id', error); error.rtcFailure.sctpCauseCode = 999;
  }
  notify('private-hero-id', new Error(secret)); await f.session.end();
  const report = await f.session.report(); assert.equal(report.peers.length, 0); assert.equal(report.rtcFailures?.length, 8);
  assert.deepEqual(report.rtcFailures.map(row => row.sctpCauseCode), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.ok(report.rtcFailures.every(row => Number.isSafeInteger(row.time) && row.time > 0)); assert.equal(JSON.stringify(report).includes(secret), false); assert.equal(JSON.stringify(report).includes('private-hero-id'), false);
  const time = report.rtcFailures[0].time; report.rtcFailures[0].sctpCauseCode = 100;
  const again = await f.session.report(); assert.equal(again.rtcFailures[0].sctpCauseCode, 2); assert.equal(again.rtcFailures[0].time, time);
  f.session.rtcFailures[0].channelState = secret; f.session.rtcFailures[0].address = secret;
  const sanitized = await f.session.report(); assert.equal(sanitized.rtcFailures[0].channelState, null); assert.equal(JSON.stringify(sanitized).includes(secret), false);
  for (const code of [-1, 65536, Infinity, NaN, '12', null]) assert.equal(connectionFailureDetails({ errorDetail: 'sctp-failure', sctpCauseCode: code }).sctpCauseCode, null);
});
test('admitted room failures retain prior callback context/results and restore callbacks if admission fails', async () => {
  const f = fixture(), calls = [], failure = new Error('prior callback failed');
  const connection = { role: 'guest', state: 'connected', closed: false, pvp: false, onState() {}, onError(...args) { assert.equal(this, connection); calls.push(args); if (args[1] === 'throw') throw failure; return 17; }, close() {} };
  const previousError = connection.onError, previousState = connection.onState;
  await f.session.attachGuest(connection);
  const error = new Error('private'); error.rtcFailure = { role: 'guest', errorDetail: 'private', sctpCauseCode: '12', channelState: 'private', connectionState: 'private', iceState: 'private' };
  assert.equal(connection.onError(error, 'extra'), 17); assert.deepEqual(calls, [[error, 'extra']]);
  assert.throws(() => connection.onError(error, 'throw'), value => value === failure);
  const report = await f.session.report(); assert.equal(report.rtcFailures?.length, 2); assert.equal(report.rtcFailures[0].role, 'guest');
  for (const key of ['errorDetail', 'sctpCauseCode', 'channelState', 'connectionState', 'iceState']) assert.equal(report.rtcFailures[0][key], null);
  const failed = fixture(); failed.runtime.PolycraftGuestWorld.GuestWorld = class { constructor() { throw new Error('admission failed'); } };
  const other = { ...connection, onState: previousState, onError: previousError };
  await assert.rejects(failed.session.attachGuest(other), /admission failed/); assert.equal(other.onState, previousState); assert.equal(other.onError, previousError);
});
