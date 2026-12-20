# syntax=docker/dockerfile:1.7

FROM oven/bun:1.5.0 AS builder
WORKDIR /app

# Copy workspace manifests first so dependency installation stays cached across source edits.
COPY package.json bun.lock bunfig.toml tsconfig.base.json ./
COPY packages/game/package.json packages/game/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/cf-worker/package.json apps/cf-worker/

RUN --mount=type=cache,id=bun-install,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts

# Copy only the server and its shared simulation package.
COPY packages/game packages/game
COPY apps/server apps/server

RUN bun compile --trim --outfile=/out/server apps/server/src/index.ts

FROM gcr.io/distroless/cc-debian12:nonroot AS runtime
COPY --from=builder /out/server /server

ENV HOST=0.0.0.0
ENV PORT=3001
EXPOSE 3001

ENTRYPOINT ["/server"]
