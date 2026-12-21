import {
  BALL_R,
  clamp,
  FLOOR_Y,
  NET_TOP_Y,
  NET_X,
  POSSESSION_LIMIT_S,
  possessionSecondsLeft,
  POWER_COOLDOWN_TICKS,
  STRIKER_R,
  WALL_LEFT,
  WALL_RIGHT,
  WORLD_H,
  WORLD_W,
} from "@cursor-volley/game";
import type { Pose, Side, SimState } from "@cursor-volley/game";
import { GO_LIFE, LAMP_GAP, LIGHT_X, LIGHT_Y, NUMERAL_Y } from "./countdown.ts";
import type { Countdown } from "./countdown.ts";
import { INK, sideInk, TRAIL_LIFE } from "./effects.ts";
import type { Effects } from "./effects.ts";
import { REF_SHOULDER_Y, REF_X } from "./referee.ts";
import type { Referee } from "./referee.ts";

export const DISPLAY_FONT =
  '"Big Shoulders", "Arial Narrow", system-ui, sans-serif';

export interface Viewport {
  width: number;
  height: number;
  dpr: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface WaitingBanner {
  readonly title: string;
  readonly subtitle: string;
  readonly side: Side;
}

export interface RenderFrame {
  readonly sim: SimState;
  /** Interpolated, correction-smoothed positions. */
  readonly pose: Pose;
  readonly effects: Effects;
  readonly referee: Referee;
  readonly countdown: Countdown;
  /** Wall-clock seconds, for idle animation. */
  readonly time: number;
  /** Which side the local human controls (null on the title screen). */
  readonly local: Side | null;
  /** Paint the scores on the wall. */
  readonly showScores: boolean;
  /** Raw cursor in world space, when it is over the page. */
  readonly pointer: { readonly x: number; readonly y: number } | null;
  /** Waiting-room warmup banner painted onto the wall behind the court. */
  readonly waitingBanner?: WaitingBanner | null;
}

interface Textures {
  grain: CanvasPattern | null;
  dots: CanvasPattern | null;
}

/** Fit the 1280×720 world into the window, letterboxed. */
export function fitViewport(
  width: number,
  height: number,
  dpr: number,
): Viewport {
  const scale = Math.min(width / WORLD_W, height / WORLD_H);
  return {
    width,
    height,
    dpr,
    scale,
    offsetX: (width - WORLD_W * scale) * 0.5,
    offsetY: (height - WORLD_H * scale) * 0.5,
  };
}

export class Renderer {
  private textures: Textures = { grain: null, dots: null };

  constructor(private readonly ctx: CanvasRenderingContext2D) {
    this.textures = buildTextures(ctx);
  }

  render(frame: RenderFrame, view: Viewport): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.fillStyle = INK.paper;
    ctx.fillRect(0, 0, view.width, view.height);

    const shake = frame.effects.shakeOffset();
    ctx.translate(
      view.offsetX + shake.x * view.scale,
      view.offsetY + shake.y * view.scale,
    );
    ctx.scale(view.scale, view.scale);

    drawWall(ctx, frame);
    if (frame.waitingBanner)
      drawWaitingWall(ctx, frame.waitingBanner, frame.time);
    if (frame.showScores) drawScores(ctx, frame);
    drawRally(ctx, frame);
    drawReferee(ctx, frame.referee);
    drawFloor(ctx, frame, this.textures.dots);
    drawWallLines(ctx, frame.sim);
    if (frame.showScores) drawPossessionClock(ctx, frame);
    drawBallShadow(ctx, frame.pose.ballX, frame.pose.ballY);
    drawBallTrail(ctx, frame.effects);
    if (!frame.waitingBanner || frame.waitingBanner.side === "right") {
      drawStrikerTrail(ctx, frame.effects, "right");
    }
    if (!frame.waitingBanner || frame.waitingBanner.side === "left") {
      drawStrikerTrail(ctx, frame.effects, "left");
    }
    if (frame.waitingBanner) drawPracticeBarrier(ctx, frame.sim);
    drawNet(ctx, frame.sim);
    drawServeRing(ctx, frame);
    drawBall(ctx, frame);
    if (!frame.waitingBanner || frame.waitingBanner.side === "right") {
      drawStriker(ctx, frame, "right");
    }
    if (!frame.waitingBanner || frame.waitingBanner.side === "left") {
      drawStriker(ctx, frame, "left");
    }
    drawClampHint(ctx, frame);
    if (frame.showScores) drawCountdown(ctx, frame);
    drawRings(ctx, frame.effects);
    drawParticles(ctx, frame.effects);
    drawTexts(ctx, frame.effects);
    drawAltitude(ctx, frame.pose.ballX, frame.pose.ballY);

    ctx.restore();

    // Print grain over everything, in screen space.
    if (this.textures.grain) {
      ctx.save();
      ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
      ctx.globalCompositeOperation = "multiply";
      ctx.fillStyle = this.textures.grain;
      ctx.fillRect(0, 0, view.width, view.height);
      ctx.restore();
    }
  }
}

function makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function buildTextures(ctx: CanvasRenderingContext2D): Textures {
  // Paper grain: sparse speckle, multiplied over the frame.
  const g = makeCanvas(160, 160);
  const gctx = g.getContext("2d");
  let grain: CanvasPattern | null = null;
  if (gctx) {
    const img = gctx.createImageData(160, 160);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = Math.random();
      const v = n < 0.5 ? 255 : 205 + Math.floor(Math.random() * 50);
      img.data[i] = v;
      img.data[i + 1] = v;
      img.data[i + 2] = v + 4 > 255 ? 255 : v + 4;
      img.data[i + 3] = n < 0.5 ? 0 : 60;
    }
    gctx.putImageData(img, 0, 0);
    grain = ctx.createPattern(g, "repeat");
  }

  // Halftone dot screen for the floor.
  const d = makeCanvas(9, 9);
  const dctx = d.getContext("2d");
  let dots: CanvasPattern | null = null;
  if (dctx) {
    dctx.fillStyle = INK.navy;
    dctx.beginPath();
    dctx.arc(4.5, 4.5, 1.6, 0, Math.PI * 2);
    dctx.fill();
    dots = ctx.createPattern(d, "repeat");
  }
  return { grain, dots };
}

// ---------------------------------------------------------------------------
// Court

function drawWall(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
  // Two faint ink fields: your half and theirs.
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  ctx.fillStyle = "rgba(255, 79, 163, 0.05)";
  ctx.fillRect(-1000, -1000, NET_X + 1000, FLOOR_Y + 1000);
  ctx.fillStyle = "rgba(43, 89, 195, 0.05)";
  ctx.fillRect(NET_X, -1000, WORLD_W + 1000 - NET_X, FLOOR_Y + 1000);
  ctx.restore();

  const { wallFlash } = frame.sim;
  for (const side of ["left", "right"] as const) {
    const a = wallFlash[side];
    if (a <= 0.01) continue;
    const x = side === "left" ? WALL_LEFT : WALL_RIGHT;
    const grad = ctx.createLinearGradient(
      x,
      0,
      side === "left" ? x + 46 : x - 46,
      0,
    );
    const rgb = side === "left" ? "255, 79, 163" : "43, 89, 195";
    grad.addColorStop(0, `rgba(${rgb}, ${a * 0.45})`);
    grad.addColorStop(1, `rgba(${rgb}, 0)`);
    ctx.fillStyle = grad;
    ctx.fillRect(side === "left" ? x : x - 46, 0, 46, FLOOR_Y);
  }
}

function drawWaitingWall(
  ctx: CanvasRenderingContext2D,
  banner: WaitingBanner,
  time: number,
): void {
  const dots = ".".repeat((Math.floor(time * 2) % 3) + 1);
  // Print softly on the gym wall behind the empty opponent half (and subtle
  // prompt on our half) so it stays completely out of the way of juggling.
  const oppCenterX = banner.side === "left" ? NET_X * 1.5 : NET_X * 0.5;
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `900 72px ${DISPLAY_FONT}`;
  const headline = `${banner.title}${dots}`;
  ctx.fillStyle = "#FBE6A6";
  ctx.fillText(headline, oppCenterX + 4, 284);
  ctx.fillStyle = banner.side === "left" ? "#C6D2EF" : "#F8C3DC";
  ctx.fillText(headline, oppCenterX, 280);

  ctx.font = `800 32px ${DISPLAY_FONT}`;
  ctx.fillStyle = INK.navy;
  ctx.globalAlpha = 0.28;
  ctx.fillText(banner.subtitle, oppCenterX, 344);
  ctx.font = `700 24px ${DISPLAY_FONT}`;
  ctx.globalAlpha = 0.22;
  ctx.fillText("ESC TO LEAVE", oppCenterX, 386);
  ctx.restore();
}

function drawPracticeBarrier(
  ctx: CanvasRenderingContext2D,
  sim: SimState,
): void {
  ctx.save();
  ctx.strokeStyle = INK.navy;
  ctx.globalAlpha = 0.22 + sim.net.flash * 0.45;
  ctx.lineWidth = 2.5;
  ctx.setLineDash([6, 10]);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(NET_X, 40);
  ctx.lineTo(NET_X, NET_TOP_Y - 10);
  ctx.stroke();
  ctx.restore();
}

function drawScores(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
  const { scores } = frame.sim;
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  for (const side of ["left", "right"] as const) {
    const since = frame.effects.sinceScore[side];
    const pop = frame.effects.reducedMotion ? 0 : Math.max(0, 1 - since / 0.45);
    const scale = 1 + 0.16 * pop * pop;
    const cx = side === "left" ? NET_X * 0.5 : NET_X * 1.5;
    const base = 372;
    ctx.save();
    ctx.translate(cx, base);
    ctx.scale(scale, scale);
    ctx.font = `900 330px ${DISPLAY_FONT}`;
    const text = String(scores[side]);
    // Flat ink tints, with a slipped yellow drum peeking out underneath.
    ctx.fillStyle = "#FBE6A6";
    ctx.fillText(text, 8, 6);
    ctx.fillStyle = side === "left" ? "#F8C3DC" : "#C6D2EF";
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }
  ctx.restore();
}

function drawRally(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
  const { sim } = frame;
  if (sim.phase !== "rally" || sim.rallyCrossings < 3 || !frame.showScores)
    return;
  ctx.save();
  ctx.fillStyle = INK.navy;
  ctx.textAlign = "center";
  ctx.font = `800 30px ${DISPLAY_FONT}`;
  ctx.globalAlpha = 0.85;
  ctx.fillText(`Rally ${sim.rallyCrossings}`, NET_X, 96);
  ctx.restore();
}

function drawFloor(
  ctx: CanvasRenderingContext2D,
  frame: RenderFrame,
  dots: CanvasPattern | null,
): void {
  const { floorFlash } = frame.sim;
  ctx.save();
  ctx.fillStyle = "#DADDD6";
  ctx.fillRect(-1000, FLOOR_Y, WORLD_W + 2000, WORLD_H + 600);
  if (dots) {
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = dots;
    ctx.fillRect(-1000, FLOOR_Y + 10, WORLD_W + 2000, WORLD_H + 600);
    ctx.globalAlpha = 1;
  }

  if (floorFlash.side && floorFlash.alpha > 0) {
    const left = floorFlash.side === "left";
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = left
      ? `rgba(255, 79, 163, ${floorFlash.alpha * 0.55})`
      : `rgba(43, 89, 195, ${floorFlash.alpha * 0.5})`;
    ctx.fillRect(
      left ? WALL_LEFT : NET_X,
      FLOOR_Y,
      left ? NET_X - WALL_LEFT : WALL_RIGHT - NET_X,
      110,
    );
    ctx.globalCompositeOperation = "source-over";
  }

  ctx.fillStyle = INK.navy;
  ctx.fillRect(-1000, FLOOR_Y - 2, WORLD_W + 2000, 4);
  // Attack lines.
  ctx.fillRect(NET_X - 192, FLOOR_Y + 2, 3, 26);
  ctx.fillRect(NET_X + 189, FLOOR_Y + 2, 3, 26);
  ctx.restore();
}

/**
 * The possession clock, printed on the holder's half of the floor: a bar that
 * drains toward the net and the seconds left. It gets loud in the last five.
 */
function drawPossessionClock(
  ctx: CanvasRenderingContext2D,
  frame: RenderFrame,
): void {
  const { sim } = frame;
  if (sim.phase !== "rally" && sim.phase !== "serve") return;
  if (sim.startTicks > 0) return; // the clock waits for the countdown
  const side = sim.possessionSide;
  const left = side === "left";
  const secs = possessionSecondsLeft(sim);
  const frac = clamp(secs / POSSESSION_LIMIT_S, 0, 1);
  const ink = sideInk(side);
  const urgent = secs <= 5;
  const x0 = left ? WALL_LEFT : NET_X;
  const width = left ? NET_X - WALL_LEFT : WALL_RIGHT - NET_X;
  const barY = FLOOR_Y + 12;

  ctx.save();
  // Track, then the remaining time draining toward the net.
  ctx.fillStyle = INK.navy;
  ctx.globalAlpha = 0.12;
  ctx.fillRect(x0 + 18, barY, width - 36, 6);
  ctx.globalAlpha = urgent ? 1 : 0.7;
  ctx.fillStyle = ink;
  const fill = (width - 36) * frac;
  ctx.fillRect(left ? x0 + 18 : x0 + width - 18 - fill, barY, fill, 6);

  // Seconds, at the back of the court.
  const shown = Math.ceil(secs - 1e-6);
  const pulse =
    urgent && !frame.effects.reducedMotion
      ? 1 + Math.max(0, (secs % 1) - 0.7) * 0.6
      : 1;
  const cx = left ? x0 + 70 : x0 + width - 70;
  const cy = FLOOR_Y + 62;
  ctx.translate(cx, cy);
  ctx.scale(pulse, pulse);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `900 ${urgent ? 54 : 40}px ${DISPLAY_FONT}`;
  ctx.globalAlpha = urgent ? 1 : 0.55;
  if (urgent) {
    ctx.fillStyle = INK.yellow;
    ctx.fillText(String(shown), 3, 3);
  }
  ctx.fillStyle = urgent ? ink : INK.navy;
  ctx.fillText(String(shown), 0, 0);
  ctx.restore();
}

function drawWallLines(ctx: CanvasRenderingContext2D, sim: SimState): void {
  ctx.save();
  ctx.lineWidth = 2;
  ctx.setLineDash([3, 9]);
  ctx.lineCap = "round";
  for (const side of ["left", "right"] as const) {
    const x = side === "left" ? WALL_LEFT : WALL_RIGHT;
    ctx.strokeStyle = INK.navy;
    ctx.globalAlpha = 0.35 + sim.wallFlash[side] * 0.6;
    ctx.beginPath();
    ctx.moveTo(x, 70);
    ctx.lineTo(x, FLOOR_Y - 12);
    ctx.stroke();
  }
  ctx.restore();
}

function drawNet(ctx: CanvasRenderingContext2D, sim: SimState): void {
  const { net } = sim;
  const height = FLOOR_Y - NET_TOP_Y;
  const bend = clamp(net.offset, -22, 22);
  const sampleX = (y: number): number => {
    const t = clamp((y - NET_TOP_Y) / height, 0, 1);
    const env = Math.sin(t * Math.PI);
    const hitEnv = Math.exp(-(((y - net.hitY) / 72) ** 2));
    return NET_X + bend * (0.45 * env + 0.55 * hitEnv);
  };

  ctx.save();
  // A paper band under the mesh keeps the net in front of the ref's stand.
  ctx.fillStyle = INK.paper;
  ctx.globalAlpha = 0.92;
  ctx.beginPath();
  for (let y = NET_TOP_Y; y <= FLOOR_Y; y += 8) ctx.lineTo(sampleX(y) - 10, y);
  for (let y = FLOOR_Y; y >= NET_TOP_Y; y -= 8) ctx.lineTo(sampleX(y) + 10, y);
  ctx.closePath();
  ctx.fill();
  // Mesh: a diamond lattice along the bent cord.
  ctx.strokeStyle = INK.navy;
  ctx.globalAlpha = 0.5 + net.flash * 0.35;
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  for (let y = NET_TOP_Y; y < FLOOR_Y - 10; y += 12) {
    ctx.moveTo(sampleX(y) - 9, y);
    ctx.lineTo(sampleX(y + 12) + 9, y + 12);
    ctx.moveTo(sampleX(y) + 9, y);
    ctx.lineTo(sampleX(y + 12) - 9, y + 12);
  }
  ctx.stroke();
  ctx.globalAlpha = 1;
  for (const off of [-9, 9]) {
    ctx.lineWidth = 1.4;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    for (let y = NET_TOP_Y; y <= FLOOR_Y; y += 8) {
      const x = sampleX(y) + off;
      if (y === NET_TOP_Y) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (let y = NET_TOP_Y; y <= FLOOR_Y; y += 8) {
    const x = sampleX(y);
    if (y === NET_TOP_Y) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Post foot and the white top tape.
  ctx.fillStyle = INK.navy;
  ctx.fillRect(NET_X - 7, FLOOR_Y - 22, 14, 24);
  const topX = sampleX(NET_TOP_Y);
  ctx.fillStyle = net.flash > 0.1 ? INK.yellow : INK.paper;
  ctx.strokeStyle = INK.navy;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(topX - 10, NET_TOP_Y - 6, 20, 16, 3);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Referee

function drawReferee(ctx: CanvasRenderingContext2D, ref: Referee): void {
  const cx = REF_X + ref.lean;
  const sy = REF_SHOULDER_Y;
  const waistY = sy + 60;
  const platformY = NET_TOP_Y - 4;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Umpire stand: two posts and rungs, printed lighter (it is behind).
  ctx.strokeStyle = INK.navy;
  ctx.globalAlpha = 0.2;
  ctx.lineWidth = 4;
  for (const dx of [-40, 40]) {
    ctx.beginPath();
    ctx.moveTo(REF_X + dx, platformY);
    ctx.lineTo(REF_X + dx * 1.2, FLOOR_Y);
    ctx.stroke();
  }
  ctx.lineWidth = 3;
  for (let y = platformY + 34; y < FLOOR_Y - 10; y += 34) {
    const t = (y - platformY) / (FLOOR_Y - platformY);
    const half = 40 + t * 8;
    ctx.beginPath();
    ctx.moveTo(REF_X - half, y);
    ctx.lineTo(REF_X + half, y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = INK.navy;
  ctx.fillRect(REF_X - 46, platformY - 3, 92, 6);

  // Legs.
  ctx.strokeStyle = INK.navy;
  ctx.lineWidth = 9;
  for (const dx of [-8, 8]) {
    ctx.beginPath();
    ctx.moveTo(cx + dx, waistY - 4);
    ctx.lineTo(REF_X + dx * 1.2, platformY - 4);
    ctx.stroke();
  }

  // Torso: white shirt, navy outline, a V collar.
  ctx.fillStyle = INK.paper;
  ctx.strokeStyle = INK.navy;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(cx - 21, sy - 3);
  ctx.quadraticCurveTo(cx, sy - 9, cx + 21, sy - 3);
  ctx.lineTo(cx + 16, waistY);
  ctx.lineTo(cx - 16, waistY);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - 7, sy - 6);
  ctx.lineTo(cx, sy + 6);
  ctx.lineTo(cx + 7, sy - 6);
  ctx.stroke();
  // Belt.
  ctx.fillStyle = INK.navy;
  ctx.fillRect(cx - 17, waistY - 6, 34, 6);

  // Head, turned toward the ball.
  const headX = cx + ref.look * 3;
  const headY = sy - 25;
  // Lanyard and whistle.
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(cx - 6, sy - 6);
  ctx.lineTo(cx + 1, sy + 14);
  ctx.lineTo(cx + 7, sy - 6);
  ctx.stroke();

  ctx.fillStyle = INK.paper;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(headX, headY, 13, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // Cap with a brim that follows the gaze.
  ctx.fillStyle = INK.navy;
  ctx.beginPath();
  ctx.arc(headX, headY - 2, 13.5, Math.PI, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(headX + ref.look * 9, headY - 3, 9, 2.6, 0, 0, Math.PI * 2);
  ctx.fill();
  // Eyes.
  for (const ex of [-4.5, 4.5]) {
    ctx.beginPath();
    ctx.arc(headX + ex + ref.look * 3, headY + 3, 1.6, 0, Math.PI * 2);
    ctx.fill();
  }

  // Arms (two-bone IK), shirt sleeve then navy forearm.
  const arms = ref.arms();
  for (const arm of [arms.l, arms.r]) {
    ctx.strokeStyle = INK.navy;
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.moveTo(arm.shoulder.x, arm.shoulder.y);
    ctx.lineTo(arm.elbow.x, arm.elbow.y);
    ctx.stroke();
    ctx.strokeStyle = INK.paper;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(arm.shoulder.x, arm.shoulder.y);
    ctx.lineTo(arm.elbow.x, arm.elbow.y);
    ctx.stroke();
    ctx.strokeStyle = INK.navy;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(arm.elbow.x, arm.elbow.y);
    ctx.lineTo(arm.hand.x, arm.hand.y);
    ctx.stroke();
    ctx.fillStyle = INK.paper;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(arm.hand.x, arm.hand.y, 5.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // Whistle: at the mouth while blowing, otherwise on the lanyard.
  const blowing = ref.current.kind === "whistle";
  const wx = blowing ? arms.r.hand.x - 3 : cx + 1;
  const wy = blowing ? arms.r.hand.y - 2 : sy + 15;
  ctx.fillStyle = INK.yellow;
  ctx.strokeStyle = INK.navy;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.roundRect(wx - 4, wy - 3, 9, 6, 2);
  ctx.fill();
  ctx.stroke();

  if (ref.sinceWhistle < 0.42) {
    const a = 1 - ref.sinceWhistle / 0.42;
    const spread = 6 + ref.sinceWhistle * 40;
    ctx.strokeStyle = INK.navy;
    ctx.globalAlpha = a;
    ctx.lineWidth = 2.2;
    for (const ang of [-0.7, -0.2, 0.3]) {
      const ox = headX + 16 + Math.cos(ang) * spread;
      const oy = headY + 4 + Math.sin(ang) * spread;
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + Math.cos(ang) * 8, oy + Math.sin(ang) * 8);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // Yellow card for a delay sanction.
  if (ref.current.kind === "card") {
    const hand = ref.current.side === "left" ? arms.l.hand : arms.r.hand;
    ctx.save();
    ctx.translate(hand.x, hand.y - 12);
    ctx.rotate(ref.current.side === "left" ? -0.18 : 0.18);
    ctx.fillStyle = INK.yellow;
    ctx.strokeStyle = INK.navy;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(-8, -12, 16, 22, 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Ball and strikers

function drawBallShadow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
): void {
  const h = Math.max(0, FLOOR_Y - (y + BALL_R));
  const s = clamp(1 - h / 700, 0.28, 1);
  ctx.save();
  ctx.fillStyle = INK.navy;
  ctx.globalAlpha = clamp(0.3 * s, 0.07, 0.3);
  ctx.beginPath();
  ctx.ellipse(x, FLOOR_Y + 3, BALL_R * 1.1 * s, 6 * s, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawBallTrail(ctx: CanvasRenderingContext2D, effects: Effects): void {
  const trail = effects.ballTrail;
  if (trail.length < 2) return;
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  for (const p of trail) {
    const t = clamp(p.life / TRAIL_LIFE.ball, 0, 1);
    ctx.fillStyle = INK.yellow;
    ctx.globalAlpha = t * 0.5;
    ctx.beginPath();
    ctx.arc(p.x, p.y, BALL_R * (0.28 + t * 0.62), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawStrikerTrail(
  ctx: CanvasRenderingContext2D,
  effects: Effects,
  side: Side,
): void {
  const trail = effects.strikerTrails[side];
  if (trail.length < 2) return;
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  ctx.strokeStyle = sideInk(side);
  ctx.lineCap = "round";
  for (let i = 1; i < trail.length; i++) {
    const prev = trail[i - 1];
    const curr = trail[i];
    if (!prev || !curr) continue;
    const t = clamp(curr.life / TRAIL_LIFE.striker, 0, 1);
    ctx.globalAlpha = t * 0.38 * clamp(curr.speed / 900, 0.25, 1);
    ctx.lineWidth = 6 + t * 24;
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(curr.x, curr.y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawServeRing(
  ctx: CanvasRenderingContext2D,
  frame: RenderFrame,
): void {
  const { sim } = frame;
  if (sim.phase !== "serve") return;
  const pulse = (Math.sin(frame.time * 4.5) + 1) * 0.5;
  ctx.save();
  ctx.strokeStyle = sideInk(sim.server);
  ctx.globalAlpha = 0.35 + pulse * 0.4;
  ctx.lineWidth = 2.5;
  ctx.setLineDash([6, 7]);
  ctx.beginPath();
  const a = frame.time * 0.8;
  ctx.arc(
    frame.pose.ballX,
    frame.pose.ballY,
    BALL_R + 14 + pulse * 8,
    a,
    a + Math.PI * 2,
  );
  ctx.stroke();
  ctx.restore();
}

function drawBall(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
  const { ball } = frame.sim;
  ctx.save();
  ctx.translate(frame.pose.ballX, frame.pose.ballY);
  if (ball.squash > 0.002) {
    ctx.rotate(ball.squashAngle);
    ctx.scale(1 - ball.squash, 1 + ball.squash * 0.62);
    ctx.rotate(-ball.squashAngle);
  }

  ctx.fillStyle = INK.yellow;
  ctx.beginPath();
  ctx.arc(0, 0, BALL_R, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.clip();
  ctx.rotate(frame.pose.ballAngle);
  // Panels: blue and paper on yellow, like a match ball.
  ctx.fillStyle = INK.blue;
  ctx.beginPath();
  ctx.arc(
    BALL_R * 0.65,
    -BALL_R * 0.1,
    BALL_R * 0.92,
    Math.PI * 0.6,
    Math.PI * 1.48,
  );
  ctx.arc(
    BALL_R * 1.3,
    -BALL_R * 0.2,
    BALL_R * 1.2,
    Math.PI * 1.28,
    Math.PI * 0.72,
    true,
  );
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = INK.paper;
  ctx.beginPath();
  ctx.arc(
    -BALL_R * 0.62,
    BALL_R * 0.25,
    BALL_R * 0.88,
    -Math.PI * 0.42,
    Math.PI * 0.48,
  );
  ctx.arc(
    -BALL_R * 1.25,
    BALL_R * 0.35,
    BALL_R * 1.15,
    Math.PI * 0.3,
    -Math.PI * 0.3,
    true,
  );
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = INK.navy;
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(
    BALL_R * 0.65,
    -BALL_R * 0.1,
    BALL_R * 0.92,
    Math.PI * 0.6,
    Math.PI * 1.48,
  );
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(
    -BALL_R * 0.62,
    BALL_R * 0.25,
    BALL_R * 0.88,
    -Math.PI * 0.42,
    Math.PI * 0.48,
  );
  ctx.stroke();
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

  ctx.strokeStyle = INK.navy;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(0, 0, BALL_R, 0, Math.PI * 2);
  ctx.stroke();
  // Slipped registration highlight.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(-3, -3, BALL_R * 0.62, Math.PI * 1.05, Math.PI * 1.45);
  ctx.stroke();
  ctx.restore();
}

function drawStriker(
  ctx: CanvasRenderingContext2D,
  frame: RenderFrame,
  side: Side,
): void {
  const striker = frame.sim.strikers[side];
  const x = side === "left" ? frame.pose.leftX : frame.pose.rightX;
  const y = side === "left" ? frame.pose.leftY : frame.pose.rightY;
  const ink = sideInk(side);
  const mine = frame.local === side;
  const speed = Math.hypot(striker.vx, striker.vy);
  const radius = STRIKER_R + striker.hitPulse * 5;

  const dashing = striker.dashTicks > 0;
  const live = frame.local !== null;

  ctx.save();
  ctx.translate(x, y);

  if (live && !dashing)
    drawPowerMeter(ctx, striker.powerCooldown, radius, mine);

  ctx.globalCompositeOperation = "multiply";
  ctx.fillStyle = dashing ? INK.yellow : ink;
  ctx.globalAlpha = dashing ? 0.85 : 0.16 + striker.hitFlash * 0.3;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";

  if (speed > 130) {
    const ang = Math.atan2(striker.vy, striker.vx);
    const span = clamp(speed / 950, 0.35, 1.05);
    ctx.strokeStyle = ink;
    ctx.lineWidth = 4.5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(0, 0, radius + 6, ang - span * 0.65, ang + span * 0.65);
    ctx.stroke();
  }

  ctx.strokeStyle = striker.hitFlash > 0.3 ? INK.yellow : ink;
  ctx.lineWidth = mine ? 4 : 3.2;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = INK.paper;
  ctx.strokeStyle = INK.navy;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, mine ? 6 : 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  if (mine && frame.sim.phase === "serve" && frame.sim.rallyCrossings === 0) {
    ctx.fillStyle = INK.navy;
    ctx.font = `700 20px ${DISPLAY_FONT}`;
    ctx.textAlign = "center";
    ctx.fillText("You", 0, radius + 26);
  }
  ctx.restore();
}

/** Overshooting ease: lands past 1 and settles back, like a rubber stamp. */
function easeOutBack(t: number): number {
  const c = 1.9;
  const u = t - 1;
  return 1 + (c + 1) * u * u * u + c * u * u;
}

/**
 * The serve countdown: a start light hung over the net (one lamp per beat,
 * all three flash blue on GO) and a huge numeral stamped onto the court.
 */
function drawCountdown(
  ctx: CanvasRenderingContext2D,
  frame: RenderFrame,
): void {
  const cd = frame.countdown;
  if (cd.shown < 0) return;
  const still = frame.effects.reducedMotion;
  const go = cd.shown === 0;
  const fade = go
    ? 1 - clamp((cd.age - GO_LIFE * 0.55) / (GO_LIFE * 0.45), 0, 1)
    : 1;
  if (fade <= 0) return;

  ctx.save();
  ctx.globalAlpha = fade;

  // Housing on two cords from the top of the frame.
  const w = LAMP_GAP * 2 + 76;
  const h = 64;
  ctx.strokeStyle = INK.navy;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(LIGHT_X - w * 0.32, -40);
  ctx.lineTo(LIGHT_X - w * 0.32, LIGHT_Y - h / 2);
  ctx.moveTo(LIGHT_X + w * 0.32, -40);
  ctx.lineTo(LIGHT_X + w * 0.32, LIGHT_Y - h / 2);
  ctx.stroke();
  ctx.fillStyle = INK.yellow;
  ctx.beginPath();
  ctx.roundRect(LIGHT_X - w / 2 + 5, LIGHT_Y - h / 2 + 5, w, h, 14);
  ctx.fill();
  ctx.fillStyle = INK.navy;
  ctx.beginPath();
  ctx.roundRect(LIGHT_X - w / 2, LIGHT_Y - h / 2, w, h, 14);
  ctx.fill();

  const lit = cd.lamps();
  const blink = go && (still || Math.floor(cd.age * 12) % 2 === 0);
  for (let i = 0; i < 3; i++) {
    const x = LIGHT_X + (i - 1) * LAMP_GAP;
    const on = i < lit;
    const fresh = on && i === lit - 1 && !go;
    const pop = fresh && !still ? 1 + Math.max(0, 0.35 - cd.age) * 1.4 : 1;
    const r = 21 * pop;
    if (on) {
      const ink = go ? (blink ? INK.blue : INK.paper) : INK.pink;
      ctx.fillStyle = INK.yellow;
      ctx.beginPath();
      ctx.arc(x + 3, LIGHT_Y + 3, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(x, LIGHT_Y, r, 0, Math.PI * 2);
      ctx.fill();
      // Glint.
      ctx.fillStyle = INK.paper;
      ctx.globalAlpha = fade * 0.7;
      ctx.beginPath();
      ctx.arc(x - r * 0.35, LIGHT_Y - r * 0.35, r * 0.22, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = fade;
    } else {
      ctx.strokeStyle = "rgba(238, 240, 235, 0.28)";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, LIGHT_Y, r - 2, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // The numeral (or GO), slammed in like a rubber stamp.
  const label = go ? "GO!" : String(cd.shown);
  const t = clamp(cd.age / 0.16, 0, 1);
  const slam = still ? 1 : 1.9 - 0.9 * easeOutBack(t);
  const fadeOut = go ? 1 : 1 - clamp((cd.age - 0.72) / 0.26, 0, 1);
  const misreg = still ? 1 : 1 + Math.max(0, 0.3 - cd.age) * 9;
  ctx.globalAlpha = fade * fadeOut;
  ctx.translate(LIGHT_X, NUMERAL_Y);
  ctx.rotate(go ? -0.07 : (cd.shown % 2 === 0 ? 1 : -1) * 0.035);
  ctx.scale(slam, slam);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `900 ${go ? 190 : 170}px ${DISPLAY_FONT}`;
  ctx.fillStyle = INK.yellow;
  ctx.fillText(label, 8 * misreg, 7 * misreg);
  ctx.fillStyle = go ? INK.blue : INK.pink;
  ctx.fillText(label, 0, 0);
  // Off-register key line, like a third plate printed slightly askew.
  ctx.globalAlpha = fade * fadeOut * 0.8;
  ctx.strokeStyle = INK.navy;
  ctx.lineWidth = 2.5;
  ctx.lineJoin = "round";
  ctx.strokeText(label, -4 * misreg, -3 * misreg);
  ctx.restore();
}

/**
 * Power push state around a striker: a yellow ring when it is ready, and a
 * thin arc filling back up while it cools down.
 */
function drawPowerMeter(
  ctx: CanvasRenderingContext2D,
  cooldown: number,
  radius: number,
  mine: boolean,
): void {
  const r = radius + 10;
  ctx.save();
  ctx.lineCap = "round";
  if (cooldown <= 0) {
    ctx.strokeStyle = INK.yellow;
    ctx.globalAlpha = mine ? 1 : 0.7;
    ctx.lineWidth = mine ? 4 : 3;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    const done = 1 - clamp(cooldown / POWER_COOLDOWN_TICKS, 0, 1);
    ctx.strokeStyle = INK.navy;
    ctx.globalAlpha = mine ? 0.4 : 0.25;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(0, 0, r, -Math.PI / 2, -Math.PI / 2 + done * Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawClampHint(
  ctx: CanvasRenderingContext2D,
  frame: RenderFrame,
): void {
  const side = frame.local;
  const p = frame.pointer;
  if (!side || !p) return;
  const sx = side === "left" ? frame.pose.leftX : frame.pose.rightX;
  const sy = side === "left" ? frame.pose.leftY : frame.pose.rightY;
  const crossed = side === "left" ? p.x > NET_X : p.x < NET_X;
  if (!crossed) return;
  ctx.save();
  ctx.strokeStyle = sideInk(side);
  ctx.globalAlpha = 0.5;
  ctx.lineWidth = 1.8;
  ctx.setLineDash([4, 6]);
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.lineTo(clamp(p.x, WALL_LEFT, WALL_RIGHT), clamp(p.y, 0, FLOOR_Y));
  ctx.stroke();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Effects

function drawRings(ctx: CanvasRenderingContext2D, effects: Effects): void {
  ctx.save();
  for (const r of effects.rings) {
    ctx.strokeStyle = r.color;
    ctx.globalAlpha = clamp(r.alpha, 0, 1);
    ctx.lineWidth = 3 * r.alpha + 1;
    ctx.beginPath();
    ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawParticles(ctx: CanvasRenderingContext2D, effects: Effects): void {
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  for (const p of effects.particles) {
    const t = clamp(p.life / p.maxLife, 0, 1);
    ctx.fillStyle = p.color;
    ctx.globalAlpha = Math.min(1, t * 1.4);
    const s = p.size * (0.4 + t * 0.6);
    if (p.square) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.spin);
      ctx.fillRect(-s, -s * 0.6, s * 2, s * 1.2);
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.arc(p.x, p.y, s, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawTexts(ctx: CanvasRenderingContext2D, effects: Effects): void {
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const f of effects.texts) {
    const t = clamp(f.life / f.maxLife, 0, 1);
    const pop = !effects.reducedMotion && t > 0.8 ? 1 + (1 - t) * 1.4 : 1;
    ctx.globalAlpha = Math.min(1, t * 1.5);
    ctx.font = `900 ${Math.round(40 * f.scale * pop)}px ${DISPLAY_FONT}`;
    ctx.fillStyle = INK.yellow;
    ctx.fillText(f.text, f.x + 3, f.y + 3);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, f.y);
  }
  ctx.restore();
}

function drawAltitude(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
): void {
  if (y + BALL_R >= 12) return;
  const ix = clamp(x, WALL_LEFT + 32, WALL_RIGHT - 32);
  ctx.save();
  ctx.translate(ix, 26);
  ctx.fillStyle = INK.navy;
  ctx.beginPath();
  ctx.moveTo(0, -10);
  ctx.lineTo(10, 6);
  ctx.lineTo(-10, 6);
  ctx.closePath();
  ctx.fill();
  ctx.font = `700 15px ${DISPLAY_FONT}`;
  ctx.textAlign = "center";
  ctx.fillText(`${Math.max(1, Math.round((FLOOR_Y - y) / 95))} m`, 0, 24);
  ctx.restore();
}
