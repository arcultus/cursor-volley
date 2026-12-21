import {
  APP_VERSION,
  createEmptySoloStatsByDifficulty,
  createEmptyStats,
  encodeMessage,
  FIXED_DT,
  MAX_CLIENT_MESSAGE_BYTES,
  parseClientMessage,
  sanitizePlayerName,
  sanitizeRoomCode,
  TICK_RATE,
} from "@cursor-volley/game";
import type {
  MatchCompleteInfo,
  MatchHistoryEntry,
  PlayerStats,
} from "@cursor-volley/game";
import {
  buildCookie,
  OAuthManager,
  parseProviderId,
  readCookie,
  SESSION_COOKIE_NAME,
} from "./auth.ts";
import type { SocketData } from "./broker.ts";
import type { ServerConfig } from "./config.ts";
import { AppDatabase } from "./db.ts";
import type { UserRecord } from "./db.ts";
import { serverLogger } from "./logger.ts";
import { RoomManager } from "./rooms.ts";
import type { ManagedRoom } from "./rooms.ts";

export const SERVER_VERSION = APP_VERSION;

function asPlainObject(v: unknown): Record<string, unknown> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  // UNSAFE-CAST(json): narrowed to non-null, non-array object above.
  return v as Record<string, unknown>;
}

function clampInt(v: unknown, max: number): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return 0;
  return Math.min(max, Math.round(v));
}

function parseSoloMatchPayload(
  raw: unknown,
  nowMs: number,
): { delta: PlayerStats; entry: MatchHistoryEntry } | null {
  const root = asPlainObject(raw);
  if (!root) return null;
  const rawDelta = asPlainObject(root["delta"]);
  const rawEntry = asPlainObject(root["entry"]);
  if (!rawDelta || !rawEntry) return null;

  const diffRaw = rawEntry["difficulty"];
  const difficulty =
    diffRaw === "easy" || diffRaw === "normal" || diffRaw === "hard"
      ? diffRaw
      : "normal";
  const myScore = clampInt(rawEntry["myScore"], 99);
  const opponentScore = clampInt(rawEntry["opponentScore"], 99);
  if (myScore === 0 && opponentScore === 0) return null;
  const won = rawEntry["won"] === true;
  const longestRally = clampInt(rawEntry["longestRally"], 500);
  const durationSeconds = clampInt(rawEntry["durationSeconds"], 7200);

  const delta = createEmptyStats();
  delta.matchesPlayed = 1;
  delta.wins = won ? 1 : 0;
  delta.losses = won ? 0 : 1;
  delta.currentStreak = won ? 1 : 0;
  delta.bestStreak = won ? 1 : 0;
  delta.shutouts = won && opponentScore === 0 ? 1 : 0;
  delta.deuceWins = won && myScore > 11 ? 1 : 0;
  delta.biggestComeback = clampInt(rawDelta["biggestComeback"], 99);
  delta.pointsWon = myScore;
  delta.pointsLost = opponentScore;
  delta.rallySeconds = clampInt(rawDelta["rallySeconds"], 7200);
  delta.longestRally = longestRally;
  delta.normalHits = clampInt(rawDelta["normalHits"], 5000);
  delta.powerHits = clampInt(rawDelta["powerHits"], 1000);
  delta.powerDashes = Math.max(
    delta.powerHits,
    clampInt(rawDelta["powerDashes"], 2000),
  );
  delta.fastestShot = clampInt(rawDelta["fastestShot"], 2500);
  delta.hardestNormalHit = clampInt(rawDelta["hardestNormalHit"], 2500);
  delta.totalTouches = clampInt(rawDelta["totalTouches"], 6000);
  delta.possessions = clampInt(rawDelta["possessions"], 2000);
  delta.maxJuggles = clampInt(rawDelta["maxJuggles"], 500);
  delta.floorDigs = clampInt(rawDelta["floorDigs"], 1000);
  delta.aces = clampInt(rawDelta["aces"], myScore);
  delta.powerAces = clampInt(rawDelta["powerAces"], delta.aces);
  delta.ceilingHits = clampInt(rawDelta["ceilingHits"], 1000);
  delta.wallPoints = clampInt(rawDelta["wallPoints"], myScore);
  delta.netTapePoints = clampInt(rawDelta["netTapePoints"], myScore);
  delta.untouchedDrops = clampInt(rawDelta["untouchedDrops"], opponentScore);
  delta.shankedSaves = clampInt(rawDelta["shankedSaves"], opponentScore);
  delta.selfOwns = clampInt(rawDelta["selfOwns"], opponentScore);
  delta.stallsCommitted = clampInt(rawDelta["stallsCommitted"], opponentScore);
  delta.stallsForced = clampInt(rawDelta["stallsForced"], myScore);

  const entry: MatchHistoryEntry = {
    playedAt: nowMs,
    opponentName: `Bot (${difficulty})`,
    myScore,
    opponentScore,
    won,
    longestRally,
    durationSeconds,
    mode: "solo",
    difficulty,
  };
  return { delta, entry };
}

export interface RunningServer {
  readonly server: Bun.Server<SocketData>;
  readonly rooms: RoomManager;
  readonly db: AppDatabase;
  stop(): Promise<void>;
}

/** Monotonic wall-ish clock: never jumps when the system time is adjusted. */
export function monotonicNow(): number {
  return performance.timeOrigin + performance.now();
}

/** Fixed-window per-key counter (room creation per IP). */
class WindowLimiter {
  private readonly hits = new Map<string, { count: number; start: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}
  allow(key: string, nowMs: number): boolean {
    const entry = this.hits.get(key);
    if (!entry || nowMs - entry.start >= this.windowMs) {
      this.hits.set(key, { count: 1, start: nowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }
  sweep(nowMs: number): void {
    for (const [key, entry] of this.hits) {
      if (nowMs - entry.start >= this.windowMs) this.hits.delete(key);
    }
  }
}

const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export function startServer(config: ServerConfig): RunningServer {
  const log = serverLogger("server");
  const authLog = serverLogger("auth");
  const roomLog = serverLogger("room");
  const db = new AppDatabase(config.sqlitePath);
  const oauth = new OAuthManager(
    config.oauth,
    config.publicBaseUrl,
    config.cookieSecure,
  );

  const recordMatchStats = (
    room: ManagedRoom,
    info: MatchCompleteInfo,
  ): void => {
    const playedAt = Date.now();
    const leftUser = info.leftPeerId
      ? room.peerUsers.get(info.leftPeerId)
      : undefined;
    const rightUser = info.rightPeerId
      ? room.peerUsers.get(info.rightPeerId)
      : undefined;
    // Do not record self-play if the same account somehow joins both seats.
    if (leftUser && rightUser && leftUser === rightUser) return;

    roomLog.info("match finished", {
      room: room.engine.code,
      public: room.isPublic,
      winner: info.winner,
      leftName: info.leftName,
      rightName: info.rightName,
      leftScore: info.scores.left,
      rightScore: info.scores.right,
      longestRally: info.longestRally,
      durationSeconds: info.durationSeconds,
    });

    if (leftUser) {
      db.recordOnlineMatch(
        leftUser,
        info.leftStats,
        {
          playedAt,
          opponentName: info.rightName,
          myScore: info.scores.left,
          opponentScore: info.scores.right,
          won: info.winner === "left",
          longestRally: info.longestRally,
          durationSeconds: info.durationSeconds,
          mode: "online",
        },
        playedAt,
      );
    }
    if (rightUser) {
      db.recordOnlineMatch(
        rightUser,
        info.rightStats,
        {
          playedAt,
          opponentName: info.leftName,
          myScore: info.scores.right,
          opponentScore: info.scores.left,
          won: info.winner === "right",
          longestRally: info.longestRally,
          durationSeconds: info.durationSeconds,
          mode: "online",
        },
        playedAt,
      );
    }
  };

  const rooms = new RoomManager(config.maxRooms, recordMatchStats);
  const createLimiter = new WindowLimiter(config.roomCreatesPerMinute, 60_000);
  const soloMatchLimiter = new WindowLimiter(30, 60_000);
  const allowAnyOrigin = config.allowedOrigins.length === 0;
  const decoder = new TextDecoder();

  /** Origin to echo in CORS headers, or null if the origin is not allowed. */
  function allowedOrigin(request: Request): string | null {
    const origin = request.headers.get("origin");
    if (allowAnyOrigin) return origin ?? "*";
    if (origin && config.allowedOrigins.includes(origin)) return origin;
    return null;
  }

  function clientIp(
    request: Request,
    bunServer: Bun.Server<SocketData>,
  ): string {
    const forwarded = config.clientIpHeader
      ? request.headers.get(config.clientIpHeader)?.split(",")[0]?.trim()
      : undefined;
    return forwarded || (bunServer.requestIP(request)?.address ?? "unknown");
  }

  function sessionUser(request: Request): UserRecord | null {
    const token = readCookie(request, SESSION_COOKIE_NAME);
    if (!token) return null;
    const user = db.getUserBySessionToken(token, Date.now());
    if (!user || user.banned) return null;
    return user;
  }

  function respond(
    request: Request,
    data: unknown,
    status = 200,
    extraHeaders?: Record<string, string>,
    cookies?: readonly string[],
  ): Response {
    const headers = new Headers({
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    });
    const origin = allowedOrigin(request);
    if (origin) {
      headers.set("access-control-allow-origin", origin);
      headers.set(
        "access-control-allow-methods",
        "GET, POST, PATCH, DELETE, OPTIONS",
      );
      headers.set("access-control-allow-headers", "content-type");
      if (origin !== "*") {
        headers.set("access-control-allow-credentials", "true");
      }
      headers.set("vary", "origin");
    }
    if (cookies) {
      for (const cookie of cookies) headers.append("set-cookie", cookie);
    }
    if (data === null) return new Response(null, { status, headers });
    return Response.json(data, { status, headers });
  }

  function redirectResponse(
    location: string,
    cookies?: readonly string[],
  ): Response {
    const headers = new Headers({
      location,
      "cache-control": "no-store",
    });
    if (cookies) {
      for (const cookie of cookies) headers.append("set-cookie", cookie);
    }
    return new Response(null, { status: 302, headers });
  }

  const server = Bun.serve<SocketData>({
    hostname: config.host,
    port: config.port,
    async fetch(request, bunServer) {
      const url = new URL(request.url);
      const now = monotonicNow();

      if (request.method === "OPTIONS") return respond(request, null, 204);

      if (request.method === "GET" && url.pathname === "/health") {
        const lobby = rooms.getLobbyStats(now);
        return respond(request, {
          status: "ok",
          service: "cursor-volley-server",
          version: SERVER_VERSION,
          tickRate: TICK_RATE,
          rooms: rooms.count,
          onlinePlayers: lobby.onlinePlayers,
          waitingPublicRooms: lobby.waitingPublicRooms,
        });
      }

      if (request.method === "GET" && url.pathname === "/") {
        return respond(request, {
          service: "cursor-volley-server",
          version: SERVER_VERSION,
          health: "/health",
          lobby: "/api/lobby",
          createRoom: "POST /api/rooms",
          matchmake: "POST /api/matchmake",
          websocket: "/ws?room=CODE&name=NAME",
        });
      }

      if (request.method === "GET" && url.pathname === "/api/lobby") {
        return respond(request, rooms.getLobbyStats(now));
      }

      // -----------------------------------------------------------------------
      // Auth & Profile API

      if (request.method === "GET" && url.pathname === "/api/auth/providers") {
        return respond(request, { providers: oauth.enabledProviders() });
      }

      if (
        request.method === "GET" &&
        url.pathname.startsWith("/api/auth/") &&
        !url.pathname.endsWith("/callback")
      ) {
        const providerRaw = url.pathname.slice("/api/auth/".length);
        const provider = parseProviderId(providerRaw);
        if (!provider) {
          return respond(request, { error: "Unknown auth provider" }, 404);
        }
        try {
          const started = await oauth.beginLogin(provider, Date.now());
          if (!started) {
            return respond(
              request,
              { error: "This sign-in provider is not configured." },
              404,
            );
          }
          return redirectResponse(started.redirectUrl, [started.bindCookie]);
        } catch (err) {
          authLog.warn("oauth start failed", {
            provider,
            ip: clientIp(request, bunServer),
            error: err instanceof Error ? err.message : String(err),
          });
          return redirectResponse(`${config.publicBaseUrl}/?authError=start`);
        }
      }

      if (
        request.method === "GET" &&
        url.pathname.startsWith("/api/auth/") &&
        url.pathname.endsWith("/callback")
      ) {
        const providerRaw = url.pathname.slice(
          "/api/auth/".length,
          -"/callback".length,
        );
        const provider = parseProviderId(providerRaw);
        if (!provider) {
          return redirectResponse(
            `${config.publicBaseUrl}/?authError=provider`,
            [oauth.clearBindCookie()],
          );
        }
        try {
          const identity = await oauth.finishLogin(
            provider,
            url,
            request,
            Date.now(),
          );
          if (!identity) {
            return redirectResponse(
              `${config.publicBaseUrl}/?authError=failed`,
              [oauth.clearBindCookie()],
            );
          }
          const user = db.upsertOAuthUser(
            identity.provider,
            identity.providerUserId,
            identity.suggestedName,
            Date.now(),
          );
          if (user.banned) {
            authLog.warn("banned user login blocked", {
              provider,
              userId: user.id,
              ip: clientIp(request, bunServer),
            });
            return redirectResponse(
              `${config.publicBaseUrl}/?authError=banned`,
              [oauth.clearBindCookie()],
            );
          }
          const sessionToken = db.createSession(user.id, Date.now());
          authLog.info("oauth sign-in", {
            provider,
            userId: user.id,
            displayName: user.displayName,
            ip: clientIp(request, bunServer),
          });
          const sessionCookie = buildCookie(SESSION_COOKIE_NAME, sessionToken, {
            maxAgeSeconds: SESSION_MAX_AGE_SECONDS,
            secure: config.cookieSecure,
          });
          return redirectResponse(`${config.publicBaseUrl}/`, [
            sessionCookie,
            oauth.clearBindCookie(),
          ]);
        } catch (err) {
          authLog.warn("oauth callback failed", {
            provider,
            ip: clientIp(request, bunServer),
            error: err instanceof Error ? err.message : String(err),
          });
          return redirectResponse(`${config.publicBaseUrl}/?authError=failed`, [
            oauth.clearBindCookie(),
          ]);
        }
      }

      if (request.method === "POST" && url.pathname === "/api/auth/logout") {
        if (!allowedOrigin(request)) {
          return respond(request, { error: "Origin not allowed" }, 403);
        }
        const token = readCookie(request, SESSION_COOKIE_NAME);
        if (token) db.deleteSession(token);
        const clear = buildCookie(SESSION_COOKIE_NAME, "", {
          maxAgeSeconds: 0,
          secure: config.cookieSecure,
        });
        return respond(request, { ok: true }, 200, undefined, [clear]);
      }

      if (request.method === "GET" && url.pathname === "/api/me") {
        const user = sessionUser(request);
        const providers = oauth.enabledProviders();
        if (!user) {
          return respond(request, { user: null, providers });
        }
        const profile = db.getUserProfile(user.id);
        if (!profile) {
          return respond(request, { user: null, providers });
        }
        return respond(request, {
          user: {
            id: profile.user.id,
            provider: profile.user.provider,
            displayName: profile.user.displayName,
            createdAt: profile.user.createdAt,
          },
          stats: profile.stats,
          history: profile.history,
          soloStats: profile.soloStats,
          soloStatsByDifficulty: profile.soloStatsByDifficulty,
          soloHistory: profile.soloHistory,
          providers,
        });
      }

      if (request.method === "POST" && url.pathname === "/api/me/solo-match") {
        if (!allowedOrigin(request)) {
          return respond(request, { error: "Origin not allowed" }, 403);
        }
        const user = sessionUser(request);
        if (!user) {
          return respond(request, { error: "Sign in required" }, 401);
        }
        if (!soloMatchLimiter.allow(user.id, now)) {
          return respond(request, { error: "Too many requests" }, 429);
        }
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return respond(request, { error: "Invalid JSON body" }, 400);
        }
        const parsed = parseSoloMatchPayload(body, Date.now());
        if (!parsed) {
          return respond(request, { error: "Invalid solo match payload" }, 400);
        }
        const updated = db.recordSoloMatch(
          user.id,
          parsed.delta,
          parsed.entry,
          Date.now(),
        );
        return respond(request, updated, 201);
      }

      if (
        request.method === "DELETE" &&
        url.pathname === "/api/me/solo-stats"
      ) {
        if (!allowedOrigin(request)) {
          return respond(request, { error: "Origin not allowed" }, 403);
        }
        const user = sessionUser(request);
        if (!user) {
          return respond(request, { error: "Sign in required" }, 401);
        }
        db.clearSoloStats(user.id);
        return respond(request, {
          ok: true,
          soloStats: createEmptyStats(),
          soloStatsByDifficulty: createEmptySoloStatsByDifficulty(),
          soloHistory: [],
        });
      }

      if (request.method === "PATCH" && url.pathname === "/api/me") {
        if (!allowedOrigin(request)) {
          return respond(request, { error: "Origin not allowed" }, 403);
        }
        const user = sessionUser(request);
        if (!user) {
          return respond(request, { error: "Sign in required" }, 401);
        }
        let rawName = "";
        try {
          const parsed: unknown = await request.json();
          if (
            typeof parsed === "object" &&
            parsed !== null &&
            "displayName" in parsed &&
            typeof parsed.displayName === "string"
          ) {
            rawName = parsed.displayName;
          }
        } catch {
          return respond(request, { error: "Invalid JSON body" }, 400);
        }
        const updated = db.updateDisplayName(user.id, rawName);
        if (!updated) {
          return respond(request, { error: "Account not found" }, 404);
        }
        return respond(request, {
          user: {
            id: updated.id,
            provider: updated.provider,
            displayName: updated.displayName,
            createdAt: updated.createdAt,
          },
        });
      }

      if (request.method === "DELETE" && url.pathname === "/api/me") {
        if (!allowedOrigin(request)) {
          return respond(request, { error: "Origin not allowed" }, 403);
        }
        const user = sessionUser(request);
        if (!user) {
          return respond(request, { error: "Sign in required" }, 401);
        }
        db.deleteUser(user.id);
        authLog.info("account deleted", {
          userId: user.id,
          ip: clientIp(request, bunServer),
        });
        const clear = buildCookie(SESSION_COOKIE_NAME, "", {
          maxAgeSeconds: 0,
          secure: config.cookieSecure,
        });
        return respond(request, { ok: true }, 200, undefined, [clear]);
      }

      // -----------------------------------------------------------------------
      // Rooms & Quick Match API

      if (request.method === "POST" && url.pathname === "/api/rooms") {
        if (!allowedOrigin(request)) {
          return respond(request, { error: "Origin not allowed" }, 403);
        }
        const ip = clientIp(request, bunServer);
        if (db.isIpBanned(ip)) {
          return respond(request, { error: "Access denied." }, 403);
        }
        if (!createLimiter.allow(ip, now)) {
          return respond(
            request,
            { error: "Too many rooms created. Try again in a minute." },
            429,
            { "retry-after": "60" },
          );
        }
        const created = rooms.createRoom(now, false);
        if (!created) {
          return respond(
            request,
            { error: "The server is full right now." },
            503,
          );
        }
        roomLog.info("room created", {
          room: created.engine.code,
          public: false,
          ip,
        });
        return respond(
          request,
          { ...created.engine.getSummary(now), public: false },
          201,
        );
      }

      if (request.method === "POST" && url.pathname === "/api/matchmake") {
        if (!allowedOrigin(request)) {
          return respond(request, { error: "Origin not allowed" }, 403);
        }
        const ip = clientIp(request, bunServer);
        if (db.isIpBanned(ip)) {
          return respond(request, { error: "Access denied." }, 403);
        }
        if (!createLimiter.allow(ip, now)) {
          return respond(
            request,
            { error: "Too many matchmaking requests. Try again in a minute." },
            429,
            { "retry-after": "60" },
          );
        }
        const result = rooms.findOrCreatePublicRoom(now);
        if (!result) {
          return respond(
            request,
            { error: "The server is full right now." },
            503,
          );
        }
        roomLog.info("matchmake", {
          room: result.room.engine.code,
          matched: result.matched,
          ip,
        });
        return respond(
          request,
          {
            ...result.room.engine.getSummary(now),
            public: true,
            matched: result.matched,
          },
          result.matched ? 200 : 201,
        );
      }

      if (request.method === "GET" && url.pathname.startsWith("/api/rooms/")) {
        const code = sanitizeRoomCode(url.pathname.slice("/api/rooms/".length));
        if (!code) return respond(request, { error: "Invalid room code" }, 400);
        const managed = rooms.getRoom(code);
        if (!managed) return respond(request, { error: "Room not found" }, 404);
        return respond(request, {
          ...managed.engine.getSummary(now),
          public: managed.isPublic,
        });
      }

      if (url.pathname === "/ws") {
        if (!allowedOrigin(request)) {
          return respond(request, { error: "Origin not allowed" }, 403);
        }
        const ip = clientIp(request, bunServer);
        if (db.isIpBanned(ip)) {
          return respond(request, { error: "Access denied." }, 403);
        }
        const roomCode = sanitizeRoomCode(url.searchParams.get("room") ?? "");
        if (!roomCode) {
          return respond(request, { error: "Invalid room code" }, 400);
        }
        const room = rooms.getRoom(roomCode);
        if (!room) return respond(request, { error: "Room not found" }, 404);
        if (room.engine.playerCount >= 2) {
          return respond(request, { error: "This room is full." }, 409);
        }
        const authed = sessionUser(request);
        const queryName = url.searchParams.get("name");
        const name = authed
          ? authed.displayName
          : sanitizePlayerName(queryName, "Player");
        const peerId = crypto.randomUUID();
        const upgraded = bunServer.upgrade(request, {
          data: { roomCode, peerId, name, userId: authed?.id ?? null, ip },
        });
        if (upgraded) return undefined;
        return respond(
          request,
          { error: "WebSocket upgrade failed (HTTP/1.1 upgrade required)" },
          426,
        );
      }

      return respond(request, { error: "Not found" }, 404);
    },
    websocket: {
      maxPayloadLength: MAX_CLIENT_MESSAGE_BYTES * 4,
      idleTimeout: 30,
      perMessageDeflate: false,
      open(ws) {
        const { roomCode, peerId, name, userId, ip } = ws.data;
        const managed = rooms.getRoom(roomCode);
        if (!managed) {
          ws.close(1008, "room_gone");
          return;
        }
        const now = monotonicNow();
        rooms.consumeReservation(managed, now);
        managed.broker.register(peerId, ws);
        if (userId) managed.peerUsers.set(peerId, userId);
        const result = managed.engine.join(peerId, name, now);
        if (!result.ok) {
          ws.send(
            encodeMessage({
              type: "error",
              code: result.code,
              message: result.message,
            }),
          );
          managed.peerUsers.delete(peerId);
          managed.broker.unregister(peerId);
          ws.close(1008, result.code);
          return;
        }
        roomLog.info("player joined", {
          room: roomCode,
          public: managed.isPublic,
          seat: result.seat,
          name,
          userId,
          ip,
          players: managed.engine.playerCount,
        });
      },
      message(ws, raw) {
        const managed = rooms.getRoom(ws.data.roomCode);
        if (!managed) return;
        const text = typeof raw === "string" ? raw : decoder.decode(raw);
        const parsed = parseClientMessage(text);
        if (!parsed) {
          log.warn("bad websocket message", {
            room: ws.data.roomCode,
            name: ws.data.name,
            ip: ws.data.ip,
          });
          ws.close(1003, "bad_message");
          return;
        }
        const result = managed.engine.handleMessage(
          ws.data.peerId,
          parsed,
          monotonicNow(),
        );
        if (result === "kick") {
          log.warn("player rate-limited", {
            room: ws.data.roomCode,
            name: ws.data.name,
            userId: ws.data.userId,
            ip: ws.data.ip,
          });
          ws.close(1008, "rate_limited");
        }
      },
      close(ws) {
        const managed = rooms.getRoom(ws.data.roomCode);
        if (!managed) return;
        managed.peerUsers.delete(ws.data.peerId);
        managed.engine.leave(ws.data.peerId, monotonicNow());
        managed.broker.unregister(ws.data.peerId);
        roomLog.info("player left", {
          room: ws.data.roomCode,
          name: ws.data.name,
          userId: ws.data.userId,
          ip: ws.data.ip,
          players: managed.engine.playerCount,
        });
      },
    },
  });

  // Self-correcting 60 Hz scheduler: aims each wake-up at the next tick
  // boundary so snapshots leave at an even cadence (setInterval drifts).
  const tickMs = FIXED_DT * 1000;
  let nextAt = monotonicNow() + tickMs;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSweep = monotonicNow();
  const loop = (): void => {
    const now = monotonicNow();
    rooms.tickAll(now);
    if (now - lastSweep > 60_000) {
      createLimiter.sweep(now);
      soloMatchLimiter.sweep(now);
      oauth.sweep(Date.now());
      db.pruneExpiredSessions(Date.now());
      lastSweep = now;
    }
    nextAt += tickMs;
    if (nextAt < now) nextAt = now + tickMs;
    timer = setTimeout(loop, Math.max(0, nextAt - monotonicNow()));
  };
  timer = setTimeout(loop, tickMs);

  return {
    server,
    rooms,
    db,
    async stop() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      await server.stop(true);
      db.close();
    },
  };
}
