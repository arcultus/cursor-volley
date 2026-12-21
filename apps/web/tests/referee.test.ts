import { describe, expect, test } from "bun:test";
import { FOREARM, Referee, solveArm, UPPER_ARM } from "../src/game/referee.ts";
import type { WhistleKind } from "../src/game/referee.ts";

function run(ref: Referee, seconds: number, ballX = 640): void {
  for (let t = 0; t < seconds; t += 1 / 60) ref.update(1 / 60, ballX);
}

describe("referee", () => {
  test("a point is whistle, then the landing signal, then the next server", () => {
    const whistles: WhistleKind[] = [];
    const ref = new Referee((kind) => whistles.push(kind));
    ref.signalPoint("left", "floor");
    expect(ref.current.kind).toBe("whistle");
    expect(whistles).toEqual(["short"]);
    run(ref, 0.4);
    expect(ref.current.kind).toBe("ballIn");
    expect(ref.current.side).toBe("right");
    run(ref, 0.8);
    expect(ref.current.kind).toBe("point");
    expect(ref.current.side).toBe("left");
    run(ref, 1);
    expect(ref.current.kind).toBe("idle");
  });

  test("a stall shows the delay card on the side that held the ball", () => {
    const ref = new Referee();
    ref.signalPoint("right", "stall");
    run(ref, 0.4);
    expect(ref.current.kind).toBe("card");
    expect(ref.current.side).toBe("left");
  });

  test("the serve signal waits for the point signal to finish", () => {
    const whistles: WhistleKind[] = [];
    const ref = new Referee((kind) => whistles.push(kind));
    ref.signalPoint("left", "floor");
    ref.signalServe("left");
    expect(ref.current.kind).toBe("whistle");
    run(ref, 2.1);
    expect(whistles).toEqual(["short", "short"]);
    expect(ref.current.kind).toBe("beckon");
  });

  test("match over crosses the arms with a long whistle and holds", () => {
    const whistles: WhistleKind[] = [];
    const ref = new Referee((kind) => whistles.push(kind));
    ref.signalMatchOver();
    run(ref, 5);
    expect(whistles).toEqual(["long"]);
    expect(ref.current.kind).toBe("crossed");
    ref.reset();
    expect(ref.current.kind).toBe("idle");
  });

  test("the head follows the ball", () => {
    const ref = new Referee();
    run(ref, 1, 1200);
    expect(ref.look).toBeGreaterThan(0.9);
    run(ref, 1, 100);
    expect(ref.look).toBeLessThan(-0.9);
  });

  test("arm IK keeps bone lengths and reaches reachable targets", () => {
    const shoulder = { x: 0, y: 0 };
    for (const target of [
      { x: 30, y: 30 },
      { x: -10, y: -40 },
      { x: 50, y: 5 },
      { x: 3, y: 2 },
      { x: 500, y: 500 },
    ]) {
      const { elbow, hand } = solveArm(shoulder, target, 1);
      expect(Math.hypot(elbow.x, elbow.y)).toBeCloseTo(UPPER_ARM, 3);
      expect(Math.hypot(hand.x - elbow.x, hand.y - elbow.y)).toBeCloseTo(
        FOREARM,
        3,
      );
      if (Math.hypot(target.x, target.y) < UPPER_ARM + FOREARM - 1) {
        expect(hand.x).toBeCloseTo(target.x, 3);
        expect(hand.y).toBeCloseTo(target.y, 3);
      }
    }
  });

  test("arms stay finite through every gesture", () => {
    const ref = new Referee();
    ref.signalPoint("left", "stall");
    ref.signalServe("left");
    for (let i = 0; i < 240; i++) {
      ref.update(1 / 60, 640 + Math.sin(i) * 500);
      const { l, r } = ref.arms();
      for (const p of [l.elbow, l.hand, r.elbow, r.hand]) {
        expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
      }
    }
  });
});
