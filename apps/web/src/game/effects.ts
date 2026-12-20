import {
  clamp,
  FLOOR_Y,
  GRAVITY,
  NET_X,
  WALL_LEFT,
  WALL_RIGHT,
} from "@cursor-volley/game";
import type { Side, SimEvent } from "@cursor-volley/game";

/** Riso inks. Everything on the canvas is printed with these five. */
export const INK = {
  paper: "#EEF0EB",
  navy: "#1B2444",
  pink: "#FF4FA3",
  blue: "#2B59C3",
  yellow: "#FFD23F",
} as const;

export function sideInk(side: Side): string {
  return side === "left" ? INK.pink : INK.blue;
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
  gravity: number;
  /** Square confetti vs round dots. */
  square: boolean;
  spin: number;
}

export interface Ring {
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

export interface TrailPoint {
  x: number;
  y: number;
  life: number;
  speed: number;
}

const BALL_TRAIL_LIFE = 0.24;
const STRIKER_TRAIL_LIFE = 0.16;
const MAX_PARTICLES = 400;

/**
 * Presentation-only effects. The simulation reports what happened through
 * {@link SimEvent}s; this turns them into particles, rings, floating text,
 * trails and screen shake. Nothing here feeds back into gameplay.
 */
export class Effects {
  readonly particles: Particle[] = [];
  readonly rings: Ring[] = [];
  readonly texts: FloatingText[] = [];
  readonly ballTrail: TrailPoint[] = [];
  readonly strikerTrails: Record<Side, TrailPoint[]> = { left: [], right: [] };
  shakeMag = 0;
  shakeTime = 0;
  /** Seconds since the last point, for the score numeral pop. */
  sinceScore: Record<Side, number> = { left: 99, right: 99 };
  reducedMotion = false;

  constructor(private readonly random: () => number = Math.random) {}

  clear(): void {
    this.particles.length = 0;
    this.rings.length = 0;
    this.texts.length = 0;
    this.ballTrail.length = 0;
    this.strikerTrails.left.length = 0;
    this.strikerTrails.right.length = 0;
    this.shakeMag = 0;
    this.shakeTime = 0;
  }

  /** React to one simulation event. `ownSide` decides "×3" touch callouts. */
  onEvent(event: SimEvent, ownSide: Side | null): void {
    switch (event.kind) {
      case "hit": {
        const color = sideInk(event.side);
        if (event.power) {
          this.powerHit(event.x, event.y, event.nx, event.ny, color);
          return;
        }
        this.rings.push({
          x: event.x,
          y: event.y,
          r: 16,
          maxR: 48 + event.intensity * 52,
          color,
          alpha: 0.9,
        });
        this.burst(
          event.x,
          event.y,
          Math.floor(5 + event.intensity * 11),
          event.intensity > 0.65 ? INK.yellow : color,
          120,
          300 + event.intensity * 340,
          Math.atan2(event.ny, event.nx),
          Math.PI * 0.95,
        );
        if (event.intensity > 0.62)
          this.shake(3.5 + event.intensity * 5.5, 0.13);
        else this.shake(1.4 + event.intensity * 1.8, 0.07);
        if (event.side === ownSide && event.touches >= 3) {
          this.text(event.x, event.y - 46, `×${event.touches}`, color, 0.9);
        }
        return;
      }
      case "wall": {
        const x = event.side === "left" ? WALL_LEFT + 3 : WALL_RIGHT - 3;
        const angle = event.side === "left" ? 0 : Math.PI;
        this.burst(x, event.y, 4, INK.navy, 70, 210, angle, Math.PI * 0.85);
        return;
      }
      case "floor":
        this.burst(
          event.x,
          FLOOR_Y - 2,
          Math.floor(5 + event.intensity * 8),
          INK.navy,
          60,
          220,
          -Math.PI * 0.5,
          Math.PI * 0.9,
        );
        return;
      case "net":
        this.burst(
          NET_X,
          event.y,
          3,
          INK.navy,
          40,
          140,
          -Math.PI * 0.5,
          Math.PI,
        );
        return;
      case "score": {
        const color = sideInk(event.scorer);
        const x = clamp(event.x, WALL_LEFT + 70, WALL_RIGHT - 70);
        this.text(x, FLOOR_Y - 80, "+1", color, 1.3);
        if (event.reason === "stall") {
          this.text(x, FLOOR_Y - 140, "Too slow", INK.navy, 0.95);
        }
        this.sinceScore[event.scorer] = 0;
        this.shake(6, 0.16);
        // A little confetti from the scorer's numeral.
        const cx = event.scorer === "left" ? NET_X * 0.5 : NET_X * 1.5;
        for (const ink of [color, INK.yellow, INK.navy]) {
          this.burst(
            cx,
            250,
            6,
            ink,
            140,
            420,
            -Math.PI * 0.5,
            Math.PI * 1.2,
            true,
          );
        }
        return;
      }
      case "matchOver": {
        const cx = event.winner === "left" ? NET_X * 0.5 : NET_X * 1.5;
        for (const ink of [
          sideInk(event.winner),
          INK.yellow,
          INK.navy,
          INK.pink,
          INK.blue,
        ]) {
          this.burst(
            cx,
            220,
            14,
            ink,
            200,
            620,
            -Math.PI * 0.5,
            Math.PI * 1.4,
            true,
          );
        }
        this.shake(8, 0.22);
        return;
      }
      case "dash": {
        // Puff of dust kicked out behind the striker.
        const back = Math.atan2(-event.dy, -event.dx);
        this.burst(
          event.x,
          event.y,
          10,
          sideInk(event.side),
          90,
          260,
          back,
          Math.PI * 0.6,
        );
        return;
      }
      case "serve":
        return;
    }
  }

  /** Countdown beat: the newly lit lamp pops and the numeral lands. */
  countBeat(lampX: number, lampY: number, numeralY: number): void {
    this.rings.push(
      { x: lampX, y: lampY, r: 18, maxR: 70, color: INK.pink, alpha: 1 },
      { x: lampX, y: numeralY, r: 40, maxR: 150, color: INK.navy, alpha: 0.5 },
    );
    this.burst(lampX, lampY, 8, INK.pink, 90, 260, Math.PI / 2, Math.PI * 1.6);
    this.burst(
      lampX,
      numeralY + 40,
      10,
      INK.navy,
      120,
      340,
      -Math.PI / 2,
      Math.PI * 1.2,
    );
    this.shake(3, 0.1);
  }

  /** Countdown done: the whole light flashes and the court gets showered. */
  countGo(x: number, lightY: number, numeralY: number): void {
    this.rings.push(
      { x, y: lightY, r: 30, maxR: 190, color: INK.blue, alpha: 1 },
      { x, y: numeralY, r: 60, maxR: 320, color: INK.yellow, alpha: 1 },
      { x, y: numeralY, r: 40, maxR: 230, color: INK.pink, alpha: 0.9 },
    );
    this.burst(
      x,
      numeralY,
      22,
      INK.yellow,
      260,
      720,
      Math.PI,
      Math.PI * 0.5,
      true,
    );
    this.burst(x, numeralY, 22, INK.yellow, 260, 720, 0, Math.PI * 0.5, true);
    this.burst(
      x,
      numeralY,
      14,
      INK.pink,
      200,
      560,
      -Math.PI / 2,
      Math.PI,
      true,
    );
    this.burst(
      x,
      numeralY,
      14,
      INK.blue,
      200,
      560,
      -Math.PI / 2,
      Math.PI,
      true,
    );
    this.shake(9, 0.2);
  }

  /** The big one: shockwave rings, a spray of yellow and a hard shake. */
  private powerHit(
    x: number,
    y: number,
    nx: number,
    ny: number,
    color: string,
  ): void {
    this.rings.push(
      { x, y, r: 20, maxR: 150, color: INK.yellow, alpha: 1 },
      { x, y, r: 12, maxR: 95, color, alpha: 1 },
    );
    const angle = Math.atan2(ny, nx);
    this.burst(x, y, 26, INK.yellow, 260, 900, angle, Math.PI * 0.55);
    this.burst(x, y, 12, color, 160, 520, angle, Math.PI * 1.2);
    this.burst(x, y, 8, INK.navy, 120, 380, angle + Math.PI, Math.PI * 0.8);
    this.shake(11, 0.22);
  }

  /** Record trails from the rendered positions. */
  trackBall(x: number, y: number, speed: number, live: boolean): void {
    if (live && speed > 220) {
      this.ballTrail.push({ x, y, life: BALL_TRAIL_LIFE, speed });
      if (this.ballTrail.length > 18) this.ballTrail.shift();
    }
  }

  trackStriker(side: Side, x: number, y: number, speed: number): void {
    const trail = this.strikerTrails[side];
    if (speed > 260) {
      trail.push({ x, y, life: STRIKER_TRAIL_LIFE, speed });
      if (trail.length > 14) trail.shift();
    }
  }

  update(dt: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      if (!p) continue;
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy += GRAVITY * p.gravity * dt;
      p.vx *= 1 - 1.6 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.spin += p.vx * 0.02 * dt;
      if (p.y > FLOOR_Y - p.size) {
        p.y = FLOOR_Y - p.size;
        p.vy *= -0.35;
        p.vx *= 0.7;
      }
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      if (!r) continue;
      r.r += (r.maxR - r.r) * Math.min(1, dt * 11);
      r.alpha -= dt * 3.4;
      if (r.alpha <= 0) this.rings.splice(i, 1);
    }
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const f = this.texts[i];
      if (!f) continue;
      f.life -= dt;
      f.y -= 42 * dt;
      if (f.life <= 0) this.texts.splice(i, 1);
    }
    decayTrail(this.ballTrail, dt);
    decayTrail(this.strikerTrails.left, dt);
    decayTrail(this.strikerTrails.right, dt);
    if (this.shakeTime > 0) {
      this.shakeTime -= dt;
      if (this.shakeTime <= 0) this.shakeMag = 0;
    }
    this.sinceScore.left += dt;
    this.sinceScore.right += dt;
  }

  /** Current shake offset (zero when the user prefers reduced motion). */
  shakeOffset(): { x: number; y: number } {
    if (this.reducedMotion || this.shakeTime <= 0 || this.shakeMag <= 0) {
      return { x: 0, y: 0 };
    }
    const decay = Math.min(1, this.shakeTime * 6);
    return {
      x: (this.random() - 0.5) * 2 * this.shakeMag * decay,
      y: (this.random() - 0.5) * 2 * this.shakeMag * decay,
    };
  }

  private shake(mag: number, duration: number): void {
    this.shakeMag = Math.max(this.shakeMag, mag);
    this.shakeTime = Math.max(this.shakeTime, duration);
  }

  private text(
    x: number,
    y: number,
    text: string,
    color: string,
    scale: number,
  ): void {
    this.texts.push({ x, y, text, color, scale, life: 0.95, maxLife: 0.95 });
  }

  private burst(
    x: number,
    y: number,
    count: number,
    color: string,
    speedMin: number,
    speedMax: number,
    angleCenter: number,
    spread: number,
    confetti = false,
  ): void {
    const n = this.reducedMotion ? Math.ceil(count / 2) : count;
    for (let i = 0; i < n; i++) {
      if (this.particles.length >= MAX_PARTICLES) this.particles.shift();
      const a = angleCenter + (this.random() - 0.5) * spread;
      const spd = speedMin + this.random() * (speedMax - speedMin);
      const life = confetti
        ? 0.7 + this.random() * 0.6
        : 0.25 + this.random() * 0.32;
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        size: confetti ? 3 + this.random() * 4 : 2.2 + this.random() * 3.2,
        color,
        life,
        maxLife: life,
        gravity: confetti ? 0.55 : 0.35,
        square: confetti || this.random() < 0.35,
        spin: this.random() * Math.PI,
      });
    }
  }
}

function decayTrail(trail: TrailPoint[], dt: number): void {
  for (let i = trail.length - 1; i >= 0; i--) {
    const p = trail[i];
    if (!p) continue;
    p.life -= dt;
    if (p.life <= 0) trail.splice(i, 1);
  }
}

export const TRAIL_LIFE = {
  ball: BALL_TRAIL_LIFE,
  striker: STRIKER_TRAIL_LIFE,
} as const;
