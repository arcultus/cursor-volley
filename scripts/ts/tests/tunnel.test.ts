import { describe, expect, test } from "bun:test";
import {
  allowedOrigins,
  cloudflaredAsset,
  findTunnelUrl,
} from "../src/tunnel/tunnel.ts";

describe("tunnel", () => {
  test("finds the quick tunnel URL in cloudflared's banner", () => {
    const line =
      "2026-12-20T19:00:00Z INF |  https://brave-otter-lake-sun.trycloudflare.com                    |";
    expect(findTunnelUrl(line)).toBe(
      "https://brave-otter-lake-sun.trycloudflare.com",
    );
    expect(
      findTunnelUrl("INF Requesting new quick Tunnel on trycloudflare.com..."),
    ).toBeNull();
    expect(
      findTunnelUrl("POST https://api.trycloudflare.com/tunnel"),
    ).toBeNull();
    expect(
      findTunnelUrl(
        "https://api.trycloudflare.com then https://x-y.trycloudflare.com",
      ),
    ).toBe("https://x-y.trycloudflare.com");
  });

  test("picks the right cloudflared release asset", () => {
    expect(cloudflaredAsset("linux", "x64")).toBe("cloudflared-linux-amd64");
    expect(cloudflaredAsset("linux", "arm64")).toBe("cloudflared-linux-arm64");
    expect(cloudflaredAsset("darwin", "arm64")).toBe(
      "cloudflared-darwin-arm64.tgz",
    );
    expect(cloudflaredAsset("win32", "x64")).toBe(
      "cloudflared-windows-amd64.exe",
    );
    expect(cloudflaredAsset("freebsd", "x64")).toBeNull();
  });

  test("allows the tunnel origin and local access", () => {
    expect(allowedOrigins("https://a.trycloudflare.com", 4321)).toBe(
      "https://a.trycloudflare.com,http://127.0.0.1:4321,http://localhost:4321",
    );
  });
});
