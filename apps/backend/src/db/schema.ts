import Database from "better-sqlite3";
import { OBSERVATION_GAP_MS } from "./history.js";
import { dayKey, dayStart } from "../insights/days.js";

export type Db = Database.Database;

export function openDb(path: string): Db {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS point_snapshots (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      streamer TEXT    NOT NULL,
      ts       INTEGER NOT NULL,
      balance  INTEGER NOT NULL,
      -- Set when the change from the previous snapshot happened while
      -- nothing was watching: the last watched moment before it, and by
      -- how much. The change is somewhere in (unwatched_since, ts], so a
      -- window or day only counts it if that whole stretch is inside.
      unwatched_since  INTEGER,
      unwatched_change INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_snapshots_streamer_ts
      ON point_snapshots (streamer, ts);

    CREATE TABLE IF NOT EXISTS events (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      ts      INTEGER NOT NULL,
      type    TEXT    NOT NULL,
      -- The miner's own wording, or NULL when it sent none. Display
      -- text only: balances inside it are millified and lossy (see
      -- python/helpers/doorbell.py).
      message TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_events_ts ON events (ts);

    -- Drop rewards Twitch confirms were claimed. The DROP_CLAIM event is sent
    -- before the attempt and repeats for a drop Twitch refuses, so it says
    -- nothing about whether one was collected.
    CREATE TABLE IF NOT EXISTS drop_claims (
      id          TEXT PRIMARY KEY,
      name        TEXT    NOT NULL,
      campaign_id TEXT    NOT NULL,
      earned_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_drop_claims_earned_at ON drop_claims (earned_at);

    CREATE TABLE IF NOT EXISTS streamer_sessions (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      streamer  TEXT    NOT NULL,
      -- Twitch's stream id: the row's identity. One row per real stream,
      -- however many times we restart while it is running. Unique per
      -- channel rather than globally, hence the composite constraint.
      stream_id TEXT    NOT NULL,
      -- Twitch's own createdAt, not when our poller first looked, so a
      -- stream we joined late is still recorded with its true start.
      start_ts  INTEGER NOT NULL,
      end_ts    INTEGER,
      -- Balance at our first sighting of this stream: the gainedStream
      -- anchor, persisted so a restart cannot silently reset it to zero.
      anchor_points INTEGER,
      UNIQUE (streamer, stream_id)
    );
    CREATE INDEX IF NOT EXISTS idx_streamer_sessions_lookup
      ON streamer_sessions (streamer, start_ts);

    CREATE TABLE IF NOT EXISTS miner_sessions (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      start_ts  INTEGER NOT NULL,
      end_ts    INTEGER,
      -- Refreshed every poll tick while RUNNING, so a hard kill leaves a
      -- last-known-good timestamp to close the row at on the next boot.
      heartbeat INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_miner_sessions_start ON miner_sessions (start_ts);

    CREATE TABLE IF NOT EXISTS streamers (
      login         TEXT PRIMARY KEY,
      -- When we first polled this channel, and the floor under every
      -- mining figure. streamer_sessions.start_ts is Twitch's createdAt,
      -- so a channel added to the roster mid-stream opens a session
      -- back-dated to a stream start we were never present for; without
      -- this column that whole stretch counted as mined.
      --
      -- NULL until the state pass has actually seen the channel: the
      -- avatar pass writes rows too, and a profile fetch is not evidence
      -- that we have ever watched anyone.
      first_seen_ts INTEGER,
      -- The most recent poll that saw this channel, so "never polled"
      -- stays distinguishable from "polled, currently offline".
      last_seen_ts  INTEGER,
      -- Twitch's own capitalisation ("AlphaTV" for the login "alphatv").
      -- Persisted because state.py reports it as NULL whenever a
      -- channel's community block is missing, and the card then falls
      -- back to the raw lowercase login; holding the last known name
      -- keeps a failed poll from visibly renaming the streamer.
      display_name  TEXT,
      -- NULL means "asked Twitch, no avatar". A missing row means
      -- "never asked" -- collapsing the two would re-fetch an
      -- avatarless channel on every single poll, forever.
      avatar_url    TEXT,
      -- NULL until an avatar has been fetched; the row may exist first.
      fetched_at    INTEGER
    );

    -- Points earned per streamer per local day ('YYYY-MM-DD'), written once
    -- a day is over and never pruned: the Insights calendar and recap read
    -- it long after point_snapshots has dropped the rows it came from. A
    -- day with no row at all is a day with no data, not a day with zero.
    CREATE TABLE IF NOT EXISTS daily_points (
      day      TEXT    NOT NULL,
      streamer TEXT    NOT NULL,
      earned   INTEGER NOT NULL,
      PRIMARY KEY (day, streamer)
    );

    -- One row per place notifications can go. Web Push devices get a
    -- random id. Credentials never live here: prefs are not secrets.
    CREATE TABLE IF NOT EXISTS notify_destinations (
      id            TEXT PRIMARY KEY,
      channel       TEXT    NOT NULL,
      label         TEXT    NOT NULL,
      -- Web Push only: the upsert key, and how a browser finds its own row.
      endpoint      TEXT    UNIQUE,
      subscription  TEXT,
      prefs         TEXT    NOT NULL,
      -- 0 = paused: nothing is sent.
      enabled       INTEGER NOT NULL,
      created_ts    INTEGER NOT NULL,
      last_ok_ts    INTEGER,
      last_error    TEXT,
      last_error_ts INTEGER
    );

    -- The in-app inbox. Only kinds whose catalogue entry says inbox.
    CREATE TABLE IF NOT EXISTS notifications (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      ts       INTEGER NOT NULL,
      kind     TEXT    NOT NULL,
      title    TEXT    NOT NULL,
      body     TEXT    NOT NULL,
      streamer TEXT,
      link     TEXT    NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_ts ON notifications (ts);

    -- "Already told them" keys that must survive a restart, such as
    -- 'app.update:1.4.0' or 'campaign.completed:<id>'.
    CREATE TABLE IF NOT EXISTS notify_seen (
      key TEXT PRIMARY KEY,
      ts  INTEGER NOT NULL
    );

    -- Campaigns this account made progress on, as each last looked; see
    -- db/campaignHistory.ts. Kept after the campaign leaves the catalogue.
    CREATE TABLE IF NOT EXISTS campaign_history (
      campaign_id   TEXT PRIMARY KEY,
      first_seen_ts INTEGER NOT NULL,
      -- When the snapshot last changed: the last progress we saw.
      updated_ts    INTEGER NOT NULL,
      ends_at       INTEGER,
      -- The resolved campaign as JSON: game, drops, rewards and status.
      snapshot      TEXT    NOT NULL
    );
  `);
  addEventColumns(db);
  addPollSessions(db);
  addUnwatchedColumns(db);
  return db;
}

/**
 * A boot's first poll lands within this of the backend coming back: the
 * window in which a session closed by the old rule was closed by the boot
 * poll rather than by a poll that watched the stream end.
 */
const BOOT_POLL_SLACK_MS = 2 * 60_000;

/**
 * Creates poll_sessions -- when the backend was watching -- on a database
 * that predates it, and repairs what its absence got wrong.
 *
 * Backfilled from miner_sessions, the closest record there is: the
 * backend starts the miner with itself, so their uptimes largely agree.
 * Where they do not, the backfill errs towards "not watched", which only
 * ever renders as unknown rather than as a claim.
 *
 * The repair: stream sessions used to be closed at the first poll after
 * a restart, so a stream that ended while the backend was down was
 * recorded as live for the whole outage. A session ending in a gap
 * between watched spans, or in the first two minutes after one, is moved
 * back to where watching stopped before it -- but only if it had started
 * by then. One that starts later was first seen after watching resumed,
 * so a later poll really did watch it end.
 */
function addPollSessions(db: Db): void {
  const exists = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'poll_sessions'")
    .get();
  if (exists) return;
  db.transaction(() => {
    db.exec(`
      -- When the state pass was getting answers from Twitch: one row per
      -- unbroken stretch, extended by every poll. Outside these, "not
      -- live" means "not watched", not "offline".
      CREATE TABLE poll_sessions (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        start_ts INTEGER NOT NULL,
        end_ts   INTEGER NOT NULL
      );
      CREATE INDEX idx_poll_sessions_end ON poll_sessions (end_ts);
    `);
    const miner = db
      .prepare(
        `SELECT start_ts AS start, COALESCE(end_ts, heartbeat) AS end
           FROM miner_sessions ORDER BY start_ts ASC`,
      )
      .all() as { start: number; end: number }[];
    const watched = mergeSpans(miner);
    const insert = db.prepare("INSERT INTO poll_sessions (start_ts, end_ts) VALUES (?, ?)");
    for (const span of watched) insert.run(span.start, span.end);

    const sessions = db
      .prepare("SELECT id, start_ts AS start, end_ts AS end FROM streamer_sessions WHERE end_ts IS NOT NULL")
      .all() as { id: number; start: number; end: number }[];
    const update = db.prepare("UPDATE streamer_sessions SET end_ts = ? WHERE id = ?");
    for (const session of sessions) {
      const end = lastWatchedBefore(watched, session.end);
      if (end < session.end && end > session.start) update.run(end, session.id);
    }
  })();
}

/** Spans joined across gaps no longer than OBSERVATION_GAP_MS: a miner
 *  bounced in seconds is not an outage. Input oldest first. */
function mergeSpans(spans: { start: number; end: number }[]): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (const span of spans) {
    const last = out[out.length - 1];
    if (last !== undefined && span.start - last.end <= OBSERVATION_GAP_MS) {
      last.end = Math.max(last.end, span.end);
    } else {
      out.push({ ...span });
    }
  }
  return out;
}

/**
 * Adds point_snapshots' unwatched columns to a database that predates
 * them, and marks what they would have marked.
 *
 * A snapshot whose time falls in a gap between watched spans, or in the
 * first moments of one -- the boot poll -- records a change made while
 * nothing was watching; History.recordPoints applies the same rule as
 * snapshots are written. Rolled-up days that counted such a change are
 * dropped so the next rollup writes them again without it. Their own
 * snapshots are certain to still be there: the outage's previous
 * snapshot is older and survived the prune.
 */
function addUnwatchedColumns(db: Db): void {
  const existing = new Set(
    (db.prepare("PRAGMA table_info(point_snapshots)").all() as { name: string }[])
      .map((column) => column.name),
  );
  if (existing.has("unwatched_since")) return;
  db.transaction(() => {
    db.exec(`
      ALTER TABLE point_snapshots ADD COLUMN unwatched_since INTEGER;
      ALTER TABLE point_snapshots ADD COLUMN unwatched_change INTEGER;
    `);
    const watched = mergeSpans(db
      .prepare("SELECT start_ts AS start, end_ts AS end FROM poll_sessions ORDER BY start_ts")
      .all() as { start: number; end: number }[]);
    const snapshots = db
      .prepare("SELECT id, streamer, ts, balance FROM point_snapshots ORDER BY streamer, ts, id")
      .all() as { id: number; streamer: string; ts: number; balance: number }[];
    const mark = db.prepare(
      "UPDATE point_snapshots SET unwatched_since = ?, unwatched_change = ? WHERE id = ?",
    );
    const dropDay = db.prepare("DELETE FROM daily_points WHERE day = ?");
    for (let i = 1; i < snapshots.length; i += 1) {
      const prev = snapshots[i - 1];
      const cur = snapshots[i];
      if (prev.streamer !== cur.streamer) continue;
      const last = lastWatchedBefore(watched, cur.ts);
      if (last === cur.ts || last === -Infinity) continue;
      const since = Math.max(prev.ts, last);
      if (cur.ts - since <= OBSERVATION_GAP_MS) continue;
      mark.run(since, cur.balance - prev.balance, cur.id);
      const day = dayKey(cur.ts);
      if (since < dayStart(day)) dropDay.run(day);
    }
  })();
}

/**
 * Where a session closed at `end` really stopped being watched: `end`
 * itself if it falls well inside a watched span, otherwise the end of the
 * span before, or `-Infinity` when there is none.
 */
function lastWatchedBefore(watched: { start: number; end: number }[], end: number): number {
  let before = -Infinity;
  for (const span of watched) {
    if (span.start - BOOT_POLL_SLACK_MS > end) break;
    if (end <= span.start + BOOT_POLL_SLACK_MS) return before;
    if (end <= span.end) return end;
    before = span.end;
  }
  return before;
}

/**
 * Adds columns to an `events` table created before they existed.
 *
 * `CREATE TABLE IF NOT EXISTS` is a no-op against an existing table, so a
 * database from an earlier run keeps its original shape and every insert
 * naming a newer column would fail. Guarded by a table_info scan because
 * SQLite has no `ADD COLUMN IF NOT EXISTS`.
 */
function addEventColumns(db: Db): void {
  const existing = new Set(
    (db.prepare("PRAGMA table_info(events)").all() as { name: string }[])
      .map((column) => column.name),
  );
  if (!existing.has("message")) db.exec("ALTER TABLE events ADD COLUMN message TEXT");
  // Which streamer an event is about, as the miner's event named it. NULL
  // for an event about no one channel: a drop claim, a shutdown.
  if (!existing.has("streamer")) db.exec("ALTER TABLE events ADD COLUMN streamer TEXT");
  // Points the event earned, exactly, for the point-gain events; NULL on
  // every other kind.
  if (!existing.has("earned")) db.exec("ALTER TABLE events ADD COLUMN earned INTEGER");
}
