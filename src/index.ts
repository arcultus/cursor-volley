import { WORLD_H, WORLD_W } from "./constants.ts";
import type { DifficultyKey } from "./constants.ts";
import {
  createInitialState,
  startDemoRally,
  startNewMatch,
  stepAmbientEffects,
  stepPhysics,
} from "./physics.ts";
import { renderGame } from "./renderer.ts";
import type { Viewport } from "./renderer.ts";
import { createSoundEngine } from "./sound.ts";
import type {
  GameMode,
  GameState,
  Side,
  SimulationCallbacks,
} from "./types.ts";

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  // UNSAFE-CAST(dom): element IDs are defined statically in index.html.
  return el as unknown as T;
}

function isDifficultyKey(value: string | undefined): value is DifficultyKey {
  return value === "easy" || value === "normal" || value === "hard";
}

function main(): void {
  const canvas = requireElement<HTMLCanvasElement>("gameCanvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");
  const context = ctx;

  const scoreboardEl = requireElement<HTMLElement>("scoreboard");
  const playerScoreEl = requireElement<HTMLElement>("playerScore");
  const botScoreEl = requireElement<HTMLElement>("botScore");
  const rallyBadgeEl = requireElement<HTMLElement>("rallyBadge");
  const serveHintEl = requireElement<HTMLElement>("serveHint");

  const titleOverlay = requireElement<HTMLElement>("titleOverlay");
  const pauseOverlay = requireElement<HTMLElement>("pauseOverlay");
  const winOverlay = requireElement<HTMLElement>("winOverlay");
  const winEyebrow = requireElement<HTMLElement>("winEyebrow");
  const winTitle = requireElement<HTMLElement>("winTitle");
  const finalPlayerEl = requireElement<HTMLElement>("finalPlayer");
  const finalBotEl = requireElement<HTMLElement>("finalBot");

  const playBtn = requireElement<HTMLButtonElement>("playBtn");
  const resumeBtn = requireElement<HTMLButtonElement>("resumeBtn");
  const rematchBtn = requireElement<HTMLButtonElement>("rematchBtn");
  const muteBtn = requireElement<HTMLButtonElement>("muteBtn");
  const pauseBtn = requireElement<HTMLButtonElement>("pauseBtn");
  const resetBtn = requireElement<HTMLButtonElement>("resetBtn");
  const soundOnIcon = requireElement<HTMLElement>("soundOnIcon");
  const soundOffIcon = requireElement<HTMLElement>("soundOffIcon");
  const diffBtns = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".diff-btn"),
  );

  const sound = createSoundEngine((muted) => {
    soundOnIcon.style.display = muted ? "none" : "block";
    soundOffIcon.style.display = muted ? "block" : "none";
  });

  const state: GameState = createInitialState();

  const view: Viewport = {
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
    scale: 1,
    offsetX: 0,
    offsetY: 0,
  };

  function resize(): void {
    view.width = window.innerWidth;
    view.height = window.innerHeight;
    view.dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(view.width * view.dpr);
    canvas.height = Math.round(view.height * view.dpr);

    const scaleX = view.width / WORLD_W;
    const scaleY = view.height / WORLD_H;
    view.scale = Math.min(scaleX, scaleY);
    view.offsetX = (view.width - WORLD_W * view.scale) * 0.5;
    view.offsetY = (view.height - WORLD_H * view.scale) * 0.5;
  }

  function clientToWorld(cx: number, cy: number): { x: number; y: number } {
    return {
      x: (cx - view.offsetX) / view.scale,
      y: (cy - view.offsetY) / view.scale,
    };
  }

  function updateScoreUI(bumpedSide: Side | null = null): void {
    playerScoreEl.textContent = String(state.scores.player);
    botScoreEl.textContent = String(state.scores.bot);
    const el =
      bumpedSide === "player"
        ? playerScoreEl
        : bumpedSide === "bot"
          ? botScoreEl
          : null;
    if (el) {
      el.classList.remove("bump");
      void el.offsetWidth;
      el.classList.add("bump");
      window.setTimeout(() => el.classList.remove("bump"), 220);
    }
  }

  function updateRallyUI(): void {
    if (
      state.mode === "playing" &&
      state.phase === "rally" &&
      state.rallyCrossings >= 3
    ) {
      rallyBadgeEl.textContent = `Rally ${state.rallyCrossings}`;
      rallyBadgeEl.classList.add("visible");
    } else {
      rallyBadgeEl.classList.remove("visible");
    }
  }

  function updateServeHint(): void {
    const show =
      state.mode === "playing" &&
      state.phase === "serve" &&
      state.server === "player";
    serveHintEl.classList.toggle("visible", show);
  }

  function setMode(newMode: GameMode): void {
    state.mode = newMode;
    canvas.classList.toggle("playing", newMode === "playing");
    titleOverlay.classList.toggle("hidden", newMode !== "title");
    pauseOverlay.classList.toggle("hidden", newMode !== "paused");
    winOverlay.classList.toggle("hidden", newMode !== "gameover");
    scoreboardEl.classList.toggle("hidden", newMode === "title");
    pauseBtn.style.display =
      newMode === "playing" || newMode === "paused" ? "inline-flex" : "none";
    resetBtn.style.display = newMode === "title" ? "none" : "inline-flex";
    updateRallyUI();
    updateServeHint();
  }

  const callbacks: SimulationCallbacks = {
    onScore: (scorer) => {
      updateScoreUI(scorer);
      if (state.mode === "playing") {
        sound.point(scorer === "player");
      }
    },
    onRallyChange: () => updateRallyUI(),
    onServeChange: () => updateServeHint(),
    onMatchOver: (winner) => {
      const won = winner === "player";
      winEyebrow.textContent = won ? "Victory" : "Defeat";
      winTitle.textContent = won ? "You Win!" : "Bot Wins";
      finalPlayerEl.textContent = String(state.scores.player);
      finalBotEl.textContent = String(state.scores.bot);
      sound.matchOver(won);
      setMode("gameover");
    },
    onHitSound: (intensity, isPlayer) => sound.hit(intensity, isPlayer),
    onNetSound: (intensity) => sound.net(intensity),
    onWallSound: (intensity) => sound.wall(intensity),
    onFloorSound: (intensity) => sound.floorBounce(intensity),
  };

  function beginMatch(): void {
    sound.ensure();
    startNewMatch(state, callbacks);
    updateScoreUI();
    setMode("playing");
  }

  function recordPointer(clientX: number, clientY: number): void {
    const pt = clientToWorld(clientX, clientY);
    state.pointer.inside = true;
    state.pointer.rawX = pt.x;
    state.pointer.rawY = pt.y;
    state.pointer.samples.push({ x: pt.x, y: pt.y, t: state.worldTime });
    if (state.pointer.samples.length > 16) state.pointer.samples.shift();
  }

  window.addEventListener(
    "pointermove",
    (e) => recordPointer(e.clientX, e.clientY),
    {
      passive: true,
    },
  );
  window.addEventListener(
    "pointerdown",
    (e) => {
      sound.ensure();
      recordPointer(e.clientX, e.clientY);
    },
    { passive: true },
  );
  window.addEventListener("resize", resize);

  playBtn.addEventListener("click", beginMatch);
  rematchBtn.addEventListener("click", beginMatch);
  resumeBtn.addEventListener("click", () => setMode("playing"));
  muteBtn.addEventListener("click", () => {
    sound.toggleMute();
  });
  pauseBtn.addEventListener("click", () => {
    if (state.mode === "playing") setMode("paused");
    else if (state.mode === "paused") setMode("playing");
  });
  resetBtn.addEventListener("click", () => {
    if (state.mode === "title") return;
    beginMatch();
  });

  for (const btn of diffBtns) {
    btn.addEventListener("click", () => {
      const diff = btn.dataset["diff"];
      if (!isDifficultyKey(diff)) return;
      state.difficultyKey = diff;
      for (const other of diffBtns) {
        other.classList.toggle("active", other === btn);
      }
    });
  }

  window.addEventListener("keydown", (e) => {
    if (e.code === "KeyM") {
      sound.toggleMute();
    } else if (e.code === "KeyR" && state.mode !== "title") {
      beginMatch();
    } else if (e.code === "KeyP" || e.code === "Escape") {
      if (state.mode === "playing") setMode("paused");
      else if (state.mode === "paused") setMode("playing");
    } else if (e.code === "Space" || e.code === "Enter") {
      if (state.mode === "title" || state.mode === "gameover") {
        e.preventDefault();
        beginMatch();
      } else if (state.mode === "paused") {
        e.preventDefault();
        setMode("playing");
      }
    }
  });

  let lastFrame = performance.now();
  function loop(now: number): void {
    const dt = Math.min((now - lastFrame) / 1000, 0.05);
    lastFrame = now;

    if (state.mode !== "paused") {
      state.worldTime += dt;
      if (state.mode === "title" || state.mode === "playing") {
        stepPhysics(state, dt, callbacks);
      } else {
        stepAmbientEffects(state, dt);
      }
    }

    renderGame(context, state, view);
    requestAnimationFrame(loop);
  }

  resize();
  startDemoRally(state);
  setMode("title");
  requestAnimationFrame(loop);
}

main();
