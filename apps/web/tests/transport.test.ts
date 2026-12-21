import { describe, expect, test } from "bun:test";
import { encodeMessage } from "@cursor-volley/game";
import {
  buildServerEndpoints,
  connectWebSocket,
  createRoom,
  describeClose,
  lookupRoom,
  normalizeServerUrl,
} from "../src/game/transport.ts";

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
    this.emit(
      "close",
      Object.assign(new Event("close"), { code: 1000, reason: "" }),
    );
  }

  serverClose(code: number): void {
    this.readyState = 3;
    this.emit("close", Object.assign(new Event("close"), { code, reason: "" }));
  }

  deliver(data: string): void {
    this.emit("message", new MessageEvent("message", { data }));
  }

  openNow(): void {
    this.readyState = 1;
    this.emit("open", new Event("open"));
  }

  failNow(): void {
    this.emit("error", new Event("error"));
    this.close();
  }

  emit(type: string, event: Event): void {
    for (const cb of this.listeners.get(type) ?? []) {
      cb(event);
    }
  }
}

function fakeFetch(status: number, body: unknown): typeof fetch {
  const calls: string[] = [];
  const fn = (input: string | URL | Request): Promise<Response> => {
    calls.push(input instanceof Request ? input.url : input.toString());
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  // UNSAFE-CAST(test): fetch has static members (preconnect) a stub does not need.
  return Object.assign(fn, { calls }) as unknown as typeof fetch;
}

function stub(ws: FakeWebSocket): WebSocket {
  // UNSAFE-CAST(test): minimal WebSocket stub.
  return ws as unknown as WebSocket;
}

describe("server URLs", () => {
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

  test("accepts ws://, wss:// and bare hosts", () => {
    expect(normalizeServerUrl("wss://a.example")).toEqual({
      httpBase: "https://a.example",
      wsBase: "wss://a.example",
    });
    expect(normalizeServerUrl("ws://localhost:3001//")).toEqual({
      httpBase: "http://localhost:3001",
      wsBase: "ws://localhost:3001",
    });
    expect(normalizeServerUrl(" localhost:3001 ").wsBase).toBe(
      "ws://localhost:3001",
    );
  });

  test("names are URL-encoded, never spliced raw", () => {
    const { wsUrl } = buildServerEndpoints("http://h", "ROOM1", "a&b=c #d");
    expect(new URL(wsUrl).searchParams.get("name")).toBe("a&b=c #d");
    expect(new URL(wsUrl).searchParams.get("room")).toBe("ROOM1");
  });
});

describe("room requests", () => {
  test("createRoom posts and validates the answer", async () => {
    const ok = fakeFetch(201, {
      code: "ABCD12",
      phase: "waiting",
      playerCount: 0,
    });
    expect(await createRoom("http://h", ok)).toEqual({
      code: "ABCD12",
      phase: "waiting",
      playerCount: 0,
    });
    await expect(createRoom("http://h", fakeFetch(429, {}))).rejects.toThrow(
      "Too many new rooms",
    );
    await expect(
      createRoom(
        "http://h",
        fakeFetch(201, { code: "<script>", phase: "waiting", playerCount: 0 }),
      ),
    ).rejects.toThrow("could not read");
  });

  test("lookupRoom explains missing and full rooms", async () => {
    await expect(
      lookupRoom("http://h", "NOPE12", fakeFetch(404, {})),
    ).rejects.toThrow("no room called NOPE12");
    await expect(
      lookupRoom(
        "http://h",
        "FULL12",
        fakeFetch(200, { code: "FULL12", phase: "playing", playerCount: 2 }),
      ),
    ).rejects.toThrow("already has two players");
    const open = await lookupRoom(
      "http://h",
      "OPEN12",
      fakeFetch(200, { code: "OPEN12", phase: "waiting", playerCount: 1 }),
    );
    expect(open.playerCount).toBe(1);
  });
});

describe("websocket transport", () => {
  test("connects, sends, and a local close stays silent", async () => {
    const fakeWs = new FakeWebSocket();
    let remoteCloses = 0;
    const transport = await connectWebSocket({
      wsUrl: "wss://example.com/ws",
      onMessage: () => {},
      onClose: () => {
        remoteCloses += 1;
      },
      createWebSocket: () => {
        setTimeout(() => fakeWs.openNow(), 5);
        return stub(fakeWs);
      },
    });

    transport.send({ type: "ping", t: 7 });
    expect(fakeWs.sent).toEqual([encodeMessage({ type: "ping", t: 7 })]);
    transport.close();
    expect(fakeWs.closed).toBe(true);
    expect(remoteCloses).toBe(0);
    transport.send({ type: "ping", t: 8 });
    expect(fakeWs.sent.length).toBe(1);
  });

  test("delivers only valid server messages, stamped with arrival time", async () => {
    const fakeWs = new FakeWebSocket();
    const got: Array<[string, number]> = [];
    await connectWebSocket({
      wsUrl: "wss://example.com/ws",
      now: () => 42,
      onMessage: (msg, at) => got.push([msg.type, at]),
      createWebSocket: () => {
        setTimeout(() => fakeWs.openNow(), 1);
        return stub(fakeWs);
      },
    });
    fakeWs.deliver(JSON.stringify({ type: "pong", t: 1, serverTime: 2 }));
    fakeWs.deliver("{not json");
    fakeWs.deliver(JSON.stringify({ type: "welcome", roomCode: 5 }));
    expect(got).toEqual([["pong", 42]]);
  });

  test("reports server closes with their code", async () => {
    const fakeWs = new FakeWebSocket();
    const codes: number[] = [];
    await connectWebSocket({
      wsUrl: "wss://example.com/ws",
      onMessage: () => {},
      onClose: (info) => codes.push(info.code),
      createWebSocket: () => {
        setTimeout(() => fakeWs.openNow(), 1);
        return stub(fakeWs);
      },
    });
    fakeWs.serverClose(1008);
    expect(codes).toEqual([1008]);
    expect(describeClose({ code: 1008, reason: "" })).toContain(
      "too much input",
    );
  });

  test("rejects when WebSocket fails before opening", async () => {
    const fakeWs = new FakeWebSocket();
    const promise = connectWebSocket({
      wsUrl: "wss://example.com/ws",
      onMessage: () => {},
      createWebSocket: () => {
        setTimeout(() => fakeWs.failNow(), 5);
        return stub(fakeWs);
      },
    });
    await expect(promise).rejects.toThrow("WebSocket failed to connect");
  });

  test("times out a socket that never opens", async () => {
    const fakeWs = new FakeWebSocket();
    const promise = connectWebSocket({
      wsUrl: "wss://example.com/ws",
      timeoutMs: 10,
      onMessage: () => {},
      createWebSocket: () => stub(fakeWs),
    });
    await expect(promise).rejects.toThrow("timed out");
    expect(fakeWs.closed).toBe(true);
  });
});
