# Linux/systemd room-service deployment

This is an operator-run package for one Linux host with systemd (240+), GNU tools,
`sudo`, Git, curl and a system-wide Node.js **22.18+ within 22.x or 24.11+ within
24.x**, with npm. Install Node through your host's maintained distribution or
Node installation process first. `/usr/bin/node` must be that supported binary;
if it lives elsewhere, change **both** Node paths in the unit before installation.
No host, domain, service or firewall has been provisioned or tested by this package.

The backend always binds `127.0.0.1`, defaults to port 37842 and stores no disk
state. Use a local Caddy reverse proxy and your chosen public DNS name for WSS.
Do not expose 37842, add a remote proxy directly, or enable proxy trust with an
untrusted local forwarder. Other local processes remain in the trust boundary.
With `POLYCRAFT_TRUST_PROXY=1`, the service trusts the first forwarded address
only on loopback connections; the local proxy must overwrite untrusted incoming
`X-Forwarded-For`. Caddy's normal direct-client configuration does this. If Caddy
itself is behind another proxy, review that topology separately before use.

## Prepare a pinned release

Run from a clean, reviewed repository checkout **on the Linux host**, as your
normal deployment operator. Replace `REVIEWED_FULL_COMMIT_SHA` with the reviewed
40-character commit ID containing this package. This exports only the room
service and its required shared modules; it excludes islands, logs and build output.
Use a new release directory for each revision. Do not deploy a moving branch name.

Open a dedicated Bash subshell before running the command blocks below, so a
failed command or failed archive pipeline exits that subshell before subsequent
copy, switch or service operations:

```sh
bash
set -euo pipefail
```

Keep all deployment commands in that subshell; run `exit` when finished.

```sh
REV=REVIEWED_FULL_COMMIT_SHA
git cat-file -e "$REV^{commit}"
test "$(git rev-parse "$REV^{commit}")" = "$REV"
STAGE=$(mktemp -d)
git archive "$REV" package.json package-lock.json server desktop/multiplayer.js desktop/room-protocol.js | tar -x -C "$STAGE"
(cd "$STAGE" && npm ci --omit=dev && /usr/bin/node server/deploy/check-config.cjs)
sudo install -d -m 0755 /opt/polycraft-rooms/releases
test ! -e "/opt/polycraft-rooms/releases/$REV"
sudo cp -a "$STAGE" "/opt/polycraft-rooms/releases/$REV"
sudo chown -R root:root "/opt/polycraft-rooms/releases/$REV"
sudo chmod -R u=rwX,go=rX "/opt/polycraft-rooms/releases/$REV"
```

Stop on any command failure; do not paste later sections after a failure.
The preflight above checks default configuration, not your installed environment.
`npm ci --omit=dev` uses the repository lockfile and existing production dependencies;
it installs no Electron/dev dependencies. Keep the recorded SHA for upgrades and
rollback. The temporary staging directory may be removed after successful copying.
The recursive mode normalization makes directories traversable and files readable
by the service account even when the operator uses umask 077, while reserving
write access for root. Apply this same preparation to every upgrade or rollback
release before switching to it. Never put private TURN configuration into the
release tree or Git.

## First install

Choose an unused `polycraft-rooms` account name and `/opt/polycraft-rooms` path;
inspect existing paths/accounts before running these commands. If they already
exist, inspect ownership and reuse only if they belong to this deployment.
Commands below assume the paths are new and the preceding `REV` is still set.

```sh
sudo useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin polycraft-rooms
sudo install -d -m 0700 /etc/polycraft-rooms
sudo install -m 0600 "/opt/polycraft-rooms/releases/$REV/server/deploy/rooms.env.example" /etc/polycraft-rooms/rooms.env
sudo ln -s "releases/$REV" /opt/polycraft-rooms/current
sudo install -m 0644 /opt/polycraft-rooms/current/server/deploy/polycraft-rooms.service /etc/systemd/system/polycraft-rooms.service
sudoedit /etc/polycraft-rooms/rooms.env
sudo systemd-analyze verify /etc/systemd/system/polycraft-rooms.service
sudo systemctl daemon-reload
sudo systemctl enable --now polycraft-rooms.service
sudo systemctl status --no-pager polycraft-rooms.service
curl --fail --silent --show-error http://127.0.0.1:37842/health
```

Expected health body: `PolyCraft room service ready`. An active systemd unit alone
does not prove readiness. Change the curl port and Caddy upstream if `PORT` changes.
The unit runs Node directly as an unprivileged account; releases are root-owned
and read-only to that account. PID 1 reads the root-only environment file before
dropping privileges. It uses systemd EnvironmentFile syntax, **not shell syntax**;
do not `source` it or add `export`. Node does not load an `.env` itself.
Environment variables are not a secret vault: privileged host users and the
service process can access them. Avoid environment dumps and shared diagnostics.
The preflight checks Node, port, proxy flag and optional TURN configuration without
printing configured values or opening a listener. Invalid configuration prevents
startup; the restart limit stops repeated failures.

Configure your existing Caddy installation using [../Caddyfile.example](../Caddyfile.example):
replace `rooms.your-domain.example` with your chosen domain, point its DNS to this
host and permit inbound 80/443 to Caddy for normal certificate issuance. Validate
and reload your actual Caddy configuration using its installed service workflow;
for the conventional `/etc/caddy/Caddyfile` and `caddy.service` installation:

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy.service
curl --fail --silent --show-error https://rooms.your-domain.example/health
```

Use your chosen domain in that final command and in the game setting
`wss://rooms.your-domain.example/signaling`. No public hostname is supplied.
Health proves HTTP reachability only, not WebSocket joining or gameplay. Optional
TURN requires separate coturn installation, secret, certificates and firewall
rules: follow [the service guide](../README.md#optional-temporary-turn-credentials-and-renewal-beta-57-room-protocol-4)
and [coturn template](../turnserver.conf.example). Caddy does not proxy TURN.
Leave all TURN variables commented out for signaling without service-issued TURN.
Do not log bodies, credentials, SDP, ICE candidates or tokens in the proxy.

## Operate, upgrade and roll back

```sh
sudo journalctl -u polycraft-rooms.service -n 50 --no-pager
sudo systemctl restart polycraft-rooms.service
curl --fail --silent --show-error http://127.0.0.1:37842/health
```

There is no live configuration reload. Edit the environment with `sudoedit` and
restart. The unit sends SIGTERM, which the server handles by terminating room
sockets and closing its HTTP listener; systemd allows 15 seconds before forced
termination. Unexpected failures restart after five seconds, limited to five
starts per minute. After fixing a repeated failure, run
`sudo systemctl reset-failed polycraft-rooms.service` then start it and check health.
Journal retention is controlled by the host's journald policy; review it locally.

For an upgrade, notify testers of signaling interruption, export/install a new
pinned release using the first section, then stop and switch the symlink:

```sh
readlink /opt/polycraft-rooms/current
sudo systemctl stop polycraft-rooms.service
sudo ln -s "releases/$REV" /opt/polycraft-rooms/current.next
sudo mv -Tf /opt/polycraft-rooms/current.next /opt/polycraft-rooms/current
sudo systemctl start polycraft-rooms.service
curl --fail --silent --show-error http://127.0.0.1:37842/health
```

Record the old symlink target before switching. `current.next` must not already
exist; inspect it if it does. Review any changed unit/environment template in the
new release. If updating the installed unit, install it again and run
`systemctl daemon-reload` before starting. Existing private configuration is never
replaced by an upgrade. To roll back, set `REV` to the recorded prior SHA and repeat
the stop/switch/start/health sequence, restoring any incompatible configuration
changes separately. Keep the previous release until actual host acceptance passes.

All rooms, password verifiers, approvals and renewal transactions are in memory.
Every stop, crash, upgrade or rollback loses signaling state; hosts must recreate
their room/session to admit new guests. Established peer gameplay links may
continue, but service-issued relay credentials cannot renew without signaling.
This package supplies no room persistence, zero-downtime upgrade or capacity claim.

## Uninstall

```sh
sudo systemctl disable --now polycraft-rooms.service
sudo rm /etc/systemd/system/polycraft-rooms.service
sudo systemctl daemon-reload
```

Remove only this domain's Caddy block, validate and reload Caddy. Separately retire
any dedicated DNS/firewall/coturn resources. The commands deliberately retain
`/etc/polycraft-rooms`, releases and the system account for inspection/rollback.
After confirming nothing else uses them, remove those exact deployment paths and
run `sudo userdel polycraft-rooms` (and `sudo groupdel polycraft-rooms` if the group
remains). Do not remove shared Caddy/coturn services or unrelated host data.

## Evidence boundaries

Host-independent preflight tests can be run with
`node --test tests/room-deployment.test.cjs`. Actual Linux `systemd-analyze verify`,
permissions/sandbox startup, SIGTERM/restart, reboot enablement, public DNS/TLS,
WebSocket proxying and actual cross-network multiplayer/coturn acceptance remain
operator gates. All visible game tests are deferred. No installation or remote
deployment is performed by these files.

The unit's execution isolation and environment behavior follow the official
[systemd execution reference](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html);
restart and stop behavior follow the
[service reference](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html).
Validate directives with the target host's systemd version before activation.
