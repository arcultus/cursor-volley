import { NET_TOP_Y, NET_X } from "@cursor-volley/game";
import type { Side } from "@cursor-volley/game";

/**
 * The up-referee: stands on a stand behind the net and signals what happened
 * with (roughly) official volleyball hand signals. Pure state, no DOM, so it
 * can be tested and stepped anywhere; the renderer only reads it.
 *
 * Signals used:
 * - `whistle`: hand to mouth (every signal starts with one).
 * - `beckon`: authorization to serve, the arm sweeps toward the server.
 * - `ballIn`: arm and fingers point at the floor where the ball landed.
 * - `card`: delay sanction (ball held past the possession limit).
 * - `point`: arm extended toward the team that serves next.
 * - `crossed`: forearms crossed in front of the chest, end of the match.
 */
export type GestureKind =
  "idle" | "whistle" | "beckon" | "ballIn" | "card" | "point" | "crossed";

export type WhistleKind = "short" | "double" | "long";

export interface Gesture {
  readonly kind: GestureKind;
  readonly side: Side;
  readonly duration: number;
  readonly whistle?: WhistleKind;
}

export interface Point {
  x: number;
  y: number;
}

/** Shoulder line in world space. */
export const REF_X = NET_X;
export const REF_SHOULDER_Y = NET_TOP_Y - 96;
export const SHOULDER_HALF = 17;
export const UPPER_ARM = 30;
export const FOREARM = 28;

const HAND_RATE = 16;
const HOLD_FOREVER = Number.POSITIVE_INFINITY;

/** Outward sign for a side: left of the ref is -x on screen. */
function dir(side: Side): number {
  return side === "left" ? -1 : 1;
}

/** Hand targets relative to the shoulder-line center. */
function targetsFor(
  gesture: Gesture,
  t: number,
): { l: Point; r: Point; lean: number } {
  const idleL = { x: -27, y: 50 + Math.sin(t * 1.7) * 1.5 };
  const idleR = { x: 27, y: 50 + Math.sin(t * 1.7 + 0.6) * 1.5 };
  const d = dir(gesture.side);
  switch (gesture.kind) {
    case "idle":
      return { l: idleL, r: idleR, lean: 0 };
    case "whistle":
      return { l: idleL, r: { x: 3, y: -21 }, lean: 0 };
    case "beckon": {
      // Sweep from across the chest out toward the server, twice.
      const sweep = 0.5 - 0.5 * Math.cos(Math.min(t, 1.6) * Math.PI * 2.4);
      const hand = { x: d * (8 + sweep * 58), y: -10 - sweep * 22 };
      return d < 0
        ? { l: hand, r: idleR, lean: d * 2 }
        : { l: idleL, r: hand, lean: d * 2 };
    }
    case "ballIn": {
      const hand = { x: d * 62, y: 34 };
      return d < 0
        ? { l: hand, r: idleR, lean: d * 6 }
        : { l: idleL, r: hand, lean: d * 6 };
    }
    case "card":
      // Card held high on the offending side.
      return d < 0
        ? { l: { x: -26, y: -54 }, r: idleR, lean: d * 2 }
        : { l: idleL, r: { x: 26, y: -54 }, lean: d * 2 };
    case "point": {
      const hand = { x: d * 70, y: -16 };
      return d < 0
        ? { l: hand, r: idleR, lean: d * 3 }
        : { l: idleL, r: hand, lean: d * 3 };
    }
    case "crossed":
      return { l: { x: 15, y: 4 }, r: { x: -15, y: 4 }, lean: 0 };
  }
}

/**
 * Two-bone IK: elbow and hand for an arm from `shoulder` reaching `target`.
 * `outward` picks the elbow solution away from the body.
 */
export function solveArm(
  shoulder: Point,
  target: Point,
  outward: number,
): { elbow: Point; hand: Point } {
  const dx = target.x - shoulder.x;
  const dy = target.y - shoulder.y;
  const reach = UPPER_ARM + FOREARM - 0.001;
  const minReach = Math.abs(UPPER_ARM - FOREARM) + 0.001;
  let dist = Math.hypot(dx, dy);
  const ux = dist > 1e-6 ? dx / dist : 0;
  const uy = dist > 1e-6 ? dy / dist : 1;
  dist = Math.min(reach, Math.max(minReach, dist));
  const hand = { x: shoulder.x + ux * dist, y: shoulder.y + uy * dist };
  const a =
    (UPPER_ARM * UPPER_ARM - FOREARM * FOREARM + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, UPPER_ARM * UPPER_ARM - a * a));
  const mx = shoulder.x + ux * a;
  const my = shoulder.y + uy * a;
  // Two candidates along the perpendicular; keep the one whose elbow sits
  // further outward (and below the shoulder when it is a tie).
  const e1 = { x: mx - uy * h, y: my + ux * h };
  const e2 = { x: mx + uy * h, y: my - ux * h };
  const score = (e: Point): number =>
    (e.x - shoulder.x) * outward + (e.y - shoulder.y) * 0.35;
  return { elbow: score(e1) >= score(e2) ? e1 : e2, hand };
}

export class Referee {
  /** Smoothed hand positions relative to the shoulder-line center. */
  readonly handL: Point = { x: -27, y: 50 };
  readonly handR: Point = { x: 27, y: 50 };
  lean = 0;
  /** Head turn toward the ball, -1..1. */
  look = 0;
  /** Seconds since the last whistle (drives the little sound lines). */
  sinceWhistle = 99;
  current: Gesture = { kind: "idle", side: "left", duration: HOLD_FOREVER };
  private queue: Gesture[] = [];
  private t = 0;
  private time = 0;

  constructor(private readonly onWhistle?: (kind: WhistleKind) => void) {}

  /** Rally over: whistle, then show where it landed (or the delay card). */
  signalPoint(scorer: Side, reason: "floor" | "stall"): void {
    const loser: Side = scorer === "left" ? "right" : "left";
    this.play([
      { kind: "whistle", side: loser, duration: 0.32, whistle: "short" },
      reason === "stall"
        ? { kind: "card", side: loser, duration: 0.85 }
        : { kind: "ballIn", side: loser, duration: 0.75 },
      { kind: "point", side: scorer, duration: 0.6 },
    ]);
  }

  /** Authorize the serve. Waits for a point signal that is still showing. */
  signalServe(server: Side): void {
    const sequence: Gesture[] = [
      { kind: "whistle", side: server, duration: 0.28, whistle: "short" },
      { kind: "beckon", side: server, duration: 1.1 },
    ];
    if (this.current.kind === "idle" || this.current.kind === "crossed") {
      this.play(sequence);
    } else {
      this.queue.push(...sequence);
    }
  }

  signalMatchOver(): void {
    this.play([
      { kind: "whistle", side: "left", duration: 0.5, whistle: "long" },
      { kind: "crossed", side: "left", duration: HOLD_FOREVER },
    ]);
  }

  reset(): void {
    this.queue = [];
    this.current = { kind: "idle", side: "left", duration: HOLD_FOREVER };
    this.t = 0;
  }

  update(dt: number, ballX: number): void {
    this.time += dt;
    this.t += dt;
    this.sinceWhistle += dt;
    while (this.t >= this.current.duration) {
      this.t -= this.current.duration;
      this.begin(
        this.queue.shift() ?? {
          kind: "idle",
          side: "left",
          duration: HOLD_FOREVER,
        },
      );
    }

    const target = targetsFor(this.current, this.t);
    const k = 1 - Math.exp(-HAND_RATE * dt);
    this.handL.x += (target.l.x - this.handL.x) * k;
    this.handL.y += (target.l.y - this.handL.y) * k;
    this.handR.x += (target.r.x - this.handR.x) * k;
    this.handR.y += (target.r.y - this.handR.y) * k;
    this.lean += (target.lean - this.lean) * k * 0.6;

    const wantLook = Math.max(-1, Math.min(1, (ballX - REF_X) / 260));
    this.look += (wantLook - this.look) * (1 - Math.exp(-6 * dt));
  }

  /** Arms in world space, for the renderer. */
  arms(): {
    l: { shoulder: Point; elbow: Point; hand: Point };
    r: { shoulder: Point; elbow: Point; hand: Point };
  } {
    const cx = REF_X + this.lean;
    const sl = { x: cx - SHOULDER_HALF, y: REF_SHOULDER_Y };
    const sr = { x: cx + SHOULDER_HALF, y: REF_SHOULDER_Y };
    const l = solveArm(
      sl,
      { x: cx + this.handL.x, y: REF_SHOULDER_Y + this.handL.y },
      -1,
    );
    const r = solveArm(
      sr,
      { x: cx + this.handR.x, y: REF_SHOULDER_Y + this.handR.y },
      1,
    );
    return { l: { shoulder: sl, ...l }, r: { shoulder: sr, ...r } };
  }

  private play(sequence: Gesture[]): void {
    this.queue = sequence.slice(1);
    const first = sequence[0];
    if (first) this.begin(first);
    this.t = 0;
  }

  private begin(gesture: Gesture): void {
    this.current = gesture;
    if (gesture.whistle) {
      this.sinceWhistle = 0;
      this.onWhistle?.(gesture.whistle);
    }
  }
}
