import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config/store.js";
import { CampaignHistory } from "../db/campaignHistory.js";
import { History } from "../db/history.js";
import { openDb, type Db } from "../db/schema.js";
import { NotifyStore } from "../notify/store.js";
import { seedDemo, type World } from "./seed.js";

const NOW = new Date(2026, 11, 14, 19, 40).getTime();
const DAY_MS = 86_400_000;

const folders: string[] = [];
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "demo-seed-"));
  folders.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

describe("a seeded folder", () => {
  let dir: string;
  let world: World;
  let db: Db;
  beforeAll(() => {
    dir = folder();
    world = seedDemo(dir, NOW);
    db = openDb(join(dir, "history.db"));
  }, 30_000);
  afterAll(() => { db.close(); });

  it("has a config the app accepts", () => {
    const config = loadConfig(join(dir, "config.json"));
    expect(config.streamers.length).toBeGreaterThanOrEqual(10);
    expect(config.subscriptions.length).toBeGreaterThanOrEqual(2);
    expect(config.followedGames.length).toBeGreaterThanOrEqual(1);
  });

  it("ends its history at the balances the stand-in for Twitch reports", () => {
    const history = new History(db);
    for (const { username, enabled } of loadConfig(join(dir, "config.json")).streamers) {
      if (enabled) expect(history.latest(username), username).toBe(world.streamers[username]!.points);
    }
  });

  it("covers months of days, with untracked gaps", () => {
    const days = db.prepare("SELECT COUNT(DISTINCT day) AS n FROM daily_points").get() as { n: number };
    expect(days.n).toBeGreaterThan(280);
    expect(new History(db).observedSpans(NOW - 90 * DAY_MS, NOW).length).toBeGreaterThan(1);
  });

  it("gives a regular streamer a full last week", () => {
    const { n } = db.prepare(
      "SELECT COUNT(*) AS n FROM streamer_sessions WHERE streamer = 'captainbramble' AND start_ts > ?",
    ).get(NOW - 7 * DAY_MS) as { n: number };
    expect(n).toBeGreaterThanOrEqual(4);
  });

  it("has a stream mined in part and an untracked stretch in the last week", () => {
    const week = NOW - 7 * DAY_MS;
    const history = new History(db);
    expect(history.observedSpans(week, NOW).length).toBeGreaterThan(1);
    const mined = history.minerSpans(week);
    const partly = history.streamerSpans("captainbramble", week).filter((stream) =>
      mined.some((m) => m.end !== null && m.end > stream.start && m.end < (stream.end ?? NOW)));
    expect(partly.length).toBeGreaterThan(0);
  });

  it("shows more than watch points in the latest activity", () => {
    // As many as the dashboard lists.
    const types = new History(db).recentEvents(20).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(
      ["DROP_CLAIM", "GAIN_FOR_WATCH_STREAK", "BONUS_CLAIM", "STREAMER_ONLINE"]));
  });

  it("has an inbox and a campaign history", () => {
    expect(new NotifyStore(db).inbox(null, 50).length).toBeGreaterThanOrEqual(6);
    expect(new CampaignHistory(db).all().filter((c) => c.endsAt! < NOW)).toHaveLength(3);
  });

  it("is the same again for the same time", () => {
    const again = folder();
    expect(seedDemo(again, NOW)).toEqual(world);
    const rows = (from: Db) => from
      .prepare("SELECT streamer, ts, balance FROM point_snapshots ORDER BY id").all();
    const other = openDb(join(again, "history.db"));
    expect(rows(other)).toEqual(rows(db));
    other.close();
  }, 30_000);
});

describe("seedDemo", () => {
  it("refuses a folder that is not a demo folder", () => {
    const dir = folder();
    writeFileSync(join(dir, "config.json"), "{}");
    expect(() => seedDemo(dir, NOW)).toThrow(/not a demo folder/);
    expect(readFileSync(join(dir, "config.json"), "utf8")).toBe("{}");
  });

  it("starts over in a folder it was interrupted in", () => {
    const dir = folder();
    vi.spyOn(History.prototype, "observe").mockImplementationOnce(() => { throw new Error("interrupted"); });
    expect(() => seedDemo(dir, NOW)).toThrow("interrupted");
    expect(readdirSync(dir)).toContain("history.db");
    expect(() => seedDemo(dir, NOW)).not.toThrow();
  }, 30_000);

  it("replaces an earlier demo", () => {
    const dir = folder();
    writeFileSync(join(dir, "world.json"), "{}");
    writeFileSync(join(dir, "live.json"), "{}");
    seedDemo(dir, NOW);
    expect(existsSync(join(dir, "live.json"))).toBe(false);
  }, 30_000);
});
