import {
  applyNetSnapshot,
  BALL_R,
  clamp,
  createInitialState,
  FLOOR_Y,
  sanitizePlayerName,
  sanitizeRoomCode,
  seatToSide,
  startDemoRally,
  startNewMatch,
  stepAmbientEffects,
  stepPhysics,
  WALL_LEFT,
  WALL_RIGHT,
  WORLD_H,
  WORLD_W,
} from "@cursor-volley/game";
import type {
  DifficultyKey,
  GameEvent,
  GameMode,
  GameState,
  Phase,
  PlayerInfo,
  RoomPhase,
  Seat,
  ServerMessage,
  Side,
  SimulationCallbacks,
} from "@cursor-volley/game";
import { renderGame } from "./renderer.ts";
import type { Viewport } from "./renderer.ts";
import { createSoundEngine } from "./sound.ts";
import { buildServerEndpoints, connectWebSocket } from "./transport.ts";
import type { GameTransport } from "./transport.ts";

export interface HudSnapshot {
  mode: GameMode;
  phase: Phase;
  server: Side;
  difficulty: DifficultyKey;
  playerScore: number;
  botScore: number;
  rallyCrossings: number;
  muted: boolean;
  winner: Side | null;
  lastScorer: Side | null;
  scoreTick: number;
  online: boolean;
  connecting: boolean;
  roomCode: string | null;
  roomPhase: RoomPhase | null;
  seat: Seat | null;
  pingMs: number | null;
  players: readonly PlayerInfo[];
  rematchVotes: readonly Seat[];
  errorMessage: string | null;
}

export interface GameController {
  startMatch(): void;
  togglePause(): void;
  resume(): void;
  reset(): void;
  toggleMute(): void;
  setDifficulty(difficulty: DifficultyKey): void;
  createOnlineRoom(playerName: string): Promise<void>;
  joinOnlineRoom(roomCode: string, playerName: string): Promise<void>;
  requestRematch(): void;
  leaveRoom(): void;
  clearError(): void;
  destroy(): void;
}

export interface GameControllerOptions {
  initialDifficulty: DifficultyKey;
  serverUrl: string;
  onHudChange: (snapshot: HudSnapshot) => void;
}

function spawnRemoteHitEffects(
  state: GameState,
  x: number,
  y: number,
  seat: Seat,
  intensity: number,
): void {
  const color = seat === "left" ? "#1d7078" : "#e05a47";
  state.hitRings.push({
    x,
    y,
    r: 16,
    maxR: 48 + intensity * 52,
    color,
    alpha: 0.9,
  });
  const count = Math.floor(5 + intensity * 9);
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const spd = 120 + Math.random() * (240 + intensity * 260);
    const life = 0.25 + Math.random() * 0.25;
    state.particles.push({
      x,
      y,
      vx: Math.cos(a) * spd,
      vy: Math.sin(a) * spd,
      size: 2.2 + Math.random() * 3,
      color: intensity > 0.65 ? "#f4b942" : color,
      life,
      maxLife: life,
      gravityScale: 0.35,
    });
  }
  if (intensity > 0.62) {
    state.shakeMag = Math.max(state.shakeMag, 3.5 + intensity * 5.5);
    state.shakeTime = Math.max(state.shakeTime, 0.13);
  }
}

export function mountGame(
  canvas: HTMLCanvasElement,
  options: GameControllerOptions,
): GameController {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");
  const context = ctx;

  const state: GameState = createInitialState();
  state.difficultyKey = options.initialDifficulty;

  let winner: Side | null = null;
  let lastScorer: Side | null = null;
  let scoreTick = 0;
  let rafId = 0;
  let destroyed = false;

  // Multiplayer session state (kept outside Solid signals for zero per-frame overhead).
  let transport: GameTransport | null = null;
  let online = false;
  let connecting = false;
  let roomCode: string | null = null;
  let roomPhase: RoomPhase | null = null;
  let seat: Seat | null = null;
  let pingMs: number | null = null;
  let players: readonly PlayerInfo[] = [];
  let rematchVotes: readonly Seat[] = [];
  let errorMessage: string | null = null;
  let inputSeq = 0;
  let lastInputSentMs = 0;
  let pingTimer: number | null = null;
  let intentionalLeave = false;

  const sound = createSoundEngine(() => {
    emitHud();
  });

  function emitHud(): void {
    options.onHudChange({
      mode: state.mode,
      phase: state.phase,
      server: state.server,
      difficulty: state.difficultyKey,
      playerScore: state.scores.player,
      botScore: state.scores.bot,
      rallyCrossings: state.rallyCrossings,
      muted: sound.isMuted(),
      winner,
      lastScorer,
      scoreTick,
      online,
      connecting,
      roomCode,
      roomPhase,
      seat,
      pingMs,
      players,
      rematchVotes,
      errorMessage,
    });
  }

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

  function setMode(newMode: GameMode): void {
    state.mode = newMode;
    emitHud();
  }

  function handleRemoteEvent(event: GameEvent): void {
    if (event.kind === "hit") {
      sound.hit(event.intensity, event.seat === seat);
      spawnRemoteHitEffects(
        state,
        event.x,
        event.y,
        event.seat,
        event.intensity,
      );
      return;
    }
    if (event.kind === "net") {
      sound.net(event.intensity);
      return;
    }
    if (event.kind === "wall") {
      sound.wall(event.intensity);
      return;
    }
    if (event.kind === "floor") {
      sound.floorBounce(event.intensity);
      return;
    }
    if (event.kind === "score") {
      const scorerSide = seatToSide(event.scorer);
      lastScorer = scorerSide;
      scoreTick += 1;
      sound.point(event.scorer === seat);
      state.floatingTexts.push({
        x: clamp(event.x, WALL_LEFT + 60, WALL_RIGHT - 60),
        y: FLOOR_Y - 76,
        text: "+1",
        color: event.scorer === "left" ? "#1d7078" : "#e05a47",
        scale: 1.25,
        life: 0.95,
        maxLife: 0.95,
      });
      state.shakeMag = Math.max(state.shakeMag, 6);
      state.shakeTime = Math.max(state.shakeTime, 0.16);
      emitHud();
      return;
    }
    if (event.kind === "matchOver") {
      winner = seatToSide(event.winner);
      sound.matchOver(event.winner === seat);
      setMode("gameover");
    }
  }

  function handleServerMessage(msg: ServerMessage): void {
    if (msg.type === "welcome") {
      roomCode = msg.roomCode;
      seat = msg.seat;
      roomPhase = msg.phase;
      players = msg.players;
      connecting = false;
      online = true;
      errorMessage = null;
      state.mode = msg.phase === "playing" ? "playing" : "title";
      emitHud();
      return;
    }

    if (msg.type === "room") {
      roomPhase = msg.phase;
      players = msg.players;
      rematchVotes = msg.rematchVotes;
      if (msg.phase === "playing") {
        winner = null;
        state.mode = "playing";
      } else if (msg.phase === "waiting") {
        winner = null;
        state.mode = "title";
        startDemoRally(state);
      } else if (msg.phase === "gameover") {
        state.mode = "gameover";
      }
      emitHud();
      return;
    }

    if (msg.type === "snapshot") {
      applyNetSnapshot(state, msg.state);
      if (
        state.phase !== "serve" &&
        Math.hypot(state.ball.vx, state.ball.vy) > 220
      ) {
        state.ball.trail.push({
          x: state.ball.x,
          y: state.ball.y,
          r: BALL_R,
          life: 0.24,
        });
        if (state.ball.trail.length > 18) state.ball.trail.shift();
      }
      emitHud();
      return;
    }

    if (msg.type === "event") {
      handleRemoteEvent(msg.event);
      return;
    }

    if (msg.type === "pong") {
      pingMs = Math.max(0, Math.round(performance.now() - msg.t));
      emitHud();
      return;
    }

    if (msg.type === "error") {
      errorMessage = msg.message;
      emitHud();
    }
  }

  function cleanupTransport(): void {
    if (pingTimer !== null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
    if (transport) {
      const prev = transport;
      transport = null;
      prev.close();
    }
  }

  function leaveRoom(): void {
    intentionalLeave = true;
    cleanupTransport();
    online = false;
    connecting = false;
    roomCode = null;
    roomPhase = null;
    seat = null;
    pingMs = null;
    players = [];
    rematchVotes = [];
    winner = null;
    startDemoRally(state);
    setMode("title");
  }

  async function connectToRoom(code: string, rawName: string): Promise<void> {
    sound.ensure();
    errorMessage = null;
    const cleanCode = sanitizeRoomCode(code);
    if (!cleanCode) {
      errorMessage = "Enter a valid 4–12 character room code.";
      emitHud();
      return;
    }
    const cleanName = sanitizePlayerName(rawName, "Player");

    intentionalLeave = true;
    cleanupTransport();
    intentionalLeave = false;
    connecting = true;
    roomCode = cleanCode;
    emitHud();

    const endpoints = buildServerEndpoints(
      options.serverUrl,
      cleanCode,
      cleanName,
    );

    try {
      const connected = await connectWebSocket({
        wsUrl: endpoints.wsUrl,
        onMessage: handleServerMessage,
        onClose: () => {
          if (intentionalLeave || destroyed) return;
          errorMessage = "Disconnected from room.";
          leaveRoom();
        },
      });

      if (destroyed || intentionalLeave) {
        connected.close();
        return;
      }

      transport = connected;
      inputSeq = 0;

      connected.send({ type: "ping", t: performance.now() });
      pingTimer = window.setInterval(() => {
        transport?.send({ type: "ping", t: performance.now() });
      }, 2000);
    } catch {
      connecting = false;
      roomCode = null;
      errorMessage = "Unable to connect to multiplayer server.";
      emitHud();
    }
  }

  async function createOnlineRoom(playerName: string): Promise<void> {
    sound.ensure();
    errorMessage = null;
    connecting = true;
    emitHud();

    const endpoints = buildServerEndpoints(
      options.serverUrl,
      "TEMP",
      playerName,
    );
    try {
      const res = await fetch(`${endpoints.httpBase}/api/rooms`, {
        method: "POST",
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as { code?: unknown };
      if (typeof data.code !== "string") {
        throw new Error("Invalid room response");
      }
      await connectToRoom(data.code, playerName);
    } catch {
      connecting = false;
      errorMessage = "Could not create room on server.";
      emitHud();
    }
  }

  async function joinOnlineRoom(
    code: string,
    playerName: string,
  ): Promise<void> {
    await connectToRoom(code, playerName);
  }

  function requestRematch(): void {
    if (!online || !transport) return;
    transport.send({ type: "rematch" });
  }

  function clearError(): void {
    errorMessage = null;
    emitHud();
  }

  const callbacks: SimulationCallbacks = {
    onScore: (scorer) => {
      lastScorer = scorer;
      scoreTick += 1;
      if (state.mode === "playing") {
        sound.point(scorer === "player");
      }
      emitHud();
    },
    onRallyChange: () => emitHud(),
    onServeChange: () => emitHud(),
    onMatchOver: (matchWinner) => {
      winner = matchWinner;
      sound.matchOver(matchWinner === "player");
      setMode("gameover");
    },
    onHitSound: (intensity, isPlayer) => sound.hit(intensity, isPlayer),
    onNetSound: (intensity) => sound.net(intensity),
    onWallSound: (intensity) => sound.wall(intensity),
    onFloorSound: (intensity) => sound.floorBounce(intensity),
  };

  function startMatch(): void {
    if (online) {
      requestRematch();
      return;
    }
    sound.ensure();
    winner = null;
    lastScorer = null;
    startNewMatch(state, callbacks);
    setMode("playing");
  }

  function togglePause(): void {
    if (online) return;
    if (state.mode === "playing") setMode("paused");
    else if (state.mode === "paused") setMode("playing");
  }

  function resume(): void {
    if (!online && state.mode === "paused") setMode("playing");
  }

  function reset(): void {
    if (online) {
      leaveRoom();
      return;
    }
    if (state.mode === "title") return;
    startMatch();
  }

  function toggleMute(): void {
    sound.toggleMute();
  }

  function setDifficulty(difficulty: DifficultyKey): void {
    state.difficultyKey = difficulty;
    emitHud();
  }

  function recordPointer(clientX: number, clientY: number): void {
    const pt = clientToWorld(clientX, clientY);
    state.pointer.inside = true;
    state.pointer.rawX = pt.x;
    state.pointer.rawY = pt.y;
    state.pointer.samples.push({ x: pt.x, y: pt.y, t: state.worldTime });
    if (state.pointer.samples.length > 16) state.pointer.samples.shift();

    if (online && transport && roomPhase === "playing") {
      const nowMs = performance.now();
      if (nowMs - lastInputSentMs >= 14) {
        lastInputSentMs = nowMs;
        inputSeq += 1;
        transport.send({ type: "input", seq: inputSeq, x: pt.x, y: pt.y });
      }
    }
  }

  const onPointerMove = (e: PointerEvent): void => {
    recordPointer(e.clientX, e.clientY);
  };
  const onPointerDown = (e: PointerEvent): void => {
    sound.ensure();
    recordPointer(e.clientX, e.clientY);
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA")
    ) {
      return;
    }
    if (e.code === "KeyM") {
      sound.toggleMute();
    } else if (e.code === "KeyR" && !online && state.mode !== "title") {
      startMatch();
    } else if (e.code === "KeyP" || e.code === "Escape") {
      togglePause();
    } else if (e.code === "Space" || e.code === "Enter") {
      if (!online && (state.mode === "title" || state.mode === "gameover")) {
        e.preventDefault();
        startMatch();
      } else if (online && state.mode === "gameover") {
        e.preventDefault();
        requestRematch();
      } else if (!online && state.mode === "paused") {
        e.preventDefault();
        resume();
      }
    }
  };

  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerdown", onPointerDown, { passive: true });
  window.addEventListener("resize", resize);
  window.addEventListener("keydown", onKeyDown);

  let lastFrame = performance.now();
  function loop(now: number): void {
    if (destroyed) return;
    const dt = Math.min((now - lastFrame) / 1000, 0.05);
    lastFrame = now;

    if (online) {
      stepAmbientEffects(state, dt);
      for (let i = state.ball.trail.length - 1; i >= 0; i--) {
        const pt = state.ball.trail[i];
        if (!pt) continue;
        pt.life -= dt;
        if (pt.life <= 0) state.ball.trail.splice(i, 1);
      }
      for (let i = state.floatingTexts.length - 1; i >= 0; i--) {
        const f = state.floatingTexts[i];
        if (!f) continue;
        f.life -= dt;
        f.y -= 42 * dt;
        if (f.life <= 0) state.floatingTexts.splice(i, 1);
      }
      if (state.shakeTime > 0) {
        state.shakeTime -= dt;
        if (state.shakeTime <= 0) state.shakeMag = 0;
      }
    } else if (state.mode !== "paused") {
      state.worldTime += dt;
      if (state.mode === "title" || state.mode === "playing") {
        stepPhysics(state, dt, callbacks);
      } else {
        stepAmbientEffects(state, dt);
      }
    }

    renderGame(context, state, view);
    rafId = requestAnimationFrame(loop);
  }

  resize();
  startDemoRally(state);
  setMode("title");
  rafId = requestAnimationFrame(loop);

  return {
    startMatch,
    togglePause,
    resume,
    reset,
    toggleMute,
    setDifficulty,
    createOnlineRoom,
    joinOnlineRoom,
    requestRematch,
    leaveRoom,
    clearError,
    destroy: () => {
      destroyed = true;
      intentionalLeave = true;
      cleanupTransport();
      cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", onKeyDown);
    },
  };
}
