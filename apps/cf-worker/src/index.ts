import {
  encodeMessage,
  FIXED_DT,
  generateRoomCode,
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
}

interface SocketAttachment {
  readonly peerId: string;
  readonly name: string;
}

function isSocketAttachment(value: unknown): value is SocketAttachment {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>)["peerId"] === "string" &&
    typeof (value as Record<string, unknown>)["name"] === "string"
  );
}

function corsHeaders(): Headers {
  const headers = new Headers();
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
  headers.set("access-control-allow-headers", "content-type");
  return headers;
}

function jsonResponse(data: unknown, status = 200): Response {
  const headers = corsHeaders();
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(data), { status, headers });
}

class DurableObjectBroker implements RoomBroker {
  private readonly state: DurableObjectState;

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  send(peerId: string, message: ServerMessage): void {
    const payload = encodeMessage(message);
    for (const ws of this.state.getWebSockets(peerId)) {
      ws.send(payload);
    }
  }

  broadcast(message: ServerMessage): void {
    const payload = encodeMessage(message);
    for (const ws of this.state.getWebSockets()) {
      ws.send(payload);
    }
  }
}

class DurableObjectRoomStorage implements RoomStorage {
  private readonly state: DurableObjectState;

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  saveSummary(summary: RoomSummary): void {
    void this.state.storage.put("summary", summary);
  }
}

/**
 * Cloudflare Workers Durable Object adapter for @cursor-volley/game.
 * Uses Durable Object WebSocket Hibernation and ctx.storage.
 */
export class GameRoom implements DurableObject {
  private readonly ctx: DurableObjectState;
  private readonly broker: DurableObjectBroker;
  private readonly storage: DurableObjectRoomStorage;
  private engine: RoomEngine | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(ctx: DurableObjectState, _env: Env) {
    this.ctx = ctx;
    this.broker = new DurableObjectBroker(ctx);
    this.storage = new DurableObjectRoomStorage(ctx);
  }

  private ensureEngine(code: string): RoomEngine {
    if (!this.engine) {
      this.engine = new RoomEngine({
        code,
        broker: this.broker,
        storage: this.storage,
        snapshotEveryTicks: 2,
      });
    }
    return this.engine;
  }

  private syncTickLoop(): void {
    const active = this.engine?.phase === "playing";
    if (active && this.tickTimer === null) {
      const intervalMs = Math.max(4, Math.round(FIXED_DT * 1000));
      this.tickTimer = setInterval(() => {
        if (!this.engine) return;
        this.engine.tick(Date.now());
        if (this.engine.phase !== "playing" && this.tickTimer !== null) {
          clearInterval(this.tickTimer);
          this.tickTimer = null;
        }
      }, intervalMs);
    } else if (!active && this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname.startsWith("/api/rooms/")) {
      const summary = await this.ctx.storage.get<RoomSummary>("summary");
      if (!summary) {
        return jsonResponse({ error: "Room not found" }, 404);
      }
      return jsonResponse(summary);
    }

    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return jsonResponse({ error: "Expected WebSocket upgrade" }, 426);
    }

    const roomCode = sanitizeRoomCode(url.searchParams.get("room") ?? "");
    if (!roomCode) {
      return jsonResponse({ error: "Invalid room code" }, 400);
    }

    const name = sanitizePlayerName(url.searchParams.get("name"), "Player");
    const peerId = crypto.randomUUID();
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.ctx.acceptWebSocket(server, [peerId]);
    const attachment: SocketAttachment = { peerId, name };
    server.serializeAttachment(attachment);

    const engine = this.ensureEngine(roomCode);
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
      return new Response(null, { status: 101, webSocket: client });
    }

    this.syncTickLoop();
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    const attachment = ws.deserializeAttachment() as unknown;
    if (!isSocketAttachment(attachment) || !this.engine) return;
    const text =
      typeof message === "string" ? message : new TextDecoder().decode(message);
    const parsed = parseClientMessage(text);
    if (!parsed) {
      this.broker.send(attachment.peerId, {
        type: "error",
        code: "bad_message",
        message: "Invalid message payload.",
      });
      return;
    }
    this.engine.handleMessage(attachment.peerId, parsed, Date.now());
    this.syncTickLoop();
  }

  webSocketClose(ws: WebSocket): void {
    const attachment = ws.deserializeAttachment() as unknown;
    if (!isSocketAttachment(attachment) || !this.engine) return;
    this.engine.leave(attachment.peerId, Date.now());
    this.syncTickLoop();
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> | Response {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse({
        status: "ok",
        service: "cursor-volley-cf-worker",
        tickRate: TICK_RATE,
      });
    }

    if (request.method === "POST" && url.pathname === "/api/rooms") {
      const code = generateRoomCode(6);
      const summary: RoomSummary = {
        code,
        phase: "waiting",
        playerCount: 0,
        updatedAt: Date.now(),
        scores: { left: 0, right: 0 },
      };
      return jsonResponse(summary, 201);
    }

    if (request.method === "GET" && url.pathname.startsWith("/api/rooms/")) {
      const code = sanitizeRoomCode(url.pathname.slice("/api/rooms/".length));
      if (!code) return jsonResponse({ error: "Invalid room code" }, 400);
      const id = env.GAME_ROOM.idFromName(code);
      return env.GAME_ROOM.get(id).fetch(request);
    }

    if (url.pathname === "/ws") {
      const code = sanitizeRoomCode(url.searchParams.get("room") ?? "");
      if (!code) {
        return jsonResponse(
          { error: "Missing or invalid room query parameter" },
          400,
        );
      }
      const id = env.GAME_ROOM.idFromName(code);
      return env.GAME_ROOM.get(id).fetch(request);
    }

    return jsonResponse({ error: "Not found" }, 404);
  },
};
