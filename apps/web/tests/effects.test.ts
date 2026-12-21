import { describe, expect, test } from "bun:test";
import { FLOOR_Y } from "@cursor-volley/game";
import { Effects, INK } from "../src/game/effects.ts";

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hit = (intensity: number, touches = 1, power = false) =>
  ({
    kind: "hit",
    side: "left",
    intensity,
    x: 300,
    y: 400,
    nx: 0,
    ny: -1,
    touches,
    power,
  }) as const;

describe("effects", () => {
  test("a hit makes a ring, particles and a shake; hard hits go yellow", () => {
    const fx = new Effects(seeded(1));
    fx.onEvent(hit(0.3), "left");
    expect(fx.rings.length).toBe(1);
    expect(fx.particles.length).toBeGreaterThan(4);
    expect(fx.particles.every((p) => p.color === INK.pink)).toBe(true);
    fx.clear();
    fx.onEvent(hit(0.9), "left");
    expect(fx.particles.every((p) => p.color === INK.yellow)).toBe(true);
    expect(fx.shakeMag).toBeGreaterThan(8);
  });

  test("a power push hits much harder than any normal hit", () => {
    const fx = new Effects(seeded(4));
    fx.onEvent(hit(1, 1, true), "left");
    expect(fx.rings.length).toBe(2);
    expect(fx.particles.length).toBeGreaterThan(30);
    expect(fx.shakeMag).toBeGreaterThanOrEqual(11);
    fx.onEvent(
      { kind: "dash", side: "left", x: 200, y: 400, dx: 1, dy: 0 },
      "left",
    );
    // Dust flies out behind a dash (here: to the left).
    const dust = fx.particles.slice(-10);
    expect(dust.every((p) => p.vx < 0)).toBe(true);
  });

  test("touch callouts only for your own side from the third touch", () => {
    const fx = new Effects(seeded(2));
    fx.onEvent(hit(0.3, 2), "left");
    expect(fx.texts.length).toBe(0);
    fx.onEvent(hit(0.3, 3), "left");
    expect(fx.texts.map((t) => t.text)).toEqual(["×3"]);
    fx.onEvent(hit(0.3, 5), "right");
    expect(fx.texts.length).toBe(1);
  });

  test("a stall point says why", () => {
    const fx = new Effects(seeded(3));
    fx.onEvent(
      { kind: "score", scorer: "right", reason: "stall", x: 300 },
      "left",
    );
    expect(fx.texts.map((t) => t.text)).toEqual(["+1", "Too slow"]);
    expect(fx.sinceScore.right).toBe(0);
  });

  test("everything decays away and particles never sink through the floor", () => {
    const fx = new Effects(seeded(4));
    fx.onEvent(hit(1), "left");
    fx.onEvent({ kind: "matchOver", winner: "left" }, "left");
    fx.trackBall(10, 10, 900, true);
    fx.trackStriker("left", 10, 10, 900);
    for (let i = 0; i < 240; i++) {
      fx.update(1 / 60);
      for (const p of fx.particles) expect(p.y).toBeLessThanOrEqual(FLOOR_Y);
    }
    expect(fx.particles.length + fx.rings.length + fx.texts.length).toBe(0);
    expect(fx.ballTrail.length + fx.strikerTrails.left.length).toBe(0);
    expect(fx.shakeTime).toBeLessThanOrEqual(0);
  });

  test("reduced motion: no shake and half the particles", () => {
    const full = new Effects(seeded(5));
    const calm = new Effects(seeded(5));
    calm.reducedMotion = true;
    full.onEvent(hit(1), "left");
    calm.onEvent(hit(1), "left");
    expect(calm.particles.length).toBeLessThan(full.particles.length);
    expect(calm.shakeOffset()).toEqual({ x: 0, y: 0 });
  });
});
