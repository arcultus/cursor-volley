import { describe, expect, test } from "bun:test";
import { encodeMessage } from "@cursor-volley/game";
import { buildServerEndpoints, connectWebSocket } from "./transport.ts";

class FakeWebSocket {
  readyState = 0;
  private listeners = new Map<string, Array<(event: Event) => void>>();
  sent: string[] = [];
  closed = false;

  addEventListener(type: string, cb: (event: Event) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.emit("close", new Event("close"));
  }

  openNow(): void {
    this.readyState = 1;
    this.emit("open", new Event("open"));
  }

  failNow(): void {
    this.emit("error", new Event("error"));
    this.close();
  }

  private emit(type: string, event: Event): void {
    for (const cb of this.listeners.get(type) ?? []) {
      cb(event);
    }
  }
}

describe("transport", () => {
  test("builds normalized HTTP and WS URLs", () => {
    const endpoints = buildServerEndpoints(
      "https://volley.example.com/",
      "AB12CD",
      "Alice",
    );
    expect(endpoints.httpBase).toBe("https://volley.example.com");
    expect(endpoints.wsUrl).toBe(
      "wss://volley.example.com/ws?room=AB12CD&name=Alice",
    );
  });

  test("connects, sends messages, and closes cleanly", async () => {
    const fakeWs = new FakeWebSocket();
    let closedCount = 0;

    const transport = await connectWebSocket({
      wsUrl: "wss://example.com/ws",
      onMessage: () => {},
      onClose: () => {
        closedCount += 1;
      },
      createWebSocket: () => {
        setTimeout(() => fakeWs.openNow(), 5);
        // UNSAFE-CAST(test): minimal WebSocket stub for connection test.
        return fakeWs as unknown as WebSocket;
      },
    });

    transport.send({ type: "ping", t: 7 });
    expect(fakeWs.sent).toEqual([encodeMessage({ type: "ping", t: 7 })]);

    transport.close();
    expect(fakeWs.closed).toBe(true);
    expect(closedCount).toBe(1);
  });

  test("rejects when WebSocket fails before opening", async () => {
    const fakeWs = new FakeWebSocket();
    const promise = connectWebSocket({
      wsUrl: "wss://example.com/ws",
      onMessage: () => {},
      createWebSocket: () => {
        setTimeout(() => fakeWs.failNow(), 5);
        // UNSAFE-CAST(test): minimal WebSocket stub for failure test.
        return fakeWs as unknown as WebSocket;
      },
    });

    await expect(promise).rejects.toThrow("WebSocket failed to connect");
  });
});
