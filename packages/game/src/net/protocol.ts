import { CONTROL_HISTORY, WORLD_H, WORLD_W } from "../constants.ts";
import { createAIState } from "../sim/ai.ts";
import { ofSide } from "../sim/helpers.ts";
import type { Phase, Side, SimEvent, SimState, Vec2 } from "../types.ts";

/**
 * Wire protocol between browser clients and the authoritative room server.
 *
 * Security model: the server owns the simulation. A client only ever sends
 * where its cursor is (one sample per tick); the server clamps it to that
 * client's half of the court and rate-limits it. Everything a client receives
 * is validated before use, so a hostile server cannot crash the page either.
 */

export type RoomPhase = "waiting" | "playing" | "gameover";

export interface PlayerInfo {
  readonly seat: Side;
  readonly name: string;
}

/** Serialized {@link SimState} (everything but bot AI state). */
export interface NetSim {
  readonly tick: number;
  readonly winScore: number;
  readonly phase: Phase;
  readonly phaseTimer: number;
  readonly server: Side;
  readonly lastScorer: Side;
  readonly lastSideHit: Side | null;
  readonly winner: Side | null;
  readonly scores: Readonly<Record<Side, number>>;
  readonly rallyCrossings: number;
  readonly touches: number;
  readonly hitstop: number;
  readonly startTicks: number;
  readonly possessionSide: Side;
  readonly possessionTicks: number;
  /**
   * x, y, vx, vy, spin, angle, squash, squashAngle, lastHitLeft, lastHitRight,
   * ghostSide (0 none, 1 left, 2 right), ghostTicks, ghostDirX, ghostDirY
   */
  readonly ball: readonly number[];
  /**
   * x, y, vx, vy, hitFlash, hitPulse, powerCooldown, dashTicks, dashX, dashY
   * per side
   */
  readonly strikers: Readonly<Record<Side, readonly number[]>>;
  /**
   * targetX, targetY, powerHeld (0/1), then history x/y pairs (oldest first)
   * per side
   */
  readonly controls: Readonly<Record<Side, readonly number[]>>;
  /** offset, vel, hitY, flash */
  readonly net: readonly number[];
  readonly wallFlash: Readonly<Record<Side, number>>;
  readonly floorFlash: { readonly side: Side | null; readonly alpha: number };
}

export type ClientMessage =
  | {
      readonly type: "input";
      /** Client tick number; strictly increasing, one per tick. */
      readonly seq: number;
      readonly x: number;
      readonly y: number;
      /** Power button held (Shift / left mouse button). */
      readonly power: boolean;
    }
  | { readonly type: "rematch" }
  | { readonly type: "ping"; readonly t: number };

export interface SnapshotMessage {
  readonly type: "snapshot";
  /** Last input `seq` the server applied, per side (-1 = none yet). */
  readonly ack: Readonly<Record<Side, number>>;
  /** Inputs waiting in the server queue per side (drives client pacing). */
  readonly buffered: Readonly<Record<Side, number>>;
  readonly state: NetSim;
  /** Events produced since the previous snapshot. */
  readonly events: readonly SimEvent[];
}

export type ServerMessage =
  | {
      readonly type: "welcome";
      readonly roomCode: string;
      readonly seat: Side;
      readonly phase: RoomPhase;
      readonly players: readonly PlayerInfo[];
    }
  | {
      readonly type: "room";
      readonly phase: RoomPhase;
      readonly players: readonly PlayerInfo[];
      readonly rematchVotes: readonly Side[];
    }
  | SnapshotMessage
  | { readonly type: "pong"; readonly t: number; readonly serverTime: number }
  | { readonly type: "error"; readonly code: string; readonly message: string };

/** Largest message a client may send, in bytes. */
export const MAX_CLIENT_MESSAGE_BYTES = 256;

// ---------------------------------------------------------------------------
// Encoding

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function encodeSim(state: SimState): NetSim {
  const { ball, strikers, controls, net } = state;
  const striker = (s: Side): number[] => {
    const st = ofSide(strikers, s);
    return [
      ...[st.x, st.y, st.vx, st.vy, st.hitFlash, st.hitPulse].map(r3),
      st.powerCooldown,
      st.dashTicks,
      r3(st.dashX),
      r3(st.dashY),
    ];
  };
  const control = (s: Side): number[] => {
    const c = ofSide(controls, s);
    const out = [r3(c.targetX), r3(c.targetY), c.powerHeld ? 1 : 0];
    for (const p of c.history) out.push(r3(p.x), r3(p.y));
    return out;
  };
  return {
    tick: state.tick,
    winScore: state.winScore,
    phase: state.phase,
    phaseTimer: r3(state.phaseTimer),
    server: state.server,
    lastScorer: state.lastScorer,
    lastSideHit: state.lastSideHit,
    winner: state.winner,
    scores: { left: state.scores.left, right: state.scores.right },
    rallyCrossings: state.rallyCrossings,
    touches: state.touches,
    hitstop: r3(state.hitstop),
    startTicks: state.startTicks,
    possessionSide: state.possessionSide,
    possessionTicks: state.possessionTicks,
    ball: [
      ...[
        ball.x,
        ball.y,
        ball.vx,
        ball.vy,
        ball.spin,
        ball.angle,
        ball.squash,
        ball.squashAngle,
      ].map(r3),
      ball.lastHitTick.left,
      ball.lastHitTick.right,
      ball.ghostSide === null ? 0 : ball.ghostSide === "left" ? 1 : 2,
      ball.ghostTicks,
      r3(ball.ghostDirX),
      r3(ball.ghostDirY),
    ],
    strikers: { left: striker("left"), right: striker("right") },
    controls: { left: control("left"), right: control("right") },
    net: [net.offset, net.vel, net.hitY, net.flash].map(r3),
    wallFlash: {
      left: r3(state.wallFlash.left),
      right: r3(state.wallFlash.right),
    },
    floorFlash: {
      side: state.floorFlash.side,
      alpha: r3(state.floorFlash.alpha),
    },
  };
}

function at(values: readonly number[], index: number): number {
  return values[index] ?? 0;
}

function ghostSide(code: number): Side | null {
  if (code === 1) return "left";
  if (code === 2) return "right";
  return null;
}

/** Rebuild a full simulation state from its wire form. */
export function decodeSim(net: NetSim): SimState {
  const striker = (side: Side) => {
    const v = ofSide(net.strikers, side);
    return {
      side,
      x: at(v, 0),
      y: at(v, 1),
      vx: at(v, 2),
      vy: at(v, 3),
      hitFlash: at(v, 4),
      hitPulse: at(v, 5),
      powerCooldown: at(v, 6),
      dashTicks: at(v, 7),
      dashX: at(v, 8),
      dashY: at(v, 9),
    };
  };
  const control = (side: Side) => {
    const v = ofSide(net.controls, side);
    const history: Vec2[] = [];
    for (let i = 3; i + 1 < v.length; i += 2) {
      history.push({ x: at(v, i), y: at(v, i + 1) });
    }
    return {
      targetX: at(v, 0),
      targetY: at(v, 1),
      history,
      powerHeld: at(v, 2) === 1,
    };
  };
  const b = net.ball;
  return {
    tick: net.tick,
    winScore: net.winScore,
    phase: net.phase,
    phaseTimer: net.phaseTimer,
    server: net.server,
    lastScorer: net.lastScorer,
    lastSideHit: net.lastSideHit,
    winner: net.winner,
    scores: { left: net.scores.left, right: net.scores.right },
    rallyCrossings: net.rallyCrossings,
    touches: net.touches,
    hitstop: net.hitstop,
    startTicks: net.startTicks,
    possessionSide: net.possessionSide,
    possessionTicks: net.possessionTicks,
    ball: {
      x: at(b, 0),
      y: at(b, 1),
      vx: at(b, 2),
      vy: at(b, 3),
      spin: at(b, 4),
      angle: at(b, 5),
      squash: at(b, 6),
      squashAngle: at(b, 7),
      lastHitTick: { left: at(b, 8), right: at(b, 9) },
      ghostSide: ghostSide(at(b, 10)),
      ghostTicks: at(b, 11),
      ghostDirX: at(b, 12),
      ghostDirY: at(b, 13),
    },
    strikers: { left: striker("left"), right: striker("right") },
    controls: { left: control("left"), right: control("right") },
    net: {
      offset: at(net.net, 0),
      vel: at(net.net, 1),
      hitY: at(net.net, 2),
      flash: at(net.net, 3),
    },
    wallFlash: { left: net.wallFlash.left, right: net.wallFlash.right },
    floorFlash: { side: net.floorFlash.side, alpha: net.floorFlash.alpha },
    ai: { left: createAIState(), right: createAIState() },
  };
}

export function encodeMessage(message: ClientMessage | ServerMessage): string {
  return JSON.stringify(message);
}

// ---------------------------------------------------------------------------
// Validation

class Invalid extends Error {}

function rec(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Invalid();
  }
  // UNSAFE-CAST(json): narrowed to a non-null, non-array object just above.
  return value as Record<string, unknown>;
}

function num(o: Record<string, unknown>, key: string): number {
  const v = o[key];
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Invalid();
  // Re-box as a plain number: values straight out of JSON.parse have no
  // shape the AOT compiler can see, and they flow into the per-tick loop.
  return Number(v);
}

function int(o: Record<string, unknown>, key: string): number {
  const v = num(o, key);
  if (!Number.isSafeInteger(v)) throw new Invalid();
  return v;
}

function str(o: Record<string, unknown>, key: string, maxLen: number): string {
  const v = o[key];
  if (typeof v !== "string" || v.length > maxLen) throw new Invalid();
  return String(v);
}

function isSide(v: unknown): v is Side {
  return v === "left" || v === "right";
}

function side(o: Record<string, unknown>, key: string): Side {
  const v = o[key];
  if (!isSide(v)) throw new Invalid();
  return v;
}

function sideOrNull(o: Record<string, unknown>, key: string): Side | null {
  const v = o[key];
  if (v === null) return null;
  if (!isSide(v)) throw new Invalid();
  return v;
}

function numArray(value: unknown, min: number, max: number): number[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new Invalid();
  }
  const out: number[] = [];
  for (const v of value) {
    if (typeof v !== "number" || !Number.isFinite(v)) throw new Invalid();
    out.push(v);
  }
  return out;
}

function sidePair<T>(
  value: unknown,
  read: (o: Record<string, unknown>, key: Side) => T,
): Record<Side, T> {
  const o = rec(value);
  return { left: read(o, "left"), right: read(o, "right") };
}

function phase(o: Record<string, unknown>, key: string): Phase {
  const v = o[key];
  if (v === "serve" || v === "rally" || v === "scored" || v === "over") {
    return v;
  }
  throw new Invalid();
}

function roomPhase(o: Record<string, unknown>, key: string): RoomPhase {
  const v = o[key];
  if (v === "waiting" || v === "playing" || v === "gameover") return v;
  throw new Invalid();
}

function players(value: unknown): PlayerInfo[] {
  if (!Array.isArray(value) || value.length > 2) throw new Invalid();
  return value.map((p) => {
    const o = rec(p);
    return { seat: side(o, "seat"), name: str(o, "name", 64) };
  });
}

function readNetSim(value: unknown): NetSim {
  const o = rec(value);
  const ff = rec(o["floorFlash"]);
  const controlLen = 3 + CONTROL_HISTORY * 2;
  return {
    tick: int(o, "tick"),
    winScore: int(o, "winScore"),
    phase: phase(o, "phase"),
    phaseTimer: num(o, "phaseTimer"),
    server: side(o, "server"),
    lastScorer: side(o, "lastScorer"),
    lastSideHit: sideOrNull(o, "lastSideHit"),
    winner: sideOrNull(o, "winner"),
    scores: sidePair(o["scores"], int),
    rallyCrossings: int(o, "rallyCrossings"),
    touches: int(o, "touches"),
    hitstop: num(o, "hitstop"),
    startTicks: int(o, "startTicks"),
    possessionSide: side(o, "possessionSide"),
    possessionTicks: int(o, "possessionTicks"),
    ball: numArray(o["ball"], 14, 14),
    strikers: sidePair(o["strikers"], (s, k) => numArray(s[k], 10, 10)),
    controls: sidePair(o["controls"], (s, k) => numArray(s[k], 3, controlLen)),
    net: numArray(o["net"], 4, 4),
    wallFlash: sidePair(o["wallFlash"], num),
    floorFlash: { side: sideOrNull(ff, "side"), alpha: num(ff, "alpha") },
  };
}

function readEvent(value: unknown): SimEvent {
  const o = rec(value);
  switch (o["kind"]) {
    case "hit":
      return {
        kind: "hit",
        side: side(o, "side"),
        intensity: num(o, "intensity"),
        x: num(o, "x"),
        y: num(o, "y"),
        nx: num(o, "nx"),
        ny: num(o, "ny"),
        touches: int(o, "touches"),
        power: o["power"] === true,
      };
    case "dash":
      return {
        kind: "dash",
        side: side(o, "side"),
        x: num(o, "x"),
        y: num(o, "y"),
        dx: num(o, "dx"),
        dy: num(o, "dy"),
      };
    case "net":
      return { kind: "net", intensity: num(o, "intensity"), y: num(o, "y") };
    case "wall":
      return {
        kind: "wall",
        side: side(o, "side"),
        intensity: num(o, "intensity"),
        y: num(o, "y"),
      };
    case "floor":
      return { kind: "floor", intensity: num(o, "intensity"), x: num(o, "x") };
    case "score": {
      const reason = o["reason"];
      if (reason !== "floor" && reason !== "stall") throw new Invalid();
      return {
        kind: "score",
        scorer: side(o, "scorer"),
        reason,
        x: num(o, "x"),
      };
    }
    case "serve":
      return { kind: "serve", server: side(o, "server") };
    case "matchOver":
      return { kind: "matchOver", winner: side(o, "winner") };
    default:
      throw new Invalid();
  }
}

function parseJson(raw: string): Record<string, unknown> | null {
  try {
    return rec(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Validate an untrusted client message; null if malformed or oversized. */
export function parseClientMessage(raw: string): ClientMessage | null {
  if (raw.length > MAX_CLIENT_MESSAGE_BYTES) return null;
  const o = parseJson(raw);
  if (!o) return null;
  try {
    switch (o["type"]) {
      case "input": {
        const seq = int(o, "seq");
        if (seq < 0) return null;
        // Anything far off-court is clamped here; the simulation clamps the
        // target again to the sender's own half.
        const x = Math.max(-200, Math.min(WORLD_W + 200, num(o, "x")));
        const y = Math.max(-200, Math.min(WORLD_H + 200, num(o, "y")));
        // Optional so a client without the power push still works.
        const power = o["power"] === true;
        return { type: "input", seq, x, y, power };
      }
      case "rematch":
        return { type: "rematch" };
      case "ping":
        return { type: "ping", t: num(o, "t") };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** Validate a server message; null if malformed. */
export function parseServerMessage(raw: string): ServerMessage | null {
  const o = parseJson(raw);
  if (!o) return null;
  try {
    switch (o["type"]) {
      case "welcome":
        return {
          type: "welcome",
          roomCode: str(o, "roomCode", 16),
          seat: side(o, "seat"),
          phase: roomPhase(o, "phase"),
          players: players(o["players"]),
        };
      case "room": {
        const votes = o["rematchVotes"];
        if (!Array.isArray(votes) || !votes.every(isSide)) return null;
        return {
          type: "room",
          phase: roomPhase(o, "phase"),
          players: players(o["players"]),
          rematchVotes: votes,
        };
      }
      case "snapshot": {
        const events = o["events"];
        if (!Array.isArray(events) || events.length > 256) return null;
        return {
          type: "snapshot",
          ack: sidePair(o["ack"], int),
          buffered: sidePair(o["buffered"], int),
          state: readNetSim(o["state"]),
          events: events.map(readEvent),
        };
      }
      case "pong":
        return {
          type: "pong",
          t: num(o, "t"),
          serverTime: num(o, "serverTime"),
        };
      case "error":
        return {
          type: "error",
          code: str(o, "code", 64),
          message: str(o, "message", 256),
        };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Sanitizers shared by every host

export function sanitizeRoomCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return null;
  return code;
}

/**
 * Normalize a display name: strips control, format (bidi overrides,
 * zero-width) and combining-mark floods, collapses whitespace, caps length.
 */
export function sanitizePlayerName(
  raw: string | null | undefined,
  fallback: string,
): string {
  const cleaned = (raw ?? "")
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/gu, "")
    .replace(/(\p{M}{2})\p{M}+/gu, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const capped = Array.from(cleaned).slice(0, 20).join("").trim();
  return capped.length > 0 ? capped : fallback;
}
