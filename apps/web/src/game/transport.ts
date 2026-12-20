import { encodeMessage, parseServerMessage } from "@cursor-volley/game";
import type { ClientMessage, ServerMessage } from "@cursor-volley/game";

export interface GameTransport {
  send(message: ClientMessage): void;
  close(): void;
}

export interface ConnectWebSocketOptions {
  readonly wsUrl: string;
  readonly timeoutMs?: number;
  readonly onMessage: (message: ServerMessage) => void;
  readonly onClose?: () => void;
  readonly createWebSocket?: (url: string) => WebSocket;
}

export interface ServerEndpoints {
  readonly httpBase: string;
  readonly wsUrl: string;
}

export function buildServerEndpoints(
  rawHttpOrWsUrl: string,
  roomCode: string,
  playerName: string,
): ServerEndpoints {
  const trimmed = rawHttpOrWsUrl.trim().replace(/\/+$/, "");
  const httpBase = trimmed.startsWith("wss://")
    ? `https://${trimmed.slice("wss://".length)}`
    : trimmed.startsWith("ws://")
      ? `http://${trimmed.slice("ws://".length)}`
      : trimmed;

  const wsBase = httpBase.startsWith("https://")
    ? `wss://${httpBase.slice("https://".length)}`
    : httpBase.startsWith("http://")
      ? `ws://${httpBase.slice("http://".length)}`
      : `ws://${httpBase}`;

  const params = new URLSearchParams({
    room: roomCode,
    name: playerName,
  });

  return { httpBase, wsUrl: `${wsBase}/ws?${params.toString()}` };
}

/**
 * Connect to the multiplayer server via standard WebSocket.
 * Browsers automatically negotiate HTTP/1.1, HTTP/2 (RFC 8441), or HTTP/3
 * (RFC 9220) when supported by both browser and server/edge proxy.
 */
export function connectWebSocket(
  options: ConnectWebSocketOptions,
): Promise<GameTransport> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const createWs = options.createWebSocket ?? ((u) => new WebSocket(u));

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

    const clearTimer = (): void => {
      clearTimeout(timer);
    };

    ws.addEventListener("open", () => {
      if (settled || closed) {
        ws.close();
        return;
      }
      settled = true;
      clearTimer();
      resolve({
        send(message: ClientMessage) {
          if (closed || ws.readyState !== 1) return;
          ws.send(encodeMessage(message));
        },
        close() {
          if (closed) return;
          closed = true;
          clearTimer();
          ws.close();
          options.onClose?.();
        },
      });
    });

    ws.addEventListener("message", (event: MessageEvent) => {
      if (!settled || closed || typeof event.data !== "string") return;
      const parsed = parseServerMessage(event.data);
      if (parsed) options.onMessage(parsed);
    });

    ws.addEventListener("error", () => {
      if (settled) return;
      settled = true;
      clearTimer();
      reject(new Error("WebSocket failed to connect"));
    });

    ws.addEventListener("close", () => {
      if (closed) return;
      closed = true;
      clearTimer();
      if (!settled) {
        settled = true;
        reject(new Error("WebSocket closed before opening"));
        return;
      }
      options.onClose?.();
    });
  });
}
