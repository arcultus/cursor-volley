/**
 * Integration test: real RoomEngine + two PredictionClients talking over a
 * simulated, jittery, ordered (TCP-like) network with a virtual clock.
 */
import { describe, expect, test } from "bun:test";
import { FIXED_DT } from "../src/constants.ts";
import { PredictionClient } from "../src/net/prediction.ts";
import {
  encodeMessage,
  parseClientMessage,
  parseServerMessage,
} from "../src/net/protocol.ts";
import type {
  ClientMessage,
  ServerMessage,
  SnapshotMessage,
} from "../src/net/protocol.ts";
import { RoomEngine } from "../src/net/room.ts";
import type { Side, SimState } from "../src/types.ts";

const TICK_MS = FIXED_DT * 1000;

/** Small deterministic PRNG so the jitter is reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One-way ordered link: messages never overtake each other (like TCP). */
class Link<T> {
  private queue: Array<{ at: number; payload: string }> = [];
  private lastAt = 0;
  constructor(
    private readonly baseMs: number,
    private readonly jitterMs: number,
    private readonly rand: () => number,
    private readonly parse: (raw: string) => T | null,
  ) {}
  send(now: number, message: ClientMessage | ServerMessage): void {
    const at = Math.max(
      this.lastAt,
      now + this.baseMs + (this.rand() * 2 - 1) * this.jitterMs,
    );
    this.lastAt = at;
    // Round-trip through JSON so the test exercises the real wire format.
    this.queue.push({ at, payload: encodeMessage(message) });
  }
  deliver(now: number, onMessage: (m: T) => void): void {
    while (this.queue[0] && this.queue[0].at <= now) {
      const next = this.queue.shift();
      if (!next) break;
      const parsed = this.parse(next.payload);
      if (parsed) onMessage(parsed);
    }
  }
}

/** Cursor x, y and (optionally) the power button. */
type Aim = [number, number] | [number, number, boolean];

interface SimClient {
  readonly side: Side;
  readonly prediction: PredictionClient;
  readonly up: Link<ClientMessage>;
  readonly down: Link<ServerMessage>;
  clockMs: number;
  snapshots: SnapshotMessage[];
}

function setup(oneWayMs: number, jitterMs: number) {
  const rand = mulberry32(7);
  const clients: Record<string, SimClient> = {};
  const room = new RoomEngine({
    code: "NETTST",
    broker: {
      send: (peerId, message) => clients[peerId]?.down.send(now, message),
      broadcast: (message) => {
        for (const c of Object.values(clients)) c.down.send(now, message);
      },
    },
  });
  let now = 0;
  const makeClient = (side: Side): SimClient => {
    const client: SimClient = {
      side,
      prediction: new PredictionClient({ seat: side }),
      up: new Link(oneWayMs, jitterMs, rand, parseClientMessage),
      down: new Link(oneWayMs, jitterMs, rand, parseServerMessage),
      clockMs: 0,
      snapshots: [],
    };
    clients[side] = client;
    room.join(side, side, now);
    return client;
  };
  const left = makeClient("left");
  const right = makeClient("right");

  /** Advance the whole system 1 ms; `aim` picks each client's cursor. */
  function step(aim: (c: SimClient, predicted: SimState | null) => Aim): void {
    now += 1;
    for (const c of [left, right] as const) {
      c.up.deliver(now, (m) => room.handleMessage(c.side, m, now));
    }
    room.tick(now);
    for (const c of [left, right] as const) {
      c.down.deliver(now, (m) => {
        if (m.type === "snapshot") {
          c.snapshots.push(m);
          c.prediction.receive(m, now);
        }
      });
      c.prediction.reconcile();
      c.clockMs += c.prediction.timeScale();
      while (c.clockMs >= TICK_MS) {
        c.clockMs -= TICK_MS;
        const [x, y, power = false] = aim(c, c.prediction.current);
        c.up.send(now, c.prediction.advance(x, y, power));
      }
      c.prediction.decay(0.001);
    }
  }
  return { room, left, right, step, now: () => now };
}

/** Follow the ball on your own half and hover under it to keep it up. */
function keeper(c: SimClient, s: SimState | null): [number, number] {
  if (!s) return [c.side === "left" ? 200 : 1080, 480];
  const ball = s.ball;
  if (s.phase === "serve" && s.server === c.side) {
    // Swing through the hovering serve ball toward the net.
    const dir = c.side === "left" ? 1 : -1;
    const behind = ball.x - dir * 90;
    const t = (s.tick % 40) / 40;
    return [behind + dir * 200 * t, ball.y + 10];
  }
  return [ball.x, ball.vy > 0 && ball.y > 380 ? ball.y - 10 : 500];
}

describe("netcode (prediction + reconciliation over a laggy link)", () => {
  test("own striker reacts on the very next local tick despite 120 ms RTT", () => {
    const net = setup(60, 0);
    for (let i = 0; i < 400; i++) net.step(() => [200, 480]);
    const prediction = net.left.prediction;
    const before = prediction.current?.strikers.left.x ?? 0;
    const serverBefore = net.left.snapshots.at(-1)?.state.strikers.left[0] ?? 0;
    expect(before).toBeCloseTo(serverBefore, 0);

    // One local tick with the cursor moved 250 px: the predicted striker
    // jumps immediately (follow is ~55% per tick)...
    prediction.advance(450, 480, false);
    const after = prediction.current?.strikers.left.x ?? 0;
    expect(after - before).toBeGreaterThan(100);

    // ...while the authoritative server has not even received it yet.
    for (let i = 0; i < 30; i++) net.step(() => [450, 480]);
    const serverSoon = net.left.snapshots.at(-1)?.state.strikers.left[0] ?? 0;
    expect(serverSoon - serverBefore).toBeLessThan(1);
  });

  test("reconciliation keeps the own striker exact and the server queue short", () => {
    const net = setup(60, 15);
    let maxOwnError = 0;
    const buffered: number[] = [];
    for (let i = 0; i < 12_000; i++) {
      net.step(keeper);
      if (i > 2000) {
        const o = net.left.prediction.offsets.left;
        maxOwnError = Math.max(maxOwnError, Math.hypot(o.x, o.y));
        const snap = net.left.snapshots.at(-1);
        if (snap && i % 50 === 0) buffered.push(snap.buffered.left);
      }
    }
    // Your own striker is predicted exactly: zero visible correction.
    expect(maxOwnError).toBeLessThan(0.5);
    // Adaptive pacing keeps the authoritative input queue near its target.
    const avg = buffered.reduce((a, b) => a + b, 0) / buffered.length;
    expect(avg).toBeLessThan(3);
    // The rally really played out across both clients.
    const finalSnap = net.left.snapshots.at(-1);
    expect(finalSnap?.state.tick ?? 0).toBeGreaterThan(600);
  });

  test("power pushes are predicted exactly too", () => {
    const net = setup(60, 15);
    let maxOwnError = 0;
    let dashes = 0;
    const smasher = (c: SimClient, s: SimState | null): Aim => {
      const [x, y] = keeper(c, s);
      // Tap the power button for a few ticks every ~1.3 s.
      const tick = s?.tick ?? 0;
      return [x, y, tick % 80 < 4];
    };
    let seen = 0;
    for (let i = 0; i < 12_000; i++) {
      net.step(smasher);
      if (i > 2000) {
        const o = net.left.prediction.offsets.left;
        maxOwnError = Math.max(maxOwnError, Math.hypot(o.x, o.y));
      }
      const snaps = net.left.snapshots;
      for (; seen < snaps.length; seen++) {
        for (const e of snaps[seen]?.events ?? []) {
          if (e.kind === "dash") dashes += 1;
        }
      }
    }
    expect(dashes).toBeGreaterThan(5);
    expect(maxOwnError).toBeLessThan(0.5);
  });

  test("clients converge to the authoritative score", () => {
    const net = setup(45, 10);
    for (let i = 0; i < 20_000; i++) net.step(keeper);
    // Quiet period: stop moving and let everything settle. Parked strikers
    // still lose points to the possession clock, and the prediction runs a
    // few ticks ahead of the newest snapshot, so settle between points.
    const parked = (c: SimClient): [number, number] => [
      c.side === "left" ? 200 : 1080,
      500,
    ];
    const agree = (): boolean => {
      const snap = net.left.snapshots.at(-1)?.state.scores;
      return [net.left, net.right].every(
        (c) =>
          c.prediction.current?.scores.left === snap?.left &&
          c.prediction.current?.scores.right === snap?.right,
      );
    };
    for (let i = 0; i < 600; i++) net.step(parked);
    for (let i = 0; i < 600 && !agree(); i++) net.step(parked);
    const authoritative = net.left.snapshots.at(-1)?.state.scores;
    expect(authoritative).toBeDefined();
    for (const c of [net.left, net.right]) {
      expect(c.prediction.current?.scores).toEqual({
        left: authoritative?.left ?? -1,
        right: authoritative?.right ?? -1,
      });
    }
  });
});
