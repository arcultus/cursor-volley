import {
  encodeMessage,
  FIXED_DT,
  MAX_CLIENT_MESSAGE_BYTES,
  parseClientMessage,
  sanitizePlayerName,
  sanitizeRoomCode,
  TICK_RATE,
} from "@cursor-volley/game";
import type { SocketData } from "./broker.ts";
import type { ServerConfig } from "./config.ts";
import { RoomManager } from "./rooms.ts";

export const SERVER_VERSION = "0.3.0";

export interface RunningServer {
  readonly server: Bun.Server<SocketData>;
  readonly rooms: RoomManager;
  stop(): Promise<void>;
}

/** Monotonic wall-ish clock: never jumps when the system time is adjusted. */
export function monotonicNow(): number {
  return performance.timeOrigin + performance.now();
}

/** Fixed-window per-key counter (room creation per IP). */
class WindowLimiter {
  private readonly hits = new Map<string, { count: number; start: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}
  allow(key: string, nowMs: number): boolean {
    const entry = this.hits.get(key);
    if (!entry || nowMs - entry.start >= this.windowMs) {
      this.hits.set(key, { count: 1, start: nowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }
  sweep(nowMs: number): void {
    for (const [key, entry] of this.hits) {
      if (nowMs - entry.start >= this.windowMs) this.hits.delete(key);
    }
  }
}

export function startServer(config: ServerConfig): RunningServer {
  const rooms = new RoomManager(config.maxRooms);
  const createLimiter = new WindowLimiter(config.roomCreatesPerMinute, 60_000);
  const allowAnyOrigin = config.allowedOrigins.length === 0;
  const decoder = new TextDecoder();

  /** Origin to echo in CORS headers, or null if the origin is not allowed. */
  function allowedOrigin(request: Request): string | null {
    const origin = request.headers.get("origin");
    if (allowAnyOrigin) return origin ?? "*";
    if (origin && config.allowedOrigins.includes(origin)) return origin;
    return null;
  }

  function respond(
    request: Request,
    data: unknown,
    status = 200,
    extraHeaders?: Record<string, string>,
  ): Response {
    const headers = new Headers({
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    });
    const origin = allowedOrigin(request);
    if (origin) {
      headers.set("access-control-allow-origin", origin);
      headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
      headers.set("access-control-allow-headers", "content-type");
      headers.set("vary", "origin");
    }
    if (data === null) return new Response(null, { status, headers });
    return Response.json(data, { status, headers });
  }

  const server = Bun.serve<SocketData>({
    hostname: config.host,
    port: config.port,
    fetch(request, bunServer) {
      const url = new URL(request.url);
      const now = monotonicNow();

      if (request.method === "OPTIONS") return respond(request, null, 204);

      if (request.method === "GET" && url.pathname === "/health") {
        return respond(request, {
          status: "ok",
          service: "cursor-volley-server",
          version: SERVER_VERSION,
          tickRate: TICK_RATE,
          rooms: rooms.count,
        });
      }

      if (request.method === "GET" && url.pathname === "/") {
        return respond(request, {
          service: "cursor-volley-server",
          version: SERVER_VERSION,
          health: "/health",
          createRoom: "POST /api/rooms",
          websocket: "/ws?room=CODE&name=NAME",
        });
      }

      if (request.method === "POST" && url.pathname === "/api/rooms") {
        if (!allowedOrigin(request)) {
          return respond(request, { error: "Origin not allowed" }, 403);
        }
        const forwarded = config.clientIpHeader
          ? request.headers.get(config.clientIpHeader)?.split(",")[0]?.trim()
          : undefined;
        const ip =
          forwarded || (bunServer.requestIP(request)?.address ?? "unknown");
        if (!createLimiter.allow(ip, now)) {
          return respond(
            request,
            { error: "Too many rooms created. Try again in a minute." },
            429,
            { "retry-after": "60" },
          );
        }
        const created = rooms.createRoom(now);
        if (!created) {
          return respond(
            request,
            { error: "The server is full right now." },
            503,
          );
        }
        return respond(request, created.engine.getSummary(now), 201);
      }

      if (request.method === "GET" && url.pathname.startsWith("/api/rooms/")) {
        const code = sanitizeRoomCode(url.pathname.slice("/api/rooms/".length));
        if (!code) return respond(request, { error: "Invalid room code" }, 400);
        const summary = rooms.getSummary(code, now);
        if (!summary) return respond(request, { error: "Room not found" }, 404);
        return respond(request, summary);
      }

      if (url.pathname === "/ws") {
        // Browsers always send Origin on WebSocket upgrades; refusing unknown
        // origins stops other sites from opening sockets as your visitors.
        if (!allowedOrigin(request)) {
          return respond(request, { error: "Origin not allowed" }, 403);
        }
        const roomCode = sanitizeRoomCode(url.searchParams.get("room") ?? "");
        if (!roomCode) {
          return respond(request, { error: "Invalid room code" }, 400);
        }
        // Rooms only exist once created through POST /api/rooms, so random
        // codes cannot be used to spin up rooms.
        const room = rooms.getRoom(roomCode);
        if (!room) return respond(request, { error: "Room not found" }, 404);
        if (room.engine.playerCount >= 2) {
          return respond(request, { error: "This room is full." }, 409);
        }
        const name = sanitizePlayerName(url.searchParams.get("name"), "Player");
        const peerId = crypto.randomUUID();
        // Bun.serve() upgrade() is HTTP/1.1-only; WebSockets over HTTP/2 or
        // HTTP/3 must be terminated at a reverse proxy in front of this server.
        const upgraded = bunServer.upgrade(request, {
          data: { roomCode, peerId, name },
        });
        if (upgraded) return undefined;
        return respond(
          request,
          { error: "WebSocket upgrade failed (HTTP/1.1 upgrade required)" },
          426,
        );
      }

      return respond(request, { error: "Not found" }, 404);
    },
    websocket: {
      maxPayloadLength: MAX_CLIENT_MESSAGE_BYTES * 4,
      idleTimeout: 30,
      // Snapshots are tiny and frequent; compression only adds latency.
      perMessageDeflate: false,
      open(ws) {
        const { roomCode, peerId, name } = ws.data;
        const managed = rooms.getRoom(roomCode);
        if (!managed) {
          ws.close(1008, "room_gone");
          return;
        }
        managed.broker.register(peerId, ws);
        const result = managed.engine.join(peerId, name, monotonicNow());
        if (!result.ok) {
          ws.send(
            encodeMessage({
              type: "error",
              code: result.code,
              message: result.message,
            }),
          );
          managed.broker.unregister(peerId);
          ws.close(1008, result.code);
        }
      },
      message(ws, raw) {
        const managed = rooms.getRoom(ws.data.roomCode);
        if (!managed) return;
        const text = typeof raw === "string" ? raw : decoder.decode(raw);
        const parsed = parseClientMessage(text);
        if (!parsed) {
          ws.close(1003, "bad_message");
          return;
        }
        const result = managed.engine.handleMessage(
          ws.data.peerId,
          parsed,
          monotonicNow(),
        );
        if (result === "kick") ws.close(1008, "rate_limited");
      },
      close(ws) {
        const managed = rooms.getRoom(ws.data.roomCode);
        if (!managed) return;
        managed.engine.leave(ws.data.peerId, monotonicNow());
        managed.broker.unregister(ws.data.peerId);
      },
    },
  });

  // Self-correcting 60 Hz scheduler: aims each wake-up at the next tick
  // boundary so snapshots leave at an even cadence (setInterval drifts).
  const tickMs = FIXED_DT * 1000;
  let nextAt = monotonicNow() + tickMs;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSweep = monotonicNow();
  const loop = (): void => {
    const now = monotonicNow();
    rooms.tickAll(now);
    if (now - lastSweep > 60_000) {
      createLimiter.sweep(now);
      lastSweep = now;
    }
    nextAt += tickMs;
    if (nextAt < now) nextAt = now + tickMs;
    timer = setTimeout(loop, Math.max(0, nextAt - monotonicNow()));
  };
  timer = setTimeout(loop, tickMs);

  return {
    server,
    rooms,
    async stop() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      await server.stop(true);
    },
  };
}
