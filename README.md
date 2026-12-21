# cursor-volley

A minimal 2D volleyball game where your cursor is the hand. No characters and no touch limit: hover under the ball to cushion it, whip the mouse to spike, and play **solo against a bot** or **online 1v1** with a friend.

## Rules

- First to 11, win by two. Your hand can never cross the net.
- **Countdown before every serve.** A start light over the net counts 3-2-1 before a match's first serve and 2-1 before each later one. Hands move, but nobody can hit the ball and the clock waits until GO.
- **Fifteen seconds of possession.** If the ball stays on your side (or you sit on your serve) for 15 seconds, you lose the point. The clock is printed on the holder's half of the floor and ticks out loud for the last three seconds.
- **Power push.** Press Shift or the left mouse button and your hand dashes in a straight line, ignoring the cursor for a moment. A ball it meets leaves at full speed. It recharges in 2.6 seconds, hit or miss: the yellow ring around a hand means it is ready. Bots use it too, more often the harder they are.
- A ball you just hit passes through your own hand while it flies away, so a fast swing can never overtake the ball and block it.
- Serves float back by the server's wall, like a serve from behind the end line.
- An up-referee on a stand behind the net blows a pea whistle and signals every call: beckon to serve, ball in, the yellow card for a delay, the next server, and crossed arms at the end of the match.

Structured as a **Bun workspaces** monorepo:

- `packages/game` — pure DOM-free, runtime-agnostic simulation, protocol validation, and `RoomEngine` (`RoomBroker` / `RoomStorage` interfaces).
- `apps/web` — **Astro 7 SSR** (`@igloczek/astro-bun-adapter`) + **SolidJS 2** UI + Canvas 2D renderer & WebSocket client.
- `apps/server` — **Bun.serve()** HTTP + WebSocket multiplayer server, AOT-compiled to a standalone binary (`bun compile`) and packaged in a distroless Docker image.

## Controls

- **Mouse or touch:** move and swing on your side of the net.
- **Shift or left click:** power push (mouse and pen; right-click is disabled over the game).
- **Esc or P:** pause and resume (solo).
- **R:** restart (solo).
- **M:** mute. The setting is remembered.

## Netcode

The server is authoritative and runs the same deterministic 60 Hz simulation as the client. A client only sends where its cursor is and whether its power button is down, one sample per tick, and the server clamps it to that player's half and rate-limits it.

- **Client-side prediction:** your own striker, and any ball you hit, respond instantly. Each snapshot acknowledges your last applied input, and the client rewinds and replays the rest.
- **Smoothing:** corrections ease out instead of snapping. Only jumps over 180 px snap.
- **Adaptive pacing:** the client nudges its clock by up to ±6% to keep the server's input queue just deep enough for the measured jitter, so you are never more than needed behind.

## Development

Requires [Bun](https://bun.com) `1.5.0` and [just](https://just.systems).

```bash
bun install
just fmt && just ci   # format, lint, type-check all workspaces, test, and AOT check
just build            # build Astro SSR app + AOT-compile dist/server
just e2e              # build the web app, then drive it in headless Chromium against a real server
```

Run locally:

```bash
just dev-server       # Bun server on http://localhost:3001 (/health, /api/rooms, /ws)
just dev-web          # Astro SSR dev server
```

## Quick Test with Friends (`trycloudflare.com`)

Play with friends without deploying, through Cloudflare quick tunnels:

```bash
just tunnel           # builds the web app, prints a https://<random>.trycloudflare.com link to share
just tunnel-check     # same setup, smoke-tests room creation and a WebSocket through the tunnels, then stops
```

`just tunnel` runs the game server and the built web app locally and opens a quick tunnel for each. It sets `PUBLIC_SERVER_URL` and `ALLOWED_ORIGINS` so the two find each other, and checks everything through the public URLs before printing the link. It uses `cloudflared` from your PATH, or downloads the official release binary into `~/.cache/cursor-volley/`. Ctrl+C stops everything. In `just dev-web` you can also append `?server=<url>` to the page URL; production builds ignore that parameter, so an invite link can never point players at another server.

**Quick tunnel caveats:**

- **WebSockets (`wss://`) work** (periodic 2s pings keep connections alive past ~100s edge idle timeouts).
- **200 concurrent in-flight request limit**, no SSE, random URL on every restart, and no uptime SLA.

## WebSockets over HTTP/3 (RFC 9220)

- The client uses standard `new WebSocket("wss://...")`, so browsers automatically negotiate HTTP/1.1, HTTP/2 (RFC 8441), or HTTP/3 (RFC 9220) when supported.
- **Bun caveat:** `Bun.serve()`'s `upgrade()` is HTTP/1.1-only—Bun does not yet support RFC 9220 Extended CONNECT upgrades over HTTP/3 directly, so keep HTTP/1.1 enabled (do not pass `http1: false`).
- **Recommended production setup:** Put an HTTP/3-capable edge or reverse proxy (Cloudflare, Caddy, Nginx) in front of the VPS container; it accepts HTTP/3 / HTTP/2 from browsers and proxies WebSockets over HTTP/1.1 to `apps/server`.

## Testing

- `just test`: unit tests for the simulation, protocol, prediction, effects, referee and transport, plus netcode tests over a simulated jittery link and integration tests against a live `Bun.serve()` server.
- `just e2e`: browser tests with `playwright-core`. They cover solo play, the pause dialog, the 15-second rule, a two-tab online match and the game-over dialog. Chromium comes from `$CHROME_PATH`, Playwright's browser cache or a system Chrome. Set `E2E_SCREENSHOTS=<dir>` to save screenshots.

## Server configuration

| Variable                  | Default            | Meaning                                                                        |
| :------------------------ | :----------------- | :----------------------------------------------------------------------------- |
| `HOST` / `PORT`           | `0.0.0.0` / `3001` | Listen address                                                                 |
| `ALLOWED_ORIGINS`         | (any)              | Comma-separated web origins allowed to create rooms and connect                |
| `MAX_ROOMS`               | `250`              | Rooms kept in memory                                                           |
| `ROOM_CREATES_PER_MINUTE` | `12`               | New rooms per client IP per minute                                             |
| `CLIENT_IP_HEADER`        | (socket address)   | Header with the real client IP behind a trusted proxy, e.g. `CF-Connecting-IP` |

## Deployment

- **VPS (Docker):** two images, both built by CI ([docker.yml](.github/workflows/docker.yml)) for amd64 and arm64 and pushed to GHCR as `ghcr.io/arcultus/cursor-volley-server` and `-web`:
  - `just docker-server` builds [apps/server/Dockerfile](apps/server/Dockerfile): the Bun 1.5 AOT binary (`--trim`) on `gcr.io/distroless/cc-debian12:nonroot`, port 3001.
  - `just docker-web` builds [apps/web/Dockerfile](apps/web/Dockerfile): the Astro SSR app on Bun, port 4321. It reads `PUBLIC_SERVER_URL` at runtime.
  - Put both behind one origin: route `/ws`, `/api/*` and `/health` to the server and everything else to the web app, set `PUBLIC_SERVER_URL` and `ALLOWED_ORIGINS` to that origin, and `CLIENT_IP_HEADER` to the proxy's client IP header.
- **Cloudflare Workers:** removed for now because it was never tested. To bring the Workers + Durable Objects adapter back, restore `apps/cf-worker/` from version history: it was last present in commit `ec733f89fe6c629dbb8dad406fa3a2b8fc10430c` (`git checkout ec733f8 -- apps/cf-worker`).

## License

[Apache 2.0](LICENSE) — Copyright 2026 arcultus.
