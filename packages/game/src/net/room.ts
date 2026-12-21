import { FIXED_DT } from "../constants.ts";
import { ofSide } from "../sim/helpers.ts";
import { createSimState, startMatch, stepPhysics } from "../sim/physics.ts";
import { MatchStatsTracker } from "../sim/stats.ts";
import type { PlayerStats } from "../sim/stats.ts";
import { encodeSim } from "./protocol.ts";
import type {
  ClientMessage,
  PlayerInfo,
  RoomPhase,
  ServerMessage,
} from "./protocol.ts";
import type { Side, SimEvent, SimState } from "../types.ts";

/**
 * Event broker between a {@link RoomEngine} and the host transport (Bun
 * WebSockets in `apps/server`).
 */
export interface RoomBroker {
  send(peerId: string, message: ServerMessage): void;
  broadcast(message: ServerMessage): void;
}

/** Persisted room summary (in memory on the Bun server). */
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

export interface MatchCompleteInfo {
  readonly winner: Side;
  readonly scores: Readonly<Record<Side, number>>;
  readonly leftPeerId: string | null;
  readonly rightPeerId: string | null;
  readonly leftName: string;
  readonly rightName: string;
  readonly leftStats: PlayerStats;
  readonly rightStats: PlayerStats;
  readonly longestRally: number;
  readonly durationSeconds: number;
}

export interface RoomEngineOptions {
  readonly code: string;
  readonly broker: RoomBroker;
  readonly storage?: RoomStorage;
  /** Creation time; empty rooms expire relative to their last activity. */
  readonly nowMs?: number;
  /** Physics ticks between snapshots (default 1 = every tick). */
  readonly snapshotEveryTicks?: number;
  /** Called once when an online match finishes with authoritative stats. */
  readonly onMatchComplete?: (info: MatchCompleteInfo) => void;
}

/** Inputs a side may have queued; older ones are dropped beyond this. */
export const MAX_INPUT_QUEUE = 8;
/** Token bucket per connection: burst size and sustained messages/second. */
export const RATE_BURST = 120;
export const RATE_PER_SECOND = 80;
/** Most ticks simulated in one host callback (after a stall we drop time). */
const MAX_CATCH_UP_TICKS = 15;

interface QueuedInput {
  readonly seq: number;
  readonly x: number;
  readonly y: number;
  readonly power: boolean;
}

interface SeatSlot {
  readonly peerId: string;
  readonly name: string;
  lastSeq: number;
  ack: number;
  queue: QueuedInput[];
  heldX: number;
  heldY: number;
  heldPower: boolean;
  tokens: number;
  tokensAt: number;
}

export type JoinResult =
  | { readonly ok: true; readonly seat: Side }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * `drop`: message ignored (rate limited or not seated).
 * `kick`: sustained flooding; the host should close the connection.
 */
export type MessageResult = "ok" | "drop" | "kick";

const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateRoomCode(length = 6): string {
  // 256 is a multiple of 32, so `byte % 32` is unbiased.
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let code = "";
  for (const byte of bytes) {
    code += ROOM_CODE_ALPHABET.charAt(byte % ROOM_CODE_ALPHABET.length);
  }
  return code;
}

/**
 * Backend-agnostic authoritative 1v1 room. Holds no timers and uses no
 * runtime APIs: the host calls `tick(nowMs)` on its own schedule.
 *
 * Each side's inputs are queued and consumed exactly one per tick, and every
 * snapshot reports the last consumed `seq` per side. That one-input-per-tick
 * contract is what lets clients predict their own striker and replay
 * unacknowledged inputs on top of each authoritative snapshot.
 */
export class RoomEngine {
  readonly code: string;
  private readonly broker: RoomBroker;
  private readonly storage: RoomStorage | undefined;
  private readonly onMatchComplete:
    ((info: MatchCompleteInfo) => void) | undefined;
  private readonly snapshotEveryTicks: number;
  private readonly state: SimState = createSimState();
  private readonly stats = new MatchStatsTracker();
  private readonly seats: Record<Side, SeatSlot | null> = {
    left: null,
    right: null,
  };
  private readonly rematchVotes = new Set<Side>();
  private pendingEvents: SimEvent[] = [];
  private roomPhase: RoomPhase = "waiting";
  private lastTickMs: number | null = null;
  private accumulatorMs = 0;
  private lastActivityMs: number;

  constructor(options: RoomEngineOptions) {
    this.code = options.code;
    this.broker = options.broker;
    this.storage = options.storage;
    this.onMatchComplete = options.onMatchComplete;
    this.snapshotEveryTicks = Math.max(1, options.snapshotEveryTicks ?? 1);
    this.lastActivityMs = options.nowMs ?? 0;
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
      scores: { left: this.state.scores.left, right: this.state.scores.right },
    };
  }

  getPlayers(): PlayerInfo[] {
    const players: PlayerInfo[] = [];
    for (const seat of ["left", "right"] as const) {
      const slot = this.seatOf(seat);
      if (slot) players.push({ seat, name: slot.name });
    }
    return players;
  }

  join(peerId: string, name: string, nowMs: number): JoinResult {
    this.lastActivityMs = nowMs;
    const seat: Side | null = !this.seats.left
      ? "left"
      : !this.seats.right
        ? "right"
        : null;
    if (!seat) {
      return { ok: false, code: "room_full", message: "This room is full." };
    }

    const striker = ofSide(this.state.strikers, seat);
    this.setSeat(seat, {
      peerId,
      name,
      lastSeq: -1,
      ack: -1,
      queue: [],
      heldX: striker.x,
      heldY: striker.y,
      heldPower: false,
      tokens: RATE_BURST,
      tokensAt: nowMs,
    });

    const bothSeated = Boolean(this.seats.left && this.seats.right);
    if (bothSeated) this.beginMatch(nowMs);
    else this.roomPhase = "waiting";

    this.broker.send(peerId, {
      type: "welcome",
      roomCode: this.code,
      seat,
      phase: this.roomPhase,
      players: this.getPlayers(),
    });
    this.broadcastRoom();
    if (bothSeated) this.broadcastSnapshot();
    this.persist(nowMs);
    return { ok: true, seat };
  }

  leave(peerId: string, nowMs: number): void {
    this.lastActivityMs = nowMs;
    const seat = this.findSeat(peerId);
    if (!seat) return;
    this.setSeat(seat, null);
    this.rematchVotes.delete(seat);
    if (this.roomPhase !== "waiting") {
      this.roomPhase = "waiting";
      this.lastTickMs = null;
      this.accumulatorMs = 0;
    }
    this.broadcastRoom();
    this.persist(nowMs);
  }

  handleMessage(
    peerId: string,
    message: ClientMessage,
    nowMs: number,
  ): MessageResult {
    const seat = this.findSeat(peerId);
    if (!seat) return "drop";
    const slot = this.seatOf(seat);
    if (!slot) return "drop";
    this.lastActivityMs = nowMs;

    // Token bucket. Running into debt means sustained flooding.
    slot.tokens = Math.min(
      RATE_BURST,
      slot.tokens + ((nowMs - slot.tokensAt) / 1000) * RATE_PER_SECOND,
    );
    slot.tokensAt = nowMs;
    slot.tokens -= 1;
    if (slot.tokens < -RATE_BURST) return "kick";
    if (slot.tokens < 0) return "drop";

    switch (message.type) {
      case "ping":
        this.broker.send(peerId, {
          type: "pong",
          t: message.t,
          serverTime: nowMs,
        });
        return "ok";
      case "rematch":
        if (this.roomPhase !== "gameover") return "drop";
        this.rematchVotes.add(seat);
        if (
          this.seats.left &&
          this.seats.right &&
          this.rematchVotes.size === 2
        ) {
          this.beginMatch(nowMs);
          this.broadcastRoom();
          this.broadcastSnapshot();
        } else {
          this.broadcastRoom();
        }
        return "ok";
      case "input":
        if (message.seq <= slot.lastSeq) return "drop";
        slot.lastSeq = message.seq;
        slot.queue.push(message);
        if (slot.queue.length > MAX_INPUT_QUEUE) slot.queue.shift();
        return "ok";
    }
  }

  /** Advance the simulation to `nowMs`; returns true if any tick ran. */
  tick(nowMs: number): boolean {
    if (this.roomPhase !== "playing") {
      this.lastTickMs = null;
      return false;
    }
    if (this.lastTickMs === null) {
      this.lastTickMs = nowMs;
      return false;
    }
    const tickMs = FIXED_DT * 1000;
    this.accumulatorMs += Math.max(0, nowMs - this.lastTickMs);
    this.lastTickMs = nowMs;
    if (this.accumulatorMs > tickMs * MAX_CATCH_UP_TICKS) {
      this.accumulatorMs = tickMs * MAX_CATCH_UP_TICKS;
    }

    let stepped = false;
    // Epsilon: 1/60 s is not representable, so repeated adds would
    // otherwise occasionally leave a full tick stranded in the accumulator.
    while (
      this.accumulatorMs >= tickMs - 1e-6 &&
      this.roomPhase === "playing"
    ) {
      this.accumulatorMs = Math.max(0, this.accumulatorMs - tickMs);
      this.stepOnce();
      stepped = true;
    }
    return stepped;
  }

  /** Time until the next tick is due, for hosts that schedule precisely. */
  msUntilNextTick(): number {
    return Math.max(0, FIXED_DT * 1000 - this.accumulatorMs);
  }

  private stepOnce(): void {
    const left = this.consumeInput("left");
    const right = this.consumeInput("right");
    stepPhysics(
      this.state,
      {
        left: {
          kind: "pointer",
          x: left.heldX,
          y: left.heldY,
          power: left.heldPower,
        },
        right: {
          kind: "pointer",
          x: right.heldX,
          y: right.heldY,
          power: right.heldPower,
        },
      },
      (event) => {
        this.stats.onEvent(event, this.state);
        this.pendingEvents.push(event);
      },
    );
    this.stats.onTick(this.state);

    if (this.state.phase === "over") {
      this.roomPhase = "gameover";
      this.rematchVotes.clear();
      if (this.state.winner) {
        this.onMatchComplete?.({
          winner: this.state.winner,
          scores: {
            left: this.state.scores.left,
            right: this.state.scores.right,
          },
          leftPeerId: this.seats.left?.peerId ?? null,
          rightPeerId: this.seats.right?.peerId ?? null,
          leftName: this.seats.left?.name ?? "Player",
          rightName: this.seats.right?.name ?? "Player",
          leftStats: this.stats.sideStats("left"),
          rightStats: this.stats.sideStats("right"),
          longestRally: this.stats.longestRally,
          durationSeconds: this.stats.durationSeconds,
        });
      }
      this.broadcastSnapshot();
      this.broadcastRoom();
      this.persist(this.lastActivityMs);
      return;
    }
    if (this.state.tick % this.snapshotEveryTicks === 0) {
      this.broadcastSnapshot();
    }
  }

  private consumeInput(seat: Side): {
    heldX: number;
    heldY: number;
    heldPower: boolean;
  } {
    const slot = this.seatOf(seat);
    if (!slot) {
      const st = ofSide(this.state.strikers, seat);
      return { heldX: st.x, heldY: st.y, heldPower: false };
    }
    const next = slot.queue.shift();
    if (next) {
      slot.heldX = next.x;
      slot.heldY = next.y;
      slot.heldPower = next.power;
      slot.ack = next.seq;
    }
    // Queue empty: hold the last known cursor position for this tick.
    return slot;
  }

  private beginMatch(nowMs: number): void {
    this.roomPhase = "playing";
    this.rematchVotes.clear();
    this.stats.reset();
    startMatch(this.state, "left", (event) => {
      this.stats.onEvent(event, this.state);
      this.pendingEvents.push(event);
    });
    for (const seat of ["left", "right"] as const) {
      const slot = this.seatOf(seat);
      if (!slot) continue;
      slot.queue.length = 0;
      slot.heldX = ofSide(this.state.strikers, seat).x;
      slot.heldY = ofSide(this.state.strikers, seat).y;
      slot.heldPower = false;
    }
    this.lastTickMs = nowMs;
    this.accumulatorMs = 0;
    this.persist(nowMs);
  }

  private seatOf(side: Side): SeatSlot | null {
    return side === "left" ? this.seats.left : this.seats.right;
  }

  private setSeat(side: Side, slot: SeatSlot | null): void {
    if (side === "left") this.seats.left = slot;
    else this.seats.right = slot;
  }

  private findSeat(peerId: string): Side | null {
    if (this.seats.left?.peerId === peerId) return "left";
    if (this.seats.right?.peerId === peerId) return "right";
    return null;
  }

  private broadcastRoom(): void {
    this.broker.broadcast({
      type: "room",
      phase: this.roomPhase,
      players: this.getPlayers(),
      rematchVotes: Array.from(this.rematchVotes),
    });
  }

  private broadcastSnapshot(): void {
    const events = this.pendingEvents;
    this.pendingEvents = [];
    this.broker.broadcast({
      type: "snapshot",
      ack: {
        left: this.seats.left?.ack ?? -1,
        right: this.seats.right?.ack ?? -1,
      },
      buffered: {
        left: this.seats.left?.queue.length ?? 0,
        right: this.seats.right?.queue.length ?? 0,
      },
      state: encodeSim(this.state),
      events,
    });
  }

  private persist(nowMs: number): void {
    this.storage?.saveSummary(this.getSummary(nowMs));
  }
}
