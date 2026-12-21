import { Database } from "bun:sqlite";
import {
  createEmptyStats,
  mergePlayerStats,
  sanitizePlayerName,
} from "@cursor-volley/game";
import type { MatchHistoryEntry, PlayerStats } from "@cursor-volley/game";
import type { OAuthProviderId } from "./config.ts";

export interface UserRecord {
  readonly id: string;
  readonly provider: OAuthProviderId;
  readonly displayName: string;
  readonly createdAt: number;
  readonly banned: boolean;
}

export interface UserProfile {
  readonly user: UserRecord;
  readonly stats: PlayerStats;
  readonly history: readonly MatchHistoryEntry[];
  readonly soloStats: PlayerStats;
  readonly soloHistory: readonly MatchHistoryEntry[];
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_HISTORY_ROWS = 30;

function hashToken(raw: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(raw);
  return hasher.digest("hex");
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("base64url");
}

function parseProvider(raw: string): OAuthProviderId {
  if (raw === "discord" || raw === "google" || raw === "github") return raw;
  return "github";
}

function parseStatsJson(raw: string | undefined): PlayerStats {
  if (!raw) return createEmptyStats();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return createEmptyStats();
    }
    // UNSAFE-CAST(json): merged over complete default PlayerStats fields below.
    const partial = parsed as Partial<PlayerStats>;
    return { ...createEmptyStats(), ...partial };
  } catch {
    return createEmptyStats();
  }
}

interface UserRow {
  id: string;
  provider: string;
  display_name: string;
  created_at: number;
  banned: number;
}

interface StatsRow {
  stats_json: string;
}

interface MatchRow {
  id: number;
  played_at: number;
  opponent_name: string;
  my_score: number;
  opponent_score: number;
  won: number;
  longest_rally: number;
  duration_seconds: number;
}

interface SoloMatchRow {
  id: number;
  played_at: number;
  opponent_name: string;
  difficulty: string;
  my_score: number;
  opponent_score: number;
  won: number;
  longest_rally: number;
  duration_seconds: number;
}

interface ExistsRow {
  found: number;
}

function toUserRecord(row: UserRow): UserRecord {
  return {
    id: row.id,
    provider: parseProvider(row.provider),
    displayName: row.display_name,
    createdAt: row.created_at,
    banned: row.banned !== 0,
  };
}

/**
 * Lightweight SQLite store for optional OAuth accounts, sessions, online stats,
 * match history, and IP bans. Runs in WAL mode with zero ORM overhead.
 */
export class AppDatabase {
  private readonly db: Database;

  constructor(sqlitePath: string) {
    this.db = new Database(sqlitePath || ":memory:", { create: true });
    this.db.run("PRAGMA journal_mode = WAL");
    this.db.run("PRAGMA busy_timeout = 5000");
    this.db.run("PRAGMA foreign_keys = ON");
    this.migrate();
  }

  private migrate(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        provider_user_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        banned INTEGER NOT NULL DEFAULT 0,
        UNIQUE(provider, provider_user_id)
      )
    `);
    this.db.run(`
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      )
    `);
    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)
    `);
    this.db.run(`
      CREATE TABLE IF NOT EXISTS user_stats (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        stats_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
    this.db.run(`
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
      )
    `);
    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_matches_user_time ON matches(user_id, played_at DESC)
    `);
    this.db.run(`
      CREATE TABLE IF NOT EXISTS user_solo_stats (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        stats_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
    this.db.run(`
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
      )
    `);
    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_solo_matches_user_time ON solo_matches(user_id, played_at DESC)
    `);
    this.db.run(`
      CREATE TABLE IF NOT EXISTS banned_ips (
        ip TEXT PRIMARY KEY,
        reason TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      )
    `);
  }

  upsertOAuthUser(
    provider: OAuthProviderId,
    providerUserId: string,
    suggestedName: string,
    nowMs = Date.now(),
  ): UserRecord {
    const existing = this.db
      .query<UserRow, [string, string]>(
        "SELECT id, provider, display_name, created_at, banned FROM users WHERE provider = ? AND provider_user_id = ?",
      )
      .get(provider, providerUserId);
    if (existing) return toUserRecord(existing);

    const id = crypto.randomUUID();
    const displayName = sanitizePlayerName(suggestedName, "Player");
    this.db.run(
      "INSERT INTO users (id, provider, provider_user_id, display_name, created_at, banned) VALUES (?, ?, ?, ?, ?, 0)",
      [id, provider, providerUserId, displayName, nowMs],
    );
    this.db.run(
      "INSERT INTO user_stats (user_id, stats_json, updated_at) VALUES (?, ?, ?)",
      [id, JSON.stringify(createEmptyStats()), nowMs],
    );
    return { id, provider, displayName, createdAt: nowMs, banned: false };
  }

  createSession(userId: string, nowMs = Date.now()): string {
    const token = randomToken();
    const hash = hashToken(token);
    this.db.run(
      "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
      [hash, userId, nowMs, nowMs + SESSION_TTL_MS],
    );
    return token;
  }

  getUserBySessionToken(token: string, nowMs = Date.now()): UserRecord | null {
    if (!token) return null;
    const hash = hashToken(token);
    const row = this.db
      .query<UserRow, [string, number]>(
        `SELECT u.id, u.provider, u.display_name, u.created_at, u.banned
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(hash, nowMs);
    if (!row) return null;
    return toUserRecord(row);
  }

  deleteSession(token: string): void {
    if (!token) return;
    this.db.run("DELETE FROM sessions WHERE token_hash = ?", [
      hashToken(token),
    ]);
  }

  updateDisplayName(userId: string, rawName: string): UserRecord | null {
    const clean = sanitizePlayerName(rawName, "Player");
    this.db.run("UPDATE users SET display_name = ? WHERE id = ?", [
      clean,
      userId,
    ]);
    const row = this.db
      .query<UserRow, [string]>(
        "SELECT id, provider, display_name, created_at, banned FROM users WHERE id = ?",
      )
      .get(userId);
    return row ? toUserRecord(row) : null;
  }

  deleteUser(userId: string): void {
    this.db.run("DELETE FROM users WHERE id = ?", [userId]);
  }

  getUserProfile(userId: string): UserProfile | null {
    const userRow = this.db
      .query<UserRow, [string]>(
        "SELECT id, provider, display_name, created_at, banned FROM users WHERE id = ?",
      )
      .get(userId);
    if (!userRow) return null;

    const statsRow = this.db
      .query<StatsRow, [string]>(
        "SELECT stats_json FROM user_stats WHERE user_id = ?",
      )
      .get(userId);
    const matchRows = this.db
      .query<MatchRow, [string, number]>(
        `SELECT id, played_at, opponent_name, my_score, opponent_score, won, longest_rally, duration_seconds
         FROM matches
         WHERE user_id = ?
         ORDER BY played_at DESC, id DESC
         LIMIT ?`,
      )
      .all(userId, MAX_HISTORY_ROWS);

    const history: MatchHistoryEntry[] = matchRows.map((m) => ({
      id: m.id,
      playedAt: m.played_at,
      opponentName: m.opponent_name,
      myScore: m.my_score,
      opponentScore: m.opponent_score,
      won: m.won !== 0,
      longestRally: m.longest_rally,
      durationSeconds: m.duration_seconds,
      mode: "online",
    }));

    const soloStatsRow = this.db
      .query<StatsRow, [string]>(
        "SELECT stats_json FROM user_solo_stats WHERE user_id = ?",
      )
      .get(userId);
    const soloMatchRows = this.db
      .query<SoloMatchRow, [string, number]>(
        `SELECT id, played_at, opponent_name, difficulty, my_score, opponent_score, won, longest_rally, duration_seconds
         FROM solo_matches
         WHERE user_id = ?
         ORDER BY played_at DESC, id DESC
         LIMIT ?`,
      )
      .all(userId, MAX_HISTORY_ROWS);

    const soloHistory: MatchHistoryEntry[] = soloMatchRows.map((m) => ({
      id: m.id,
      playedAt: m.played_at,
      opponentName: m.opponent_name,
      myScore: m.my_score,
      opponentScore: m.opponent_score,
      won: m.won !== 0,
      longestRally: m.longest_rally,
      durationSeconds: m.duration_seconds,
      mode: "solo",
      difficulty: m.difficulty,
    }));

    return {
      user: toUserRecord(userRow),
      stats: parseStatsJson(statsRow?.stats_json),
      history,
      soloStats: parseStatsJson(soloStatsRow?.stats_json),
      soloHistory,
    };
  }

  recordSoloMatch(
    userId: string,
    delta: Readonly<PlayerStats>,
    entry: MatchHistoryEntry,
    nowMs = Date.now(),
  ): { soloStats: PlayerStats; soloHistory: readonly MatchHistoryEntry[] } {
    const diff =
      entry.difficulty === "easy" ||
      entry.difficulty === "normal" ||
      entry.difficulty === "hard"
        ? entry.difficulty
        : "normal";
    let merged = createEmptyStats();
    const tx = this.db.transaction(() => {
      const statsRow = this.db
        .query<StatsRow, [string]>(
          "SELECT stats_json FROM user_solo_stats WHERE user_id = ?",
        )
        .get(userId);
      const current = parseStatsJson(statsRow?.stats_json);
      merged = mergePlayerStats(current, delta);
      this.db.run(
        `INSERT INTO user_solo_stats (user_id, stats_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET stats_json = excluded.stats_json, updated_at = excluded.updated_at`,
        [userId, JSON.stringify(merged), nowMs],
      );
      this.db.run(
        `INSERT INTO solo_matches (user_id, played_at, opponent_name, difficulty, my_score, opponent_score, won, longest_rally, duration_seconds)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          entry.playedAt,
          sanitizePlayerName(entry.opponentName, `Bot (${diff})`),
          diff,
          entry.myScore,
          entry.opponentScore,
          entry.won ? 1 : 0,
          entry.longestRally,
          entry.durationSeconds,
        ],
      );
    });
    tx();
    const profile = this.getUserProfile(userId);
    return {
      soloStats: profile?.soloStats ?? merged,
      soloHistory: profile?.soloHistory ?? [],
    };
  }

  clearSoloStats(userId: string): void {
    const tx = this.db.transaction(() => {
      this.db.run("DELETE FROM user_solo_stats WHERE user_id = ?", [userId]);
      this.db.run("DELETE FROM solo_matches WHERE user_id = ?", [userId]);
    });
    tx();
  }

  recordOnlineMatch(
    userId: string,
    delta: Readonly<PlayerStats>,
    entry: MatchHistoryEntry,
    nowMs = Date.now(),
  ): void {
    const tx = this.db.transaction(() => {
      const statsRow = this.db
        .query<StatsRow, [string]>(
          "SELECT stats_json FROM user_stats WHERE user_id = ?",
        )
        .get(userId);
      const current = parseStatsJson(statsRow?.stats_json);
      const merged = mergePlayerStats(current, delta);
      this.db.run(
        `INSERT INTO user_stats (user_id, stats_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET stats_json = excluded.stats_json, updated_at = excluded.updated_at`,
        [userId, JSON.stringify(merged), nowMs],
      );
      this.db.run(
        `INSERT INTO matches (user_id, played_at, opponent_name, my_score, opponent_score, won, longest_rally, duration_seconds)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          entry.playedAt,
          sanitizePlayerName(entry.opponentName, "Player"),
          entry.myScore,
          entry.opponentScore,
          entry.won ? 1 : 0,
          entry.longestRally,
          entry.durationSeconds,
        ],
      );
    });
    tx();
  }

  isIpBanned(ip: string): boolean {
    if (!ip || ip === "unknown") return false;
    const row = this.db
      .query<ExistsRow, [string]>(
        "SELECT 1 AS found FROM banned_ips WHERE ip = ?",
      )
      .get(ip);
    return row !== null;
  }

  banIp(ip: string, reason = "", nowMs = Date.now()): void {
    this.db.run(
      "INSERT OR REPLACE INTO banned_ips (ip, reason, created_at) VALUES (?, ?, ?)",
      [ip, reason, nowMs],
    );
  }

  pruneExpiredSessions(nowMs = Date.now()): void {
    this.db.run("DELETE FROM sessions WHERE expires_at <= ?", [nowMs]);
  }

  close(): void {
    this.db.close();
  }
}
