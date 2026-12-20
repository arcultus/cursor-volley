import {
  BALL_R,
  BOT_MAX_X,
  BOT_MIN_X,
  CEIL_LIMIT,
  DEMO_PLAYER_CONFIG,
  DIFFICULTIES,
  FLOOR_Y,
  GRAVITY,
  MAX_BALL_SPEED,
  NET_HALF_W,
  NET_TOP_Y,
  NET_X,
  PLAYER_MAX_X,
  PLAYER_MIN_X,
  STRIKER_MAX_Y,
  STRIKER_MIN_Y,
  STRIKER_R,
  WALL_LEFT,
  WALL_RIGHT,
  WIN_SCORE,
  WORLD_W,
} from "./constants.ts";
import type { DifficultyConfig } from "./constants.ts";
import type {
  AIState,
  GameState,
  PointerState,
  PredictionPoint,
  Side,
  SimulationCallbacks,
  StrikeHit,
  StrikerState,
} from "./types.ts";

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function createStriker(x: number, y: number, side: Side): StrikerState {
  return {
    side,
    x,
    y,
    prevX: x,
    prevY: y,
    vx: 0,
    vy: 0,
    hitFlash: 0,
    hitPulse: 0,
    trail: [],
  };
}

function createAIState(targetX: number, targetY: number): AIState {
  return {
    targetX,
    targetY,
    thinkTimer: 0,
    noiseX: 0,
    noiseY: 0,
    servePhase: 0,
    serveTimer: 0,
    wantSpike: false,
    swingCommit: 0,
    swingVecX: 0,
    swingVecY: 0,
  };
}

export function createInitialState(): GameState {
  return {
    mode: "title",
    difficultyKey: "normal",
    scores: { player: 0, bot: 0 },
    server: "player",
    phase: "serve",
    phaseTimer: 0,
    lastScorer: "player",
    lastSideHit: null,
    rallyCrossings: 0,
    playerTouches: 0,
    worldTime: 0,
    hitstopTimer: 0,
    shakeTime: 0,
    shakeMag: 0,
    wallFlash: { left: 0, right: 0 },
    floorFlash: { side: null, alpha: 0 },
    ball: {
      x: 310,
      y: 380,
      vx: 0,
      vy: 0,
      spin: 0,
      angle: 0,
      squash: 0,
      squashAngle: 0,
      trail: [],
      lastHitAt: { player: -10, bot: -10 },
      lastHitNormal: { player: { x: 0, y: -1 }, bot: { x: 0, y: -1 } },
    },
    player: createStriker(260, 460, "player"),
    bot: createStriker(960, 460, "bot"),
    pointer: {
      inside: false,
      rawX: 260,
      rawY: 460,
      clampedOutOfBounds: false,
      samples: [],
    },
    netSpring: {
      offset: 0,
      vel: 0,
      hitY: NET_TOP_Y + 70,
      flash: 0,
    },
    botAI: createAIState(960, 470),
    demoPlayerAI: createAIState(300, 470),
    particles: [],
    hitRings: [],
    floatingTexts: [],
  };
}

function addShake(state: GameState, mag: number, dur = 0.14): void {
  state.shakeMag = Math.max(state.shakeMag, mag);
  state.shakeTime = Math.max(state.shakeTime, dur);
}

function spawnParticles(
  state: GameState,
  x: number,
  y: number,
  count: number,
  color: string,
  speedMin: number,
  speedMax: number,
  sizeMin = 2.5,
  sizeMax = 6,
  gravityScale = 0.4,
  angleCenter = 0,
  spread = Math.PI * 2,
): void {
  for (let i = 0; i < count; i++) {
    const a = angleCenter + (Math.random() - 0.5) * spread;
    const spd = speedMin + Math.random() * (speedMax - speedMin);
    const life = 0.25 + Math.random() * 0.32;
    state.particles.push({
      x,
      y,
      vx: Math.cos(a) * spd,
      vy: Math.sin(a) * spd,
      size: sizeMin + Math.random() * (sizeMax - sizeMin),
      color,
      life,
      maxLife: life,
      gravityScale,
    });
  }
}

function spawnHitRing(
  state: GameState,
  x: number,
  y: number,
  color: string,
  maxR = 72,
): void {
  state.hitRings.push({ x, y, r: 16, maxR, color, alpha: 0.9 });
}

function spawnFloatingText(
  state: GameState,
  x: number,
  y: number,
  text: string,
  color: string,
  scale = 1,
): void {
  state.floatingTexts.push({
    x,
    y,
    text,
    color,
    scale,
    life: 0.95,
    maxLife: 0.95,
  });
}

export function resetBallForServe(
  state: GameState,
  serveSide: Side,
  callbacks?: SimulationCallbacks,
): void {
  state.server = serveSide;
  state.phase = "serve";
  state.phaseTimer = 0;
  state.rallyCrossings = 0;
  state.playerTouches = 0;
  state.lastSideHit = null;

  state.ball.x = serveSide === "player" ? 310 : WORLD_W - 310;
  state.ball.y = 395;
  state.ball.vx = 0;
  state.ball.vy = 0;
  state.ball.spin = 0;
  state.ball.squash = 0;
  state.ball.trail.length = 0;
  state.ball.lastHitAt.player = -10;
  state.ball.lastHitAt.bot = -10;

  const noise = DIFFICULTIES[state.difficultyKey].predNoise;
  state.botAI.servePhase = 0;
  state.botAI.serveTimer = 0;
  state.botAI.swingCommit = 0;
  state.botAI.noiseX = (Math.random() - 0.5) * 2 * noise;
  state.botAI.noiseY = (Math.random() - 0.5) * 2 * (noise * 0.5);

  callbacks?.onRallyChange?.(state);
  callbacks?.onServeChange?.(state);
}

export function startNewMatch(
  state: GameState,
  callbacks?: SimulationCallbacks,
): void {
  state.scores.player = 0;
  state.scores.bot = 0;
  state.floatingTexts.length = 0;
  state.particles.length = 0;
  state.hitRings.length = 0;
  state.pointer.samples.length = 0;

  // Park both strikers well away from the floating serve ball so
  // pressing Space/Enter or clicking Play never accidentally hits it.
  state.player.x = 165;
  state.player.y = 485;
  state.player.vx = 0;
  state.player.vy = 0;
  state.player.trail.length = 0;

  state.bot.x = WORLD_W - 180;
  state.bot.y = 485;
  state.bot.vx = 0;
  state.bot.vy = 0;
  state.bot.trail.length = 0;

  if (!state.pointer.inside) {
    state.pointer.rawX = state.player.x;
    state.pointer.rawY = state.player.y;
  }

  state.mode = "playing";
  resetBallForServe(state, "player", callbacks);
}

export function startDemoRally(state: GameState): void {
  state.scores.player = 0;
  state.scores.bot = 0;
  state.ball.x = 340;
  state.ball.y = 260;
  state.ball.vx = 360;
  state.ball.vy = -420;
  state.ball.spin = 4;
  state.ball.trail.length = 0;
  state.player.x = 290;
  state.player.y = 460;
  state.bot.x = 960;
  state.bot.y = 460;
  state.phase = "rally";
  state.rallyCrossings = 0;
}

export function scorePoint(
  state: GameState,
  scorer: Side,
  callbacks?: SimulationCallbacks,
): void {
  if (state.phase === "scored") return;
  state.phase = "scored";
  state.phaseTimer = 0;
  state.lastScorer = scorer;
  state.scores[scorer] += 1;
  state.floorFlash.side = scorer === "player" ? "right" : "left";
  state.floorFlash.alpha = 1;

  callbacks?.onScore?.(scorer, state);
  callbacks?.onRallyChange?.(state);
  callbacks?.onServeChange?.(state);

  if (state.mode === "playing") {
    const fx = clamp(state.ball.x, WALL_LEFT + 60, WALL_RIGHT - 60);
    spawnFloatingText(
      state,
      fx,
      FLOOR_Y - 76,
      "+1",
      scorer === "player" ? "#1d7078" : "#e05a47",
      1.25,
    );
    addShake(state, 6, 0.16);
  }

  const p = state.scores.player;
  const b = state.scores.bot;
  if (
    state.mode === "playing" &&
    (p >= WIN_SCORE || b >= WIN_SCORE) &&
    Math.abs(p - b) >= 2
  ) {
    state.phaseTimer = -0.35;
  }
}

export function predictBall(
  state: GameState,
  maxTime = 1.65,
): PredictionPoint[] {
  const dt = 1 / 60;
  let px = state.ball.x;
  let py = state.ball.y;
  let pvx = state.ball.vx;
  let pvy = state.ball.vy;
  const pspin = state.ball.spin;
  const pts: PredictionPoint[] = [];

  for (let t = dt; t <= maxTime; t += dt) {
    const ax = pspin * pvy * 0.0042;
    const ay = GRAVITY - pspin * pvx * 0.0042;
    pvx += ax * dt;
    pvy += ay * dt;
    px += pvx * dt;
    py += pvy * dt;

    if (px - BALL_R < WALL_LEFT) {
      px = WALL_LEFT + BALL_R;
      pvx = Math.abs(pvx) * 0.72;
    } else if (px + BALL_R > WALL_RIGHT) {
      px = WALL_RIGHT - BALL_R;
      pvx = -Math.abs(pvx) * 0.72;
    }

    if (py + BALL_R > NET_TOP_Y && py < FLOOR_Y) {
      const dx = px - NET_X;
      if (Math.abs(dx) < BALL_R + NET_HALF_W) {
        if (py < NET_TOP_Y + 6) {
          py = NET_TOP_Y - BALL_R;
          pvy = -Math.abs(pvy) * 0.55;
        } else {
          px = NET_X + Math.sign(dx || 1) * (BALL_R + NET_HALF_W);
          pvx = -pvx * 0.68;
        }
      }
    }

    pts.push({ t, x: px, y: py, vx: pvx, vy: pvy });
    if (py + BALL_R >= FLOOR_Y) break;
  }
  return pts;
}

function updateAIStriker(
  state: GameState,
  striker: StrikerState,
  side: Side,
  cfg: DifficultyConfig,
  dt: number,
  ai: AIState,
): void {
  const isRight = side === "bot";
  const minX = isRight ? BOT_MIN_X : PLAYER_MIN_X;
  const maxX = isRight ? BOT_MAX_X : PLAYER_MAX_X;
  const homeX = isRight ? 905 : 375;
  const homeY = 456;
  const { ball } = state;

  if (state.phase === "serve" && state.server === side) {
    ai.serveTimer += dt;
    if (ai.servePhase === 0) {
      ai.targetX = ball.x + (isRight ? 46 : -46);
      ai.targetY = ball.y + 42;
      if (ai.serveTimer > 0.52) {
        ai.servePhase = 1;
        ai.serveTimer = 0;
      }
    } else if (ai.servePhase === 1) {
      ai.targetX = ball.x + (isRight ? 76 : -76);
      ai.targetY = ball.y + 50;
      if (ai.serveTimer > 0.18) {
        ai.servePhase = 2;
        ai.serveTimer = 0;
      }
    } else {
      ai.targetX = ball.x + (isRight ? -28 : 28);
      ai.targetY = ball.y - 24;
    }
  } else if (state.phase === "scored") {
    ai.targetX = homeX;
    ai.targetY = homeY + Math.sin(state.worldTime * 2) * 8;
  } else if (ai.swingCommit > 0) {
    ai.swingCommit -= dt;
    ai.targetX += ai.swingVecX * dt * 0.5;
    ai.targetY += ai.swingVecY * dt * 0.5;
  } else {
    ai.thinkTimer -= dt;
    if (ai.thinkTimer <= 0) {
      ai.thinkTimer = cfg.reactionDelay;
      const traj = predictBall(state, 1.7);

      let chosen: PredictionPoint | null = null;
      let wantSpike = false;

      for (const p of traj) {
        const onMySide = isRight ? p.x > NET_X + 24 : p.x < NET_X - 24;
        if (!onMySide) continue;

        if (
          p.y < NET_TOP_Y - 34 &&
          Math.abs(p.x - NET_X) < 360 &&
          p.vy > -240
        ) {
          if (Math.random() < cfg.spikeChance) {
            chosen = p;
            wantSpike = true;
            break;
          }
        }

        if (p.vy > -40 && p.y >= 300 && p.y <= FLOOR_Y - 36) {
          chosen = p;
          break;
        }
      }

      if (!chosen && traj.length > 0) {
        const last = traj[traj.length - 1];
        if (last) {
          const lastOnMySide = isRight
            ? last.x > NET_X + 12
            : last.x < NET_X - 12;
          if (lastOnMySide) chosen = last;
        }
      }

      const ballOnMySide = isRight ? ball.x > NET_X : ball.x < NET_X;
      if (chosen && (ballOnMySide || chosen.t < 0.88)) {
        ai.wantSpike = wantSpike;
        const aimOffsetX = wantSpike
          ? isRight
            ? 34
            : -34
          : isRight
            ? 20
            : -20;
        const aimOffsetY = wantSpike ? -16 : 26;
        ai.targetX = chosen.x + aimOffsetX + ai.noiseX;
        ai.targetY = chosen.y + aimOffsetY + ai.noiseY;
      } else {
        ai.wantSpike = false;
        const watchShift = (ball.x - NET_X) * 0.14;
        const forwardBias = ball.y < 220 ? (isRight ? -55 : 55) : 0;
        ai.targetX = homeX + forwardBias + clamp(watchShift, -75, 75);
        ai.targetY =
          homeY + Math.sin(state.worldTime * 2.6 + (isRight ? 1.4 : 0)) * 9;
      }
    }

    const ballOnMySide = isRight ? ball.x > NET_X + 18 : ball.x < NET_X - 18;
    const dist = Math.hypot(ball.x - striker.x, ball.y - striker.y);
    const readyToHit = state.worldTime - ball.lastHitAt[side] > 0.2;

    if (ballOnMySide && readyToHit && dist < 130 && state.phase === "rally") {
      const distFromNet = Math.abs(ball.x - NET_X);
      const highEnoughToSpike = ball.y < NET_TOP_Y - 52 && distFromNet < 340;
      const deepBack = isRight ? ball.x > WORLD_W - 250 : ball.x < 250;
      const tooLow = ball.y > FLOOR_Y - 125;
      const opponentX = isRight ? state.player.x : state.bot.x;
      const dir = isRight ? -1 : 1;

      const aimTargetX = isRight
        ? opponentX < 320
          ? 500
          : 175
        : opponentX > 960
          ? 780
          : 1105;

      if ((ai.wantSpike || highEnoughToSpike) && !deepBack && !tooLow) {
        const dxAim = aimTargetX - ball.x;
        const horizMag = clamp(Math.abs(dxAim) * 1.45 + 340, 620, 1080);
        const clearMargin = NET_TOP_Y - ball.y;
        const downward =
          clearMargin > 125 || (distFromNet < 185 && clearMargin > 75)
            ? 330
            : clearMargin > 80
              ? 85
              : -130;
        const toBallX = ball.x - striker.x;
        const toBallY = ball.y - striker.y;
        ai.targetX = ball.x + dir * 24;
        ai.targetY = ball.y + (downward > 0 ? 18 : -10);
        ai.swingVecX = (dir * horizMag * 0.72 + toBallX * 4.5) * cfg.swingPower;
        ai.swingVecY = (downward * 0.78 + toBallY * 4.2) * cfg.swingPower;
        ai.swingCommit = 0.13;
      } else if (
        deepBack ||
        tooLow ||
        (ball.y > NET_TOP_Y - 18 &&
          distFromNet > 260 &&
          Math.abs(ball.vy) > 420)
      ) {
        const setDir = isRight ? -1 : 1;
        ai.targetX = ball.x + setDir * 10;
        ai.targetY = ball.y - 26;
        ai.swingVecX = setDir * (deepBack ? 290 : 180) * cfg.swingPower;
        ai.swingVecY = -880 * cfg.swingPower;
        ai.swingCommit = 0.11;
      } else {
        const isDrop = isRight ? aimTargetX > 400 : aimTargetX < 880;
        ai.targetX = ball.x + dir * 22;
        ai.targetY = ball.y - 30;
        ai.swingVecX = dir * (isDrop ? 470 : 680) * cfg.swingPower;
        ai.swingVecY = (isDrop ? -760 : -620) * cfg.swingPower;
        ai.swingCommit = 0.12;
      }
    }
  }

  const tx = clamp(ai.targetX, minX, maxX);
  const ty = clamp(ai.targetY, STRIKER_MIN_Y, STRIKER_MAX_Y);

  let desiredVx = (tx - striker.x) * cfg.accel;
  let desiredVy = (ty - striker.y) * cfg.accel;

  if (ai.swingCommit > 0) {
    desiredVx = ai.swingVecX;
    desiredVy = ai.swingVecY;
  }

  const spd = Math.hypot(desiredVx, desiredVy);
  const isServing = state.phase === "serve" && state.server === side;
  const maxSpd = isServing
    ? ai.servePhase === 2
      ? Math.min(cfg.maxSpeed * 0.72, 680)
      : 460
    : ai.swingCommit > 0
      ? cfg.maxSpeed * 1.24
      : cfg.maxSpeed;
  if (spd > maxSpd) {
    desiredVx = (desiredVx / spd) * maxSpd;
    desiredVy = (desiredVy / spd) * maxSpd;
  }

  const blend = clamp(22 * dt, 0, 1);
  striker.vx += (desiredVx - striker.vx) * blend;
  striker.vy += (desiredVy - striker.vy) * blend;

  striker.x = clamp(striker.x + striker.vx * dt, minX, maxX);
  striker.y = clamp(striker.y + striker.vy * dt, STRIKER_MIN_Y, STRIKER_MAX_Y);
}

function updateStrikerFromPointer(
  striker: StrikerState,
  pointer: PointerState,
  worldTime: number,
  minX: number,
  maxX: number,
  dt: number,
): void {
  const clampedX = clamp(pointer.rawX, minX, maxX);
  const clampedY = clamp(pointer.rawY, STRIKER_MIN_Y, STRIKER_MAX_Y);
  pointer.clampedOutOfBounds =
    striker.side === "player"
      ? pointer.rawX > maxX + 8
      : pointer.rawX < minX - 8;

  const follow = 1 - Math.exp(-48 * dt);
  const nextX = striker.x + (clampedX - striker.x) * follow;
  const nextY = striker.y + (clampedY - striker.y) * follow;

  const cutoff = worldTime - 0.048;
  while (pointer.samples.length > 2) {
    const first = pointer.samples[0];
    if (!first || first.t >= cutoff) break;
    pointer.samples.shift();
  }

  let svx = (nextX - striker.x) / Math.max(dt, 0.004);
  let svy = (nextY - striker.y) / Math.max(dt, 0.004);

  if (pointer.samples.length >= 2) {
    const oldest = pointer.samples[0];
    const newest = pointer.samples[pointer.samples.length - 1];
    if (oldest && newest) {
      const span = newest.t - oldest.t;
      if (span > 0.008) {
        const ox = clamp(oldest.x, minX, maxX);
        const oy = clamp(oldest.y, STRIKER_MIN_Y, STRIKER_MAX_Y);
        const nx = clamp(newest.x, minX, maxX);
        const ny = clamp(newest.y, STRIKER_MIN_Y, STRIKER_MAX_Y);
        svx = svx * 0.45 + ((nx - ox) / span) * 0.55;
        svy = svy * 0.45 + ((ny - oy) / span) * 0.55;
      }
    }
  }

  const newestSample = pointer.samples[pointer.samples.length - 1];
  if (newestSample) {
    const idleAge = worldTime - newestSample.t;
    if (idleAge > 0.03) {
      const decay = Math.max(0, 1 - (idleAge - 0.03) * 18);
      svx *= decay;
      svy *= decay;
    }
  }

  const maxSw = 1650;
  const mag = Math.hypot(svx, svy);
  if (mag > maxSw) {
    svx = (svx / mag) * maxSw;
    svy = (svy / mag) * maxSw;
  }

  striker.x = nextX;
  striker.y = nextY;
  striker.vx = svx;
  striker.vy = svy;
}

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

export function resolveStrike(
  state: GameState,
  striker: StrikerState,
  info: StrikeHit,
  callbacks?: SimulationCallbacks,
): void {
  const { ball } = state;
  const side = striker.side;
  const isPlayer = side === "player";

  if (state.worldTime - ball.lastHitAt[side] < 0.085) {
    const dist = Math.hypot(ball.x - striker.x, ball.y - striker.y);
    const minD = BALL_R + STRIKER_R;
    if (dist < minD && dist > 1e-4) {
      const nx = (ball.x - striker.x) / dist;
      const ny = (ball.y - striker.y) / dist;
      ball.x = striker.x + nx * minD;
      ball.y = striker.y + ny * minD;
    }
    return;
  }

  const wasServe = state.phase === "serve";
  if (wasServe) {
    if (state.server !== side) return;
    state.phase = "rally";
    callbacks?.onServeChange?.(state);
  }

  ball.lastHitAt[side] = state.worldTime;
  ball.lastHitNormal[side] = { x: info.nx, y: info.ny };

  const minDist = BALL_R + STRIKER_R + 1.5;
  ball.x = info.hsx + info.nx * minDist;
  ball.y = info.hsy + info.ny * minDist;

  const svx = striker.vx;
  const svy = striker.vy;
  const swingSpeed = Math.hypot(svx, svy);

  // Soft progressive swing curve so careful mouse moves feel calm & controllable,
  // while fast deliberate whips still unleash crisp, punchy power.
  const rawSwing = clamp(swingSpeed / 1150, 0, 1);
  const powerCurve = Math.pow(rawSwing, 1.38);
  const effScale = 0.34 + powerCurve * 0.42;
  const esvx = svx * effScale;
  const esvy = svy * effScale;

  const rvx = ball.vx - esvx;
  const rvy = ball.vy - esvy;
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

  if (info.ny < -0.22 && svy <= 80 && !wasServe) {
    const popFloor = 330 + powerCurve * 150;
    if (outVy > -popFloor) {
      outVy = -popFloor;
    }
  }

  if (wasServe) {
    const dir = isPlayer ? 1 : -1;
    const speedBoost = isPlayer
      ? 1
      : DIFFICULTIES[state.difficultyKey].serveSpeed;
    if (!isPlayer) {
      outVx = -clamp(Math.abs(outVx), 420 * speedBoost, 650 * speedBoost);
      outVy = -clamp(Math.abs(outVy) > 120 ? Math.abs(outVy) : 590, 540, 700);
    } else {
      if (Math.abs(outVx) < 260) {
        outVx = dir * 340;
      }
      if (outVy > -450) {
        outVy = -545;
      }
      if (swingSpeed > 650) {
        outVx = clamp(outVx * 1.05, -920, 920);
      }
    }
  }

  ball.spin = clamp(ball.spin * 0.45 - vt * 0.015, -24, 24);

  const outSpeed = Math.hypot(outVx, outVy);
  if (outSpeed > MAX_BALL_SPEED) {
    outVx = (outVx / outSpeed) * MAX_BALL_SPEED;
    outVy = (outVy / outSpeed) * MAX_BALL_SPEED;
  }

  ball.vx = outVx;
  ball.vy = outVy;

  if (state.phase === "rally") {
    if (state.lastSideHit && state.lastSideHit !== side) {
      state.rallyCrossings += 1;
      state.playerTouches = isPlayer ? 1 : 0;
      callbacks?.onRallyChange?.(state);
    } else if (isPlayer) {
      state.playerTouches += 1;
      if (state.mode === "playing" && state.playerTouches >= 3) {
        spawnFloatingText(
          state,
          ball.x,
          ball.y - 38,
          `×${state.playerTouches}`,
          "#1d7078",
          0.9,
        );
      }
    }
    state.lastSideHit = side;
  }

  const impactStrength = clamp(
    (Math.abs(vn) + swingSpeed * 0.85) / 1150,
    0.12,
    1,
  );
  ball.squash = 0.16 + impactStrength * 0.22;
  ball.squashAngle = Math.atan2(info.ny, info.nx);

  striker.hitFlash = 1;
  striker.hitPulse = 1;

  const color = isPlayer ? "#1d7078" : "#e05a47";
  const sparkX = info.hsx + info.nx * STRIKER_R;
  const sparkY = info.hsy + info.ny * STRIKER_R;
  spawnHitRing(state, sparkX, sparkY, color, 48 + impactStrength * 52);
  spawnParticles(
    state,
    sparkX,
    sparkY,
    Math.floor(5 + impactStrength * 11),
    impactStrength > 0.65 ? "#f4b942" : color,
    120,
    300 + impactStrength * 340,
    2.2,
    5.2,
    0.35,
    Math.atan2(info.ny, info.nx),
    Math.PI * 0.95,
  );

  if (state.mode === "playing") {
    callbacks?.onHitSound?.(impactStrength, isPlayer);
    if (impactStrength > 0.62) {
      state.hitstopTimer = 0.028 + (impactStrength - 0.62) * 0.045;
      addShake(state, 3.5 + impactStrength * 5.5, 0.13);
    } else {
      addShake(state, 1.4 + impactStrength * 1.8, 0.07);
    }
  }
}

export function stepAmbientEffects(state: GameState, dt: number): void {
  for (let i = state.particles.length - 1; i >= 0; i--) {
    const p = state.particles[i];
    if (!p) continue;
    p.life -= dt;
    if (p.life <= 0) state.particles.splice(i, 1);
  }
  for (let i = state.hitRings.length - 1; i >= 0; i--) {
    const r = state.hitRings[i];
    if (!r) continue;
    r.r += (r.maxR - r.r) * clamp(dt * 12, 0, 1);
    r.alpha -= dt * 3;
    if (r.alpha <= 0) state.hitRings.splice(i, 1);
  }
}

export function stepPhysics(
  state: GameState,
  dt: number,
  callbacks?: SimulationCallbacks,
  remoteRightPointer?: PointerState,
): void {
  if (state.hitstopTimer > 0) {
    state.hitstopTimer -= dt;
    return;
  }

  if (state.phase === "scored") {
    state.phaseTimer += dt;
    const p = state.scores.player;
    const b = state.scores.bot;
    const matchDone =
      state.mode === "playing" &&
      (p >= WIN_SCORE || b >= WIN_SCORE) &&
      Math.abs(p - b) >= 2;
    if (matchDone && state.phaseTimer >= 0.72) {
      const winner: Side = p > b ? "player" : "bot";
      state.mode = "gameover";
      callbacks?.onMatchOver?.(winner, state);
      return;
    }
    if (!matchDone && state.phaseTimer >= 1.05) {
      if (state.mode === "title") {
        startDemoRally(state);
      } else {
        resetBallForServe(state, state.lastScorer, callbacks);
      }
      return;
    }
  }

  const substeps = 4;
  const subDt = dt / substeps;
  const cfg = DIFFICULTIES[state.difficultyKey];
  const { ball, player, bot, netSpring } = state;

  const pStartX = player.x;
  const pStartY = player.y;
  const bStartX = bot.x;
  const bStartY = bot.y;

  if (state.mode === "title") {
    updateAIStriker(
      state,
      player,
      "player",
      DEMO_PLAYER_CONFIG,
      dt,
      state.demoPlayerAI,
    );
    updateAIStriker(state, bot, "bot", DIFFICULTIES.normal, dt, state.botAI);
  } else if (state.mode === "playing") {
    updateStrikerFromPointer(
      player,
      state.pointer,
      state.worldTime,
      PLAYER_MIN_X,
      PLAYER_MAX_X,
      dt,
    );
    if (remoteRightPointer) {
      updateStrikerFromPointer(
        bot,
        remoteRightPointer,
        state.worldTime,
        BOT_MIN_X,
        BOT_MAX_X,
        dt,
      );
    } else {
      updateAIStriker(state, bot, "bot", cfg, dt, state.botAI);
    }
  }

  const pEndX = player.x;
  const pEndY = player.y;
  const bEndX = bot.x;
  const bEndY = bot.y;

  for (let s = 0; s < substeps; s++) {
    const f0 = s / substeps;
    const f1 = (s + 1) / substeps;

    const psx0 = pStartX + (pEndX - pStartX) * f0;
    const psy0 = pStartY + (pEndY - pStartY) * f0;
    const psx1 = pStartX + (pEndX - pStartX) * f1;
    const psy1 = pStartY + (pEndY - pStartY) * f1;

    const bsx0 = bStartX + (bEndX - bStartX) * f0;
    const bsy0 = bStartY + (bEndY - bStartY) * f0;
    const bsx1 = bStartX + (bEndX - bStartX) * f1;
    const bsy1 = bStartY + (bEndY - bStartY) * f1;

    const bx0 = ball.x;
    const by0 = ball.y;

    if (state.phase === "serve") {
      const targetY = 395 + Math.sin(state.worldTime * 3.1) * 11;
      ball.y += (targetY - ball.y) * clamp(subDt * 12, 0, 1);
      ball.angle += subDt * 0.6;
    } else {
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

    if (state.phase !== "scored") {
      const pHit = checkSweptStrike(
        player,
        psx0,
        psy0,
        psx1,
        psy1,
        bx0,
        by0,
        ball.x,
        ball.y,
      );
      if (pHit) resolveStrike(state, player, pHit, callbacks);

      const bHit = checkSweptStrike(
        bot,
        bsx0,
        bsy0,
        bsx1,
        bsy1,
        bx0,
        by0,
        ball.x,
        ball.y,
      );
      if (bHit) resolveStrike(state, bot, bHit, callbacks);
    }

    if (ball.y + BALL_R > NET_TOP_Y - 2) {
      const closestY = clamp(ball.y, NET_TOP_Y, FLOOR_Y);
      const dx = ball.x - NET_X;
      const dy = ball.y - closestY;
      const dist = Math.hypot(dx, dy);
      const minD = BALL_R + NET_HALF_W;

      if (dist < minD) {
        const nx = dist > 1e-4 ? dx / dist : Math.sign(ball.vx || -1);
        const ny = dist > 1e-4 ? dy / dist : -1;

        ball.x = NET_X + nx * (minD + 0.5);
        ball.y = closestY + ny * (minD + 0.5);

        const vn = ball.vx * nx + ball.vy * ny;
        if (vn < 0) {
          const isTopTape = closestY <= NET_TOP_Y + 2 && ny < -0.35;
          const rest = isTopTape ? 0.62 : 0.68;
          ball.vx -= (1 + rest) * vn * nx;
          ball.vy -= (1 + rest) * vn * ny;

          const impactMag = clamp(Math.abs(vn) / 680, 0.2, 1);
          netSpring.vel += Math.sign(-nx || 1) * (160 + impactMag * 280);
          netSpring.hitY = clamp(ball.y, NET_TOP_Y + 12, FLOOR_Y - 24);
          netSpring.flash = 0.85;

          ball.squash = 0.1 + impactMag * 0.14;
          ball.squashAngle = Math.atan2(ny, nx);
          ball.spin *= 0.8;

          if (state.mode === "playing" && Math.abs(vn) > 60) {
            callbacks?.onNetSound?.(impactMag);
          }
        }
      }
    }

    if (ball.x - BALL_R < WALL_LEFT) {
      ball.x = WALL_LEFT + BALL_R;
      if (ball.vx < 0) {
        const str = clamp(Math.abs(ball.vx) / 700, 0.15, 1);
        ball.vx = Math.abs(ball.vx) * 0.72;
        state.wallFlash.left = Math.max(state.wallFlash.left, str);
        ball.squash = 0.08 + str * 0.14;
        ball.squashAngle = 0;
        spawnParticles(
          state,
          WALL_LEFT + 3,
          ball.y,
          4,
          "#c9b292",
          70,
          210,
          2,
          4,
          0.3,
          0,
          Math.PI * 0.85,
        );
        if (state.mode === "playing") callbacks?.onWallSound?.(str);
      }
    } else if (ball.x + BALL_R > WALL_RIGHT) {
      ball.x = WALL_RIGHT - BALL_R;
      if (ball.vx > 0) {
        const str = clamp(Math.abs(ball.vx) / 700, 0.15, 1);
        ball.vx = -Math.abs(ball.vx) * 0.72;
        state.wallFlash.right = Math.max(state.wallFlash.right, str);
        ball.squash = 0.08 + str * 0.14;
        ball.squashAngle = Math.PI;
        spawnParticles(
          state,
          WALL_RIGHT - 3,
          ball.y,
          4,
          "#c9b292",
          70,
          210,
          2,
          4,
          0.3,
          Math.PI,
          Math.PI * 0.85,
        );
        if (state.mode === "playing") callbacks?.onWallSound?.(str);
      }
    }

    if (ball.y - BALL_R < CEIL_LIMIT) {
      ball.y = CEIL_LIMIT + BALL_R;
      ball.vy = Math.abs(ball.vy) * 0.5;
    }

    if (ball.y + BALL_R >= FLOOR_Y) {
      ball.y = FLOOR_Y - BALL_R;
      const impactSpd = Math.abs(ball.vy);
      if (impactSpd > 80) {
        const str = clamp(impactSpd / 750, 0.15, 1);
        ball.vy = -impactSpd * 0.46;
        ball.vx *= 0.82;
        ball.spin *= 0.7;
        ball.squash = 0.12 + str * 0.16;
        ball.squashAngle = Math.PI * 0.5;
        spawnParticles(
          state,
          ball.x,
          FLOOR_Y - 2,
          Math.floor(5 + str * 8),
          "#d6bc97",
          60,
          220,
          2.5,
          5.5,
          0.35,
          -Math.PI * 0.5,
          Math.PI * 0.9,
        );
        if (state.mode === "playing") callbacks?.onFloorSound?.(str);
      } else {
        ball.vy = 0;
        ball.vx *= 0.92;
      }

      if (state.phase === "rally") {
        scorePoint(state, ball.x < NET_X ? "bot" : "player", callbacks);
      }
    }
  }

  const netK = 220;
  const netD = 11.5;
  const netAcc = -netK * netSpring.offset - netD * netSpring.vel;
  netSpring.vel += netAcc * dt;
  netSpring.offset += netSpring.vel * dt;
  netSpring.flash = Math.max(0, netSpring.flash - dt * 3.5);

  if (state.phase !== "serve" && Math.hypot(ball.vx, ball.vy) > 220) {
    ball.trail.push({ x: ball.x, y: ball.y, r: BALL_R, life: 0.24 });
    if (ball.trail.length > 18) ball.trail.shift();
  }
  for (let i = ball.trail.length - 1; i >= 0; i--) {
    const pt = ball.trail[i];
    if (!pt) continue;
    pt.life -= dt;
    if (pt.life <= 0) ball.trail.splice(i, 1);
  }

  for (const st of [player, bot]) {
    st.hitFlash = Math.max(0, st.hitFlash - dt * 5.2);
    st.hitPulse = Math.max(0, st.hitPulse - dt * 4.2);
    const spd = Math.hypot(st.vx, st.vy);
    if (spd > 180) {
      st.trail.push({ x: st.x, y: st.y, life: 0.16, spd });
      if (st.trail.length > 14) st.trail.shift();
    }
    for (let i = st.trail.length - 1; i >= 0; i--) {
      const pt = st.trail[i];
      if (!pt) continue;
      pt.life -= dt;
      if (pt.life <= 0) st.trail.splice(i, 1);
    }
  }

  ball.squash = Math.max(0, ball.squash - dt * 3.1);
  state.wallFlash.left = Math.max(0, state.wallFlash.left - dt * 3.8);
  state.wallFlash.right = Math.max(0, state.wallFlash.right - dt * 3.8);
  state.floorFlash.alpha = Math.max(0, state.floorFlash.alpha - dt * 1.45);

  if (state.shakeTime > 0) {
    state.shakeTime -= dt;
    if (state.shakeTime <= 0) state.shakeMag = 0;
  }

  for (let i = state.particles.length - 1; i >= 0; i--) {
    const p = state.particles[i];
    if (!p) continue;
    p.life -= dt;
    if (p.life <= 0) {
      state.particles.splice(i, 1);
      continue;
    }
    p.vy += GRAVITY * p.gravityScale * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.y > FLOOR_Y) {
      p.y = FLOOR_Y;
      p.vy *= -0.35;
      p.vx *= 0.7;
    }
  }

  for (let i = state.hitRings.length - 1; i >= 0; i--) {
    const r = state.hitRings[i];
    if (!r) continue;
    r.r += (r.maxR - r.r) * clamp(dt * 14, 0, 1);
    r.alpha -= dt * 3.2;
    if (r.alpha <= 0) state.hitRings.splice(i, 1);
  }

  for (let i = state.floatingTexts.length - 1; i >= 0; i--) {
    const f = state.floatingTexts[i];
    if (!f) continue;
    f.life -= dt;
    f.y -= 42 * dt;
    if (f.life <= 0) state.floatingTexts.splice(i, 1);
  }
}
