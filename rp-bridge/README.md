# chimera-rp-bridge

Lets an owner-enabled Claude session see the PS5 screen and press controller buttons through
Chimera.

```
Claude ──HTTPS + token──▶ Chimera /mcp/ps5-control
                             ▲  signed long-poll (the bridge calls Chimera)
                     chimera-rp-bridge (this container)
                             │  stdin/stdout
                     chimera-rp-core ──Remote Play (LAN)──▶ PS5
```

- `bridge.js`: Node sidecar. Polls Chimera, runs one command at a time (start, stop, snap, press,
  register), sends frames as signed PNG bodies.
- `core/chimera-rp-core.c`: headless Remote Play on libchiaki. Keeps the newest frame, sets the
  controller state, registers with the PSN account ID and the code the PS5 shows.
- `envelope.js`, `png.js`: copies of `src/services/ps5-control/`; a test keeps them identical.

## Running

1. Build the image on a workstation or CI runner, not on a small home server: `docker build -t chimera-rp-bridge:1.2.0 rp-bridge`.
2. In Chimera: Settings, Security, Claude control, **Pair bridge**. Chimera writes the ID and key to
   `config/ps5-control/bridge.env` in its data folder (mode 0600); pass that file to the container with
   `--env-file`, so nobody copies the key by hand.
3. Run next to Chimera, in the same Docker network, with a small memory limit:

```yaml
chimera-rp-bridge:
  image: chimera-rp-bridge:1.2.0
  restart: unless-stopped
  mem_limit: 384m
  cpus: 1.0
  read_only: true
  tmpfs: [/run/rp:size=32m,mode=0700,uid=1000]
  security_opt: [no-new-privileges:true]
  cap_drop: [ALL]
  environment:
    CHIMERA_ORIGIN: http://chimera:1221
    BRIDGE_ID: rp-bridge-…
    BRIDGE_KEY: …
```

The container needs UDP and TCP to the PS5 on the LAN (ports 9295–9297); the Docker network
must allow that.

## Status

2026-11-16: the image builds with Docker (Debian trixie, about 515 MB) and the core
compiles without warnings under `-Wall -Wextra -Wformat=2 -Wshadow`. Checked without a console,
on an internal Docker network with no LAN access: the bridge pairs with Chimera's hub, a Remote
Play start to an address where no console listens fails with "Connection Refused in Session
Request" and reaches Chimera as an error, and snap and press refuse without a session. The bridge
used about 28 MiB. Nothing has run against a PS5 yet. Tests run `bridge.js` with a fake core only;
`chimera-rp-core` and `bridge.js` refuse to start under `NODE_ENV=test`.

When running containers from Git Bash on Windows, set `MSYS_NO_PATHCONV=1` so paths inside the
container are not rewritten.
