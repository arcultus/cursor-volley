import { WIN_SCORE } from "@cursor-volley/game";
import type { DifficultyKey, Side } from "@cursor-volley/game";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";
import { mountGame } from "../game/client.ts";
import type { GameController, HudSnapshot } from "../game/client.ts";

const LEVELS: readonly { key: DifficultyKey; label: string }[] = [
  { key: "easy", label: "Easy" },
  { key: "normal", label: "Normal" },
  { key: "hard", label: "Hard" },
];

const NAME_KEY = "cursor-volley:name";

export interface VolleyGameProps {
  initialDifficulty: DifficultyKey;
  serverUrl: string;
}

function initialHud(difficulty: DifficultyKey): HudSnapshot {
  return {
    screen: "title",
    online: false,
    connecting: false,
    difficulty,
    muted: false,
    scores: { left: 0, right: 0 },
    winner: null,
    phase: "serve",
    server: "left",
    local: "left",
    roomCode: null,
    roomPhase: null,
    players: [],
    rematchVotes: [],
    pingMs: null,
    error: null,
    lastPoint: null,
  };
}

export default function VolleyGame(props: VolleyGameProps) {
  let canvasEl: HTMLCanvasElement | undefined;
  let pauseDialog: HTMLDialogElement | undefined;
  let overDialog: HTMLDialogElement | undefined;
  let inviteDialog: HTMLDialogElement | undefined;
  /** Set when the invite sheet closes because the player pressed Go. */
  let inviteAccepted = false;
  let controller: GameController | null = null;
  let copiedTimer: number | null = null;

  const [hud, setHud] = createSignal<HudSnapshot>(
    initialHud(props.initialDifficulty),
  );
  const [friendOpen, setFriendOpen] = createSignal(false);
  const [nameDraft, setNameDraft] = createSignal("");
  const [codeDraft, setCodeDraft] = createSignal("");
  const [copied, setCopied] = createSignal(false);
  /** Room code from an invite link, while its join sheet is up. */
  const [invite, setInvite] = createSignal<string | null>(null);

  onSettled(() => {
    const canvas = canvasEl;
    if (!canvas) return;
    const params = new URLSearchParams(window.location.search);
    const invite = params.get("room")?.trim().toUpperCase();
    // (Opened as a one-field sheet below: just your name and Go.)
    const inviteCode = invite?.replace(/[^A-Z0-9]/g, "").slice(0, 12);
    if (inviteCode) setInvite(inviteCode);
    try {
      setNameDraft(window.localStorage.getItem(NAME_KEY) ?? "");
    } catch {
      // Storage disabled: start blank.
    }
    // A server override is handy for tunnels during development only; in
    // production an invite link must not be able to point you elsewhere.
    const override = import.meta.env.DEV
      ? params.get("server")?.trim()
      : undefined;

    controller = mountGame(canvas, {
      initialDifficulty: props.initialDifficulty,
      serverUrl: override || props.serverUrl,
      onHudChange: setHud,
    });

    return () => {
      if (copiedTimer !== null) window.clearTimeout(copiedTimer);
      controller?.destroy();
      controller = null;
    };
  });

  createEffect(
    () => invite(),
    (code) => syncDialog(inviteDialog, code !== null),
  );

  // Native modal dialogs follow the controller's screen.
  createEffect(
    () => hud().screen,
    (screen) => {
      syncDialog(pauseDialog, screen === "paused");
      syncDialog(overDialog, screen === "over");
    },
  );

  const nameOf = (side: Side): string => {
    const h = hud();
    if (!h.online) return side === "left" ? "You" : "Bot";
    const found = h.players.find((p) => p.seat === side);
    if (side === h.local) return "You";
    return found?.name ?? "Open seat";
  };

  const opponentName = () => {
    const h = hud();
    if (!h.online) return "The bot";
    return h.players.find((p) => p.seat !== h.local)?.name ?? "Your opponent";
  };

  const iWon = () => hud().winner === hud().local;

  const announcement = createMemo(() => {
    const h = hud();
    const p = h.lastPoint;
    if (!p) return "";
    const who = p.scorer === h.local ? "You score" : `${opponentName()} scores`;
    const why = p.reason === "stall" ? " The ball was held too long." : "";
    const mine = h.scores[h.local];
    const theirs = h.scores[h.local === "left" ? "right" : "left"];
    return `${who}.${why} ${mine} to ${theirs}.`;
  });

  const myServe = () => {
    const h = hud();
    return (
      h.screen === "playing" && h.phase === "serve" && h.server === h.local
    );
  };

  const waitingRoom = () =>
    hud().online && (hud().connecting || hud().roomPhase === "waiting");

  const rematchNote = () => {
    const h = hud();
    if (!h.online) return "";
    const mine = h.rematchVotes.includes(h.local);
    const theirs = h.rematchVotes.some((s) => s !== h.local);
    if (mine && !theirs) return `Waiting for ${opponentName()} to say yes.`;
    if (theirs && !mine) return `${opponentName()} wants a rematch.`;
    return "";
  };

  const rememberName = (): string => {
    const name = nameDraft().trim();
    try {
      window.localStorage.setItem(NAME_KEY, name);
    } catch {
      // Not fatal.
    }
    return name || "Player";
  };

  const onCreateRoom = () => {
    void controller?.createOnlineRoom(rememberName());
  };

  const onJoin = (e: SubmitEvent) => {
    e.preventDefault();
    const code = codeDraft().trim();
    if (!code) {
      onCreateRoom();
      return;
    }
    void controller?.joinOnlineRoom(code, rememberName());
  };

  const onInviteGo = (e: SubmitEvent) => {
    e.preventDefault();
    const code = invite();
    if (!code) return;
    inviteAccepted = true;
    setInvite(null);
    // Drop ?room= so a reload or leaving the room does not ask again.
    const url = new URL(window.location.href);
    url.searchParams.delete("room");
    window.history.replaceState(null, "", url);
    void controller?.joinOnlineRoom(code, rememberName());
  };

  const onInviteClose = () => {
    const code = invite();
    setInvite(null);
    if (inviteAccepted || !code) return;
    // Dismissed: leave the code ready in the friend form instead.
    setCodeDraft(code);
    setFriendOpen(true);
  };

  const copyInvite = async () => {
    const code = hud().roomCode;
    if (!code) return;
    const url = new URL(window.location.href);
    url.search = "";
    url.searchParams.set("room", code);
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopied(true);
      if (copiedTimer !== null) window.clearTimeout(copiedTimer);
      copiedTimer = window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // Clipboard blocked: the code is on screen to read out instead.
    }
  };

  return (
    <div class={["app", `screen-${hud().screen}`, { online: hud().online }]}>
      <canvas ref={(el) => (canvasEl = el)} class="court" aria-hidden="true" />
      <p class="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement()}
      </p>

      <Show when={hud().screen === "title"}>
        <main class="title">
          <h1 class={{ wordmark: true, compact: waitingRoom() }}>
            <span>Cursor</span>
            <span class="wordmark-accent">volley</span>
          </h1>

          <Show
            when={waitingRoom()}
            fallback={
              <>
                <p class="lede">
                  Your cursor is the hand. Swing through the ball, keep it off
                  your floor, and get it over the net within fifteen seconds.
                  Hold Shift or click for a power push. First to {WIN_SCORE},
                  win by two.
                </p>

                <div class="menu">
                  <div class="menu-row">
                    <button
                      type="button"
                      class="menu-item"
                      data-testid="play-bot"
                      onClick={() => controller?.startSolo()}
                    >
                      Play the bot
                    </button>
                    <fieldset class="levels">
                      <legend class="visually-hidden">Bot difficulty</legend>
                      <For each={LEVELS}>
                        {(level) => (
                          <label
                            class={{
                              level: true,
                              active: hud().difficulty === level.key,
                            }}
                          >
                            <input
                              type="radio"
                              name="difficulty"
                              value={level.key}
                              checked={hud().difficulty === level.key}
                              onChange={() =>
                                controller?.setDifficulty(level.key)
                              }
                            />
                            {level.label}
                          </label>
                        )}
                      </For>
                    </fieldset>
                  </div>

                  <div class="menu-row">
                    <button
                      type="button"
                      class="menu-item"
                      aria-expanded={friendOpen() ? "true" : "false"}
                      aria-controls="friend-panel"
                      data-testid="play-friend"
                      onClick={() => setFriendOpen((open) => !open)}
                    >
                      Play a friend
                    </button>
                  </div>

                  <Show when={friendOpen()}>
                    <form id="friend-panel" class="friend" onSubmit={onJoin}>
                      <div class="field">
                        <label for="player-name">Your name</label>
                        <input
                          id="player-name"
                          name="name"
                          type="text"
                          autocomplete="nickname"
                          autocorrect="off"
                          spellcheck={false}
                          enterkeyhint="go"
                          maxlength={20}
                          placeholder="Player"
                          value={nameDraft()}
                          onInput={(e) => setNameDraft(e.currentTarget.value)}
                        />
                      </div>
                      <div class="field">
                        <label for="room-code">Room code</label>
                        <input
                          id="room-code"
                          name="room"
                          type="text"
                          autocomplete="off"
                          autocorrect="off"
                          autocapitalize="characters"
                          spellcheck={false}
                          enterkeyhint="go"
                          maxlength={12}
                          placeholder="Leave empty for a new room"
                          value={codeDraft()}
                          onInput={(e) => {
                            const next = e.currentTarget.value
                              .toUpperCase()
                              .replace(/[^A-Z0-9]/g, "");
                            e.currentTarget.value = next;
                            setCodeDraft(next);
                          }}
                        />
                      </div>
                      <div class="friend-actions">
                        <button
                          type="submit"
                          class="action"
                          data-testid="join-room"
                        >
                          {codeDraft() ? "Join room" : "Open a room"}
                        </button>
                        <Show when={codeDraft()}>
                          <button
                            type="button"
                            class="action quiet"
                            onClick={onCreateRoom}
                          >
                            Open a new room instead
                          </button>
                        </Show>
                      </div>
                    </form>
                  </Show>
                </div>
              </>
            }
          >
            <section class="lobby" aria-labelledby="lobby-heading">
              <Show
                when={hud().roomCode && !hud().connecting}
                fallback={
                  <p id="lobby-heading" class="lede waiting">
                    Finding the room
                  </p>
                }
              >
                <h2 id="lobby-heading" class="lobby-label">
                  Room
                </h2>
                <p class="room-code" data-testid="room-code">
                  {hud().roomCode}
                </p>
                <p class="lede">
                  Send a friend the link. The match starts the moment they open
                  it.
                </p>
                <div class="friend-actions">
                  <button
                    type="button"
                    class="action"
                    onClick={() => void copyInvite()}
                  >
                    Copy invite link
                  </button>
                  <span class="copied" role="status">
                    {copied() ? "Copied" : ""}
                  </span>
                </div>
                <p class="waiting">Waiting for an opponent</p>
              </Show>
              <button
                type="button"
                class="action quiet"
                onClick={() => controller?.leaveRoom()}
              >
                Leave
              </button>
            </section>
          </Show>

          <Show when={hud().error}>
            {(message) => (
              <p class="error" role="alert">
                {message()}{" "}
                <button
                  type="button"
                  class="action quiet"
                  onClick={() => controller?.clearError()}
                >
                  Dismiss
                </button>
              </p>
            )}
          </Show>

          <p class="footnote">
            Press M to mute and Esc to pause. Your hand can never cross the net.
          </p>
        </main>
      </Show>

      <Show when={hud().screen !== "title"}>
        <header class="hud">
          <p class="matchup">
            <span class="ink-left">{nameOf("left")}</span>
            <span class="versus">against</span>
            <span class="ink-right">
              {nameOf("right")}
              <Show when={!hud().online}>
                <span class="level-note"> on {hud().difficulty}</span>
              </Show>
            </span>
          </p>
          <div class="hud-actions">
            <Show when={hud().pingMs !== null}>
              <span class="ping" title="Round trip to the server">
                {hud().pingMs} ms
              </span>
            </Show>
            <button
              type="button"
              class="hud-button"
              aria-pressed={hud().muted ? "true" : "false"}
              onClick={() => controller?.toggleMute()}
            >
              {hud().muted ? "Sound off" : "Sound on"}
            </button>
            <Show
              when={!hud().online}
              fallback={
                <button
                  type="button"
                  class="hud-button"
                  onClick={() => controller?.leaveRoom()}
                >
                  Leave
                </button>
              }
            >
              <button
                type="button"
                class="hud-button"
                onClick={() => controller?.pause()}
              >
                Pause
              </button>
            </Show>
          </div>
        </header>
        <p
          class={{ hint: true, visible: myServe() }}
          aria-hidden={myServe() ? "false" : "true"}
        >
          Your serve. Swing up through the ball, or click to smash it.
        </p>
      </Show>

      <dialog
        ref={(el) => (inviteDialog = el)}
        class="sheet invite"
        aria-labelledby="invite-heading"
        data-testid="invite"
        onClose={onInviteClose}
      >
        <p class="sheet-note">You're invited to room</p>
        <h2 id="invite-heading" class="sheet-title">
          {invite() ?? ""}
        </h2>
        <form class="invite-form" onSubmit={onInviteGo}>
          <div class="field">
            <label for="invite-name">Your name</label>
            <input
              id="invite-name"
              name="name"
              type="text"
              autocomplete="nickname"
              autocorrect="off"
              spellcheck={false}
              enterkeyhint="go"
              maxlength={20}
              placeholder="Player"
              autofocus
              value={nameDraft()}
              onInput={(e) => setNameDraft(e.currentTarget.value)}
            />
          </div>
          <button type="submit" class="go" data-testid="invite-go">
            Go
          </button>
        </form>
        <button
          type="button"
          class="action quiet"
          onClick={() => inviteDialog?.close()}
        >
          Not now
        </button>
      </dialog>

      <dialog
        ref={(el) => (pauseDialog = el)}
        class="sheet"
        aria-labelledby="pause-heading"
        onClose={() => controller?.resume()}
      >
        <h2 id="pause-heading" class="sheet-title">
          Paused
        </h2>
        <p class="sheet-score">
          <span class="ink-left">{hud().scores.left}</span>
          <span class="dash">to</span>
          <span class="ink-right">{hud().scores.right}</span>
        </p>
        <div class="sheet-actions">
          <button
            type="button"
            class="menu-item"
            autofocus
            onClick={() => controller?.resume()}
          >
            Resume
          </button>
          <button
            type="button"
            class="menu-item"
            onClick={() => controller?.restart()}
          >
            Restart
          </button>
          <button
            type="button"
            class="menu-item"
            onClick={() => controller?.quitToTitle()}
          >
            Back to title
          </button>
        </div>
      </dialog>

      <dialog
        ref={(el) => (overDialog = el)}
        class={{ sheet: true, won: iWon() }}
        aria-labelledby="over-heading"
        data-testid="game-over"
        onCancel={(e) => e.preventDefault()}
      >
        <h2 id="over-heading" class="sheet-title">
          {iWon()
            ? "You win"
            : hud().online
              ? `${opponentName()} wins`
              : "The bot wins"}
        </h2>
        <p class="sheet-score">
          <span class="ink-left">{hud().scores.left}</span>
          <span class="dash">to</span>
          <span class="ink-right">{hud().scores.right}</span>
        </p>
        <Show when={hud().online}>
          <p class="sheet-note" role="status">
            {rematchNote()}
          </p>
        </Show>
        <div class="sheet-actions">
          <button
            type="button"
            class="menu-item"
            autofocus
            disabled={hud().online && hud().rematchVotes.includes(hud().local)}
            onClick={() => controller?.restart()}
          >
            {hud().online ? "Rematch" : "Play again"}
          </button>
          <button
            type="button"
            class="menu-item"
            onClick={() => controller?.quitToTitle()}
          >
            {hud().online ? "Leave room" : "Back to title"}
          </button>
        </div>
      </dialog>
    </div>
  );
}

function syncDialog(
  dialog: HTMLDialogElement | undefined,
  open: boolean,
): void {
  if (!dialog) return;
  if (open && !dialog.open) dialog.showModal();
  else if (!open && dialog.open) dialog.close();
}
