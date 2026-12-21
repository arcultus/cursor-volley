export interface LobbyStats {
  readonly onlinePlayers: number;
  readonly waitingPublicRooms: number;
  readonly activeRooms: number;
}

/** Normalize a configured server address into its HTTP and WebSocket bases. */
export function normalizeServerUrl(raw: string): {
  httpBase: string;
  wsBase: string;
} {
  let trimmed = raw.trim().replace(/\/+$/, "");
  if (!/^[a-z]+:\/\//i.test(trimmed)) trimmed = `http://${trimmed}`;
  const httpBase = trimmed
    .replace(/^wss:\/\//i, "https://")
    .replace(/^ws:\/\//i, "http://");
  const wsBase = httpBase
    .replace(/^https:\/\//i, "wss://")
    .replace(/^http:\/\//i, "ws://");
  return { httpBase, wsBase };
}

/** GET /api/lobby: lightweight live count for the Quick Match button. */
export async function fetchLobbyStats(
  serverUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<LobbyStats | null> {
  try {
    const { httpBase } = normalizeServerUrl(serverUrl);
    const res = await fetcher(`${httpBase}/api/lobby`);
    if (!res.ok) return null;
    const data: unknown = await res.json();
    if (typeof data !== "object" || data === null) return null;
    const rec = data as Record<string, unknown>;
    const onlinePlayers =
      typeof rec["onlinePlayers"] === "number" ? rec["onlinePlayers"] : 0;
    const waitingPublicRooms =
      typeof rec["waitingPublicRooms"] === "number"
        ? rec["waitingPublicRooms"]
        : 0;
    const activeRooms =
      typeof rec["activeRooms"] === "number" ? rec["activeRooms"] : 0;
    return { onlinePlayers, waitingPublicRooms, activeRooms };
  } catch {
    return null;
  }
}
