import { describe, expect, test } from "bun:test";
import { createInitialState, startNewMatch } from "./physics.ts";
import {
  applyNetSnapshot,
  encodeMessage,
  parseClientMessage,
  parseServerMessage,
  sanitizePlayerName,
  sanitizeRoomCode,
  snapshotGameState,
} from "./protocol.ts";

describe("protocol", () => {
  test("sanitizes room codes and player names", () => {
    expect(sanitizeRoomCode("ab12cd")).toBe("AB12CD");
    expect(sanitizeRoomCode("a!")).toBeNull();
    expect(sanitizeRoomCode("too-long-room-code")).toBeNull();
    expect(sanitizePlayerName("  Alice   Smith  ", "Guest")).toBe(
      "Alice Smith",
    );
    expect(sanitizePlayerName("   ", "Guest")).toBe("Guest");
  });

  test("validates and clamps client input messages", () => {
    const parsed = parseClientMessage(
      JSON.stringify({ type: "input", seq: 3, x: 9999, y: -9999 }),
    );
    expect(parsed).toEqual({ type: "input", seq: 3, x: 1480, y: -200 });
    expect(
      parseClientMessage('{"type":"input","seq":"bad","x":1,"y":2}'),
    ).toBeNull();
    expect(parseClientMessage("{not json")).toBeNull();
  });

  test("round-trips snapshots and server messages", () => {
    const state = createInitialState();
    startNewMatch(state);
    state.scores.player = 4;
    state.scores.bot = 7;

    const encoded = encodeMessage({
      type: "snapshot",
      tick: 12,
      serverTime: 1000,
      state: snapshotGameState(state),
    });
    const decoded = parseServerMessage(encoded);
    expect(decoded?.type).toBe("snapshot");
    if (decoded?.type !== "snapshot") return;

    const restored = createInitialState();
    applyNetSnapshot(restored, decoded.state);
    expect(restored.scores.player).toBe(4);
    expect(restored.scores.bot).toBe(7);
    expect(restored.ball.x).toBe(state.ball.x);
  });
});
