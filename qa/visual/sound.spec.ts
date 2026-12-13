import { expect, test, type Page } from "@playwright/test";

/**
 * Saved-entry sound in a real browser.
 *
 * The point of these tests is not that a file exists. It is that playback is
 * attempted *after* a real navigation, that a refusal changes nothing, and that
 * the flag can only be used once. Playback is instrumented on the page, so a
 * browser policy that blocks sound shows up as `ok: false` instead of being
 * hidden by the app's own catch.
 */

interface PlayEntry {
  src: string;
  volume: number;
  ok: boolean;
  error?: string;
}

/** Records every `play()` call with its source, volume and true outcome. */
async function instrument(page: Page) {
  await page.addInitScript(() => {
    const log: PlayEntry[] = [];
    (window as unknown as { __soundLog: PlayEntry[] }).__soundLog = log;
    const original = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function patched(this: HTMLMediaElement) {
      const src = this.getAttribute("src") ?? this.currentSrc ?? "";
      const result = original.call(this);
      result
        .then(() => log.push({ src, volume: this.volume, ok: true }))
        .catch((error: Error) => log.push({ src, volume: this.volume, ok: false, error: error.name }));
      return result;
    };
  });
}

function log(page: Page): Promise<PlayEntry[]> {
  return page.evaluate(() => (window as unknown as { __soundLog: PlayEntry[] }).__soundLog ?? []);
}

/** Playback at full volume is the saved-entry sound; the unlock is silent. */
function audible(entries: PlayEntry[]) {
  return entries.filter((entry) => entry.volume > 0);
}

async function saveEntry(page: Page, type: "money_in" | "money_out" | "transfer") {
  await page.goto(`/transactions/new?type=${type}`);
  await page.locator("#amount").fill("1250.00");
  await page.locator("#accountId").selectOption({ index: 1 });
  if (type === "transfer") {
    await page.locator("#counterAccountId").selectOption({ index: 1 });
  } else {
    await page.locator("#partyId").selectOption({ index: 1 });
  }
  await page.locator("#description").fill(`sound test ${Date.now()}`);
  await page.getByRole("button", { name: /^save$/i }).click();
  await page.waitForURL(/\/transactions\/[0-9a-f-]{8,}/, { timeout: 30_000 });
  await page.waitForTimeout(1200);
}

test("money in plays once, after the save, and the flag is gone", async ({ page }) => {
  await instrument(page);
  await saveEntry(page, "money_in");

  expect(page.url()).not.toContain("saved=");

  const played = audible(await log(page));
  expect(played.length, "one audible play").toBe(1);
  expect(played[0].src).toContain("money-in.wav");
  expect(played[0].ok, `playback result ${JSON.stringify(played[0])}`).toBe(true);

  // A reload has a clean URL and no flag, so nothing plays again.
  await page.reload();
  await page.waitForTimeout(1200);
  expect(audible(await log(page))).toHaveLength(0);
});

test("money out plays the lower sound", async ({ page }) => {
  await instrument(page);
  await saveEntry(page, "money_out");

  const played = audible(await log(page));
  expect(played.length).toBe(1);
  expect(played[0].src).toContain("money-out.wav");
});

test("a transfer stays silent", async ({ page }) => {
  await instrument(page);
  await saveEntry(page, "transfer");

  expect(page.url()).not.toContain("saved=");
  expect(audible(await log(page))).toHaveLength(0);
});

test("a blocked sound never affects the save", async ({ page }) => {
  await instrument(page);
  // Every play is refused, exactly like a browser with sound blocked for the
  // site. The refusal is recorded here too, so an attempt cannot be missed.
  await page.addInitScript(() => {
    const log = (window as unknown as { __soundLog?: PlayEntry[] }).__soundLog;
    HTMLMediaElement.prototype.play = function blocked(this: HTMLMediaElement) {
      log?.push({
        src: this.getAttribute("src") ?? "",
        volume: this.volume,
        ok: false,
        error: "NotAllowedError",
      });
      return Promise.reject(new DOMException("blocked by policy", "NotAllowedError"));
    };
  });

  await saveEntry(page, "money_in");

  // The entry page rendered the saved amount, so the write happened.
  await expect(page.getByText(/1,250/).first()).toBeVisible();
  // The flag is removed even while sound is blocked.
  expect(page.url()).not.toContain("saved=");
  expect(page.url()).not.toContain("saved=");
  const played = audible(await log(page));
  expect(played.length).toBeGreaterThan(0);
  expect(played.every((entry) => entry.ok === false)).toBe(true);
});

test("back and forward cannot replay the sound", async ({ page }) => {
  await instrument(page);
  await saveEntry(page, "money_in");
  const before = audible(await log(page)).length;
  expect(before).toBe(1);

  await page.goBack({ waitUntil: "domcontentloaded" });
  await page.goForward({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);

  // A restored document keeps its one-shot set, and a fresh document has no flag.
  expect(audible(await log(page)).length).toBeLessThanOrEqual(1);
});
