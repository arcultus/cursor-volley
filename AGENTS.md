# AGENTS.md

Minimal 2D hover-and-swing volleyball game (no characters, unlimited touches, solo vs bot & online 1v1 multiplayer), structured as a Bun workspaces monorepo with Astro SSR, SolidJS UI, and an AOT-compiled Bun multiplayer server.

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
- `just bump <patch|minor|major|X.Y.Z>` — bump the version across all workspace `package.json` files and `APP_VERSION` (`just lint` checks they stay in sync).
- `just ci` — everything CI runs (`lint`, `test`, `aot-check`).
- `just e2e` — build the web app, then run browser end-to-end tests (`e2e/`, real server + headless Chromium via `playwright-core`). Set `E2E_SCREENSHOTS=<dir>` to save screenshots.

**Before finishing, run `just fmt && just ci`.** Run `just build` too when changing game, web, or server code.

## Layout

- `packages/game/` (`@cursor-volley/game`) — pure DOM-free, runtime-agnostic simulation and multiplayer core shared by web and the Bun server.
  - `src/constants.ts` — world dimensions, radii, gravity, `TICK_RATE`/`FIXED_DT`, and bot difficulty presets.
  - `src/types.ts` — shared TypeScript types.
  - `src/sim/helpers.ts` — court bounds, `ofSide` AOT helper, possession clock math, and shared dash steppers.
  - `src/sim/ai.ts` — drag/ceiling-aware trajectory prediction (`predictBall`) and natural bot AI (`updateAIStriker`) with varied serve archetypes.
  - `src/sim/physics.ts` — swept-circle collision, progressive swing curve, power-push dash, ball ghosting, possession clock, net spring, waiting-room practice sandbox (`stepPracticePhysics`), and pointer-driven striker updates.
  - `src/sim/stats.ts` — `MatchStatsTracker`, `PlayerStats`, and `MatchHistoryEntry` shared by server online stats and client solo stats.
  - `src/net/protocol.ts` — typed client/server messages, snapshot serialization, and runtime validation (no `any`).
  - `src/net/prediction.ts` — `PredictionClient`: client-side prediction, server reconciliation, correction smoothing and jitter-adaptive pacing.
  - `src/net/room.ts` — backend-agnostic `RoomEngine`, `RoomBroker`, and `RoomStorage` interfaces (no timers or runtime APIs).
  - `src/index.ts` — package barrel export.
  - `tests/` — unit and integration tests for physics, bot AI, stats/practice, protocol, prediction netcode, and rooms.
- `apps/web/` (`@cursor-volley/web`) — Astro 7 SSR frontend (`@igloczek/astro-bun-adapter`, `output: "server"`) with SolidJS 2 UI.
  - `src/pages/index.astro`, `privacy.astro`, `terms.astro` — SSR entry page (passing server URL env config to `<VolleyGame client:load />`) and concise legal pages.
  - `src/components/VolleyGame.tsx` — SolidJS 2 HUD, solo controls, Quick Match, waiting-room warmup HUD, private rooms, and overlays.
  - `src/components/ProfileDialog.tsx` — quiet, optional OAuth account + separated Online/Solo stats modal.
  - `src/game/transport.ts` — WebSocket client connector, Quick Match, lobby stats, and endpoint URL normalization.
  - `src/game/account.ts`, `src/game/soloStats.ts` — optional OAuth profile API client and browser-local Solo stats store.
  - `src/game/client.ts` — canvas loop, waiting-room practice sandbox, input streaming, remote snapshot/event handling, and snapshot bridge to SolidJS.
  - `src/game/renderer.ts` — riso-print Canvas 2D renderer (five inks: paper, navy, pink, blue, yellow).
  - `src/game/effects.ts` — particles, rings, trails, floating text and shake, driven by `SimEvent`s.
  - `src/game/referee.ts` — up-referee gesture state machine with two-bone IK arms.
  - `src/game/countdown.ts` — serve countdown beats (start light, stamped numerals, GO) driven by the sim's `startTicks`.
  - `src/game/sound.ts` — Web Audio SFX synthesizer, including the referee's whistle.
  - `tests/` — unit tests for countdown, effects, referee, and transport.
- `apps/server/` (`@cursor-volley/server`) — `Bun.serve()` HTTP + WebSocket multiplayer server compiled AOT via `bun compile`.
  - `src/config.ts` — typed `HOST`, `PORT`, `ALLOWED_ORIGINS`, `MAX_ROOMS`, `ROOM_CREATES_PER_MINUTE`, `SQLITE_PATH`, `PUBLIC_BASE_URL`, and optional Discord/Google/GitHub OAuth config loader.
  - `src/db.ts` — `bun:sqlite` WAL store for optional OAuth accounts, hashed sessions, online stats, match history, and IP bans.
  - `src/auth.ts` — `oauth4webapi` OAuth 2.0 + PKCE manager for Discord, Google (`openid profile`), and GitHub.
  - `src/broker.ts` — in-memory Bun WebSocket `RoomBroker` and `RoomStorage`.
  - `src/rooms.ts` — `RoomManager` driving private & public Quick Match rooms on a shared 60Hz tick loop with empty-room cleanup.
  - `src/server.ts` — `/health`, `/`, `/api/lobby`, `POST /api/rooms`, `POST /api/matchmake`, `GET /api/rooms/:code`, `/api/auth/*`, `/api/me`, and `GET /ws`.
  - `tests/` — live Bun.serve() HTTP + WebSocket integration tests.
  - `Dockerfile` — multi-stage BuildKit image running the trimmed AOT binary on distroless nonroot.
- `.github/workflows/` — `ci.yml` (`just ci`) and `docker.yml` (server and web images for amd64 and arm64 on native runners, merged into multi-arch GHCR tags; one shared registry cache per image and arch).
- `e2e/` — browser end-to-end tests and the harness that starts the server, the built web app and Chromium.
- `scripts/ts/`, `scripts/just/`, `scripts/bash/setup.sh`, `scripts/powershell/setup.ps1` — repo tooling and setup scripts.

## Conventions

- Keep `packages/game` DOM-free, dependency-free, and timer-free so it runs identically in browsers, `bun test`, and AOT Bun.
- Keep `apps/server` AOT-friendly: strict types, no `any`, no dynamic `import()`, no `eval`, and check with `just aot-check`. In per-tick code, read `Record<Side, T>` with `ofSide(rec, side)` and write with explicit `left`/`right` branches, not `rec[side]`: computed keys push the AOT compiler onto slow paths.
- Gameplay rules live only in `packages/game` and must stay deterministic for pointer drivers, because the client replays them during reconciliation. Visual-only state (particles, trails, shake, referee) belongs in `apps/web`, driven by `SimEvent`s.
- Keep the 60fps canvas loop outside SolidJS signals (`apps/web/src/game/client.ts`); emit discrete UI snapshots to SolidJS.
- SolidJS 2 conventions: import DOM utilities from `@solidjs/web`, use `onSettled` (not `onMount`), use `class={{ ... }}` (not `classList`), never destructure props.
- Strict TypeScript everywhere (`no any`, ES modules only, `import type` for type-only imports). Tag any unavoidable cast with `// UNSAFE-CAST(<scope>): <reason>`.
- `CLAUDE.md` is a symlink to `AGENTS.md`, and `.claude/skills` is a symlink to `../.agents/skills`. Edit the real targets only.
- Never commit secrets or build output (`dist/` and `.astro/` are gitignored).
