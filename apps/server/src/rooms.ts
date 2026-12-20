import { generateRoomCode, RoomEngine } from "@cursor-volley/game";
import type { RoomSummary } from "@cursor-volley/game";
import { BunRoomBroker, MemoryRoomStorage } from "./broker.ts";

export interface ManagedRoom {
  readonly engine: RoomEngine;
  readonly broker: BunRoomBroker;
  readonly storage: MemoryRoomStorage;
}

/** Rooms with nobody in them are deleted after this long. */
export const EMPTY_ROOM_TTL_MS = 2 * 60 * 1000;

/** Owns every live room and drives them all from one tick loop. */
export class RoomManager {
  private readonly rooms = new Map<string, ManagedRoom>();
  private readonly maxRooms: number;

  constructor(maxRooms: number) {
    this.maxRooms = maxRooms;
  }

  get count(): number {
    return this.rooms.size;
  }

  /** Create a room with a fresh unguessable code, or null at capacity. */
  createRoom(nowMs: number): ManagedRoom | null {
    if (this.rooms.size >= this.maxRooms) return null;
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = generateRoomCode(6);
      if (this.rooms.has(code)) continue;
      const broker = new BunRoomBroker();
      const storage = new MemoryRoomStorage();
      const engine = new RoomEngine({ code, broker, storage, nowMs });
      storage.saveSummary(engine.getSummary(nowMs));
      const managed: ManagedRoom = { engine, broker, storage };
      this.rooms.set(code, managed);
      return managed;
    }
    return null;
  }

  getRoom(code: string): ManagedRoom | undefined {
    return this.rooms.get(code);
  }

  getSummary(code: string, nowMs: number): RoomSummary | null {
    return this.rooms.get(code)?.engine.getSummary(nowMs) ?? null;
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
}
