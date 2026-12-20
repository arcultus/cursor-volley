# AGENTS.md

Minimal 2D hover-and-swing volleyball game (no characters, unlimited touches, solo vs bot & online 1v1 multiplayer), structured as a Bun workspaces monorepo with Astro SSR, SolidJS UI, an AOT-compiled Bun multiplayer server, and a Cloudflare Workers Durable Object adapter.

## Commands

Run from the repo root:

- `just fmt` — format all TypeScript, TSX, Astro, JSON, CSS, HTML, and Markdown (`bun fmt`).
- `just lint` — check formatting, lint (`--max-warnings=0`), and type-check all workspace packages (`bun check`).
- `just test` — run unit tests (`bun test packages apps`).
- `just aot-check` — check `apps/server/src/index.ts` for AOT issues and slow paths (`bun check --aot --explain`).
- `just build-web` — build the Astro SSR app into `apps/web/dist/`.
- `just build-server` — AOT-compile `apps/server/src/index.ts` into `dist/server`.
- `just build` — run both `build-web` and `build-server`.
- `just docker-server` — build the VPS Docker image (`apps/server/Dockerfile`).
- `just tunnel-server` — expose local server port `3001` via an ephemeral `trycloudflare.com` tunnel.
- `just dev-web` / `just dev-server` — run local dev servers.
- `just ci` — everything CI runs (`lint`, `test`, `aot-check`).

**Before finishing, run `just fmt && just ci`.** Run `just build` too when changing game, web, or server code.

## Layout

- `packages/game/` (`@cursor-volley/game`) — pure DOM-free, runtime-agnostic simulation and multiplayer core shared by web, Bun server, and Cloudflare Worker.
  - `src/constants.ts` — world dimensions, radii, gravity, `TICK_RATE`/`FIXED_DT`, and bot difficulty presets.
  - `src/types.ts` — shared TypeScript types.
  - `src/physics.ts` — swept-circle collision, progressive swing curve, net spring, AI prediction, and shared pointer-driven striker updates.
  - `src/protocol.ts` — typed client/server messages, snapshot serialization, and runtime validation (no `any`).
  - `src/room.ts` — backend-agnostic `RoomEngine`, `RoomBroker`, and `RoomStorage` interfaces (no timers or runtime APIs).
  - `src/index.ts` — package barrel export.
- `apps/web/` (`@cursor-volley/web`) — Astro 7 SSR frontend (`@igloczek/astro-bun-adapter`, `output: "server"`) with SolidJS 2 UI.
  - `src/pages/index.astro` — SSR entry page passing server URL env config to `<VolleyGame client:load />`.
  - `src/components/VolleyGame.tsx` — SolidJS 2 HUD, solo controls, online lobby, invite links, and overlays.
  - `src/game/transport.ts` — WebSocket client connector and endpoint URL normalization.
  - `src/game/client.ts` — canvas loop, input streaming, remote snapshot/event handling, and snapshot bridge to SolidJS.
  - `src/game/renderer.ts` / `src/game/sound.ts` — Canvas 2D renderer and Web Audio SFX synthesizer.
- `apps/server/` (`@cursor-volley/server`) — `Bun.serve()` HTTP + WebSocket multiplayer server compiled AOT via `bun compile`.
  - `src/config.ts` — typed `HOST`, `PORT`, `CORS_ORIGIN`, `MAX_ROOMS` config loader.
  - `src/broker.ts` — in-memory Bun WebSocket `RoomBroker` and `RoomStorage`.
  - `src/rooms.ts` — `RoomManager` driving active rooms on a shared 60Hz tick loop with empty-room cleanup.
  - `src/server.ts` — `/health`, `/`, `POST /api/rooms`, `GET /api/rooms/:code`, and `GET /ws`.
  - `Dockerfile` — multi-stage BuildKit image running the trimmed AOT binary on distroless nonroot.
- `apps/cf-worker/` (`@cursor-volley/cf-worker`) — WebSocket-only Cloudflare Workers + Durable Objects adapter reusing `RoomEngine`.
- `.github/workflows/` — `ci.yml` (`just ci`) and `docker.yml` (single shared GHCR BuildKit registry cache across all branches).
- `scripts/ts/`, `scripts/just/`, `scripts/bash/setup.sh`, `scripts/powershell/setup.ps1` — repo tooling and setup scripts.

## Conventions

- Keep `packages/game` DOM-free, dependency-free, and timer-free so it runs identically in browsers, `bun test`, AOT Bun, and Cloudflare Workers.
- Keep `apps/server` AOT-friendly: strict types, no `any`, no dynamic `import()`, no `eval`, and check with `just aot-check`.
- Keep the 60fps canvas loop outside SolidJS signals (`apps/web/src/game/client.ts`); emit discrete UI snapshots to SolidJS.
- SolidJS 2 conventions: import DOM utilities from `@solidjs/web`, use `onSettled` (not `onMount`), use `class={{ ... }}` (not `classList`), never destructure props.
- Strict TypeScript everywhere (`no any`, ES modules only, `import type` for type-only imports). Tag any unavoidable cast with `// UNSAFE-CAST(<scope>): <reason>`.
- `CLAUDE.md` is a symlink to `AGENTS.md`, and `.claude/skills` is a symlink to `../.agents/skills`. Edit the real targets only.
- Never commit secrets or build output (`dist/` and `.astro/` are gitignored).
