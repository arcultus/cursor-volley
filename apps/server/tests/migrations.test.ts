import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { MIGRATIONS, runMigrations } from "../src/migrations.ts";
import type { Migration } from "../src/migrations.ts";

describe("SQLite migrations", () => {
  test("applies all migrations to a fresh DB and records user_version + audit rows", () => {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys = ON");

    const finalVersion = runMigrations(db, MIGRATIONS);
    expect(finalVersion).toBe(MIGRATIONS.length);

    const uv = db
      .query<{ user_version: number }, []>("PRAGMA user_version")
      .get();
    expect(uv?.user_version).toBe(MIGRATIONS.length);

    const audit = db
      .query<{ version: number; name: string }, []>(
        "SELECT version, name FROM schema_migrations ORDER BY version ASC",
      )
      .all();
    expect(audit).toEqual([
      { version: 1, name: "initial_schema" },
      { version: 2, name: "solo_stats_by_difficulty" },
    ]);

    // Re-running is a safe no-op.
    expect(runMigrations(db, MIGRATIONS)).toBe(MIGRATIONS.length);
    db.close();
  });

  test("upgrades a legacy unversioned DB (user_version = 0) and backfills solo difficulty stats", () => {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys = ON");

    // Simulate pre-migration production DB with existing user & solo_matches rows.
    const v1 = MIGRATIONS[0];
    if (!v1) throw new Error("missing v1");
    db.exec(v1.sql);
    db.run(
      "INSERT INTO users (id, provider, provider_user_id, display_name, created_at, banned) VALUES (?, ?, ?, ?, ?, 0)",
      ["u1", "github", "gh-1", "nat", 1000],
    );
    db.run(
      `INSERT INTO solo_matches (user_id, played_at, opponent_name, difficulty, my_score, opponent_score, won, longest_rally, duration_seconds)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["u1", 2000, "Bot (hard)", "hard", 12, 10, 1, 44, 180],
    );
    db.run(
      `INSERT INTO solo_matches (user_id, played_at, opponent_name, difficulty, my_score, opponent_score, won, longest_rally, duration_seconds)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["u1", 2500, "Bot (normal)", "normal", 11, 4, 1, 12, 70],
    );

    expect(runMigrations(db, MIGRATIONS)).toBe(MIGRATIONS.length);

    const rows = db
      .query<{ difficulty: string; stats_json: string }, [string]>(
        "SELECT difficulty, stats_json FROM user_solo_difficulty_stats WHERE user_id = ? ORDER BY difficulty ASC",
      )
      .all("u1");
    expect(rows).toHaveLength(2);
    const hard = JSON.parse(rows[0]?.stats_json ?? "{}") as {
      wins: number;
      deuceWins: number;
      longestRally: number;
    };
    expect(rows[0]?.difficulty).toBe("hard");
    expect(hard.wins).toBe(1);
    expect(hard.deuceWins).toBe(1);
    expect(hard.longestRally).toBe(44);
    db.close();
  });

  test("rejects modified historical migrations and newer database versions", () => {
    const db = new Database(":memory:");
    const initial: readonly Migration[] = [
      { version: 1, name: "one", sql: "CREATE TABLE t1 (id INTEGER);" },
    ];
    runMigrations(db, initial);

    // Tampered SQL checksum fails loudly.
    const tampered: readonly Migration[] = [
      {
        version: 1,
        name: "one",
        sql: "CREATE TABLE t1 (id INTEGER, extra TEXT);",
      },
    ];
    expect(() => runMigrations(db, tampered)).toThrow(/checksum mismatch/);

    // Newer DB version than binary fails loudly (downgrade guard).
    db.run("PRAGMA user_version = 99");
    expect(() => runMigrations(db, initial)).toThrow(/newer than this binary/);
    db.close();
  });

  test("rolls back a failed migration without advancing user_version", () => {
    const db = new Database(":memory:");
    const broken: readonly Migration[] = [
      { version: 1, name: "one", sql: "CREATE TABLE t1 (id INTEGER);" },
      {
        version: 2,
        name: "two_bad",
        sql: "CREATE TABLE t2 (id INTEGER); THIS IS NOT VALID SQL;",
      },
    ];
    expect(() => runMigrations(db, broken)).toThrow();
    const uv = db
      .query<{ user_version: number }, []>("PRAGMA user_version")
      .get();
    expect(uv?.user_version).toBe(1);
    const t2 = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 't2'",
      )
      .get();
    expect(t2).toBeNull();
    db.close();
  });
});
