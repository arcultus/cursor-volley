import type {
  DifficultyKey,
  MatchHistoryEntry,
  PlayerStats,
  SoloStatsByDifficulty,
} from "@cursor-volley/game/sim";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { authLoginUrl } from "../game/account.ts";
import type { AccountUser, OAuthProviderId } from "../game/account.ts";
import "../styles/profile.css";

type SoloFilter = "all" | DifficultyKey;

const SOLO_FILTERS: readonly { key: SoloFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "hard", label: "Hard" },
  { key: "normal", label: "Normal" },
  { key: "easy", label: "Easy" },
];

export interface ProfileDialogProps {
  open: boolean;
  serverUrl: string;
  user: AccountUser | null;
  providers: readonly OAuthProviderId[];
  onlineStats: PlayerStats | null;
  onlineHistory: readonly MatchHistoryEntry[];
  soloStats: PlayerStats;
  soloStatsByDifficulty: SoloStatsByDifficulty;
  soloHistory: readonly MatchHistoryEntry[];
  onClose: () => void;
  onRename: (nextName: string) => Promise<void>;
  onLogout: () => Promise<void>;
  onDeleteAccount: () => Promise<void>;
  onClearSoloStats: () => void | Promise<void>;
}

const PROVIDER_LABELS: Record<OAuthProviderId, string> = {
  discord: "Discord",
  google: "Google",
  github: "GitHub",
};

function fmtPct(num: number, den: number): string {
  if (den <= 0) return "—";
  return `${Math.round((num / den) * 100)}%`;
}

function fmtDuration(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${rem}s`;
  return `${rem}s`;
}

function fmtDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

function StatsBreakdown(props: {
  stats: PlayerStats;
  history: readonly MatchHistoryEntry[];
}) {
  const powerWhiffs = () =>
    Math.max(0, props.stats.powerDashes - props.stats.powerHits);
  const avgTouches = () =>
    props.stats.possessions > 0
      ? (props.stats.totalTouches / props.stats.possessions).toFixed(2)
      : "—";

  return (
    <div class="stats-wrap">
      <div class="stat-group">
        <h3 class="stat-heading">Record</h3>
        <dl class="stat-grid">
          <div class="stat">
            <dt>Record</dt>
            <dd>
              {props.stats.wins}–{props.stats.losses}
            </dd>
          </div>
          <div class="stat">
            <dt>Win rate</dt>
            <dd>{fmtPct(props.stats.wins, props.stats.matchesPlayed)}</dd>
          </div>
          <div class="stat">
            <dt>Best streak</dt>
            <dd>{props.stats.bestStreak}</dd>
          </div>
          <div class="stat">
            <dt>Points</dt>
            <dd>
              {props.stats.pointsWon}–{props.stats.pointsLost}
            </dd>
          </div>
          <div class="stat">
            <dt>Shutouts (11–0)</dt>
            <dd>{props.stats.shutouts}</dd>
          </div>
          <div class="stat">
            <dt>Deuce wins</dt>
            <dd>{props.stats.deuceWins}</dd>
          </div>
          <div class="stat">
            <dt>Biggest comeback</dt>
            <dd>
              {props.stats.biggestComeback > 0
                ? `-${props.stats.biggestComeback}`
                : "—"}
            </dd>
          </div>
          <div class="stat">
            <dt>Rally time</dt>
            <dd>{fmtDuration(props.stats.rallySeconds)}</dd>
          </div>
          <div class="stat">
            <dt>Longest rally</dt>
            <dd>{props.stats.longestRally}</dd>
          </div>
        </dl>
      </div>

      <div class="stat-group">
        <h3 class="stat-heading">Swings &amp; touches</h3>
        <dl class="stat-grid">
          <div class="stat">
            <dt>Normal hits</dt>
            <dd>{props.stats.normalHits}</dd>
          </div>
          <div class="stat">
            <dt>Power push hits</dt>
            <dd>{props.stats.powerHits}</dd>
          </div>
          <div class="stat">
            <dt>Power whiffs</dt>
            <dd>{powerWhiffs()}</dd>
          </div>
          <div class="stat">
            <dt>Power accuracy</dt>
            <dd>{fmtPct(props.stats.powerHits, props.stats.powerDashes)}</dd>
          </div>
          <div class="stat">
            <dt>Peak shot speed</dt>
            <dd>
              {props.stats.fastestShot > 0 ? `${props.stats.fastestShot}` : "—"}
            </dd>
          </div>
          <div class="stat">
            <dt>Hardest normal</dt>
            <dd>
              {props.stats.hardestNormalHit > 0
                ? `${props.stats.hardestNormalHit}`
                : "—"}
            </dd>
          </div>
          <div class="stat">
            <dt>Touches / turn</dt>
            <dd>{avgTouches()}</dd>
          </div>
          <div class="stat">
            <dt>Max juggles</dt>
            <dd>{props.stats.maxJuggles}</dd>
          </div>
          <div class="stat">
            <dt>Floor digs</dt>
            <dd>{props.stats.floorDigs}</dd>
          </div>
        </dl>
      </div>

      <div class="stat-group">
        <h3 class="stat-heading">Serves &amp; trick plays</h3>
        <dl class="stat-grid">
          <div class="stat">
            <dt>Aces (one-serves)</dt>
            <dd>{props.stats.aces}</dd>
          </div>
          <div class="stat">
            <dt>Power aces</dt>
            <dd>{props.stats.powerAces}</dd>
          </div>
          <div class="stat">
            <dt>Ceiling hits</dt>
            <dd>{props.stats.ceilingHits}</dd>
          </div>
          <div class="stat">
            <dt>Wall-bounce pts</dt>
            <dd>{props.stats.wallPoints}</dd>
          </div>
          <div class="stat">
            <dt>Net-tape pts</dt>
            <dd>{props.stats.netTapePoints}</dd>
          </div>
          <div class="stat">
            <dt>Stalls forced</dt>
            <dd>{props.stats.stallsForced}</dd>
          </div>
        </dl>
      </div>

      <div class="stat-group">
        <h3 class="stat-heading">Defense &amp; oops</h3>
        <dl class="stat-grid">
          <div class="stat">
            <dt>Untouched drops</dt>
            <dd>{props.stats.untouchedDrops}</dd>
          </div>
          <div class="stat">
            <dt>Shanked saves</dt>
            <dd>{props.stats.shankedSaves}</dd>
          </div>
          <div class="stat">
            <dt>Own-floor hits</dt>
            <dd>{props.stats.selfOwns}</dd>
          </div>
          <div class="stat">
            <dt>Stall violations</dt>
            <dd>{props.stats.stallsCommitted}</dd>
          </div>
        </dl>
      </div>

      <Show when={props.history.length > 0}>
        <div class="stat-group">
          <h3 class="stat-heading">Recent matches</h3>
          <ul class="history-list">
            <For each={props.history.slice(0, 10)}>
              {(m) => (
                <li class={{ "history-item": true, won: m.won }}>
                  <span class="history-result">{m.won ? "W" : "L"}</span>
                  <span class="history-score">
                    {m.myScore}–{m.opponentScore}
                  </span>
                  <span class="history-opp">vs {m.opponentName}</span>
                  <span class="history-meta">
                    rally {m.longestRally} · {fmtDate(m.playedAt)}
                  </span>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
    </div>
  );
}

export default function ProfileDialog(props: ProfileDialogProps) {
  let dialogEl: HTMLDialogElement | undefined;
  let pressedOutside = false;

  const [tab, setTab] = createSignal<"online" | "solo">("online");
  const [soloFilter, setSoloFilter] = createSignal<SoloFilter>("all");
  const [nameDraft, setNameDraft] = createSignal("");

  const filteredSoloStats = createMemo(() => {
    const f = soloFilter();
    if (f === "all") return props.soloStats;
    if (f === "hard") return props.soloStatsByDifficulty.hard;
    if (f === "normal") return props.soloStatsByDifficulty.normal;
    return props.soloStatsByDifficulty.easy;
  });

  const filteredSoloHistory = createMemo(() => {
    const f = soloFilter();
    if (f === "all") return props.soloHistory;
    return props.soloHistory.filter((m) => m.difficulty === f);
  });
  const [savingName, setSavingName] = createSignal(false);
  const [nameSaved, setNameSaved] = createSignal(false);
  const [confirmDelete, setConfirmDelete] = createSignal(false);
  const [busy, setBusy] = createSignal(false);

  createEffect(
    () => props.open,
    (open) => {
      const dialog = dialogEl;
      if (!dialog) return;
      if (open && !dialog.open) {
        setNameDraft(props.user?.displayName ?? "");
        setNameSaved(false);
        setConfirmDelete(false);
        // Default to Solo tab for guests who have solo stats and no account yet.
        if (!props.user && props.soloStats.matchesPlayed > 0) setTab("solo");
        else setTab("online");
        dialog.showModal();
      } else if (!open && dialog.open) {
        dialog.close();
      }
    },
  );

  createEffect(
    () => props.user?.displayName ?? "",
    (name) => {
      if (name) setNameDraft(name);
    },
  );

  const isOutside = (e: PointerEvent): boolean => {
    const dialog = dialogEl;
    if (!dialog) return false;
    const r = dialog.getBoundingClientRect();
    return (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    );
  };

  const onSaveName = async (e: SubmitEvent) => {
    e.preventDefault();
    const trimmed = nameDraft().trim();
    if (!trimmed || savingName()) return;
    setSavingName(true);
    setNameSaved(false);
    try {
      await props.onRename(trimmed);
      setNameSaved(true);
    } finally {
      setSavingName(false);
    }
  };

  const onLogoutClick = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      await props.onLogout();
    } finally {
      setBusy(false);
    }
  };

  const onConfirmDelete = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      await props.onDeleteAccount();
      setConfirmDelete(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={(el) => (dialogEl = el)}
      class="sheet profile-sheet"
      aria-labelledby="profile-heading"
      data-testid="profile-dialog"
      onClose={() => props.onClose()}
      onPointerDown={(e) => {
        pressedOutside = isOutside(e);
      }}
      onPointerUp={(e) => {
        if (pressedOutside && isOutside(e)) dialogEl?.close();
        pressedOutside = false;
      }}
    >
      <div class="profile-panel">
        <div class="profile-head">
          <h2 id="profile-heading" class="profile-title">
            {props.user ? props.user.displayName : "Stats & account"}
          </h2>
          <button
            type="button"
            class="action quiet"
            autofocus
            onClick={() => dialogEl?.close()}
          >
            Close
          </button>
        </div>

        <div class="tablist" role="tablist" aria-label="Stats mode">
          <button
            type="button"
            role="tab"
            id="tab-online"
            class="tab-btn"
            aria-selected={tab() === "online" ? "true" : "false"}
            onClick={() => setTab("online")}
          >
            Online
          </button>
          <button
            type="button"
            role="tab"
            id="tab-solo"
            class="tab-btn"
            aria-selected={tab() === "solo" ? "true" : "false"}
            onClick={() => setTab("solo")}
          >
            Solo vs bot
          </button>
        </div>

        <div
          role="tabpanel"
          aria-labelledby="tab-online"
          hidden={tab() !== "online"}
        >
          <div class="profile-body">
            <Show
              when={props.user}
              fallback={
                <div class="signin-box">
                  <p class="lede">
                    Signing in is completely optional. If you want a persistent
                    display name and server-tracked online stats, pick a
                    provider:
                  </p>
                  <Show
                    when={props.providers.length > 0}
                    fallback={
                      <p class="muted-note">
                        Sign-in providers are not enabled on this server yet.
                        You can still play as a guest and track local Solo stats
                        in the other tab.
                      </p>
                    }
                  >
                    <div class="provider-row">
                      <For each={props.providers}>
                        {(p) => (
                          <a
                            class="provider-link"
                            href={authLoginUrl(props.serverUrl, p)}
                          >
                            Continue with {PROVIDER_LABELS[p]}
                          </a>
                        )}
                      </For>
                    </div>
                  </Show>
                  <p class="legal-inline">
                    <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a>
                  </p>
                </div>
              }
            >
              {(account) => (
                <>
                  <form
                    class="account-bar"
                    onSubmit={(e) => void onSaveName(e)}
                  >
                    <div class="field">
                      <label for="profile-name">
                        Display name ({PROVIDER_LABELS[account().provider]})
                      </label>
                      <input
                        id="profile-name"
                        type="text"
                        maxlength={20}
                        autocomplete="nickname"
                        value={nameDraft()}
                        onInput={(e) => {
                          setNameSaved(false);
                          setNameDraft(e.currentTarget.value);
                        }}
                      />
                    </div>
                    <button
                      type="submit"
                      class="action"
                      disabled={savingName()}
                    >
                      {nameSaved() ? "Saved" : "Save name"}
                    </button>
                    <button
                      type="button"
                      class="action quiet"
                      disabled={busy()}
                      onClick={() => void onLogoutClick()}
                    >
                      Sign out
                    </button>
                  </form>

                  <Show when={props.onlineStats}>
                    {(s) => (
                      <StatsBreakdown
                        stats={s()}
                        history={props.onlineHistory}
                      />
                    )}
                  </Show>

                  <div class="danger-zone">
                    <Show
                      when={confirmDelete()}
                      fallback={
                        <button
                          type="button"
                          class="action quiet danger-link"
                          onClick={() => setConfirmDelete(true)}
                        >
                          Delete account &amp; data
                        </button>
                      }
                    >
                      <span class="danger-confirm">
                        Permanently wipe your account, sessions, and online
                        stats?
                      </span>
                      <button
                        type="button"
                        class="action quiet"
                        autofocus
                        onClick={() => setConfirmDelete(false)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        class="action danger-link"
                        disabled={busy()}
                        onClick={() => void onConfirmDelete()}
                      >
                        Yes, delete everything
                      </button>
                    </Show>
                  </div>
                </>
              )}
            </Show>
          </div>
        </div>

        <div
          role="tabpanel"
          aria-labelledby="tab-solo"
          hidden={tab() !== "solo"}
        >
          <div class="profile-body">
            <div class="solo-filter-row">
              <p class="muted-note">
                {props.user
                  ? "Saved to your account, separate from online stats."
                  : "Saved locally in this browser, separate from online stats."}
              </p>
              <div
                class="filter-group"
                role="group"
                aria-label="Filter solo stats by bot difficulty"
              >
                <For each={SOLO_FILTERS}>
                  {(f) => (
                    <button
                      type="button"
                      class={{
                        "filter-btn": true,
                        active: soloFilter() === f.key,
                      }}
                      aria-pressed={soloFilter() === f.key ? "true" : "false"}
                      onClick={() => setSoloFilter(f.key)}
                    >
                      {f.label}
                    </button>
                  )}
                </For>
              </div>
            </div>
            <StatsBreakdown
              stats={filteredSoloStats()}
              history={filteredSoloHistory()}
            />
            <Show when={props.soloStats.matchesPlayed > 0}>
              <div class="danger-zone">
                <button
                  type="button"
                  class="action quiet"
                  onClick={() => void props.onClearSoloStats()}
                >
                  {props.user ? "Reset solo stats" : "Reset local solo stats"}
                </button>
              </div>
            </Show>
          </div>
        </div>
      </div>
    </dialog>
  );
}
