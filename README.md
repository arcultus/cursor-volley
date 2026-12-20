# cursor-volley

A minimal 2D mouse-swing volleyball game with no characters and no hit limit. Hover under the ball to cushion it, whip your mouse to spike, and play **solo vs bot** or **online 1v1 multiplayer**.

Structured as a **Bun workspaces** monorepo:

- `packages/game` — pure DOM-free, runtime-agnostic simulation, protocol validation, and `RoomEngine` (`RoomBroker` / `RoomStorage` interfaces).
- `apps/web` — **Astro 7 SSR** (`@igloczek/astro-bun-adapter`) + **SolidJS 2** UI + Canvas 2D renderer & WebSocket client.
- `apps/server` — **Bun.serve()** HTTP + WebSocket multiplayer server, AOT-compiled to a standalone binary (`bun compile`) and packaged in a distroless Docker image.
- `apps/cf-worker` — **Cloudflare Workers + Durable Objects** WebSocket adapter reusing the same `RoomEngine`.

## Controls

- **Mouse / Touch** — move and swing on your side of the net.
- **Space / Enter** — start, resume, or rematch.
- **P / Esc** — pause (solo) · **R** — restart (solo) · **M** — mute sound.

## Development

Requires [Bun](https://bun.com) `1.5.0` and [just](https://just.systems).

```bash
bun install
just fmt && just ci   # format, lint, type-check all workspaces, test, and AOT check
just build            # build Astro SSR app + AOT-compile dist/server
```

Run locally:

```bash
just dev-server       # Bun server on http://localhost:3001 (/health, /api/rooms, /ws)
just dev-web          # Astro SSR dev server
```

## Quick Test with Friends (`trycloudflare.com`)

Share a local server with friends without deploying using a Cloudflare Quick Tunnel (requires `cloudflared`):

```bash
just dev-server
just tunnel-server    # prints https://<random>.trycloudflare.com
```

Then open your web app with `?server=https://<random>.trycloudflare.com` (or set `PUBLIC_SERVER_URL`).

**Quick tunnel caveats:**

- **WebSockets (`wss://`) work** (periodic 2s pings keep connections alive past ~100s edge idle timeouts).
- **200 concurrent in-flight request limit**, no SSE, random URL on every restart, and no uptime SLA.

## WebSockets over HTTP/3 (RFC 9220)

- The client uses standard `new WebSocket("wss://...")`, so browsers automatically negotiate HTTP/1.1, HTTP/2 (RFC 8441), or HTTP/3 (RFC 9220) when supported.
- **Bun caveat:** `Bun.serve()`'s `upgrade()` is HTTP/1.1-only—Bun does not yet support RFC 9220 Extended CONNECT upgrades over HTTP/3 directly, so keep HTTP/1.1 enabled (do not pass `http1: false`).
- **Recommended production setup:** Put an HTTP/3-capable edge or reverse proxy (Cloudflare, Caddy, Nginx) in front of the VPS container; it accepts HTTP/3 / HTTP/2 from browsers and proxies WebSockets over HTTP/1.1 to `apps/server`.

## Deployment

- **VPS (Docker):** `just docker-server` builds [apps/server/Dockerfile](apps/server/Dockerfile) using Bun 1.5 AOT compilation (`--trim`) on `gcr.io/distroless/cc-debian12:nonroot`. CI ([docker.yml](.github/workflows/docker.yml)) uses a single shared GHCR BuildKit registry cache (`:buildcache`) reused across all branches.
- **Cloudflare Workers:** See [apps/cf-worker/README.md](apps/cf-worker/README.md).

## License

[Apache 2.0](LICENSE) — Copyright 2026 arcultus.
