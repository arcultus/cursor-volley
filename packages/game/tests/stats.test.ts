import { describe, expect, test } from "bun:test";
import {
  createEmptyStats,
  createPracticeState,
  createSimState,
  MatchStatsTracker,
  mergePlayerStats,
  NET_X,
  startMatch,
  stepPhysics,
  stepPracticePhysics,
} from "../src/index.ts";
import type { SimEvent } from "../src/types.ts";

describe("MatchStatsTracker", () => {
  test("records hits, power dashes, aces, and merges lifetime streaks", () => {
    const tracker = new MatchStatsTracker();
    const state = createSimState({ winScore: 2 });
    startMatch(state, "left", (e) => tracker.onEvent(e, state));
    state.startTicks = 0;

    // Move cleanly behind/below the serve ball, then power-push over the net -> ace!
    const events: SimEvent[] = [];
    for (let i = 0; i < 240 && state.phase !== "scored"; i++) {
      stepPhysics(
        state,
        {
          left: { kind: "pointer", x: 100, y: 455, power: i === 15 },
          right: { kind: "pointer", x: 1180, y: 560 },
        },
        (e) => {
          events.push(e);
          tracker.onEvent(e, state);
        },
      );
      tracker.onTick(state);
    }

    const left = tracker.sideStats("left");
    const right = tracker.sideStats("right");
    expect(left.powerDashes).toBe(1);
    expect(left.powerHits).toBe(1);
    expect(left.aces).toBe(1);
    expect(left.powerAces).toBe(1);
    expect(left.pointsWon).toBe(1);
    expect(right.untouchedDrops).toBe(1);

    // Verify lifetime merge accumulates streaks & peaks cleanly.
    const total1 = mergePlayerStats(createEmptyStats(), {
      ...createEmptyStats(),
      matchesPlayed: 1,
      wins: 1,
      aces: 2,
      fastestShot: 1480,
    });
    expect(total1.currentStreak).toBe(1);
    expect(total1.bestStreak).toBe(1);
    const total2 = mergePlayerStats(total1, {
      ...createEmptyStats(),
      matchesPlayed: 1,
      wins: 1,
      aces: 1,
      fastestShot: 1200,
    });
    expect(total2.currentStreak).toBe(2);
    expect(total2.bestStreak).toBe(2);
    expect(total2.aces).toBe(3);
    expect(total2.fastestShot).toBe(1480);
    const total3 = mergePlayerStats(total2, {
      ...createEmptyStats(),
      matchesPlayed: 1,
      losses: 1,
    });
    expect(total3.currentStreak).toBe(0);
    expect(total3.bestStreak).toBe(2);
  });
});

describe("waiting-room practice sandbox", () => {
  test("keeps the ball on the player's half and bounces on the floor without scoring", () => {
    const state = createPracticeState("left");
    // Launch hard toward the net at high altitude: must bounce back on left half.
    state.ball.x = 360;
    state.ball.y = 180;
    state.ball.vx = 1100;
    state.ball.vy = -200;

    let netBounced = false;
    let floorBounced = false;
    for (let i = 0; i < 240; i++) {
      stepPracticePhysics(state, "left", 220, 520, false, (e) => {
        if (e.kind === "net") netBounced = true;
        if (e.kind === "floor") floorBounced = true;
      });
      expect(state.ball.x).toBeLessThan(NET_X);
      expect(state.phase).toBe("rally");
      expect(state.scores.left).toBe(0);
      expect(state.scores.right).toBe(0);
    }
    expect(netBounced).toBe(true);
    expect(floorBounced).toBe(true);
  });

  test("never lets the ball die or get stuck in a corner", () => {
    const state = createPracticeState("left");
    // Drop the ball dead in the bottom-left corner.
    state.ball.x = 68;
    state.ball.y = 584;
    state.ball.vx = 0;
    state.ball.vy = 0;

    let minY = 999;
    let maxX = 0;
    for (let i = 0; i < 60; i++) {
      stepPracticePhysics(state, "left", 320, 490, false);
      minY = Math.min(minY, state.ball.y);
      maxX = Math.max(maxX, state.ball.x);
    }
    // Bounced cleanly back up into playable air and away from the corner.
    expect(minY).toBeLessThan(520);
    expect(maxX).toBeGreaterThan(140);
  });
});
