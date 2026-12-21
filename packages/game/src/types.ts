import type { DifficultyConfig } from "./constants.ts";

/** Court half. The local human is always "left" in solo play. */
export type Side = "left" | "right";

/**
 * Simulation phase:
 * - `serve`: ball hovers until the serving side hits it.
 * - `rally`: ball is live.
 * - `scored`: short pause after a point before the next serve.
 * - `over`: match finished (`winner` is set); stepping is a no-op.
 */
export type Phase = "serve" | "rally" | "scored" | "over";

export interface Vec2 {
  x: number;
  y: number;
}

export interface BallState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number;
  angle: number;
  squash: number;
  squashAngle: number;
  /** Tick of the last accepted strike per side (debounces multi-substep hits). */
  lastHitTick: Record<Side, number>;
  /**
   * Side whose striker the ball passes through for now (see GHOST_TICKS),
   * with the launch direction it is moving away along.
   */
  ghostSide: Side | null;
  ghostTicks: number;
  ghostDirX: number;
  ghostDirY: number;
}

export interface StrikerState {
  readonly side: Side;
  x: number;
  y: number;
  vx: number;
  vy: number;
  hitFlash: number;
  hitPulse: number;
  /** Ticks until the power push is ready again (0 = ready). */
  powerCooldown: number;
  /** Ticks left in a power dash, including the current one (0 = none). */
  dashTicks: number;
  /** Unit direction of the current power dash. */
  dashX: number;
  dashY: number;
}

/**
 * Pointer-driven control for one striker. `history` holds the last few
 * clamped per-tick targets (oldest first) and drives the swing velocity, so
 * hit power depends only on the input sequence, never on packet timing.
 */
export interface ControlState {
  targetX: number;
  targetY: number;
  history: Vec2[];
  /** Power button held on the last input (a press is a false→true edge). */
  powerHeld: boolean;
}

export interface NetSpringState {
  offset: number;
  vel: number;
  hitY: number;
  flash: number;
}

export interface AIState {
  targetX: number;
  targetY: number;
  thinkTimer: number;
  reactTimer: number;
  noiseX: number;
  noiseY: number;
  servePhase: 0 | 1 | 2;
  serveTimer: number;
  serveDelay: number;
  serveLift: number;
  /** Serve archetype: 0 standard, 1 high sky, 2 deep drive, 3 short float, 4 toss-and-hit. */
  serveStyle: 0 | 1 | 2 | 3 | 4;
  serveCurve: number;
  wantSpike: boolean;
  wantSet: boolean;
  /** Planned shot: 0 return, 1 steered spike, 2 soft dink, 3 back-wall lob, 4 2-touch set. */
  shotPlan: 0 | 1 | 2 | 3 | 4;
  /** True when staging high like a spike before tapping a soft dink. */
  fakeSpike: boolean;
  /** Per-point tactical mood: 0 balanced, 1 net hunter, 2 trickster, 3 patient setter. */
  styleMood: 0 | 1 | 2 | 3;
  /** Match-long adaptation progress (0..cfg.adaptCap). */
  adaptLevel: number;
  /** Rolling EMA of opponent shot landing depth on our half (0 near net .. 1 back wall). */
  oppLandingDepth: number;
  /** Rolling EMA of how often opponent hits flat/fast drives (0..1). */
  oppDriveRate: number;
  /** Rolling EMA of how often opponent camps near the net (0..1). */
  oppNetCamp: number;
  /** Rolling EMA of how often opponent camps deep (0..1). */
  oppDeepCamp: number;
  aimX: number;
  planHitTick: number;
  swingCommit: number;
  followThrough: number;
  swingVecX: number;
  swingVecY: number;
  idleOffsetX: number;
  idleOffsetY: number;
  interceptTime: number;
}

/**
 * Complete, deterministic simulation state. Contains no presentation-only
 * data (particles, trails, shake): those live in the client and are driven by
 * {@link SimEvent}s, so the server never spends time on them and the client
 * can re-simulate freely during reconciliation.
 */
export interface SimState {
  tick: number;
  /** Points needed to win (win by 2). 0 = endless (title-screen demo). */
  winScore: number;
  phase: Phase;
  phaseTimer: number;
  server: Side;
  lastScorer: Side;
  lastSideHit: Side | null;
  winner: Side | null;
  scores: Record<Side, number>;
  rallyCrossings: number;
  /** Consecutive touches by `lastSideHit`. */
  touches: number;
  hitstop: number;
  /**
   * Ticks left in the countdown before a match's first serve. While it runs
   * the ball cannot be hit and the possession clock is stopped.
   */
  startTicks: number;
  /** Half the ball is currently in (or the server's half during a serve). */
  possessionSide: Side;
  /** Ticks the ball has stayed in `possessionSide` (see POSSESSION_LIMIT_S). */
  possessionTicks: number;
  ball: BallState;
  strikers: Record<Side, StrikerState>;
  controls: Record<Side, ControlState>;
  net: NetSpringState;
  wallFlash: Record<Side, number>;
  floorFlash: { side: Side | null; alpha: number };
  ai: Record<Side, AIState>;
}

/** What drives a striker for one tick. */
export type Driver =
  | {
      readonly kind: "pointer";
      readonly x: number;
      readonly y: number;
      /** Power button (Shift / held left click) is down. */
      readonly power?: boolean;
    }
  | { readonly kind: "ai"; readonly config: DifficultyConfig };

export type StepInput = Readonly<Record<Side, Driver>>;

export interface PredictionPoint {
  t: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface StrikeHit {
  t: number;
  nx: number;
  ny: number;
  hsx: number;
  hsy: number;
  hx: number;
  hy: number;
}

/** Discrete things that happened during a tick; drive sound, FX and HUD. */
export type SimEvent =
  | {
      readonly kind: "hit";
      readonly side: Side;
      readonly intensity: number;
      readonly x: number;
      readonly y: number;
      readonly nx: number;
      readonly ny: number;
      readonly touches: number;
      /** A power push sent the ball off at full speed. */
      readonly power: boolean;
    }
  | {
      /** A striker started a power dash. */
      readonly kind: "dash";
      readonly side: Side;
      readonly x: number;
      readonly y: number;
      readonly dx: number;
      readonly dy: number;
    }
  | { readonly kind: "net"; readonly intensity: number; readonly y: number }
  | {
      readonly kind: "wall";
      readonly side: Side;
      readonly intensity: number;
      readonly y: number;
    }
  | { readonly kind: "floor"; readonly intensity: number; readonly x: number }
  | {
      readonly kind: "score";
      readonly scorer: Side;
      /** `stall`: the other side held the ball past the possession limit. */
      readonly reason: "floor" | "stall";
      readonly x: number;
    }
  | { readonly kind: "serve"; readonly server: Side }
  | { readonly kind: "matchOver"; readonly winner: Side };

export type EmitEvent = (event: SimEvent) => void;
