import { WIN_SCORE } from "@cursor-volley/game/sim";
import type {
  DifficultyKey,
  MatchHistoryEntry,
  PlayerStats,
  Side,
} from "@cursor-volley/game/sim";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import {
  clearRemoteSoloStats,
  deleteAccount,
  fetchMe,
  logoutAccount,
  recordRemoteSoloMatch,
  updateDisplayName,
} from "../game/account.ts";
import type { AccountUser, OAuthProviderId } from "../game/account.ts";
import { mountGame } from "../game/client.ts";
import type { GameController, HudSnapshot } from "../game/client.ts";
import { fetchLobbyStats } from "../game/serverUrl.ts";
import type { LobbyStats } from "../game/serverUrl.ts";
import {
  clearSoloStats,
  loadSoloStats,
  recordSoloMatch,
  saveSoloStats,
} from "../game/soloStats.ts";
import type ProfileDialogComponent from "./ProfileDialog.tsx";

const LEVELS: readonly { key: DifficultyKey; label: string }[] = [
  { key: "easy", label: "Easy" },
  { key: "normal", label: "Normal" },
  { key: "hard", label: "Hard" },
];

const NAME_KEY = "cursor-volley:name";

export interface VolleyGameProps {
  initialDifficulty: DifficultyKey;
  serverUrl: string;
  version: string;
  gitSha: string;
}

function initialHud(difficulty: DifficultyKey): HudSnapshot {
  return {
    screen: "title",
    online: false,
    connecting: false,
    isPublicRoom: false,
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

function openModalOnMount(el: HTMLDialogElement): void {
  queueMicrotask(() => {
    if (el.isConnected && !el.open) el.showModal();
  });
}

export default function VolleyGame(props: VolleyGameProps) {
  let canvasEl: HTMLCanvasElement | undefined;
  let inviteDialog: HTMLDialogElement | undefined;
  /** Set when the invite sheet closes because the player pressed Go. */
  let inviteAccepted = false;
  let controller: GameController | null = null;
  let copiedTimer: number | null = null;
  let lobbyTimer: number | null = null;
  let activeServerUrl = props.serverUrl;

  const [hud, setHud] = createSignal<HudSnapshot>(
    initialHud(props.initialDifficulty),
  );
  const [friendOpen, setFriendOpen] = createSignal(false);
  const [nameDraft, setNameDraft] = createSignal("");
  const [codeDraft, setCodeDraft] = createSignal("");
  const [copied, setCopied] = createSignal(false);
  /** Room code from an invite link, while its join sheet is up. */
  const [invite, setInvite] = createSignal<string | null>(null);
  const [profileOpen, setProfileOpen] = createSignal(false);
  const [ProfileComp, setProfileComp] = createSignal<
    typeof ProfileDialogComponent | null
  >(null);
  const [authNotice, setAuthNotice] = createSignal<string | null>(null);

  // Optional account & separate solo stats state.
  // Signed-in players use SQLite as source of truth and browser storage as cache;
  // offline/guest players store solo stats only in browser storage.
  const [user, setUser] = createSignal<AccountUser | null>(null);
  const [providers, setProviders] = createSignal<readonly OAuthProviderId[]>(
    [],
  );
  const [onlineStats, setOnlineStats] = createSignal<PlayerStats | null>(null);
  const [onlineHistory, setOnlineHistory] = createSignal<
    readonly MatchHistoryEntry[]
  >([]);
  const [soloStore, setSoloStore] = createSignal(loadSoloStats());
  const [lobby, setLobby] = createSignal<LobbyStats | null>(null);

  const refreshAccount = async () => {
    const me = await fetchMe(activeServerUrl);
    setUser(me.user);
    setProviders(me.providers);
    setOnlineStats(me.stats);
    setOnlineHistory(me.history);
    if (me.user) {
      setNameDraft(me.user.displayName);
      if (me.soloStats && me.soloStatsByDifficulty) {
        setSoloStore(
          saveSoloStats(me.soloStats, me.soloStatsByDifficulty, me.soloHistory),
        );
      }
    }
  };

  const refreshSolo = () => {
    setSoloStore(loadSoloStats());
  };

  const handleSoloMatchComplete = (
    delta: PlayerStats,
    entry: MatchHistoryEntry,
  ) => {
    // Update browser cache immediately so the UI is instant even offline.
    setSoloStore(recordSoloMatch(delta, entry));
    if (user()) {
      void recordRemoteSoloMatch(activeServerUrl, delta, entry).then(
        (synced) => {
          if (synced) {
            setSoloStore(
              saveSoloStats(
                synced.soloStats,
                synced.soloStatsByDifficulty,
                synced.soloHistory,
              ),
            );
          }
        },
      );
    }
  };

  onSettled(() => {
    const canvas = canvasEl;
    if (!canvas) return;
    const params = new URLSearchParams(window.location.search);
    const inviteParam = params.get("room")?.trim().toUpperCase();
    const inviteCode = inviteParam?.replace(/[^A-Z0-9]/g, "").slice(0, 12);
    if (inviteCode) setInvite(inviteCode);

    const authErr = params.get("authError");
    if (authErr) {
      setAuthNotice(
        authErr === "banned"
          ? "This account is suspended."
          : "Sign-in did not finish. You can keep playing as a guest or try again.",
      );
      const url = new URL(window.location.href);
      url.searchParams.delete("authError");
      window.history.replaceState(null, "", url);
    }

    try {
      setNameDraft(window.localStorage.getItem(NAME_KEY) ?? "");
    } catch {
      // Storage disabled: start blank.
    }
    refreshSolo();

    const override = import.meta.env.DEV
      ? params.get("server")?.trim()
      : undefined;
    activeServerUrl = override || props.serverUrl;

    controller = mountGame(canvas, {
      initialDifficulty: props.initialDifficulty,
      serverUrl: activeServerUrl,
      onHudChange: setHud,
      onStatsUpdated: () => {
        void refreshAccount();
      },
      onSoloMatchComplete: handleSoloMatchComplete,
    });

    void refreshAccount();
    const pollLobby = () => {
      if (hud().screen === "title") {
        void fetchLobbyStats(activeServerUrl).then((s) => {
          if (s) setLobby(s);
        });
      }
    };
    pollLobby();
    lobbyTimer = window.setInterval(pollLobby, 8000);

    return () => {
      if (copiedTimer !== null) window.clearTimeout(copiedTimer);
      if (lobbyTimer !== null) window.clearInterval(lobbyTimer);
      controller?.destroy();
      controller = null;
    };
  });

  const nameOf = (side: Side): string => {
    const h = hud();
    if (!h.online) return side === "left" ? "You" : "Bot";
    const found = h.players.find((p) => p.seat === side);
    if (side === h.local) return "You";
    return found?.name ?? "Open seat";
  };

  const opponentLabel = () => {
    const h = hud();
    if (!h.online) return `Bot (${h.difficulty})`;
    return h.players.find((p) => p.seat !== h.local)?.name ?? "Your opponent";
  };

  const myScore = () => hud().scores[hud().local];
  const theirScore = () =>
    hud().scores[hud().local === "left" ? "right" : "left"];

  const iWon = () => hud().winner === hud().local;

  const announcement = createMemo(() => {
    const h = hud();
    const p = h.lastPoint;
    if (!p) return "";
    const who =
      p.scorer === h.local ? "You score" : `${opponentLabel()} scores`;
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

  const rematchNote = () => {
    const h = hud();
    if (!h.online) return "";
    const mine = h.rematchVotes.includes(h.local);
    const theirs = h.rematchVotes.some((s) => s !== h.local);
    if (mine && !theirs) return `Waiting for ${opponentLabel()} to say yes.`;
    if (theirs && !mine) return `${opponentLabel()} wants a rematch.`;
    return "";
  };

  const rememberName = (): string => {
    const signedIn = user()?.displayName;
    if (signedIn) return signedIn;
    const name = nameDraft().trim();
    try {
      window.localStorage.setItem(NAME_KEY, name);
    } catch {
      // Not fatal.
    }
    return name || "Player";
  };

  const onQuickMatch = () => {
    void controller?.quickMatch(rememberName());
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
    const url = new URL(window.location.href);
    url.searchParams.delete("room");
    window.history.replaceState(null, "", url);
    void controller?.joinOnlineRoom(code, rememberName());
  };

  const onInviteClose = () => {
    const code = invite();
    setInvite(null);
    if (inviteAccepted || !code) return;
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

  const openProfile = () => {
    refreshSolo();
    void refreshAccount();
    if (!ProfileComp()) {
      void import("./ProfileDialog.tsx").then((m) =>
        setProfileComp(() => m.default),
      );
    }
    setProfileOpen(true);
  };

  const quickMatchNote = () => {
    const l = lobby();
    if (!l) return "";
    if (l.waitingPublicRooms > 0) {
      return `${l.waitingPublicRooms} waiting`;
    }
    if (l.onlinePlayers > 0) {
      return `${l.onlinePlayers} online`;
    }
    return "";
  };

  return (
    <div class={["app", `screen-${hud().screen}`, { online: hud().online }]}>
      <canvas ref={(el) => (canvasEl = el)} class="court" aria-hidden="true" />
      <p class="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement()}
      </p>

      <Show when={hud().screen === "title"}>
        <main class="title">
          <div class="title-top">
            <h1 class={{ wordmark: true, compact: hud().connecting }}>
              <span>Cursor</span>
              <span class="wordmark-accent">volley</span>
            </h1>
            <p class="build-meta">
              v{props.version} · {props.gitSha}
            </p>
          </div>

          <Show
            when={hud().connecting}
            fallback={
              <>
                <p class="lede">
                  Your cursor is the hand. Swing through the ball, keep it off
                  your floor, and get it over the net within fifteen seconds.
                  Hold Shift or left click for a power push. First to{" "}
                  {WIN_SCORE}, win by two.
                </p>

                <div class="menu">
                  <div class="menu-row">
                    <button
                      type="button"
                      class="menu-item"
                      data-testid="quick-match"
                      onClick={onQuickMatch}
                    >
                      Quick match
                    </button>
                    <Show when={quickMatchNote()}>
                      {(note) => <span class="lobby-note">{note()}</span>}
                    </Show>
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
                </div>
              </>
            }
          >
            <section class="lobby" aria-labelledby="lobby-heading">
              <p id="lobby-heading" class="lede waiting">
                {hud().isPublicRoom ? "Finding a match" : "Opening the room"}
              </p>
              <button
                type="button"
                class="action quiet"
                onClick={() => controller?.leaveRoom()}
              >
                Cancel
              </button>
            </section>
          </Show>

          <Show when={hud().error ?? authNotice()}>
            {(message) => (
              <p class="error" role="alert">
                {message()}{" "}
                <button
                  type="button"
                  class="action quiet"
                  onClick={() => {
                    controller?.clearError();
                    setAuthNotice(null);
                  }}
                >
                  Dismiss
                </button>
              </p>
            )}
          </Show>

          <footer class="footnote">
            <span class="footnote-links">
              <button
                type="button"
                class="footnote-button"
                data-testid="open-profile"
                onClick={openProfile}
              >
                {user()?.displayName ?? "Stats & sign in"}
              </button>
              <a href="/privacy">Privacy</a>
              <a href="/terms">Terms</a>
            </span>
            <span>Press M to mute and Esc to pause.</span>
          </footer>
        </main>
      </Show>

      <Show when={hud().screen === "waiting"}>
        <header class="hud hud-waiting">
          <div class="waiting-status">
            <span class="waiting">
              {hud().isPublicRoom
                ? "Quick match · waiting for opponent"
                : "Waiting for an opponent"}
            </span>
            <Show when={!hud().isPublicRoom && hud().roomCode}>
              <span class="hud-code-wrap">
                <span class="hud-code" data-testid="room-code">
                  {hud().roomCode}
                </span>
                <button
                  type="button"
                  class="hud-button"
                  onClick={() => void copyInvite()}
                >
                  Copy invite link
                </button>
                <span class="copied" role="status">
                  {copied() ? "Copied" : ""}
                </span>
              </span>
            </Show>
          </div>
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
            <button
              type="button"
              class="hud-button"
              onClick={() => controller?.leaveRoom()}
            >
              Leave
            </button>
          </div>
        </header>
      </Show>

      <Show
        when={
          hud().screen === "playing" ||
          hud().screen === "paused" ||
          hud().screen === "over"
        }
      >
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
          Your serve. Swing up through the ball, or left click to smash it.
        </p>
      </Show>

      <Show when={profileOpen() && ProfileComp()}>
        {(Comp) => {
          const Dialog = Comp();
          return (
            <Dialog
              open={profileOpen()}
              serverUrl={activeServerUrl}
              user={user()}
              providers={providers()}
              onlineStats={onlineStats()}
              onlineHistory={onlineHistory()}
              soloStats={soloStore().stats}
              soloStatsByDifficulty={soloStore().byDifficulty}
              soloHistory={soloStore().history}
              onClose={() => setProfileOpen(false)}
              onRename={async (nextName) => {
                const updated = await updateDisplayName(
                  activeServerUrl,
                  nextName,
                );
                if (updated) {
                  setUser(updated);
                  setNameDraft(updated.displayName);
                }
              }}
              onLogout={async () => {
                await logoutAccount(activeServerUrl);
                setUser(null);
                setOnlineStats(null);
                setOnlineHistory([]);
              }}
              onDeleteAccount={async () => {
                // Copy the account's solo stats into browser storage before wiping the server DB.
                const currentSolo = soloStore();
                saveSoloStats(
                  currentSolo.stats,
                  currentSolo.byDifficulty,
                  currentSolo.history,
                );
                const ok = await deleteAccount(activeServerUrl);
                if (ok) {
                  setUser(null);
                  setOnlineStats(null);
                  setOnlineHistory([]);
                  setSoloStore(loadSoloStats());
                }
              }}
              onClearSoloStats={async () => {
                if (user()) await clearRemoteSoloStats(activeServerUrl);
                setSoloStore(clearSoloStats());
              }}
            />
          );
        }}
      </Show>

      <Show when={invite()}>
        {(code) => (
          <dialog
            ref={(el) => {
              inviteDialog = el;
              openModalOnMount(el);
            }}
            class="sheet invite"
            aria-labelledby="invite-heading"
            data-testid="invite"
            onClose={onInviteClose}
          >
            <p class="sheet-note">You're invited to room</p>
            <h2 id="invite-heading" class="sheet-title">
              {code()}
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
        )}
      </Show>

      <Show when={hud().screen === "paused"}>
        <dialog
          ref={(el) => openModalOnMount(el)}
          class="sheet"
          aria-labelledby="pause-heading"
          onCancel={(e) => {
            e.preventDefault();
            controller?.resume();
          }}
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
      </Show>

      <Show when={hud().screen === "over"}>
        <dialog
          ref={(el) => openModalOnMount(el)}
          class={{ sheet: true, won: iWon() }}
          aria-labelledby="over-heading"
          data-testid="game-over"
          onCancel={(e) => e.preventDefault()}
        >
          <h2 id="over-heading" class="sheet-title">
            {iWon() ? "You win" : `${opponentLabel()} wins`}
          </h2>
          <p class="sheet-note">
            {iWon()
              ? `Beat ${opponentLabel()} ${myScore()}–${theirScore()}`
              : `Lost to ${opponentLabel()} ${myScore()}–${theirScore()}`}
          </p>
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
              disabled={
                hud().online && hud().rematchVotes.includes(hud().local)
              }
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
      </Show>
    </div>
  );
}
