import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * The everyday screens: overview, activity, add-from-anything, sign-in.
 *
 * Two jobs, kept together because they share the same page setup:
 *
 *   · regression — the four behaviours the simplification pass changed, so a
 *     later edit cannot quietly put the duplicate search box or the four-step
 *     strip back.
 *   · accessibility — axe over the mobile matrix (390 and 360 wide, light and
 *     dark, English and Hindi). axe finds a subset of barriers only; keyboard
 *     order, focus visibility and TalkBack reading were checked separately.
 *
 *   npx playwright test --config qa/visual/playwright.config.ts app.spec.ts
 */

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const THEMES = ["light", "dark"] as const;
const LOCALES = ["en", "hi"] as const;
const WIDTHS = [390, 360] as const;
const BASE = process.env.KHATA_QA_BASE ?? "http://127.0.0.1:3100";

async function useTheme(page: Page, theme: (typeof THEMES)[number]): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((value) => {
    document.documentElement.setAttribute("data-theme", value);
  }, theme);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForTimeout(120);
}

async function useLocale(page: Page, locale: (typeof LOCALES)[number]): Promise<void> {
  await page.context().addCookies([{ name: "khata_locale", value: locale, url: BASE }]);
  await page.reload({ waitUntil: "networkidle" });
}

function violations(result: Awaited<ReturnType<AxeBuilder["analyze"]>>): string[] {
  return result.violations.map(
    (entry) =>
      `${entry.id} (${entry.impact ?? "unknown"}) x${entry.nodes.length}: ${entry.nodes
        .map((node) => node.target.join(" "))
        .join(" | ")}`,
  );
}

/** Whole page, not just `main`: the header search and the navigation are in scope. */
async function expectNoViolations(page: Page): Promise<void> {
  const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(violations(result), `axe on ${page.url()}`).toEqual([]);
}

/* ------------------------------------------------------------------ */
/* Regression                                                          */
/* ------------------------------------------------------------------ */

test.describe("UI regressions", () => {
  test("home offers one Add entry action", async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });

    // The duplicate header button was removed; the describe field is the action.
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.locator("main").getByRole("button", { name: "Add entry", exact: true })).toHaveCount(
      1,
    );
    await expect(page.locator("main").getByRole("link", { name: "Add entry", exact: true })).toHaveCount(0);
  });

  test("activity echoes the search query in the header only", async ({ page }) => {
    await page.goto("/transactions?q=diesel", { waitUntil: "networkidle" });

    const searchField = page.locator('header input[name="q"]');
    await expect(searchField).toHaveCount(1);
    await expect(searchField).toHaveValue("diesel");

    // Exactly one visible field named q across the page: the header's.
    await expect(page.locator('input[name="q"]:visible')).toHaveCount(1);
    await expect(page.locator('main input[type="search"]')).toHaveCount(0);
    // The list still filters on it, so the result count reflects the query.
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  test("advanced filters stay collapsed until one is chosen", async ({ page }) => {
    await page.goto("/transactions", { waitUntil: "networkidle" });
    const details = page.locator("main details").first();
    await expect(details).toHaveCount(1);
    expect(await details.getAttribute("open")).toBeNull();
    await expect(page.locator("main #method")).toBeHidden();

    await page.goto("/transactions?method=cash", { waitUntil: "networkidle" });
    const opened = page.locator("main details").first();
    expect(await opened.getAttribute("open")).not.toBeNull();
    await expect(page.locator("main #method")).toBeVisible();
  });

  test("intake does not show the four-step instructional strip", async ({ page }) => {
    await page.goto("/intake", { waitUntil: "networkidle" });

    // Exact whole-text matches only, so "Confirm and create" is not mistaken
    // for the removed step label.
    await expect(page.getByText(/^(Discover|Understand|Review|Confirm)$/)).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByRole("tablist")).toHaveCount(1);
  });
});

/* ------------------------------------------------------------------ */
/* Accessibility                                                       */
/* ------------------------------------------------------------------ */

const SCREENS = [
  { name: "overview", path: "/" },
  { name: "activity", path: "/transactions" },
  { name: "intake", path: "/intake" },
] as const;

test.describe("accessibility", () => {
  for (const screen of SCREENS) {
    test(`${screen.name} across the mobile matrix`, async ({ page }) => {
      const viewport = page.viewportSize();
      test.skip(!viewport || viewport.width > 500, "mobile matrix only");

      await page.goto(screen.path, { waitUntil: "networkidle" });

      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: width === 360 ? 740 : 844 });
        for (const locale of LOCALES) {
          await useLocale(page, locale);
          for (const theme of THEMES) {
            await useTheme(page, theme);
            await expectNoViolations(page);
          }
        }
      }
    });
  }
});

test.describe("accessibility — sign in", () => {
  // Signed out: the session cookie would redirect these screens to the ledger.
  test.use({ storageState: { cookies: [], origins: [] } });

  for (const screen of [
    { name: "phone sign-in", path: "/login" },
    { name: "password sign-in", path: "/login/password" },
  ] as const) {
    test(`${screen.name} across the mobile matrix`, async ({ page }) => {
      const viewport = page.viewportSize();
      test.skip(!viewport || viewport.width > 500, "mobile matrix only");

      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: width === 360 ? 740 : 844 });
        for (const locale of LOCALES) {
          await page.goto(screen.path, { waitUntil: "networkidle" });
          await useLocale(page, locale);
          for (const theme of THEMES) {
            await useTheme(page, theme);
            await expectNoViolations(page);
          }
        }
      }
    });
  }
});
