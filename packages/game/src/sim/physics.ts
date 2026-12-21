import {
  BALL_R,
  CEIL_LIMIT,
  CONTROL_HISTORY,
  DIFFICULTIES,
  FIXED_DT,
  FLOOR_Y,
  GHOST_TICKS,
  GRAVITY,
  MAX_BALL_SPEED,
  MAX_SWING_SPEED,
  NET_HALF_W,
  NET_TOP_Y,
  NET_X,
  POWER_BALL_SPEED,
  SERVE_COUNTDOWN_TICKS,
  START_COUNTDOWN_TICKS,
  STRIKER_FOLLOW_RATE,
  STRIKER_MAX_Y,
  STRIKER_MIN_Y,
  STRIKER_R,
  SUBSTEPS,
  WALL_LEFT,
  WALL_RIGHT,
  WIN_SCORE,
  WORLD_W,
} from "../constants.ts";
import type {
  BallState,
  ControlState,
  Driver,
  EmitEvent,
  Side,
  SimState,
  StepInput,
  StrikeHit,
  StrikerState,
} from "../types.ts";
import {
  createAIState,
  predictBall,
  resetAIForMatch,
  resetAIForServe,
  updateAIStriker,
} from "./ai.ts";
import {
  clamp,
  ofSide,
  opposite,
  POSSESSION_LIMIT_TICKS,
  serveX,
  sideMaxX,
  sideMinX,
  sideOfX,
  simTime,
  startDash,
  stepDash,
} from "./helpers.ts";

const SIDES: readonly Side[] = ["left", "right"];
const NEVER = -1_000_000;
const SERVE_BALL_Y = 395;
/** Where strikers wait at the start of a match: clear of the serve ball. */
const PARK_X = 285;
const PARK_Y = 490;

function createStriker(side: Side, x: number, y: number): StrikerState {
  return {
    side,
    x,
    y,
    vx: 0,
    vy: 0,
    hitFlash: 0,
    hitPulse: 0,
    powerCooldown: 0,
    dashTicks: 0,
    dashX: 0,
    dashY: 0,
  };
}

function createControl(x: number, y: number): ControlState {
  return { targetX: x, targetY: y, history: [], powerHeld: false };
}

export interface CreateSimOptions {
  /** Points to win (win by 2). 0 = endless demo. Defaults to WIN_SCORE. */
  readonly winScore?: number;
}

export function createSimState(options: CreateSimOptions = {}): SimState {
  const state: SimState = {
    tick: 0,
    winScore: options.winScore ?? WIN_SCORE,
    phase: "serve",
    phaseTimer: 0,
    server: "left",
    lastScorer: "left",
    lastSideHit: null,
    winner: null,
    scores: { left: 0, right: 0 },
    rallyCrossings: 0,
    touches: 0,
    hitstop: 0,
    startTicks: 0,
    possessionSide: "left",
    possessionTicks: 0,
    ball: {
      x: serveX("left"),
      y: SERVE_BALL_Y,
      vx: 0,
      vy: 0,
      spin: 0,
      angle: 0,
      squash: 0,
      squashAngle: 0,
      lastHitTick: { left: NEVER, right: NEVER },
      ghostSide: null,
      ghostTicks: 0,
      ghostDirX: 0,
      ghostDirY: 0,
    },
    strikers: {
      left: createStriker("left", PARK_X, PARK_Y),
      right: createStriker("right", WORLD_W - PARK_X, PARK_Y),
    },
    controls: {
      left: createControl(PARK_X, PARK_Y),
      right: createControl(WORLD_W - PARK_X, PARK_Y),
    },
    net: { offset: 0, vel: 0, hitY: NET_TOP_Y + 70, flash: 0 },
    wallFlash: { left: 0, right: 0 },
    floorFlash: { side: null, alpha: 0 },
    ai: {
      left: createAIState(375, 456),
      right: createAIState(905, 456),
    },
  };
  return state;
}

/** Deep copy of a simulation state (used for prediction and interpolation). */
export function cloneSimState(state: SimState): SimState {
  return structuredClone(state);
}

function parkStriker(state: SimState, side: Side, x: number, y: number): void {
  const striker = ofSide(state.strikers, side);
  striker.x = x;
  striker.y = y;
  striker.vx = 0;
  striker.vy = 0;
  const control = ofSide(state.controls, side);
  control.targetX = x;
  control.targetY = y;
  control.history.length = 0;
  striker.dashTicks = 0;
}

function clearGhost(ball: BallState): void {
  ball.ghostSide = null;
  ball.ghostTicks = 0;
}

/** Put the ball up for `server` to serve. */
export function resetForServe(
  state: SimState,
  server: Side,
  emit?: EmitEvent,
): void {
  state.server = server;
  state.phase = "serve";
  state.phaseTimer = 0;
  state.rallyCrossings = 0;
  state.touches = 0;
  state.lastSideHit = null;
  state.possessionSide = server;
  state.possessionTicks = 0;
  state.startTicks = SERVE_COUNTDOWN_TICKS;

  const { ball } = state;
  ball.x = serveX(server);
  ball.y = SERVE_BALL_Y;
  ball.vx = 0;
  ball.vy = 0;
  ball.spin = 0;
  ball.squash = 0;
  ball.lastHitTick.left = NEVER;
  ball.lastHitTick.right = NEVER;
  clearGhost(ball);

  for (const side of SIDES) {
    resetAIForServe(ofSide(state.ai, side));
  }

  emit?.({ kind: "serve", server });
}

/** Reset scores and start a fresh match with `server` serving first. */
export function startMatch(
  state: SimState,
  server: Side = "left",
  emit?: EmitEvent,
): void {
  state.scores.left = 0;
  state.scores.right = 0;
  state.winner = null;
  state.hitstop = 0;
  // Park both strikers well away from the floating serve ball so starting a
  // match (click / Space) never accidentally hits it.
  parkStriker(state, "left", PARK_X, PARK_Y);
  parkStriker(state, "right", WORLD_W - PARK_X, PARK_Y);
  state.strikers.left.powerCooldown = 0;
  state.strikers.right.powerCooldown = 0;
  resetAIForMatch(state.ai.left);
  resetAIForMatch(state.ai.right);
  resetForServe(state, server, emit);
  state.startTicks = START_COUNTDOWN_TICKS;
}

function isMatchDone(state: SimState): boolean {
  if (state.winScore <= 0) return false;
  const { left, right } = state.scores;
  return (
    (left >= state.winScore || right >= state.winScore) &&
    Math.abs(left - right) >= 2
  );
}

export type ScoreReason = "floor" | "stall";

function scorePoint(
  state: SimState,
  scorer: Side,
  reason: ScoreReason,
  emit?: EmitEvent,
): void {
  if (state.phase === "scored" || state.phase === "over") return;
  state.phase = "scored";
  state.phaseTimer = 0;
  state.lastScorer = scorer;
  if (scorer === "left") state.scores.left += 1;
  else state.scores.right += 1;
  state.floorFlash.side = opposite(scorer);
  state.floorFlash.alpha = 1;
  emit?.({ kind: "score", scorer, reason, x: state.ball.x });
}

/** Per-tick easing factor of a pointer-driven striker toward its target. */
export const FOLLOW_PER_TICK = 1 - Math.exp(-STRIKER_FOLLOW_RATE * FIXED_DT);

/** Start a power dash if the button was just pressed and it is ready. */
function maybeStartDash(
  state: SimState,
  side: Side,
  pressed: boolean,
  handVx: number,
  handVy: number,
  emit?: EmitEvent,
): void {
  const striker = ofSide(state.strikers, side);
  if (!pressed || striker.powerCooldown > 0 || striker.dashTicks > 0) return;
  if (state.phase !== "rally" && state.phase !== "serve") return;
  // Plow along the swing if the hand is moving, otherwise straight at the ball.
  let dx = handVx;
  let dy = handVy;
  if (Math.hypot(dx, dy) < 320) {
    dx = state.ball.x - striker.x;
    dy = state.ball.y - striker.y;
  }
  startDash(state, side, dx, dy, emit);
}

/**
 * Advance a pointer-driven striker one tick toward (`rawX`, `rawY`). The
 * target is clamped to the striker's half, so a client can never reach over
 * the net no matter what it sends. During a power dash the striker ignores
 * the cursor and moves in a straight line.
 */
function updatePointerStriker(
  state: SimState,
  side: Side,
  rawX: number,
  rawY: number,
  power: boolean,
  frozen: boolean,
  emit?: EmitEvent,
): void {
  const dt = FIXED_DT;
  const striker = ofSide(state.strikers, side);
  const control = ofSide(state.controls, side);
  const minX = sideMinX(side);
  const maxX = sideMaxX(side);

  // A press during a freeze (impact or countdown) still counts once it
  // ends; a release always registers.
  const pressed = power && !control.powerHeld;
  if (!frozen || !power) control.powerHeld = power;

  const tx = clamp(rawX, minX, maxX);
  const ty = clamp(rawY, STRIKER_MIN_Y, STRIKER_MAX_Y);
  control.targetX = tx;
  control.targetY = ty;
  control.history.push({ x: tx, y: ty });
  if (control.history.length > CONTROL_HISTORY) control.history.shift();

  // Recent hand velocity (from the clamped targets, oldest first).
  let handVx = 0;
  let handVy = 0;
  const oldest = control.history[0];
  const span = control.history.length - 1;
  if (oldest && span > 0) {
    handVx = (tx - oldest.x) / (span * dt);
    handVy = (ty - oldest.y) / (span * dt);
  }

  if (!frozen) maybeStartDash(state, side, pressed, handVx, handVy, emit);

  if (striker.dashTicks > 0) {
    if (!frozen) stepDash(striker, minX, maxX);
    return;
  }

  const nextX = striker.x + (tx - striker.x) * FOLLOW_PER_TICK;
  const nextY = striker.y + (ty - striker.y) * FOLLOW_PER_TICK;

  // Swing velocity: blend this tick's motion with the hand's recent motion so
  // a whip registers at full speed even though the striker eases behind it.
  let svx = (nextX - striker.x) / dt;
  let svy = (nextY - striker.y) / dt;
  if (span > 0) {
    svx = svx * 0.45 + handVx * 0.55;
    svy = svy * 0.45 + handVy * 0.55;
  }

  const mag = Math.hypot(svx, svy);
  if (mag > MAX_SWING_SPEED) {
    svx = (svx / mag) * MAX_SWING_SPEED;
    svy = (svy / mag) * MAX_SWING_SPEED;
  }

  striker.x = nextX;
  striker.y = nextY;
  striker.vx = svx;
  striker.vy = svy;
}

function driveStriker(
  state: SimState,
  side: Side,
  driver: Driver,
  frozen: boolean,
  emit?: EmitEvent,
): void {
  if (driver.kind === "ai") {
    updateAIStriker(state, side, driver.config, frozen, emit);
  } else {
    updatePointerStriker(
      state,
      side,
      driver.x,
      driver.y,
      driver.power === true,
      frozen,
      emit,
    );
  }
}

/**
 * True when `side`'s striker should pass through the ball for this contact:
 * the ball is still flying away from that striker's last hit and the striker
 * has caught up to it from in front, which would otherwise block the ball.
 */
export function isGhosted(
  state: SimState,
  side: Side,
  hit: StrikeHit,
): boolean {
  const { ball } = state;
  if (ball.ghostSide !== side) return false;
  // Already overlapping at the start of the substep: the ball is passing
  // through, so let it finish instead of hitting it on the way out.
  if (hit.t === 0) return true;
  if (ball.ghostTicks <= 0) return false;
  return hit.nx * ball.ghostDirX + hit.ny * ball.ghostDirY < 0;
}

/**
 * Earliest contact between a moving striker and the moving ball within one
 * substep (relative-motion swept circles), or null if they never touch.
 */
export function checkSweptStrike(
  striker: StrikerState,
  sx0: number,
  sy0: number,
  sx1: number,
  sy1: number,
  bx0: number,
  by0: number,
  bx1: number,
  by1: number,
): StrikeHit | null {
  const hitDist = BALL_R + STRIKER_R;
  const rx0 = bx0 - sx0;
  const ry0 = by0 - sy0;
  const dvx = bx1 - bx0 - (sx1 - sx0);
  const dvy = by1 - by0 - (sy1 - sy0);

  const a = dvx * dvx + dvy * dvy;
  let tHit: number;

  if (a < 1e-6) {
    if (rx0 * rx0 + ry0 * ry0 > hitDist * hitDist) return null;
    tHit = 0;
  } else {
    const b = 2 * (rx0 * dvx + ry0 * dvy);
    const c = rx0 * rx0 + ry0 * ry0 - hitDist * hitDist;
    if (c <= 0) {
      tHit = 0;
    } else {
      const disc = b * b - 4 * a * c;
      if (disc < 0) return null;
      const t = (-b - Math.sqrt(disc)) / (2 * a);
      if (t < 0 || t > 1) return null;
      tHit = t;
    }
  }

  const hx = bx0 + (bx1 - bx0) * tHit;
  const hy = by0 + (by1 - by0) * tHit;
  const hsx = sx0 + (sx1 - sx0) * tHit;
  const hsy = sy0 + (sy1 - sy0) * tHit;
  let nx = hx - hsx;
  let ny = hy - hsy;
  const dist = Math.hypot(nx, ny);
  if (dist < 1e-4) {
    const vmag = Math.hypot(striker.vx, striker.vy);
    if (vmag > 10) {
      nx = striker.vx / vmag;
      ny = striker.vy / vmag;
    } else {
      nx = 0;
      ny = -1;
    }
  } else {
    nx /= dist;
    ny /= dist;
  }

  return { t: tHit, nx, ny, hsx, hsy, hx, hy };
}

/**
 * Apply a strike to the ball.
 * @param assistedServe Shape serves into a guaranteed-fair arc (bots only).
 */
export function resolveStrike(
  state: SimState,
  side: Side,
  info: StrikeHit,
  assistedServe = false,
  emit?: EmitEvent,
): void {
  const { ball } = state;
  const striker = ofSide(state.strikers, side);
  const powered = striker.dashTicks > 0;

  if (
    !powered &&
    (state.tick - ofSide(ball.lastHitTick, side)) * FIXED_DT < 0.085
  ) {
    // Still in contact from a hit a moment ago: just keep them apart.
    const dist = Math.hypot(ball.x - striker.x, ball.y - striker.y);
    const minD = BALL_R + STRIKER_R;
    if (dist < minD && dist > 1e-4) {
      ball.x = striker.x + ((ball.x - striker.x) / dist) * minD;
      ball.y = striker.y + ((ball.y - striker.y) / dist) * minD;
    }
    return;
  }

  const wasServe = state.phase === "serve";
  if (wasServe) {
    if (state.server !== side) return;
    state.phase = "rally";
  }

  if (side === "left") ball.lastHitTick.left = state.tick;
  else ball.lastHitTick.right = state.tick;

  const minDist = BALL_R + STRIKER_R + 1.5;
  ball.x = info.hsx + info.nx * minDist;
  ball.y = info.hsy + info.ny * minDist;

  const svx = striker.vx;
  const svy = striker.vy;
  const swingSpeed = Math.hypot(svx, svy);

  // Soft progressive swing curve so careful mouse moves feel calm and
  // controllable, while fast deliberate whips still unleash punchy power.
  const rawSwing = clamp(swingSpeed / 1150, 0, 1);
  const powerCurve = Math.pow(rawSwing, 1.38);
  const effScale = 0.34 + powerCurve * 0.42;

  const rvx = ball.vx - svx * effScale;
  const rvy = ball.vy - svy * effScale;
  const vn = rvx * info.nx + rvy * info.ny;

  const tx = -info.ny;
  const ty = info.nx;
  const vt = (ball.vx - svx) * tx + (ball.vy - svy) * ty;

  const restitution = 0.48 + powerCurve * 0.16;
  let outVx = ball.vx;
  let outVy = ball.vy;

  if (vn < 0) {
    outVx -= (1 + restitution) * vn * info.nx;
    outVy -= (1 + restitution) * vn * info.ny;
  }

  const guideFactor = 0.12 + powerCurve * 0.16;
  outVx = outVx * (1 - powerCurve * 0.16) + svx * guideFactor;
  outVy = outVy * (1 - powerCurve * 0.16) + svy * guideFactor;

  // Hovering under the ball always "bumps" it up instead of letting it die.
  if (info.ny < -0.22 && svy <= 80 && !wasServe) {
    const popFloor = 330 + powerCurve * 150;
    if (outVy > -popFloor) outVy = -popFloor;
  }

  if (wasServe) {
    const dir = side === "left" ? 1 : -1;
    if (assistedServe) {
      const ai = ofSide(state.ai, side);
      const style = ai.serveStyle;
      const spread = ai.serveLift; // -1..1 per-serve variation
      if (style === 4) {
        // 2-touch toss serve: gentle mid-height toss in front of the server.
        outVx = dir * clamp(195 + spread * 30, 165, 230);
        outVy = -clamp(645 + ai.serveCurve * 30, 610, 685);
      } else {
        // Shape each serve archetype into its natural launch envelope while
        // preserving organic variation between serves of the same style.
        if (style === 1) {
          // High sky serve.
          outVx = dir * clamp(485 + spread * 48, 435, 545);
          outVy = -clamp(1040 + ai.serveCurve * 95, 930, 1150);
        } else if (style === 2) {
          // Deep drive serve.
          outVx = dir * clamp(810 + spread * 65, 740, 890);
          outVy = -clamp(585 + ai.serveCurve * 40, 545, 640);
        } else if (style === 3) {
          // Short float / drop serve.
          outVx = dir * clamp(560 + spread * 35, 520, 605);
          outVy = -clamp(785 + ai.serveCurve * 55, 725, 855);
        } else {
          // Standard mid-court arc serve.
          const boost = DIFFICULTIES.normal.serveSpeed;
          outVx =
            dir * clamp((635 + spread * 55) * boost, 575 * boost, 725 * boost);
          outVy = -clamp(675 + ai.serveCurve * 50, 620, 745);
        }

        // Final safety net: if spin or angle would clip the net, give a lift.
        const trial = predictBall(
          { ...ball, vx: outVx, vy: outVy, spin: 0 },
          2.8,
        );
        let clears = false;
        for (const p of trial) {
          const past =
            side === "left" ? p.x > NET_X + BALL_R : p.x < NET_X - BALL_R;
          if (past) {
            clears = true;
            break;
          }
          if (p.y + BALL_R >= FLOOR_Y) break;
        }
        if (!clears) {
          outVx = dir * Math.max(Math.abs(outVx), 620);
          outVy = -Math.max(Math.abs(outVy), 700);
        }
      }
    } else if (!powered) {
      if (Math.abs(outVx) < 380) outVx = dir * 500;
      if (outVy > -450) outVy = -560;
      if (swingSpeed > 650) outVx = clamp(outVx * 1.05, -980, 980);
    }
  }

  ball.spin = clamp(ball.spin * 0.45 - vt * 0.015, -24, 24);

  if (powered) {
    // Power push: straight down the dash line, bent a little by where the
    // ball sat on the striker, at full speed. The dash ends on contact.
    let dx = striker.dashX * 0.7 + info.nx * 0.3;
    let dy = striker.dashY * 0.7 + info.ny * 0.3;
    const mag = Math.hypot(dx, dy);
    if (mag < 1e-3) {
      dx = info.nx;
      dy = info.ny;
    } else {
      dx /= mag;
      dy /= mag;
    }
    outVx = dx * POWER_BALL_SPEED;
    outVy = dy * POWER_BALL_SPEED;
    ball.spin *= 0.3;
    striker.dashTicks = 0;
  } else {
    const outSpeed = Math.hypot(outVx, outVy);
    if (outSpeed > MAX_BALL_SPEED) {
      outVx = (outVx / outSpeed) * MAX_BALL_SPEED;
      outVy = (outVy / outSpeed) * MAX_BALL_SPEED;
    }
  }
  ball.vx = outVx;
  ball.vy = outVy;

  const outSpeed = Math.hypot(outVx, outVy);
  ball.ghostSide = side;
  ball.ghostTicks = GHOST_TICKS;
  ball.ghostDirX = outSpeed > 1 ? outVx / outSpeed : info.nx;
  ball.ghostDirY = outSpeed > 1 ? outVy / outSpeed : info.ny;

  if (state.lastSideHit === side) {
    state.touches += 1;
  } else {
    state.touches = 1;
  }
  state.lastSideHit = side;

  const intensity = powered
    ? 1
    : clamp((Math.abs(vn) + swingSpeed * 0.85) / 1150, 0.12, 1);
  ball.squash = 0.16 + intensity * 0.22;
  ball.squashAngle = Math.atan2(info.ny, info.nx);
  striker.hitFlash = 1;
  striker.hitPulse = 1;

  if (powered) {
    state.hitstop = 0.075;
  } else if (intensity > 0.62) {
    state.hitstop = 0.028 + (intensity - 0.62) * 0.045;
  }

  emit?.({
    kind: "hit",
    side,
    intensity,
    x: info.hsx + info.nx * STRIKER_R,
    y: info.hsy + info.ny * STRIKER_R,
    nx: info.nx,
    ny: info.ny,
    touches: state.touches,
    power: powered,
  });
}

function stepBall(state: SimState, subDt: number): void {
  const { ball } = state;
  if (state.phase === "serve") {
    const targetY = SERVE_BALL_Y + Math.sin(simTime(state) * 3.1) * 11;
    ball.y += (targetY - ball.y) * clamp(subDt * 12, 0, 1);
    ball.angle += subDt * 0.6;
    return;
  }
  const magX = ball.spin * ball.vy * 0.0042;
  const magY = -ball.spin * ball.vx * 0.0042;
  ball.vx += magX * subDt;
  ball.vy += (GRAVITY + magY) * subDt;

  const drag = Math.pow(0.996, subDt * 60);
  ball.vx *= drag;
  ball.vy *= drag;
  ball.spin *= Math.pow(0.992, subDt * 60);

  ball.x += ball.vx * subDt;
  ball.y += ball.vy * subDt;
  ball.angle += ball.spin * subDt + ball.vx * 0.0014 * subDt;
}

function collideNet(
  state: SimState,
  prevX: number,
  prevY: number,
  emit?: EmitEvent,
): void {
  const { ball, net } = state;
  const minD = BALL_R + NET_HALF_W;

  // Continuous crossing check: if the ball moved across NET_X during this
  // substep (either from high speed or from a striker pushing/pinching it
  // against the net) while below the net tape, bounce it back onto its
  // starting side so it can never clip through the net.
  const crossed =
    (prevX < NET_X && ball.x >= NET_X) || (prevX > NET_X && ball.x <= NET_X);
  if (crossed) {
    const spanX = ball.x - prevX;
    const t = Math.abs(spanX) > 1e-6 ? clamp((NET_X - prevX) / spanX, 0, 1) : 0;
    const yCross = prevY + (ball.y - prevY) * t;
    if (yCross > NET_TOP_Y - 8) {
      const sideSign = prevX < NET_X ? -1 : 1;
      ball.x = NET_X + sideSign * (minD + 0.5);
      const vn = ball.vx * sideSign;
      clearGhost(ball);
      if (vn < 0) {
        ball.vx -= 1.68 * vn * sideSign;
        const impact = clamp(Math.abs(vn) / 680, 0.2, 1);
        net.vel += Math.sign(-sideSign) * (160 + impact * 280);
        net.hitY = clamp(ball.y, NET_TOP_Y + 12, FLOOR_Y - 24);
        net.flash = 0.85;
        ball.squash = 0.1 + impact * 0.14;
        ball.squashAngle = sideSign > 0 ? 0 : Math.PI;
        ball.spin *= 0.8;
        if (Math.abs(vn) > 60)
          emit?.({ kind: "net", intensity: impact, y: ball.y });
      }
      return;
    }
  }

  if (ball.y + BALL_R <= NET_TOP_Y - 2) return;
  const closestY = clamp(ball.y, NET_TOP_Y, FLOOR_Y);
  const dx = ball.x - NET_X;
  const dy = ball.y - closestY;
  const dist = Math.hypot(dx, dy);
  if (dist >= minD) return;

  const prevSideSign = prevX < NET_X ? -1 : prevX > NET_X ? 1 : 0;
  let nx = dist > 1e-4 ? dx / dist : prevSideSign || Math.sign(ball.vx || -1);
  let ny = dist > 1e-4 ? dy / dist : -1;
  // Below the top tape, never resolve the ball onto the opposite side of the net.
  if (prevSideSign !== 0 && ball.y > NET_TOP_Y + 4 && nx * prevSideSign <= 0) {
    nx = prevSideSign;
    ny = 0;
  }
  ball.x = NET_X + nx * (minD + 0.5);
  ball.y = closestY + ny * (minD + 0.5);

  const vn = ball.vx * nx + ball.vy * ny;
  if (vn >= 0) return;
  clearGhost(ball);
  const isTopTape = closestY <= NET_TOP_Y + 2 && ny < -0.35;
  const rest = isTopTape ? 0.62 : 0.68;
  ball.vx -= (1 + rest) * vn * nx;
  ball.vy -= (1 + rest) * vn * ny;

  const impact = clamp(Math.abs(vn) / 680, 0.2, 1);
  net.vel += Math.sign(-nx || 1) * (160 + impact * 280);
  net.hitY = clamp(ball.y, NET_TOP_Y + 12, FLOOR_Y - 24);
  net.flash = 0.85;
  ball.squash = 0.1 + impact * 0.14;
  ball.squashAngle = Math.atan2(ny, nx);
  ball.spin *= 0.8;
  if (Math.abs(vn) > 60) emit?.({ kind: "net", intensity: impact, y: ball.y });
}

function collideWalls(state: SimState, emit?: EmitEvent): void {
  const { ball } = state;
  if (ball.x - BALL_R < WALL_LEFT) {
    ball.x = WALL_LEFT + BALL_R;
    if (ball.vx < 0) {
      clearGhost(ball);
      const str = clamp(Math.abs(ball.vx) / 700, 0.15, 1);
      ball.vx = Math.abs(ball.vx) * 0.72;
      state.wallFlash.left = Math.max(state.wallFlash.left, str);
      ball.squash = 0.08 + str * 0.14;
      ball.squashAngle = 0;
      emit?.({ kind: "wall", side: "left", intensity: str, y: ball.y });
    }
  } else if (ball.x + BALL_R > WALL_RIGHT) {
    ball.x = WALL_RIGHT - BALL_R;
    if (ball.vx > 0) {
      clearGhost(ball);
      const str = clamp(Math.abs(ball.vx) / 700, 0.15, 1);
      ball.vx = -Math.abs(ball.vx) * 0.72;
      state.wallFlash.right = Math.max(state.wallFlash.right, str);
      ball.squash = 0.08 + str * 0.14;
      ball.squashAngle = Math.PI;
      emit?.({ kind: "wall", side: "right", intensity: str, y: ball.y });
    }
  }

  if (ball.y - BALL_R < CEIL_LIMIT) {
    ball.y = CEIL_LIMIT + BALL_R;
    ball.vy = Math.abs(ball.vy) * 0.5;
  }
}

function collideFloor(state: SimState, emit?: EmitEvent): void {
  const { ball } = state;
  if (ball.y + BALL_R < FLOOR_Y) return;
  ball.y = FLOOR_Y - BALL_R;
  clearGhost(ball);
  const impactSpd = Math.abs(ball.vy);
  if (impactSpd > 80) {
    const str = clamp(impactSpd / 750, 0.15, 1);
    ball.vy = -impactSpd * 0.46;
    ball.vx *= 0.82;
    ball.spin *= 0.7;
    ball.squash = 0.12 + str * 0.16;
    ball.squashAngle = Math.PI * 0.5;
    emit?.({ kind: "floor", intensity: str, x: ball.x });
  } else {
    ball.vy = 0;
    ball.vx *= 0.92;
  }
  if (state.phase === "rally") {
    scorePoint(state, opposite(sideOfX(ball.x)), "floor", emit);
  }
}

/** Possession clock: whoever holds the ball too long concedes the point. */
function updatePossession(state: SimState, emit?: EmitEvent): void {
  if (state.phase === "serve") {
    state.possessionTicks += 1;
    if (state.possessionTicks >= POSSESSION_LIMIT_TICKS) {
      scorePoint(state, opposite(state.server), "stall", emit);
    }
    return;
  }
  if (state.phase !== "rally") return;
  const holder = sideOfX(state.ball.x);
  if (holder !== state.possessionSide) {
    state.possessionSide = holder;
    state.possessionTicks = 0;
    if (state.lastSideHit !== null && state.lastSideHit !== holder) {
      state.rallyCrossings += 1;
    }
    return;
  }
  state.possessionTicks += 1;
  if (state.possessionTicks >= POSSESSION_LIMIT_TICKS) {
    scorePoint(state, opposite(holder), "stall", emit);
  }
}

function decayVisuals(state: SimState, dt: number): void {
  const { net } = state;
  const netAcc = -220 * net.offset - 11.5 * net.vel;
  net.vel += netAcc * dt;
  net.offset += net.vel * dt;
  net.flash = Math.max(0, net.flash - dt * 3.5);

  for (const side of SIDES) {
    const st = ofSide(state.strikers, side);
    st.hitFlash = Math.max(0, st.hitFlash - dt * 5.2);
    st.hitPulse = Math.max(0, st.hitPulse - dt * 4.2);
    const flash = Math.max(0, ofSide(state.wallFlash, side) - dt * 3.8);
    if (side === "left") state.wallFlash.left = flash;
    else state.wallFlash.right = flash;
  }
  state.ball.squash = Math.max(0, state.ball.squash - dt * 3.1);
  state.floorFlash.alpha = Math.max(0, state.floorFlash.alpha - dt * 1.45);
}

/**
 * Advance the simulation exactly one fixed tick.
 * Deterministic for pointer drivers (AI drivers use Math.random).
 */
export function stepPhysics(
  state: SimState,
  input: StepInput,
  emit?: EmitEvent,
): void {
  if (state.phase === "over") return;
  const dt = FIXED_DT;
  state.tick += 1;

  if (state.hitstop > 0) {
    // Impact freeze: the ball and clocks hold still, but strikers keep
    // tracking their input so the cursor never feels laggy (and a hitstop the
    // client failed to predict cannot desync its own striker).
    state.hitstop = Math.max(0, state.hitstop - dt);
    driveStriker(state, "left", input.left, true, emit);
    driveStriker(state, "right", input.right, true, emit);
    decayVisuals(state, dt);
    return;
  }

  if (state.startTicks > 0) {
    // Serve countdown: hands move freely, the ball floats untouchable and
    // the possession clock waits.
    state.startTicks -= 1;
    driveStriker(state, "left", input.left, true, emit);
    driveStriker(state, "right", input.right, true, emit);
    // Bots line up behind the serve ball but start their swing only at GO.
    for (const side of SIDES) {
      const ai = ofSide(state.ai, side);
      ai.servePhase = 0;
      ai.serveTimer = 0;
      ai.swingCommit = 0;
    }
    stepBall(state, dt);
    tickTimers(state);
    decayVisuals(state, dt);
    return;
  }

  if (state.phase === "scored") {
    state.phaseTimer += dt;
    const done = isMatchDone(state);
    if (done && state.phaseTimer >= 0.9) {
      state.phase = "over";
      state.winner = state.scores.left > state.scores.right ? "left" : "right";
      emit?.({ kind: "matchOver", winner: state.winner });
      return;
    }
    if (!done && state.phaseTimer >= 1.05) {
      resetForServe(state, state.lastScorer, emit);
      return;
    }
  }

  const left = state.strikers.left;
  const right = state.strikers.right;
  const lx0 = left.x;
  const ly0 = left.y;
  const rx0 = right.x;
  const ry0 = right.y;

  driveStriker(state, "left", input.left, false, emit);
  driveStriker(state, "right", input.right, false, emit);

  const lx1 = left.x;
  const ly1 = left.y;
  const rx1 = right.x;
  const ry1 = right.y;
  const subDt = dt / SUBSTEPS;
  const { ball } = state;

  for (let s = 0; s < SUBSTEPS; s++) {
    const f0 = s / SUBSTEPS;
    const f1 = (s + 1) / SUBSTEPS;
    const bx0 = ball.x;
    const by0 = ball.y;

    stepBall(state, subDt);

    if (state.phase === "serve" || state.phase === "rally") {
      const lHit = checkSweptStrike(
        left,
        lx0 + (lx1 - lx0) * f0,
        ly0 + (ly1 - ly0) * f0,
        lx0 + (lx1 - lx0) * f1,
        ly0 + (ly1 - ly0) * f1,
        bx0,
        by0,
        ball.x,
        ball.y,
      );
      if (lHit && !isGhosted(state, "left", lHit)) {
        resolveStrike(state, "left", lHit, input.left.kind === "ai", emit);
        collideNet(state, bx0, by0, emit);
      }
      const rHit = checkSweptStrike(
        right,
        rx0 + (rx1 - rx0) * f0,
        ry0 + (ry1 - ry0) * f0,
        rx0 + (rx1 - rx0) * f1,
        ry0 + (ry1 - ry0) * f1,
        bx0,
        by0,
        ball.x,
        ball.y,
      );
      if (rHit && !isGhosted(state, "right", rHit)) {
        resolveStrike(state, "right", rHit, input.right.kind === "ai", emit);
        collideNet(state, bx0, by0, emit);
      }
    }

    collideNet(state, bx0, by0, emit);
    collideWalls(state, emit);
    collideFloor(state, emit);
  }

  updatePossession(state, emit);
  tickTimers(state);
  decayVisuals(state, dt);
}

/** Per-tick countdowns: power cooldowns, dashes and the ball's ghosting. */
function tickTimers(state: SimState): void {
  const { left, right } = state.strikers;
  if (left.powerCooldown > 0) left.powerCooldown -= 1;
  if (right.powerCooldown > 0) right.powerCooldown -= 1;
  if (left.dashTicks > 0) left.dashTicks -= 1;
  if (right.dashTicks > 0) right.dashTicks -= 1;
  const { ball } = state;
  if (ball.ghostTicks > 0) ball.ghostTicks -= 1;
  if (ball.ghostSide !== null && ball.ghostTicks <= 0) {
    const striker = ofSide(state.strikers, ball.ghostSide);
    const dist = Math.hypot(ball.x - striker.x, ball.y - striker.y);
    if (dist >= BALL_R + STRIKER_R) ball.ghostSide = null;
  }
}

/**
 * Create a waiting-room warmup state where `side` has its half of the court
 * to juggle and practice while waiting for an opponent.
 */
export function createPracticeState(side: Side): SimState {
  const state = createSimState({ winScore: 0 });
  startMatch(state, side);
  state.startTicks = 0;
  state.phase = "rally";
  const midX = side === "left" ? NET_X * 0.5 : NET_X * 1.5;
  state.ball.x = midX;
  state.ball.y = 260;
  state.ball.vx = 0;
  state.ball.vy = 0;
  parkStriker(state, side, midX, 490);
  // Hide the empty opponent seat off the court so only the player is visible.
  const opp = opposite(side);
  parkStriker(state, opp, opp === "left" ? -200 : WORLD_W + 200, 490);
  return state;
}

/**
 * Advance a waiting-room half-court practice tick for `side`:
 * - Center line (`NET_X`) acts as a full-height bounce wall keeping the ball
 *   on `side`'s half.
 * - Floor bounces keep the ball playfully in motion and never score.
 * - No possession clock or match-over transitions.
 */
export function stepPracticePhysics(
  state: SimState,
  side: Side,
  rawX: number,
  rawY: number,
  power: boolean,
  emit?: EmitEvent,
): void {
  const dt = FIXED_DT;
  state.tick += 1;

  if (state.hitstop > 0) {
    state.hitstop = Math.max(0, state.hitstop - dt);
    updatePointerStriker(state, side, rawX, rawY, power, true, emit);
    decayVisuals(state, dt);
    return;
  }

  const striker = ofSide(state.strikers, side);
  const sx0 = striker.x;
  const sy0 = striker.y;

  updatePointerStriker(state, side, rawX, rawY, power, false, emit);

  const sx1 = striker.x;
  const sy1 = striker.y;
  const subDt = dt / SUBSTEPS;
  const { ball, net } = state;
  const centerWall =
    side === "left" ? NET_X - NET_HALF_W - BALL_R : NET_X + NET_HALF_W + BALL_R;

  for (let s = 0; s < SUBSTEPS; s++) {
    const f0 = s / SUBSTEPS;
    const f1 = (s + 1) / SUBSTEPS;
    const bx0 = ball.x;
    const by0 = ball.y;

    stepBall(state, subDt);

    const hit = checkSweptStrike(
      striker,
      sx0 + (sx1 - sx0) * f0,
      sy0 + (sy1 - sy0) * f0,
      sx0 + (sx1 - sx0) * f1,
      sy0 + (sy1 - sy0) * f1,
      bx0,
      by0,
      ball.x,
      ball.y,
    );
    if (hit && !isGhosted(state, side, hit)) {
      resolveStrike(state, side, hit, false, emit);
      // In warmup mode, tapping a low ball near the floor/corner always scoops
      // it back into the air instead of pinning it against the corner.
      if (ball.y > FLOOR_Y - 80 && ball.vy > -380) {
        ball.vy = -460;
      }
    }

    // Full-height invisible barrier at the center line keeps the ball on our half.
    if (side === "left" && ball.x > centerWall) {
      ball.x = centerWall;
      if (ball.vx > 0) {
        clearGhost(ball);
        const impact = clamp(Math.abs(ball.vx) / 700, 0.18, 1);
        ball.vx = -Math.abs(ball.vx) * 0.74;
        ball.squash = 0.09 + impact * 0.14;
        ball.squashAngle = Math.PI;
        net.vel += 140 + impact * 220;
        net.hitY = clamp(ball.y, NET_TOP_Y + 12, FLOOR_Y - 24);
        net.flash = 0.75;
        emit?.({ kind: "net", intensity: impact, y: ball.y });
      }
    } else if (side === "right" && ball.x < centerWall) {
      ball.x = centerWall;
      if (ball.vx < 0) {
        clearGhost(ball);
        const impact = clamp(Math.abs(ball.vx) / 700, 0.18, 1);
        ball.vx = Math.abs(ball.vx) * 0.74;
        ball.squash = 0.09 + impact * 0.14;
        ball.squashAngle = 0;
        net.vel -= 140 + impact * 220;
        net.hitY = clamp(ball.y, NET_TOP_Y + 12, FLOOR_Y - 24);
        net.flash = 0.75;
        emit?.({ kind: "net", intensity: impact, y: ball.y });
      }
    }

    collideWalls(state, emit);

    // Lively floor bounce (never scores, never dies flat or wedges in a corner).
    if (ball.y + BALL_R >= FLOOR_Y) {
      ball.y = FLOOR_Y - BALL_R;
      clearGhost(ball);
      const impactSpd = Math.abs(ball.vy);
      const str = clamp(impactSpd / 750, 0.15, 1);
      ball.vy = -Math.max(impactSpd * 0.72, 440);
      ball.vx *= 0.88;
      // Nudge away from corners so the ball can never get trapped on the floor.
      const minWall = side === "left" ? WALL_LEFT + BALL_R : centerWall;
      const maxWall = side === "left" ? centerWall : WALL_RIGHT - BALL_R;
      if (ball.x < minWall + 75) {
        ball.vx = Math.max(ball.vx, 175);
      } else if (ball.x > maxWall - 75) {
        ball.vx = Math.min(ball.vx, -175);
      }
      ball.spin *= 0.7;
      ball.squash = 0.12 + str * 0.15;
      ball.squashAngle = Math.PI * 0.5;
      state.touches = 0;
      if (impactSpd > 75) {
        emit?.({ kind: "floor", intensity: str, x: ball.x });
      }
    }
  }

  tickTimers(state);
  decayVisuals(state, dt);
}
