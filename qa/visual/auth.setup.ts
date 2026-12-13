import { chromium } from "@playwright/test";

/**
 * Signs in once and reuses the session for every project.
 *
 * The account is the seeded owner on a copy of the ledger database; the
 * password is supplied by the caller (never stored in this repository).
 */
export default async function globalSetup(): Promise<void> {
  const baseURL = process.env.KHATA_QA_BASE ?? "http://127.0.0.1:3100";
  const email = process.env.KHATA_QA_EMAIL;
  const password = process.env.KHATA_QA_PASSWORD;
  if (!email || !password) throw new Error("KHATA_QA_EMAIL and KHATA_QA_PASSWORD are required");

  const browser = await chromium.launch();
  const page = await browser.newPage({ baseURL });
  await page.goto("/login/password");
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 });

  // A phone-first account can be shown the welcome screen once. It is skippable.
  if (new URL(page.url()).pathname.startsWith("/welcome")) {
    const skip = page.getByRole("button", { name: /skip/i });
    if (await skip.count()) await skip.first().click();
    await page.waitForURL((url) => !url.pathname.startsWith("/welcome"), { timeout: 30_000 });
  }

  await page.context().storageState({ path: "/tmp/ui-audit/state.json" });
  await browser.close();
}
