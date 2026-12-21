import { describe, expect, test } from "bun:test";
import { createSimState, startMatch, stepPhysics } from "../src/sim/physics.ts";
import {
  decodeSim,
  encodeMessage,
  encodeSim,
  MAX_CLIENT_MESSAGE_BYTES,
  parseClientMessage,
  parseServerMessage,
  sanitizePlayerName,
  sanitizeRoomCode,
} from "../src/net/protocol.ts";

describe("protocol", () => {
  test("sanitizes room codes", () => {
    expect(sanitizeRoomCode("ab12cd")).toBe("AB12CD");
    expect(sanitizeRoomCode("a!")).toBeNull();
    expect(sanitizeRoomCode("too-long-room-code")).toBeNull();
  });

  test("sanitizes player names against spoofing and floods", () => {
    expect(sanitizePlayerName("  Alice   Smith  ", "Guest")).toBe(
      "Alice Smith",
    );
    expect(sanitizePlayerName("   ", "Guest")).toBe("Guest");
    // Bidi override (U+202E) and zero-width joiners are stripped.
    expect(sanitizePlayerName("ev\u202Eil\u200D", "Guest")).toBe("evil");
    // Zalgo: after NFKC composes "a"+accent into "á", the remaining
    // combining marks are capped at two per base character.
    expect(sanitizePlayerName("a\u0301\u0301\u0301\u0301b", "G")).toBe(
      "\u00e1\u0301\u0301b",
    );
    expect(Array.from(sanitizePlayerName("x".repeat(80), "G")).length).toBe(20);
  });

  test("validates and clamps client input", () => {
    expect(
      parseClientMessage(
        JSON.stringify({ type: "input", seq: 3, x: 9999, y: -9999 }),
      ),
    ).toEqual({ type: "input", seq: 3, x: 1480, y: -200, power: false });
    expect(
      parseClientMessage('{"type":"input","seq":"bad","x":1,"y":2}'),
    ).toBeNull();
    expect(
      parseClientMessage('{"type":"input","seq":1.5,"x":1,"y":2}'),
    ).toBeNull();
    expect(
      parseClientMessage('{"type":"input","seq":-1,"x":1,"y":2}'),
    ).toBeNull();
    expect(
      parseClientMessage('{"type":"input","seq":1,"x":1e999,"y":2}'),
    ).toBeNull();
    expect(parseClientMessage("{not json")).toBeNull();
    expect(parseClientMessage("[]")).toBeNull();
    expect(parseClientMessage('{"type":"admin"}')).toBeNull();
    const huge = JSON.stringify({ type: "ping", t: 1, pad: "x".repeat(400) });
    expect(huge.length).toBeGreaterThan(MAX_CLIENT_MESSAGE_BYTES);
    expect(parseClientMessage(huge)).toBeNull();
  });

  test("snapshots round-trip the simulation within wire precision", () => {
    const state = createSimState();
    startMatch(state);
    state.startTicks = 0;
    for (let i = 0; i < 50; i++) {
      stepPhysics(state, {
        left: { kind: "pointer", x: 150 + i * 12, y: 410 },
        right: { kind: "pointer", x: 1000, y: 450 },
      });
    }
    state.scores.left = 4;
    state.scores.right = 7;

    const raw = encodeMessage({
      type: "snapshot",
      ack: { left: 49, right: -1 },
      buffered: { left: 1, right: 0 },
      state: encodeSim(state),
      events: [{ kind: "score", scorer: "left", reason: "stall", x: 300 }],
    });
    const msg = parseServerMessage(raw);
    expect(msg?.type).toBe("snapshot");
    if (msg?.type !== "snapshot") return;

    const restored = decodeSim(msg.state);
    expect(restored.tick).toBe(state.tick);
    expect(restored.scores).toEqual({ left: 4, right: 7 });
    expect(restored.ball.x).toBeCloseTo(state.ball.x, 2);
    expect(restored.controls.left.history).toHaveLength(
      state.controls.left.history.length,
    );
    expect(msg.events).toHaveLength(1);
  });

  test("power push and ghost state survive the wire", () => {
    const state = createSimState();
    startMatch(state);
    state.startTicks = 0;
    state.strikers.left.powerCooldown = 77;
    state.strikers.left.dashTicks = 4;
    state.strikers.left.dashX = 0.6;
    state.strikers.left.dashY = -0.8;
    state.controls.right.powerHeld = true;
    state.controls.right.history.push({ x: 900, y: 400 }, { x: 910, y: 380 });
    state.ball.ghostSide = "right";
    state.ball.ghostTicks = 12;
    state.ball.ghostDirX = -1;
    const raw = encodeMessage({
      type: "snapshot",
      ack: { left: 1, right: 1 },
      buffered: { left: 0, right: 0 },
      state: encodeSim(state),
      events: [],
    });
    const msg = parseServerMessage(raw);
    if (msg?.type !== "snapshot") throw new Error("expected a snapshot");
    const restored = decodeSim(msg.state);
    expect(restored.strikers.left.powerCooldown).toBe(77);
    expect(restored.strikers.left.dashTicks).toBe(4);
    expect(restored.strikers.left.dashY).toBeCloseTo(-0.8, 3);
    expect(restored.controls.right.powerHeld).toBe(true);
    expect(restored.controls.left.powerHeld).toBe(false);
    expect(restored.controls.right.history).toEqual([
      { x: 900, y: 400 },
      { x: 910, y: 380 },
    ]);
    expect(restored.ball.ghostSide).toBe("right");
    expect(restored.ball.ghostTicks).toBe(12);
  });

  test("the power flag on input is optional and strictly boolean", () => {
    expect(
      parseClientMessage('{"type":"input","seq":1,"x":1,"y":2,"power":true}'),
    ).toEqual({ type: "input", seq: 1, x: 1, y: 2, power: true });
    expect(
      parseClientMessage('{"type":"input","seq":1,"x":1,"y":2,"power":"yes"}'),
    ).toEqual({ type: "input", seq: 1, x: 1, y: 2, power: false });
  });

  test("rejects malformed server messages instead of trusting them", () => {
    expect(parseServerMessage('{"type":"snapshot"}')).toBeNull();
    expect(
      parseServerMessage(
        JSON.stringify({
          type: "room",
          phase: "playing",
          players: [],
          rematchVotes: ["up"],
        }),
      ),
    ).toBeNull();
    expect(
      parseServerMessage(
        JSON.stringify({
          type: "welcome",
          roomCode: "ABCD",
          seat: "left",
          phase: "waiting",
          players: [{ seat: "left", name: 5 }],
        }),
      ),
    ).toBeNull();
  });
});
