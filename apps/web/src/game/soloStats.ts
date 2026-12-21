import { createEmptyStats, mergePlayerStats } from "@cursor-volley/game";
import type { MatchHistoryEntry, PlayerStats } from "@cursor-volley/game";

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

export function recordSoloMatch(
  delta: Readonly<PlayerStats>,
  entry: MatchHistoryEntry,
): SoloStatsStore {
  const current = loadSoloStats();
  const next: SoloStatsStore = {
    stats: mergePlayerStats(current.stats, delta),
    history: [entry, ...current.history].slice(0, MAX_HISTORY),
  };
  try {
    window.localStorage.setItem(SOLO_STATS_KEY, JSON.stringify(next));
  } catch {
    // Storage disabled; stats still live for the session.
  }
  return next;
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
