/**
 * End-to-end: the real Bun server, the built Astro SSR app and a headless
 * Chromium. Run with `just e2e` (builds the web app first).
 *
 * Set E2E_SCREENSHOTS=<dir> to also save screenshots along the way.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright-core";
import { findChrome, startStack, watchErrors, worldToPage } from "./harness.ts";
import type { Stack } from "./harness.ts";

const chrome = findChrome();
const shotsDir = process.env["E2E_SCREENSHOTS"];
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

let stack: Stack;

async function shot(page: Page, name: string): Promise<void> {
  if (shotsDir)
    await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
}

async function openPage(): Promise<{ page: Page; errors: string[] }> {
  const context = await stack.browser.newContext({
    viewport: { width: 1440, height: 810 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  const errors = watchErrors(page);
  await page.goto(stack.webUrl);
  await page.waitForFunction(() =>
    document.fonts.check('900 40px "Big Shoulders"'),
  );
  return { page, errors };
}

const live = (page: Page) => page.locator("[aria-live=polite]");

describe.skipIf(!chrome)("cursor volley in a browser", () => {
  beforeAll(async () => {
    stack = await startStack(chrome ?? "");
  }, 30_000);

  afterAll(async () => {
    await stack?.stop();
  });

  test("title screen renders, hydrates, and loads the display font", async () => {
    const { page, errors } = await openPage();
    await expect(page.locator("h1").textContent()).resolves.toContain("Cursor");
    await expect(
      page.locator("[data-testid=play-bot]").isVisible(),
    ).resolves.toBe(true);
    const family = await page
      .locator("h1")
      .evaluate((el) => getComputedStyle(el).fontFamily);
    expect(family).toContain("Big Shoulders");
    // The demo rally is running behind the menu.
    await page.waitForTimeout(1500);
    await shot(page, "01-title");
    await page.locator("[data-testid=play-friend]").click();
    await expect(page.locator("#player-name").isVisible()).resolves.toBe(true);
    await expect(
      page.locator("[data-testid=play-friend]").getAttribute("aria-expanded"),
    ).resolves.toBe("true");
    await page.locator("#player-name").fill("Ana");
    await shot(page, "02-title-friend");
    expect(errors).toEqual([]);
    await page.context().close();
  }, 20_000);

  test("solo: you serve by swinging up through the ball", async () => {
    const { page, errors } = await openPage();
    await page.locator("[data-testid=play-bot]").click();
    const hint = page.locator(".hint");
    await page.waitForFunction(() =>
      document.querySelector(".hint")?.classList.contains("visible"),
    );
    await expect(hint.getAttribute("aria-hidden")).resolves.toBe("false");

    // Wind up below the ball, then swing up through it.
    const below = worldToPage(page, 140, 560);
    const above = worldToPage(page, 175, 250);
    await page.mouse.move(below.x, below.y);
    // Every match opens on a 3-2-1 countdown; the ball can't be hit until GO.
    await page.waitForTimeout(1150);
    await shot(page, "03a-countdown");
    await page.waitForTimeout(2200);
    await shot(page, "03-solo-serve");
    await page.mouse.move(above.x, above.y, { steps: 6 });
    await page.waitForFunction(
      () => !document.querySelector(".hint")?.classList.contains("visible"),
      undefined,
      { timeout: 3000 },
    );
    await page.waitForTimeout(260);
    await shot(page, "04-solo-rally");
    expect(errors).toEqual([]);
    await page.context().close();
  }, 20_000);

  test("solo: a click fires a power push, and right-click is disabled", async () => {
    const { page, errors } = await openPage();
    await page.locator("[data-testid=play-bot]").click();
    await page.waitForFunction(() =>
      document.querySelector(".hint")?.classList.contains("visible"),
    );
    // Right-click on the court opens no context menu.
    const prevented = await page.evaluate(() => {
      const event = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      });
      document.querySelector("canvas")?.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(prevented).toBe(true);

    // Park behind and below the serve ball, then click: the hand dashes
    // straight through it and the serve flies.
    const spot = worldToPage(page, 95, 470);
    await page.mouse.move(spot.x, spot.y);
    await page.waitForTimeout(3300);
    await page.mouse.down();
    await page.waitForTimeout(90);
    await shot(page, "04b-power-push");
    await page.mouse.up();
    await page.waitForFunction(
      () => !document.querySelector(".hint")?.classList.contains("visible"),
      undefined,
      { timeout: 3000 },
    );
    expect(errors).toEqual([]);
    await page.context().close();
  }, 20_000);

  test("solo: Esc pauses into a modal dialog and Esc resumes", async () => {
    const { page } = await openPage();
    await page.locator("[data-testid=play-bot]").click();
    await page.keyboard.press("Escape");
    const dialog = page.locator("dialog[open]");
    await expect(dialog.locator("h2").textContent()).resolves.toBe("Paused");
    // Focus moved into the dialog (autofocus on Resume).
    await expect(
      page.evaluate(() => document.activeElement?.textContent),
    ).resolves.toBe("Resume");
    await shot(page, "05-paused");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("dialog[open]"));
    await expect(page.locator(".hud").isVisible()).resolves.toBe(true);
    await page.context().close();
  }, 20_000);

  test("solo: sitting on your serve for 15 s loses the point", async () => {
    const { page } = await openPage();
    await page.locator("[data-testid=play-bot]").click();
    const start = Date.now();
    // The clock on the floor is in its loud last seconds by now.
    await page.waitForTimeout(14_300);
    await shot(page, "06-clock");
    await page.waitForFunction(
      () =>
        (
          document.querySelector("[aria-live=polite]")?.textContent ?? ""
        ).includes("held too long"),
      undefined,
      { timeout: 25_000, polling: 100 },
    );
    const waited = (Date.now() - start) / 1000;
    // 3 s countdown, then the 15 s clock.
    expect(waited).toBeGreaterThan(16.5);
    expect(waited).toBeLessThan(20.5);
    await expect(live(page).textContent()).resolves.toBe(
      "The bot scores. The ball was held too long. 0 to 1.",
    );
    // The up-ref shows the delay card right after the whistle.
    await page.waitForTimeout(450);
    await shot(page, "06b-stall-card");
    await page.context().close();
  }, 30_000);

  test("online: create a room, join from the invite link, play, and leave", async () => {
    const host = await openPage();
    await host.page.locator("[data-testid=play-friend]").click();
    await host.page.locator("#player-name").fill("Ana");
    await host.page.locator("[data-testid=join-room]").click();
    const codeEl = host.page.locator("[data-testid=room-code]");
    await codeEl.waitFor({ timeout: 5000 });
    const code = ((await codeEl.textContent()) ?? "").trim();
    expect(code).toMatch(/^[A-Z0-9]{4,12}$/);
    const copyBtn = host.page.locator("[data-testid=copy-invite]");
    await expect(copyBtn.isVisible()).resolves.toBe(true);
    await host.page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await copyBtn.click();
    await expect(
      host.page.locator("[role=status]").textContent(),
    ).resolves.toContain("Copied");
    const copiedLink = await host.page.evaluate(() =>
      navigator.clipboard.readText(),
    );
    expect(copiedLink).toBe(`${stack.webUrl}/?room=${code}`);
    await shot(host.page, "07-online-lobby");

    const guest = await openPage();
    await guest.page.goto(`${stack.webUrl}/?room=${code}`);
    // The invite link opens a one-field sheet: your name and Go.
    const sheet = guest.page.locator("[data-testid=invite][open]");
    await sheet.waitFor({ timeout: 5000 });
    await expect(sheet.locator("h2").textContent()).resolves.toBe(code);
    await expect(
      guest.page.evaluate(() => document.activeElement?.id),
    ).resolves.toBe("invite-name");
    await guest.page.locator("#invite-name").fill("Bea\u202E evil");
    await shot(guest.page, "07b-invite");
    await guest.page.locator("[data-testid=invite-go]").click();

    for (const p of [host.page, guest.page]) {
      await p.locator(".hud").waitFor({ timeout: 5000 });
    }
    // Names cross the wire sanitized (the bidi override is gone).
    await expect(
      host.page.locator(".matchup").textContent(),
    ).resolves.toContain("Bea evil");
    await expect(
      guest.page.locator(".matchup").textContent(),
    ).resolves.toContain("Ana");
    await host.page.waitForFunction(() =>
      /\d+ ms/.test(document.querySelector(".ping")?.textContent ?? ""),
    );

    const mid = worldToPage(host.page, 200, 470);
    await host.page.mouse.move(mid.x, mid.y);
    await guest.page.mouse.move(worldToPage(guest.page, 1000, 470).x, mid.y);
    await host.page.waitForTimeout(800);
    await shot(host.page, "08-online-host");
    await shot(guest.page, "09-online-guest");

    // Ana (left) serves first and never does: both screens agree Bea scores.
    await Promise.all(
      [host.page, guest.page].map((p) =>
        p.waitForFunction(
          () =>
            (
              document.querySelector("[aria-live=polite]")?.textContent ?? ""
            ).includes("held too long"),
          undefined,
          { timeout: 25_000, polling: 100 },
        ),
      ),
    );
    await expect(live(host.page).textContent()).resolves.toBe(
      "Bea evil scores. The ball was held too long. 0 to 1.",
    );
    await expect(live(guest.page).textContent()).resolves.toBe(
      "You score. The ball was held too long. 1 to 0.",
    );

    // The guest leaves: the host goes back to waiting in the same room.
    await guest.page.getByRole("button", { name: "Leave" }).click();
    await host.page.locator(".waiting").waitFor({ timeout: 5000 });
    await expect(
      host.page.locator("[data-testid=room-code]").textContent(),
    ).resolves.toBe(code);
    expect(host.errors).toEqual([]);
    expect(guest.errors).toEqual([]);
    await host.page.context().close();
    await guest.page.context().close();
  }, 55_000);

  test("online: quick match waiting room also exposes copy invite link", async () => {
    const { page, errors } = await openPage();
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.locator("[data-testid=quick-match]").click();
    const codeEl = page.locator("[data-testid=room-code]");
    await codeEl.waitFor({ timeout: 5000 });
    const code = ((await codeEl.textContent()) ?? "").trim();
    expect(code).toMatch(/^[A-Z0-9]{4,12}$/);
    const copyBtn = page.locator("[data-testid=copy-invite]");
    await expect(copyBtn.isVisible()).resolves.toBe(true);
    await copyBtn.click();
    await expect(
      page.locator("[role=status]").textContent(),
    ).resolves.toContain("Copied");
    const copiedLink = await page.evaluate(() =>
      navigator.clipboard.readText(),
    );
    expect(copiedLink).toBe(`${stack.webUrl}/?room=${code}`);
    await page.getByRole("button", { name: "Leave" }).click();
    expect(errors).toEqual([]);
    await page.context().close();
  }, 20_000);

  test("online: a room that does not exist fails with a reason", async () => {
    const { page } = await openPage();
    await page.goto(`${stack.webUrl}/?room=NOPE99`);
    await page.locator("[data-testid=invite-go]").click();
    const alert = page.getByRole("alert");
    await alert.waitFor({ timeout: 5000 });
    await expect(alert.textContent()).resolves.toContain(
      "There is no room called NOPE99.",
    );
    await shot(page, "10-error");
    await page.context().close();
  }, 20_000);

  test("solo: a full match ends in the game-over dialog", async () => {
    const { page } = await openPage();
    await page.getByText("Hard", { exact: true }).click();
    await page.locator("[data-testid=play-bot]").click();
    // Park the hand in the corner so it never blocks a serve back.
    const corner = worldToPage(page, 60, 60);
    await page.mouse.move(corner.x, corner.y);
    await expect(page.locator(".matchup").textContent()).resolves.toContain(
      "on hard",
    );
    // One stall, then the bot serves out the match (about 85 s with the
    // countdown before every serve).
    const over = page.locator("dialog[open][data-testid=game-over]");
    await over.waitFor({ timeout: 170_000 });
    await expect(over.locator("h2").textContent()).resolves.toBe(
      "The bot wins",
    );
    await expect(over.locator(".sheet-score").textContent()).resolves.toMatch(
      /^\d+\s*to\s*1[1-9]$/,
    );
    await page.waitForTimeout(600);
    await shot(page, "11-game-over");
    await over.getByRole("button", { name: "Play again" }).click();
    await page.waitForFunction(() => !document.querySelector("dialog[open]"));
    await page.context().close();
  }, 180_000);
});
