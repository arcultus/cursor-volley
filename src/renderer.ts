import {
  BALL_R,
  FLOOR_Y,
  NET_TOP_Y,
  NET_X,
  STRIKER_MAX_Y,
  STRIKER_MIN_Y,
  STRIKER_R,
  WALL_LEFT,
  WALL_RIGHT,
  WORLD_H,
  WORLD_W,
} from "./constants.ts";
import { clamp } from "./physics.ts";
import type { GameState, StrikerState } from "./types.ts";

export interface Viewport {
  width: number;
  height: number;
  dpr: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

export function renderGame(
  ctx: CanvasRenderingContext2D,
  state: GameState,
  view: Viewport,
): void {
  const w = view.width;
  const h = view.height;

  ctx.save();
  ctx.scale(view.dpr, view.dpr);

  const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
  bgGrad.addColorStop(0, "#dceaf0");
  bgGrad.addColorStop(0.58, "#f5efe3");
  bgGrad.addColorStop(1, "#e5d5bc");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  let sx = 0;
  let sy = 0;
  if (state.shakeTime > 0 && state.shakeMag > 0) {
    const decay = state.shakeTime * 6;
    sx = (Math.random() - 0.5) * 2 * state.shakeMag * Math.min(1, decay);
    sy = (Math.random() - 0.5) * 2 * state.shakeMag * Math.min(1, decay);
  }

  ctx.translate(view.offsetX + sx * view.scale, view.offsetY + sy * view.scale);
  ctx.scale(view.scale, view.scale);

  drawBackdrop(ctx, state);
  drawCourt(ctx, state);
  drawSideWallFlashes(ctx, state);
  drawBallShadow(ctx, state);
  drawBallTrail(ctx, state);
  drawStrikerTrail(ctx, state.bot, "#e05a47");
  drawStrikerTrail(ctx, state.player, "#1d7078");
  drawNet(ctx, state);
  drawBall(ctx, state);
  drawServeRing(ctx, state);
  drawStriker(ctx, state.bot, "#e05a47", false);
  drawStriker(ctx, state.player, "#1d7078", true);
  drawNetClampHint(ctx, state);
  drawHitRings(ctx, state);
  drawParticles(ctx, state);
  drawFloatingTexts(ctx, state);
  drawAltitudeIndicator(ctx, state);

  ctx.restore();
}

function drawCloud(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  s: number,
): void {
  ctx.fillStyle = "rgba(255, 253, 248, 0.56)";
  ctx.beginPath();
  ctx.ellipse(x, y, 56 * s, 18 * s, 0, 0, Math.PI * 2);
  ctx.ellipse(x - 32 * s, y + 6 * s, 32 * s, 13 * s, 0, 0, Math.PI * 2);
  ctx.ellipse(x + 34 * s, y + 5 * s, 36 * s, 14 * s, 0, 0, Math.PI * 2);
  ctx.fill();
}

function drawBackdrop(ctx: CanvasRenderingContext2D, state: GameState): void {
  ctx.save();
  const sunX = 1040;
  const sunY = 148;
  const sunGlow = ctx.createRadialGradient(sunX, sunY, 12, sunX, sunY, 260);
  sunGlow.addColorStop(0, "rgba(255, 250, 232, 0.92)");
  sunGlow.addColorStop(0.35, "rgba(255, 244, 214, 0.36)");
  sunGlow.addColorStop(1, "rgba(255, 244, 214, 0)");
  ctx.fillStyle = sunGlow;
  ctx.beginPath();
  ctx.arc(sunX, sunY, 260, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "rgba(255, 252, 240, 0.85)";
  ctx.beginPath();
  ctx.arc(sunX, sunY, 52, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "rgba(176, 206, 212, 0.28)";
  ctx.fillRect(-1000, 505, WORLD_W + 2000, 105);

  ctx.fillStyle = "rgba(128, 173, 182, 0.16)";
  ctx.fillRect(-1000, 528, WORLD_W + 2000, 82);

  drawCloud(ctx, 210 + Math.sin(state.worldTime * 0.08) * 18, 168, 1.0);
  drawCloud(ctx, 560 + Math.sin(state.worldTime * 0.06 + 1.2) * 14, 126, 0.72);
  ctx.restore();
}

function drawCourt(ctx: CanvasRenderingContext2D, state: GameState): void {
  const floorGrad = ctx.createLinearGradient(0, FLOOR_Y, 0, WORLD_H + 500);
  floorGrad.addColorStop(0, "#e5cba4");
  floorGrad.addColorStop(0.28, "#d9b98c");
  floorGrad.addColorStop(1, "#c7a374");
  ctx.fillStyle = floorGrad;
  ctx.fillRect(-1000, FLOOR_Y, WORLD_W + 2000, WORLD_H + 500);

  ctx.fillStyle = "rgba(29, 112, 120, 0.055)";
  ctx.fillRect(WALL_LEFT, FLOOR_Y, NET_X - WALL_LEFT, 90);
  ctx.fillStyle = "rgba(224, 90, 71, 0.055)";
  ctx.fillRect(NET_X, FLOOR_Y, WALL_RIGHT - NET_X, 90);

  if (state.floorFlash.alpha > 0 && state.floorFlash.side) {
    const isLeft = state.floorFlash.side === "left";
    ctx.fillStyle = isLeft
      ? `rgba(224, 90, 71, ${state.floorFlash.alpha * 0.24})`
      : `rgba(29, 112, 120, ${state.floorFlash.alpha * 0.24})`;
    ctx.fillRect(
      isLeft ? WALL_LEFT : NET_X,
      FLOOR_Y,
      isLeft ? NET_X - WALL_LEFT : WALL_RIGHT - NET_X,
      90,
    );
  }

  ctx.fillStyle = "#fffdf8";
  ctx.fillRect(WALL_LEFT, FLOOR_Y - 2, WALL_RIGHT - WALL_LEFT, 5);

  ctx.fillStyle = "rgba(255, 253, 248, 0.52)";
  ctx.fillRect(NET_X - 190, FLOOR_Y + 3, 4, 34);
  ctx.fillRect(NET_X + 186, FLOOR_Y + 3, 4, 34);

  ctx.fillStyle = "rgba(34, 48, 56, 0.16)";
  ctx.fillRect(WALL_LEFT - 2, FLOOR_Y - 28, 4, 32);
  ctx.fillRect(WALL_RIGHT - 2, FLOOR_Y - 28, 4, 32);

  ctx.fillStyle = "rgba(34, 48, 56, 0.14)";
  ctx.fillRect(NET_X - 2, FLOOR_Y + 2, 4, 44);

  ctx.fillStyle = "rgba(34, 48, 56, 0.08)";
  ctx.fillRect(-1000, FLOOR_Y + 46, WORLD_W + 2000, 1.5);
}

function drawSideWallFlashes(
  ctx: CanvasRenderingContext2D,
  state: GameState,
): void {
  const leftAlpha = 0.08 + state.wallFlash.left * 0.55;
  const rightAlpha = 0.08 + state.wallFlash.right * 0.55;

  ctx.save();
  const lg = ctx.createLinearGradient(WALL_LEFT, 0, WALL_LEFT + 30, 0);
  lg.addColorStop(0, `rgba(29, 112, 120, ${leftAlpha})`);
  lg.addColorStop(1, "rgba(29, 112, 120, 0)");
  ctx.fillStyle = lg;
  ctx.fillRect(WALL_LEFT, 80, 30, FLOOR_Y - 82);

  const rg = ctx.createLinearGradient(WALL_RIGHT, 0, WALL_RIGHT - 30, 0);
  rg.addColorStop(0, `rgba(224, 90, 71, ${rightAlpha})`);
  rg.addColorStop(1, "rgba(224, 90, 71, 0)");
  ctx.fillStyle = rg;
  ctx.fillRect(WALL_RIGHT - 30, 80, 30, FLOOR_Y - 82);

  ctx.strokeStyle = `rgba(34, 48, 56, ${0.12 + state.wallFlash.left * 0.35})`;
  ctx.lineWidth = 2;
  ctx.setLineDash([7, 9]);
  ctx.beginPath();
  ctx.moveTo(WALL_LEFT, 100);
  ctx.lineTo(WALL_LEFT, FLOOR_Y - 28);
  ctx.stroke();

  ctx.strokeStyle = `rgba(34, 48, 56, ${0.12 + state.wallFlash.right * 0.35})`;
  ctx.beginPath();
  ctx.moveTo(WALL_RIGHT, 100);
  ctx.lineTo(WALL_RIGHT, FLOOR_Y - 28);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function drawNet(ctx: CanvasRenderingContext2D, state: GameState): void {
  const { netSpring } = state;
  const netHeight = FLOOR_Y - NET_TOP_Y;
  const bend = clamp(netSpring.offset, -22, 22);

  ctx.save();

  ctx.fillStyle = "rgba(34, 48, 56, 0.14)";
  ctx.beginPath();
  ctx.ellipse(NET_X, FLOOR_Y + 3, 28, 5, 0, 0, Math.PI * 2);
  ctx.fill();

  const sampleX = (y: number): number => {
    const t = clamp((y - NET_TOP_Y) / netHeight, 0, 1);
    const env = Math.sin(t * Math.PI);
    const hitEnv = Math.exp(-Math.pow((y - netSpring.hitY) / 72, 2));
    return NET_X + bend * (0.45 * env + 0.55 * hitEnv);
  };

  ctx.strokeStyle = `rgba(34, 48, 56, ${0.28 + netSpring.flash * 0.25})`;
  ctx.lineWidth = 1.6;
  const meshSpacing = 18;
  for (let y = NET_TOP_Y + 12; y < FLOOR_Y - 6; y += meshSpacing) {
    const cx = sampleX(y);
    ctx.beginPath();
    ctx.moveTo(cx - 5, y);
    ctx.lineTo(cx + 5, y);
    ctx.stroke();
  }

  [-5, 0, 5].forEach((off, idx) => {
    ctx.strokeStyle =
      idx === 1
        ? `rgba(34, 48, 56, ${0.58 + netSpring.flash * 0.2})`
        : `rgba(34, 48, 56, ${0.32 + netSpring.flash * 0.18})`;
    ctx.lineWidth = idx === 1 ? 2.4 : 1.5;
    ctx.beginPath();
    for (let y = NET_TOP_Y; y <= FLOOR_Y; y += 10) {
      const x = sampleX(y) + off;
      if (y === NET_TOP_Y) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  });

  ctx.fillStyle = "#2b3a42";
  ctx.beginPath();
  ctx.roundRect(NET_X - 7, FLOOR_Y - 26, 14, 30, 3);
  ctx.fill();

  const topX = sampleX(NET_TOP_Y);
  ctx.fillStyle = "#fffdf8";
  ctx.strokeStyle = "rgba(34, 48, 56, 0.22)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(topX - 8, NET_TOP_Y - 5, 16, 15, 5);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = netSpring.flash > 0.1 ? "#f4b942" : "#e05a47";
  ctx.fillRect(topX - 6, NET_TOP_Y + 2, 12, 3);

  ctx.restore();
}

function drawBallShadow(ctx: CanvasRenderingContext2D, state: GameState): void {
  const { ball } = state;
  const h = Math.max(0, FLOOR_Y - (ball.y + BALL_R));
  const scale = clamp(1 - h / 700, 0.28, 1);
  const alpha = clamp(0.28 * scale, 0.06, 0.28);

  ctx.save();
  ctx.fillStyle = `rgba(34, 48, 56, ${alpha})`;
  ctx.beginPath();
  ctx.ellipse(
    ball.x,
    FLOOR_Y + 2,
    BALL_R * 1.12 * scale,
    6.5 * scale,
    0,
    0,
    Math.PI * 2,
  );
  ctx.fill();
  ctx.restore();
}

function drawBallTrail(ctx: CanvasRenderingContext2D, state: GameState): void {
  const { trail } = state.ball;
  if (trail.length < 2) return;
  ctx.save();
  for (const p of trail) {
    const t = clamp(p.life / 0.24, 0, 1);
    const r = BALL_R * (0.28 + t * 0.62);
    ctx.fillStyle = `rgba(255, 250, 240, ${t * 0.26})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawServeRing(ctx: CanvasRenderingContext2D, state: GameState): void {
  if (state.phase !== "serve" || state.mode !== "playing") return;
  const pulse = (Math.sin(state.worldTime * 4.5) + 1) * 0.5;
  const color = state.server === "player" ? "29, 112, 120" : "224, 90, 71";
  ctx.save();
  ctx.strokeStyle = `rgba(${color}, ${0.22 + pulse * 0.28})`;
  ctx.lineWidth = 2.5;
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.arc(
    state.ball.x,
    state.ball.y,
    BALL_R + 14 + pulse * 8,
    state.worldTime * 0.8,
    state.worldTime * 0.8 + Math.PI * 2,
  );
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function drawBall(ctx: CanvasRenderingContext2D, state: GameState): void {
  const { ball } = state;
  ctx.save();
  ctx.translate(ball.x, ball.y);

  if (ball.squash > 0.002) {
    ctx.rotate(ball.squashAngle);
    ctx.scale(1 - ball.squash, 1 + ball.squash * 0.62);
    ctx.rotate(-ball.squashAngle);
  }

  ctx.beginPath();
  ctx.arc(0, 0, BALL_R, 0, Math.PI * 2);
  ctx.fillStyle = "#fffdf8";
  ctx.fill();

  ctx.save();
  ctx.clip();
  ctx.rotate(ball.angle);

  ctx.fillStyle = "rgba(29, 112, 120, 0.13)";
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, BALL_R + 2, -0.3, 1.8);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "rgba(224, 90, 71, 0.14)";
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, BALL_R + 2, 2.2, 4.1);
  ctx.closePath();
  ctx.fill();

  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";

  ctx.strokeStyle = "#1d7078";
  ctx.beginPath();
  ctx.arc(
    BALL_R * 0.65,
    -BALL_R * 0.1,
    BALL_R * 0.92,
    Math.PI * 0.6,
    Math.PI * 1.48,
  );
  ctx.stroke();

  ctx.strokeStyle = "#e05a47";
  ctx.beginPath();
  ctx.arc(
    -BALL_R * 0.62,
    BALL_R * 0.25,
    BALL_R * 0.88,
    -Math.PI * 0.42,
    Math.PI * 0.48,
  );
  ctx.stroke();

  ctx.strokeStyle = "rgba(34, 48, 56, 0.28)";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(
    -BALL_R * 0.08,
    -BALL_R * 0.78,
    BALL_R * 0.95,
    Math.PI * 0.14,
    Math.PI * 0.88,
  );
  ctx.stroke();

  ctx.restore();

  const shade = ctx.createRadialGradient(
    -BALL_R * 0.34,
    -BALL_R * 0.38,
    2,
    0,
    0,
    BALL_R * 1.05,
  );
  shade.addColorStop(0, "rgba(255, 255, 255, 0.55)");
  shade.addColorStop(0.55, "rgba(255, 255, 255, 0)");
  shade.addColorStop(1, "rgba(34, 48, 56, 0.22)");
  ctx.fillStyle = shade;
  ctx.beginPath();
  ctx.arc(0, 0, BALL_R, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "#223038";
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(0, 0, BALL_R, 0, Math.PI * 2);
  ctx.stroke();

  ctx.restore();
}

function drawStrikerTrail(
  ctx: CanvasRenderingContext2D,
  striker: StrikerState,
  hexColor: string,
): void {
  if (striker.trail.length < 2) return;
  ctx.save();
  for (let i = 1; i < striker.trail.length; i++) {
    const prev = striker.trail[i - 1];
    const curr = striker.trail[i];
    if (!prev || !curr) continue;
    const t = clamp(curr.life / 0.16, 0, 1);
    const alpha = t * 0.32 * clamp(curr.spd / 900, 0.25, 1);
    ctx.strokeStyle = hexColor;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 6 + t * 22;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(curr.x, curr.y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawStriker(
  ctx: CanvasRenderingContext2D,
  striker: StrikerState,
  hexColor: string,
  isPlayer: boolean,
): void {
  const speed = Math.hypot(striker.vx, striker.vy);
  const radius = STRIKER_R + striker.hitPulse * 5;
  ctx.save();
  ctx.translate(striker.x, striker.y);

  const fillAlpha = isPlayer
    ? 0.13 + striker.hitFlash * 0.22
    : 0.1 + striker.hitFlash * 0.2;
  ctx.fillStyle = hexColor;
  ctx.globalAlpha = fillAlpha;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;

  if (speed > 130) {
    const ang = Math.atan2(striker.vy, striker.vx);
    const arcSpan = clamp(speed / 950, 0.35, 1.05);
    ctx.strokeStyle = hexColor;
    ctx.lineWidth = 4.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(0, 0, radius + 5, ang - arcSpan * 0.65, ang + arcSpan * 0.65);
    ctx.stroke();
  }

  ctx.strokeStyle = striker.hitFlash > 0.3 ? "#f4b942" : hexColor;
  ctx.lineWidth = isPlayer ? 3.5 : 3;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = "#fffdf8";
  ctx.beginPath();
  ctx.arc(0, 0, isPlayer ? 5.5 : 4.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = hexColor;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, isPlayer ? 5.5 : 4.5, 0, Math.PI * 2);
  ctx.stroke();

  ctx.restore();
}

function drawNetClampHint(
  ctx: CanvasRenderingContext2D,
  state: GameState,
): void {
  if (state.mode !== "playing" || !state.pointer.clampedOutOfBounds) return;
  ctx.save();
  ctx.strokeStyle = "rgba(29, 112, 120, 0.38)";
  ctx.lineWidth = 1.6;
  ctx.setLineDash([4, 5]);
  ctx.beginPath();
  ctx.moveTo(state.player.x + STRIKER_R, state.player.y);
  ctx.lineTo(
    clamp(state.pointer.rawX, state.player.x + STRIKER_R, WALL_RIGHT),
    clamp(state.pointer.rawY, STRIKER_MIN_Y, STRIKER_MAX_Y),
  );
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = "rgba(29, 112, 120, 0.32)";
  ctx.beginPath();
  ctx.arc(
    clamp(state.pointer.rawX, WALL_LEFT, WALL_RIGHT),
    clamp(state.pointer.rawY, STRIKER_MIN_Y, STRIKER_MAX_Y),
    4,
    0,
    Math.PI * 2,
  );
  ctx.fill();
  ctx.restore();
}

function drawHitRings(ctx: CanvasRenderingContext2D, state: GameState): void {
  ctx.save();
  for (const r of state.hitRings) {
    ctx.strokeStyle = r.color;
    ctx.globalAlpha = clamp(r.alpha, 0, 1);
    ctx.lineWidth = 3 * r.alpha + 1;
    ctx.beginPath();
    ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawParticles(ctx: CanvasRenderingContext2D, state: GameState): void {
  ctx.save();
  for (const p of state.particles) {
    const t = clamp(p.life / p.maxLife, 0, 1);
    ctx.fillStyle = p.color;
    ctx.globalAlpha = t;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * (0.4 + t * 0.6), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawFloatingTexts(
  ctx: CanvasRenderingContext2D,
  state: GameState,
): void {
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const f of state.floatingTexts) {
    const t = clamp(f.life / f.maxLife, 0, 1);
    const pop = t > 0.8 ? 1 + (1 - t) * 1.4 : 1;
    ctx.globalAlpha = Math.min(1, t * 1.5);
    ctx.font = `900 ${Math.round(28 * f.scale * pop)}px ui-rounded, system-ui, sans-serif`;
    ctx.fillStyle = "#fffdf8";
    ctx.fillText(f.text, f.x, f.y + 2);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, f.y);
  }
  ctx.restore();
}

function drawAltitudeIndicator(
  ctx: CanvasRenderingContext2D,
  state: GameState,
): void {
  const { ball } = state;
  if (ball.y + BALL_R >= 12) return;
  const ix = clamp(ball.x, WALL_LEFT + 32, WALL_RIGHT - 32);
  const hRatio = clamp(-ball.y / 380, 0.1, 1);
  ctx.save();
  ctx.translate(ix, 26);
  ctx.fillStyle = "#223038";
  ctx.globalAlpha = 0.65 + hRatio * 0.3;
  ctx.beginPath();
  ctx.moveTo(0, -10);
  ctx.lineTo(10, 6);
  ctx.lineTo(-10, 6);
  ctx.closePath();
  ctx.fill();

  ctx.font = "700 11px ui-rounded, system-ui, sans-serif";
  ctx.textAlign = "center";
  const meters = Math.max(1, Math.round((FLOOR_Y - ball.y) / 95));
  ctx.fillText(`${meters}m`, 0, 20);
  ctx.restore();
}
