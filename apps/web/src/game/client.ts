import {
  capturePose,
  createPracticeState,
  createSimState,
  DEMO_PLAYER_CONFIG,
  DIFFICULTIES,
  emptyPose,
  FIXED_DT,
  MatchStatsTracker,
  possessionSecondsLeft,
  startMatch,
  stepPhysics,
  stepPracticePhysics,
  WIN_SCORE,
} from "@cursor-volley/game/sim";
import type {
  PlayerInfo,
  PredictionClient,
  RoomPhase,
  ServerMessage,
} from "@cursor-volley/game/net";
import type {
  DifficultyKey,
  MatchHistoryEntry,
  Phase,
  PlayerStats,
  Pose,
  Side,
  SimEvent,
  SimState,
  StepInput,
} from "@cursor-volley/game/sim";
import {
  Countdown,
  LAMP_GAP,
  LIGHT_X,
  LIGHT_Y,
  NUMERAL_Y,
} from "./countdown.ts";
import { Effects } from "./effects.ts";
import type * as OnlineDepsModule from "./onlineDeps.ts";
import { Referee } from "./referee.ts";
import { fitViewport, Renderer } from "./renderer.ts";
import type { Viewport } from "./renderer.ts";
import type { SoundEngine } from "./sound.ts";
import type { GameTransport } from "./transport.ts";

type OnlineDeps = typeof OnlineDepsModule;

/** What the UI is showing on top of the canvas. */
export type Screen = "title" | "waiting" | "playing" | "paused" | "over";

export interface PointInfo {
  readonly scorer: Side;
  readonly reason: "floor" | "stall";
  /** Increments per point so the UI can react to repeats. */
  readonly seq: number;
}

export interface HudSnapshot {
  readonly screen: Screen;
  readonly online: boolean;
  readonly connecting: boolean;
  readonly isPublicRoom: boolean;
  readonly difficulty: DifficultyKey;
  readonly muted: boolean;
  readonly scores: Readonly<Record<Side, number>>;
  readonly winner: Side | null;
  readonly phase: Phase;
  readonly server: Side;
  /** The side the human at this keyboard plays. */
  readonly local: Side;
  readonly roomCode: string | null;
  readonly roomPhase: RoomPhase | null;
  readonly players: readonly PlayerInfo[];
  readonly rematchVotes: readonly Side[];
  readonly pingMs: number | null;
  readonly error: string | null;
  readonly lastPoint: PointInfo | null;
}

export interface GameController {
  startSolo(): void;
  pause(): void;
  resume(): void;
  restart(): void;
  quitToTitle(): void;
  toggleMute(): void;
  setDifficulty(difficulty: DifficultyKey): void;
  quickMatch(playerName: string): Promise<void>;
  createOnlineRoom(playerName: string): Promise<void>;
  joinOnlineRoom(roomCode: string, playerName: string): Promise<void>;
  requestRematch(): void;
  leaveRoom(): void;
  clearError(): void;
  destroy(): void;
}

export interface GameControllerOptions {
  readonly initialDifficulty: DifficultyKey;
  readonly serverUrl: string;
  readonly onHudChange: (snapshot: HudSnapshot) => void;
  readonly onStatsUpdated?: () => void;
  readonly onSoloMatchComplete?: (
    delta: PlayerStats,
    entry: MatchHistoryEntry,
  ) => void;
}

type Mode = "title" | "solo" | "online";

const MUTE_KEY = "cursor-volley:muted";
const MAX_STEPS_PER_FRAME = 8;

function readStoredMute(): boolean {
  try {
    return window.localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

function storeMute(muted: boolean): void {
  try {
    window.localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
  } catch {
    // Storage can be disabled; muting still works for this visit.
  }
}

function lerpPose(a: Pose, b: Pose, t: number, out: Pose): Pose {
  out.ballX = a.ballX + (b.ballX - a.ballX) * t;
  out.ballY = a.ballY + (b.ballY - a.ballY) * t;
  out.ballAngle = a.ballAngle + (b.ballAngle - a.ballAngle) * t;
  out.leftX = a.leftX + (b.leftX - a.leftX) * t;
  out.leftY = a.leftY + (b.leftY - a.leftY) * t;
  out.rightX = a.rightX + (b.rightX - a.rightX) * t;
  out.rightY = a.rightY + (b.rightY - a.rightY) * t;
  return out;
}

function createDemo(): SimState {
  const demo = createSimState({ winScore: 0 });
  startMatch(demo, "left");
  demo.startTicks = 0;
  return demo;
}

export function mountGame(
  canvas: HTMLCanvasElement,
  options: GameControllerOptions,
): GameController {
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas 2D context unavailable");

  const renderer = new Renderer(ctx);
  const effects = new Effects();
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  effects.reducedMotion = reducedMotion.matches;

  let mode: Mode = "title";
  let screen: Screen = "title";
  let difficulty: DifficultyKey = options.initialDifficulty;
  let destroyed = false;
  let rafId = 0;

  let demo = createDemo();
  let solo: SimState | null = null;
  let practice: SimState | null = null;
  const soloStats = new MatchStatsTracker();

  // Online session (kept outside Solid; the UI only sees HUD snapshots).
  let transport: GameTransport | null = null;
  let prediction: PredictionClient | null = null;
  let connecting = false;
  let isPublicRoom = false;
  let roomCode: string | null = null;
  let roomPhase: RoomPhase | null = null;
  let seat: Side = "left";
  let players: readonly PlayerInfo[] = [];
  let rematchVotes: readonly Side[] = [];
  let pingMs: number | null = null;
  let pingTimer: number | null = null;
  let connectAttempt = 0;

  let error: string | null = null;
  let winner: Side | null = null;
  let lastPoint: PointInfo | null = null;
  let pointSeq = 0;

  // Lazy-loaded online netcode + Web Audio synthesizer so the cold title load
  // skips protocol/prediction/WebSocket and Web Audio synthesis code until needed.
  let onlineDepsPromise: Promise<OnlineDeps> | null = null;
  let onlineDeps: OnlineDeps | null = null;
  function loadOnlineDeps(): Promise<OnlineDeps> {
    if (onlineDeps) return Promise.resolve(onlineDeps);
    if (!onlineDepsPromise) {
      onlineDepsPromise = import("./onlineDeps.ts").then((mod) => {
        onlineDeps = mod;
        return mod;
      });
    }
    return onlineDepsPromise;
  }

  let mutedState = readStoredMute();
  let soundEngine: SoundEngine | null = null;
  let soundLoading: Promise<void> | null = null;
  function loadSound(): void {
    if (soundEngine || soundLoading || destroyed) return;
    soundLoading = import("./sound.ts")
      .then((mod) => {
        if (destroyed) return;
        soundEngine = mod.createSoundEngine((m) => {
          mutedState = m;
          storeMute(m);
          emitHud();
        }, mutedState);
        soundEngine.ensure();
      })
      .catch(() => {
        // Audio is optional; keep silent if dynamic import fails.
      });
  }
  const sound: SoundEngine = {
    ensure() {
      if (soundEngine) return soundEngine.ensure();
      loadSound();
      return null;
    },
    toggleMute() {
      if (soundEngine) return soundEngine.toggleMute();
      mutedState = !mutedState;
      storeMute(mutedState);
      emitHud();
      return mutedState;
    },
    setMuted(muted) {
      if (soundEngine) {
        soundEngine.setMuted(muted);
      } else {
        mutedState = muted;
        storeMute(muted);
        emitHud();
      }
    },
    isMuted: () => (soundEngine ? soundEngine.isMuted() : mutedState),
    hit(i, m) {
      soundEngine?.hit(i, m);
    },
    powerHit(m) {
      soundEngine?.powerHit(m);
    },
    dash(m) {
      soundEngine?.dash(m);
    },
    net(i) {
      soundEngine?.net(i);
    },
    wall(i) {
      soundEngine?.wall(i);
    },
    floorBounce(i) {
      soundEngine?.floorBounce(i);
    },
    point(m) {
      soundEngine?.point(m);
    },
    matchOver(w) {
      soundEngine?.matchOver(w);
    },
    whistle(k) {
      soundEngine?.whistle(k);
    },
    countBeat(n) {
      soundEngine?.countBeat(n);
    },
    countGo() {
      soundEngine?.countGo();
    },
    clockTick(s) {
      soundEngine?.clockTick(s);
    },
  };

  /** Sounds and whistles only for real matches, never the title demo. */
  const live = (): boolean =>
    mode === "solo" ||
    (mode === "online" &&
      (roomPhase === "playing" || roomPhase === "gameover"));

  const referee = new Referee((kind) => {
    if (live()) sound.whistle(kind);
  });

  // The serve countdown: beats and GO sound and shine only in real matches,
  // but the referee waves every serve in, the title demo's too.
  const countdown = new Countdown(
    (n) => {
      if (!live()) return;
      sound.countBeat(n);
      const lamp = countdown.lamps() - 1;
      effects.countBeat(LIGHT_X + (lamp - 1) * LAMP_GAP, LIGHT_Y, NUMERAL_Y);
    },
    () => {
      referee.signalServe(activeSim().server);
      if (!live()) return;
      sound.countGo();
      effects.countGo(LIGHT_X, LIGHT_Y, NUMERAL_Y);
    },
  );

  const pointer = { x: 0, y: 0, inside: false };
  /** Power push: Shift, or the left mouse button held on the court. */
  const power = { key: false, button: false };
  const powerDown = (): boolean => power.key || power.button;
  /** Whole seconds left on the possession clock, for the last-3 ticks. */
  let lastClockSecond = -1;
  const prevPose = emptyPose();
  const curPose = emptyPose();
  const drawPose = emptyPose();
  let accumulator = 0;
  let lastFrame = performance.now();
  let clock = 0;
  let lastHudPhase: Phase | null = null;
  let lastHudServer: Side | null = null;

  let view: Viewport = fitViewport(window.innerWidth, window.innerHeight, 1);

  // ---------------------------------------------------------------------------
  // HUD

  function activeSim(): SimState {
    if (mode === "solo" && solo) return solo;
    if (mode === "online" && roomPhase === "waiting" && practice)
      return practice;
    if (mode === "online" && prediction?.current && roomPhase !== "waiting")
      return prediction.current;
    return demo;
  }

  function emitHud(): void {
    const sim = activeSim();
    lastHudPhase = sim.phase;
    lastHudServer = sim.server;
    options.onHudChange({
      screen,
      online: mode === "online",
      connecting,
      isPublicRoom,
      difficulty,
      muted: sound.isMuted(),
      scores: { left: sim.scores.left, right: sim.scores.right },
      winner,
      phase: sim.phase,
      server: sim.server,
      local: mode === "online" ? seat : "left",
      roomCode,
      roomPhase,
      players,
      rematchVotes,
      pingMs,
      error,
      lastPoint,
    });
  }

  function setScreen(next: Screen): void {
    screen = next;
    emitHud();
  }

  // ---------------------------------------------------------------------------
  // Events → sound, effects, referee, HUD

  function localSide(): Side | null {
    if (mode === "solo") return "left";
    if (mode === "online") return seat;
    return null;
  }

  function handleEvent(event: SimEvent): void {
    const me = localSide();
    const audible = live();
    effects.onEvent(event, me);
    switch (event.kind) {
      case "hit":
        if (!audible) return;
        if (event.power) sound.powerHit(event.side === me);
        else sound.hit(event.intensity, event.side === me);
        return;
      case "dash":
        if (audible) sound.dash(event.side === me);
        return;
      case "net":
        if (audible) sound.net(event.intensity);
        return;
      case "wall":
        if (audible) sound.wall(event.intensity);
        return;
      case "floor":
        if (audible) sound.floorBounce(event.intensity);
        return;
      case "score":
        referee.signalPoint(event.scorer, event.reason);
        if (!audible) return;
        sound.point(event.scorer === me);
        pointSeq += 1;
        lastPoint = {
          scorer: event.scorer,
          reason: event.reason,
          seq: pointSeq,
        };
        emitHud();
        return;
      case "serve":
        // The referee waves the serve in when the countdown says GO.
        if (audible) emitHud();
        return;
      case "matchOver":
        referee.signalMatchOver();
        if (!audible) return;
        winner = event.winner;
        sound.matchOver(event.winner === me);
        if (mode === "solo" && solo) {
          soloStats.onEvent(event, solo);
          const delta = soloStats.sideStats("left");
          const entry: MatchHistoryEntry = {
            playedAt: Date.now(),
            opponentName: `Bot (${difficulty})`,
            myScore: solo.scores.left,
            opponentScore: solo.scores.right,
            won: event.winner === "left",
            longestRally: soloStats.longestRally,
            durationSeconds: soloStats.durationSeconds,
            mode: "solo",
            difficulty,
          };
          options.onSoloMatchComplete?.(delta, entry);
          setScreen("over");
        } else {
          options.onStatsUpdated?.();
          emitHud();
        }
        return;
    }
  }

  /** Solo: forward events into the local stat tracker and presentation. */
  function handleSoloEvent(event: SimEvent): void {
    if (solo && event.kind !== "matchOver") soloStats.onEvent(event, solo);
    handleEvent(event);
  }

  /** Warmup sandbox: tactile sound and FX, no referee/score changes. */
  function handlePracticeEvent(event: SimEvent): void {
    effects.onEvent(event, seat);
    switch (event.kind) {
      case "hit":
        if (event.power) sound.powerHit(true);
        else sound.hit(event.intensity, true);
        return;
      case "dash":
        sound.dash(true);
        return;
      case "net":
        sound.net(event.intensity);
        return;
      case "wall":
        sound.wall(event.intensity);
        return;
      case "floor":
        sound.floorBounce(event.intensity);
        return;
      default:
        return;
    }
  }

  /** Online: only our own predicted contacts sound instantly. */
  function handlePredictedEvent(event: SimEvent): void {
    if ((event.kind === "hit" || event.kind === "dash") && event.side !== seat)
      return;
    if (
      event.kind === "hit" ||
      event.kind === "dash" ||
      event.kind === "net" ||
      event.kind === "wall" ||
      event.kind === "floor"
    ) {
      handleEvent(event);
    }
  }

  /** Online: the server is the authority on everything we did not predict. */
  function handleServerEvent(event: SimEvent): void {
    if ((event.kind === "hit" || event.kind === "dash") && event.side === seat)
      return;
    if (event.kind === "net" || event.kind === "wall" || event.kind === "floor")
      return;
    handleEvent(event);
  }

  // ---------------------------------------------------------------------------
  // Solo

  function soloInput(sim: SimState): StepInput {
    const px = pointer.inside ? pointer.x : sim.strikers.left.x;
    const py = pointer.inside ? pointer.y : sim.strikers.left.y;
    return {
      left: { kind: "pointer", x: px, y: py, power: powerDown() },
      right: { kind: "ai", config: DIFFICULTIES[difficulty] },
    };
  }

  function demoInput(): StepInput {
    return {
      left: { kind: "ai", config: DEMO_PLAYER_CONFIG },
      right: { kind: "ai", config: DIFFICULTIES.normal },
    };
  }

  function resetPresentation(): void {
    effects.clear();
    referee.reset();
    countdown.reset();
    accumulator = 0;
  }

  function startSolo(): void {
    sound.ensure();
    leaveOnline();
    mode = "solo";
    winner = null;
    lastPoint = null;
    error = null;
    resetPresentation();
    soloStats.reset();
    solo = createSimState({ winScore: WIN_SCORE });
    startMatch(solo, "left", handleSoloEvent);
    capturePose(solo, prevPose);
    setScreen("playing");
  }

  function pause(): void {
    if (mode === "solo" && screen === "playing") setScreen("paused");
  }

  function resume(): void {
    if (mode === "solo" && screen === "paused") {
      lastFrame = performance.now();
      setScreen("playing");
    }
  }

  function restart(): void {
    if (mode === "online") {
      requestRematch();
      return;
    }
    startSolo();
  }

  function quitToTitle(): void {
    leaveOnline();
    mode = "title";
    solo = null;
    winner = null;
    lastPoint = null;
    resetPresentation();
    demo = createDemo();
    setScreen("title");
  }

  // ---------------------------------------------------------------------------
  // Online

  function stopPing(): void {
    if (pingTimer !== null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
  }

  function leaveOnline(): void {
    connectAttempt += 1;
    stopPing();
    const prev = transport;
    transport = null;
    prev?.close();
    prediction = null;
    practice = null;
    connecting = false;
    isPublicRoom = false;
    roomCode = null;
    roomPhase = null;
    players = [];
    rematchVotes = [];
    pingMs = null;
  }

  function startWarmup(mySeat: Side): void {
    resetPresentation();
    practice = createPracticeState(mySeat);
    capturePose(practice, prevPose);
    capturePose(practice, curPose);
  }

  function failOnline(message: string): void {
    leaveOnline();
    error = message;
    if (mode === "online") {
      mode = "title";
      resetPresentation();
      demo = createDemo();
      screen = "title";
    }
    emitHud();
  }

  function handleServerMessage(msg: ServerMessage, arrivalMs: number): void {
    switch (msg.type) {
      case "welcome":
        roomCode = msg.roomCode;
        seat = msg.seat;
        roomPhase = msg.phase;
        players = msg.players;
        connecting = false;
        error = null;
        if (!onlineDeps) return;
        prediction = new onlineDeps.PredictionClient({ seat: msg.seat });
        if (msg.phase === "waiting") {
          startWarmup(msg.seat);
          setScreen("waiting");
        } else {
          practice = null;
          setScreen(msg.phase === "gameover" ? "over" : "playing");
        }
        return;
      case "room": {
        const prevPhase = roomPhase;
        roomPhase = msg.phase;
        players = msg.players;
        rematchVotes = msg.rematchVotes;
        if (msg.phase === "playing" && prevPhase !== "playing") {
          winner = null;
          lastPoint = null;
          practice = null;
          prediction?.reset();
          resetPresentation();
          screen = "playing";
        } else if (msg.phase === "waiting") {
          winner = null;
          screen = "waiting";
          if (prevPhase !== "waiting" || !practice) {
            prediction?.reset();
            startWarmup(seat);
          }
        } else if (msg.phase === "gameover") {
          screen = "over";
        }
        emitHud();
        return;
      }
      case "snapshot":
        if (!prediction) return;
        prediction.receive(msg, arrivalMs);
        if (msg.state.winner) winner = msg.state.winner;
        for (const event of msg.events) handleServerEvent(event);
        return;
      case "pong": {
        const rtt = Math.max(0, Math.round(performance.now() - msg.t));
        pingMs = pingMs === null ? rtt : Math.round(pingMs * 0.6 + rtt * 0.4);
        emitHud();
        return;
      }
      case "error":
        error = msg.message;
        emitHud();
        return;
    }
  }

  async function connectToRoom(
    deps: OnlineDeps,
    rawCode: string,
    rawName: string,
    attempt: number,
  ): Promise<void> {
    const code = deps.sanitizeRoomCode(rawCode);
    if (!code) {
      failOnline("Room codes are 4 to 12 letters and numbers.");
      return;
    }
    const name = deps.sanitizePlayerName(rawName, "Player");
    await deps.lookupRoom(options.serverUrl, code);
    if (attempt !== connectAttempt) return;

    const { wsUrl } = deps.buildServerEndpoints(options.serverUrl, code, name);
    const connected = await deps.connectWebSocket({
      wsUrl,
      onMessage: (msg, arrival) => {
        if (attempt === connectAttempt) handleServerMessage(msg, arrival);
      },
      onClose: (info) => {
        if (attempt === connectAttempt && !destroyed)
          failOnline(deps.describeClose(info));
      },
    });
    if (attempt !== connectAttempt || destroyed) {
      connected.close();
      return;
    }
    transport = connected;
    roomCode = code;
    const sendPing = (): void =>
      transport?.send({ type: "ping", t: performance.now() });
    sendPing();
    pingTimer = window.setInterval(sendPing, 2000);
  }

  async function beginOnline(
    task: (deps: OnlineDeps, attempt: number) => Promise<void>,
  ): Promise<void> {
    sound.ensure();
    leaveOnline();
    const attempt = connectAttempt;
    mode = "online";
    solo = null;
    error = null;
    winner = null;
    lastPoint = null;
    connecting = true;
    screen = "title";
    emitHud();
    let deps: OnlineDeps | null = null;
    try {
      deps = await loadOnlineDeps();
      if (attempt !== connectAttempt) return;
      await task(deps, attempt);
    } catch (err) {
      if (attempt !== connectAttempt) return;
      failOnline(
        deps && err instanceof deps.RoomRequestError
          ? err.message
          : "Could not reach the game server.",
      );
    }
  }

  function createOnlineRoom(playerName: string): Promise<void> {
    return beginOnline(async (deps, attempt) => {
      isPublicRoom = false;
      const room = await deps.createRoom(options.serverUrl);
      if (attempt !== connectAttempt) return;
      await connectToRoom(deps, room.code, playerName, attempt);
    });
  }

  function quickMatch(playerName: string): Promise<void> {
    return beginOnline(async (deps, attempt) => {
      isPublicRoom = true;
      for (let retry = 0; retry < 2; retry++) {
        const room = await deps.matchmakeRoom(options.serverUrl);
        if (attempt !== connectAttempt) return;
        try {
          await connectToRoom(deps, room.code, playerName, attempt);
          return;
        } catch (err) {
          // If a race filled that public room before our WS opened, retry once.
          if (
            retry === 0 &&
            err instanceof deps.RoomRequestError &&
            err.status === 409
          ) {
            continue;
          }
          throw err;
        }
      }
    });
  }

  function joinOnlineRoom(code: string, playerName: string): Promise<void> {
    return beginOnline((deps, attempt) => {
      isPublicRoom = false;
      return connectToRoom(deps, code, playerName, attempt);
    });
  }

  function requestRematch(): void {
    if (mode === "online") transport?.send({ type: "rematch" });
  }

  function leaveRoom(): void {
    quitToTitle();
  }

  // ---------------------------------------------------------------------------
  // Input

  function resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    view = fitViewport(window.innerWidth, window.innerHeight, dpr);
    canvas.width = Math.round(view.width * dpr);
    canvas.height = Math.round(view.height * dpr);
  }

  function recordPointer(clientX: number, clientY: number): void {
    pointer.x = (clientX - view.offsetX) / view.scale;
    pointer.y = (clientY - view.offsetY) / view.scale;
    pointer.inside = true;
  }

  const onPointerMove = (e: PointerEvent): void => {
    recordPointer(e.clientX, e.clientY);
  };
  const onPointerDown = (e: PointerEvent): void => {
    sound.ensure();
    recordPointer(e.clientX, e.clientY);
    // Only a mouse or pen press on the court itself: touch has no hover, and
    // clicks on buttons and menus are not swings.
    if (e.button === 0 && e.pointerType !== "touch" && e.target === canvas) {
      power.button = true;
    }
  };
  const onPointerUp = (e: PointerEvent): void => {
    if (e.button === 0) power.button = false;
  };
  const releasePower = (): void => {
    power.key = false;
    power.button = false;
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === "Shift") power.key = false;
  };
  /** No context menu over the game; form fields keep theirs. */
  const onContextMenu = (e: MouseEvent): void => {
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest("input, textarea, select")) return;
    e.preventDefault();
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest("input, textarea, select, dialog")) return;
    if (e.key === "Shift") {
      power.key = true;
    } else if (e.code === "KeyM" && !e.repeat) {
      sound.toggleMute();
    } else if (
      e.code === "Escape" &&
      mode === "online" &&
      (connecting || screen === "waiting")
    ) {
      e.preventDefault();
      leaveRoom();
    } else if ((e.code === "Escape" || e.code === "KeyP") && mode === "solo") {
      // Without this, the same Escape press that opens the pause dialog
      // also counts as the dialog's cancel action and closes it again.
      e.preventDefault();
      if (screen === "playing") pause();
      else if (screen === "paused") resume();
    } else if (e.code === "KeyR" && mode === "solo" && screen !== "title") {
      startSolo();
    }
  };
  const onVisibility = (): void => {
    releasePower();
    if (document.hidden) pause();
  };
  const onMotionPref = (): void => {
    effects.reducedMotion = reducedMotion.matches;
  };

  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerdown", onPointerDown, { passive: true });
  window.addEventListener("pointerup", onPointerUp, { passive: true });
  window.addEventListener("pointercancel", releasePower, { passive: true });
  window.addEventListener("blur", releasePower);
  window.addEventListener("contextmenu", onContextMenu);
  window.addEventListener("resize", resize);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  document.addEventListener("visibilitychange", onVisibility);
  reducedMotion.addEventListener("change", onMotionPref);

  // ---------------------------------------------------------------------------
  // Frame loop

  function stepLocal(
    sim: SimState,
    input: () => StepInput,
    dt: number,
    onEvent: (event: SimEvent) => void = handleEvent,
    onTick?: (s: SimState) => void,
  ): void {
    accumulator += dt;
    let steps = 0;
    while (accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
      capturePose(sim, prevPose);
      stepPhysics(sim, input(), onEvent);
      onTick?.(sim);
      accumulator -= FIXED_DT;
      steps += 1;
    }
    if (steps === MAX_STEPS_PER_FRAME) accumulator = 0;
    capturePose(sim, curPose);
    lerpPose(prevPose, curPose, accumulator / FIXED_DT, drawPose);
  }

  function stepWarmup(sim: SimState, dt: number): void {
    accumulator += dt;
    let steps = 0;
    while (accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
      capturePose(sim, prevPose);
      const mine = sim.strikers[seat];
      const px = pointer.inside ? pointer.x : mine.x;
      const py = pointer.inside ? pointer.y : mine.y;
      stepPracticePhysics(sim, seat, px, py, powerDown(), handlePracticeEvent);
      accumulator -= FIXED_DT;
      steps += 1;
    }
    if (steps === MAX_STEPS_PER_FRAME) accumulator = 0;
    capturePose(sim, curPose);
    lerpPose(prevPose, curPose, accumulator / FIXED_DT, drawPose);
  }

  function stepOnline(client: PredictionClient, dt: number): SimState {
    client.reconcile();
    const sim = client.current;
    if (roomPhase === "waiting" && practice) {
      stepWarmup(practice, dt);
      return practice;
    }
    if (!sim || roomPhase === "waiting") {
      stepLocal(demo, demoInput, dt);
      return demo;
    }
    if (roomPhase === "playing" && transport) {
      accumulator += dt * client.timeScale();
      let steps = 0;
      while (accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
        const mine = sim.strikers[seat];
        const x = pointer.inside ? pointer.x : mine.x;
        const y = pointer.inside ? pointer.y : mine.y;
        transport.send(client.advance(x, y, powerDown(), handlePredictedEvent));
        accumulator -= FIXED_DT;
        steps += 1;
      }
      if (steps === MAX_STEPS_PER_FRAME) accumulator = 0;
    } else {
      accumulator = 0;
    }
    client.decay(dt);
    capturePose(sim, curPose);
    lerpPose(
      client.previousPose,
      curPose,
      Math.min(1, accumulator / FIXED_DT),
      drawPose,
    );
    const o = client.offsets;
    drawPose.ballX += o.ball.x;
    drawPose.ballY += o.ball.y;
    drawPose.leftX += o.left.x;
    drawPose.leftY += o.left.y;
    drawPose.rightX += o.right.x;
    drawPose.rightY += o.right.y;
    return sim;
  }

  /** Tick sound for the last three seconds of the possession clock. */
  function tickClock(sim: SimState): void {
    const counting =
      live() &&
      sim !== demo &&
      (sim.phase === "rally" || sim.phase === "serve");
    const second = counting ? Math.ceil(possessionSecondsLeft(sim) - 1e-6) : -1;
    if (second !== lastClockSecond && second >= 1 && second <= 3) {
      sound.clockTick(second);
    }
    lastClockSecond = second;
  }

  let lastBall = { x: 0, y: 0 };
  const lastStriker: Record<Side, { x: number; y: number }> = {
    left: { x: 0, y: 0 },
    right: { x: 0, y: 0 },
  };

  function frame(now: number): void {
    if (destroyed) return;
    const dt = Math.min(Math.max(0, (now - lastFrame) / 1000), 0.1);
    lastFrame = now;
    clock += dt;

    let sim: SimState;
    if (mode === "online" && prediction) {
      sim = stepOnline(prediction, dt);
    } else if (mode === "solo" && solo) {
      sim = solo;
      if (screen === "playing")
        stepLocal(
          solo,
          () => soloInput(solo ?? demo),
          dt,
          handleSoloEvent,
          (s) => soloStats.onTick(s),
        );
      else {
        capturePose(solo, curPose);
        lerpPose(prevPose, curPose, accumulator / FIXED_DT, drawPose);
      }
    } else {
      sim = demo;
      stepLocal(demo, demoInput, dt);
    }

    const frozen = mode === "solo" && screen === "paused";
    if (!frozen && dt > 0) {
      const ballSpeed =
        Math.hypot(drawPose.ballX - lastBall.x, drawPose.ballY - lastBall.y) /
        dt;
      effects.trackBall(
        drawPose.ballX,
        drawPose.ballY,
        ballSpeed,
        sim.phase === "rally",
      );
      for (const side of ["left", "right"] as const) {
        const x = side === "left" ? drawPose.leftX : drawPose.rightX;
        const y = side === "left" ? drawPose.leftY : drawPose.rightY;
        const last = lastStriker[side];
        effects.trackStriker(
          side,
          x,
          y,
          Math.hypot(x - last.x, y - last.y) / dt,
        );
        last.x = x;
        last.y = y;
      }
      lastBall = { x: drawPose.ballX, y: drawPose.ballY };
      effects.update(dt);
      referee.update(dt, drawPose.ballX);
      countdown.update(sim.startTicks, dt);
    }

    if (sim.phase !== lastHudPhase || sim.server !== lastHudServer) emitHud();
    tickClock(sim);

    const me = localSide();
    const inWarmup =
      mode === "online" && roomPhase === "waiting" && practice !== null;
    const showPlay = live() && sim !== demo;
    const waitingBanner = inWarmup
      ? {
          title: "WAITING FOR OPPONENT",
          subtitle: isPublicRoom
            ? "QUICK MATCH · PRACTICE ON YOUR HALF"
            : `ROOM ${roomCode ?? ""} · PRACTICE WHILE THEY JOIN`,
          side: seat,
        }
      : null;
    renderer.render(
      {
        sim,
        pose: drawPose,
        effects,
        referee,
        countdown,
        time: clock,
        local: showPlay || inWarmup ? me : null,
        showScores: showPlay,
        pointer:
          (showPlay || inWarmup) &&
          pointer.inside &&
          (screen === "playing" || screen === "waiting")
            ? pointer
            : null,
        waitingBanner,
      },
      view,
    );
    rafId = requestAnimationFrame(frame);
  }

  resize();
  capturePose(demo, prevPose);
  emitHud();
  rafId = requestAnimationFrame(frame);

  return {
    startSolo,
    pause,
    resume,
    restart,
    quitToTitle,
    toggleMute: () => {
      sound.toggleMute();
    },
    setDifficulty: (next) => {
      difficulty = next;
      emitHud();
    },
    quickMatch,
    createOnlineRoom,
    joinOnlineRoom,
    requestRematch,
    leaveRoom,
    clearError: () => {
      error = null;
      emitHud();
    },
    destroy: () => {
      destroyed = true;
      leaveOnline();
      cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", releasePower);
      window.removeEventListener("blur", releasePower);
      window.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("visibilitychange", onVisibility);
      reducedMotion.removeEventListener("change", onMotionPref);
    },
  };
}
