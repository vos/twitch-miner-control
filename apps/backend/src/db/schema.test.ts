import { afterEach, beforeEach, describe, expect, test } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db } from "./schema.js";

const columns = (db: Db, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[])
    .map((c) => c.name);

test("creates the span tables", () => {
  const db = openDb(":memory:");
  expect(columns(db, "streamer_sessions")).toEqual(
    expect.arrayContaining([
      "streamer", "stream_id", "start_ts", "end_ts", "anchor_points",
    ]),
  );
  expect(columns(db, "miner_sessions")).toEqual(
    expect.arrayContaining(["start_ts", "end_ts", "heartbeat"]),
  );
});

test("creates the streamers table with the sighting floor", () => {
  // first_seen_ts is the floor under every mining figure; the avatar
  // columns share the row because both are per-streamer and keyed alike.
  const db = openDb(":memory:");
  expect(columns(db, "streamers")).toEqual(
    expect.arrayContaining([
      "login", "first_seen_ts", "last_seen_ts", "display_name",
      "avatar_url", "fetched_at",
    ]),
  );
});

test("keeps one row per real stream", () => {
  const db = openDb(":memory:");
  const insert = () => db.prepare(
    "INSERT INTO streamer_sessions (streamer, stream_id, start_ts) VALUES (?, ?, ?)",
  ).run("alpha", "S1", 1000);
  insert();
  // A restart mid-stream must not open a second row for the same stream.
  expect(insert).toThrow(/UNIQUE/);
});

test("lets two streamers share a stream id", () => {
  // Stream ids are unique per channel, not globally, and the constraint
  // must not collapse two channels into one row.
  const db = openDb(":memory:");
  const insert = (streamer: string) => db.prepare(
    "INSERT INTO streamer_sessions (streamer, stream_id, start_ts) VALUES (?, ?, ?)",
  ).run(streamer, "S1", 1000);
  insert("alpha");
  expect(() => insert("beta")).not.toThrow();
});

test("adds new event columns to a database created before they existed", () => {
  // Simulates an existing install. CREATE TABLE IF NOT EXISTS is a no-op
  // against an existing table, so without the migration guard every
  // insert naming `streamer` would fail against an older database.
  const dir = mkdtempSync(join(tmpdir(), "schema-"));
  const file = join(dir, "history.db");
  const old = new Database(file);
  old.exec(
    "CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, type TEXT NOT NULL)",
  );
  old.close();

  const db = openDb(file);
  expect(columns(db, "events")).toEqual(expect.arrayContaining(["message", "streamer"]));
  // The migration must be idempotent: reopening must not fail on a
  // duplicate column.
  db.close();
  const again = openDb(file);
  expect(columns(again, "events")).toContain("streamer");
  again.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("poll_sessions on a database that predates it", () => {
  const H = 3_600_000;
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "schema-"));
    file = join(dir, "history.db");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** An install from before the table: the history, minus poll_sessions. */
  function legacy(seed: (db: Db) => void): Db {
    const db = openDb(file);
    db.exec("DROP TABLE poll_sessions");
    seed(db);
    db.close();
    return openDb(file);
  }
  const miner = (db: Db, start: number, end: number) => db
    .prepare("INSERT INTO miner_sessions (start_ts, end_ts, heartbeat) VALUES (?, ?, ?)")
    .run(start, end, end);
  const stream = (db: Db, id: string, start: number, end: number | null) => db
    .prepare("INSERT INTO streamer_sessions (streamer, stream_id, start_ts, end_ts) VALUES ('alpha', ?, ?, ?)")
    .run(id, start, end);
  const ends = (db: Db) => Object.fromEntries(
    (db.prepare("SELECT stream_id, end_ts FROM streamer_sessions").all() as
      { stream_id: string; end_ts: number | null }[]).map((r) => [r.stream_id, r.end_ts]),
  );

  // Up 0-2h with a ten-second miner restart in it, down until 10h.
  const history = (db: Db) => {
    miner(db, 0, H);
    miner(db, H + 10_000, 2 * H);
    miner(db, 10 * H, 11 * H);
  };

  test("backfills watched spans from miner uptime, merged across restarts", () => {
    const db = legacy(history);
    expect(db.prepare("SELECT start_ts AS start, end_ts AS end FROM poll_sessions ORDER BY id").all())
      .toEqual([{ start: 0, end: 2 * H }, { start: 10 * H, end: 11 * H }]);
  });

  test("moves a stream closed by the boot poll back to where watching stopped", () => {
    const db = legacy((d) => {
      history(d);
      stream(d, "boot", H / 2, 10 * H + 20_000);
      stream(d, "gap", H / 2, 6 * H);
    });
    expect(ends(db)).toMatchObject({ boot: 2 * H, gap: 2 * H });
  });

  test("keeps streams whose end was watched", () => {
    const db = legacy((d) => {
      history(d);
      stream(d, "inside", H / 2, 3 * H / 2);
      stream(d, "later", 10 * H + 30 * 60_000, 10 * H + 40 * 60_000);
      stream(d, "open", 10 * H, null);
    });
    expect(ends(db)).toEqual({
      inside: 3 * H / 2, later: 10 * H + 40 * 60_000, open: null,
    });
  });

  test("keeps a stream that started after watching stopped", () => {
    // Twitch dates it inside the gap, so it was first seen by a poll after
    // the gap -- and the poll that closed it watched it end.
    const db = legacy((d) => {
      history(d);
      stream(d, "late", 5 * H, 10 * H + 60_000);
    });
    expect(ends(db)).toEqual({ late: 10 * H + 60_000 });
  });

  test("runs once", () => {
    let db = legacy((d) => {
      history(d);
      stream(d, "boot", H / 2, 10 * H + 20_000);
    });
    db.prepare("UPDATE streamer_sessions SET end_ts = ?").run(10 * H + 20_000);
    db.close();
    db = openDb(file);
    expect(ends(db)).toEqual({ boot: 10 * H + 20_000 });
    db.close();
  });
});

describe("unwatched snapshot columns on a database that predates them", () => {
  const H = 3_600_000;
  // Local days: the daily_points rows a repair invalidates are local.
  const at = (day: number, hour: number) => new Date(2026, 8, day, hour).getTime();
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "schema-"));
    file = join(dir, "history.db");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** An install from before the columns, with poll_sessions already in. */
  function legacy(seed: (db: Db) => void): Db {
    const db = openDb(file);
    db.exec(`
      DROP TABLE point_snapshots;
      CREATE TABLE point_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT, streamer TEXT NOT NULL,
        ts INTEGER NOT NULL, balance INTEGER NOT NULL
      );
    `);
    seed(db);
    db.close();
    return openDb(file);
  }
  const watched = (db: Db, start: number, end: number) => db
    .prepare("INSERT INTO poll_sessions (start_ts, end_ts) VALUES (?, ?)").run(start, end);
  const snap = (db: Db, ts: number, balance: number) => db
    .prepare("INSERT INTO point_snapshots (streamer, ts, balance) VALUES ('alpha', ?, ?)")
    .run(ts, balance);
  const flags = (db: Db) => db
    .prepare("SELECT ts, unwatched_since AS since, unwatched_change AS change FROM point_snapshots ORDER BY ts")
    .all();

  test("marks the snapshot a boot poll wrote after an outage", () => {
    // Watched the 14th 10:00-12:00 and from the 16th 09:00.
    const db = legacy((d) => {
      watched(d, at(14, 10), at(14, 12));
      watched(d, at(16, 9), at(16, 11));
      snap(d, at(14, 11), 100);
      snap(d, at(16, 9), 900);
      // Seconds after the boot snapshot: watched, even inside the boot window.
      snap(d, at(16, 9) + 30_000, 905);
      snap(d, at(16, 10), 910);
    });
    expect(flags(db)).toEqual([
      { ts: at(14, 11), since: null, change: null },
      { ts: at(16, 9), since: at(14, 12), change: 800 },
      { ts: at(16, 9) + 30_000, since: null, change: null },
      { ts: at(16, 10), since: null, change: null },
    ]);
  });

  test("leaves snapshots with no record of watching unmarked", () => {
    const db = legacy((d) => {
      snap(d, at(14, 11), 100);
      snap(d, at(16, 9), 900);
    });
    expect(flags(db).every((r) => (r as { since: unknown }).since === null)).toBe(true);
  });

  test("drops rolled-up days that counted an outage's change, so they roll up again", () => {
    const db = legacy((d) => {
      watched(d, at(14, 10), at(14, 12));
      watched(d, at(16, 9), at(16, 11));
      snap(d, at(14, 11), 100);
      snap(d, at(16, 9), 900);
      const day = d.prepare("INSERT INTO daily_points (day, streamer, earned) VALUES (?, ?, ?)");
      day.run("2026-09-14", "alpha", 0);
      day.run("2026-09-16", "alpha", 800);
      day.run("2026-09-16", "beta", 5);
    });
    expect(db.prepare("SELECT day, streamer FROM daily_points ORDER BY day").all())
      .toEqual([{ day: "2026-09-14", streamer: "alpha" }]);
  });
});
