'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { validateEnvironment } = require('../server/deploy/check-config.cjs');

test('deployment preflight accepts supported Node lines and signaling defaults', () => {
  for (const version of ['22.18.0', '22.99.0', '24.11.0', '24.99.0']) {
    assert.doesNotThrow(() => validateEnvironment({}, version));
  }
  for (const version of ['20.19.0', '22.17.0', '23.1.0', '24.10.0', '25.0.0']) {
    assert.throws(() => validateEnvironment({}, version), /Node/);
  }
});

test('deployment preflight rejects misconfigured port, proxy and incomplete TURN', () => {
  for (const env of [
    { PORT: '1023' }, { PORT: '65536' }, { PORT: 'abc' }, { PORT: '37842.5' },
    { POLYCRAFT_TRUST_PROXY: 'true' }, { POLYCRAFT_TURN_URLS: 'turn:example.net' },
    { POLYCRAFT_TURN_SECRET: 'x'.repeat(32) }, { POLYCRAFT_TURN_TTL: '60' }
  ]) assert.throws(() => validateEnvironment(env, '24.11.0'));
  assert.doesNotThrow(() => validateEnvironment({ PORT: '65535', POLYCRAFT_TRUST_PROXY: '0' }, '24.11.0'));
});

test('deployment preflight uses the existing TURN validator', () => {
  const env = { POLYCRAFT_TURN_URLS: 'turn:turn.example.net:3478?transport=udp', POLYCRAFT_TURN_SECRET: 'x'.repeat(32), POLYCRAFT_TURN_TTL: '60' };
  assert.doesNotThrow(() => validateEnvironment(env, '24.11.0'));
  for (const change of [{ POLYCRAFT_TURN_TTL: '59' }, { POLYCRAFT_TURN_TTL: '21601' }, { POLYCRAFT_TURN_SECRET: 'short' }, { POLYCRAFT_TURN_URLS: 'stun:example.net:3478' }]) {
    assert.throws(() => validateEnvironment({ ...env, ...change }, '24.11.0'));
  }
});

test('deployment preflight fails without echoing configuration values', () => {
  const secret = 'PRIVATE_TEST_VALUE_ONLY';
  const result = spawnSync(process.execPath, ['server/deploy/check-config.cjs'], {
    cwd: require('node:path').resolve(__dirname, '..'),
    env: { PORT: secret }, encoding: 'utf8'
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /values suppressed/);
  assert.ok(!`${result.stdout}${result.stderr}`.includes(secret));
});

test('sparse deployment sources start and stop a loopback health listener', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const http = require('node:http');
  const { once } = require('node:events');
  const repository = path.resolve(__dirname, '..');
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'polycraft-room-deploy-'));
  let service;
  try {
    // Match the documented sparse archive, without npm installation or external traffic.
    for (const source of ['package.json', 'package-lock.json', 'server', 'desktop/multiplayer.js', 'desktop/room-protocol.js']) {
      const target = path.join(stage, source);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.cpSync(path.join(repository, source), target, { recursive: true });
    }
    fs.symlinkSync(path.join(repository, 'node_modules'), path.join(stage, 'node_modules'), 'dir');
    const { createRoomServer } = require(path.join(stage, 'server/rooms.cjs'));
    service = createRoomServer();
    service.server.listen(0, '127.0.0.1');
    await once(service.server, 'listening');
    assert.equal(service.server.address().address, '127.0.0.1');
    const result = await new Promise((resolve, reject) => {
      const request = http.get({ hostname: '127.0.0.1', port: service.server.address().port, path: '/health' }, response => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { body += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, body }));
        response.on('error', reject);
      });
      request.on('error', reject);
      request.setTimeout(3000, () => request.destroy(new Error('Health check timed out.')));
    });
    assert.deepEqual(result, { status: 200, body: 'PolyCraft room service ready\n' });
  } finally {
    if (service) await service.close();
    fs.rmSync(stage, { recursive: true, force: true });
  }
});
