import { defineConfig } from "@playwright/test";

/**
 * Design-quality regression for the acquisition surfaces.
 *
 * Two viewports, four screenshots per surface (light and dark are switched in
 * the spec with `data-theme`, which is the same attribute the app's theme
 * toggle writes). Screenshots are element-scoped rather than full-page, and a
 * small pixel ratio is tolerated so font hinting does not fail the run.
 *
 *   npx playwright install --with-deps chromium   (once per machine)
 *   KHATA_QA_BASE=http://127.0.0.1:3100 \
 *   KHATA_QA_EMAIL=... KHATA_QA_PASSWORD=... \
 *   npx playwright test --config qa/visual/playwright.config.ts
 */
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  globalSetup: "./auth.setup.ts",
  timeout: 90_000,
  expect: {
    timeout: 10_000,
    toHaveScreenshot: { maxDiffPixelRatio: 0.02, animations: "disabled" },
  },
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    baseURL: process.env.KHATA_QA_BASE ?? "http://127.0.0.1:3100",
    storageState: "/tmp/ui-audit/state.json",
    screenshot: "only-on-failure",
    trace: "off",
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
    {
      name: "mobile",
      use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    },
  ],
});
