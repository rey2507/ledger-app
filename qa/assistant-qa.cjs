const { chromium } = require('/tmp/pw/node_modules/playwright');
const fs = require('fs');

const BASE = 'http://127.0.0.1:3000';
const OUT = '/workspace/chats/998b802bc7ec3863acda1d94/qa';
const executablePath =
  process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1161/chrome-linux/headless_shell';

const CASES = [
  { w: 320, h: 568, theme: 'light' },
  { w: 320, h: 568, theme: 'dark' },
  { w: 390, h: 844, theme: 'light' },
  { w: 390, h: 844, theme: 'dark' },
  { w: 768, h: 1024, theme: 'light' },
  { w: 768, h: 1024, theme: 'dark' },
  { w: 1024, h: 768, theme: 'light' },
  { w: 1024, h: 768, theme: 'dark' },
  { w: 1440, h: 900, theme: 'light' },
  { w: 1440, h: 900, theme: 'dark' },
];

const box = (r) =>
  r
    ? {
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.w ?? r.width),
        h: Math.round(r.h ?? r.height),
        right: Math.round(r.right ?? r.x + (r.w ?? r.width)),
        bottom: Math.round(r.bottom ?? r.y + (r.h ?? r.height)),
      }
    : null;

async function openDrawer(page) {
  for (let i = 0; i < 12; i += 1) {
    await page.click('button[aria-label="Open menu"]').catch(() => {});
    await page.waitForTimeout(180);
    const open = await page.evaluate(() => {
      const el = document.querySelector('#mobile-navigation');
      return el ? el.getBoundingClientRect().left >= -1 : false;
    });
    if (open) return true;
  }
  return false;
}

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

  for (const testCase of CASES) {
    const { w, h, theme } = testCase;
    const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    await context.addCookies([
      { name: 'khata_theme', value: theme, url: BASE },
      { name: 'khata_locale', value: 'en', url: BASE },
    ]);
    const page = await context.newPage();
    const errors = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text().slice(0, 220));
    });
    page.on('pageerror', (error) => errors.push(String(error).slice(0, 220)));

    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('header');
    await page.waitForTimeout(350);

    const record = {
      width: w,
      height: h,
      theme,
      responsive: w < 768 ? 'mobile' : w < 1024 ? 'tablet' : 'desktop',
      errors,
      drawer: null,
      launcher: null,
      assistant: null,
      interaction: null,
    };

    const launcherInfo = await page.evaluate(() => {
      const button = document.querySelector('button[aria-haspopup="dialog"]');
      if (!button) return null;
      const rect = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      return {
        rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height, right: rect.right, bottom: rect.bottom },
        zIndex: style.zIndex,
        label: button.textContent.trim(),
      };
    });
    record.launcher = launcherInfo
      ? {
          box: box(launcherInfo.rect),
          zIndex: launcherInfo.zIndex,
          label: launcherInfo.label,
          insideViewport:
            launcherInfo.rect.right <= w + 0.5 &&
            launcherInfo.rect.bottom <= h + 0.5 &&
            launcherInfo.rect.x >= 0 &&
            launcherInfo.rect.y >= 0,
          minTarget: Math.min(launcherInfo.rect.w, launcherInfo.rect.h) >= 44,
        }
      : null;

    if (w < 768) {
      const opened = await openDrawer(page);
      await page.waitForTimeout(260);
      const drawer = await page.evaluate(() => {
        const panel = document.querySelector('#mobile-navigation');
        const overlay = panel.parentElement;
        const close = panel.querySelector('button[aria-label="Close menu"]');
        const overlayStyle = getComputedStyle(overlay);
        const launcher = document.querySelector('button[aria-haspopup="dialog"]');
        const assistant = document.querySelector('[role="dialog"][aria-labelledby="assistant-title"]');
        return {
          rect: {
            x: panel.getBoundingClientRect().x,
            y: panel.getBoundingClientRect().y,
            w: panel.getBoundingClientRect().width,
            h: panel.getBoundingClientRect().height,
            right: panel.getBoundingClientRect().right,
            bottom: panel.getBoundingClientRect().bottom,
          },
          close: close ? {
            w: close.getBoundingClientRect().width,
            h: close.getBoundingClientRect().height,
            x: close.getBoundingClientRect().x,
            y: close.getBoundingClientRect().y,
          } : null,
          labels: [...panel.querySelectorAll('nav a')].map((a) => a.textContent.trim()),
          clippedLabels: [...panel.querySelectorAll('nav a span:last-child')].filter(
            (span) => span.scrollWidth > span.clientWidth + 1,
          ).length,
          overlayZ: overlayStyle.zIndex,
          overlayInert: overlay.hasAttribute('inert'),
          launcherPresent: !!launcher,
          assistantPresent: !!assistant,
          bodyOverflow: document.body.style.overflow,
          horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      drawer.rect = box(drawer.rect);
      record.drawer = { opened, ...drawer };

      if (theme === 'light' && w === 390) {
        await page.screenshot({ path: `${OUT}/assistant-drawer-390-light.png` });
      }

      await page.keyboard.press('Escape');
      await page.waitForTimeout(320);
      record.drawer.afterEscape = await page.evaluate(() => {
        const panel = document.querySelector('#mobile-navigation');
        const launcher = document.querySelector('button[aria-haspopup="dialog"]');
        return {
          left: Math.round(panel.getBoundingClientRect().left),
          launcherPresent: !!launcher,
          bodyOverflow: document.body.style.overflow,
          overlayInert: panel.parentElement.hasAttribute('inert'),
        };
      });
    }

    if ((w === 390 && theme === 'light') || (w === 1440 && theme === 'light')) {
      await page.screenshot({ path: `${OUT}/assistant-launcher-${w}-light.png` });
    }

    // Open the assistant.
    for (let i = 0; i < 12; i += 1) {
      await page.locator('button[aria-haspopup="dialog"]').click().catch(() => {});
      await page.waitForTimeout(200);
      const present = await page.evaluate(
        () => !!document.querySelector('[role="dialog"][aria-labelledby="assistant-title"]'),
      );
      if (present) break;
    }
    await page.waitForSelector('[role="dialog"][aria-labelledby="assistant-title"]');
    await page.waitForFunction(
      () => {
        const input = document.querySelector('[role="dialog"][aria-labelledby="assistant-title"] input');
        return input && !input.disabled;
      },
      null,
      { timeout: 10000 },
    );
    await page.waitForTimeout(200);

    const assistant = await page.evaluate(() => {
      const panel = document.querySelector('[role="dialog"][aria-labelledby="assistant-title"]');
      const style = getComputedStyle(panel);
      const rect = panel.getBoundingClientRect();
      const rail = document.querySelector('aside');
      const header = document.querySelector('header');
      const form = panel.querySelector('form');
      const input = panel.querySelector('input');
      const close = panel.querySelector('button[aria-label="Close assistant"]');
      const chips = [...panel.querySelectorAll('[aria-live="polite"] div.flex.flex-wrap button')];
      const all = [...panel.querySelectorAll('button')];
      return {
        rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height, right: rect.right, bottom: rect.bottom },
        radius: style.borderTopLeftRadius,
        background: style.backgroundColor,
        color: style.color,
        borderColor: style.borderTopColor,
        zPanel: style.zIndex,
        zRail: rail ? getComputedStyle(rail).zIndex : null,
        zHeader: header ? getComputedStyle(header).zIndex : null,
        railRight: rail ? Math.round(rail.getBoundingClientRect().right) : 0,
        railVisible: rail ? getComputedStyle(rail).display !== 'none' : false,
        hamburgerVisible: (() => {
          const button = document.querySelector('button[aria-label="Open menu"]');
          return button ? getComputedStyle(button).display !== 'none' : false;
        })(),
        formBottom: Math.round(form.getBoundingClientRect().bottom),
        inputDisabled: input.disabled,
        inputFontSize: getComputedStyle(input).fontSize,
        closeTarget: close ? [close.getBoundingClientRect().width, close.getBoundingClientRect().height] : null,
        ariaModal: panel.getAttribute('aria-modal'),
        chips: chips.map((chip) => chip.textContent.trim()),
        chipTargets: chips.map((chip) => Math.round(chip.getBoundingClientRect().height)),
        buttons: all.map((button) => ({ label: button.getAttribute('aria-label') || button.textContent.trim(), disabled: button.disabled })),
        bodyOverflow: document.body.style.overflow,
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
        innerHeight: window.innerHeight,
        innerWidth: window.innerWidth,
        drawerInert: document.querySelector('#mobile-navigation')?.parentElement?.hasAttribute('inert') ?? null,
      };
    });

    const isFullScreen =
      Math.abs(assistant.rect.x) <= 1 &&
      Math.abs(assistant.rect.y) <= 1 &&
      Math.abs(assistant.rect.w - w) <= 1 &&
      Math.abs(assistant.rect.h - h) <= 1;
    const docked =
      Math.abs(assistant.rect.w - 392) <= 1 &&
      Math.abs(assistant.rect.right - (w - 24)) <= 1 &&
      Math.abs(assistant.rect.bottom - (h - 24)) <= 1;

    record.assistant = {
      ...assistant,
      rect: box(assistant.rect),
      fullScreen: isFullScreen,
      docked,
      clearsRail: assistant.rect.x >= assistant.railRight - 1,
    };

    await page.screenshot({ path: `${OUT}/assistant-${w}-${theme}.png` });

    // Ask the first suggestion and read the answer.
    const chip = page.locator('[aria-live="polite"] div.flex.flex-wrap button').first();
    const chipCount = await chip.count();
    if (chipCount > 0) {
      const question = (await chip.innerText()).trim();
      await chip.click();
      await page.waitForTimeout(350);
      const conversation = await page.evaluate(() => {
        const panel = document.querySelector('[role="dialog"][aria-labelledby="assistant-title"]');
        const live = panel.querySelector('[aria-live="polite"]');
        const link = live.querySelector('a[href]');
        return {
          text: live.innerText.replace(/\s+\n/g, '\n').trim(),
          bubbles: live.querySelectorAll(':scope > div.flex').length,
          link: link ? { href: link.getAttribute('href'), label: link.textContent.trim() } : null,
        };
      });
      record.interaction = { question, ...conversation };
      if (w === 390 && theme === 'dark') {
        await page.screenshot({ path: `${OUT}/assistant-390-dark-answer.png` });
      }
    }

    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    record.afterClose = await page.evaluate(() => {
      const panel = document.querySelector('[role="dialog"][aria-labelledby="assistant-title"]');
      const launcher = document.querySelector('button[aria-haspopup="dialog"]');
      return {
        panelPresent: !!panel,
        launcherPresent: !!launcher,
        focusOnLauncher: document.activeElement?.getAttribute('aria-haspopup') === 'dialog',
        bodyOverflow: document.body.style.overflow,
      };
    });

    // Drawer still works after the hand-off (once, at 390 light).
    if (w === 390 && theme === 'light') {
      const reopened = await openDrawer(page);
      await page.waitForTimeout(220);
      record.drawerReopen = await page.evaluate(() => {
        const panel = document.querySelector('#mobile-navigation');
        const launcher = document.querySelector('button[aria-haspopup="dialog"]');
        return {
          left: Math.round(panel.getBoundingClientRect().left),
          launcherPresent: !!launcher,
          labels: [...panel.querySelectorAll('nav a')].map((a) => a.textContent.trim()),
          bodyOverflow: document.body.style.overflow,
        };
      });
      record.drawerReopen.opened = reopened;
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
    }

    results.push(record);
    await context.close();
  }

  await browser.close();
  fs.writeFileSync(`${OUT}/assistant-metrics.json`, JSON.stringify(results, null, 2));

  console.log(
    JSON.stringify(
      results.map((r) => ({
        size: `${r.width}x${r.height}`,
        theme: r.theme,
        launcher: r.launcher,
        drawer: r.drawer
          ? {
              opened: r.drawer.opened,
              rect: r.drawer.rect,
              close: r.drawer.close,
              labels: r.drawer.labels.length,
              clipped: r.drawer.clippedLabels,
              launcherPresent: r.drawer.launcherPresent,
              z: r.drawer.overlayZ,
              inert: r.drawer.overlayInert,
              afterEscape: r.drawer.afterEscape,
            }
          : null,
        assistant: {
          rect: r.assistant.rect,
          fullScreen: r.assistant.fullScreen,
          docked: r.assistant.docked,
          clearsRail: r.assistant.clearsRail,
          z: [r.assistant.zPanel, r.assistant.zRail, r.assistant.zHeader],
          bg: r.assistant.background,
          ariaModal: r.assistant.ariaModal,
          formBottom: r.assistant.formBottom,
          chips: r.assistant.chips,
          chipTargets: r.assistant.chipTargets,
          closeTarget: r.assistant.closeTarget,
          horizontalOverflow: r.assistant.horizontalOverflow,
        },
        interaction: r.interaction
          ? { question: r.interaction.question, link: r.interaction.link, bubbles: r.interaction.bubbles, text: r.interaction.text.slice(0, 260) }
          : null,
        afterClose: r.afterClose,
        drawerReopen: r.drawerReopen,
        errors: r.errors,
      })),
      null,
      2,
    ),
  );
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
