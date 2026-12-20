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

export function loadConfig(
  env: Readonly<Record<string, string | undefined>>,
): ServerConfig {
  return {
    host: env["HOST"]?.trim() || "0.0.0.0",
    port: parsePositiveInt(env["PORT"], 3001, "PORT", 65535),
    allowedOrigins: parseOrigins(env["ALLOWED_ORIGINS"]),
    maxRooms: parsePositiveInt(env["MAX_ROOMS"], 250, "MAX_ROOMS", 10000),
    roomCreatesPerMinute: parsePositiveInt(
      env["ROOM_CREATES_PER_MINUTE"],
      12,
      "ROOM_CREATES_PER_MINUTE",
      10000,
    ),
    clientIpHeader: env["CLIENT_IP_HEADER"]?.trim().toLowerCase() ?? "",
  };
}
