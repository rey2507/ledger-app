const { chromium } = require('/tmp/pw/node_modules/playwright');

const BASE = 'http://127.0.0.1:3000';
const OUT = '/workspace/chats/998b802bc7ec3863acda1d94/qa';
const executablePath =
  process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1161/chrome-linux/headless_shell';

const CASES = [
  { w: 768, h: 1024, theme: 'light' },
  { w: 900, h: 800, theme: 'light' },
  { w: 900, h: 800, theme: 'dark' },
  { w: 1023, h: 800, theme: 'light' },
  { w: 1024, h: 768, theme: 'light' },
  { w: 1440, h: 900, theme: 'light' },
];

const railState = (page) =>
  page.evaluate(() => {
    const aside = document.querySelector('aside');
    const label = aside?.querySelector('nav a[href="/transactions"] span.truncate');
    const main = document.querySelector('main');
    const r = aside.getBoundingClientRect();
    const l = label?.getBoundingClientRect();
    const m = main.getBoundingClientRect();
    const style = getComputedStyle(aside);
    return {
      railW: Math.round(r.width),
      railRight: Math.round(r.right),
      labelDisplay: label ? getComputedStyle(label).display : null,
      labelW: l ? Math.round(l.width) : 0,
      labelInsideRail: l ? l.right <= r.right + 0.5 && l.left >= r.left - 0.5 : false,
      mainLeft: Math.round(m.left),
      shadow: style.boxShadow === 'none' ? 'none' : 'set',
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      onTop: document.elementFromPoint(Math.round(r.right) - 8, 400)?.closest('aside') !== null,
    };
  });

(async () => {
  const browser = await chromium.launch({
    executablePath,
    args: [
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-software-rasterizer',
      '--no-zygote',
    ],
  });

  const results = [];

  for (const { w, h, theme } of CASES) {
    const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    await context.addCookies([
      { name: 'khata_theme', value: theme, url: BASE },
      { name: 'khata_locale', value: 'en', url: BASE },
    ]);
    const page = await context.newPage();
    const errors = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(String(error)));

    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(250);

    const collapsed = await railState(page);
    const tag = `${w}-${theme}`;
    await page.screenshot({ path: `${OUT}/rail-${tag}-collapsed.png` });

    await page.mouse.move(w / 2, h / 2);
    await page.mouse.move(38, Math.min(h - 200, 300), { steps: 6 });
    await page.waitForTimeout(420);
    const hovered = await railState(page);
    const tagLine = await page.evaluate(() => {
      const aside = document.querySelector('aside');
      const link = aside.querySelector('nav a[href="/transactions"]');
      return link.getAttribute('title');
    });
    await page.screenshot({ path: `${OUT}/rail-${tag}-expanded.png` });

    await page.mouse.move(w - 120, h / 2, { steps: 8 });
    await page.waitForTimeout(420);
    const afterLeave = await railState(page);

    await page.focus('aside a[href="/transactions"]');
    await page.waitForTimeout(420);
    const focused = await railState(page);
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(420);
    const afterBlur = await railState(page);

    results.push({
      viewport: `${w}x${h}`,
      theme,
      collapsed,
      hovered,
      afterLeave,
      focused,
      afterBlur,
      titleOnHover: tagLine,
      errors,
    });

    await context.close();
  }

  console.log(JSON.stringify(results, null, 2));
  await browser.close();
})();
