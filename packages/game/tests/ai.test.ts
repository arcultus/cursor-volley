import { describe, expect, test } from "bun:test";
import { DIFFICULTIES, NET_X } from "../src/constants.ts";
import { predictBall } from "../src/sim/ai.ts";
import { createSimState, startMatch, stepPhysics } from "../src/sim/physics.ts";
import type { SimEvent } from "../src/types.ts";

describe("bot AI", () => {
  test("predictBall tracks air drag and ceiling bounces accurately", () => {
    const state = createSimState();
    startMatch(state, "left");
    state.startTicks = 0;
    state.phase = "rally";
    // High ceiling-hitting serve with spin.
    Object.assign(state.ball, {
      x: 165,
      y: 395,
      vx: 500,
      vy: -1340,
      spin: 12,
    });

    const predicted = predictBall(state.ball, 3.0);
    expect(predicted.length).toBeGreaterThan(90);

    // Step the real simulation with parked strikers and compare landing point.
    for (let i = 0; i < predicted.length; i++) {
      stepPhysics(state, {
        left: { kind: "pointer", x: 100, y: 560 },
        right: { kind: "pointer", x: 1180, y: 560 },
      });
      if (state.scores.left > 0 || state.scores.right > 0) break;
    }

    const lastPred = predicted[predicted.length - 1];
    expect(lastPred).toBeDefined();
    if (!lastPred) return;
    // Matches real floor landing within a few pixels (1-tick vs 4-substep).
    expect(Math.abs(lastPred.x - state.ball.x)).toBeLessThan(18);
  });

  test("returns high serves and ceiling lobs cleanly without hugging the ceiling", () => {
    const serves = [
      { vx: 450, vy: -1340, spin: 0 },
      { vx: 500, vy: -1340, spin: 0 },
      { vx: 550, vy: -1340, spin: -14 },
      { vx: 650, vy: -1200, spin: 12 },
      { vx: 650, vy: -1450, spin: 0 },
    ];

    for (const diff of ["normal", "hard"] as const) {
      for (const serve of serves) {
        const state = createSimState();
        startMatch(state, "left");
        state.startTicks = 0;
        state.phase = "rally";
        Object.assign(state.ball, {
          x: 165,
          y: 395,
          vx: serve.vx,
          vy: serve.vy,
          spin: serve.spin,
        });
        state.lastSideHit = "left";

        let returned = false;
        let minBotY = 999;
        for (let t = 0; t < 260 && state.phase === "rally"; t++) {
          stepPhysics(
            state,
            {
              left: { kind: "pointer", x: 285, y: 490 },
              right: { kind: "ai", config: DIFFICULTIES[diff] },
            },
            (e) => {
              if (e.kind === "hit" && e.side === "right") returned = true;
            },
          );
          minBotY = Math.min(minBotY, state.strikers.right.y);
          if (returned) break;
        }
        expect(returned).toBe(true);
        // Never climbs into the ceiling waiting on a sky-high ball.
        expect(minBotY).toBeGreaterThan(130);
      }
    }
  });

  test("handles balls dropping directly overhead cleanly across the court", () => {
    const positions = [760, 905, 1080, 1180];
    const drops = [
      { y: -120, vx: 0, vy: 120 },
      { y: 80, vx: -15, vy: 360 },
      { y: 160, vx: 0, vy: 200 },
      { y: 220, vx: 10, vy: -180 },
    ];

    for (const bx of positions) {
      for (const drop of drops) {
        const state = createSimState();
        startMatch(state, "left");
        state.startTicks = 0;
        state.phase = "rally";
        Object.assign(state.ball, {
          x: bx,
          y: drop.y,
          vx: drop.vx,
          vy: drop.vy,
          spin: 0,
        });
        state.lastSideHit = "left";
        state.strikers.right.x = bx;
        state.strikers.right.y = 460;

        let hit = false;
        let crossed = false;
        for (let t = 0; t < 320 && state.phase === "rally"; t++) {
          stepPhysics(
            state,
            {
              left: { kind: "pointer", x: 285, y: 490 },
              right: { kind: "ai", config: DIFFICULTIES.hard },
            },
            (e) => {
              if (e.kind === "hit" && e.side === "right") hit = true;
            },
          );
          if (hit && state.ball.x < NET_X) {
            crossed = true;
            break;
          }
        }
        expect(hit).toBe(true);
        expect(crossed).toBe(true);
      }
    }
  });

  test("moves smoothly during rallies without excessive velocity snapping or ceiling hugging", () => {
    const state = createSimState({ winScore: 0 });
    startMatch(state, "left");
    state.startTicks = 0;
    const ai = { kind: "ai", config: DIFFICULTIES.normal } as const;

    let prevVx = 0;
    let prevVy = 0;
    let bigSnaps = 0;
    let ceilingTicks = 0;
    let hits = 0;

    for (let t = 0; t < 60 * 30; t++) {
      stepPhysics(state, { left: ai, right: ai }, (e: SimEvent) => {
        if (e.kind === "hit") hits += 1;
      });
      if (state.phase === "rally") {
        const st = state.strikers.right;
        if (st.y < 120) ceilingTicks += 1;
        if (st.dashTicks === 0) {
          const dv = Math.hypot(st.vx - prevVx, st.vy - prevVy);
          if (dv > 450) bigSnaps += 1;
        }
        prevVx = st.vx;
        prevVy = st.vy;
      }
    }

    expect(hits).toBeGreaterThan(8);
    expect(ceilingTicks).toBeLessThan(30);
    expect(bigSnaps).toBeLessThan(20);
  });

  test("adapts to repeated opponent habits within each difficulty's adaptCap", () => {
    const levels: Record<"easy" | "normal" | "hard", number> = {
      easy: 0,
      normal: 0,
      hard: 0,
    };
    for (const diff of ["easy", "normal", "hard"] as const) {
      const cfg = DIFFICULTIES[diff];
      const state = createSimState();
      startMatch(state, "left");
      state.startTicks = 0;
      state.phase = "rally";

      // Feed 12 repeated flat drives while the left player camps right at the net.
      for (let shot = 0; shot < 12; shot++) {
        state.ball.lastHitTick.left = state.tick + 1;
        state.lastSideHit = "left";
        Object.assign(state.ball, {
          x: 520,
          y: 340,
          vx: 720,
          vy: -160,
          spin: 0,
        });
        state.strikers.left.x = 560;
        state.strikers.left.y = 430;
        stepPhysics(state, {
          left: { kind: "pointer", x: 560, y: 430 },
          right: { kind: "ai", config: cfg },
        });
      }

      const ai = state.ai.right;
      expect(ai.oppDriveRate).toBeGreaterThan(0.75);
      expect(ai.oppNetCamp).toBeGreaterThan(0.75);
      expect(ai.adaptLevel).toBeGreaterThan(0.15);
      expect(ai.adaptLevel).toBeLessThanOrEqual(cfg.adaptCap);
      levels[diff] = ai.adaptLevel;
    }

    expect(levels.easy).toBeLessThan(levels.normal);
    expect(levels.normal).toBeLessThan(levels.hard);
  });

  test("mixes multiple shot plans (sets, dinks, lobs, spikes) across rallies", () => {
    const state = createSimState({ winScore: 0 });
    startMatch(state, "left");
    state.startTicks = 0;
    const hard = { kind: "ai", config: DIFFICULTIES.hard } as const;
    const seenPlans = new Set<number>();

    for (let t = 0; t < 60 * 35; t++) {
      stepPhysics(state, { left: hard, right: hard });
      if (state.phase === "rally") {
        seenPlans.add(state.ai.left.shotPlan);
        seenPlans.add(state.ai.right.shotPlan);
      }
    }

    expect(seenPlans.size).toBeGreaterThanOrEqual(4);
  });
});
