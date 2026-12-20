# AGENTS.md

Minimal 2D hover-and-swing volleyball game in the browser (no characters, unlimited touches, solo vs bot). Built with Bun and strict TypeScript into a single self-contained `dist/index.html`.

## Commands

Run from the repo root:

- `just fmt` — format all TypeScript, JSON, HTML, CSS, and Markdown (`bun fmt`).
- `just lint` — check formatting, lint (`--max-warnings=0`), and type-check (`bun check`).
- `just test` — run unit tests (`bun test`).
- `just build` — bundle `src/index.ts` and inline it into `dist/index.html`.
- `just ci` — everything CI runs (`lint` + `test`).

**Before finishing, run `just fmt && just ci`.** Run `just build` too when changing game code or `index.html`.

## Layout

- `index.html` — HTML/CSS shell (the build script injects the bundled JS inline into `dist/index.html`).
- `src/constants.ts` — world dimensions, radii, gravity, and bot difficulty presets.
- `src/types.ts` — shared TypeScript types.
- `src/physics.ts` — pure DOM-free simulation, swept-circle collision, progressive swing curve, and AI prediction.
- `src/sound.ts` — procedural Web Audio SFX synthesizer.
- `src/renderer.ts` — Canvas 2D renderer.
- `src/index.ts` — DOM wiring, input handling, and game loop.
- `scripts/ts/` — standalone Bun package for repo tooling (`src/build/singlefile.ts`).
- `scripts/just/` — `just` recipes imported by the root `justfile`.
- `scripts/bash/setup.sh`, `scripts/powershell/setup.ps1` — fresh-machine tool checks/installers.

## Conventions

- Keep `src/physics.ts` DOM-free so it stays directly testable with `bun test`.
- Strict TypeScript everywhere (`no any`, ES modules only, `import type` for type-only imports). Tag any unavoidable cast with `// UNSAFE-CAST(<scope>): <reason>`.
- `CLAUDE.md` is a symlink to `AGENTS.md`, and `.claude/skills` is a symlink to `../.agents/skills`. Edit the real targets only.
- Recipes in `scripts/just/*.just` stay single commands; put logic in `scripts/ts/src/`.
- Never commit secrets or build output (`dist/` is gitignored).
