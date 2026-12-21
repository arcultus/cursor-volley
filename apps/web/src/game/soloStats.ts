import {
  createEmptySoloStatsByDifficulty,
  createEmptyStats,
  mergePlayerStats,
} from "@cursor-volley/game/sim";
import type {
  DifficultyKey,
  MatchHistoryEntry,
  PlayerStats,
  SoloStatsByDifficulty,
} from "@cursor-volley/game/sim";

const SOLO_STATS_KEY = "cursor-volley:solo-stats:v1";
const MAX_HISTORY = 25;
export const SOLO_STATS_VERSION = 2;

export interface SoloStatsStore {
  readonly version: typeof SOLO_STATS_VERSION;
  readonly stats: PlayerStats;
  readonly byDifficulty: SoloStatsByDifficulty;
  readonly history: readonly MatchHistoryEntry[];
}

function emptyStore(): SoloStatsStore {
  return {
    version: SOLO_STATS_VERSION,
    stats: createEmptyStats(),
    byDifficulty: createEmptySoloStatsByDifficulty(),
    history: [],
  };
}

function asRecord(v: unknown): Record<string, unknown> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  // UNSAFE-CAST(json): narrowed to non-null, non-array object above.
  return v as Record<string, unknown>;
}

function parseStats(v: unknown): PlayerStats {
  const rec = asRecord(v);
  // UNSAFE-CAST(json): merged over full default PlayerStats below.
  return rec
    ? { ...createEmptyStats(), ...(rec as Partial<PlayerStats>) }
    : createEmptyStats();
}

function normalizeDifficulty(raw: unknown): DifficultyKey {
  if (raw === "easy" || raw === "normal" || raw === "hard") return raw;
  return "normal";
}

function backfillByDifficulty(
  history: readonly MatchHistoryEntry[],
): SoloStatsByDifficulty {
  const byDifficulty = createEmptySoloStatsByDifficulty();
  // Replay oldest-first so streaks match chronological order.
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (!m) continue;
    const diff = normalizeDifficulty(m.difficulty);
    const delta = createEmptyStats();
    delta.matchesPlayed = 1;
    delta.wins = m.won ? 1 : 0;
    delta.losses = m.won ? 0 : 1;
    delta.currentStreak = m.won ? 1 : 0;
    delta.bestStreak = m.won ? 1 : 0;
    delta.shutouts = m.won && m.opponentScore === 0 ? 1 : 0;
    delta.deuceWins = m.won && m.myScore > 11 ? 1 : 0;
    delta.pointsWon = m.myScore;
    delta.pointsLost = m.opponentScore;
    delta.longestRally = m.longestRally;
    delta.rallySeconds = m.durationSeconds;
    byDifficulty[diff] = mergePlayerStats(byDifficulty[diff], delta);
  }
  return byDifficulty;
}

/** Parse and migrate stored browser JSON (v1 → v2) into the current schema. */
export function migrateSoloStore(parsed: unknown): SoloStatsStore {
  const rec = asRecord(parsed);
  if (!rec) return emptyStore();

  const stats = parseStats(rec["stats"]);
  // UNSAFE-CAST(json): stored array of local MatchHistoryEntry records.
  const history = Array.isArray(rec["history"])
    ? (rec["history"] as MatchHistoryEntry[]).slice(0, MAX_HISTORY)
    : [];

  const rawByDiff = asRecord(rec["byDifficulty"]);
  if (rec["version"] === SOLO_STATS_VERSION && rawByDiff) {
    return {
      version: SOLO_STATS_VERSION,
      stats,
      byDifficulty: {
        easy: parseStats(rawByDiff["easy"]),
        normal: parseStats(rawByDiff["normal"]),
        hard: parseStats(rawByDiff["hard"]),
      },
      history,
    };
  }

  // Upgrade legacy v1 browser cache by deriving per-difficulty stats from history.
  return {
    version: SOLO_STATS_VERSION,
    stats,
    byDifficulty: backfillByDifficulty(history),
    history,
  };
}

export function loadSoloStats(): SoloStatsStore {
  try {
    const raw = window.localStorage.getItem(SOLO_STATS_KEY);
    if (!raw) return emptyStore();
    return migrateSoloStore(JSON.parse(raw));
  } catch {
    return emptyStore();
  }
}

export function saveSoloStats(
  stats: PlayerStats,
  byDifficulty: SoloStatsByDifficulty,
  history: readonly MatchHistoryEntry[],
): SoloStatsStore {
  const next: SoloStatsStore = {
    version: SOLO_STATS_VERSION,
    stats,
    byDifficulty,
    history: history.slice(0, MAX_HISTORY),
  };
  try {
    window.localStorage.setItem(SOLO_STATS_KEY, JSON.stringify(next));
  } catch {
    // Storage disabled; stats still live for the session.
  }
  return next;
}

export function recordSoloMatch(
  delta: Readonly<PlayerStats>,
  entry: MatchHistoryEntry,
): SoloStatsStore {
  const current = loadSoloStats();
  const diff = normalizeDifficulty(entry.difficulty);
  const nextByDiff: SoloStatsByDifficulty = {
    easy:
      diff === "easy"
        ? mergePlayerStats(current.byDifficulty.easy, delta)
        : current.byDifficulty.easy,
    normal:
      diff === "normal"
        ? mergePlayerStats(current.byDifficulty.normal, delta)
        : current.byDifficulty.normal,
    hard:
      diff === "hard"
        ? mergePlayerStats(current.byDifficulty.hard, delta)
        : current.byDifficulty.hard,
  };
  return saveSoloStats(mergePlayerStats(current.stats, delta), nextByDiff, [
    entry,
    ...current.history,
  ]);
}

export function clearSoloStats(): SoloStatsStore {
  const empty = emptyStore();
  try {
    window.localStorage.removeItem(SOLO_STATS_KEY);
  } catch {
    // Ignore storage errors.
  }
  return empty;
}
