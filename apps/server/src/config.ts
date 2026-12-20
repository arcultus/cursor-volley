export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly corsOrigin: string;
  readonly maxRooms: number;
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

export function loadConfig(
  env: Readonly<Record<string, string | undefined>>,
): ServerConfig {
  return {
    host: env["HOST"]?.trim() || "0.0.0.0",
    port: parsePositiveInt(env["PORT"], 3001, "PORT", 65535),
    corsOrigin: env["CORS_ORIGIN"]?.trim() || "*",
    maxRooms: parsePositiveInt(env["MAX_ROOMS"], 250, "MAX_ROOMS", 10000),
  };
}
