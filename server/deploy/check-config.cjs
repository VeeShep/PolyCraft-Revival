'use strict';
const { createTurnIssuer } = require('../turn-credentials.cjs');
function validateEnvironment(env = process.env, version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  if (!(major === 22 && minor >= 18 || major === 24 && minor >= 11)) {
    throw new Error('Use Node.js 22.18+ (22.x) or 24.11+ (24.x).');
  }
  const port = Number(env.PORT || 37842);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid PORT.');
  if (env.POLYCRAFT_TRUST_PROXY !== undefined && !['0', '1'].includes(env.POLYCRAFT_TRUST_PROXY)) {
    throw new Error('POLYCRAFT_TRUST_PROXY must be 0 or 1.');
  }
  const urls = env.POLYCRAFT_TURN_URLS, secret = env.POLYCRAFT_TURN_SECRET;
  if (!!urls !== !!secret) throw new Error('Set both TURN URLs and secret.');
  if (!urls && env.POLYCRAFT_TURN_TTL) throw new Error('TURN lifetime requires TURN URLs and secret.');
  if (urls) createTurnIssuer({ urls: urls.split(',').map(url => url.trim()), secret, ttl: Number(env.POLYCRAFT_TURN_TTL || 21600) });
}
if (require.main === module) {
  try { validateEnvironment(); console.log('PolyCraft room configuration valid.'); }
  catch { console.error('Invalid room configuration. Check Node version, PORT, proxy flag and TURN settings; values suppressed.'); process.exitCode = 1; }
}
module.exports = { validateEnvironment };
