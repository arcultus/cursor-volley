import type { Database } from "bun:sqlite";
import { createEmptyStats, mergePlayerStats } from "@cursor-volley/game";
import type { DifficultyKey, PlayerStats } from "@cursor-volley/game";

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  /** Optional transactional backfill run immediately after `sql`. */
  readonly run?: (db: Database) => void;
}

interface UserVersionRow {
  user_version: number;
}

interface AppliedMigrationRow {
  version: number;
  name: string;
  checksum: string;
}

interface LegacySoloMatchRow {
  user_id: string;
  difficulty: string;
  my_score: number;
  opponent_score: number;
  won: number;
  longest_rally: number;
  duration_seconds: number;
  played_at: number;
}

export function migrationChecksum(sql: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(sql.trim());
  return hasher.digest("hex");
}

function normalizeDifficulty(raw: string): DifficultyKey {
  if (raw === "easy" || raw === "normal" || raw === "hard") return raw;
  return "normal";
}

function backfillSoloDifficultyStats(db: Database): void {
  const rows = db
    .query<LegacySoloMatchRow, []>(
      `SELECT user_id, difficulty, my_score, opponent_score, won, longest_rally, duration_seconds, played_at
       FROM solo_matches
       ORDER BY played_at ASC, id ASC`,
    )
    .all();
  if (rows.length === 0) return;

  const grouped = new Map<
    string,
    {
      userId: string;
      difficulty: DifficultyKey;
      stats: PlayerStats;
      updatedAt: number;
    }
  >();

  for (const row of rows) {
    const diff = normalizeDifficulty(row.difficulty);
    const key = `${row.user_id}:${diff}`;
    const won = row.won !== 0;
    const delta = createEmptyStats();
    delta.matchesPlayed = 1;
    delta.wins = won ? 1 : 0;
    delta.losses = won ? 0 : 1;
    delta.currentStreak = won ? 1 : 0;
    delta.bestStreak = won ? 1 : 0;
    delta.shutouts = won && row.opponent_score === 0 ? 1 : 0;
    delta.deuceWins = won && row.my_score > 11 ? 1 : 0;
    delta.pointsWon = row.my_score;
    delta.pointsLost = row.opponent_score;
    delta.longestRally = row.longest_rally;
    delta.rallySeconds = row.duration_seconds;

    const existing = grouped.get(key);
    if (existing) {
      existing.stats = mergePlayerStats(existing.stats, delta);
      existing.updatedAt = Math.max(existing.updatedAt, row.played_at);
    } else {
      grouped.set(key, {
        userId: row.user_id,
        difficulty: diff,
        stats: delta,
        updatedAt: row.played_at,
      });
    }
  }

  for (const entry of grouped.values()) {
    db.run(
      `INSERT OR IGNORE INTO user_solo_difficulty_stats (user_id, difficulty, stats_json, updated_at)
       VALUES (?, ?, ?, ?)`,
      [
        entry.userId,
        entry.difficulty,
        JSON.stringify(entry.stats),
        entry.updatedAt,
      ],
    );
  }
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "initial_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        provider_user_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        banned INTEGER NOT NULL DEFAULT 0,
        UNIQUE(provider, provider_user_id)
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE TABLE IF NOT EXISTS user_stats (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        stats_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS matches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        played_at INTEGER NOT NULL,
        opponent_name TEXT NOT NULL,
        my_score INTEGER NOT NULL,
        opponent_score INTEGER NOT NULL,
        won INTEGER NOT NULL,
        longest_rally INTEGER NOT NULL,
        duration_seconds INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_matches_user_time ON matches(user_id, played_at DESC);
      CREATE TABLE IF NOT EXISTS user_solo_stats (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        stats_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS solo_matches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        played_at INTEGER NOT NULL,
        opponent_name TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        my_score INTEGER NOT NULL,
        opponent_score INTEGER NOT NULL,
        won INTEGER NOT NULL,
        longest_rally INTEGER NOT NULL,
        duration_seconds INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_solo_matches_user_time ON solo_matches(user_id, played_at DESC);
      CREATE TABLE IF NOT EXISTS banned_ips (
        ip TEXT PRIMARY KEY,
        reason TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: "solo_stats_by_difficulty",
    sql: `
      CREATE TABLE IF NOT EXISTS user_solo_difficulty_stats (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        difficulty TEXT NOT NULL,
        stats_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, difficulty)
      );
    `,
    run: backfillSoloDifficultyStats,
  },
];

/**
 * Apply pending schema migrations in order using SQLite's transactional
 * `PRAGMA user_version` alongside a `schema_migrations` audit/checksum log.
 */
export function runMigrations(
  db: Database,
  migrations: readonly Migration[] = MIGRATIONS,
  nowIso: () => string = () => new Date().toISOString(),
): number {
  for (let i = 0; i < migrations.length; i++) {
    const m = migrations[i];
    if (!m || m.version !== i + 1) {
      throw new Error(
        `Migrations must be strictly sequential starting at 1 (index ${i})`,
      );
    }
  }

  const latestVersion = migrations.length;
  const versionRow = db.query<UserVersionRow, []>("PRAGMA user_version").get();
  const currentVersion = versionRow?.user_version ?? 0;

  if (currentVersion > latestVersion) {
    throw new Error(
      `Database schema version ${currentVersion} is newer than this binary supports (${latestVersion})`,
    );
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);

  const appliedRows = db
    .query<AppliedMigrationRow, []>(
      "SELECT version, name, checksum FROM schema_migrations ORDER BY version ASC",
    )
    .all();

  for (const row of appliedRows) {
    const expected = migrations[row.version - 1];
    if (!expected) {
      throw new Error(
        `Unknown applied migration version ${row.version} (${row.name})`,
      );
    }
    const expectedSum = migrationChecksum(expected.sql);
    if (row.checksum !== expectedSum) {
      throw new Error(
        `Migration v${row.version} (${expected.name}) checksum mismatch; historical migrations must not be edited`,
      );
    }
  }

  for (const m of migrations) {
    if (m.version <= currentVersion) continue;
    const sum = migrationChecksum(m.sql);
    const apply = db.transaction(() => {
      db.exec(m.sql);
      m.run?.(db);
      db.run(
        `INSERT OR REPLACE INTO schema_migrations (version, name, checksum, applied_at)
         VALUES (?, ?, ?, ?)`,
        [m.version, m.name, sum, nowIso()],
      );
      db.run(`PRAGMA user_version = ${m.version}`);
    });
    apply();
  }

  return latestVersion;
}
