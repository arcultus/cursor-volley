import {
  encodeMessage,
  FIXED_DT,
  generateRoomCode,
  MAX_CLIENT_MESSAGE_BYTES,
  parseClientMessage,
  RoomEngine,
  sanitizePlayerName,
  sanitizeRoomCode,
  TICK_RATE,
} from "@cursor-volley/game";
import type {
  RoomBroker,
  RoomStorage,
  RoomSummary,
  ServerMessage,
} from "@cursor-volley/game";

export interface Env {
  readonly GAME_ROOM: DurableObjectNamespace;
  /** Comma-separated allowed browser origins; unset = any (dev only). */
  readonly ALLOWED_ORIGINS?: string;
}

interface SocketAttachment {
  readonly peerId: string;
  readonly name: string;
}

function isSocketAttachment(value: unknown): value is SocketAttachment {
  if (typeof value !== "object" || value === null) return false;
  return (
    "peerId" in value &&
    typeof value.peerId === "string" &&
    "name" in value &&
    typeof value.name === "string"
  );
}

function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter((o) => o.length > 0 && o !== "*");
}

/** Origin to echo back, or null if the request's origin is not allowed. */
function originFor(request: Request, env: Env): string | null {
  const list = allowedOrigins(env);
  const origin = request.headers.get("origin");
  if (list.length === 0) return origin ?? "*";
  return origin && list.includes(origin) ? origin : null;
}

function jsonResponse(
  request: Request,
  env: Env,
  data: unknown,
  status = 200,
): Response {
  const headers = new Headers({
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  const origin = originFor(request, env);
  if (origin) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
    headers.set("access-control-allow-headers", "content-type");
    headers.set("vary", "origin");
  }
  return new Response(data === null ? null : JSON.stringify(data), {
    status,
    headers,
  });
}

class DurableObjectBroker implements RoomBroker {
  constructor(private readonly state: DurableObjectState) {}

  send(peerId: string, message: ServerMessage): void {
    const payload = encodeMessage(message);
    for (const ws of this.state.getWebSockets(peerId)) ws.send(payload);
  }

  broadcast(message: ServerMessage): void {
    const payload = encodeMessage(message);
    for (const ws of this.state.getWebSockets()) ws.send(payload);
  }
}

class DurableObjectRoomStorage implements RoomStorage {
  constructor(private readonly state: DurableObjectState) {}

  saveSummary(summary: RoomSummary): void {
    void this.state.storage.put("summary", summary);
  }
}

/**
 * One Durable Object per room code, using WebSocket Hibernation. The engine
 * lives in memory: if the object was evicted while idle, sockets accepted by
 * the previous instance are closed so clients reconnect into a clean room.
 */
export class GameRoom implements DurableObject {
  private readonly broker: DurableObjectBroker;
  private readonly storage: DurableObjectRoomStorage;
  private engine: RoomEngine | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env,
  ) {
    this.broker = new DurableObjectBroker(ctx);
    this.storage = new DurableObjectRoomStorage(ctx);
  }

  private ensureEngine(code: string): RoomEngine {
    if (!this.engine) {
      for (const stale of this.ctx.getWebSockets()) {
        stale.close(1012, "room_restarted");
      }
      this.engine = new RoomEngine({
        code,
        broker: this.broker,
        storage: this.storage,
        nowMs: Date.now(),
      });
    }
    return this.engine;
  }

  private syncTickLoop(): void {
    const active = this.engine?.phase === "playing";
    if (active && this.tickTimer === null) {
      this.tickTimer = setInterval(
        () => {
          if (!this.engine) return;
          // One clock for the whole engine (join, input and ticks).
          this.engine.tick(Date.now());
          if (this.engine.phase !== "playing") this.stopTickLoop();
        },
        Math.max(4, Math.floor(FIXED_DT * 1000)),
      );
    } else if (!active) {
      this.stopTickLoop();
    }
  }

  private stopTickLoop(): void {
    if (this.tickTimer !== null) clearInterval(this.tickTimer);
    this.tickTimer = null;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/init") {
      const code = sanitizeRoomCode(url.searchParams.get("room") ?? "");
      if (!code)
        return jsonResponse(request, this.env, { error: "Bad code" }, 400);
      if (await this.ctx.storage.get<RoomSummary>("summary")) {
        return jsonResponse(request, this.env, { error: "Code taken" }, 409);
      }
      const summary: RoomSummary = {
        code,
        phase: "waiting",
        playerCount: 0,
        updatedAt: Date.now(),
        scores: { left: 0, right: 0 },
      };
      await this.ctx.storage.put("summary", summary);
      // Unclaimed rooms disappear after a day.
      await this.ctx.storage.setAlarm(Date.now() + 24 * 60 * 60 * 1000);
      return jsonResponse(request, this.env, summary, 201);
    }

    const summary = await this.ctx.storage.get<RoomSummary>("summary");
    if (!summary) {
      return jsonResponse(request, this.env, { error: "Room not found" }, 404);
    }

    if (request.method === "GET" && url.pathname.startsWith("/api/rooms/")) {
      return jsonResponse(request, this.env, summary);
    }

    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return jsonResponse(
        request,
        this.env,
        { error: "Expected WebSocket upgrade" },
        426,
      );
    }

    const engine = this.ensureEngine(summary.code);
    if (engine.playerCount >= 2) {
      return jsonResponse(
        request,
        this.env,
        { error: "This room is full." },
        409,
      );
    }

    const name = sanitizePlayerName(url.searchParams.get("name"), "Player");
    const peerId = crypto.randomUUID();
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, [peerId]);
    const attachment: SocketAttachment = { peerId, name };
    server.serializeAttachment(attachment);

    const result = engine.join(peerId, name, Date.now());
    if (!result.ok) {
      server.send(
        encodeMessage({
          type: "error",
          code: result.code,
          message: result.message,
        }),
      );
      server.close(1008, result.code);
    }
    this.syncTickLoop();
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    const attachment: unknown = ws.deserializeAttachment();
    if (!isSocketAttachment(attachment) || !this.engine) {
      ws.close(1012, "room_restarted");
      return;
    }
    if (
      typeof message !== "string" ||
      message.length > MAX_CLIENT_MESSAGE_BYTES
    ) {
      ws.close(1009, "too_big");
      return;
    }
    const parsed = parseClientMessage(message);
    if (!parsed) {
      ws.close(1003, "bad_message");
      return;
    }
    const result = this.engine.handleMessage(
      attachment.peerId,
      parsed,
      Date.now(),
    );
    if (result === "kick") ws.close(1008, "rate_limited");
    this.syncTickLoop();
  }

  webSocketClose(ws: WebSocket): void {
    const attachment: unknown = ws.deserializeAttachment();
    if (!isSocketAttachment(attachment) || !this.engine) return;
    this.engine.leave(attachment.peerId, Date.now());
    this.syncTickLoop();
  }

  async alarm(): Promise<void> {
    if (!this.engine || this.engine.isEmpty) {
      await this.ctx.storage.deleteAll();
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return jsonResponse(request, env, null, 204);
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse(request, env, {
        status: "ok",
        service: "cursor-volley-cf-worker",
        tickRate: TICK_RATE,
      });
    }

    if (
      (url.pathname === "/ws" || url.pathname === "/api/rooms") &&
      !originFor(request, env)
    ) {
      return jsonResponse(request, env, { error: "Origin not allowed" }, 403);
    }

    if (request.method === "POST" && url.pathname === "/api/rooms") {
      for (let attempt = 0; attempt < 4; attempt++) {
        const code = generateRoomCode(6);
        const stub = env.GAME_ROOM.get(env.GAME_ROOM.idFromName(code));
        const res = await stub.fetch(
          new Request(`https://room/init?room=${code}`, { method: "POST" }),
        );
        if (res.status === 201) {
          return jsonResponse(request, env, await res.json(), 201);
        }
      }
      return jsonResponse(
        request,
        env,
        { error: "Could not allocate a room" },
        503,
      );
    }

    if (request.method === "GET" && url.pathname.startsWith("/api/rooms/")) {
      const code = sanitizeRoomCode(url.pathname.slice("/api/rooms/".length));
      if (!code)
        return jsonResponse(request, env, { error: "Invalid room code" }, 400);
      return env.GAME_ROOM.get(env.GAME_ROOM.idFromName(code)).fetch(request);
    }

    if (url.pathname === "/ws") {
      const code = sanitizeRoomCode(url.searchParams.get("room") ?? "");
      if (!code)
        return jsonResponse(request, env, { error: "Invalid room code" }, 400);
      return env.GAME_ROOM.get(env.GAME_ROOM.idFromName(code)).fetch(request);
    }

    return jsonResponse(request, env, { error: "Not found" }, 404);
  },
};
