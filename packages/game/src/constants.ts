export const WORLD_W = 1280;
export const WORLD_H = 720;
export const FLOOR_Y = 610;
export const WALL_LEFT = 42;
export const WALL_RIGHT = WORLD_W - 42;
export const NET_X = WORLD_W * 0.5;
export const NET_TOP_Y = 408;
export const NET_HALF_W = 5.5;
export const CEIL_LIMIT = -460;

export const BALL_R = 26;
export const STRIKER_R = 29;
export const GRAVITY = 1260;
export const MAX_BALL_SPEED = 1340;
export const WIN_SCORE = 11;
export const TICK_RATE = 60;
export const FIXED_DT = 1 / TICK_RATE;

export const PLAYER_MIN_X = WALL_LEFT + STRIKER_R + 4;
export const PLAYER_MAX_X = NET_X - NET_HALF_W - STRIKER_R - 6;
export const BOT_MIN_X = NET_X + NET_HALF_W + STRIKER_R + 6;
export const BOT_MAX_X = WALL_RIGHT - STRIKER_R - 4;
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
}

export const DIFFICULTIES: Record<DifficultyKey, DifficultyConfig> = {
  easy: {
    label: "Easy",
    maxSpeed: 640,
    accel: 14,
    reactionDelay: 0.16,
    predNoise: 32,
    spikeChance: 0.38,
    swingPower: 0.94,
    serveSpeed: 0.9,
  },
  normal: {
    label: "Normal",
    maxSpeed: 1000,
    accel: 22,
    reactionDelay: 0.055,
    predNoise: 9,
    spikeChance: 0.78,
    swingPower: 1.24,
    serveSpeed: 1.06,
  },
  hard: {
    label: "Hard",
    maxSpeed: 1340,
    accel: 30,
    reactionDelay: 0.016,
    predNoise: 2,
    spikeChance: 0.94,
    swingPower: 1.45,
    serveSpeed: 1.2,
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
};
