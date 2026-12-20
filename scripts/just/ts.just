# Format the whole repo
[group('ts')]
fmt: scripts-fmt
    bun fmt

# Check formatting, lint, and type-check every workspace
[group('ts')]
lint: scripts-lint
    bun install --frozen-lockfile --silent
    bun fmt --check
    bun lint --max-warnings=0
    bun check -p packages/game
    bun check -p apps/server
    bun check -p apps/cf-worker
    bun check -p apps/web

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

# Expose local server port 3001 via an ephemeral trycloudflare tunnel (WebSocket only)
[group('server')]
tunnel-server:
    cloudflared tunnel --url http://127.0.0.1:3001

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

# Everything CI runs
[group('ts')]
ci: lint test aot-check
