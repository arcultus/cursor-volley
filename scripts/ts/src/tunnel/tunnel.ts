#!/usr/bin/env bun
// Play with friends without deploying: run the game server and the built web
// app locally, expose both through Cloudflare quick tunnels (trycloudflare.com),
// wire them together, smoke-test them through the tunnels, and print the link.
//
//   tunnel.ts [--check] [--server-port 3001] [--web-port 4321]
//
//   --check        run the smoke test through the tunnels, then shut down
//   --server-port  local port for the game server (default 3001)
//   --web-port     local port for the web app (default 4321)
//
// Uses cloudflared from PATH, or downloads the official release binary into
// ~/.cache/cursor-volley/. Quick tunnels get a new random URL every run.
// Build the web app first (`just tunnel` does that for you).
import { chmodSync, existsSync, mkdirSync, renameSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { die, exe, ROOT, usage } from "../lib/cli.ts";

const TUNNEL_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/g;

/** First quick-tunnel URL in cloudflared output (never its own API host). */
export function findTunnelUrl(text: string): string | null {
  for (const match of text.matchAll(TUNNEL_URL)) {
    if (match[0] !== "https://api.trycloudflare.com") return match[0];
  }
  return null;
}

/** Release asset name for this platform, or null if Cloudflare ships none. */
export function cloudflaredAsset(
  platform: string,
  arch: string,
): string | null {
  const cpu =
    arch === "x64"
      ? "amd64"
      : arch === "arm64"
        ? "arm64"
        : arch === "arm"
          ? "arm"
          : null;
  if (!cpu) return null;
  if (platform === "linux") return `cloudflared-linux-${cpu}`;
  if (platform === "darwin" && cpu !== "arm")
    return `cloudflared-darwin-${cpu}.tgz`;
  if (platform === "win32" && cpu === "amd64")
    return "cloudflared-windows-amd64.exe";
  return null;
}

/** Origins the game server must accept: the tunnel and local access. */
export function allowedOrigins(webUrl: string, webPort: number): string {
  return [
    webUrl,
    `http://127.0.0.1:${webPort}`,
    `http://localhost:${webPort}`,
  ].join(",");
}

async function ensureCloudflared(): Promise<string> {
  const found = Bun.which("cloudflared");
  if (found) return found;
  const asset = cloudflaredAsset(process.platform, process.arch);
  if (!asset)
    die(
      `no cloudflared build for ${process.platform}/${process.arch}; install it yourself`,
    );
  const dir = path.join(os.homedir(), ".cache", "cursor-volley");
  const bin = path.join(dir, exe("cloudflared"));
  if (existsSync(bin)) return bin;

  mkdirSync(dir, { recursive: true });
  const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`;
  console.log(`Downloading cloudflared from ${url}`);
  const res = await fetch(url);
  if (!res.ok) die(`download failed: HTTP ${res.status}`);
  const tmp = path.join(dir, `${asset}.part`);
  await Bun.write(tmp, res);
  if (asset.endsWith(".tgz")) {
    const tar = Bun.spawnSync(["tar", "-xzf", tmp, "-C", dir]);
    if (tar.exitCode !== 0) die("could not unpack cloudflared");
  } else {
    renameSync(tmp, bin);
  }
  if (process.platform !== "win32") chmodSync(bin, 0o755);
  return bin;
}

type Child = ReturnType<typeof Bun.spawn>;
const children: Child[] = [];

function stopAll(): void {
  for (const child of children) child.kill();
}

/** Start a quick tunnel to `port` and resolve with its public URL. */
async function openTunnel(cloudflared: string, port: number): Promise<string> {
  const child = Bun.spawn(
    [
      cloudflared,
      "tunnel",
      "--no-autoupdate",
      "--url",
      `http://127.0.0.1:${port}`,
    ],
    { stdout: "ignore", stderr: "pipe" },
  );
  children.push(child);
  const reader = child.stderr.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  const deadline = Date.now() + 45_000;
  // One read in flight at a time: abandoning a pending read() on timeout and
  // starting another would silently drop the chunk it resolves with.
  let pending = reader.read();
  while (Date.now() < deadline) {
    const result = await Promise.race([
      pending,
      Bun.sleep(1000).then(() => null),
    ]);
    if (result === null) continue;
    if (result.done) break;
    pending = reader.read();
    buffered += decoder.decode(result.value, { stream: true });
    const url = findTunnelUrl(buffered);
    if (url) {
      // Keep draining so cloudflared never blocks on a full pipe.
      void (async () => {
        while (!(await pending).done) pending = reader.read();
      })();
      return url;
    }
  }
  die(
    `cloudflared did not print a tunnel URL for port ${port}:\n${buffered.slice(-800)}`,
  );
}

async function waitOk(
  url: string,
  label: string,
  init?: RequestInit,
  timeoutMs = 90_000,
): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, init);
      if (res.ok) return res;
      last = `HTTP ${res.status}`;
    } catch (err) {
      // New trycloudflare hostnames take a few seconds to resolve.
      last = err instanceof Error ? err.message : String(err);
    }
    await Bun.sleep(1500);
  }
  die(`${label} never answered (${last})`);
}

function wsCheck(
  serverUrl: string,
  origin: string,
  code: string,
): Promise<void> {
  const wsUrl = `${serverUrl.replace(/^https:/, "wss:")}/ws?room=${code}&name=Tunnel%20check`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers: { Origin: origin } });
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("no welcome over the tunnel WebSocket"));
    }, 15_000);
    ws.addEventListener("message", (event) => {
      if (typeof event.data === "string" && event.data.includes('"welcome"')) {
        clearTimeout(timer);
        ws.close();
        resolve();
      }
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("WebSocket through the tunnel failed"));
    });
  });
}

async function smokeTest(serverUrl: string, webUrl: string): Promise<void> {
  await waitOk(`${serverUrl}/health`, "game server tunnel");
  console.log("  ok  game server answers through its tunnel");
  const page = await waitOk(webUrl, "web app tunnel");
  const html = await page.text();
  if (!html.includes(serverUrl))
    die("the web page does not point at the server tunnel");
  console.log("  ok  web app answers and points at the server tunnel");
  const created = await waitOk(`${serverUrl}/api/rooms`, "room creation", {
    method: "POST",
    headers: { Origin: webUrl },
  });
  const body: unknown = await created.json();
  const code =
    typeof body === "object" && body !== null && "code" in body
      ? String(body.code)
      : "";
  if (!code) die("room creation returned no code");
  console.log(`  ok  created room ${code} from the web origin`);
  await wsCheck(serverUrl, webUrl, code);
  console.log("  ok  WebSocket joined the room through the tunnel");
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      check: { type: "boolean", default: false },
      "server-port": { type: "string", default: "3001" },
      "web-port": { type: "string", default: "4321" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) usage(import.meta.path, 0);
  const serverPort = Number(values["server-port"]);
  const webPort = Number(values["web-port"]);
  if (!Number.isInteger(serverPort) || !Number.isInteger(webPort))
    usage(import.meta.path);

  const entry = path.join(ROOT, "apps/web/dist/server/entry.mjs");
  if (!existsSync(entry)) die("build the web app first: just build-web");

  process.on("SIGINT", () => {
    stopAll();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    stopAll();
    process.exit(0);
  });

  const cloudflared = await ensureCloudflared();
  console.log("Opening two quick tunnels...");
  const [serverUrl, webUrl] = await Promise.all([
    openTunnel(cloudflared, serverPort),
    openTunnel(cloudflared, webPort),
  ]);

  children.push(
    Bun.spawn(["bun", "run", path.join(ROOT, "apps/server/src/index.ts")], {
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(serverPort),
        ALLOWED_ORIGINS: allowedOrigins(webUrl, webPort),
      },
      stdout: "inherit",
      stderr: "inherit",
    }),
    Bun.spawn(["bun", entry], {
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(webPort),
        PUBLIC_SERVER_URL: serverUrl,
      },
      stdout: "ignore",
      stderr: "inherit",
    }),
  );

  console.log(
    `Smoke test (fresh tunnel hostnames can take a few seconds to resolve):`,
  );
  await smokeTest(serverUrl, webUrl);

  if (values.check) {
    console.log("Tunnel check passed.");
    stopAll();
    return;
  }
  console.log(`\nSend your friend this link:\n\n  ${webUrl}\n`);
  console.log(`Game server: ${serverUrl}`);
  console.log(
    "Open the link yourself, choose Play a friend, then copy the invite. Ctrl+C stops everything.",
  );
  await Promise.all(children.map((child) => child.exited));
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    stopAll();
    die(err instanceof Error ? err.message : String(err));
  });
}
