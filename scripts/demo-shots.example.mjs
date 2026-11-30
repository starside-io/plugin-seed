#!/usr/bin/env node
// Captures screenshots from the demo host, in both themes.
//
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node scripts/demo-shots.example.mjs
//   ... demo-shots.example.mjs settings      only the shots whose name contains "settings"
//
// An example to copy and grow: put your copy in .claude/ (untracked) and add
// a shot per screen your plugin has.
//
// Requirements, none of them a dependency of this repo:
//   - playwright-core, installed anywhere (for example `npm install
//     playwright-core` in a scratch folder). Point PLAYWRIGHT_CORE at that
//     package folder.
//   - a Chromium build for it: `npx playwright-core install chromium`.
//   - the demo host up on port 4341, seeded with
//     scripts/demo-seed.example.mjs. SEEDLING_DEMO_URL names another address.
//
// Writes .claude/screenshots/{dark,light}/NN-name.png at 2880 x 1800: a
// 1440 x 900 viewport at device scale factor 2.

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, ".claude", "screenshots");
const BASE = process.env.SEEDLING_DEMO_URL ?? "http://127.0.0.1:4341";
const DRIVER = process.env.PLAYWRIGHT_CORE;

if (!DRIVER) {
  console.error("Set PLAYWRIGHT_CORE to a playwright-core package folder. See the top of this file.");
  process.exit(1);
}

const { chromium } = await import(pathToFileURL(join(DRIVER, "index.mjs")).href);

/**
 * Each shot: a name, a path, and optionally `prepare(page)` for whatever it
 * takes to get the screen into shape (fill a field, open a dialog, scroll).
 */
const SHOTS = [
  { name: "01-sample", path: "/" },
  { name: "02-settings", path: "/settings" },
];

async function settle(page) {
  await page.waitForLoadState("networkidle");
  // No skeletons or spinners left on the page.
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"], .animate-pulse, .animate-spin'), null, {
    timeout: 10_000,
  });
  await page.waitForTimeout(400);
}

const only = process.argv.slice(2);
const browser = await chromium.launch();
try {
  for (const theme of ["dark", "light"]) {
    mkdirSync(join(OUT, theme), { recursive: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: theme,
      locale: "en-GB",
    });
    // The UI follows the system until a choice is stored; store one anyway.
    await context.addInitScript((value) => {
      try {
        window.localStorage.setItem("seedling.theme", value);
      } catch {
        // The media query still decides.
      }
    }, theme);
    const page = await context.newPage();
    for (const shot of SHOTS) {
      if (only.length > 0 && !only.some((name) => shot.name.includes(name))) continue;
      await page.goto(`${BASE}${shot.path}`);
      await settle(page);
      if (shot.prepare) await shot.prepare(page);
      const file = join(OUT, theme, `${shot.name}.png`);
      await page.screenshot({ path: file });
      console.log(file);
    }
    await context.close();
  }
} finally {
  await browser.close();
}
