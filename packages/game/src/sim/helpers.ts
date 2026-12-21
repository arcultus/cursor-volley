import {
  FIXED_DT,
  LEFT_MAX_X,
  LEFT_MIN_X,
  NET_X,
  POSSESSION_LIMIT_S,
  POWER_COOLDOWN_TICKS,
  POWER_DASH_SPEED,
  POWER_DASH_TICKS,
  RIGHT_MAX_X,
  RIGHT_MIN_X,
  SERVE_INSET_X,
  STRIKER_MAX_Y,
  STRIKER_MIN_Y,
  WORLD_W,
} from "../constants.ts";
import type { EmitEvent, Side, SimState, StrikerState } from "../types.ts";

/** X of the floating serve ball for `server`: back by its wall. */
export function serveX(server: Side): number {
  return server === "left" ? SERVE_INSET_X : WORLD_W - SERVE_INSET_X;
}

/** Ticks the ball may stay on one side (or on an untouched serve). */
export const POSSESSION_LIMIT_TICKS = Math.round(POSSESSION_LIMIT_S / FIXED_DT);

/** Seconds left on the possession clock before the holder concedes. */
export function possessionSecondsLeft(state: SimState): number {
  return Math.max(0, POSSESSION_LIMIT_TICKS - state.possessionTicks) * FIXED_DT;
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * `rec[side]` without a computed key. Reads through a computed key hide which
 * field is meant, which forces the AOT compiler onto a slow generic path in
 * the per-tick hot loop.
 */
export function ofSide<T>(rec: Readonly<Record<Side, T>>, side: Side): T {
  return side === "left" ? rec.left : rec.right;
}

export function opposite(side: Side): Side {
  return side === "left" ? "right" : "left";
}

export function sideMinX(side: Side): number {
  return side === "left" ? LEFT_MIN_X : RIGHT_MIN_X;
}

export function sideMaxX(side: Side): number {
  return side === "left" ? LEFT_MAX_X : RIGHT_MAX_X;
}

/** Which half of the court an x coordinate belongs to. */
export function sideOfX(x: number): Side {
  return x < NET_X ? "left" : "right";
}

/** Simulation time in seconds, derived from the integer tick. */
export function simTime(state: SimState): number {
  return state.tick * FIXED_DT;
}

/** Move a dashing striker one tick along its straight line. */
export function stepDash(
  striker: StrikerState,
  minX: number,
  maxX: number,
): void {
  const dt = FIXED_DT;
  const nextX = striker.x + striker.dashX * POWER_DASH_SPEED * dt;
  const nextY = striker.y + striker.dashY * POWER_DASH_SPEED * dt;
  const cx = clamp(nextX, minX, maxX);
  const cy = clamp(nextY, STRIKER_MIN_Y, STRIKER_MAX_Y);
  // Ran into the net, a wall or the floor: this is the last dash tick.
  if (cx !== nextX || cy !== nextY) striker.dashTicks = 1;
  striker.x = cx;
  striker.y = cy;
  striker.vx = striker.dashX * POWER_DASH_SPEED;
  striker.vy = striker.dashY * POWER_DASH_SPEED;
}

/** Launch a power dash along (`rawDx`, `rawDy`) and start the cooldown. */
export function startDash(
  state: SimState,
  side: Side,
  rawDx: number,
  rawDy: number,
  emit?: EmitEvent,
): void {
  const striker = ofSide(state.strikers, side);
  let dx = rawDx;
  let dy = rawDy;
  const mag = Math.hypot(dx, dy);
  if (mag < 1e-3) {
    dx = side === "left" ? 1 : -1;
    dy = 0;
  } else {
    dx /= mag;
    dy /= mag;
  }
  striker.dashTicks = POWER_DASH_TICKS;
  striker.dashX = dx;
  striker.dashY = dy;
  striker.powerCooldown = POWER_COOLDOWN_TICKS;
  emit?.({ kind: "dash", side, x: striker.x, y: striker.y, dx, dy });
}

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
