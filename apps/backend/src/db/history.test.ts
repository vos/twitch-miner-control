import { afterEach, beforeEach, describe, expect, test } from "vitest";
import Database from "better-sqlite3";
import { openDb } from "./schema.js";
import { History, OBSERVATION_GAP_MS } from "./history.js";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

let history: History;
beforeEach(() => { history = new History(openDb(":memory:")); });

test("records a first balance", () => {
  expect(history.recordPoints("alpha", 100, 1000)).toBe(true);
  expect(history.pointsSeries("alpha", 0, 9999)).toEqual([{ ts: 1000, balance: 100 }]);
});

test("skips writes when the balance has not changed", () => {
  history.recordPoints("alpha", 100, 1000);
  expect(history.recordPoints("alpha", 100, 2000)).toBe(false);
  expect(history.pointsSeries("alpha", 0, 9999)).toHaveLength(1);
});

test("records a write when the balance changes", () => {
  history.recordPoints("alpha", 100, 1000);
  history.recordPoints("alpha", 150, 2000);
  expect(history.pointsSeries("alpha", 0, 9999)).toEqual([
    { ts: 1000, balance: 100 },
    { ts: 2000, balance: 150 },
  ]);
});

test("tracks streamers independently", () => {
  history.recordPoints("alpha", 100, 1000);
  history.recordPoints("beta", 100, 1000);
  expect(history.recordPoints("beta", 200, 2000)).toBe(true);
  expect(history.latest("alpha")).toBe(100);
  expect(history.latest("beta")).toBe(200);
});

test("filters the series by time range", () => {
  history.recordPoints("alpha", 1, 1000);
  history.recordPoints("alpha", 2, 2000);
  history.recordPoints("alpha", 3, 3000);
  expect(history.pointsSeries("alpha", 1500, 2500)).toEqual([{ ts: 2000, balance: 2 }]);
});

test("latest returns null for an unknown streamer", () => {
  expect(history.latest("ghost")).toBe(null);
});

test("stores the event type alongside the miner's own message", () => {
  history.recordEvent("STREAMER_ONLINE", 1000, { message: "forsen is now streaming" });
  history.recordEvent("GAIN_FOR_CLAIM", 2000, { message: "+50 -> forsen" });
  expect(history.recentEvents(10)).toEqual([
    { ts: 2000, type: "GAIN_FOR_CLAIM", message: "+50 -> forsen", earned: null },
    { ts: 1000, type: "STREAMER_ONLINE", message: "forsen is now streaming", earned: null },
  ]);
});

test("an event recorded without a message stores null", () => {
  history.recordEvent("BONUS_CLAIM", 1000);
  expect(history.recentEvents(10)).toEqual([
    { ts: 1000, type: "BONUS_CLAIM", message: null, earned: null },
  ]);
});

test("adds the message column to a database created without it", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "history-migrate-"));
  const dbPath = join(tempDir, "test.db");
  try {
    // The pre-message shape, as an existing deployment has it on disk.
    const legacy = new Database(dbPath);
    legacy.exec(
      "CREATE TABLE events (" +
        "id INTEGER PRIMARY KEY AUTOINCREMENT," +
        "ts INTEGER NOT NULL," +
        "type TEXT NOT NULL)",
    );
    legacy.prepare("INSERT INTO events (ts, type) VALUES (?, ?)").run(500, "OLD_EVENT");
    legacy.close();

    // The old row survives the migration and reads back with no message,
    // and a new row writes against the widened table.
    const db = openDb(dbPath);
    const migrated = new History(db);
    migrated.recordEvent("NEW_EVENT", 1500, { message: "forsen is now streaming" });
    expect(migrated.recentEvents(10)).toEqual([
      { ts: 1500, type: "NEW_EVENT", message: "forsen is now streaming", earned: null },
      { ts: 500, type: "OLD_EVENT", message: null, earned: null },
    ]);
    db.close();
  } finally {
    rmSync(tempDir, { recursive: true });
  }
});

test("lastWatchGain reports the newest watch gain for the streamer", () => {
  history.recordEvent("GAIN_FOR_WATCH", 1000, { message: "+10 -> forsen", streamer: "forsen" });
  history.recordEvent("GAIN_FOR_WATCH", 3000, { message: "+10 -> forsen", streamer: "forsen" });
  expect(history.lastWatchGain("forsen")).toBe(3000);
});

test("lastWatchGain ignores gains that are not for watching", () => {
  // A claim or a raid says points arrived, not that the miner holds a
  // watch slot -- which is the only thing this answers.
  history.recordEvent("GAIN_FOR_CLAIM", 2000, { message: "+50 -> forsen", streamer: "forsen" });
  history.recordEvent("GAIN_FOR_RAID", 2500, { message: "+50 -> forsen", streamer: "forsen" });
  expect(history.lastWatchGain("forsen")).toBeNull();
});

test("lastWatchGain does not read another streamer's watch gain", () => {
  history.recordEvent("GAIN_FOR_WATCH", 1000, { message: "+10 -> forsen", streamer: "forsen" });
  expect(history.lastWatchGain("alpha")).toBeNull();
});

test("lastWatchGain is null when an event could not be attributed", () => {
  // An ambiguous line is stored with a null streamer; it must not count
  // toward any channel.
  history.recordEvent("GAIN_FOR_WATCH", 1000, { message: "+10 -> someone", streamer: null });
  expect(history.lastWatchGain("someone")).toBeNull();
});

test("recentEvents respects the limit and returns newest first", () => {
  for (let i = 1; i <= 5; i++) history.recordEvent("BONUS_CLAIM", i * 1000);
  expect(history.recentEvents(2).map((e) => e.ts)).toEqual([5000, 4000]);
});

test("reopening the same database keeps the data", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "history-test-"));
  const dbPath = join(tempDir, "test.db");

  try {
    // Write data and close the connection
    const db1 = openDb(dbPath);
    const first = new History(db1);
    first.recordPoints("alpha", 42, 1000);
    first.recordEvent("TEST_EVENT", 500);
    db1.close();

    // Reopen and verify data persists
    const db2 = openDb(dbPath);
    const second = new History(db2);
    expect(second.latest("alpha")).toBe(42);
    expect(second.pointsSeries("alpha", 0, 9999)).toEqual([{ ts: 1000, balance: 42 }]);
    expect(second.recentEvents(10)).toEqual([
      { ts: 500, type: "TEST_EVENT", message: null, earned: null },
    ]);
    db2.close();
  } finally {
    rmSync(tempDir, { recursive: true });
  }
});

test("balanceAt returns the balance in force at a moment, not the nearest one", () => {
  history.recordPoints("alpha", 100, 1000);
  history.recordPoints("alpha", 500, 5000);
  // 4900 is nearer to 5000, but at that instant the balance was still 100.
  expect(history.balanceAt("alpha", 4900)).toBe(100);
  expect(history.balanceAt("alpha", 5000)).toBe(500);
});

test("balanceAt returns null before the first snapshot", () => {
  history.recordPoints("alpha", 100, 1000);
  expect(history.balanceAt("alpha", 999)).toBe(null);
});

test("balanceAt is per streamer", () => {
  history.recordPoints("alpha", 100, 1000);
  history.recordPoints("beta", 700, 1000);
  expect(history.balanceAt("beta", 2000)).toBe(700);
});

test("seriesSince returns ascending samples from the cutoff", () => {
  history.recordPoints("alpha", 1, 1000);
  history.recordPoints("alpha", 2, 2000);
  history.recordPoints("alpha", 3, 3000);
  expect(history.seriesSince("alpha", 2000)).toEqual([
    { ts: 2000, balance: 2 },
    { ts: 3000, balance: 3 },
  ]);
});

test("earliestSample returns the first known snapshot with its timestamp", () => {
  history.recordPoints("alpha", 100, 1000);
  history.recordPoints("alpha", 500, 5000);
  expect(history.earliestSample("alpha")).toEqual({ ts: 1000, balance: 100 });
});

test("earliestSample returns null for a streamer with no history", () => {
  expect(history.earliestSample("ghost")).toBe(null);
});

test("earliestSample is per streamer", () => {
  history.recordPoints("alpha", 100, 1000);
  history.recordPoints("beta", 700, 2000);
  expect(history.earliestSample("beta")).toEqual({ ts: 2000, balance: 700 });
});

test("opens one session per stream and ignores repeat sightings", () => {
  history.openStreamerSession("alpha", "S1", 1000, 500);
  history.openStreamerSession("alpha", "S1", 1000, 900);
  expect(history.streamerSpans("alpha")).toEqual([{ start: 1000, end: null }]);
  // The anchor is the FIRST sighting's balance. A later tick must not
  // move it, or the per-stream gain would reset to zero every poll.
  expect(history.streamAnchor("alpha", "S1")).toBe(500);
});

test("records a stream joined late with its true start", () => {
  // We first looked at 9000, but Twitch says the stream began at 1000.
  history.openStreamerSession("alpha", "S1", 1000, 500);
  expect(history.streamerSpans("alpha")).toEqual([{ start: 1000, end: null }]);
});

test("closes sessions other than the live one", () => {
  history.openStreamerSession("alpha", "S1", 1000, 0);
  history.closeStreamerSessionsExcept("alpha", null, 5000);
  expect(history.streamerSpans("alpha")).toEqual([{ start: 1000, end: 5000 }]);
});

test("leaves the live session open", () => {
  history.openStreamerSession("alpha", "S1", 1000, 0);
  history.closeStreamerSessionsExcept("alpha", "S1", 5000);
  expect(history.streamerSpans("alpha")).toEqual([{ start: 1000, end: null }]);
});

test("closes a previous stream when a new one starts", () => {
  history.openStreamerSession("alpha", "S1", 1000, 0);
  history.openStreamerSession("alpha", "S2", 6000, 20);
  history.closeStreamerSessionsExcept("alpha", "S2", 6000, 5000);
  expect(history.streamerSpans("alpha")).toEqual([
    { start: 1000, end: 6000 },
    { start: 6000, end: null },
  ]);
});

test("reports when a streamer was last live", () => {
  history.openStreamerSession("alpha", "S1", 1000, 0);
  history.recordPoints("alpha", 10, 5000);
  history.closeStreamerSessionsExcept("alpha", null, 5000);
  expect(history.lastLive("alpha")).toBe(5000);
});

test("reports no last-live while the streamer is live", () => {
  history.openStreamerSession("alpha", "S1", 1000, 0);
  expect(history.lastLive("alpha")).toBeNull();
});

test("reports no last-live for a streamer never seen live", () => {
  expect(history.lastLive("nobody")).toBeNull();
});

test("reports no anchor for an unknown stream", () => {
  expect(history.streamAnchor("alpha", "nope")).toBeNull();
});

test("tracks miner sessions with a heartbeat", () => {
  history.openMinerSession(1000);
  history.beatMinerSession(2000);
  history.closeMinerSession(3000);
  expect(history.minerSpans()).toEqual([{ start: 1000, end: 3000 }]);
});

test("closes a killed miner session at its heartbeat, not at boot", () => {
  // The process died after the 2000 heartbeat; boot happens much later.
  // Closing at boot would invent hours of mining that never happened.
  history.openMinerSession(1000);
  history.beatMinerSession(2000);
  history.recoverOpenSessions();
  expect(history.minerSpans()).toEqual([{ start: 1000, end: 2000 }]);
});

test("leaves streamer sessions open on recovery", () => {
  // They are keyed on Twitch's stream id, so the first post-boot poll
  // either matches the row or closes it. Nothing to guess at here.
  history.openStreamerSession("alpha", "S1", 1000, 0);
  history.recoverOpenSessions();
  expect(history.streamerSpans("alpha")).toEqual([{ start: 1000, end: null }]);
});

test("closes a stream that ended during downtime at its last sighting", () => {
  // Last seen live at 4000, then the backend was down for hours. The boot
  // poll finds it offline, but it ended at some unknown point of the
  // outage: closing at the boot poll would bill all of it as online.
  history.openStreamerSession("alpha", "S1", 1000, 0);
  history.closeStreamerSessionsExcept("alpha", null, 4000 + OBSERVATION_GAP_MS + 1, 4000);
  expect(history.streamerSpans("alpha")).toEqual([{ start: 1000, end: 4000 }]);
});

test("ignores the boot poll's own snapshot when closing after downtime", () => {
  // The bug from the coverage strip: the balance moved while we were
  // away, so the boot poll wrote a snapshot just before closing. A clamp
  // to the last snapshot then clamped to now.
  history.openStreamerSession("alpha", "S1", 1000, 0);
  history.recordPoints("alpha", 10, 4000);
  history.recordPoints("alpha", 900, 99_000_000);
  history.closeStreamerSessionsExcept("alpha", null, 99_000_000, 4000);
  expect(history.streamerSpans("alpha")).toEqual([{ start: 1000, end: 4000 }]);
});

test("closes at the poll when the last sighting was the poll before", () => {
  // Watching all along: the stream ended between two ordinary polls, and
  // this one -- often rung by the miner's own offline event -- is nearer.
  history.openStreamerSession("alpha", "S1", 1000, 0);
  history.closeStreamerSessionsExcept("alpha", null, 9000, 9000 - 60_000);
  expect(history.streamerSpans("alpha")).toEqual([{ start: 1000, end: 9000 }]);
});

test("never closes a session before it started", () => {
  // Last seen before a stream Twitch dates to later: zero length, not
  // negative.
  history.openStreamerSession("gamma", "S1", 1000, 0);
  history.closeStreamerSessionsExcept("gamma", null, 99_000_000, 500);
  expect(history.streamerSpans("gamma")).toEqual([{ start: 1000, end: 1000 }]);
});

test("splits a miner session over a heartbeat gap", () => {
  // A suspended host: the process resumes with no exit and no boot, so
  // only the stale heartbeat says it was not running.
  history.openMinerSession(1000);
  history.beatMinerSession(2000);
  history.beatMinerSession(2000 + OBSERVATION_GAP_MS + 1);
  history.closeMinerSession(9_999_999);
  expect(history.minerSpans()).toEqual([
    { start: 1000, end: 2000 },
    { start: 2000 + OBSERVATION_GAP_MS + 1, end: 9_999_999 },
  ]);
});

test("does nothing on a heartbeat with no miner session open", () => {
  history.beatMinerSession(5000);
  expect(history.minerSpans()).toEqual([]);
});

test("extends one watched span across ordinary polls", () => {
  history.observe(1000);
  history.observe(1000 + 60_000);
  history.observe(1000 + 60_000 + OBSERVATION_GAP_MS);
  expect(history.observedSpans(0, 10 * OBSERVATION_GAP_MS)).toEqual([
    { start: 1000, end: 1000 + 60_000 + OBSERVATION_GAP_MS },
  ]);
});

test("starts a new watched span after a gap", () => {
  history.observe(1000);
  history.observe(1000 + OBSERVATION_GAP_MS + 1);
  expect(history.observedSpans(0, 10 * OBSERVATION_GAP_MS)).toEqual([
    { start: 1000, end: 1000 },
    { start: 1000 + OBSERVATION_GAP_MS + 1, end: 1000 + OBSERVATION_GAP_MS + 1 },
  ]);
});

test("ignores an out-of-order poll", () => {
  history.observe(5000);
  history.observe(4000);
  expect(history.observedSpans(0, 10 * OBSERVATION_GAP_MS)).toEqual([{ start: 5000, end: 5000 }]);
});

test("runs a watched span still being extended to now", () => {
  history.observe(1000);
  history.observe(2000);
  expect(history.observedSpans(0, 2000 + 60_000)).toEqual([{ start: 1000, end: 2000 + 60_000 }]);
});

test("filters watched spans by window", () => {
  history.observe(1000);
  history.observe(1000 + OBSERVATION_GAP_MS + 1);
  expect(history.observedSpans(2000, 10 * OBSERVATION_GAP_MS)).toHaveLength(1);
});

test("filters spans by window", () => {
  history.openStreamerSession("alpha", "S1", 1000, 0);
  history.recordPoints("alpha", 10, 2000);
  history.closeStreamerSessionsExcept("alpha", null, 2000);
  expect(history.streamerSpans("alpha", 5000)).toEqual([]);
  expect(history.streamerSpans("alpha", 1500)).toHaveLength(1);
});

test("prunes snapshots older than the cutoff", () => {
  history.recordPoints("alpha", 100, 1000);
  history.recordPoints("alpha", 200, 9000);
  expect(history.prunePoints(5000)).toBe(1);
  expect(history.pointsSeries("alpha", 0, 99_999)).toEqual([{ ts: 9000, balance: 200 }]);
});

test("reports nothing pruned when everything is inside the window", () => {
  history.recordPoints("alpha", 100, 9000);
  expect(history.prunePoints(5000)).toBe(0);
});

test("leaves span tables alone when pruning", () => {
  // They are the source of the all-time mining figure; pruning them
  // would corrupt the number they exist to answer.
  history.openStreamerSession("alpha", "S1", 1000, 0);
  history.openMinerSession(1000);
  history.prunePoints(99_999);
  expect(history.streamerSpans("alpha")).toHaveLength(1);
  expect(history.minerSpans()).toHaveLength(1);
});

// --- Liveness from the miner's own log -------------------------------------
//
// The miner announces every channel's state within about a second of
// starting ("is Online!" / "is Offline!"), which the doorbell records as
// STREAMER_ONLINE / STREAMER_OFFLINE against the streamer it names. That
// is minutes -- and on a cold start, seconds -- ahead of the Twitch pass.

test("lastLiveness reports the newest online verdict", () => {
  history.recordEvent("STREAMER_OFFLINE", 1000, { message: "is Offline!", streamer: "forsen" });
  history.recordEvent("STREAMER_ONLINE", 3000, { message: "is Online!", streamer: "forsen" });
  expect(history.lastLiveness("forsen")).toEqual({ online: true, ts: 3000 });
});

test("lastLiveness reports the newest offline verdict", () => {
  history.recordEvent("STREAMER_ONLINE", 1000, { message: "is Online!", streamer: "forsen" });
  history.recordEvent("STREAMER_OFFLINE", 3000, { message: "is Offline!", streamer: "forsen" });
  expect(history.lastLiveness("forsen")).toEqual({ online: false, ts: 3000 });
});

test("lastLiveness ignores events that say nothing about liveness", () => {
  history.recordEvent("GAIN_FOR_WATCH", 5000, { message: "+10", streamer: "forsen" });
  history.recordEvent("BONUS_CLAIM", 6000, { message: "claimed", streamer: "forsen" });
  expect(history.lastLiveness("forsen")).toBeNull();
});

test("lastLiveness does not read another streamer's verdict", () => {
  history.recordEvent("STREAMER_ONLINE", 1000, { message: "is Online!", streamer: "forsen" });
  expect(history.lastLiveness("alpha")).toBeNull();
});

test("lastLiveness is null when an event could not be attributed", () => {
  history.recordEvent("STREAMER_ONLINE", 1000, { message: "is Online!", streamer: null });
  expect(history.lastLiveness("someone")).toBeNull();
});

test("openStreamerSessionStart reports the open stream's start", () => {
  history.openStreamerSession("forsen", "S1", 5000, 100);
  expect(history.openStreamerSessionStart("forsen")).toBe(5000);
});

test("openStreamerSessionStart is null once the session is closed", () => {
  history.openStreamerSession("forsen", "S1", 5000, 100);
  history.closeStreamerSessionsExcept("forsen", null, 9000);
  expect(history.openStreamerSessionStart("forsen")).toBeNull();
});

test("eventsFor returns only that streamer's events, newest first", () => {
  history.recordEvent("GAIN_FOR_CLAIM", 1000, { message: "+50 → x", streamer: "alpha" });
  history.recordEvent("GAIN_FOR_WATCH", 2000, { message: "+10 → y", streamer: "beta" });
  history.recordEvent("GAIN_FOR_CLAIM", 3000, { message: "+20 → z", streamer: "alpha" });
  expect(history.eventsFor("alpha", 10)).toEqual([
    { ts: 3000, type: "GAIN_FOR_CLAIM", message: "+20 → z", earned: null },
    { ts: 1000, type: "GAIN_FOR_CLAIM", message: "+50 → x", earned: null },
  ]);
});

test("eventsFor excludes unattributed events", () => {
  history.recordEvent("STARTUP", 1000, { message: "booted", streamer: null });
  expect(history.eventsFor("alpha", 10)).toEqual([]);
});

test("eventsFor honours the limit", () => {
  history.recordEvent("A", 1000, { message: null, streamer: "alpha" });
  history.recordEvent("B", 2000, { message: null, streamer: "alpha" });
  expect(history.eventsFor("alpha", 1)).toEqual([
    { ts: 2000, type: "B", message: null, earned: null },
  ]);
});

test("sessionsFor returns sessions newest first with their anchors", () => {
  history.openStreamerSession("alpha", "s1", 1000, 100);
  history.openStreamerSession("alpha", "s2", 5000, 300);
  expect(history.sessionsFor("alpha", 0)).toEqual([
    { streamId: "s2", start: 5000, end: null, anchorPoints: 300 },
    { streamId: "s1", start: 1000, end: null, anchorPoints: 100 },
  ]);
});

test("sessionsFor keeps a null anchor null rather than zero", () => {
  history.openStreamerSession("alpha", "s1", 1000, null);
  expect(history.sessionsFor("alpha", 0)[0].anchorPoints).toBeNull();
});

test("sessionsFor excludes sessions that ended before the window", () => {
  history.recordPoints("alpha", 100, 2000);
  history.openStreamerSession("alpha", "old", 1000, 10);
  history.closeStreamerSessionsExcept("alpha", null, 2000);
  expect(history.sessionsFor("alpha", 5000)).toEqual([]);
});

test("sessionsFor ignores other streamers", () => {
  history.openStreamerSession("beta", "s1", 1000, 100);
  expect(history.sessionsFor("alpha", 0)).toEqual([]);
});

test("samplesBetween spans every streamer, half-open, grouped and in order", () => {
  history.recordPoints("beta", 5, 1500);
  history.recordPoints("alpha", 1, 1000);
  history.recordPoints("alpha", 2, 2000);
  history.recordPoints("alpha", 3, 3000);
  expect(history.samplesBetween(1000, 3000)).toEqual([
    { streamer: "alpha", ts: 1000, balance: 1, unwatchedSince: null },
    { streamer: "alpha", ts: 2000, balance: 2, unwatchedSince: null },
    { streamer: "beta", ts: 1500, balance: 5, unwatchedSince: null },
  ]);
});

test("balanceBefore is strictly before", () => {
  history.recordPoints("alpha", 1, 1000);
  history.recordPoints("alpha", 2, 2000);
  expect(history.balanceBefore("alpha", 2000)).toBe(1);
  expect(history.balanceBefore("alpha", 1000)).toBeNull();
});

test("earliestSampleTs is the oldest snapshot of anyone", () => {
  expect(history.earliestSampleTs()).toBeNull();
  history.recordPoints("beta", 1, 3000);
  history.recordPoints("alpha", 1, 2000);
  expect(history.earliestSampleTs()).toBe(2000);
});

test("allStreamerSpans lists every channel's sessions overlapping the window", () => {
  history.openStreamerSession("alpha", "a1", 1000, null);
  history.recordPoints("alpha", 1, 2000);
  history.closeStreamerSessionsExcept("alpha", null, 2000);
  history.openStreamerSession("beta", "b1", 5000, null);
  expect(history.allStreamerSpans(1500)).toEqual([
    { streamer: "alpha", start: 1000, end: 2000 },
    { streamer: "beta", start: 5000, end: null },
  ]);
  expect(history.allStreamerSpans(3000)).toEqual([
    { streamer: "beta", start: 5000, end: null },
  ]);
});

test("opening a session says whether it was a new stream", () => {
  expect(history.openStreamerSession("alpha", "S1", 1000, 500)).toBe(true);
  expect(history.openStreamerSession("alpha", "S1", 1000, 900)).toBe(false);
  expect(history.openStreamerSession("alpha", "S2", 5000, 900)).toBe(true);
});

test("countEvents counts each asked-for type in a half-open window", () => {
  history.recordEvent("BONUS_CLAIM", 1000);
  history.recordEvent("BONUS_CLAIM", 1500);
  history.recordEvent("BONUS_CLAIM", 2000);
  history.recordEvent("JOIN_RAID", 1200);
  history.recordEvent("GAIN_FOR_WATCH", 1300);
  expect(history.countEvents(["BONUS_CLAIM", "JOIN_RAID", "DROP_CLAIM"], 1000, 2000))
    .toEqual({ BONUS_CLAIM: 2, JOIN_RAID: 1, DROP_CLAIM: 0 });
});

const claim = (id: string, earnedAt: number) => ({ id, name: `Reward ${id}`, campaignId: "c1", earnedAt });

test("recording claims returns only the ones not seen before", () => {
  expect(history.recordClaims([claim("a", 1), claim("b", 2)]).map((c) => c.id)).toEqual(["a", "b"]);
  expect(history.recordClaims([claim("a", 1), claim("c", 3)]).map((c) => c.id)).toEqual(["c"]);
});

test("claims are counted by when they were earned", () => {
  history.recordClaims([claim("a", 1000), claim("b", 1500), claim("c", 2000)]);
  expect(history.countClaims(1000, 2000)).toBe(2);
});

test("hasClaims says whether anything has been recorded yet", () => {
  expect(history.hasClaims()).toBe(false);
  history.recordClaims([claim("a", 1)]);
  expect(history.hasClaims()).toBe(true);
});

describe("changes made while nothing was watching", () => {
  const GAP = OBSERVATION_GAP_MS;
  // Watched until 1000 with a balance of 100; the app is down for ten
  // gaps' worth; it comes back to 900.
  const BACK = 1000 + 10 * GAP;
  const outage = () => {
    history.observe(0);
    history.recordPoints("alpha", 100, 500);
    history.observe(1000);
    history.recordPoints("alpha", 900, BACK);
    history.observe(BACK);
  };

  test("a change across an outage is undated in a window starting after it began", () => {
    outage();
    expect(history.undatedChange("alpha", BACK - 60_000, BACK)).toBe(800);
  });

  test("a window holding the whole outage dates the change to it", () => {
    outage();
    expect(history.undatedChange("alpha", 0, BACK)).toBe(0);
  });

  test("a change between ordinary polls is dated", () => {
    history.observe(0);
    history.recordPoints("alpha", 100, 0);
    history.observe(60_000);
    history.recordPoints("alpha", 110, 120_000);
    expect(history.undatedChange("alpha", 90_000, 120_000)).toBe(0);
  });

  test("an outage ends where the old balance was last watched, not at its snapshot", () => {
    // Down, then watched from 5 GAP to 6 GAP with the balance unmoved,
    // then down again: the change happened in the second outage only.
    history.observe(0);
    history.recordPoints("alpha", 100, 0);
    history.observe(5 * GAP);
    history.observe(6 * GAP);
    history.recordPoints("alpha", 900, BACK);
    expect(history.undatedChange("alpha", 6 * GAP - 1, BACK)).toBe(0);
    expect(history.undatedChange("alpha", 6 * GAP + 1, BACK)).toBe(800);
  });

  test("a change just after the outage's own snapshot is dated", () => {
    // The miner's first event after a restart wrote the post-outage
    // balance before any poll ran; the poll seconds later saw it move
    // again, and that move was watched.
    outage();
    history.recordPoints("alpha", 950, BACK + 30_000);
    expect(history.undatedChange("alpha", BACK + 1, BACK + 30_000)).toBe(0);
  });

  test("a change after the miner's boot event, before any poll, is dated", () => {
    history.observe(0);
    history.recordPoints("alpha", 100, 500);
    history.recordPoints("alpha", 900, BACK);
    history.recordPoints("alpha", 950, BACK + 30_000);
    expect(history.undatedChange("alpha", BACK + 1, BACK + 30_000)).toBe(0);
  });

  test("with no record of watching at all, nothing is undated", () => {
    history.recordPoints("alpha", 100, 0);
    history.recordPoints("alpha", 900, BACK);
    expect(history.undatedChange("alpha", BACK - 1, BACK)).toBe(0);
  });

  test("a fall across an outage is undated too", () => {
    history.observe(0);
    history.recordPoints("alpha", 900, 500);
    history.observe(1000);
    history.recordPoints("alpha", 100, BACK);
    expect(history.undatedChange("alpha", BACK - 1, BACK)).toBe(-800);
  });

  test("the series carries the outage on the snapshot after it", () => {
    outage();
    expect(history.pointsSeries("alpha", 0, BACK)).toEqual([
      { ts: 500, balance: 100 },
      { ts: BACK, balance: 900, unwatchedSince: 1000, unwatchedChange: 800 },
    ]);
  });

  test("day samples carry when their outage began", () => {
    outage();
    expect(history.samplesBetween(0, BACK + 1)).toEqual([
      { streamer: "alpha", ts: 500, balance: 100, unwatchedSince: null },
      { streamer: "alpha", ts: BACK, balance: 900, unwatchedSince: 1000 },
    ]);
  });
});
