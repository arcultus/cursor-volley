import { encodeMessage } from "@cursor-volley/game";
import type {
  RoomBroker,
  RoomStorage,
  RoomSummary,
  ServerMessage,
} from "@cursor-volley/game";

export interface SocketData {
  readonly roomCode: string;
  readonly peerId: string;
  readonly name: string;
}

/**
 * In-memory RoomBroker backed by Bun WebSockets.
 */
export class BunRoomBroker implements RoomBroker {
  private readonly peers = new Map<string, Bun.ServerWebSocket<SocketData>>();

  register(peerId: string, ws: Bun.ServerWebSocket<SocketData>): void {
    this.peers.set(peerId, ws);
  }

  unregister(peerId: string): void {
    this.peers.delete(peerId);
  }

  send(peerId: string, message: ServerMessage): void {
    const ws = this.peers.get(peerId);
    if (!ws) return;
    ws.send(encodeMessage(message));
  }

  broadcast(message: ServerMessage): void {
    const payload = encodeMessage(message);
    for (const ws of this.peers.values()) {
      ws.send(payload);
    }
  }
}

export class MemoryRoomStorage implements RoomStorage {
  private latest: RoomSummary | null = null;

  saveSummary(summary: RoomSummary): void {
    this.latest = summary;
  }

  getSummary(): RoomSummary | null {
    return this.latest;
  }
}
