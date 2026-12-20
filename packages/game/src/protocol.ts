import { WORLD_H, WORLD_W } from "./constants.ts";
import type { GameState, Phase, Side } from "./types.ts";

export type Seat = "left" | "right";
export type RoomPhase = "waiting" | "playing" | "gameover";

export interface PlayerInfo {
  readonly id: string;
  readonly seat: Seat;
  readonly name: string;
  readonly connected: boolean;
}

export interface NetBallSnapshot {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly spin: number;
  readonly angle: number;
  readonly squash: number;
  readonly squashAngle: number;
}

export interface NetStrikerSnapshot {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly hitFlash: number;
  readonly hitPulse: number;
}

export interface NetNetSpringSnapshot {
  readonly offset: number;
  readonly vel: number;
  readonly hitY: number;
  readonly flash: number;
}

export interface NetStateSnapshot {
  readonly phase: Phase;
  readonly server: Seat;
  readonly scores: { readonly left: number; readonly right: number };
  readonly lastScorer: Seat;
  readonly rallyCrossings: number;
  readonly leftTouches: number;
  readonly worldTime: number;
  readonly ball: NetBallSnapshot;
  readonly left: NetStrikerSnapshot;
  readonly right: NetStrikerSnapshot;
  readonly netSpring: NetNetSpringSnapshot;
  readonly wallFlash: { readonly left: number; readonly right: number };
  readonly floorFlash: {
    readonly side: "left" | "right" | null;
    readonly alpha: number;
  };
}

export type GameEvent =
  | {
      readonly kind: "hit";
      readonly seat: Seat;
      readonly intensity: number;
      readonly x: number;
      readonly y: number;
    }
  | { readonly kind: "net"; readonly intensity: number }
  | { readonly kind: "wall"; readonly intensity: number }
  | { readonly kind: "floor"; readonly intensity: number }
  | { readonly kind: "score"; readonly scorer: Seat; readonly x: number }
  | {
      readonly kind: "matchOver";
      readonly winner: Seat;
      readonly leftScore: number;
      readonly rightScore: number;
    };

export type ClientMessage =
  | {
      readonly type: "input";
      readonly seq: number;
      readonly x: number;
      readonly y: number;
    }
  | { readonly type: "rematch" }
  | { readonly type: "ping"; readonly t: number };

export type ServerMessage =
  | {
      readonly type: "welcome";
      readonly roomCode: string;
      readonly seat: Seat;
      readonly peerId: string;
      readonly phase: RoomPhase;
      readonly players: readonly PlayerInfo[];
    }
  | {
      readonly type: "room";
      readonly phase: RoomPhase;
      readonly players: readonly PlayerInfo[];
      readonly rematchVotes: readonly Seat[];
    }
  | {
      readonly type: "snapshot";
      readonly tick: number;
      readonly serverTime: number;
      readonly state: NetStateSnapshot;
    }
  | { readonly type: "event"; readonly event: GameEvent }
  | { readonly type: "pong"; readonly t: number; readonly serverTime: number }
  | { readonly type: "error"; readonly code: string; readonly message: string };

export function sideToSeat(side: Side): Seat {
  return side === "player" ? "left" : "right";
}

export function seatToSide(seat: Seat): Side {
  return seat === "left" ? "player" : "bot";
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function snapshotGameState(state: GameState): NetStateSnapshot {
  return {
    phase: state.phase,
    server: sideToSeat(state.server),
    scores: {
      left: state.scores.player,
      right: state.scores.bot,
    },
    lastScorer: sideToSeat(state.lastScorer),
    rallyCrossings: state.rallyCrossings,
    leftTouches: state.playerTouches,
    worldTime: round2(state.worldTime),
    ball: {
      x: round2(state.ball.x),
      y: round2(state.ball.y),
      vx: round2(state.ball.vx),
      vy: round2(state.ball.vy),
      spin: round2(state.ball.spin),
      angle: round2(state.ball.angle),
      squash: round2(state.ball.squash),
      squashAngle: round2(state.ball.squashAngle),
    },
    left: {
      x: round2(state.player.x),
      y: round2(state.player.y),
      vx: round2(state.player.vx),
      vy: round2(state.player.vy),
      hitFlash: round2(state.player.hitFlash),
      hitPulse: round2(state.player.hitPulse),
    },
    right: {
      x: round2(state.bot.x),
      y: round2(state.bot.y),
      vx: round2(state.bot.vx),
      vy: round2(state.bot.vy),
      hitFlash: round2(state.bot.hitFlash),
      hitPulse: round2(state.bot.hitPulse),
    },
    netSpring: {
      offset: round2(state.netSpring.offset),
      vel: round2(state.netSpring.vel),
      hitY: round2(state.netSpring.hitY),
      flash: round2(state.netSpring.flash),
    },
    wallFlash: {
      left: round2(state.wallFlash.left),
      right: round2(state.wallFlash.right),
    },
    floorFlash: {
      side: state.floorFlash.side,
      alpha: round2(state.floorFlash.alpha),
    },
  };
}

export function applyNetSnapshot(
  state: GameState,
  snap: NetStateSnapshot,
): void {
  state.phase = snap.phase;
  state.server = seatToSide(snap.server);
  state.scores.player = snap.scores.left;
  state.scores.bot = snap.scores.right;
  state.lastScorer = seatToSide(snap.lastScorer);
  state.rallyCrossings = snap.rallyCrossings;
  state.playerTouches = snap.leftTouches;
  state.worldTime = snap.worldTime;

  state.ball.x = snap.ball.x;
  state.ball.y = snap.ball.y;
  state.ball.vx = snap.ball.vx;
  state.ball.vy = snap.ball.vy;
  state.ball.spin = snap.ball.spin;
  state.ball.angle = snap.ball.angle;
  state.ball.squash = snap.ball.squash;
  state.ball.squashAngle = snap.ball.squashAngle;

  state.player.x = snap.left.x;
  state.player.y = snap.left.y;
  state.player.vx = snap.left.vx;
  state.player.vy = snap.left.vy;
  state.player.hitFlash = snap.left.hitFlash;
  state.player.hitPulse = snap.left.hitPulse;

  state.bot.x = snap.right.x;
  state.bot.y = snap.right.y;
  state.bot.vx = snap.right.vx;
  state.bot.vy = snap.right.vy;
  state.bot.hitFlash = snap.right.hitFlash;
  state.bot.hitPulse = snap.right.hitPulse;

  state.netSpring.offset = snap.netSpring.offset;
  state.netSpring.vel = snap.netSpring.vel;
  state.netSpring.hitY = snap.netSpring.hitY;
  state.netSpring.flash = snap.netSpring.flash;

  state.wallFlash.left = snap.wallFlash.left;
  state.wallFlash.right = snap.wallFlash.right;
  state.floorFlash.side = snap.floorFlash.side;
  state.floorFlash.alpha = snap.floorFlash.alpha;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isSeat(value: unknown): value is Seat {
  return value === "left" || value === "right";
}

function isPhase(value: unknown): value is Phase {
  return value === "serve" || value === "rally" || value === "scored";
}

function isRoomPhase(value: unknown): value is RoomPhase {
  return value === "waiting" || value === "playing" || value === "gameover";
}

function isPlayerInfo(value: unknown): value is PlayerInfo {
  if (!isRecord(value)) return false;
  return (
    typeof value["id"] === "string" &&
    isSeat(value["seat"]) &&
    typeof value["name"] === "string" &&
    typeof value["connected"] === "boolean"
  );
}

export function sanitizeRoomCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return null;
  return code;
}

export function sanitizePlayerName(
  raw: string | null | undefined,
  fallback: string,
): string {
  const trimmed = (raw ?? "").trim().replace(/\s+/g, " ").slice(0, 20);
  return trimmed.length > 0 ? trimmed : fallback;
}

export function parseClientMessage(raw: string): ClientMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const type = parsed["type"];

  if (type === "input") {
    const seq = parsed["seq"];
    const x = parsed["x"];
    const y = parsed["y"];
    if (!isFiniteNumber(seq) || !isFiniteNumber(x) || !isFiniteNumber(y)) {
      return null;
    }
    const clampedX = Math.max(-200, Math.min(WORLD_W + 200, x));
    const clampedY = Math.max(-200, Math.min(WORLD_H + 200, y));
    return { type: "input", seq, x: clampedX, y: clampedY };
  }

  if (type === "rematch") {
    return { type: "rematch" };
  }

  if (type === "ping" && isFiniteNumber(parsed["t"])) {
    return { type: "ping", t: parsed["t"] };
  }

  return null;
}

function parseNetStateSnapshot(value: unknown): NetStateSnapshot | null {
  if (!isRecord(value)) return null;
  const phase = value["phase"];
  const server = value["server"];
  const lastScorer = value["lastScorer"];
  const scores = value["scores"];
  const ball = value["ball"];
  const left = value["left"];
  const right = value["right"];
  const netSpring = value["netSpring"];
  const wallFlash = value["wallFlash"];
  const floorFlash = value["floorFlash"];

  if (
    !isPhase(phase) ||
    !isSeat(server) ||
    !isSeat(lastScorer) ||
    !isFiniteNumber(value["rallyCrossings"]) ||
    !isFiniteNumber(value["leftTouches"]) ||
    !isFiniteNumber(value["worldTime"]) ||
    !isRecord(scores) ||
    !isFiniteNumber(scores["left"]) ||
    !isFiniteNumber(scores["right"]) ||
    !isRecord(ball) ||
    !isFiniteNumber(ball["x"]) ||
    !isFiniteNumber(ball["y"]) ||
    !isFiniteNumber(ball["vx"]) ||
    !isFiniteNumber(ball["vy"]) ||
    !isFiniteNumber(ball["spin"]) ||
    !isFiniteNumber(ball["angle"]) ||
    !isFiniteNumber(ball["squash"]) ||
    !isFiniteNumber(ball["squashAngle"]) ||
    !isRecord(left) ||
    !isFiniteNumber(left["x"]) ||
    !isFiniteNumber(left["y"]) ||
    !isFiniteNumber(left["vx"]) ||
    !isFiniteNumber(left["vy"]) ||
    !isFiniteNumber(left["hitFlash"]) ||
    !isFiniteNumber(left["hitPulse"]) ||
    !isRecord(right) ||
    !isFiniteNumber(right["x"]) ||
    !isFiniteNumber(right["y"]) ||
    !isFiniteNumber(right["vx"]) ||
    !isFiniteNumber(right["vy"]) ||
    !isFiniteNumber(right["hitFlash"]) ||
    !isFiniteNumber(right["hitPulse"]) ||
    !isRecord(netSpring) ||
    !isFiniteNumber(netSpring["offset"]) ||
    !isFiniteNumber(netSpring["vel"]) ||
    !isFiniteNumber(netSpring["hitY"]) ||
    !isFiniteNumber(netSpring["flash"]) ||
    !isRecord(wallFlash) ||
    !isFiniteNumber(wallFlash["left"]) ||
    !isFiniteNumber(wallFlash["right"]) ||
    !isRecord(floorFlash) ||
    !isFiniteNumber(floorFlash["alpha"])
  ) {
    return null;
  }

  const floorSide = floorFlash["side"];
  if (floorSide !== null && floorSide !== "left" && floorSide !== "right") {
    return null;
  }

  return {
    phase,
    server,
    scores: { left: scores["left"], right: scores["right"] },
    lastScorer,
    rallyCrossings: value["rallyCrossings"],
    leftTouches: value["leftTouches"],
    worldTime: value["worldTime"],
    ball: {
      x: ball["x"],
      y: ball["y"],
      vx: ball["vx"],
      vy: ball["vy"],
      spin: ball["spin"],
      angle: ball["angle"],
      squash: ball["squash"],
      squashAngle: ball["squashAngle"],
    },
    left: {
      x: left["x"],
      y: left["y"],
      vx: left["vx"],
      vy: left["vy"],
      hitFlash: left["hitFlash"],
      hitPulse: left["hitPulse"],
    },
    right: {
      x: right["x"],
      y: right["y"],
      vx: right["vx"],
      vy: right["vy"],
      hitFlash: right["hitFlash"],
      hitPulse: right["hitPulse"],
    },
    netSpring: {
      offset: netSpring["offset"],
      vel: netSpring["vel"],
      hitY: netSpring["hitY"],
      flash: netSpring["flash"],
    },
    wallFlash: {
      left: wallFlash["left"],
      right: wallFlash["right"],
    },
    floorFlash: {
      side: floorSide,
      alpha: floorFlash["alpha"],
    },
  };
}

function parseGameEvent(value: unknown): GameEvent | null {
  if (!isRecord(value)) return null;
  const kind = value["kind"];
  if (
    kind === "hit" &&
    isSeat(value["seat"]) &&
    isFiniteNumber(value["intensity"]) &&
    isFiniteNumber(value["x"]) &&
    isFiniteNumber(value["y"])
  ) {
    return {
      kind,
      seat: value["seat"],
      intensity: value["intensity"],
      x: value["x"],
      y: value["y"],
    };
  }
  if (
    (kind === "net" || kind === "wall" || kind === "floor") &&
    isFiniteNumber(value["intensity"])
  ) {
    return { kind, intensity: value["intensity"] };
  }
  if (
    kind === "score" &&
    isSeat(value["scorer"]) &&
    isFiniteNumber(value["x"])
  ) {
    return { kind, scorer: value["scorer"], x: value["x"] };
  }
  if (
    kind === "matchOver" &&
    isSeat(value["winner"]) &&
    isFiniteNumber(value["leftScore"]) &&
    isFiniteNumber(value["rightScore"])
  ) {
    return {
      kind,
      winner: value["winner"],
      leftScore: value["leftScore"],
      rightScore: value["rightScore"],
    };
  }
  return null;
}

export function parseServerMessage(raw: string): ServerMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const type = parsed["type"];

  if (
    type === "welcome" &&
    typeof parsed["roomCode"] === "string" &&
    isSeat(parsed["seat"]) &&
    typeof parsed["peerId"] === "string" &&
    isRoomPhase(parsed["phase"]) &&
    Array.isArray(parsed["players"]) &&
    parsed["players"].every(isPlayerInfo)
  ) {
    return {
      type: "welcome",
      roomCode: parsed["roomCode"],
      seat: parsed["seat"],
      peerId: parsed["peerId"],
      phase: parsed["phase"],
      players: parsed["players"],
    };
  }

  if (
    type === "room" &&
    isRoomPhase(parsed["phase"]) &&
    Array.isArray(parsed["players"]) &&
    parsed["players"].every(isPlayerInfo) &&
    Array.isArray(parsed["rematchVotes"]) &&
    parsed["rematchVotes"].every(isSeat)
  ) {
    return {
      type: "room",
      phase: parsed["phase"],
      players: parsed["players"],
      rematchVotes: parsed["rematchVotes"],
    };
  }

  if (
    type === "snapshot" &&
    isFiniteNumber(parsed["tick"]) &&
    isFiniteNumber(parsed["serverTime"])
  ) {
    const state = parseNetStateSnapshot(parsed["state"]);
    if (!state) return null;
    return {
      type: "snapshot",
      tick: parsed["tick"],
      serverTime: parsed["serverTime"],
      state,
    };
  }

  if (type === "event") {
    const event = parseGameEvent(parsed["event"]);
    if (!event) return null;
    return { type: "event", event };
  }

  if (
    type === "pong" &&
    isFiniteNumber(parsed["t"]) &&
    isFiniteNumber(parsed["serverTime"])
  ) {
    return { type: "pong", t: parsed["t"], serverTime: parsed["serverTime"] };
  }

  if (
    type === "error" &&
    typeof parsed["code"] === "string" &&
    typeof parsed["message"] === "string"
  ) {
    return { type: "error", code: parsed["code"], message: parsed["message"] };
  }

  return null;
}

export function encodeMessage(message: ClientMessage | ServerMessage): string {
  return JSON.stringify(message);
}
