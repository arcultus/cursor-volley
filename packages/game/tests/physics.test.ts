import { describe, expect, test } from "bun:test";
import {
  DIFFICULTIES,
  LEFT_MAX_X,
  NET_X,
  POSSESSION_LIMIT_S,
  POWER_BALL_SPEED,
  POWER_COOLDOWN_TICKS,
  POWER_DASH_TICKS,
  RIGHT_MIN_X,
  SERVE_COUNTDOWN_TICKS,
  START_COUNTDOWN_TICKS,
  TICK_RATE,
} from "../src/constants.ts";
import { POSSESSION_LIMIT_TICKS } from "../src/sim/helpers.ts";
import {
  checkSweptStrike,
  cloneSimState,
  createSimState,
  resolveStrike,
  resetForServe,
  startMatch,
  stepPhysics,
} from "../src/sim/physics.ts";
import type { SimEvent, SimState, StepInput } from "../src/types.ts";

const idle = (state: SimState): StepInput => ({
  left: {
    kind: "pointer",
    x: state.controls.left.targetX,
    y: state.controls.left.targetY,
  },
  right: {
    kind: "pointer",
    x: state.controls.right.targetX,
    y: state.controls.right.targetY,
  },
});

function run(
  state: SimState,
  ticks: number,
  input: (s: SimState, i: number) => StepInput = idle,
  events: SimEvent[] = [],
): SimEvent[] {
  for (let i = 0; i < ticks; i++) {
    stepPhysics(state, input(state, i), (e) => events.push(e));
  }
  return events;
}

describe("physics", () => {
  test("waits in the serve phase with strikers parked away from the ball", () => {
    const state = createSimState();
    startMatch(state);
    state.startTicks = 0;
    run(state, 15);
    expect(state.phase).toBe("serve");
    expect(state.server).toBe("left");
    const { ball, strikers } = state;
    expect(
      Math.hypot(strikers.left.x - ball.x, strikers.left.y - ball.y),
    ).toBeGreaterThan(110);
    // The serve floats back by the server's wall, like a real serve.
    expect(ball.x).toBeLessThan(200);
  });

  test("progressive swing curve keeps gentle moves soft and whips strong", () => {
    const measure = (svy: number): number => {
      const state = createSimState();
      startMatch(state);
      state.startTicks = 0;
      state.phase = "rally";
      Object.assign(state.ball, { x: 300, y: 400, vx: 0, vy: 480 });
      Object.assign(state.strikers.left, { x: 300, y: 455, vx: 0, vy: svy });
      resolveStrike(state, "left", {
        t: 0,
        nx: 0,
        ny: -1,
        hsx: 300,
        hsy: 455,
        hx: 300,
        hy: 400,
      });
      return Math.abs(state.ball.vy);
    };
    const hover = measure(0);
    const nudge = measure(-240);
    const medium = measure(-550);
    const whip = measure(-1100);
    expect(hover).toBeLessThan(360);
    expect(nudge).toBeLessThan(460);
    expect(nudge).toBeGreaterThan(hover);
    expect(medium).toBeGreaterThan(nudge + 200);
    expect(whip).toBeGreaterThan(medium + 400);
  });

  test("swept strike catches a fast striker crossing the ball in one substep", () => {
    const state = createSimState();
    const hit = checkSweptStrike(
      state.strikers.left,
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

  test("serving by swinging through the ball starts the rally toward the net", () => {
    const state = createSimState();
    startMatch(state);
    state.startTicks = 0;
    const events = run(state, 40, (s, i) => ({
      ...idle(s),
      left: { kind: "pointer", x: 150 + i * 14, y: 410 },
    }));
    expect(state.phase).toBe("rally");
    expect(state.ball.vx).toBeGreaterThan(0);
    expect(events.some((e) => e.kind === "hit" && e.side === "left")).toBe(
      true,
    );
  });

  test("allows unlimited consecutive touches on one side", () => {
    const state = createSimState();
    startMatch(state);
    state.startTicks = 0;
    state.phase = "rally";
    Object.assign(state.ball, { x: 240, y: 330, vx: 0, vy: 200 });
    run(state, 400, (s) => ({
      ...idle(s),
      left: {
        kind: "pointer",
        x: s.ball.x,
        y: s.ball.vy > 0 && s.ball.y > 410 ? s.ball.y - 12 : 520,
      },
    }));
    expect(state.touches).toBeGreaterThanOrEqual(4);
    expect(state.phase).toBe("rally");
    expect(state.scores.right).toBe(0);
  });

  test("keeping the ball on your side past the limit concedes the point", () => {
    expect(POSSESSION_LIMIT_TICKS).toBe(POSSESSION_LIMIT_S * TICK_RATE);
    const state = createSimState();
    startMatch(state);
    state.startTicks = 0;
    state.phase = "rally";
    state.possessionSide = "left";
    Object.assign(state.ball, { x: 240, y: 330, vx: 0, vy: 200 });
    const events = run(state, POSSESSION_LIMIT_TICKS + 30, (s) => ({
      ...idle(s),
      left: {
        kind: "pointer",
        x: s.ball.x,
        y: s.ball.vy > 0 && s.ball.y > 410 ? s.ball.y - 12 : 520,
      },
    }));
    const score = events.find((e) => e.kind === "score");
    expect(
      score?.kind === "score" ? [score.scorer, score.reason] : null,
    ).toEqual(["right", "stall"]);
    expect(state.scores.right).toBe(1);
  });

  test("sitting on a serve also runs out the clock", () => {
    const state = createSimState();
    startMatch(state, "right");
    state.startTicks = 0;
    const events = run(state, POSSESSION_LIMIT_TICKS + 1);
    const score = events.find((e) => e.kind === "score");
    expect(
      score?.kind === "score" ? [score.scorer, score.reason] : null,
    ).toEqual(["left", "stall"]);
  });

  test("a pointer can never pull its striker over the net", () => {
    const state = createSimState();
    startMatch(state);
    state.startTicks = 0;
    run(state, 60, () => ({
      left: { kind: "pointer", x: 5000, y: 300 },
      right: { kind: "pointer", x: -5000, y: 300 },
    }));
    expect(state.strikers.left.x).toBeLessThanOrEqual(LEFT_MAX_X);
    expect(state.strikers.right.x).toBeGreaterThanOrEqual(RIGHT_MIN_X);
  });

  test("pointer-driven simulation is deterministic (prediction relies on it)", () => {
    const a = createSimState();
    startMatch(a);
    const b = cloneSimState(a);
    const script = (_s: SimState, i: number): StepInput => ({
      left: {
        kind: "pointer",
        x: 200 + Math.sin(i / 7) * 160,
        y: 420 - (i % 30),
      },
      right: { kind: "pointer", x: 1000 + Math.cos(i / 9) * 180, y: 430 },
    });
    run(a, 900, script);
    run(b, 900, script);
    expect(b).toEqual(a);
  });

  test("bot-vs-bot demo keeps rallying with finite values and never crosses the net", () => {
    const state = createSimState({ winScore: 0 });
    startMatch(state);
    state.startTicks = 0;
    let crossings = 0;
    for (let i = 0; i < 1800; i++) {
      stepPhysics(state, {
        left: { kind: "ai", config: DIFFICULTIES.normal },
        right: { kind: "ai", config: DIFFICULTIES.normal },
      });
      for (const v of [
        state.ball.x,
        state.ball.y,
        state.ball.vx,
        state.ball.vy,
      ]) {
        expect(Number.isFinite(v)).toBe(true);
      }
      expect(state.strikers.left.x).toBeLessThan(NET_X);
      expect(state.strikers.right.x).toBeGreaterThan(NET_X);
      crossings = Math.max(crossings, state.rallyCrossings);
    }
    expect(crossings).toBeGreaterThan(0);
    expect(state.phase).not.toBe("over");
  });

  test("a swing that overtakes the ball passes through it instead of blocking", () => {
    const state = createSimState();
    startMatch(state);
    state.startTicks = 0;
    state.phase = "rally";
    // Ball just hit toward the net; the hand whips past it and stops dead
    // right in its path.
    Object.assign(state.ball, { x: 300, y: 300, vx: 900, vy: 0, spin: 0 });
    state.strikers.left.x = 240;
    state.strikers.left.y = 300;
    state.controls.left.targetX = 240;
    state.controls.left.targetY = 300;
    const hold = (x: number) => (s: SimState) => ({
      ...idle(s),
      left: { kind: "pointer", x, y: 300 } as const,
    });
    // One real hit from behind to launch it.
    const events = run(state, 1, hold(330));
    expect(events.some((e) => e.kind === "hit" && e.side === "left")).toBe(
      true,
    );
    expect(state.ball.ghostSide).toBe("left");
    const launched = state.ball.vx;
    expect(launched).toBeGreaterThan(0);
    // Now the hand overtakes and parks in front of the ball.
    const later = run(state, 16, hold(state.ball.x + 120));
    expect(later.filter((e) => e.kind === "hit")).toHaveLength(0);
    expect(state.ball.vx).toBeGreaterThan(launched * 0.8);
    expect(state.ball.x).toBeGreaterThan(state.strikers.left.x);
  });

  test("chasing the ball from behind can still hit it again", () => {
    const state = createSimState();
    startMatch(state);
    state.startTicks = 0;
    state.phase = "rally";
    Object.assign(state.ball, { x: 300, y: 500, vx: 0, vy: -500, spin: 0 });
    state.ball.ghostSide = "left";
    state.ball.ghostTicks = 20;
    state.ball.ghostDirX = 0;
    state.ball.ghostDirY = -1;
    state.ball.lastHitTick.left = -1000;
    // Striker comes from below, behind the ball's flight.
    const info = checkSweptStrike(
      state.strikers.left,
      300,
      600,
      300,
      540,
      300,
      500,
      300,
      495,
    );
    expect(info).not.toBeNull();
    if (!info) return;
    expect(info.ny).toBeLessThan(0);
    // Contact normal points along the flight, so the hit is allowed.
    expect(info.nx * 0 + info.ny * -1).toBeGreaterThan(0);
  });

  test("power push dashes in a straight line, launches at full speed and cools down", () => {
    const state = createSimState();
    startMatch(state);
    state.startTicks = 0;
    state.phase = "rally";
    Object.assign(state.ball, { x: 400, y: 300, vx: 0, vy: 0, spin: 0 });
    state.strikers.left.x = 250;
    state.strikers.left.y = 330;
    state.controls.left.targetX = 250;
    state.controls.left.targetY = 330;
    state.controls.left.history.length = 0;
    const events: SimEvent[] = [];
    // Press while the hand is still: dash straight at the ball even though
    // the cursor wanders off downward-left.
    const wander = (power: boolean) => (s: SimState, i: number) => ({
      ...idle(s),
      left: { kind: "pointer", x: 250 - i * 6, y: 330 + i * 9, power } as const,
    });
    stepPhysics(state, wander(true)(state, 0), (e) => events.push(e));
    const dash = events.find((e) => e.kind === "dash");
    expect(dash?.kind).toBe("dash");
    if (dash?.kind !== "dash") return;
    expect(dash.dx).toBeGreaterThan(0.9);
    expect(state.strikers.left.powerCooldown).toBeGreaterThan(0);

    run(state, POWER_DASH_TICKS, wander(true), events);
    const hit = events.find((e) => e.kind === "hit");
    expect(hit?.kind === "hit" && hit.power).toBe(true);
    // Full speed at launch (gravity and drag have had a few ticks since).
    expect(Math.hypot(state.ball.vx, state.ball.vy)).toBeGreaterThan(
      POWER_BALL_SPEED * 0.95,
    );
    expect(state.ball.vx).toBeGreaterThan(1200);

    // Holding the button does not fire again, and a new press during the
    // cooldown is ignored.
    run(state, 10, wander(true), events);
    run(state, 2, wander(false), events);
    run(state, 2, wander(true), events);
    expect(events.filter((e) => e.kind === "dash")).toHaveLength(1);
    // After the cooldown a fresh press dashes again.
    run(state, POWER_COOLDOWN_TICKS, wander(false), events);
    state.phase = "rally";
    state.startTicks = 0;
    run(state, 1, wander(true), events);
    expect(
      events.filter((e) => e.kind === "dash").length,
    ).toBeGreaterThanOrEqual(2);
  });

  test("a power dash stops at the net instead of crossing it", () => {
    const state = createSimState();
    startMatch(state);
    state.startTicks = 0;
    state.phase = "rally";
    Object.assign(state.ball, { x: 1000, y: 200, vx: 0, vy: 0 });
    state.strikers.left.x = LEFT_MAX_X - 40;
    state.strikers.left.y = 450;
    state.controls.left.history.length = 0;
    const input = (s: SimState) => ({
      ...idle(s),
      left: {
        kind: "pointer",
        x: s.controls.left.targetX,
        y: s.controls.left.targetY,
        power: true,
      } as const,
    });
    run(state, POWER_DASH_TICKS + 2, input);
    expect(state.strikers.left.x).toBeLessThanOrEqual(LEFT_MAX_X);
    expect(state.strikers.left.dashTicks).toBe(0);
  });

  test("bots use the power push, and only when the smash clears the net", () => {
    const state = createSimState({ winScore: 0 });
    startMatch(state);
    state.startTicks = 0;
    const ai = { kind: "ai", config: DIFFICULTIES.hard } as const;
    const events: SimEvent[] = [];
    run(state, 60 * 180, () => ({ left: ai, right: ai }), events);
    const dashes = events.filter((e) => e.kind === "dash");
    expect(dashes.length).toBeGreaterThan(2);
    // Every bot dash heads toward the other side of the net.
    for (const d of dashes) {
      if (d.kind !== "dash") continue;
      expect(d.side === "left" ? d.dx : -d.dx).toBeGreaterThan(0.3);
    }
    expect(state.strikers.left.x).toBeLessThanOrEqual(LEFT_MAX_X);
    expect(state.strikers.right.x).toBeGreaterThanOrEqual(RIGHT_MIN_X);
  });

  test("bot serves from the back line still clear the net", () => {
    for (const server of ["left", "right"] as const) {
      for (let attempt = 0; attempt < 12; attempt++) {
        const state = createSimState();
        startMatch(state, server);
        // Through the whole countdown, as in a real match.
        const ai = { kind: "ai", config: DIFFICULTIES.normal } as const;
        let crossed = false;
        for (let i = 0; i < 600 && state.phase !== "scored"; i++) {
          stepPhysics(state, { left: ai, right: ai });
          if (state.phase === "rally") {
            const onOther =
              server === "left" ? state.ball.x > NET_X : state.ball.x < NET_X;
            if (onOther) crossed = true;
          }
          if (crossed) break;
        }
        expect(crossed).toBe(true);
      }
    }
  });

  test("every serve waits for a countdown: the ball can't be hit and the clock stops", () => {
    const state = createSimState();
    startMatch(state);
    expect(state.startTicks).toBe(START_COUNTDOWN_TICKS);
    // Swing through the serve ball the whole countdown: nothing happens.
    const swing = (s: SimState, i: number) => ({
      ...idle(s),
      left: { kind: "pointer", x: 90 + (i % 30) * 8, y: 400 } as const,
    });
    const events = run(state, START_COUNTDOWN_TICKS - 1, swing);
    expect(events.filter((e) => e.kind === "hit")).toHaveLength(0);
    expect(state.phase).toBe("serve");
    expect(state.possessionTicks).toBe(0);
    run(state, 1, swing);
    expect(state.startTicks).toBe(0);
    // A later serve after a point gets the shorter countdown.
    resetForServe(state, "right");
    expect(state.startTicks).toBe(SERVE_COUNTDOWN_TICKS);
  });

  test("a match ends at the win score (win by two) and then stops stepping", () => {
    const state = createSimState({ winScore: 3 });
    startMatch(state);
    state.startTicks = 0;
    state.scores.left = 2;
    state.scores.right = 0;
    state.phase = "rally";
    Object.assign(state.ball, { x: 900, y: 500, vx: 0, vy: 400 });
    const events = run(state, 120);
    expect(String(state.phase)).toBe("over");
    expect(state.winner).toBe("left");
    expect(events).toContainEqual({ kind: "matchOver", winner: "left" });
    const tick = state.tick;
    run(state, 10);
    expect(state.tick).toBe(tick);
  });

  test("pushing or power-smashing the ball into the net never clips it through to the other side", () => {
    for (const side of ["left", "right"] as const) {
      for (const power of [false, true]) {
        const state = createSimState();
        startMatch(state, side);
        state.startTicks = 0;
        state.phase = "rally";
        const dir = side === "left" ? 1 : -1;
        // Place the ball right beside the net below the tape and shove straight into it.
        Object.assign(state.ball, {
          x: NET_X - dir * 35,
          y: 500,
          vx: dir * 200,
          vy: 0,
        });
        const striker = state.strikers[side];
        striker.x = NET_X - dir * 92;
        striker.y = 500;

        for (let t = 0; t < 25 && state.phase === "rally"; t++) {
          stepPhysics(state, {
            left:
              side === "left"
                ? { kind: "pointer", x: NET_X + 200, y: 500, power }
                : { kind: "pointer", x: 100, y: 500 },
            right:
              side === "right"
                ? { kind: "pointer", x: NET_X - 200, y: 500, power }
                : { kind: "pointer", x: 1180, y: 500 },
          });
          // While below the net tape, the ball must stay on the pushing side.
          if (state.ball.y > 412) {
            if (side === "left") expect(state.ball.x).toBeLessThan(NET_X);
            else expect(state.ball.x).toBeGreaterThan(NET_X);
          }
        }
      }
    }
  });
});
