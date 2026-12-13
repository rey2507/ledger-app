import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * The phase-2 surfaces: the sources page (folder panel and review queue) and
 * the share page (text and staged image).
 *
 * Automated coverage is deliberately narrow. axe finds a subset of barriers;
 * keyboard, screen-reader and reflow behaviour are checked by hand and recorded
 * in the audit report.
 */

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const THEMES = ["light", "dark"] as const;

async function useTheme(page: Page, theme: (typeof THEMES)[number]): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((value) => {
    document.documentElement.setAttribute("data-theme", value);
  }, theme);
  // Web fonts arrive after first paint. Waiting for them is the difference
  // between a stable baseline and a fallback-metrics screenshot.
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForTimeout(120);
}

function violations(result: Awaited<ReturnType<AxeBuilder["analyze"]>>): string[] {
  return result.violations.map(
    (entry) =>
      `${entry.id} (${entry.impact ?? "unknown"}) x${entry.nodes.length}: ${entry.nodes
        .map((node) => node.target.join(" "))
        .join(" | ")}`,
  );
}

async function expectNoViolations(page: Page): Promise<void> {
  const result = await new AxeBuilder({ page }).include("main").withTags(TAGS).analyze();
  expect(violations(result)).toEqual([]);
}

test.describe("sources", () => {
  test("folder and review surfaces", async ({ page }) => {
    await page.goto("/sources");
    await page.waitForLoadState("networkidle");

    // The folder permission is granted deliberately; do it once so the panel
    // renders its connected state for the screenshots.
    const allow = page.getByRole("button", { name: /allow folder access/i });
    if (await allow.count()) {
      await allow.first().click();
      await page.waitForURL(/\/sources\?connected=folder/, { timeout: 30_000 });
    }

    for (const theme of THEMES) {
      await useTheme(page, theme);
      await expectNoViolations(page);

      await expect(page.locator("#folder")).toHaveScreenshot(`sources-folder-${theme}.png`);
      await expect(page.locator("main section.panel").first()).toHaveScreenshot(
        `sources-review-${theme}.png`,
      );
    }
  });

  test("revoking the folder index takes two presses", async ({ page }) => {
    await page.goto("/sources#folder");
    await page.waitForLoadState("networkidle");
    const revoke = page.getByRole("button", { name: /revoke and delete index/i });
    if (!(await revoke.count())) test.skip(true, "folder source not connected");

    await revoke.click();
    await expect(page.getByRole("button", { name: /delete the folder index/i })).toBeVisible();
    await expect(page.getByText(/deletes the remembered file list/i)).toBeVisible();
    // Nothing was revoked by the first press.
    await expect(page.getByText(/folder access is on/i)).toBeVisible();

    await page.getByRole("button", { name: /keep the index/i }).click();
    await expect(page.getByRole("button", { name: /revoke and delete index/i })).toBeVisible();
  });
});

test.describe("share", () => {
  test("shared text", async ({ page }) => {
    const text = "UPI payment request: pay Rs 2,400 to Lakshmi Traders@okaxis ref 4471";
    await page.goto(`/share?text=${encodeURIComponent(text)}`);

    // The reading outcome replaces the panel below the button, so it must be
    // announced rather than only drawn.
    await expect(page.locator('[role="status"]').first()).toBeAttached();

    for (const theme of THEMES) {
      await useTheme(page, theme);
      await expectNoViolations(page);
      await expect(page.locator("main section.panel").first()).toHaveScreenshot(
        `share-text-${theme}.png`,
      );
    }
  });

  test("staged image", async ({ page }) => {
    const buffer = readFileSync("qa/qr-upi.gif");
    const response = await page.context().request.post("/share/receive", {
      multipart: {
        shared: { name: "qr-upi.gif", mimeType: "image/gif", buffer },
      },
      maxRedirects: 0,
    });
    expect(response.status()).toBe(303);
    const location = response.headers().location;
    expect(location).toContain("/share?token=");

    await page.goto(location.replace(/^https?:\/\/[^/]+/, ""));
    await expect(page.locator('img[alt="qr-upi.gif"]')).toBeVisible();

    for (const theme of THEMES) {
      await useTheme(page, theme);
      await expectNoViolations(page);
      await expect(page.locator("main section.panel").first()).toHaveScreenshot(
        `share-image-${theme}.png`,
      );
    }
  });
});
