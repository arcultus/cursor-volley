import { FIXED_DT, WORLD_W } from "./constants.ts";
import { createInitialState, startNewMatch, stepPhysics } from "./physics.ts";
import { sideToSeat, snapshotGameState } from "./protocol.ts";
import type {
  ClientMessage,
  GameEvent,
  PlayerInfo,
  RoomPhase,
  Seat,
  ServerMessage,
} from "./protocol.ts";
import type { GameState, PointerState, SimulationCallbacks } from "./types.ts";

/**
 * Abstracted event broker between RoomEngine and the host transport layer.
 * Implemented by Bun.serve WebSockets or Cloudflare Workers Durable Object
 * WebSockets.
 */
export interface RoomBroker {
  send(peerId: string, message: ServerMessage): void;
  broadcast(message: ServerMessage): void;
}

/**
 * Persisted room summary stored by the host adapter (in-memory on Bun,
 * Durable Object storage on Cloudflare Workers).
 */
export interface RoomSummary {
  readonly code: string;
  readonly phase: RoomPhase;
  readonly playerCount: number;
  readonly updatedAt: number;
  readonly scores: { readonly left: number; readonly right: number };
}

export interface RoomStorage {
  saveSummary(summary: RoomSummary): void;
}

export interface RoomEngineOptions {
  readonly code: string;
  readonly broker: RoomBroker;
  readonly storage?: RoomStorage;
  /** How many physics ticks between state snapshots (default 1 = 60Hz, 2 = 30Hz). */
  readonly snapshotEveryTicks?: number;
}

interface SeatSlot {
  peerId: string;
  name: string;
  lastSeq: number;
}

export type JoinResult =
  | { readonly ok: true; readonly seat: Seat }
  | { readonly ok: false; readonly code: string; readonly message: string };

const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateRoomCode(length = 6): string {
  let code = "";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < length; i++) {
    const byte = bytes[i] ?? 0;
    code += ROOM_CODE_ALPHABET.charAt(byte % ROOM_CODE_ALPHABET.length);
  }
  return code;
}

/**
 * Backend-agnostic authoritative 1v1 room controller.
 * Contains no runtime globals (no timers, no Bun/CF/DOM APIs): the host drives
 * simulation by calling `tick(nowMs)` on its own schedule.
 */
export class RoomEngine {
  readonly code: string;
  private readonly broker: RoomBroker;
  private readonly storage: RoomStorage | undefined;
  private readonly snapshotEveryTicks: number;
  private readonly state: GameState = createInitialState();
  private readonly rightPointer: PointerState = {
    inside: false,
    rawX: WORLD_W - 180,
    rawY: 485,
    clampedOutOfBounds: false,
    samples: [],
  };
  private readonly seats: { left: SeatSlot | null; right: SeatSlot | null } = {
    left: null,
    right: null,
  };
  private readonly rematchVotes = new Set<Seat>();
  private readonly callbacks: SimulationCallbacks;

  private roomPhase: RoomPhase = "waiting";
  private lastTickMs: number | null = null;
  private accumulator = 0;
  private tickCount = 0;
  private lastActivityMs = 0;

  constructor(options: RoomEngineOptions) {
    this.code = options.code;
    this.broker = options.broker;
    this.storage = options.storage;
    this.snapshotEveryTicks = Math.max(1, options.snapshotEveryTicks ?? 1);

    this.callbacks = {
      onScore: (scorer, st) => {
        this.emitEvent({
          kind: "score",
          scorer: sideToSeat(scorer),
          x: st.ball.x,
        });
        this.persistSummary(this.lastActivityMs);
      },
      onMatchOver: (winner, st) => {
        this.roomPhase = "gameover";
        this.rematchVotes.clear();
        this.emitEvent({
          kind: "matchOver",
          winner: sideToSeat(winner),
          leftScore: st.scores.player,
          rightScore: st.scores.bot,
        });
        this.broadcastRoomState();
        this.persistSummary(this.lastActivityMs);
      },
      onHitSound: (intensity, isPlayer) => {
        this.emitEvent({
          kind: "hit",
          seat: isPlayer ? "left" : "right",
          intensity,
          x: this.state.ball.x,
          y: this.state.ball.y,
        });
      },
      onNetSound: (intensity) => {
        this.emitEvent({ kind: "net", intensity });
      },
      onWallSound: (intensity) => {
        this.emitEvent({ kind: "wall", intensity });
      },
      onFloorSound: (intensity) => {
        this.emitEvent({ kind: "floor", intensity });
      },
    };
  }

  get phase(): RoomPhase {
    return this.roomPhase;
  }

  get playerCount(): number {
    return (this.seats.left ? 1 : 0) + (this.seats.right ? 1 : 0);
  }

  get isEmpty(): boolean {
    return this.playerCount === 0;
  }

  get lastActiveAt(): number {
    return this.lastActivityMs;
  }

  getSummary(nowMs = this.lastActivityMs): RoomSummary {
    return {
      code: this.code,
      phase: this.roomPhase,
      playerCount: this.playerCount,
      updatedAt: nowMs,
      scores: {
        left: this.state.scores.player,
        right: this.state.scores.bot,
      },
    };
  }

  getPlayers(): PlayerInfo[] {
    const players: PlayerInfo[] = [];
    if (this.seats.left) {
      players.push({
        id: this.seats.left.peerId,
        seat: "left",
        name: this.seats.left.name,
        connected: true,
      });
    }
    if (this.seats.right) {
      players.push({
        id: this.seats.right.peerId,
        seat: "right",
        name: this.seats.right.name,
        connected: true,
      });
    }
    return players;
  }

  join(peerId: string, name: string, nowMs: number): JoinResult {
    this.lastActivityMs = nowMs;

    let seat: Seat | null = null;
    if (!this.seats.left) seat = "left";
    else if (!this.seats.right) seat = "right";

    if (!seat) {
      return {
        ok: false,
        code: "room_full",
        message: "Room is already full (2/2).",
      };
    }

    this.seats[seat] = {
      peerId,
      name,
      lastSeq: -1,
    };

    const startingMatch = Boolean(this.seats.left && this.seats.right);
    if (startingMatch) {
      this.startMatch(nowMs);
    } else {
      this.roomPhase = "waiting";
    }

    this.broker.send(peerId, {
      type: "welcome",
      roomCode: this.code,
      seat,
      peerId,
      phase: this.roomPhase,
      players: this.getPlayers(),
    });

    this.broadcastRoomState();
    if (startingMatch) {
      this.broadcastSnapshot(nowMs);
    }
    this.persistSummary(nowMs);

    return { ok: true, seat };
  }

  leave(peerId: string, nowMs: number): void {
    this.lastActivityMs = nowMs;
    const seat = this.findSeat(peerId);
    if (!seat) return;

    this.seats[seat] = null;
    this.rematchVotes.delete(seat);

    if (this.roomPhase !== "waiting") {
      this.roomPhase = "waiting";
      this.state.mode = "title";
      this.lastTickMs = null;
      this.accumulator = 0;
    }

    this.broadcastRoomState();
    this.persistSummary(nowMs);
  }

  handleMessage(peerId: string, message: ClientMessage, nowMs: number): void {
    this.lastActivityMs = nowMs;
    const seat = this.findSeat(peerId);
    if (!seat) return;
    const slot = this.seats[seat];
    if (!slot) return;

    if (message.type === "ping") {
      this.broker.send(peerId, {
        type: "pong",
        t: message.t,
        serverTime: nowMs,
      });
      return;
    }

    if (message.type === "rematch") {
      if (this.roomPhase !== "gameover") return;
      this.rematchVotes.add(seat);
      if (this.seats.left && this.seats.right && this.rematchVotes.size === 2) {
        this.startMatch(nowMs);
        this.broadcastRoomState();
        this.broadcastSnapshot(nowMs);
      } else {
        this.broadcastRoomState();
      }
      return;
    }

    // Input message: ignore stale sequence numbers and store pointer sample.
    if (message.seq <= slot.lastSeq) return;
    slot.lastSeq = message.seq;

    const pointer = seat === "left" ? this.state.pointer : this.rightPointer;
    pointer.inside = true;
    pointer.rawX = message.x;
    pointer.rawY = message.y;
    pointer.samples.push({
      x: message.x,
      y: message.y,
      t: this.state.worldTime,
    });
    if (pointer.samples.length > 16) pointer.samples.shift();
  }

  /** Advance the simulation to `nowMs` using a fixed-timestep accumulator. */
  tick(nowMs: number): boolean {
    if (this.roomPhase !== "playing") {
      this.lastTickMs = null;
      return false;
    }

    if (this.lastTickMs === null) {
      this.lastTickMs = nowMs;
      return false;
    }

    const elapsedSec = Math.min(
      Math.max((nowMs - this.lastTickMs) / 1000, 0),
      0.1,
    );
    this.lastTickMs = nowMs;
    this.accumulator += elapsedSec;

    let stepped = false;
    while (this.accumulator >= FIXED_DT && this.roomPhase === "playing") {
      this.accumulator -= FIXED_DT;
      this.state.worldTime += FIXED_DT;
      stepPhysics(this.state, FIXED_DT, this.callbacks, this.rightPointer);
      this.tickCount += 1;
      stepped = true;

      if (this.tickCount % this.snapshotEveryTicks === 0) {
        this.broadcastSnapshot(nowMs);
      }
    }

    return stepped;
  }

  private startMatch(nowMs: number): void {
    this.roomPhase = "playing";
    this.rematchVotes.clear();
    this.rightPointer.samples.length = 0;
    this.rightPointer.inside = false;
    startNewMatch(this.state, this.callbacks);
    this.rightPointer.rawX = this.state.bot.x;
    this.rightPointer.rawY = this.state.bot.y;
    this.lastTickMs = nowMs;
    this.accumulator = 0;
    this.persistSummary(nowMs);
  }

  private findSeat(peerId: string): Seat | null {
    if (this.seats.left?.peerId === peerId) return "left";
    if (this.seats.right?.peerId === peerId) return "right";
    return null;
  }

  private emitEvent(event: GameEvent): void {
    this.broker.broadcast({ type: "event", event });
  }

  private broadcastRoomState(): void {
    this.broker.broadcast({
      type: "room",
      phase: this.roomPhase,
      players: this.getPlayers(),
      rematchVotes: Array.from(this.rematchVotes),
    });
  }

  private broadcastSnapshot(nowMs: number): void {
    this.broker.broadcast({
      type: "snapshot",
      tick: this.tickCount,
      serverTime: nowMs,
      state: snapshotGameState(this.state),
    });
  }

  private persistSummary(nowMs: number): void {
    this.storage?.saveSummary(this.getSummary(nowMs));
  }
}
