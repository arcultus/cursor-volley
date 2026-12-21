import { describe, expect, test } from "bun:test";
import { createEmptyStats } from "@cursor-volley/game/sim";
import { migrateSoloStore, SOLO_STATS_VERSION } from "../src/game/soloStats.ts";

describe("soloStats local cache migration", () => {
  test("migrates legacy v1 browser JSON to v2 and backfills per-difficulty stats", () => {
    const legacy = {
      stats: { ...createEmptyStats(), matchesPlayed: 2, wins: 2 },
      history: [
        {
          playedAt: 2000,
          opponentName: "Bot (hard)",
          myScore: 12,
          opponentScore: 10,
          won: true,
          longestRally: 44,
          durationSeconds: 180,
          mode: "solo",
          difficulty: "hard",
        },
        {
          playedAt: 1000,
          opponentName: "Bot (easy)",
          myScore: 11,
          opponentScore: 0,
          won: true,
          longestRally: 9,
          durationSeconds: 40,
          mode: "solo",
          difficulty: "easy",
        },
      ],
    };

    const migrated = migrateSoloStore(legacy);
    expect(migrated.version).toBe(SOLO_STATS_VERSION);
    expect(migrated.stats.wins).toBe(2);
    expect(migrated.byDifficulty.hard.wins).toBe(1);
    expect(migrated.byDifficulty.hard.deuceWins).toBe(1);
    expect(migrated.byDifficulty.hard.longestRally).toBe(44);
    expect(migrated.byDifficulty.easy.wins).toBe(1);
    expect(migrated.byDifficulty.easy.shutouts).toBe(1);
    expect(migrated.byDifficulty.normal.matchesPlayed).toBe(0);
  });

  test("reads v2 browser JSON without losing per-difficulty stats", () => {
    const v2 = {
      version: 2,
      stats: { ...createEmptyStats(), matchesPlayed: 1, wins: 1, aces: 3 },
      byDifficulty: {
        easy: createEmptyStats(),
        normal: { ...createEmptyStats(), matchesPlayed: 1, wins: 1, aces: 3 },
        hard: createEmptyStats(),
      },
      history: [],
    };
    const loaded = migrateSoloStore(v2);
    expect(loaded.version).toBe(2);
    expect(loaded.byDifficulty.normal.aces).toBe(3);
    expect(loaded.byDifficulty.hard.aces).toBe(0);
  });
});
