import { describe, expect, test } from "bun:test";
import { FIXED_DT, RIGHT_MIN_X } from "../src/constants.ts";
import { decodeSim } from "../src/net/protocol.ts";
import type { ServerMessage, SnapshotMessage } from "../src/net/protocol.ts";
import {
  generateRoomCode,
  MAX_INPUT_QUEUE,
  RATE_BURST,
  RoomEngine,
} from "../src/net/room.ts";
import type { RoomBroker, RoomSummary } from "../src/net/room.ts";

const TICK_MS = FIXED_DT * 1000;

function createTestBroker(): {
  broker: RoomBroker;
  sent: Array<{ peerId: string; message: ServerMessage }>;
  broadcasts: ServerMessage[];
} {
  const sent: Array<{ peerId: string; message: ServerMessage }> = [];
  const broadcasts: ServerMessage[] = [];
  return {
    sent,
    broadcasts,
    broker: {
      send: (peerId, message) => sent.push({ peerId, message }),
      broadcast: (message) => broadcasts.push(message),
    },
  };
}

function lastSnapshot(broadcasts: ServerMessage[]): SnapshotMessage {
  for (let i = broadcasts.length - 1; i >= 0; i--) {
    const m = broadcasts[i];
    if (m?.type === "snapshot") return m;
  }
  throw new Error("no snapshot broadcast");
}

function startedRoom() {
  const t = createTestBroker();
  const room = new RoomEngine({ code: "VOLLEY", broker: t.broker });
  room.join("p1", "Alice", 0);
  room.join("p2", "Bob", 0);
  room.tick(0);
  return { room, ...t };
}

describe("RoomEngine", () => {
  test("generates unambiguous uppercase room codes", () => {
    for (let i = 0; i < 50; i++) {
      expect(generateRoomCode(6)).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    }
  });

  test("seats two players, starts, rejects a third, and returns to waiting", () => {
    const { broker, sent, broadcasts } = createTestBroker();
    const summaries: RoomSummary[] = [];
    const room = new RoomEngine({
      code: "VOLLEY",
      broker,
      storage: { saveSummary: (s) => summaries.push(s) },
    });

    expect(room.join("p1", "Alice", 0)).toEqual({ ok: true, seat: "left" });
    expect(room.phase).toBe("waiting");
    expect(room.join("p2", "Bob", 10)).toEqual({ ok: true, seat: "right" });
    expect(room.phase).toBe("playing");
    expect(room.join("p3", "Carol", 20).ok).toBe(false);

    room.tick(20);
    expect(room.tick(20 + TICK_MS * 3)).toBe(true);
    expect(sent.filter((m) => m.message.type === "welcome")).toHaveLength(2);
    expect(broadcasts.some((m) => m.type === "snapshot")).toBe(true);
    expect(summaries.length).toBeGreaterThanOrEqual(2);
    // Peer ids are private to the server and never broadcast.
    expect(JSON.stringify(broadcasts)).not.toContain("p1");

    room.leave("p2", 120);
    expect(room.phase).toBe("waiting");
    expect(room.playerCount).toBe(1);
  });

  test("consumes exactly one input per tick and acknowledges it", () => {
    const { room, broadcasts } = startedRoom();
    for (let seq = 0; seq < 5; seq++) {
      room.handleMessage(
        "p1",
        { type: "input", seq, x: 200, y: 400, power: false },
        1,
      );
    }
    room.tick(TICK_MS);
    expect(lastSnapshot(broadcasts).ack.left).toBe(0);
    expect(lastSnapshot(broadcasts).buffered.left).toBe(4);
    room.tick(TICK_MS * 3);
    expect(lastSnapshot(broadcasts).ack.left).toBe(2);
    // Stale and duplicate sequence numbers are ignored.
    expect(
      room.handleMessage(
        "p1",
        { type: "input", seq: 1, x: 50, y: 50, power: false },
        2,
      ),
    ).toBe("drop");
  });

  test("bounds each input queue so a flooding client cannot build lag", () => {
    const { room, broadcasts } = startedRoom();
    for (let seq = 0; seq < 40; seq++) {
      room.handleMessage(
        "p1",
        { type: "input", seq, x: 200, y: 400, power: false },
        1,
      );
    }
    room.tick(TICK_MS);
    const snap = lastSnapshot(broadcasts);
    expect(snap.buffered.left).toBe(MAX_INPUT_QUEUE - 1);
    expect(snap.ack.left).toBe(40 - MAX_INPUT_QUEUE);
  });

  test("clamps a hostile client to its own half", () => {
    const { room, broadcasts } = startedRoom();
    for (let i = 0; i < 60; i++) {
      room.handleMessage(
        "p2",
        { type: "input", seq: i, x: -9999, y: 300, power: false },
        i,
      );
      room.tick(TICK_MS * (i + 1));
    }
    const state = decodeSim(lastSnapshot(broadcasts).state);
    expect(state.strikers.right.x).toBeGreaterThanOrEqual(RIGHT_MIN_X - 0.01);
  });

  test("rate limits: drops bursts, then kicks sustained floods", () => {
    const { room } = startedRoom();
    const results: string[] = [];
    for (let i = 0; i < RATE_BURST * 3; i++) {
      results.push(room.handleMessage("p1", { type: "ping", t: i }, 0));
    }
    expect(results.slice(0, RATE_BURST)).not.toContain("drop");
    expect(results).toContain("drop");
    expect(results.at(-1)).toBe("kick");
  });

  test("ignores messages from unknown peers", () => {
    const { room } = startedRoom();
    expect(room.handleMessage("intruder", { type: "rematch" }, 0)).toBe("drop");
  });

  test("responds to ping with pong", () => {
    const { broker, sent } = createTestBroker();
    const room = new RoomEngine({ code: "PING01", broker });
    room.join("p1", "Alice", 0);
    room.handleMessage("p1", { type: "ping", t: 42 }, 150);
    expect(
      sent.some((m) => m.message.type === "pong" && m.message.t === 42),
    ).toBe(true);
  });

  test("rematch needs both votes", () => {
    const { room, broadcasts } = startedRoom();
    // Force a finished match.
    // UNSAFE-CAST(test): reach into private state to skip playing 11 points.
    const internal = room as unknown as {
      state: {
        scores: { left: number };
        phase: string;
        winner: string;
        startTicks: number;
      };
    };
    internal.state.startTicks = 0;
    internal.state.scores.left = 11;
    internal.state.phase = "scored";
    for (let i = 1; i <= 120; i++) room.tick(TICK_MS * i);
    expect(room.phase).toBe("gameover");
    room.handleMessage("p1", { type: "rematch" }, 1);
    expect(room.phase).toBe("gameover");
    room.handleMessage("p2", { type: "rematch" }, 2);
    expect(room.phase).toBe("playing");
    expect(decodeSim(lastSnapshot(broadcasts).state).scores.left).toBe(0);
  });
});
