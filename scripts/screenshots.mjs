/**
 * Takes the README's screenshots from the demo: `pnpm screenshots`.
 *
 * The date, the data and the readings of the real process are all fixed, so
 * an image only changes when the app does. Needs Chromium once
 * (`pnpm exec playwright install chromium`) and an emoji font.
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { startDemo } from "../apps/backend/dist/demo/launch.js";

process.env.TZ = "UTC";
const NOW = new Date(2026, 11, 18, 19, 40).getTime();

const root = resolve(import.meta.dirname, "..");
const out = resolve(root, "screenshots");
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const open = (page, screen) =>
  page.getByRole("navigation").getByRole("button", { name: new RegExp(`^${screen}`) }).click();

const SHOTS = [
  { name: "dashboard", viewport: DESKTOP, go: async () => {} },
  // The same page scrolled to its end: gift subs and recent activity.
  { name: "activity", viewport: { width: 1440, height: 930 }, go: async (page) => {
    await page.getByRole("heading", { name: "Recent activity" }).hover();
    await page.mouse.wheel(0, 10_000);
    await page.mouse.move(0, 0);
  } },
  // Tall enough for the whole dialog, down to the hours it is usually live.
  { name: "streamer", viewport: { width: 1440, height: 1310 }, go: async (page) => {
    await page.getByRole("button", { name: "Details for CaptainBramble" }).click();
    await page.getByRole("dialog").getByRole("status", { name: "Loading history" }).waitFor({ state: "detached" });
    // The coverage card of the day the miner was stopped for two hours, there.
    const track = page.getByTestId("coverage-day").filter({ hasText: "Dec 14" }).getByTestId("coverage-track");
    const { width, height } = await track.boundingBox();
    await track.hover({ position: { x: width * 17 / 24, y: height / 2 } });
  } },
  { name: "drops", viewport: DESKTOP, go: async (page) => {
    await open(page, "Drops");
    await page.getByTestId("campaign-card").first().waitFor();
  } },
  { name: "insights", viewport: DESKTOP, go: async (page) => {
    await open(page, "Insights");
    await page.getByText("Top channels").waitFor();
  } },
  // From the top to the end of the Miner card.
  { name: "settings", viewport: { width: 1440, height: 1616 }, go: async (page) => {
    await open(page, "Settings");
    await page.getByRole("heading", { name: "Default streamer settings" }).waitFor();
  } },
  { name: "streamer-settings", viewport: DESKTOP, go: async (page) => {
    await open(page, "Streamers");
    await page.getByRole("button", { name: "Settings for captainbramble" }).click();
    await page.getByRole("dialog").waitFor();
  } },
  { name: "mobile", viewport: PHONE, go: async () => {} },
];

/** Runs in the page: replaces what depends on how long the demo has been up. */
function pinReadings(now) {
  const pin = (value) => {
    if (value === null || typeof value !== "object") return value;
    if ("startedAt" in value && "stats" in value) {
      value.startedAt = now - (2 * 24 + 7) * 3_600_000;
      value.stats = { ...value.stats, cpu: 1.5 + Math.sin(Date.now() / 2_600) * 0.6, rssBytes: 96 * 1024 * 1024 };
    }
    if ("lastUpdated" in value) value.lastUpdated = now - 4_000;
    return value;
  };
  const parse = JSON.parse;
  JSON.parse = (...args) => pin(parse(...args));
  const json = Response.prototype.json;
  Response.prototype.json = async function () { return pin(await json.call(this)); };
  // Kept for fillCpuGraph.
  window.EventSource = class extends EventSource {
    constructor(...args) {
      super(...args);
      window.demoStream = this;
    }
  };
}

/** The header's CPU graph needs a minute of status events: repeats one, back-dated. */
async function fillCpuGraph(page) {
  for (let ago = 70_000; ago >= 0; ago -= 5_000) {
    await page.clock.setFixedTime(NOW - ago);
    await page.evaluate(async () => {
      const data = await (await fetch("/api/status")).text();
      window.demoStream.dispatchEvent(new MessageEvent("status", { data }));
    });
  }
}

async function take(browser, demo, shot) {
  const context = await browser.newContext({
    viewport: shot.viewport, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC",
    reducedMotion: "reduce", serviceWorkers: "block",
  });
  try {
    await context.request.post(`${demo.url}/api/session`, { data: { password: demo.password } });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const broken = [];
    page.on("requestfailed", (r) => { if (r.resourceType() === "image") broken.push(r.url()); });
    page.on("response", (r) => {
      if (r.request().resourceType() === "image" && r.status() >= 400) broken.push(r.url());
    });
    await page.clock.setFixedTime(NOW);
    await page.addInitScript(pinReadings, NOW);
    await page.goto(demo.url);
    await page.getByRole("button", { name: "Details for CaptainBramble" }).waitFor();
    await fillCpuGraph(page);
    await shot.go(page);
    await page.waitForFunction(() => [...document.images].every((img) => {
      const box = img.getBoundingClientRect();
      const visible = box.top < innerHeight && box.bottom > 0;
      return !visible || img.complete;
    }));
    await page.evaluate(() => document.fonts.ready);
    // Charts and dialogs still settle after their data is in.
    await page.waitForTimeout(600);
    if (broken.length > 0) throw new Error(`${shot.name}: images failed to load:\n${broken.join("\n")}`);
    return { file: `${shot.name}.png`, image: await page.screenshot() };
  } finally {
    await context.close();
  }
}

const demo = await startDemo({
  distDir: resolve(root, "apps/backend/dist"),
  staticRoot: resolve(root, "apps/frontend/dist"),
  // Its own folder and port, so a running `pnpm demo` is left alone.
  dataDir: resolve(root, ".devdata-screenshots"),
  port: 8091,
  now: NOW,
});
try {
  const browser = await chromium.launch();
  try {
    const taken = await Promise.all(SHOTS.map((shot) => take(browser, demo, shot)));
    // Only once every shot has worked: the publish script takes whatever is
    // in the folder, so it must never hold part of a set or an old image.
    mkdirSync(out, { recursive: true });
    for (const file of readdirSync(out)) if (file.endsWith(".png")) rmSync(resolve(out, file));
    for (const { file, image } of taken) {
      writeFileSync(resolve(out, file), image);
      console.log(`screenshots/${file}`);
    }
  } finally {
    await browser.close();
  }
} finally {
  await demo.stop();
}
