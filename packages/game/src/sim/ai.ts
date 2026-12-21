import {
  BALL_R,
  CEIL_LIMIT,
  FIXED_DT,
  FLOOR_Y,
  GRAVITY,
  NET_HALF_W,
  NET_TOP_Y,
  NET_X,
  POWER_BALL_SPEED,
  STRIKER_MAX_Y,
  STRIKER_MIN_Y,
  WALL_LEFT,
  WALL_RIGHT,
  WORLD_W,
} from "../constants.ts";
import type { DifficultyConfig } from "../constants.ts";
import type {
  AIState,
  BallState,
  EmitEvent,
  PredictionPoint,
  Side,
  SimState,
} from "../types.ts";
import {
  clamp,
  ofSide,
  opposite,
  POSSESSION_LIMIT_TICKS,
  sideMaxX,
  sideMinX,
  simTime,
  startDash,
  stepDash,
} from "./helpers.ts";

const NEVER = -1_000_000;
/** Minimum playable Y for an intercept: keeps bots from hugging the ceiling. */
const PLAYABLE_MIN_Y = 160;
/** Comfortable vertical band for attacking spikes near the net. */
const SPIKE_MIN_Y = 185;
const SPIKE_MAX_Y = NET_TOP_Y - 34;

export function createAIState(targetX = 0, targetY = 0): AIState {
  return {
    targetX,
    targetY,
    thinkTimer: 0,
    reactTimer: 0,
    noiseX: 0,
    noiseY: 0,
    servePhase: 0,
    serveTimer: 0,
    serveDelay: 0.36,
    serveLift: 0,
    serveStyle: 0,
    serveCurve: 0,
    wantSpike: false,
    wantSet: false,
    aimX: targetX < NET_X ? 960 : 320,
    planHitTick: NEVER,
    swingCommit: 0,
    followThrough: 0,
    swingVecX: 0,
    swingVecY: 0,
    idleOffsetX: 0,
    idleOffsetY: 0,
    interceptTime: 1,
  };
}

/** Reset per-point serve and swing timers on an AI striker. */
export function resetAIForServe(ai: AIState): void {
  ai.servePhase = 0;
  ai.serveTimer = 0;
  ai.swingCommit = 0;
  ai.followThrough = 0;
  ai.planHitTick = NEVER;
  ai.thinkTimer = 0;
  ai.reactTimer = 0;
}

/**
 * Ballistic preview of the ball (ignores strikers); used by the AI.
 * Matches air drag, spin decay, walls, ceiling bounce and net rebounds so
 * high serves and lobs stay predictable all the way down.
 */
export function predictBall(ball: BallState, maxTime = 3.0): PredictionPoint[] {
  const dt = FIXED_DT;
  let px = ball.x;
  let py = ball.y;
  let pvx = ball.vx;
  let pvy = ball.vy;
  let pspin = ball.spin;
  const pts: PredictionPoint[] = [];

  for (let t = dt; t <= maxTime; t += dt) {
    const ax = pspin * pvy * 0.0042;
    const ay = GRAVITY - pspin * pvx * 0.0042;
    pvx = (pvx + ax * dt) * 0.996;
    pvy = (pvy + ay * dt) * 0.996;
    pspin *= 0.992;
    px += pvx * dt;
    py += pvy * dt;

    if (px - BALL_R < WALL_LEFT) {
      px = WALL_LEFT + BALL_R;
      pvx = Math.abs(pvx) * 0.72;
    } else if (px + BALL_R > WALL_RIGHT) {
      px = WALL_RIGHT - BALL_R;
      pvx = -Math.abs(pvx) * 0.72;
    }

    if (py - BALL_R < CEIL_LIMIT) {
      py = CEIL_LIMIT + BALL_R;
      pvy = Math.abs(pvy) * 0.5;
    }

    if (py + BALL_R > NET_TOP_Y - 2 && py < FLOOR_Y) {
      const closestY = clamp(py, NET_TOP_Y, FLOOR_Y);
      const dx = px - NET_X;
      const dy = py - closestY;
      const distSq = dx * dx + dy * dy;
      const minD = BALL_R + NET_HALF_W;
      if (distSq < minD * minD) {
        const dist = Math.sqrt(distSq);
        const nx = dist > 1e-4 ? dx / dist : Math.sign(pvx || -1);
        const ny = dist > 1e-4 ? dy / dist : -1;
        px = NET_X + nx * (minD + 0.5);
        py = closestY + ny * (minD + 0.5);
        const vn = pvx * nx + pvy * ny;
        if (vn < 0) {
          const isTopTape = closestY <= NET_TOP_Y + 2 && ny < -0.35;
          const rest = isTopTape ? 0.62 : 0.68;
          pvx -= (1 + rest) * vn * nx;
          pvy -= (1 + rest) * vn * ny;
          pspin *= 0.8;
        }
      }
    }

    pts.push({ t, x: px, y: py, vx: pvx, vy: pvy });
    if (py + BALL_R >= FLOOR_Y) break;
  }
  return pts;
}

/**
 * True when `side` just played the ball and it is already on its way over
 * the net: a bot leaves it alone instead of chasing it and knocking it back.
 */
function headingOver(state: SimState, side: Side): boolean {
  if (state.lastSideHit !== side) return false;
  const { ball } = state;
  const towardNet = side === "left" ? ball.vx > 60 : ball.vx < -60;
  if (!towardNet) return false;
  for (const p of predictBall(ball, 1.8)) {
    if (side === "left" ? p.x > NET_X + BALL_R : p.x < NET_X - BALL_R) {
      return true;
    }
  }
  return false;
}

/**
 * Would a power push straight from the striker through (`targetX`, `targetY`)
 * clear the net cleanly (with margin for ball drop & contact-normal bend) and
 * land well onto the opponent's half?
 */
function powerLineClears(
  state: SimState,
  side: Side,
  targetX: number,
  targetY: number,
): boolean {
  const striker = ofSide(state.strikers, side);
  const { ball } = state;
  const dx = targetX - striker.x;
  const dy = targetY - striker.y;
  const mag = Math.hypot(dx, dy);
  if (mag < 1e-3) return false;
  const ux = dx / mag;
  const uy = dy / mag;
  const facing = side === "left" ? 1 : -1;
  if (ux * facing < 0.42) return false;
  // Don't power-smash downward unless the ball is clearly above the net tape.
  if (uy > 0.05 && targetY > NET_TOP_Y - 72) return false;
  // Simulate from the expected contact spot with a slight downward worst-case
  // bias so marginal net-tape clips are rejected.
  const testUy = clamp(uy + 0.04, -0.95, 0.95);
  const testLen = Math.hypot(ux, testUy) || 1;
  const path = predictBall(
    {
      ...ball,
      x: targetX,
      y: targetY,
      vx: (ux / testLen) * POWER_BALL_SPEED,
      vy: (testUy / testLen) * POWER_BALL_SPEED,
      spin: 0,
    },
    1.5,
  );
  let crossed = false;
  for (const p of path) {
    const past = side === "left" ? p.x > NET_X : p.x < NET_X;
    if (!crossed && past) {
      if (p.y > NET_TOP_Y - BALL_R - 22) return false;
      crossed = true;
    }
  }
  const last = path[path.length - 1];
  if (!crossed || !last) return false;
  // Must carry well past the net rather than dropping straight down by the post.
  return side === "left" ? last.x > NET_X + 65 : last.x < NET_X - 65;
}

/** Pick a serve archetype weighted by bot difficulty. */
function pickServeStyle(cfg: DifficultyConfig): 0 | 1 | 2 | 3 | 4 {
  const r = Math.random();
  if (cfg.spikeChance < 0.5) {
    // Easy: mostly standard & high arcs, occasional float, rare 2-touch toss.
    if (r < 0.44) return 0;
    if (r < 0.74) return 1;
    if (r < 0.94) return 3;
    return 4;
  }
  if (cfg.spikeChance < 0.85) {
    // Normal: balanced variety across all five archetypes.
    if (r < 0.28) return 0;
    if (r < 0.5) return 1;
    if (r < 0.7) return 2;
    if (r < 0.86) return 3;
    return 4;
  }
  // Hard: aggressive mix with more deep drives, sky serves, and 2-touch tosses.
  if (r < 0.18) return 0;
  if (r < 0.4) return 1;
  if (r < 0.68) return 2;
  if (r < 0.82) return 3;
  return 4;
}

/** Pick a varied target X on the opponent's half of the court. */
function pickAimX(
  side: Side,
  opponentX: number,
  cfg: DifficultyConfig,
): number {
  const isRight = side === "right";
  const jitter = (Math.random() - 0.5) * 110;
  // Higher difficulties intentionally place shots away from the opponent more often;
  // lower difficulties mostly return into general playable court areas.
  const smartChance = clamp(cfg.spikeChance, 0.15, 0.78);
  if (Math.random() > smartChance) {
    return isRight
      ? clamp(150 + Math.random() * 380, 105, 550)
      : clamp(750 + Math.random() * 380, 730, 1175);
  }
  if (isRight) {
    const base = opponentX < 350 ? 510 : 150;
    return clamp(base + jitter, 95, 560);
  }
  const base = opponentX > 930 ? 770 : 1130;
  return clamp(base + jitter, 720, 1185);
}

/**
 * Refresh per-shot decisions whenever a new hit happens so the bot commits
 * cleanly instead of re-rolling random choices on every think tick.
 */
function refreshShotPlan(
  state: SimState,
  side: Side,
  ai: AIState,
  cfg: DifficultyConfig,
): void {
  const { ball } = state;
  const latestHit = Math.max(ball.lastHitTick.left, ball.lastHitTick.right);
  const hitKey =
    latestHit === NEVER && state.phase === "rally" ? -1 : latestHit;
  if (hitKey === ai.planHitTick) return;
  ai.planHitTick = hitKey;

  const oppX = ofSide(state.strikers, opposite(side)).x;
  ai.idleOffsetX = (Math.random() - 0.5) * 44;
  ai.idleOffsetY = (Math.random() - 0.5) * 22;

  if (state.lastSideHit === side) {
    // We just hit the ball: end active swing and coast briefly into follow-through.
    if (ai.swingCommit > 0) {
      ai.swingCommit = 0;
      ai.followThrough = 0.14 + Math.random() * 0.08;
    }
    const deepSelfSet = Math.abs(ball.x - NET_X) > 360;
    ai.wantSpike =
      !deepSelfSet && Math.random() < Math.min(0.9, cfg.spikeChance + 0.1);
    ai.wantSet = false;
    ai.aimX = pickAimX(side, oppX, cfg);
    ai.noiseX = (Math.random() - 0.5) * 2 * cfg.predNoise * 0.6;
    ai.noiseY = (Math.random() - 0.5) * 2 * cfg.predNoise * 0.45;
    ai.thinkTimer = Math.min(ai.thinkTimer, 0.045);
    ai.reactTimer = 0;
    return;
  }

  // Opponent struck the ball: natural human perception delay + per-shot read.
  // Fast spikes/smashes take realistic human reaction time to read and carry
  // larger spatial error, while high serves/lobs hang long enough that all
  // bots read them smoothly.
  const ballSpd = Math.hypot(ball.vx, ball.vy);
  const fastDrive =
    (Math.abs(ball.vx) > 600 && ballSpd > 800) || ballSpd > 1120;
  const speedDelay = fastDrive ? 1.45 : 1;
  const speedNoise = fastDrive ? 2.2 : 1;
  const baseReact = cfg.reactionDelay * 1.45 + (fastDrive ? 0.12 : 0.055);
  ai.reactTimer = baseReact * speedDelay * (0.85 + Math.random() * 0.35);
  ai.thinkTimer = ai.reactTimer;
  ai.noiseX = (Math.random() - 0.5) * 2 * cfg.predNoise * speedNoise;
  ai.noiseY = (Math.random() - 0.5) * 2 * cfg.predNoise * 0.7 * speedNoise;
  ai.wantSpike = Math.random() < cfg.spikeChance;
  ai.wantSet = Math.random() < 0.22;
  ai.aimX = pickAimX(side, oppX, cfg);
}

/**
 * Choose a reachable, playable intercept along the predicted trajectory.
 * Never picks off-screen / ceiling points, so high serves are waited out
 * calmly at receiving height instead of chased into the ceiling.
 */
function chooseIntercept(
  traj: readonly PredictionPoint[],
  side: Side,
  strikerX: number,
  strikerY: number,
  wantSpike: boolean,
  cfg: DifficultyConfig,
  fastIncoming: boolean,
): { point: PredictionPoint; spike: boolean } | null {
  const isRight = side === "right";
  const reachSpeed = cfg.maxSpeed * 0.84;

  let spikeCand: PredictionPoint | null = null;
  let receiveCand: PredictionPoint | null = null;
  let digCand: PredictionPoint | null = null;
  let prevVx = 0;

  for (const p of traj) {
    // Humans don't pre-calculate exact fast bank rebounds off the back wall
    // before the ball hits the wall; react to the bounce once it happens.
    // Slow/high lobs that softly kiss the wall are still tracked cleanly.
    const bouncedWall =
      prevVx !== 0 &&
      p.vx * prevVx < 0 &&
      (fastIncoming || Math.abs(prevVx) > 560);
    if (bouncedWall) break;
    prevVx = p.vx;

    const onMySide = isRight
      ? p.x > NET_X + BALL_R + 10
      : p.x < NET_X - BALL_R - 10;
    if (!onMySide) continue;
    if (p.y < PLAYABLE_MIN_Y) continue;

    if (p.y <= FLOOR_Y - BALL_R - 10) {
      digCand = p;
    }

    const dist = Math.hypot(p.x - strikerX, p.y - strikerY);
    const reachable = dist <= reachSpeed * p.t + 34;

    // Only step up to spike a playable hanging arc, not a horizontal missile
    // or a vertical sky-bomb falling at terminal velocity.
    if (
      !spikeCand &&
      wantSpike &&
      reachable &&
      p.y >= SPIKE_MIN_Y &&
      p.y <= SPIKE_MAX_Y &&
      Math.abs(p.x - NET_X) < 355 &&
      Math.abs(p.vx) < 620 &&
      p.vy > -220 &&
      p.vy < 720
    ) {
      spikeCand = p;
    }

    if (!receiveCand && reachable && p.vy > -35) {
      // Wait slightly lower for steep sky-high bombs; meet normal arcs comfortably.
      const minReceiveY = p.vy > 700 ? 375 : 325;
      if (p.y >= minReceiveY && p.y <= FLOOR_Y - 46) {
        receiveCand = p;
      }
    }

    if (spikeCand && receiveCand) break;
  }

  if (spikeCand) return { point: spikeCand, spike: true };
  if (receiveCand) return { point: receiveCand, spike: false };
  if (digCand) return { point: digCand, spike: false };
  return null;
}

/**
 * When repositioning behind or beneath the ball, arc cleanly underneath it
 * instead of plowing straight through the front or top of the ball (which
 * would otherwise spike it into our own floor or back wall).
 */
function avoidWrongSideCollision(
  tx: number,
  ty: number,
  strikerX: number,
  strikerY: number,
  ball: BallState,
  backDir: number,
  minX: number,
  maxX: number,
): { x: number; y: number } {
  const bx = ball.x + ball.vx * 0.04;
  const by = ball.y + ball.vy * 0.04;
  const distToBall = Math.hypot(bx - strikerX, by - strikerY);
  if (distToBall > 175) return { x: tx, y: ty };

  const inFrontOfBall = (bx - strikerX) * backDir > -10;
  const targetBehindBall = (tx - bx) * backDir > -12;
  const aboveBall = strikerY < by + 28;

  if ((inFrontOfBall && targetBehindBall) || (aboveBall && ty > by - 10)) {
    const segX = tx - strikerX;
    const segY = ty - strikerY;
    const segLenSq = segX * segX + segY * segY;
    if (segLenSq > 100) {
      const proj = clamp(
        ((bx - strikerX) * segX + (by - strikerY) * segY) / segLenSq,
        0,
        1,
      );
      const closestX = strikerX + segX * proj;
      const closestY = strikerY + segY * proj;
      const clearance = Math.hypot(bx - closestX, by - closestY);
      if (clearance < BALL_R + 46) {
        const underY = clamp(by + 92, STRIKER_MIN_Y, STRIKER_MAX_Y);
        const safeX =
          aboveBall && Math.abs(bx - strikerX) < 55
            ? clamp(bx + backDir * 82, minX, maxX)
            : tx;
        return { x: safeX, y: Math.max(ty, underY) };
      }
    }
  }
  return { x: tx, y: ty };
}

export function updateAIStriker(
  state: SimState,
  side: Side,
  cfg: DifficultyConfig,
  frozen = false,
  emit?: EmitEvent,
): void {
  const dt = FIXED_DT;
  const striker = ofSide(state.strikers, side);
  const ai = ofSide(state.ai, side);
  const isRight = side === "right";
  const backDir = isRight ? 1 : -1;
  const fwdDir = -backDir;
  const minX = sideMinX(side);
  const maxX = sideMaxX(side);
  const homeX = isRight ? 905 : 375;
  const homeY = 460;
  const { ball } = state;
  const time = simTime(state);

  if (striker.dashTicks > 0) {
    if (!frozen) stepDash(striker, minX, maxX);
    const control = ofSide(state.controls, side);
    control.targetX = striker.x;
    control.targetY = striker.y;
    return;
  }

  const isServing = state.phase === "serve" && state.server === side;

  if (isServing) {
    if (ai.servePhase === 0 && ai.serveTimer === 0) {
      ai.serveStyle = pickServeStyle(cfg);
      ai.serveDelay = 0.24 + Math.random() * 0.32;
      ai.serveLift = (Math.random() - 0.5) * 2;
      ai.serveCurve = (Math.random() - 0.5) * 2;
      ai.noiseX = (Math.random() - 0.5) * 2 * cfg.predNoise;
      ai.noiseY = (Math.random() - 0.5) * 2 * cfg.predNoise;
    }
    ai.serveTimer += dt;
    // Archetype staging geometry (settle spot, pullback, and swing-through).
    const style = ai.serveStyle;
    const settleBack =
      style === 1 ? 34 : style === 2 ? 62 : style === 4 ? 18 : 48;
    const settleDown =
      style === 1 ? 66 : style === 2 ? 22 : style === 4 ? 64 : 42;
    const pullBack =
      style === 1
        ? 48
        : style === 2
          ? 96
          : style === 3
            ? 62
            : style === 4
              ? 22
              : 80;
    const pullDown =
      style === 1
        ? 94
        : style === 2
          ? 28
          : style === 3
            ? 52
            : style === 4
              ? 86
              : 50;
    const pullDuration = style === 2 ? 0.2 : style === 3 ? 0.14 : 0.17;

    if (ai.servePhase === 0) {
      // Relaxed settle with subtle organic drift instead of snapping to one point.
      const sway = Math.sin(time * 2.4 + ai.serveCurve * 3) * 6;
      ai.targetX = ball.x + backDir * (settleBack + ai.serveLift * 7) + sway;
      ai.targetY = ball.y + settleDown + ai.serveCurve * 8;
      if (ai.serveTimer > ai.serveDelay) {
        ai.servePhase = 1;
        ai.serveTimer = 0.0001;
      }
    } else if (ai.servePhase === 1) {
      // Curved wind-up arc before swinging through.
      const u = clamp(ai.serveTimer / pullDuration, 0, 1);
      const arc = Math.sin(u * Math.PI);
      const bx = settleBack + (pullBack - settleBack) * u;
      const by =
        settleDown +
        (pullDown - settleDown) * u +
        arc * (12 + ai.serveCurve * 10);
      ai.targetX = ball.x + backDir * bx;
      ai.targetY = ball.y + by;
      if (ai.serveTimer > pullDuration) {
        ai.servePhase = 2;
        ai.serveTimer = 0.0001;
      }
    } else {
      // Swing through the ball along the archetype's launch angle.
      if (style === 1) {
        // High sky serve: drive steeply upward and slightly forward.
        ai.targetX = ball.x + fwdDir * (22 + ai.serveLift * 5);
        ai.targetY = ball.y - (52 + ai.serveCurve * 6);
      } else if (style === 2) {
        // Deep drive serve: flatter, punchier forward whip.
        ai.targetX = ball.x + fwdDir * 44;
        ai.targetY = ball.y - (16 + ai.serveLift * 5);
      } else if (style === 3) {
        // Short float serve: gentle lofted push.
        ai.targetX = ball.x + fwdDir * 24;
        ai.targetY = ball.y - (32 + ai.serveLift * 5);
      } else if (style === 4) {
        // 2-touch toss serve: pop straight up on our own half, then hit touch 2.
        ai.targetX = ball.x + fwdDir * 10;
        ai.targetY = ball.y - 46;
      } else {
        // Standard arc serve with slight natural variation.
        ai.targetX = ball.x + fwdDir * (32 + ai.serveLift * 6);
        ai.targetY = ball.y - (26 + ai.serveCurve * 7);
      }
    }
    ai.interceptTime = 0.2;
  } else if (state.phase === "scored" || state.phase === "over") {
    ai.swingCommit = 0;
    ai.followThrough = 0;
    ai.targetX = homeX + ai.idleOffsetX * 0.6;
    ai.targetY = homeY + ai.idleOffsetY * 0.5 + Math.sin(time * 1.8) * 5;
    ai.interceptTime = 0.9;
  } else {
    refreshShotPlan(state, side, ai, cfg);

    if (ai.followThrough > 0) {
      ai.followThrough = Math.max(0, ai.followThrough - dt);
    }
    if (ai.reactTimer > 0) {
      ai.reactTimer = Math.max(0, ai.reactTimer - dt);
    }

    if (ai.swingCommit > 0) {
      ai.swingCommit -= dt;
      ai.targetX += ai.swingVecX * dt * 0.45;
      ai.targetY += ai.swingVecY * dt * 0.45;
    } else {
      ai.thinkTimer -= dt;
      const goingOver = headingOver(state, side);

      if (ai.thinkTimer <= 0) {
        ai.thinkTimer = Math.max(0.035, cfg.reactionDelay);

        const fastIncoming = Math.abs(ball.vx) > 680;
        const traj = goingOver ? [] : predictBall(ball, 3.2);
        const pick = goingOver
          ? null
          : chooseIntercept(
              traj,
              side,
              striker.x,
              striker.y,
              ai.wantSpike,
              cfg,
              fastIncoming,
            );

        if (pick) {
          const { point, spike } = pick;
          ai.interceptTime = point.t;
          const noiseScale = clamp(point.t / 0.4, 0.65, 1);
          const nx = ai.noiseX * noiseScale;
          const ny = ai.noiseY * noiseScale;

          if (spike) {
            // Stage behind and clearly above so we swing downward through it.
            ai.targetX = point.x + backDir * 48 + nx;
            ai.targetY = clamp(point.y - 30 + ny, PLAYABLE_MIN_Y, SPIKE_MAX_Y);
          } else {
            const pinnedToWall = isRight
              ? point.x > maxX - 36
              : point.x < minX + 36;
            if (pinnedToWall) {
              // Against the back wall we can't get behind it: stage directly
              // underneath so we can lift it cleanly back toward the net.
              ai.targetX = clamp(point.x + fwdDir * 6 + nx * 0.4, minX, maxX);
              ai.targetY = clamp(point.y + 48 + ny, 240, STRIKER_MAX_Y);
            } else {
              const backOff = 38;
              const belowOff = point.t > 0.6 ? 40 : 26;
              ai.targetX = point.x + backDir * backOff + nx;
              ai.targetY = clamp(point.y + belowOff + ny, 230, STRIKER_MAX_Y);
            }
          }

          const ballOnMySide = isRight ? ball.x > NET_X : ball.x < NET_X;
          if (!ballOnMySide && point.t > 1.15) {
            const blendToDrop = clamp(1 - (point.t - 1.15) / 1.1, 0.45, 0.88);
            ai.targetX = homeX + (ai.targetX - homeX) * blendToDrop;
            ai.targetY = homeY + (ai.targetY - homeY) * 0.45;
          }
        } else {
          // Ball is heading away / on opponent's half: jog calmly back toward
          // ready stance instead of sprinting to exact center court.
          ai.interceptTime = 1.4;
          const opp = ofSide(state.strikers, opposite(side));
          const watchShift = clamp((ball.x - NET_X) * 0.12, -55, 55);
          const oppAtNet =
            Math.abs(opp.x - NET_X) < 190 &&
            ball.y > 240 &&
            Math.abs(ball.x - NET_X) < 220;
          const forwardShift = oppAtNet ? fwdDir * 35 : 0;
          ai.targetX = homeX + forwardShift + watchShift + ai.idleOffsetX;
          ai.targetY =
            homeY +
            ai.idleOffsetY +
            Math.sin(time * 1.9 + (isRight ? 1.4 : 0)) * 6;
        }
      }

      // Check whether to initiate a swing through the incoming ball.
      const ballOnMySide = isRight ? ball.x > NET_X + 14 : ball.x < NET_X - 14;
      const readyToHit =
        (state.tick - ofSide(ball.lastHitTick, side)) * dt > 0.2;
      const playableNow = ball.y >= PLAYABLE_MIN_Y - 15;

      if (
        ai.reactTimer <= 0 &&
        ballOnMySide &&
        playableNow &&
        readyToHit &&
        state.phase === "rally" &&
        !goingOver
      ) {
        const leadT = ball.vy > 600 ? 0.05 : 0.065;
        const leadX = clamp(
          ball.x + ball.vx * leadT + ai.noiseX * 0.65,
          WALL_LEFT + BALL_R,
          WALL_RIGHT - BALL_R,
        );
        const leadY = clamp(
          ball.y +
            ball.vy * leadT +
            0.5 * GRAVITY * leadT * leadT +
            ai.noiseY * 0.65,
          STRIKER_MIN_Y,
          FLOOR_Y - BALL_R,
        );
        const distNow = Math.hypot(ball.x - striker.x, ball.y - striker.y);
        const toLeadX = leadX - striker.x;
        const toLeadY = leadY - striker.y;
        const distLead = Math.hypot(toLeadX, toLeadY);

        const emergency = leadY > FLOOR_Y - 125;
        const ballSpd = Math.hypot(ball.vx, ball.vy);
        const pinnedToWall = isRight ? leadX > maxX - 36 : leadX < minX + 36;
        const behindBall = toLeadX * fwdDir > 12;
        const directlyUnder = Math.abs(toLeadX) <= 24 && toLeadY < -18;
        const readyAngle =
          behindBall ||
          (directlyUnder && (leadY > 270 || pinnedToWall)) ||
          (pinnedToWall && toLeadY < -10);
        // Slightly tighter strike reach on fast missiles so sharp spikes win.
        const maxStrikeDist = ballSpd > 920 ? 104 : 118;
        const inStrikeZone =
          distLead < maxStrikeDist &&
          distNow < maxStrikeDist + 18 &&
          (readyAngle || emergency) &&
          // Don't leap prematurely at a fast-falling bomb before it reaches us.
          (ball.vy < 680 || leadY > 305 || emergency);

        if (inStrikeZone) {
          // Power push: take a straight smash on an attacking ball when clear.
          if (
            !frozen &&
            striker.powerCooldown <= 0 &&
            ball.y >= SPIKE_MIN_Y - 10 &&
            distNow >= 46 &&
            distNow < 135 &&
            ballSpd < 900 &&
            behindBall &&
            Math.random() < cfg.powerChance &&
            powerLineClears(state, side, leadX, leadY)
          ) {
            startDash(state, side, leadX - striker.x, leadY - striker.y, emit);
            ai.swingCommit = 0;
            return;
          }

          const mustPass = state.possessionTicks > POSSESSION_LIMIT_TICKS * 0.5;
          const distFromNet = Math.abs(leadX - NET_X);
          const deepBack = isRight ? leadX > WORLD_W - 245 : leadX < 245;
          const tooLow = leadY > FLOOR_Y - 125;
          const strikerAbove = striker.y <= leadY + 14;
          const canAttackHeight =
            leadY >= SPIKE_MIN_Y &&
            leadY < NET_TOP_Y - 34 &&
            distFromNet < 355 &&
            Math.abs(ball.vx) < 640 &&
            ball.vy < 720;

          // Cushion factor: fast-falling balls already carry strong bounce
          // energy, so a softer controlled stroke keeps arcs natural instead
          // of rocketing into the ceiling.
          const fallCushion = clamp(1 - (ball.vy - 360) / 1100, 0.42, 1);

          let swingVx: number;
          let swingVy: number;

          if (pinnedToWall) {
            // Ball pinned against our back wall: drive cleanly up and forward.
            const aimX = leadX + fwdDir * 32;
            const aimY = leadY - 22;
            const dx = aimX - striker.x;
            const dy = aimY - striker.y;
            const len = Math.hypot(dx, dy) || 1;
            const mag = clamp(760 * cfg.swingPower * fallCushion, 380, 920);
            swingVx = (dx / len) * mag;
            swingVy = (dy / len) * mag;
            ai.targetX = aimX;
            ai.targetY = aimY;
          } else if (toLeadX * fwdDir < -12) {
            // Emergency scrambling dig when ball is behind us: lunge under it
            // to scoop it up instead of swinging away into empty air.
            const aimX = leadX + backDir * 8;
            const aimY = leadY + 12;
            const dx = aimX - striker.x;
            const dy = aimY - striker.y;
            const len = Math.hypot(dx, dy) || 1;
            const mag = Math.min(cfg.maxSpeed * 0.95, 760) * fallCushion;
            swingVx = (dx / len) * mag;
            swingVy = (dy / len) * mag;
            ai.targetX = aimX;
            ai.targetY = aimY;
          } else if (directlyUnder) {
            // Ball is directly overhead: strike the bottom-back face cleanly
            // upward and toward the net so we never graze it backwards.
            const aimX = leadX + fwdDir * 18;
            const aimY = leadY - 16;
            const dx = aimX - striker.x;
            const dy = aimY - striker.y;
            const len = Math.hypot(dx, dy) || 1;
            const mag = clamp(700 * cfg.swingPower * fallCushion, 360, 840);
            swingVx = (dx / len) * mag;
            swingVy = (dy / len) * mag;
            ai.targetX = aimX;
            ai.targetY = aimY;
          } else if (
            ai.wantSpike &&
            strikerAbove &&
            canAttackHeight &&
            !deepBack &&
            !tooLow
          ) {
            // Sharp attacking spike through the ball toward the open court.
            const clearMargin = NET_TOP_Y - leadY;
            const dropY =
              (clearMargin > 115 && distFromNet < 270) ||
              (distFromNet < 200 && clearMargin > 68)
                ? 24
                : clearMargin > 70 && distFromNet < 250
                  ? 8
                  : -12;
            const aimX = leadX + fwdDir * 36;
            const aimY = leadY + dropY;
            const dx = aimX - striker.x;
            const dy = aimY - striker.y;
            const len = Math.hypot(dx, dy) || 1;
            const mag = clamp(980 * cfg.swingPower, 540, cfg.maxSpeed * 1.18);
            swingVx = (dx / len) * mag;
            swingVy = (dy / len) * mag;
            ai.targetX = aimX;
            ai.targetY = aimY;
          } else if (
            !mustPass &&
            (deepBack ||
              tooLow ||
              (ai.wantSet &&
                leadY > NET_TOP_Y - 18 &&
                distFromNet > 250 &&
                Math.abs(ball.vy) > 420))
          ) {
            // Controlled 2-touch set: cushion up and forward toward the net.
            const aimX = leadX + fwdDir * (deepBack ? 20 : 12);
            const aimY = leadY - 18;
            const dx = aimX - striker.x;
            const dy = aimY - striker.y;
            const len = Math.hypot(dx, dy) || 1;
            const mag = clamp(620 * cfg.swingPower * fallCushion, 280, 680);
            swingVx = (dx / len) * mag;
            swingVy = (dy / len) * mag;
            ai.targetX = aimX;
            ai.targetY = aimY;
          } else {
            // Clean volleyball return: drive forward across the net with a
            // natural arc, cushioned when receiving a steep high serve.
            const isDrop = Math.abs(ai.aimX - NET_X) < 220;
            const reach = mustPass ? 1.18 : 1;
            const aimX = leadX + fwdDir * (isDrop ? 24 : 36);
            const aimY = leadY - (isDrop ? 20 : 10);
            const dx = aimX - striker.x;
            const dy = aimY - striker.y;
            const len = Math.hypot(dx, dy) || 1;
            const baseMag = isDrop ? 600 : 790;
            const mag = clamp(
              baseMag * cfg.swingPower * reach * fallCushion,
              340,
              cfg.maxSpeed * 1.14,
            );
            swingVx = (dx / len) * mag;
            swingVy = (dy / len) * mag;
            ai.targetX = aimX;
            ai.targetY = aimY;
          }

          ai.swingVecX = swingVx;
          ai.swingVecY = swingVy;
          ai.swingCommit = 0.11;
          ai.followThrough = 0;
        } else if (distLead < 165 && !readyAngle && !emergency) {
          // Ball is close and we are still in front/underneath: quickly step
          // behind/under it rather than waiting for thinkTimer.
          ai.targetX = clamp(leadX + backDir * 36, minX, maxX);
          ai.targetY = clamp(leadY + 40, 220, STRIKER_MAX_Y);
          ai.interceptTime = 0.14;
        }
      }
    }
  }

  let tx = clamp(ai.targetX, minX, maxX);
  let ty = clamp(ai.targetY, STRIKER_MIN_Y, STRIKER_MAX_Y);

  // When repositioning during a rally (not swinging), steer around underneath
  // the ball so we never plow into the wrong side of an overhead/behind ball.
  if (
    state.phase === "rally" &&
    ai.swingCommit <= 0 &&
    !headingOver(state, side)
  ) {
    const safe = avoidWrongSideCollision(
      tx,
      ty,
      striker.x,
      striker.y,
      ball,
      backDir,
      minX,
      maxX,
    );
    tx = safe.x;
    ty = safe.y;
  }

  let desiredVx = (tx - striker.x) * cfg.accel;
  let desiredVy = (ty - striker.y) * cfg.accel;

  if (ai.swingCommit > 0) {
    desiredVx = ai.swingVecX;
    desiredVy = ai.swingVecY;
  } else if (ai.followThrough > 0) {
    desiredVx = striker.vx * 0.7 + desiredVx * 0.3;
    desiredVy = striker.vy * 0.7 + desiredVy * 0.3;
  }

  // Natural pacing: glide calmly when hang time is generous or recovering,
  // sprint at full speed when time is tight or during a swing.
  const distToTarget = Math.hypot(tx - striker.x, ty - striker.y);
  const footworkCap = cfg.maxSpeed * 0.78;
  let maxSpd: number;
  if (isServing) {
    if (ai.servePhase === 2) {
      const style = ai.serveStyle;
      const srv = cfg.serveSpeed;
      if (style === 1) maxSpd = clamp(960 * srv, 840, 1180);
      else if (style === 2) maxSpd = clamp(850 * srv, 740, 1040);
      else if (style === 3) maxSpd = clamp(500 * srv, 440, 550);
      else if (style === 4) maxSpd = clamp(520 * srv, 460, 580);
      else maxSpd = clamp(640 * srv, 540, 720);
    } else {
      maxSpd = 400;
    }
  } else if (ai.swingCommit > 0) {
    maxSpd = cfg.maxSpeed * 1.24;
  } else if (ai.interceptTime >= 1.35) {
    // Relaxed recovery jog back to ready stance so the bot can be genuinely
    // wrong-footed by quick drops/deep follow-ups, just like a human.
    maxSpd = clamp(cfg.maxSpeed * 0.38, 240, 440);
  } else if (ai.interceptTime > 0.42) {
    const budget = Math.max(0.2, ai.interceptTime - 0.22);
    const paced = (distToTarget / budget) * 1.35 + 150;
    maxSpd = clamp(paced, 230, footworkCap);
  } else {
    maxSpd = footworkCap;
  }

  const spd = Math.hypot(desiredVx, desiredVy);
  if (spd > maxSpd) {
    desiredVx = (desiredVx / spd) * maxSpd;
    desiredVy = (desiredVy / spd) * maxSpd;
  }

  // Smooth acceleration curve: crisp on swings and serves, fluid while gliding.
  const accelRate =
    ai.swingCommit > 0 || (isServing && ai.servePhase === 2)
      ? 25
      : ai.followThrough > 0
        ? 9
        : 14;
  const blend = clamp(accelRate * dt, 0, 1);
  striker.vx += (desiredVx - striker.vx) * blend;
  striker.vy += (desiredVy - striker.vy) * blend;

  striker.x = clamp(striker.x + striker.vx * dt, minX, maxX);
  striker.y = clamp(striker.y + striker.vy * dt, STRIKER_MIN_Y, STRIKER_MAX_Y);

  // Keep the control state in sync so a mid-match switch to pointer control
  // (or a reconnect) starts from where the striker actually is.
  const control = ofSide(state.controls, side);
  control.targetX = striker.x;
  control.targetY = striker.y;
  control.history.length = 0;
}
