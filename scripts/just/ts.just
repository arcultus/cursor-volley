# Format the whole repo
[group('ts')]
fmt: scripts-fmt
    bun fmt

# Check formatting, lint, and type-check every workspace
[group('ts')]
lint: scripts-lint
    bun install --frozen-lockfile --silent
    bun scripts/ts/src/release/bump.ts --check
    bun fmt --check
    bun lint --max-warnings=0
    bun check -p packages/game
    bun check -p apps/server
    bun check -p apps/web
    bun check -p e2e

# Run unit tests across workspaces
[group('ts')]
test: scripts-test
    bun test packages apps

# Check the server entry point for AOT compatibility and slow paths
[group('server')]
aot-check:
    bun check --aot --explain apps/server/src/index.ts

# Build the Astro SSR web app
[group('web')]
build-web:
    cd apps/web && bun run build

# AOT-compile the multiplayer server into dist/server
[group('server')]
build-server:
    cd apps/server && bun run compile

# Build the VPS Docker image for the multiplayer server
[group('server')]
docker-server:
    docker build -f apps/server/Dockerfile -t cursor-volley-server:local .

# Build the web app Docker image (Astro SSR on Bun)
[group('server')]
docker-web:
    docker build -f apps/web/Dockerfile -t cursor-volley-web:local .

# Play with friends: run server + web app behind trycloudflare quick tunnels and print the link
[group('server')]
tunnel *args: build-web
    bun scripts/ts/src/tunnel/tunnel.ts {{args}}

# Open the quick tunnels, smoke-test room creation and a WebSocket through them, then stop
[group('server')]
tunnel-check: build-web
    bun scripts/ts/src/tunnel/tunnel.ts --check

# Build both the SSR web app and the AOT-compiled server binary
[group('ts')]
build: build-web build-server

# Run the Astro SSR dev server
[group('web')]
dev-web:
    cd apps/web && bun run dev

# Run the Bun server in watch mode
[group('server')]
dev-server:
    cd apps/server && bun run dev

# Bump the version across all workspace package.json files and APP_VERSION (patch|minor|major|X.Y.Z)
[group('ts')]
bump version:
    bun scripts/ts/src/release/bump.ts {{version}}

# Everything CI runs
[group('ts')]
ci: lint test aot-check

# Build the web app, then run the browser end-to-end tests (real server + Chromium)
[group('web')]
e2e: build-web
    bun test --timeout 120000 ./e2e/game.e2e.ts
