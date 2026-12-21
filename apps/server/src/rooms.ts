import { generateRoomCode, RoomEngine } from "@cursor-volley/game";
import type { MatchCompleteInfo, RoomSummary } from "@cursor-volley/game";
import { BunRoomBroker, MemoryRoomStorage } from "./broker.ts";

export interface ManagedRoom {
  readonly engine: RoomEngine;
  readonly broker: BunRoomBroker;
  readonly storage: MemoryRoomStorage;
  readonly isPublic: boolean;
  readonly createdAt: number;
  /** Short-lived matchmake reservations (timestamps in ms) to prevent races. */
  reservations: number[];
  /** Authenticated user ID per connected peerId (for authoritative online stats). */
  readonly peerUsers: Map<string, string>;
}

export interface LobbyStats {
  readonly onlinePlayers: number;
  readonly waitingPublicRooms: number;
  readonly activeRooms: number;
}

/** Rooms with nobody in them are deleted after this long. */
export const EMPTY_ROOM_TTL_MS = 2 * 60 * 1000;
/** How long a matchmake slot reservation lasts before expiring. */
const RESERVATION_TTL_MS = 8_000;

/** Owns every live room and drives them all from one tick loop. */
export class RoomManager {
  private readonly rooms = new Map<string, ManagedRoom>();
  private readonly maxRooms: number;
  private readonly onMatchComplete:
    ((room: ManagedRoom, info: MatchCompleteInfo) => void) | undefined;

  constructor(
    maxRooms: number,
    onMatchComplete?: (room: ManagedRoom, info: MatchCompleteInfo) => void,
  ) {
    this.maxRooms = maxRooms;
    this.onMatchComplete = onMatchComplete;
  }

  get count(): number {
    return this.rooms.size;
  }

  /** Create a room with a fresh unguessable code, or null at capacity. */
  createRoom(nowMs: number, isPublic = false): ManagedRoom | null {
    if (this.rooms.size >= this.maxRooms) return null;
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = generateRoomCode(6);
      if (this.rooms.has(code)) continue;
      const broker = new BunRoomBroker();
      const storage = new MemoryRoomStorage();
      const peerUsers = new Map<string, string>();
      const reservations: number[] = [];
      let managed: ManagedRoom | null = null;
      const engine = new RoomEngine({
        code,
        broker,
        storage,
        nowMs,
        onMatchComplete: (info) => {
          if (managed) this.onMatchComplete?.(managed, info);
        },
      });
      managed = {
        engine,
        broker,
        storage,
        isPublic,
        createdAt: nowMs,
        reservations,
        peerUsers,
      };
      storage.saveSummary(engine.getSummary(nowMs));
      this.rooms.set(code, managed);
      return managed;
    }
    return null;
  }

  /**
   * Join the oldest open public room waiting for a second player, or create a
   * fresh public room if none are available.
   */
  findOrCreatePublicRoom(
    nowMs: number,
  ): { readonly room: ManagedRoom; readonly matched: boolean } | null {
    let best: ManagedRoom | null = null;
    for (const managed of this.rooms.values()) {
      if (!managed.isPublic || managed.engine.phase !== "waiting") continue;
      this.pruneReservations(managed, nowMs);
      const occupied = managed.engine.playerCount + managed.reservations.length;
      if (occupied >= 2) continue;
      // Prefer a room that already has a live player waiting over an empty reserved one.
      if (
        !best ||
        managed.engine.playerCount > best.engine.playerCount ||
        (managed.engine.playerCount === best.engine.playerCount &&
          managed.createdAt < best.createdAt)
      ) {
        best = managed;
      }
    }
    if (best) {
      best.reservations.push(nowMs + RESERVATION_TTL_MS);
      return { room: best, matched: true };
    }
    const created = this.createRoom(nowMs, true);
    if (!created) return null;
    created.reservations.push(nowMs + RESERVATION_TTL_MS);
    return { room: created, matched: false };
  }

  /** Consume one pending matchmake reservation when a player connects via WS. */
  consumeReservation(managed: ManagedRoom, nowMs: number): void {
    this.pruneReservations(managed, nowMs);
    if (managed.reservations.length > 0) managed.reservations.shift();
  }

  getRoom(code: string): ManagedRoom | undefined {
    return this.rooms.get(code);
  }

  getSummary(code: string, nowMs: number): RoomSummary | null {
    return this.rooms.get(code)?.engine.getSummary(nowMs) ?? null;
  }

  getLobbyStats(nowMs: number): LobbyStats {
    let onlinePlayers = 0;
    let waitingPublicRooms = 0;
    for (const managed of this.rooms.values()) {
      const count = managed.engine.playerCount;
      onlinePlayers += count;
      if (
        managed.isPublic &&
        managed.engine.phase === "waiting" &&
        count === 1
      ) {
        waitingPublicRooms += 1;
      }
      this.pruneReservations(managed, nowMs);
    }
    return {
      onlinePlayers,
      waitingPublicRooms,
      activeRooms: this.rooms.size,
    };
  }

  /** Tick every room to `nowMs` (monotonic clock) and expire empty ones. */
  tickAll(nowMs: number): void {
    for (const [code, managed] of this.rooms) {
      managed.engine.tick(nowMs);
      if (
        managed.engine.isEmpty &&
        nowMs - managed.engine.lastActiveAt > EMPTY_ROOM_TTL_MS
      ) {
        this.rooms.delete(code);
      }
    }
  }

  private pruneReservations(managed: ManagedRoom, nowMs: number): void {
    const list = managed.reservations;
    if (list.length === 0) return;
    let write = 0;
    for (let i = 0; i < list.length; i++) {
      const exp = list[i] ?? 0;
      if (exp > nowMs) {
        list[write] = exp;
        write += 1;
      }
    }
    list.length = write;
  }
}
