import { describe, expect, test } from "bun:test";
import { NET_X } from "./constants.ts";
import {
  checkSweptStrike,
  createInitialState,
  resolveStrike,
  startDemoRally,
  startNewMatch,
  stepPhysics,
} from "./physics.ts";
import type { GameState } from "./types.ts";

function stepFrames(state: GameState, count: number, dt = 1 / 60): void {
  for (let i = 0; i < count; i++) {
    state.worldTime += dt;
    stepPhysics(state, dt);
  }
}

describe("physics", () => {
  test("stays in serve phase immediately after starting a match", () => {
    const state = createInitialState();
    startNewMatch(state);
    stepFrames(state, 15);
    expect(state.phase).toBe("serve");
    expect(state.server).toBe("player");
    expect(state.player.x).toBeLessThan(state.ball.x - 80);
  });

  test("progressive swing curve keeps gentle moves soft and fast whips strong", () => {
    const measure = (svy: number): number => {
      const state = createInitialState();
      startNewMatch(state);
      state.phase = "rally";
      state.ball.x = 300;
      state.ball.y = 400;
      state.ball.vx = 0;
      state.ball.vy = 480;
      state.ball.lastHitAt.player = -10;
      state.player.x = 300;
      state.player.y = 455;
      state.player.vx = 0;
      state.player.vy = svy;
      resolveStrike(state, state.player, {
        t: 0,
        nx: 0,
        ny: -1,
        hsx: 300,
        hsy: 455,
        hx: 300,
        hy: 400,
      });
      return state.ball.vy;
    };

    const hover = Math.abs(measure(0));
    const nudge = Math.abs(measure(-240));
    const medium = Math.abs(measure(-550));
    const whip = Math.abs(measure(-1100));

    expect(hover).toBeLessThan(360);
    expect(nudge).toBeLessThan(460);
    expect(nudge).toBeGreaterThan(hover);
    expect(medium).toBeGreaterThan(nudge + 200);
    expect(whip).toBeGreaterThan(medium + 400);
  });

  test("swept strike catches a fast ring crossing the ball in one frame", () => {
    const state = createInitialState();
    const hit = checkSweptStrike(
      state.player,
      100,
      400,
      400,
      400,
      250,
      400,
      250,
      400,
    );
    expect(hit).not.toBeNull();
    expect(hit?.t).toBeGreaterThan(0);
    expect(hit?.t).toBeLessThan(1);
  });

  test("allows unlimited consecutive touches on the player side", () => {
    const state = createInitialState();
    startNewMatch(state);
    state.phase = "rally";
    state.ball.x = 240;
    state.ball.y = 330;
    state.ball.vx = 0;
    state.ball.vy = 200;

    let maxTouches = 0;
    for (let i = 0; i < 600; i++) {
      state.pointer.inside = true;
      state.pointer.rawX = state.ball.x;
      state.pointer.rawY =
        state.ball.vy > 0 && state.ball.y > 410 ? state.ball.y - 12 : 520;
      state.pointer.samples.push({
        x: state.pointer.rawX,
        y: state.pointer.rawY,
        t: state.worldTime,
      });
      if (state.pointer.samples.length > 16) state.pointer.samples.shift();
      stepFrames(state, 1);
      maxTouches = Math.max(maxTouches, state.playerTouches);
    }

    expect(maxTouches).toBeGreaterThanOrEqual(4);
    expect(state.phase).toBe("rally");
    expect(state.scores.bot).toBe(0);
  });

  test("title demo rally stays finite with no NaN values", () => {
    const state = createInitialState();
    startDemoRally(state);
    let maxCrossings = 0;
    for (let i = 0; i < 900; i++) {
      stepFrames(state, 1);
      expect(Number.isFinite(state.ball.x)).toBe(true);
      expect(Number.isFinite(state.ball.y)).toBe(true);
      expect(Number.isFinite(state.ball.vx)).toBe(true);
      expect(Number.isFinite(state.ball.vy)).toBe(true);
      expect(Number.isFinite(state.ball.spin)).toBe(true);
      expect(state.player.x).toBeLessThan(NET_X);
      expect(state.bot.x).toBeGreaterThan(NET_X);
      maxCrossings = Math.max(maxCrossings, state.rallyCrossings);
    }
    expect(maxCrossings).toBeGreaterThan(0);
  });
});
