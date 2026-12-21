export type OAuthProviderId = "discord" | "google" | "github";

export interface OAuthCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface OAuthConfig {
  readonly discord: OAuthCredentials | null;
  readonly google: OAuthCredentials | null;
  readonly github: OAuthCredentials | null;
}

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  /**
   * Browser origins allowed to open WebSockets and call the API, e.g.
   * `https://volley.example.com`. Empty = allow any origin (local dev only).
   */
  readonly allowedOrigins: readonly string[];
  readonly maxRooms: number;
  /** Rooms one IP may create per minute. */
  readonly roomCreatesPerMinute: number;
  /**
   * Request header that carries the real client IP when the server sits
   * behind a trusted proxy (e.g. `CF-Connecting-IP`). Empty = use the socket
   * address. Only set this if clients cannot reach the server directly.
   */
  readonly clientIpHeader: string;
  /** Path to SQLite database file; empty string uses an in-memory database. */
  readonly sqlitePath: string;
  /** Public site origin used for OAuth callback URLs (e.g. https://cursorvolley.kogical.com). */
  readonly publicBaseUrl: string;
  /** Whether to set the `Secure` attribute on auth cookies. */
  readonly cookieSecure: boolean;
  /** Configured OAuth providers (only providers with both ID and secret are enabled). */
  readonly oauth: OAuthConfig;
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  name: string,
  max: number,
): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    throw new Error(`Invalid ${name}: ${raw}`);
  }
  return parsed;
}

function parseOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter((o) => o.length > 0 && o !== "*");
}

function parseOAuthCreds(
  clientId: string | undefined,
  clientSecret: string | undefined,
): OAuthCredentials | null {
  const id = clientId?.trim();
  const secret = clientSecret?.trim();
  if (!id || !secret) return null;
  return { clientId: id, clientSecret: secret };
}

export function loadConfig(
  env: Readonly<Record<string, string | undefined>>,
): ServerConfig {
  const port = parsePositiveInt(env["PORT"], 3001, "PORT", 65535);
  const publicBaseUrl = (
    env["PUBLIC_BASE_URL"] ??
    env["PUBLIC_SERVER_URL"] ??
    `http://127.0.0.1:${port}`
  )
    .trim()
    .replace(/\/+$/, "");
  const cookieSecure =
    env["COOKIE_SECURE"] === "1" ||
    env["COOKIE_SECURE"] === "true" ||
    publicBaseUrl.startsWith("https://");

  return {
    host: env["HOST"]?.trim() || "0.0.0.0",
    port,
    allowedOrigins: parseOrigins(env["ALLOWED_ORIGINS"]),
    maxRooms: parsePositiveInt(env["MAX_ROOMS"], 250, "MAX_ROOMS", 10000),
    roomCreatesPerMinute: parsePositiveInt(
      env["ROOM_CREATES_PER_MINUTE"],
      12,
      "ROOM_CREATES_PER_MINUTE",
      10000,
    ),
    clientIpHeader: env["CLIENT_IP_HEADER"]?.trim().toLowerCase() ?? "",
    sqlitePath: env["SQLITE_PATH"]?.trim() ?? "",
    publicBaseUrl,
    cookieSecure,
    oauth: {
      discord: parseOAuthCreds(
        env["DISCORD_CLIENT_ID"],
        env["DISCORD_CLIENT_SECRET"],
      ),
      google: parseOAuthCreds(
        env["GOOGLE_CLIENT_ID"],
        env["GOOGLE_CLIENT_SECRET"],
      ),
      github: parseOAuthCreds(
        env["GITHUB_CLIENT_ID"],
        env["GITHUB_CLIENT_SECRET"],
      ),
    },
  };
}
