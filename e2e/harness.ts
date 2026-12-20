import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";

const ROOT = path.resolve(import.meta.dir, "..");

export interface Stack {
  readonly webUrl: string;
  readonly serverUrl: string;
  readonly browser: Browser;
  stop(): Promise<void>;
}

/** Find a Chromium: $CHROME_PATH, Playwright's cache, then system Chrome. */
export function findChrome(): string | null {
  const fromEnv = process.env["CHROME_PATH"];
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const cache = path.join(homedir(), ".cache", "ms-playwright");
  if (existsSync(cache)) {
    const dirs = readdirSync(cache)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort()
      .reverse();
    for (const dir of dirs) {
      for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
        const candidate = path.join(cache, dir, sub);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  for (const candidate of [
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function waitFor(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await Bun.sleep(100);
  }
  throw new Error(`${url} never came up: ${lastError}`);
}

function freePort(): number {
  const probe = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(),
  });
  const port = probe.port ?? 0;
  void probe.stop(true);
  return port;
}

/**
 * Start the multiplayer server from source and the built SSR web app, then a
 * headless Chromium. Requires `just build-web` first.
 */
export async function startStack(chromePath: string): Promise<Stack> {
  const entry = path.join(ROOT, "apps/web/dist/server/entry.mjs");
  if (!existsSync(entry))
    throw new Error("Build the web app first: just build-web");

  const serverPort = freePort();
  const webPort = freePort();
  const webUrl = `http://127.0.0.1:${webPort}`;
  const serverUrl = `http://127.0.0.1:${serverPort}`;

  const server = Bun.spawn(
    ["bun", "run", path.join(ROOT, "apps/server/src/index.ts")],
    {
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(serverPort),
        ALLOWED_ORIGINS: webUrl,
        ROOM_CREATES_PER_MINUTE: "60",
      },
      stdout: "ignore",
      stderr: "inherit",
    },
  );
  const web = Bun.spawn(["bun", entry], {
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(webPort),
      PUBLIC_SERVER_URL: serverUrl,
    },
    stdout: "ignore",
    stderr: "inherit",
  });

  try {
    await Promise.all([waitFor(`${serverUrl}/health`), waitFor(webUrl)]);
  } catch (err) {
    server.kill();
    web.kill();
    throw err;
  }

  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio"],
  });

  return {
    webUrl,
    serverUrl,
    browser,
    async stop() {
      await browser.close();
      server.kill();
      web.kill();
      await Promise.all([server.exited, web.exited]);
    },
  };
}

/** Collect page errors and console errors so a test can assert none. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  return errors;
}

/** World (1280×720) to page coordinates for the letterboxed canvas. */
export function worldToPage(
  page: Page,
  x: number,
  y: number,
): { x: number; y: number } {
  const size = page.viewportSize() ?? { width: 1280, height: 720 };
  const scale = Math.min(size.width / 1280, size.height / 720);
  return {
    x: (size.width - 1280 * scale) / 2 + x * scale,
    y: (size.height - 720 * scale) / 2 + y * scale,
  };
}
