import { describe, expect, test } from "bun:test";
import { TICK_RATE } from "@cursor-volley/game";
import { Countdown, GO_LIFE } from "../src/game/countdown.ts";

describe("countdown", () => {
  test("beats 3, 2, 1, lights a lamp each time, then GO", () => {
    const beats: number[] = [];
    let gos = 0;
    const cd = new Countdown(
      (n) => beats.push(n),
      () => (gos += 1),
    );
    const lamps: number[] = [];
    for (let ticks = 3 * TICK_RATE; ticks >= 0; ticks--) {
      cd.update(ticks, 1 / TICK_RATE);
      if (ticks % TICK_RATE === 0 && ticks > 0) lamps.push(cd.lamps());
    }
    expect(beats).toEqual([3, 2, 1]);
    expect(lamps).toEqual([1, 2, 3]);
    expect(gos).toBe(1);
    expect(cd.shown).toBe(0);
    expect(cd.lamps()).toBe(3);
    // GO fades away on its own.
    cd.update(0, GO_LIFE + 0.1);
    cd.update(0, 0.01);
    expect(cd.shown).toBe(-1);
  });

  test("a two-second serve countdown starts with two lamps lit", () => {
    const beats: number[] = [];
    const cd = new Countdown(
      (n) => beats.push(n),
      () => undefined,
    );
    cd.update(2 * TICK_RATE, 0.016);
    expect(beats).toEqual([2]);
    expect(cd.lamps()).toBe(2);
  });
});
