/**
 * Boots the built backend under plain Node on simulated data: the one test
 * that covers the composition root, the spawned scripts and the API together.
 */
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startDemo, type Demo } from "./launch.js";

const BACKEND = resolve(import.meta.dirname, "..", "..");
// Not dist: a running `pnpm dev` watches that and would restart.
const DIST = join(BACKEND, ".dist-test");
const NOW = new Date(2026, 11, 14, 19, 40).getTime();

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** Commands still running with the demo's folder as working directory. */
function processesIn(dir: string): string[] {
  return readdirSync("/proc").filter((pid) => {
    try {
      return /^\d+$/.test(pid) && readlinkSync(`/proc/${pid}/cwd`) === dir;
    } catch {
      return false;
    }
  });
}

describe("the demo", () => {
  let dataDir: string;
  let demo: Demo;
  let cookie: string;

  const get = async (path: string) => {
    const res = await fetch(`${demo.url}${path}`, { headers: { cookie } });
    expect(res.status, path).toBe(200);
    return res.json();
  };

  beforeAll(async () => {
    execFileSync("pnpm", ["exec", "tsc", "-p", "tsconfig.json", "--outDir", DIST], { cwd: BACKEND });
    dataDir = mkdtempSync(join(tmpdir(), "demo-app-"));
    demo = await startDemo({ distDir: DIST, dataDir, port: await freePort(), now: NOW });
    const res = await fetch(`${demo.url}/api/session`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: demo.password }),
    });
    cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  }, 60_000);
  afterAll(async () => {
    await demo?.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }, 20_000);

  it("runs the miner signed in, with the clock standing at the time it was given", async () => {
    const status = await get("/api/status");
    expect(status).toMatchObject({ miner: "RUNNING", loginRequired: false, startedAt: NOW });
  });

  it("has nothing to restart for: the seeded channels are what the drops engine picks", async () => {
    expect((await get("/api/status")).pendingRestart.pending).toBe(false);
    const logins = (await get("/api/config")).streamers.map((s: { username: string }) => s.username);
    expect(logins.slice(-4)).toEqual(["lanternlynx", "cobaltcrumpet", "rustylanterngg", "tundrateapot"]);
  });

  it("serves the simulated streamers", async () => {
    const { streamers } = await get("/api/streamers");
    expect(streamers).toHaveLength(14);
    const lynx = streamers.find((s: { username: string }) => s.username === "lanternlynx");
    expect(lynx).toMatchObject({
      isOnline: true, watching: true, displayName: "LanternLynx", ownedByGame: "Marvel Rivals",
    });
    expect(lynx.drop).toMatchObject({ minutes: 72, required: 120 });
    expect(lynx.gained24h).toBeGreaterThan(0);
  });

  it("shows drops in every state the page draws", async () => {
    const { campaigns } = await get("/api/campaigns");
    const statuses = campaigns.flatMap((c: { drops: { status: string }[] }) => c.drops.map((d) => d.status));
    expect(new Set(statuses)).toEqual(new Set(["in-progress", "claimed", "not-started", "unobtainable"]));
    expect(campaigns.some((c: { accountLink: { linked: boolean } }) => !c.accountLink.linked)).toBe(true);
  });

  it("has months of points in the insights calendar", async () => {
    const { days } = await get("/api/insights/calendar");
    expect(days.filter((d: { earned: number }) => d.earned > 0).length).toBeGreaterThan(280);
  });

  it("offers no newer release, because it cannot reach the internet", async () => {
    expect((await get("/api/status")).latestVersion ?? null).toBeNull();
    const res = await fetch(`${demo.url}/api/games/search?q=rust`, { headers: { cookie } });
    expect(res.ok).toBe(false);
  });

  it("refuses a port in use, and leaves the folder alone", async () => {
    const world = statSync(join(dataDir, "world.json"));
    const port = Number(new URL(demo.url).port);
    await expect(startDemo({ distDir: DIST, dataDir, port, now: NOW })).rejects.toThrow(/in use/);
    expect(statSync(join(dataDir, "world.json"))).toEqual(world);
  });

  it("stops everything when only the launcher is told to, even while starting", async () => {
    // cli.js finds its folder relative to itself, so it gets a copy of the tree's shape.
    const root = mkdtempSync(join(tmpdir(), "demo-cli-"));
    const backend = join(root, "apps", "backend");
    mkdirSync(backend, { recursive: true });
    symlinkSync(resolve(BACKEND, "..", "..", "python"), join(root, "python"));
    symlinkSync(join(BACKEND, "node_modules"), join(backend, "node_modules"));
    cpSync(join(BACKEND, "package.json"), join(backend, "package.json"));
    cpSync(DIST, join(backend, "dist"), { recursive: true });
    const cli = spawn(process.execPath, [join(backend, "dist", "demo", "cli.js")], {
      stdio: "ignore", env: { ...process.env, PORT: String(await freePort()) },
    });
    const exited = once(cli, "exit");
    const data = join(root, ".devdata-demo");
    try {
      await vi.waitFor(() => expect(processesIn(data)).not.toEqual([]), { timeout: 15_000, interval: 20 });
      cli.kill("SIGTERM");
      await exited;
      expect(processesIn(data)).toEqual([]);
    } finally {
      for (const pid of processesIn(data)) process.kill(Number(pid), "SIGKILL");
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("leaves nothing running once stopped", async () => {
    if (process.platform === "linux") expect(processesIn(dataDir).length).toBeGreaterThan(0);
    await demo.stop();
    await expect(fetch(demo.url)).rejects.toThrow();
    if (process.platform === "linux") expect(processesIn(dataDir)).toEqual([]);
  }, 20_000);
});
