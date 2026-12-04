const { chromium } = require('/tmp/pw/node_modules/playwright');

const BASE = 'http://127.0.0.1:3000';
const OUT = '/workspace/chats/998b802bc7ec3863acda1d94/qa';
const executablePath =
  process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1161/chrome-linux/headless_shell';

(async () => {
  const browser = await chromium.launch({
    executablePath,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-software-rasterizer', '--no-zygote'],
  });

  for (const testCase of [
    { locale: 'hi', theme: 'light' },
    { locale: 'ur', theme: 'dark' },
  ]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
    await context.addCookies([
      { name: 'khata_theme', value: testCase.theme, url: BASE },
      { name: 'khata_locale', value: testCase.locale, url: BASE },
    ]);
    const page = await context.newPage();
    const errors = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text().slice(0, 200));
    });
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);

    const launcher = await page.evaluate(() => {
      const button = document.querySelector('button[aria-haspopup="dialog"]');
      const rect = button.getBoundingClientRect();
      return { x: Math.round(rect.x), right: Math.round(rect.right), w: Math.round(rect.width), label: button.textContent.trim() };
    });

    await page.locator('button[aria-haspopup="dialog"]').click();
    await page.waitForSelector('[role="dialog"][aria-labelledby="assistant-title"]');
    await page.waitForFunction(() => {
      const input = document.querySelector('[role="dialog"] input');
      return input && !input.disabled;
    });
    await page.waitForTimeout(250);

    const state = await page.evaluate(() => {
      const panel = document.querySelector('[role="dialog"][aria-labelledby="assistant-title"]');
      const rect = panel.getBoundingClientRect();
      const chips = [...panel.querySelectorAll('[aria-live="polite"] div.flex.flex-wrap button')];
      const welcome = panel.querySelector('[aria-live="polite"] p');
      return {
        dir: document.documentElement.dir,
        rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
        chips: chips.map((chip) => ({ text: chip.textContent.trim(), h: Math.round(chip.getBoundingClientRect().height) })),
        welcomeClipped: welcome ? welcome.scrollWidth > welcome.clientWidth + 1 : null,
        panelOverflow: panel.scrollWidth > panel.clientWidth + 1,
        launcherInside: (() => {
          const button = document.querySelector('button[aria-haspopup="dialog"]');
          return button ? button.getBoundingClientRect().x >= 0 : true;
        })(),
      };
    });

    await page.screenshot({ path: `${OUT}/assistant-390-${testCase.locale}-${testCase.theme}.png` });
    console.log(JSON.stringify({ ...testCase, launcher, ...state, errors }, null, 2));
    await context.close();
  }

  await browser.close();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
