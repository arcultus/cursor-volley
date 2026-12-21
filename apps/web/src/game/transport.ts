import {
  encodeMessage,
  parseServerMessage,
  sanitizeRoomCode,
} from "@cursor-volley/game";
import type {
  ClientMessage,
  RoomPhase,
  ServerMessage,
} from "@cursor-volley/game";

export interface GameTransport {
  send(message: ClientMessage): void;
  /** Close from our side. Does not call `onClose`. */
  close(): void;
}

export interface CloseInfo {
  readonly code: number;
  readonly reason: string;
}

export interface ConnectWebSocketOptions {
  readonly wsUrl: string;
  readonly timeoutMs?: number;
  /** `arrivalMs` is `performance.now()` when the frame arrived. */
  readonly onMessage: (message: ServerMessage, arrivalMs: number) => void;
  /** The server or network closed the socket after it opened. */
  readonly onClose?: (info: CloseInfo) => void;
  readonly createWebSocket?: (url: string) => WebSocket;
  readonly now?: () => number;
}

export interface ServerEndpoints {
  readonly httpBase: string;
  readonly wsUrl: string;
}

/** Normalize a configured server address into its HTTP and WebSocket bases. */
export function normalizeServerUrl(raw: string): {
  httpBase: string;
  wsBase: string;
} {
  let trimmed = raw.trim().replace(/\/+$/, "");
  if (!/^[a-z]+:\/\//i.test(trimmed)) trimmed = `http://${trimmed}`;
  const httpBase = trimmed
    .replace(/^wss:\/\//i, "https://")
    .replace(/^ws:\/\//i, "http://");
  const wsBase = httpBase
    .replace(/^https:\/\//i, "wss://")
    .replace(/^http:\/\//i, "ws://");
  return { httpBase, wsBase };
}

export function buildServerEndpoints(
  rawHttpOrWsUrl: string,
  roomCode: string,
  playerName: string,
): ServerEndpoints {
  const { httpBase, wsBase } = normalizeServerUrl(rawHttpOrWsUrl);
  const params = new URLSearchParams({ room: roomCode, name: playerName });
  return { httpBase, wsUrl: `${wsBase}/ws?${params.toString()}` };
}

export interface RoomInfo {
  readonly code: string;
  readonly phase: RoomPhase;
  readonly playerCount: number;
  readonly isPublic?: boolean;
}

export interface LobbyStats {
  readonly onlinePlayers: number;
  readonly waitingPublicRooms: number;
  readonly activeRooms: number;
}

function parseRoomInfo(data: unknown): RoomInfo | null {
  if (typeof data !== "object" || data === null) return null;
  const code =
    "code" in data && typeof data.code === "string"
      ? sanitizeRoomCode(data.code)
      : null;
  const phase = "phase" in data ? data.phase : null;
  const count = "playerCount" in data ? data.playerCount : null;
  if (!code) return null;
  if (phase !== "waiting" && phase !== "playing" && phase !== "gameover")
    return null;
  if (
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count < 0 ||
    count > 2
  )
    return null;
  if ("public" in data && data.public === true) {
    return { code, phase, playerCount: count, isPublic: true };
  }
  return { code, phase, playerCount: count };
}

export class RoomRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** POST /api/rooms: ask the server for a fresh room. */
export async function createRoom(
  serverUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<RoomInfo> {
  const { httpBase } = normalizeServerUrl(serverUrl);
  const res = await fetcher(`${httpBase}/api/rooms`, { method: "POST" });
  if (res.status === 429)
    throw new RoomRequestError(
      "Too many new rooms. Try again in a minute.",
      429,
    );
  if (!res.ok)
    throw new RoomRequestError("The server could not open a room.", res.status);
  const info = parseRoomInfo(await res.json());
  if (!info)
    throw new RoomRequestError(
      "The server sent a room we could not read.",
      502,
    );
  return info;
}

/** POST /api/matchmake: join an open public room or open one to wait in. */
export async function matchmakeRoom(
  serverUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<RoomInfo> {
  const { httpBase } = normalizeServerUrl(serverUrl);
  const res = await fetcher(`${httpBase}/api/matchmake`, { method: "POST" });
  if (res.status === 429)
    throw new RoomRequestError(
      "Too many matchmaking requests. Try again in a moment.",
      429,
    );
  if (!res.ok)
    throw new RoomRequestError(
      "Could not start Quick Match right now.",
      res.status,
    );
  const info = parseRoomInfo(await res.json());
  if (!info)
    throw new RoomRequestError(
      "The server sent a room we could not read.",
      502,
    );
  return info;
}

/** GET /api/lobby: subtle live counts for the title screen. */
export async function fetchLobbyStats(
  serverUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<LobbyStats | null> {
  try {
    const { httpBase } = normalizeServerUrl(serverUrl);
    const res = await fetcher(`${httpBase}/api/lobby`);
    if (!res.ok) return null;
    const data: unknown = await res.json();
    if (typeof data !== "object" || data === null) return null;
    const rec = data as Record<string, unknown>;
    const onlinePlayers =
      typeof rec["onlinePlayers"] === "number" ? rec["onlinePlayers"] : 0;
    const waitingPublicRooms =
      typeof rec["waitingPublicRooms"] === "number"
        ? rec["waitingPublicRooms"]
        : 0;
    const activeRooms =
      typeof rec["activeRooms"] === "number" ? rec["activeRooms"] : 0;
    return { onlinePlayers, waitingPublicRooms, activeRooms };
  } catch {
    return null;
  }
}

/** GET /api/rooms/:code, so a bad code fails with a real reason. */
export async function lookupRoom(
  serverUrl: string,
  code: string,
  fetcher: typeof fetch = fetch,
): Promise<RoomInfo> {
  const { httpBase } = normalizeServerUrl(serverUrl);
  const res = await fetcher(
    `${httpBase}/api/rooms/${encodeURIComponent(code)}`,
  );
  if (res.status === 404)
    throw new RoomRequestError(`There is no room called ${code}.`, 404);
  if (!res.ok)
    throw new RoomRequestError("The server did not answer.", res.status);
  const info = parseRoomInfo(await res.json());
  if (!info)
    throw new RoomRequestError(
      "The server sent a room we could not read.",
      502,
    );
  if (info.playerCount >= 2)
    throw new RoomRequestError(`Room ${code} already has two players.`, 409);
  return info;
}

/**
 * Connect to the multiplayer server via standard WebSocket.
 * Browsers negotiate HTTP/1.1, HTTP/2 (RFC 8441) or HTTP/3 (RFC 9220)
 * themselves when the server or edge supports it.
 */
export function connectWebSocket(
  options: ConnectWebSocketOptions,
): Promise<GameTransport> {
  const timeoutMs = options.timeoutMs ?? 6000;
  const createWs = options.createWebSocket ?? ((u) => new WebSocket(u));
  const now = options.now ?? (() => performance.now());

  return new Promise((resolve, reject) => {
    let settled = false;
    let closed = false;
    const ws = createWs(options.wsUrl);

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      closed = true;
      ws.close();
      reject(new Error("WebSocket connection timed out"));
    }, timeoutMs);

    ws.addEventListener("open", () => {
      if (settled || closed) {
        ws.close();
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({
        send(message: ClientMessage) {
          if (closed || ws.readyState !== 1) return;
          ws.send(encodeMessage(message));
        },
        close() {
          if (closed) return;
          closed = true;
          ws.close(1000, "bye");
        },
      });
    });

    ws.addEventListener("message", (event: MessageEvent) => {
      if (!settled || closed || typeof event.data !== "string") return;
      const parsed = parseServerMessage(event.data);
      if (parsed) options.onMessage(parsed, now());
    });

    ws.addEventListener("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("WebSocket failed to connect"));
    });

    ws.addEventListener("close", (event: Event) => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(new Error("WebSocket closed before opening"));
        return;
      }
      const info =
        "code" in event && "reason" in event
          ? { code: Number(event.code), reason: String(event.reason) }
          : { code: 1006, reason: "" };
      options.onClose?.(info);
    });
  });
}

/** Human explanation for a close code from our servers. */
export function describeClose(info: CloseInfo): string {
  switch (info.code) {
    case 1003:
      return "The server rejected a message from this tab.";
    case 1008:
      return "Disconnected for sending too much input.";
    case 1012:
      return "The room restarted. Rejoin with the same code.";
    case 1013:
      return "Your connection fell behind the game.";
    default:
      return "Lost the connection to the room.";
  }
}
