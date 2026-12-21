import { FIXED_DT } from "../constants.ts";
import { opposite } from "../sim/helpers.ts";
import { stepPhysics } from "../sim/physics.ts";
import { decodeSim } from "./protocol.ts";
import type { ClientMessage, SnapshotMessage } from "./protocol.ts";
import type { EmitEvent, Side, SimState, StepInput } from "../types.ts";

/** Positions the renderer interpolates between ticks. */
export interface Pose {
  ballX: number;
  ballY: number;
  ballAngle: number;
  leftX: number;
  leftY: number;
  rightX: number;
  rightY: number;
}

export function emptyPose(): Pose {
  return {
    ballX: 0,
    ballY: 0,
    ballAngle: 0,
    leftX: 0,
    leftY: 0,
    rightX: 0,
    rightY: 0,
  };
}

export function capturePose(state: SimState, out: Pose = emptyPose()): Pose {
  const pose = out;
  pose.ballX = state.ball.x;
  pose.ballY = state.ball.y;
  pose.ballAngle = state.ball.angle;
  pose.leftX = state.strikers.left.x;
  pose.leftY = state.strikers.left.y;
  pose.rightX = state.strikers.right.x;
  pose.rightY = state.strikers.right.y;
  return pose;
}

interface PendingInput {
  readonly seq: number;
  readonly x: number;
  readonly y: number;
  readonly power: boolean;
}

/** Visual correction still being eased out, per tracked body. */
export interface SmoothingOffsets {
  ball: { x: number; y: number };
  left: { x: number; y: number };
  right: { x: number; y: number };
}

export interface PredictionOptions {
  readonly seat: Side;
  /** Unacknowledged inputs kept for replay (default 90 ≈ 1.5 s). */
  readonly maxPending?: number;
  /** Corrections larger than this (px) snap instead of easing. */
  readonly snapDistance?: number;
  /** Correction easing rate (1/s); higher settles faster. */
  readonly smoothingRate?: number;
}

/** Server-side input queue depth we aim for on a perfectly smooth link. */
const MIN_TARGET_BUFFERED = 1;
const MAX_TARGET_BUFFERED = 4;
const TICK_MS = FIXED_DT * 1000;

/**
 * Client-side prediction with server reconciliation.
 *
 * Every local tick the client samples its cursor, sends it as input `seq`, and
 * immediately steps its own copy of the world with it, so your striker (and
 * any ball you hit) responds with zero network delay. When an authoritative
 * snapshot arrives, the client rewinds to it, drops inputs the server has
 * already applied (`ack`), and replays the rest. The opponent is extrapolated
 * by holding their last known cursor position.
 *
 * Any visible jump caused by a correction is converted into an offset that
 * eases back to zero, so mispredictions glide instead of teleporting.
 */
export class PredictionClient {
  readonly seat: Side;
  readonly offsets: SmoothingOffsets = {
    ball: { x: 0, y: 0 },
    left: { x: 0, y: 0 },
    right: { x: 0, y: 0 },
  };
  /** Predicted present state; null until the first snapshot. */
  current: SimState | null = null;
  /** Pose one tick before `current` (for render interpolation). */
  readonly previousPose: Pose = emptyPose();
  /** Inputs not yet acknowledged by the server. */
  private pending: PendingInput[] = [];
  private nextSeq = 0;
  private latest: SnapshotMessage | null = null;
  private bufferedAvg = MIN_TARGET_BUFFERED;
  private jitterMs = 0;
  private lastArrivalMs: number | null = null;
  private readonly maxPending: number;
  private readonly snapDistance: number;
  private readonly smoothingRate: number;

  constructor(options: PredictionOptions) {
    this.seat = options.seat;
    this.maxPending = options.maxPending ?? 90;
    this.snapDistance = options.snapDistance ?? 180;
    this.smoothingRate = options.smoothingRate ?? 12;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  /**
   * Queue a snapshot; only the newest is used at the next `reconcile()`.
   * Pass the local arrival time so the client can measure link jitter.
   */
  receive(snapshot: SnapshotMessage, arrivalMs?: number): void {
    this.latest = snapshot;
    const depth = snapshot.buffered[this.seat];
    this.bufferedAvg += (depth - this.bufferedAvg) * 0.1;
    if (arrivalMs !== undefined) {
      if (this.lastArrivalMs !== null) {
        const deviation = Math.abs(arrivalMs - this.lastArrivalMs - TICK_MS);
        // Rise fast, decay slowly: one bad burst should raise the cushion
        // for a while rather than starving the server again right after.
        const rate = deviation > this.jitterMs ? 0.2 : 0.01;
        this.jitterMs += (deviation - this.jitterMs) * rate;
      }
      this.lastArrivalMs = arrivalMs;
    }
  }

  /** Input cushion the server should hold, scaled to measured jitter. */
  targetBuffered(): number {
    return Math.min(
      MAX_TARGET_BUFFERED,
      MIN_TARGET_BUFFERED + (this.jitterMs / TICK_MS) * 1.5,
    );
  }

  /**
   * Local clock multiplier that keeps the server's input queue at
   * {@link targetBuffered}: run slightly fast when it starves, slightly slow
   * when inputs pile up (which would only add latency).
   */
  timeScale(): number {
    const error = this.targetBuffered() - this.bufferedAvg;
    return 1 + Math.max(-0.06, Math.min(0.06, error * 0.03));
  }

  /** Rewind to the newest snapshot and replay unacknowledged inputs. */
  reconcile(): void {
    const snap = this.latest;
    if (!snap) return;
    this.latest = null;

    const ack = snap.ack[this.seat];
    let drop = 0;
    while (
      drop < this.pending.length &&
      (this.pending[drop]?.seq ?? 0) <= ack
    ) {
      drop += 1;
    }
    if (drop > 0) this.pending.splice(0, drop);

    const next = decodeSim(snap.state);
    const opp = opposite(this.seat);
    const oppX = next.controls[opp].targetX;
    const oppY = next.controls[opp].targetY;
    // The opponent's button is held as last seen: no new press is invented.
    const oppPower = next.controls[opp].powerHeld;

    const last = this.pending.length - 1;
    capturePose(next, this.previousPose);
    for (let i = 0; i <= last; i++) {
      const input = this.pending[i];
      if (!input) continue;
      if (i === last) capturePose(next, this.previousPose);
      stepPhysics(
        next,
        this.drivers(input.x, input.y, input.power, oppX, oppY, oppPower),
      );
    }

    const old = this.current;
    if (old) {
      this.absorb(
        this.offsets.ball,
        old.ball.x - next.ball.x,
        old.ball.y - next.ball.y,
      );
      for (const side of ["left", "right"] as const) {
        this.absorb(
          this.offsets[side],
          old.strikers[side].x - next.strikers[side].x,
          old.strikers[side].y - next.strikers[side].y,
        );
      }
    }
    this.current = next;
  }

  /**
   * Run one local tick with the cursor at (`x`, `y`) and return the input to
   * send. Events are emitted only for these fresh ticks (never for replays),
   * so sounds and particles play exactly once.
   */
  advance(
    x: number,
    y: number,
    power: boolean,
    emit?: EmitEvent,
  ): ClientMessage {
    const seq = this.nextSeq;
    this.nextSeq += 1;
    this.pending.push({ seq, x, y, power });
    if (this.pending.length > this.maxPending) this.pending.shift();

    const state = this.current;
    if (state) {
      capturePose(state, this.previousPose);
      const opp = opposite(this.seat);
      const theirs = state.controls[opp];
      stepPhysics(
        state,
        this.drivers(
          x,
          y,
          power,
          theirs.targetX,
          theirs.targetY,
          theirs.powerHeld,
        ),
        emit,
      );
    }
    return { type: "input", seq, x, y, power };
  }

  /** Ease correction offsets toward zero. */
  decay(dt: number): void {
    const k = Math.exp(-this.smoothingRate * dt);
    for (const o of [
      this.offsets.ball,
      this.offsets.left,
      this.offsets.right,
    ]) {
      o.x *= k;
      o.y *= k;
      if (Math.abs(o.x) < 0.01) o.x = 0;
      if (Math.abs(o.y) < 0.01) o.y = 0;
    }
  }

  /** Forget everything (new match or new room). */
  reset(): void {
    this.current = null;
    this.latest = null;
    this.pending.length = 0;
    this.bufferedAvg = MIN_TARGET_BUFFERED;
    this.jitterMs = 0;
    this.lastArrivalMs = null;
    for (const o of [
      this.offsets.ball,
      this.offsets.left,
      this.offsets.right,
    ]) {
      o.x = 0;
      o.y = 0;
    }
  }

  private absorb(
    offset: { x: number; y: number },
    dx: number,
    dy: number,
  ): void {
    offset.x += dx;
    offset.y += dy;
    if (Math.hypot(offset.x, offset.y) > this.snapDistance) {
      offset.x = 0;
      offset.y = 0;
    }
  }

  private drivers(
    x: number,
    y: number,
    power: boolean,
    oppX: number,
    oppY: number,
    oppPower: boolean,
  ): StepInput {
    const mine = { kind: "pointer", x, y, power } as const;
    const theirs = {
      kind: "pointer",
      x: oppX,
      y: oppY,
      power: oppPower,
    } as const;
    return this.seat === "left"
      ? { left: mine, right: theirs }
      : { left: theirs, right: mine };
  }
}
