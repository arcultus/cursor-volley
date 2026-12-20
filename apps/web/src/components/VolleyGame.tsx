import { DIFFICULTIES, WIN_SCORE } from "@cursor-volley/game";
import type { DifficultyKey, Side } from "@cursor-volley/game";
import { createSignal, For, onSettled, Show } from "solid-js";
import { mountGame } from "../game/client.ts";
import type { GameController, HudSnapshot } from "../game/client.ts";

const DIFFICULTY_ORDER: readonly DifficultyKey[] = ["easy", "normal", "hard"];

export interface VolleyGameProps {
  initialDifficulty: DifficultyKey;
  serverUrl: string;
}

function createDefaultHud(difficulty: DifficultyKey): HudSnapshot {
  return {
    mode: "title",
    phase: "serve",
    server: "player",
    difficulty,
    playerScore: 0,
    botScore: 0,
    rallyCrossings: 0,
    muted: false,
    winner: null,
    lastScorer: null,
    scoreTick: 0,
    online: false,
    connecting: false,
    roomCode: null,
    roomPhase: null,
    seat: null,
    pingMs: null,
    players: [],
    rematchVotes: [],
    errorMessage: null,
  };
}

export default function VolleyGame(props: VolleyGameProps) {
  let canvasEl: HTMLCanvasElement | undefined;
  let controller: GameController | null = null;
  let bumpTimer: number | null = null;

  const [hud, setHud] = createSignal<HudSnapshot>(
    createDefaultHud(props.initialDifficulty),
  );
  const [bumpSide, setBumpSide] = createSignal<Side | null>(null);
  const [playerName, setPlayerName] = createSignal("Player");
  const [joinCode, setJoinCode] = createSignal("");
  const [copiedInvite, setCopiedInvite] = createSignal(false);

  onSettled(() => {
    const canvas = canvasEl;
    if (!canvas) return;

    const params = new URLSearchParams(window.location.search);
    const serverOverride = params.get("server")?.trim();
    const roomInvite = params.get("room")?.trim().toUpperCase();
    if (roomInvite) setJoinCode(roomInvite);

    let prevTick = 0;
    controller = mountGame(canvas, {
      initialDifficulty: props.initialDifficulty,
      serverUrl: serverOverride || props.serverUrl,
      onHudChange: (snapshot) => {
        setHud(snapshot);
        if (snapshot.scoreTick !== prevTick && snapshot.lastScorer) {
          prevTick = snapshot.scoreTick;
          setBumpSide(snapshot.lastScorer);
          if (bumpTimer !== null) window.clearTimeout(bumpTimer);
          bumpTimer = window.setTimeout(() => {
            setBumpSide(null);
            bumpTimer = null;
          }, 220);
        }
      },
    });

    return () => {
      if (bumpTimer !== null) window.clearTimeout(bumpTimer);
      controller?.destroy();
      controller = null;
    };
  });

  const leftLabel = () => {
    if (!hud().online) return "You";
    const found = hud().players.find((p) => p.seat === "left");
    if (!found) return "Left";
    return hud().seat === "left" ? `${found.name} (You)` : found.name;
  };

  const rightLabel = () => {
    if (!hud().online) return "Bot";
    const found = hud().players.find((p) => p.seat === "right");
    if (!found) return "Right";
    return hud().seat === "right" ? `${found.name} (You)` : found.name;
  };

  const showRally = () =>
    hud().mode === "playing" &&
    hud().phase === "rally" &&
    hud().rallyCrossings >= 3;

  const showServeHint = () => {
    if (hud().mode !== "playing" || hud().phase !== "serve") return false;
    if (!hud().online) return hud().server === "player";
    const mySide: Side = hud().seat === "right" ? "bot" : "player";
    return hud().server === mySide;
  };

  const copyInvite = async () => {
    const code = hud().roomCode;
    if (!code) return;
    const url = new URL(window.location.href);
    url.searchParams.set("room", code);
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      // Ignore clipboard permission errors.
    }
  };

  const winTitleText = () => {
    if (!hud().online) {
      return hud().winner === "player" ? "You Win!" : "Bot Wins";
    }
    const mySide: Side = hud().seat === "right" ? "bot" : "player";
    return hud().winner === mySide ? "You Win!" : "Opponent Wins";
  };

  const winEyebrowText = () => {
    if (!hud().online) {
      return hud().winner === "player" ? "Victory" : "Defeat";
    }
    const mySide: Side = hud().seat === "right" ? "bot" : "player";
    return hud().winner === mySide ? "Victory" : "Defeat";
  };

  return (
    <>
      <canvas
        id="gameCanvas"
        ref={(el) => {
          canvasEl = el;
        }}
        class={{ playing: hud().mode === "playing" }}
        aria-label="2D Mouse Volleyball Game"
      />

      <div class="hud">
        <div
          id="scoreboard"
          class={{
            scoreboard: true,
            hidden: hud().mode === "title" && !hud().online,
          }}
        >
          <div class="score-side">
            <span class="score-dot player" />
            <span class="score-label">{leftLabel()}</span>
            <span
              id="playerScore"
              class={{ "score-num": true, bump: bumpSide() === "player" }}
            >
              {hud().playerScore}
            </span>
          </div>
          <div class="score-divider" />
          <div class="score-side">
            <span
              id="botScore"
              class={{ "score-num": true, bump: bumpSide() === "bot" }}
            >
              {hud().botScore}
            </span>
            <span class="score-label">{rightLabel()}</span>
            <span class="score-dot bot" />
          </div>
          <Show when={hud().online && hud().pingMs !== null}>
            <span class="net-pill">{hud().pingMs}ms</span>
          </Show>
        </div>

        <div
          id="rallyBadge"
          class={{ "rally-badge": true, visible: showRally() }}
        >
          Rally {hud().rallyCrossings}
        </div>
        <div
          id="serveHint"
          class={{ "serve-hint": true, visible: showServeHint() }}
        >
          Swing your mouse through the ball to serve
        </div>

        <div class="controls">
          <Show when={!hud().online}>
            <div class="pill-group" role="group" aria-label="Bot difficulty">
              <For each={DIFFICULTY_ORDER}>
                {(key) => (
                  <button
                    type="button"
                    class={{
                      "diff-btn": true,
                      active: hud().difficulty === key,
                    }}
                    onClick={() => controller?.setDifficulty(key)}
                  >
                    {DIFFICULTIES[key].label}
                  </button>
                )}
              </For>
            </div>
          </Show>
          <button
            id="muteBtn"
            type="button"
            class="icon-btn"
            title="Toggle sound (M)"
            aria-label="Toggle sound"
            onClick={() => controller?.toggleMute()}
          >
            <Show
              when={!hud().muted}
              fallback={
                <svg viewBox="0 0 24 24">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <line x1="23" y1="9" x2="17" y2="15" />
                  <line x1="17" y1="9" x2="23" y2="15" />
                </svg>
              }
            >
              <svg viewBox="0 0 24 24">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            </Show>
          </button>
          <Show
            when={
              !hud().online &&
              (hud().mode === "playing" || hud().mode === "paused")
            }
          >
            <button
              id="pauseBtn"
              type="button"
              class="icon-btn"
              title="Pause (P)"
              aria-label="Pause"
              onClick={() => controller?.togglePause()}
            >
              <svg viewBox="0 0 24 24">
                <rect x="6" y="4" width="4" height="16" rx="1" />
                <rect x="14" y="4" width="4" height="16" rx="1" />
              </svg>
            </button>
          </Show>
          <Show when={hud().online || hud().mode !== "title"}>
            <button
              id="resetBtn"
              type="button"
              class="icon-btn"
              title={hud().online ? "Leave room" : "Restart (R)"}
              aria-label={hud().online ? "Leave room" : "Restart"}
              onClick={() => controller?.reset()}
            >
              <svg viewBox="0 0 24 24">
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                <path d="M3 3v5h5" />
              </svg>
            </button>
          </Show>
        </div>
      </div>

      {/* Title & Lobby Overlay */}
      <div
        id="titleOverlay"
        class={{ overlay: true, hidden: hud().mode !== "title" }}
      >
        <div class="card">
          <Show
            when={hud().online && hud().roomPhase === "waiting"}
            fallback={
              <>
                <div class="eyebrow">Solo & Multiplayer</div>
                <h1 class="title">VOLLEY</h1>
                <p class="subtitle">
                  No people. No hit limit.
                  <br />
                  Hover under the ball and swing your mouse to return it.
                </p>
                <button
                  id="playBtn"
                  type="button"
                  class="primary-btn"
                  onClick={() => controller?.startMatch()}
                >
                  Play vs Bot
                </button>

                <div class="lobby-section">
                  <div class="lobby-divider">
                    <span>Play Online (1v1)</span>
                  </div>
                  <input
                    type="text"
                    class="lobby-input"
                    maxlength={20}
                    placeholder="Your name"
                    value={playerName()}
                    onInput={(e) => setPlayerName(e.currentTarget.value)}
                  />
                  <div class="lobby-actions">
                    <button
                      type="button"
                      class="secondary-btn"
                      disabled={hud().connecting}
                      onClick={() =>
                        void controller?.createOnlineRoom(playerName())
                      }
                    >
                      {hud().connecting ? "Connecting…" : "Create Room"}
                    </button>
                  </div>
                  <div class="join-row">
                    <input
                      type="text"
                      class="lobby-input code-input"
                      maxlength={12}
                      placeholder="ROOM CODE"
                      value={joinCode()}
                      onInput={(e) =>
                        setJoinCode(e.currentTarget.value.toUpperCase())
                      }
                    />
                    <button
                      type="button"
                      class="secondary-btn"
                      disabled={hud().connecting || !joinCode().trim()}
                      onClick={() =>
                        void controller?.joinOnlineRoom(
                          joinCode(),
                          playerName(),
                        )
                      }
                    >
                      Join
                    </button>
                  </div>
                  <Show when={hud().errorMessage}>
                    <p class="lobby-error">{hud().errorMessage}</p>
                  </Show>
                </div>

                <div class="rule-chips">
                  <span class="chip">Unlimited touches</span>
                  <span class="chip">Ground touch scores</span>
                  <span class="chip">First to {WIN_SCORE}</span>
                </div>
              </>
            }
          >
            <div class="eyebrow">Waiting for Opponent</div>
            <h2 class="title title-win">{hud().roomCode}</h2>
            <p class="subtitle">
              You are playing on the <strong>{hud().seat}</strong> side. Share
              this code or invite link with a friend to start!
            </p>
            <div class="lobby-actions">
              <button
                type="button"
                class="primary-btn"
                onClick={() => void copyInvite()}
              >
                {copiedInvite() ? "Copied Invite!" : "Copy Invite Link"}
              </button>
              <button
                type="button"
                class="secondary-btn"
                onClick={() => controller?.leaveRoom()}
              >
                Leave
              </button>
            </div>
          </Show>
        </div>
      </div>

      {/* Pause Overlay (solo only) */}
      <div
        id="pauseOverlay"
        class={{
          overlay: true,
          hidden: hud().online || hud().mode !== "paused",
        }}
      >
        <div class="card">
          <div class="eyebrow">Paused</div>
          <h2 class="title title-pause">Take a breather</h2>
          <p class="subtitle">
            Move back into the court whenever you're ready.
          </p>
          <button
            id="resumeBtn"
            type="button"
            class="primary-btn"
            onClick={() => controller?.resume()}
          >
            Resume
          </button>
        </div>
      </div>

      {/* Game Over Overlay */}
      <div
        id="winOverlay"
        class={{ overlay: true, hidden: hud().mode !== "gameover" }}
      >
        <div class="card">
          <div id="winEyebrow" class="eyebrow">
            {winEyebrowText()}
          </div>
          <h2 id="winTitle" class="title title-win">
            {winTitleText()}
          </h2>
          <div class="winner-score">
            <span id="finalPlayer" class="p">
              {hud().playerScore}
            </span>
            <span class="sep">–</span>
            <span id="finalBot" class="b">
              {hud().botScore}
            </span>
          </div>
          <div class="lobby-actions">
            <button
              id="rematchBtn"
              type="button"
              class="primary-btn"
              onClick={() => controller?.startMatch()}
            >
              {hud().online && hud().rematchVotes.length === 1
                ? "Rematch (1/2)"
                : "Play Again"}
            </button>
            <Show when={hud().online}>
              <button
                type="button"
                class="secondary-btn"
                onClick={() => controller?.leaveRoom()}
              >
                Leave Room
              </button>
            </Show>
          </div>
        </div>
      </div>
    </>
  );
}
