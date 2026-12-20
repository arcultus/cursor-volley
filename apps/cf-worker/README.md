# @cursor-volley/cf-worker

Cloudflare Workers + Durable Objects adapter for the shared `RoomEngine` in `@cursor-volley/game`.

- **WebSocket-only:** Clients connect via `/ws?room=CODE&name=NAME`. Cloudflare's edge handles HTTP/1.1, HTTP/2, and HTTP/3 (RFC 9220) negotiation transparently when supported by the client.
- **Shared logic:** All game physics, protocol validation, and room state transitions live in `packages/game`. This stub only provides Durable Object storage (`ctx.storage`) and WebSocket Hibernation (`RoomBroker`).
- **Tick loop caveat:** During an active rally (`phase === "playing"`), the Durable Object runs a 60Hz `setInterval` loop and stops it automatically when waiting or finished so idle lobbies can hibernate.
- **Security:** set `ALLOWED_ORIGINS` (comma-separated) to restrict which web origins may create rooms and connect. Rooms are only created through `POST /api/rooms`, never by connecting to an unknown code.

## Deploy

Install Wrangler (`bunx wrangler`) and deploy from `apps/cf-worker/`:

```bash
bunx wrangler dev
bunx wrangler deploy
```
