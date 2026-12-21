/**
 * Integration tests against a real Bun.serve() instance over real sockets.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  createEmptyStats,
  decodeSim,
  encodeMessage,
  parseServerMessage,
  START_COUNTDOWN_S,
  TICK_RATE,
} from "@cursor-volley/game";
import type { ServerMessage } from "@cursor-volley/game";
import type { ServerConfig } from "../src/config.ts";
import { loadConfig } from "../src/config.ts";
import { startServer } from "../src/server.ts";
import type { RunningServer } from "../src/server.ts";

let active: RunningServer | null = null;
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.close();
  if (active) {
    await active.stop();
    active = null;
  }
});

function boot(overrides: Partial<ServerConfig> = {}) {
  active = startServer({
    host: "127.0.0.1",
    port: 0,
    allowedOrigins: [],
    maxRooms: 10,
    roomCreatesPerMinute: 50,
    clientIpHeader: "",
    sqlitePath: "",
    publicBaseUrl: "http://127.0.0.1:3001",
    cookieSecure: false,
    oauth: { discord: null, google: null, github: null },
    ...overrides,
  });
  const port = active.server.port;
  return { http: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}` };
}

/** Collects every parsed message so tests can await past or future ones. */
function connect(url: string, headers?: Record<string, string>) {
  const ws = new WebSocket(url, headers ? { headers } : undefined);
  sockets.push(ws);
  const inbox: ServerMessage[] = [];
  const waiters: Array<() => void> = [];
  let closeCode: number | null = null;
  ws.addEventListener("message", (event: MessageEvent) => {
    if (typeof event.data !== "string") return;
    const msg = parseServerMessage(event.data);
    if (msg) inbox.push(msg);
    for (const w of waiters.splice(0)) w();
  });
  ws.addEventListener("close", (event: CloseEvent) => {
    closeCode = event.code;
    for (const w of waiters.splice(0)) w();
  });
  const opened = new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("socket error")));
  });
  async function next(
    predicate: (m: ServerMessage) => boolean,
    timeoutMs = 3000,
  ): Promise<ServerMessage> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = inbox.find(predicate);
      if (found) return found;
      if (Date.now() > deadline)
        throw new Error("timed out waiting for message");
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }
  async function closed(timeoutMs = 3000): Promise<number> {
    const deadline = Date.now() + timeoutMs;
    while (closeCode === null) {
      if (Date.now() > deadline) throw new Error("socket did not close");
      await new Promise((r) => setTimeout(r, 20));
    }
    return closeCode;
  }
  return { ws, inbox, opened, next, closed };
}

async function createRoom(http: string, origin?: string): Promise<string> {
  const res = await fetch(`${http}/api/rooms`, {
    method: "POST",
    headers: origin ? { origin } : {},
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { code: string };
  return body.code;
}

describe("config", () => {
  test("parses origins and rejects bad numbers", () => {
    const cfg = loadConfig({
      ALLOWED_ORIGINS: "https://a.example/, https://b.example ,*",
    });
    expect(cfg.allowedOrigins).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
    expect(cfg.port).toBe(3001);
    expect(() => loadConfig({ PORT: "99999" })).toThrow();
  });
});

describe("server", () => {
  test("health, room creation, lookup and 404s", async () => {
    const { http } = boot();
    const health = await fetch(`${http}/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get("x-content-type-options")).toBe("nosniff");
    const body = (await health.json()) as { status: string; tickRate: number };
    expect(body).toMatchObject({ status: "ok", tickRate: TICK_RATE });

    const code = await createRoom(http);
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
    expect((await fetch(`${http}/api/rooms/${code}`)).status).toBe(200);
    expect((await fetch(`${http}/api/rooms/NOPE99`)).status).toBe(404);
    expect((await fetch(`${http}/api/rooms/bad!`)).status).toBe(400);
    expect((await fetch(`${http}/missing`)).status).toBe(404);
  });

  test("refuses WebSockets to rooms that were never created", async () => {
    const { ws } = boot();
    const res = await fetch(`${ws.replace("ws", "http")}/ws?room=ZZZZZZ`, {
      headers: { upgrade: "websocket" },
    });
    expect(res.status).toBe(404);
  });

  test("enforces the origin allowlist for API and WebSockets", async () => {
    const { http } = boot({ allowedOrigins: ["https://volley.example"] });
    const evil = await fetch(`${http}/api/rooms`, {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect(evil.status).toBe(403);

    const code = await createRoom(http, "https://volley.example");
    const wsEvil = await fetch(`${http}/ws?room=${code}`, {
      headers: { origin: "https://evil.example", upgrade: "websocket" },
    });
    expect(wsEvil.status).toBe(403);

    const ok = await fetch(`${http}/health`, {
      headers: { origin: "https://volley.example" },
    });
    expect(ok.headers.get("access-control-allow-origin")).toBe(
      "https://volley.example",
    );
  });

  test("rate limits room creation per IP", async () => {
    const { http } = boot({ roomCreatesPerMinute: 3 });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      statuses.push(
        (await fetch(`${http}/api/rooms`, { method: "POST" })).status,
      );
    }
    expect(statuses).toEqual([201, 201, 201, 429, 429]);
  });

  test("behind a proxy, the limit follows the forwarded client IP", async () => {
    const { http } = boot({
      roomCreatesPerMinute: 1,
      clientIpHeader: "cf-connecting-ip",
    });
    const create = async (ip: string) =>
      (
        await fetch(`${http}/api/rooms`, {
          method: "POST",
          headers: { "CF-Connecting-IP": ip },
        })
      ).status;
    expect(await create("203.0.113.1")).toBe(201);
    expect(await create("203.0.113.1")).toBe(429);
    expect(await create("203.0.113.2")).toBe(201);
  });

  test("two players join, play a live serve, and see the same hit", async () => {
    const { http, ws } = boot();
    const code = await createRoom(http);

    const alice = connect(`${ws}/ws?room=${code}&name=Alice`);
    await alice.opened;
    const welcome = await alice.next((m) => m.type === "welcome");
    expect(welcome).toMatchObject({ seat: "left", phase: "waiting" });

    const bob = connect(
      `${ws}/ws?room=${code}&name=${encodeURIComponent("B\u202Eob")}`,
    );
    await bob.opened;
    await bob.next((m) => m.type === "welcome" && m.seat === "right");
    const room = await alice.next(
      (m) => m.type === "room" && m.phase === "playing",
    );
    // Names are sanitized server-side before anyone sees them.
    expect(room.type === "room" && room.players.map((p) => p.name)).toEqual([
      "Alice",
      "Bob",
    ]);

    // Third player is refused before the upgrade.
    const carol = await fetch(`${http}/ws?room=${code}`, {
      headers: { upgrade: "websocket" },
    });
    expect(carol.status).toBe(409);

    // The match opens on a countdown; then Alice swings through the serve
    // ball, one input per tick.
    await new Promise((r) => setTimeout(r, START_COUNTDOWN_S * 1000 + 150));
    for (let seq = 0; seq < 45; seq++) {
      alice.ws.send(
        encodeMessage({
          type: "input",
          seq,
          x: 150 + seq * 12,
          y: 410,
          power: false,
        }),
      );
      await new Promise((r) => setTimeout(r, 1000 / TICK_RATE));
    }
    const hit = await bob.next(
      (m) => m.type === "snapshot" && m.events.some((e) => e.kind === "hit"),
    );
    expect(
      hit.type === "snapshot" && hit.events.find((e) => e.kind === "hit"),
    ).toMatchObject({ side: "left" });
    const latest = await bob.next(
      (m) => m.type === "snapshot" && decodeSim(m.state).phase === "rally",
    );
    expect(latest.type === "snapshot" && latest.ack.left).toBeGreaterThan(0);

    const pong = alice.next((m) => m.type === "pong");
    alice.ws.send(encodeMessage({ type: "ping", t: 123 }));
    expect(await pong).toMatchObject({ type: "pong", t: 123 });
  }, 15_000);

  test("closes sockets that send garbage", async () => {
    const { http, ws } = boot();
    const code = await createRoom(http);
    const client = connect(`${ws}/ws?room=${code}`);
    await client.opened;
    await client.next((m) => m.type === "welcome");
    client.ws.send("{definitely not json");
    expect(await client.closed()).toBe(1003);
  });

  test("kicks a client that floods messages", async () => {
    const { http, ws } = boot();
    const code = await createRoom(http);
    const client = connect(`${ws}/ws?room=${code}`);
    await client.opened;
    await client.next((m) => m.type === "welcome");
    const ping = encodeMessage({ type: "ping", t: 1 });
    for (let i = 0; i < 1000; i++) client.ws.send(ping);
    expect(await client.closed()).toBe(1008);
  });

  test("Quick Match pairs two players into the same public room while keeping private rooms hidden", async () => {
    const { http, ws } = boot();
    // Private room is NOT matched by Quick Match.
    const privCode = await createRoom(http);
    const p1 = connect(`${ws}/ws?room=${privCode}&name=PrivateHost`);
    await p1.opened;
    await p1.next((m) => m.type === "welcome");

    const firstRes = await fetch(`${http}/api/matchmake`, { method: "POST" });
    expect(firstRes.status).toBe(201);
    const first = (await firstRes.json()) as {
      code: string;
      public: boolean;
      matched: boolean;
    };
    expect(first.public).toBe(true);
    expect(first.matched).toBe(false);
    expect(first.code).not.toBe(privCode);

    const a = connect(`${ws}/ws?room=${first.code}&name=QuickA`);
    await a.opened;
    await a.next((m) => m.type === "welcome");

    const lobbyRes = await fetch(`${http}/api/lobby`);
    expect(await lobbyRes.json()).toMatchObject({
      onlinePlayers: 2,
      waitingPublicRooms: 1,
    });

    const secondRes = await fetch(`${http}/api/matchmake`, { method: "POST" });
    expect(secondRes.status).toBe(200);
    const second = (await secondRes.json()) as {
      code: string;
      matched: boolean;
    };
    expect(second.code).toBe(first.code);
    expect(second.matched).toBe(true);

    const b = connect(`${ws}/ws?room=${second.code}&name=QuickB`);
    await b.opened;
    const playing = await a.next(
      (m) => m.type === "room" && m.phase === "playing",
    );
    expect(playing.type === "room" && playing.players.length).toBe(2);
  });

  test("SQLite accounts, sessions, profile rename, stats, and account deletion", async () => {
    const { http } = boot();
    // Guest check returns user: null cleanly (not 401).
    const guestRes = await fetch(`${http}/api/me`);
    expect(guestRes.status).toBe(200);
    expect(await guestRes.json()).toMatchObject({ user: null, providers: [] });

    // Simulate a signed-in user in SQLite.
    const db = active?.db;
    expect(db).toBeDefined();
    if (!db) return;
    const user = db.upsertOAuthUser("discord", "12345", "AcePlayer");
    const token = db.createSession(user.id);
    const cookie = `cv_session=${encodeURIComponent(token)}`;

    const meRes = await fetch(`${http}/api/me`, {
      headers: { cookie },
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as {
      user: { displayName: string; provider: string };
      stats: { matchesPlayed: number };
      history: unknown[];
    };
    expect(me.user.displayName).toBe("AcePlayer");
    expect(me.user.provider).toBe("discord");
    expect(me.stats.matchesPlayed).toBe(0);

    // Rename display name.
    const renameRes = await fetch(`${http}/api/me`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ displayName: "SpikeMaster" }),
    });
    expect(renameRes.status).toBe(200);
    expect(await renameRes.json()).toMatchObject({
      user: { displayName: "SpikeMaster" },
    });

    // Record a match and verify stats + history return cleanly.
    db.recordOnlineMatch(
      user.id,
      {
        ...createEmptyStats(),
        matchesPlayed: 1,
        wins: 1,
        aces: 2,
        powerHits: 4,
        powerDashes: 5,
        normalHits: 18,
      },
      {
        playedAt: Date.now(),
        opponentName: "Rival",
        myScore: 11,
        opponentScore: 7,
        won: true,
        longestRally: 8,
        durationSeconds: 65,
        mode: "online",
      },
    );
    const afterRes = await fetch(`${http}/api/me`, { headers: { cookie } });
    const after = (await afterRes.json()) as {
      stats: { wins: number; aces: number; powerHits: number };
      history: Array<{ opponentName: string; won: boolean }>;
    };
    expect(after.stats.wins).toBe(1);
    expect(after.stats.aces).toBe(2);
    expect(after.stats.powerHits).toBe(4);
    expect(after.history[0]).toMatchObject({
      opponentName: "Rival",
      won: true,
    });

    // Record a solo vs bot match via API and confirm it persists separately in SQLite.
    const soloPost = await fetch(`${http}/api/me/solo-match`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        delta: {
          ...createEmptyStats(),
          matchesPlayed: 1,
          wins: 1,
          powerHits: 3,
          powerDashes: 4,
          normalHits: 12,
        },
        entry: {
          playedAt: Date.now(),
          opponentName: "Bot (normal)",
          myScore: 11,
          opponentScore: 5,
          won: true,
          longestRally: 6,
          durationSeconds: 42,
          mode: "solo",
          difficulty: "normal",
        },
      }),
    });
    expect(soloPost.status).toBe(201);
    const afterSoloRes = await fetch(`${http}/api/me`, {
      headers: { cookie },
    });
    const afterSolo = (await afterSoloRes.json()) as {
      stats: { wins: number };
      soloStats: { wins: number; powerHits: number };
      soloStatsByDifficulty: {
        easy: { wins: number };
        normal: { wins: number; powerHits: number };
        hard: { wins: number };
      };
      soloHistory: Array<{
        opponentName: string;
        mode: string;
        difficulty?: string;
      }>;
    };
    expect(afterSolo.stats.wins).toBe(1);
    expect(afterSolo.soloStats.wins).toBe(1);
    expect(afterSolo.soloStats.powerHits).toBe(3);
    expect(afterSolo.soloStatsByDifficulty.normal.wins).toBe(1);
    expect(afterSolo.soloStatsByDifficulty.normal.powerHits).toBe(3);
    expect(afterSolo.soloStatsByDifficulty.hard.wins).toBe(0);
    expect(afterSolo.soloStatsByDifficulty.easy.wins).toBe(0);
    expect(afterSolo.soloHistory[0]).toMatchObject({
      opponentName: "Bot (normal)",
      mode: "solo",
      difficulty: "normal",
    });

    // Clearing solo stats leaves online stats untouched.
    const clearSoloRes = await fetch(`${http}/api/me/solo-stats`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect(clearSoloRes.status).toBe(200);
    const afterClear = (await (
      await fetch(`${http}/api/me`, { headers: { cookie } })
    ).json()) as {
      stats: { wins: number };
      soloStats: { wins: number };
      soloStatsByDifficulty: { normal: { wins: number } };
      soloHistory: unknown[];
    };
    expect(afterClear.stats.wins).toBe(1);
    expect(afterClear.soloStats.wins).toBe(0);
    expect(afterClear.soloStatsByDifficulty.normal.wins).toBe(0);
    expect(afterClear.soloHistory).toHaveLength(0);

    // Delete account wipes user, session, stats, and history.
    const delRes = await fetch(`${http}/api/me`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect(delRes.status).toBe(200);
    const afterDel = await fetch(`${http}/api/me`, { headers: { cookie } });
    expect(await afterDel.json()).toMatchObject({ user: null });
  });
});
