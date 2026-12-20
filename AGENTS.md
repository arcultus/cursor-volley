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
- `just docker-server` / `just docker-web` — build the server (`apps/server/Dockerfile`) and web (`apps/web/Dockerfile`) Docker images.
- `just tunnel` — run server + web app behind `trycloudflare.com` quick tunnels and print a shareable link (`just tunnel-check` smoke-tests through the tunnels and exits).
- `just dev-web` / `just dev-server` — run local dev servers.
- `just ci` — everything CI runs (`lint`, `test`, `aot-check`).
- `just e2e` — build the web app, then run browser end-to-end tests (`e2e/`, real server + headless Chromium via `playwright-core`). Set `E2E_SCREENSHOTS=<dir>` to save screenshots.

**Before finishing, run `just fmt && just ci`.** Run `just build` too when changing game, web, or server code.

## Layout

- `packages/game/` (`@cursor-volley/game`) — pure DOM-free, runtime-agnostic simulation and multiplayer core shared by web, Bun server, and Cloudflare Worker.
  - `src/constants.ts` — world dimensions, radii, gravity, `TICK_RATE`/`FIXED_DT`, and bot difficulty presets.
  - `src/types.ts` — shared TypeScript types.
  - `src/physics.ts` — swept-circle collision, progressive swing curve, power-push dash, ball ghosting (a just-hit ball passes through its own striker), possession clock, net spring, AI prediction, and shared pointer-driven striker updates.
  - `src/protocol.ts` — typed client/server messages, snapshot serialization, and runtime validation (no `any`).
  - `src/prediction.ts` — `PredictionClient`: client-side prediction, server reconciliation, correction smoothing and jitter-adaptive pacing.
  - `src/room.ts` — backend-agnostic `RoomEngine`, `RoomBroker`, and `RoomStorage` interfaces (no timers or runtime APIs).
  - `src/index.ts` — package barrel export.
- `apps/web/` (`@cursor-volley/web`) — Astro 7 SSR frontend (`@igloczek/astro-bun-adapter`, `output: "server"`) with SolidJS 2 UI.
  - `src/pages/index.astro` — SSR entry page passing server URL env config to `<VolleyGame client:load />`.
  - `src/components/VolleyGame.tsx` — SolidJS 2 HUD, solo controls, online lobby, invite links, and overlays.
  - `src/game/transport.ts` — WebSocket client connector and endpoint URL normalization.
  - `src/game/client.ts` — canvas loop, input streaming, remote snapshot/event handling, and snapshot bridge to SolidJS.
  - `src/game/renderer.ts` — riso-print Canvas 2D renderer (five inks: paper, navy, pink, blue, yellow).
  - `src/game/effects.ts` — particles, rings, trails, floating text and shake, driven by `SimEvent`s.
  - `src/game/referee.ts` — up-referee gesture state machine with two-bone IK arms.
  - `src/game/countdown.ts` — serve countdown beats (start light, stamped numerals, GO) driven by the sim's `startTicks`.
  - `src/game/sound.ts` — Web Audio SFX synthesizer, including the referee's whistle.
- `apps/server/` (`@cursor-volley/server`) — `Bun.serve()` HTTP + WebSocket multiplayer server compiled AOT via `bun compile`.
  - `src/config.ts` — typed `HOST`, `PORT`, `ALLOWED_ORIGINS`, `MAX_ROOMS`, `ROOM_CREATES_PER_MINUTE` config loader.
  - `src/broker.ts` — in-memory Bun WebSocket `RoomBroker` and `RoomStorage`.
  - `src/rooms.ts` — `RoomManager` driving active rooms on a shared 60Hz tick loop with empty-room cleanup.
  - `src/server.ts` — `/health`, `/`, `POST /api/rooms`, `GET /api/rooms/:code`, and `GET /ws`.
  - `Dockerfile` — multi-stage BuildKit image running the trimmed AOT binary on distroless nonroot.
- `apps/cf-worker/` (`@cursor-volley/cf-worker`) — WebSocket-only Cloudflare Workers + Durable Objects adapter reusing `RoomEngine`.
- `.github/workflows/` — `ci.yml` (`just ci`) and `docker.yml` (server and web images for amd64 and arm64 on native runners, merged into multi-arch GHCR tags; one shared registry cache per image and arch).
- `e2e/` — browser end-to-end tests and the harness that starts the server, the built web app and Chromium.
- `scripts/ts/`, `scripts/just/`, `scripts/bash/setup.sh`, `scripts/powershell/setup.ps1` — repo tooling and setup scripts.

## Conventions

- Keep `packages/game` DOM-free, dependency-free, and timer-free so it runs identically in browsers, `bun test`, AOT Bun, and Cloudflare Workers.
- Keep `apps/server` AOT-friendly: strict types, no `any`, no dynamic `import()`, no `eval`, and check with `just aot-check`. In per-tick code, read `Record<Side, T>` with `ofSide(rec, side)` and write with explicit `left`/`right` branches, not `rec[side]`: computed keys push the AOT compiler onto slow paths.
- Gameplay rules live only in `packages/game` and must stay deterministic for pointer drivers, because the client replays them during reconciliation. Visual-only state (particles, trails, shake, referee) belongs in `apps/web`, driven by `SimEvent`s.
- Keep the 60fps canvas loop outside SolidJS signals (`apps/web/src/game/client.ts`); emit discrete UI snapshots to SolidJS.
- SolidJS 2 conventions: import DOM utilities from `@solidjs/web`, use `onSettled` (not `onMount`), use `class={{ ... }}` (not `classList`), never destructure props.
- Strict TypeScript everywhere (`no any`, ES modules only, `import type` for type-only imports). Tag any unavoidable cast with `// UNSAFE-CAST(<scope>): <reason>`.
- `CLAUDE.md` is a symlink to `AGENTS.md`, and `.claude/skills` is a symlink to `../.agents/skills`. Edit the real targets only.
- Never commit secrets or build output (`dist/` and `.astro/` are gitignored).
