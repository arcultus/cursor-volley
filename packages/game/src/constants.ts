export const APP_VERSION = "0.4.0";

export const WORLD_W = 1280;
export const WORLD_H = 720;
export const FLOOR_Y = 610;
export const WALL_LEFT = 42;
export const WALL_RIGHT = WORLD_W - 42;
export const NET_X = WORLD_W * 0.5;
export const NET_TOP_Y = 408;
export const NET_HALF_W = 5.5;
/** The ball can fly off the top of the screen, but not forever. */
export const CEIL_LIMIT = -260;

export const BALL_R = 26;
export const STRIKER_R = 29;
export const GRAVITY = 1260;
export const MAX_BALL_SPEED = 1340;
export const WIN_SCORE = 11;
/** Authoritative simulation rate (client prediction and server share it). */
export const TICK_RATE = 60;
export const FIXED_DT = 1 / TICK_RATE;
/** Collision substeps per tick (swept strikes stay exact at high swing speed). */
export const SUBSTEPS = 4;
/**
 * Max seconds a side may keep the ball (or sit on its serve) before it is
 * forced to pass: exceeding it hands the point to the other side.
 */
export const POSSESSION_LIMIT_S = 15;
/** How quickly a pointer-driven striker eases toward its target (1/s). */
export const STRIKER_FOLLOW_RATE = 48;
/** Per-tick targets kept for swing-velocity estimation (3 ticks ≈ 50 ms). */
export const CONTROL_HISTORY = 4;
export const MAX_SWING_SPEED = 1650;
/** Countdown before a match's first serve: hands move, the ball waits. */
export const START_COUNTDOWN_S = 3;
export const START_COUNTDOWN_TICKS = Math.round(START_COUNTDOWN_S * TICK_RATE);
/** Shorter countdown before every later serve, after a point. */
export const SERVE_COUNTDOWN_S = 2;
export const SERVE_COUNTDOWN_TICKS = Math.round(SERVE_COUNTDOWN_S * TICK_RATE);
/** Serve spot: the ball floats this far in from the server's back wall. */
export const SERVE_INSET_X = 155;

/**
 * Power push: pressing the power button dashes the striker in a straight line
 * (it stops following the cursor) and any ball it meets leaves at full speed.
 */
export const POWER_DASH_TICKS = 11;
export const POWER_DASH_SPEED = 1450;
export const POWER_BALL_SPEED = 1480;
/** Cooldown after a dash starts, hit or miss. */
export const POWER_COOLDOWN_S = 2.6;
export const POWER_COOLDOWN_TICKS = Math.round(POWER_COOLDOWN_S * TICK_RATE);
/**
 * After a strike the ball ignores the striker that hit it while it is still
 * flying away, so a fast swing cannot overtake the ball and block it.
 */
export const GHOST_TICKS = 20;

export const LEFT_MIN_X = WALL_LEFT + STRIKER_R + 4;
export const LEFT_MAX_X = NET_X - NET_HALF_W - STRIKER_R - 6;
export const RIGHT_MIN_X = NET_X + NET_HALF_W + STRIKER_R + 6;
export const RIGHT_MAX_X = WALL_RIGHT - STRIKER_R - 4;
export const STRIKER_MIN_Y = 60;
export const STRIKER_MAX_Y = FLOOR_Y - STRIKER_R + 2;

export type DifficultyKey = "easy" | "normal" | "hard";

export interface DifficultyConfig {
  readonly label: string;
  readonly maxSpeed: number;
  readonly accel: number;
  readonly reactionDelay: number;
  readonly predNoise: number;
  readonly spikeChance: number;
  readonly swingPower: number;
  readonly serveSpeed: number;
  /** Chance to use a ready power push on a spike chance that clears the net. */
  readonly powerChance: number;
  /** How quickly the bot learns the player's patterns during a match. */
  readonly adaptRate: number;
  /** Ceiling (0..1) on how strongly the bot can adapt and counter habits. */
  readonly adaptCap: number;
}

export const DIFFICULTIES: Record<DifficultyKey, DifficultyConfig> = {
  easy: {
    label: "Easy",
    maxSpeed: 600,
    accel: 13,
    reactionDelay: 0.175,
    predNoise: 32,
    spikeChance: 0.25,
    swingPower: 0.88,
    serveSpeed: 0.88,
    powerChance: 0.03,
    adaptRate: 0.04,
    adaptCap: 0.25,
  },
  normal: {
    label: "Normal",
    maxSpeed: 885,
    accel: 19,
    reactionDelay: 0.082,
    predNoise: 14,
    spikeChance: 0.6,
    swingPower: 1.1,
    serveSpeed: 1.0,
    powerChance: 0.16,
    adaptRate: 0.09,
    adaptCap: 0.65,
  },
  hard: {
    label: "Hard",
    maxSpeed: 1060,
    accel: 23,
    reactionDelay: 0.045,
    predNoise: 8,
    spikeChance: 0.78,
    swingPower: 1.18,
    serveSpeed: 1.08,
    powerChance: 0.28,
    adaptRate: 0.15,
    adaptCap: 1.0,
  },
};

export const DEMO_PLAYER_CONFIG: DifficultyConfig = {
  label: "Demo",
  maxSpeed: 820,
  accel: 16,
  reactionDelay: 0.1,
  predNoise: 14,
  spikeChance: 0.55,
  swingPower: 0.94,
  serveSpeed: 0.95,
  powerChance: 0.35,
  adaptRate: 0.06,
  adaptCap: 0.45,
};
