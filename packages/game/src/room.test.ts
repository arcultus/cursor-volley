import { describe, expect, test } from "bun:test";
import type { ServerMessage } from "./protocol.ts";
import { generateRoomCode, RoomEngine } from "./room.ts";
import type { RoomBroker, RoomSummary } from "./room.ts";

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

describe("RoomEngine", () => {
  test("generates uppercase alphanumeric room codes", () => {
    const code = generateRoomCode(6);
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
  });

  test("waits for two players, starts match, rejects a third, and steps simulation", () => {
    const { broker, sent, broadcasts } = createTestBroker();
    const summaries: RoomSummary[] = [];
    const room = new RoomEngine({
      code: "VOLLEY",
      broker,
      storage: { saveSummary: (s) => summaries.push(s) },
      snapshotEveryTicks: 2,
    });

    const j1 = room.join("p1", "Alice", 0);
    expect(j1).toEqual({ ok: true, seat: "left" });
    expect(room.phase).toBe("waiting");

    const j2 = room.join("p2", "Bob", 10);
    expect(j2).toEqual({ ok: true, seat: "right" });
    expect(room.phase).toBe("playing");

    const j3 = room.join("p3", "Carol", 20);
    expect(j3.ok).toBe(false);

    // Move left player through the serve ball and advance simulation.
    room.handleMessage("p1", { type: "input", seq: 1, x: 180, y: 400 }, 20);
    room.handleMessage("p1", { type: "input", seq: 2, x: 350, y: 380 }, 40);
    room.handleMessage("p2", { type: "input", seq: 1, x: 960, y: 460 }, 40);
    // Stale seq must be ignored without throwing.
    room.handleMessage("p1", { type: "input", seq: 1, x: 50, y: 50 }, 45);

    const stepped = room.tick(100);
    expect(stepped).toBe(true);
    expect(sent.filter((m) => m.message.type === "welcome").length).toBe(2);
    expect(broadcasts.some((m) => m.type === "snapshot")).toBe(true);
    expect(summaries.length).toBeGreaterThanOrEqual(2);

    // Leaving returns room to waiting state.
    room.leave("p2", 120);
    expect(room.phase).toBe("waiting");
    expect(room.playerCount).toBe(1);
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
});
