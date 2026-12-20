import { generateRoomCode, RoomEngine } from "@cursor-volley/game";
import type { RoomSummary } from "@cursor-volley/game";
import { BunRoomBroker, MemoryRoomStorage } from "./broker.ts";

export interface ManagedRoom {
  readonly engine: RoomEngine;
  readonly broker: BunRoomBroker;
  readonly storage: MemoryRoomStorage;
}

const EMPTY_ROOM_TTL_MS = 2 * 60 * 1000;

export class RoomManager {
  private readonly rooms = new Map<string, ManagedRoom>();
  private readonly maxRooms: number;

  constructor(maxRooms: number) {
    this.maxRooms = maxRooms;
  }

  get count(): number {
    return this.rooms.size;
  }

  createRoom(nowMs = Date.now()): ManagedRoom | null {
    if (this.rooms.size >= this.maxRooms) return null;
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = generateRoomCode(6);
      if (!this.rooms.has(code)) {
        return this.initRoom(code, nowMs);
      }
    }
    return null;
  }

  getOrCreateRoom(code: string, nowMs = Date.now()): ManagedRoom | null {
    const existing = this.rooms.get(code);
    if (existing) return existing;
    if (this.rooms.size >= this.maxRooms) return null;
    return this.initRoom(code, nowMs);
  }

  getRoom(code: string): ManagedRoom | undefined {
    return this.rooms.get(code);
  }

  getSummary(code: string, nowMs = Date.now()): RoomSummary | null {
    const room = this.rooms.get(code);
    if (!room) return null;
    return room.engine.getSummary(nowMs);
  }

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

  private initRoom(code: string, nowMs: number): ManagedRoom {
    const broker = new BunRoomBroker();
    const storage = new MemoryRoomStorage();
    const engine = new RoomEngine({
      code,
      broker,
      storage,
      snapshotEveryTicks: 2,
    });
    storage.saveSummary(engine.getSummary(nowMs));
    const managed: ManagedRoom = { engine, broker, storage };
    this.rooms.set(code, managed);
    return managed;
  }
}
