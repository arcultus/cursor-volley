import {
  createEmptySoloStatsByDifficulty,
  createEmptyStats,
} from "@cursor-volley/game/sim";
import type {
  MatchHistoryEntry,
  PlayerStats,
  SoloStatsByDifficulty,
} from "@cursor-volley/game/sim";
import { normalizeServerUrl } from "./serverUrl.ts";

export type OAuthProviderId = "discord" | "google" | "github";

export interface AccountUser {
  readonly id: string;
  readonly provider: OAuthProviderId;
  readonly displayName: string;
  readonly createdAt: number;
}

export interface MePayload {
  readonly user: AccountUser | null;
  readonly stats: PlayerStats | null;
  readonly history: readonly MatchHistoryEntry[];
  readonly soloStats: PlayerStats | null;
  readonly soloStatsByDifficulty: SoloStatsByDifficulty | null;
  readonly soloHistory: readonly MatchHistoryEntry[];
  readonly providers: readonly OAuthProviderId[];
}

function asRecord(v: unknown): Record<string, unknown> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  // UNSAFE-CAST(json): narrowed to non-null, non-array object above.
  return v as Record<string, unknown>;
}

function isProvider(v: unknown): v is OAuthProviderId {
  return v === "discord" || v === "google" || v === "github";
}

function parseUser(v: unknown): AccountUser | null {
  const o = asRecord(v);
  if (!o) return null;
  const id = o["id"];
  const provider = o["provider"];
  const displayName = o["displayName"];
  const createdAt = o["createdAt"];
  if (
    typeof id !== "string" ||
    !isProvider(provider) ||
    typeof displayName !== "string" ||
    typeof createdAt !== "number"
  ) {
    return null;
  }
  return { id, provider, displayName, createdAt };
}

function parseStats(v: unknown): PlayerStats {
  const raw = asRecord(v);
  // UNSAFE-CAST(json): merged over full default PlayerStats below.
  return raw
    ? { ...createEmptyStats(), ...(raw as Partial<PlayerStats>) }
    : createEmptyStats();
}

function parseStatsByDifficulty(v: unknown): SoloStatsByDifficulty {
  const raw = asRecord(v);
  if (!raw) return createEmptySoloStatsByDifficulty();
  return {
    easy: parseStats(raw["easy"]),
    normal: parseStats(raw["normal"]),
    hard: parseStats(raw["hard"]),
  };
}

function parseHistory(v: unknown): MatchHistoryEntry[] {
  // UNSAFE-CAST(json): validated array of server-authored match records.
  return Array.isArray(v) ? (v as MatchHistoryEntry[]) : [];
}

export function authLoginUrl(
  serverUrl: string,
  provider: OAuthProviderId,
): string {
  const { httpBase } = normalizeServerUrl(serverUrl);
  return `${httpBase}/api/auth/${provider}`;
}

export async function fetchMe(
  serverUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<MePayload> {
  const empty: MePayload = {
    user: null,
    stats: null,
    history: [],
    soloStats: null,
    soloStatsByDifficulty: null,
    soloHistory: [],
    providers: [],
  };
  try {
    const { httpBase } = normalizeServerUrl(serverUrl);
    const res = await fetcher(`${httpBase}/api/me`, {
      credentials: "include",
    });
    if (!res.ok) return empty;
    const o = asRecord(await res.json());
    if (!o) return empty;
    const providers = Array.isArray(o["providers"])
      ? o["providers"].filter(isProvider)
      : [];
    const user = parseUser(o["user"]);
    if (!user) return { ...empty, providers };
    return {
      user,
      stats: parseStats(o["stats"]),
      history: parseHistory(o["history"]),
      soloStats: parseStats(o["soloStats"]),
      soloStatsByDifficulty: parseStatsByDifficulty(o["soloStatsByDifficulty"]),
      soloHistory: parseHistory(o["soloHistory"]),
      providers,
    };
  } catch {
    return empty;
  }
}

export async function recordRemoteSoloMatch(
  serverUrl: string,
  delta: Readonly<PlayerStats>,
  entry: MatchHistoryEntry,
  fetcher: typeof fetch = fetch,
): Promise<{
  soloStats: PlayerStats;
  soloStatsByDifficulty: SoloStatsByDifficulty;
  soloHistory: readonly MatchHistoryEntry[];
} | null> {
  try {
    const { httpBase } = normalizeServerUrl(serverUrl);
    const res = await fetcher(`${httpBase}/api/me/solo-match`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ delta, entry }),
    });
    if (!res.ok) return null;
    const o = asRecord(await res.json());
    if (!o) return null;
    return {
      soloStats: parseStats(o["soloStats"]),
      soloStatsByDifficulty: parseStatsByDifficulty(o["soloStatsByDifficulty"]),
      soloHistory: parseHistory(o["soloHistory"]),
    };
  } catch {
    return null;
  }
}

export async function clearRemoteSoloStats(
  serverUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const { httpBase } = normalizeServerUrl(serverUrl);
    const res = await fetcher(`${httpBase}/api/me/solo-stats`, {
      method: "DELETE",
      credentials: "include",
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function updateDisplayName(
  serverUrl: string,
  displayName: string,
  fetcher: typeof fetch = fetch,
): Promise<AccountUser | null> {
  const { httpBase } = normalizeServerUrl(serverUrl);
  const res = await fetcher(`${httpBase}/api/me`, {
    method: "PATCH",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName }),
  });
  if (!res.ok) return null;
  const o = asRecord(await res.json());
  return o ? parseUser(o["user"]) : null;
}

export async function logoutAccount(
  serverUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const { httpBase } = normalizeServerUrl(serverUrl);
  await fetcher(`${httpBase}/api/auth/logout`, {
    method: "POST",
    credentials: "include",
  });
}

export async function deleteAccount(
  serverUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const { httpBase } = normalizeServerUrl(serverUrl);
  const res = await fetcher(`${httpBase}/api/me`, {
    method: "DELETE",
    credentials: "include",
  });
  return res.ok;
}
