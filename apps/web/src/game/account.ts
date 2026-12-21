import { createEmptyStats } from "@cursor-volley/game";
import type { MatchHistoryEntry, PlayerStats } from "@cursor-volley/game";
import { normalizeServerUrl } from "./transport.ts";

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
  try {
    const { httpBase } = normalizeServerUrl(serverUrl);
    const res = await fetcher(`${httpBase}/api/me`, {
      credentials: "include",
    });
    if (!res.ok) {
      return { user: null, stats: null, history: [], providers: [] };
    }
    const o = asRecord(await res.json());
    if (!o) return { user: null, stats: null, history: [], providers: [] };
    const providers = Array.isArray(o["providers"])
      ? o["providers"].filter(isProvider)
      : [];
    const user = parseUser(o["user"]);
    if (!user) return { user: null, stats: null, history: [], providers };
    const rawStats = asRecord(o["stats"]);
    // UNSAFE-CAST(json): merged over full default PlayerStats below.
    const stats: PlayerStats = rawStats
      ? { ...createEmptyStats(), ...(rawStats as Partial<PlayerStats>) }
      : createEmptyStats();
    // UNSAFE-CAST(json): validated array of server-authored match records.
    const history = Array.isArray(o["history"])
      ? (o["history"] as MatchHistoryEntry[])
      : [];
    return { user, stats, history, providers };
  } catch {
    return { user: null, stats: null, history: [], providers: [] };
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
