import type { DifficultyKey } from "./constants.ts";

export type Side = "player" | "bot";
export type GameMode = "title" | "playing" | "paused" | "gameover";
export type Phase = "serve" | "rally" | "scored";

export interface Vec2 {
  x: number;
  y: number;
}

export interface BallTrailPoint {
  x: number;
  y: number;
  r: number;
  life: number;
}

export interface StrikerTrailPoint {
  x: number;
  y: number;
  life: number;
  spd: number;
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
  trail: BallTrailPoint[];
  lastHitAt: Record<Side, number>;
  lastHitNormal: Record<Side, Vec2>;
}

export interface StrikerState {
  side: Side;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  hitFlash: number;
  hitPulse: number;
  trail: StrikerTrailPoint[];
}

export interface PointerSample {
  x: number;
  y: number;
  t: number;
}

export interface PointerState {
  inside: boolean;
  rawX: number;
  rawY: number;
  clampedOutOfBounds: boolean;
  samples: PointerSample[];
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
  noiseX: number;
  noiseY: number;
  servePhase: 0 | 1 | 2;
  serveTimer: number;
  wantSpike: boolean;
  swingCommit: number;
  swingVecX: number;
  swingVecY: number;
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
  gravityScale: number;
}

export interface HitRing {
  x: number;
  y: number;
  r: number;
  maxR: number;
  color: string;
  alpha: number;
}

export interface FloatingText {
  x: number;
  y: number;
  text: string;
  color: string;
  scale: number;
  life: number;
  maxLife: number;
}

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

export interface GameState {
  mode: GameMode;
  difficultyKey: DifficultyKey;
  scores: Record<Side, number>;
  server: Side;
  phase: Phase;
  phaseTimer: number;
  lastScorer: Side;
  lastSideHit: Side | null;
  rallyCrossings: number;
  playerTouches: number;
  worldTime: number;
  hitstopTimer: number;
  shakeTime: number;
  shakeMag: number;
  wallFlash: { left: number; right: number };
  floorFlash: { side: "left" | "right" | null; alpha: number };
  ball: BallState;
  player: StrikerState;
  bot: StrikerState;
  pointer: PointerState;
  netSpring: NetSpringState;
  botAI: AIState;
  demoPlayerAI: AIState;
  particles: Particle[];
  hitRings: HitRing[];
  floatingTexts: FloatingText[];
}

export interface SimulationCallbacks {
  onScore?: (scorer: Side, state: GameState) => void;
  onRallyChange?: (state: GameState) => void;
  onServeChange?: (state: GameState) => void;
  onMatchOver?: (winner: Side, state: GameState) => void;
  onHitSound?: (intensity: number, isPlayer: boolean) => void;
  onNetSound?: (intensity: number) => void;
  onWallSound?: (intensity: number) => void;
  onFloorSound?: (intensity: number) => void;
}
