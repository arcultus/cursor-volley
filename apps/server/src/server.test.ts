import { afterEach, describe, expect, test } from "bun:test";
import {
  encodeMessage,
  parseServerMessage,
  TICK_RATE,
} from "@cursor-volley/game";
import type { ServerMessage } from "@cursor-volley/game";
import { startServer } from "./server.ts";
import type { RunningServer } from "./server.ts";

let active: RunningServer | null = null;

afterEach(async () => {
  if (active) {
    await active.stop();
    active = null;
  }
});

function waitForMessage(
  ws: WebSocket,
  predicate: (msg: ServerMessage) => boolean,
  timeoutMs = 2000,
): Promise<ServerMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener("message", onMessage);
      reject(new Error("Timed out waiting for WebSocket message"));
    }, timeoutMs);

    const onMessage = (event: MessageEvent): void => {
      if (typeof event.data !== "string") return;
      const msg = parseServerMessage(event.data);
      if (!msg) return;
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.removeEventListener("message", onMessage);
        resolve(msg);
      }
    };

    ws.addEventListener("message", onMessage);
  });
}

describe("server", () => {
  test("health and room creation API work", async () => {
    active = startServer({
      host: "127.0.0.1",
      port: 0,
      corsOrigin: "*",
      maxRooms: 10,
    });
    const base = `http://127.0.0.1:${active.server.port}`;

    const health = await fetch(`${base}/health`);
    expect(health.status).toBe(200);
    const body = (await health.json()) as { status: string; tickRate: number };
    expect(body.status).toBe("ok");
    expect(body.tickRate).toBe(TICK_RATE);

    const createRes = await fetch(`${base}/api/rooms`, { method: "POST" });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      code: string;
      phase: string;
      playerCount: number;
    };
    expect(created.code).toMatch(/^[A-Z0-9]{6}$/);
    expect(created.phase).toBe("waiting");

    const lookup = await fetch(`${base}/api/rooms/${created.code}`);
    expect(lookup.status).toBe(200);

    const missing = await fetch(`${base}/missing`);
    expect(missing.status).toBe(404);
  });

  test("two WebSocket clients can join a room and receive live snapshots", async () => {
    active = startServer({
      host: "127.0.0.1",
      port: 0,
      corsOrigin: "*",
      maxRooms: 10,
    });
    const base = `http://127.0.0.1:${active.server.port}`;
    const wsBase = `ws://127.0.0.1:${active.server.port}`;

    const createRes = await fetch(`${base}/api/rooms`, { method: "POST" });
    const created = (await createRes.json()) as { code: string };

    const ws1 = new WebSocket(`${wsBase}/ws?room=${created.code}&name=Alice`);
    const w1Promise = waitForMessage(ws1, (m) => m.type === "welcome");
    const w1 = await w1Promise;
    expect(w1.type).toBe("welcome");
    if (w1.type === "welcome") {
      expect(w1.seat).toBe("left");
    }

    const ws2 = new WebSocket(`${wsBase}/ws?room=${created.code}&name=Bob`);
    const snapPromise = waitForMessage(ws1, (m) => m.type === "snapshot");
    const w2 = await waitForMessage(ws2, (m) => m.type === "welcome");
    expect(w2.type).toBe("welcome");
    if (w2.type === "welcome") {
      expect(w2.seat).toBe("right");
      expect(w2.phase).toBe("playing");
    }

    ws1.send(encodeMessage({ type: "input", seq: 1, x: 260, y: 460 }));
    const snap = await snapPromise;
    expect(snap.type).toBe("snapshot");

    const pongPromise = waitForMessage(ws1, (m) => m.type === "pong");
    ws1.send(encodeMessage({ type: "ping", t: 123 }));
    const pong = await pongPromise;
    expect(pong.type).toBe("pong");

    ws1.close();
    ws2.close();
  });
});
