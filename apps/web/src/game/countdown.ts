import { NET_X, TICK_RATE } from "@cursor-volley/game";

/** Seconds the "GO" stays up after the countdown ends. */
export const GO_LIFE = 0.85;
/** The start light hangs over the net; the numeral is stamped below it. */
export const LIGHT_X = NET_X;
export const LIGHT_Y = 68;
export const LAMP_GAP = 62;
export const NUMERAL_Y = 196;

/**
 * Presentation state of the serve countdown (the simulation's `startTicks`).
 * It turns the ticking number into beats: each new number is a beat, and the
 * moment it reaches zero is "GO". Visual and audio only; gameplay never reads it.
 */
export class Countdown {
  /** 3, 2 or 1 while counting, 0 while "GO" shows, -1 when hidden. */
  shown = -1;
  /** Seconds since `shown` last changed. */
  age = 99;
  private lastTicks = 0;

  constructor(
    private readonly onBeat: (n: number) => void,
    private readonly onGo: () => void,
  ) {}

  /** Feed the current `startTicks` once per frame. */
  update(startTicks: number, dt: number): void {
    this.age += dt;
    if (startTicks > 0) {
      const n = Math.ceil(startTicks / TICK_RATE);
      if (n !== this.shown) {
        this.shown = n;
        this.age = 0;
        this.onBeat(n);
      }
    } else if (this.lastTicks > 0) {
      this.shown = 0;
      this.age = 0;
      this.onGo();
    } else if (this.shown === 0 && this.age > GO_LIFE) {
      this.shown = -1;
    } else if (this.shown > 0) {
      // Jumped straight to zero (e.g. a snapshot correction): no GO.
      this.shown = -1;
    }
    this.lastTicks = startTicks;
  }

  /** Lamps lit on the start light: one more per beat, all three on GO. */
  lamps(): number {
    if (this.shown === 0) return 3;
    if (this.shown < 0) return 0;
    return Math.max(1, 4 - this.shown);
  }

  reset(): void {
    this.shown = -1;
    this.age = 99;
    this.lastTicks = 0;
  }
}
