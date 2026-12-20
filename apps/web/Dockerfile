# syntax=docker/dockerfile:1.7

# Astro SSR (Bun adapter) web app. It renders the page on each request and reads
# PUBLIC_SERVER_URL at runtime, so one image works for any game server URL.

FROM oven/bun:1.5.0 AS builder
WORKDIR /app

# Workspace manifests first so dependency installation stays cached across source edits.
COPY package.json bun.lock bunfig.toml tsconfig.base.json ./
COPY packages/game/package.json packages/game/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/cf-worker/package.json apps/cf-worker/

RUN --mount=type=cache,id=bun-install,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts

COPY packages/game packages/game
COPY apps/web apps/web

RUN cd apps/web && bun run build

# Runtime dependencies only: no dev tools, no browser test driver.
FROM oven/bun:1.5.0 AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY packages/game/package.json packages/game/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/cf-worker/package.json apps/cf-worker/
RUN --mount=type=cache,id=bun-install,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts --production --filter @cursor-volley/web

FROM oven/bun:1.5.0-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

# The server bundle still imports solid-js, astro and the adapter at runtime.
COPY --from=deps /app/package.json ./
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/apps/web/node_modules apps/web/node_modules
COPY --from=deps /app/apps/web/package.json apps/web/
COPY --from=builder /app/packages/game packages/game
COPY --from=builder /app/apps/web/dist apps/web/dist

ENV HOST=0.0.0.0
ENV PORT=4321
EXPOSE 4321
USER bun

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:4321/').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

ENTRYPOINT ["bun", "apps/web/dist/server/entry.mjs"]
