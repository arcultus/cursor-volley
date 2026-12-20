import {
  encodeMessage,
  FIXED_DT,
  parseClientMessage,
  sanitizePlayerName,
  sanitizeRoomCode,
  TICK_RATE,
} from "@cursor-volley/game";
import type { SocketData } from "./broker.ts";
import type { ServerConfig } from "./config.ts";
import { RoomManager } from "./rooms.ts";

export const SERVER_VERSION = "0.2.0";

export interface RunningServer {
  readonly server: Bun.Server<SocketData>;
  readonly rooms: RoomManager;
  stop(): Promise<void>;
}

function withCors(response: Response, corsOrigin: string): Response {
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", corsOrigin);
  headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
  headers.set("access-control-allow-headers", "content-type");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(
  data: unknown,
  corsOrigin: string,
  status = 200,
): Response {
  return withCors(Response.json(data, { status }), corsOrigin);
}

export function startServer(config: ServerConfig): RunningServer {
  const rooms = new RoomManager(config.maxRooms);

  const server = Bun.serve<SocketData>({
    hostname: config.host,
    port: config.port,
    fetch(request, bunServer) {
      const url = new URL(request.url);

      if (request.method === "OPTIONS") {
        return withCors(new Response(null, { status: 204 }), config.corsOrigin);
      }

      if (request.method === "GET" && url.pathname === "/health") {
        return jsonResponse(
          {
            status: "ok",
            service: "cursor-volley-server",
            version: SERVER_VERSION,
            tickRate: TICK_RATE,
            rooms: rooms.count,
          },
          config.corsOrigin,
        );
      }

      if (request.method === "GET" && url.pathname === "/") {
        return jsonResponse(
          {
            service: "cursor-volley-server",
            version: SERVER_VERSION,
            health: "/health",
            createRoom: "POST /api/rooms",
            websocket: "/ws?room=CODE&name=NAME",
          },
          config.corsOrigin,
        );
      }

      if (request.method === "POST" && url.pathname === "/api/rooms") {
        const created = rooms.createRoom(Date.now());
        if (!created) {
          return jsonResponse(
            { error: "Server room capacity reached" },
            config.corsOrigin,
            503,
          );
        }
        return jsonResponse(
          created.engine.getSummary(),
          config.corsOrigin,
          201,
        );
      }

      if (request.method === "GET" && url.pathname.startsWith("/api/rooms/")) {
        const rawCode = url.pathname.slice("/api/rooms/".length);
        const code = sanitizeRoomCode(rawCode);
        if (!code) {
          return jsonResponse(
            { error: "Invalid room code" },
            config.corsOrigin,
            400,
          );
        }
        const summary = rooms.getSummary(code);
        if (!summary) {
          return jsonResponse(
            { error: "Room not found" },
            config.corsOrigin,
            404,
          );
        }
        return jsonResponse(summary, config.corsOrigin);
      }

      if (url.pathname === "/ws") {
        const rawCode = url.searchParams.get("room") ?? "";
        const roomCode = sanitizeRoomCode(rawCode);
        if (!roomCode) {
          return jsonResponse(
            { error: "Missing or invalid room query parameter" },
            config.corsOrigin,
            400,
          );
        }
        const name = sanitizePlayerName(url.searchParams.get("name"), "Player");
        const peerId = crypto.randomUUID();
        // Bun.serve() upgrade() is HTTP/1.1-only; RFC 9220 WebSockets over HTTP/3
        // must be terminated at a reverse proxy (e.g. Cloudflare / Caddy) in front
        // of this server, so never set `http1: false`.
        const upgraded = bunServer.upgrade(request, {
          data: { roomCode, peerId, name },
        });
        if (upgraded) return undefined;
        return jsonResponse(
          { error: "WebSocket upgrade failed (HTTP/1.1 upgrade required)" },
          config.corsOrigin,
          426,
        );
      }

      return jsonResponse({ error: "Not found" }, config.corsOrigin, 404);
    },
    websocket: {
      open(ws) {
        const { roomCode, peerId, name } = ws.data;
        const managed = rooms.getOrCreateRoom(roomCode, Date.now());
        if (!managed) {
          ws.send(
            encodeMessage({
              type: "error",
              code: "server_full",
              message: "Server room capacity reached.",
            }),
          );
          ws.close(1013, "server_full");
          return;
        }

        managed.broker.register(peerId, ws);
        const result = managed.engine.join(peerId, name, Date.now());
        if (!result.ok) {
          managed.broker.send(peerId, {
            type: "error",
            code: result.code,
            message: result.message,
          });
          managed.broker.unregister(peerId);
          ws.close(1008, result.code);
        }
      },
      message(ws, raw) {
        const managed = rooms.getRoom(ws.data.roomCode);
        if (!managed) return;
        const text =
          typeof raw === "string" ? raw : new TextDecoder().decode(raw);
        const parsed = parseClientMessage(text);
        if (!parsed) {
          managed.broker.send(ws.data.peerId, {
            type: "error",
            code: "bad_message",
            message: "Invalid message payload.",
          });
          return;
        }
        managed.engine.handleMessage(ws.data.peerId, parsed, Date.now());
      },
      close(ws) {
        const managed = rooms.getRoom(ws.data.roomCode);
        if (!managed) return;
        managed.engine.leave(ws.data.peerId, Date.now());
        managed.broker.unregister(ws.data.peerId);
      },
    },
  });

  const tickIntervalMs = Math.max(4, Math.round(FIXED_DT * 1000));
  const timer = setInterval(() => {
    rooms.tickAll(Date.now());
  }, tickIntervalMs);

  return {
    server,
    rooms,
    async stop() {
      clearInterval(timer);
      await server.stop();
    },
  };
}
