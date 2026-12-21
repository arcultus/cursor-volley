import { createEmptyStats, mergePlayerStats } from "@cursor-volley/game/sim";
import type { MatchHistoryEntry, PlayerStats } from "@cursor-volley/game/sim";

const SOLO_STATS_KEY = "cursor-volley:solo-stats:v1";
const MAX_HISTORY = 25;

export interface SoloStatsStore {
  readonly stats: PlayerStats;
  readonly history: readonly MatchHistoryEntry[];
}

export function loadSoloStats(): SoloStatsStore {
  try {
    const raw = window.localStorage.getItem(SOLO_STATS_KEY);
    if (!raw) return { stats: createEmptyStats(), history: [] };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return { stats: createEmptyStats(), history: [] };
    }
    const rec = parsed as Record<string, unknown>;
    const rawStats =
      typeof rec["stats"] === "object" && rec["stats"] !== null
        ? (rec["stats"] as Partial<PlayerStats>)
        : {};
    const stats: PlayerStats = { ...createEmptyStats(), ...rawStats };
    const history = Array.isArray(rec["history"])
      ? (rec["history"] as MatchHistoryEntry[]).slice(0, MAX_HISTORY)
      : [];
    return { stats, history };
  } catch {
    return { stats: createEmptyStats(), history: [] };
  }
}

export function saveSoloStats(
  stats: PlayerStats,
  history: readonly MatchHistoryEntry[],
): SoloStatsStore {
  const next: SoloStatsStore = {
    stats,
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
  return saveSoloStats(mergePlayerStats(current.stats, delta), [
    entry,
    ...current.history,
  ]);
}

export function clearSoloStats(): SoloStatsStore {
  const empty: SoloStatsStore = { stats: createEmptyStats(), history: [] };
  try {
    window.localStorage.removeItem(SOLO_STATS_KEY);
  } catch {
    // Ignore storage errors.
  }
  return empty;
}
