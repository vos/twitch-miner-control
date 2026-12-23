import type { Db } from "./schema.js";
import type { Span } from "../state/spans.js";

export interface PointSample {
  ts: number;
  balance: number;
  /** Present when the change to this balance happened while nothing was
   *  watching: somewhere after this instant. See recordPoints. */
  unwatchedSince?: number;
  /** That change: this balance less the one before it. */
  unwatchedChange?: number;
}
export interface EventSample {
  ts: number;
  type: string;
  message: string | null;
  /** Points earned, for a point-gain event; null on every other kind. */
  earned: number | null;
}

/** What the miner's event said besides its type; see recordEvent. */
export interface EventFacts {
  message?: string | null;
  streamer?: string | null;
  earned?: number | null;
}

/** A drop reward Twitch confirms was claimed. */
export interface DropClaim {
  /** Twitch's id for this reward. */
  id: string;
  name: string;
  campaignId: string;
  /** Epoch ms. */
  earnedAt: number;
}

/**
 * The longest silence that still counts as one continuous stretch of
 * watching.
 *
 * Polls run every 60s, or every IDLE_POLL_MS (5 min) while nobody has the
 * dashboard open, and a pass over a large roster takes a while on top of
 * that. Anything longer means the process was not running or not getting
 * answers: stopped, killed, or suspended with its host. A suspend is the
 * case only this catches -- the process resumes with no exit and no boot,
 * so nothing else would ever close the span it was holding open.
 */
export const OBSERVATION_GAP_MS = 15 * 60_000;

/** A snapshot as a day's rollup reads it; see recordPoints. */
export interface DaySample {
  streamer: string;
  ts: number;
  balance: number;
  unwatchedSince: number | null;
}

export interface SessionRow {
  streamId: string;
  start: number;
  end: number | null;
  anchorPoints: number | null;
}

export class History {
  constructor(private readonly db: Db) {}

  /**
   * Writes only on change. Returns whether a row was inserted.
   *
   * Every poll between the previous snapshot and this one saw the old
   * balance -- writes are change-only -- so the change happened after
   * the last watched moment before `ts` -- the latest poll, or the
   * previous snapshot itself. Within OBSERVATION_GAP_MS of that, the
   * change is dated as well as anything is. Longer means the app was down: the balance moved somewhere in the
   * outage, typically mined by another instance, and the row records
   * where the outage began so no figure dates the change to `ts`.
   *
   * Must run before observe() records the poll it belongs to, or the last
   * watched moment is this poll itself. No record of watching at all
   * leaves the change dated: that is absence of evidence, not an outage.
   */
  recordPoints(username: string, balance: number, ts = Date.now()): boolean {
    const prev = this.db
      .prepare("SELECT ts, balance FROM point_snapshots WHERE streamer = ? ORDER BY ts DESC, id DESC LIMIT 1")
      .get(username) as PointSample | undefined;
    if (prev?.balance === balance) return false;
    const watched = (this.db
      .prepare("SELECT MAX(end_ts) AS ts FROM poll_sessions WHERE end_ts <= ?")
      .get(ts) as { ts: number | null }).ts;
    // The previous snapshot is a sighting of the old balance too: after a
    // restart the miner's first event can write one before any poll runs.
    const since = prev === undefined || watched === null ? null : Math.max(prev.ts, watched);
    const undated = since !== null && ts - since > OBSERVATION_GAP_MS;
    this.db
      .prepare(
        `INSERT INTO point_snapshots (streamer, ts, balance, unwatched_since, unwatched_change)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        username, ts, balance,
        undated ? since : null,
        undated ? balance - prev!.balance : null,
      );
    return true;
  }

  /**
   * The part of a streamer's balance change over `(fromTs, toTs]` that
   * cannot be placed in it: changes made during an outage that began
   * before `fromTs`. A gain measured over the window subtracts this, so
   * points earned while the app was down are not reported as earned in
   * the hour it came back.
   */
  undatedChange(username: string, fromTs: number, toTs: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(unwatched_change), 0) AS change FROM point_snapshots
          WHERE streamer = ? AND ts > ? AND ts <= ? AND unwatched_since < ?`,
      )
      .get(username, fromTs, toTs, fromTs) as { change: number };
    return row.change;
  }

  latest(username: string): number | null {
    const row = this.db
      .prepare(
        "SELECT balance FROM point_snapshots WHERE streamer = ? ORDER BY ts DESC, id DESC LIMIT 1",
      )
      .get(username) as { balance: number } | undefined;
    return row ? row.balance : null;
  }

  /**
   * The balance in force at `ts`: the most recent snapshot at or before it.
   *
   * Not the *nearest* snapshot -- writes are change-only, so a balance
   * written at 1000 is still the truth at 4999 even when the next write
   * lands at 5000. Anchoring a gain to the nearer row would report a
   * delta that spans a change the window does not contain.
   */
  balanceAt(username: string, ts: number): number | null {
    const row = this.db
      .prepare(
        "SELECT balance FROM point_snapshots WHERE streamer = ? AND ts <= ? ORDER BY ts DESC, id DESC LIMIT 1",
      )
      .get(username, ts) as { balance: number } | undefined;
    return row ? row.balance : null;
  }

  /**
   * The oldest snapshot on record, used as a fallback window start when a
   * streamer has been tracked for less than the requested window.
   */
  earliestSample(username: string): PointSample | null {
    const row = this.db
      .prepare(
        "SELECT ts, balance FROM point_snapshots WHERE streamer = ? ORDER BY ts ASC, id ASC LIMIT 1",
      )
      .get(username) as PointSample | undefined;
    return row ?? null;
  }

  seriesSince(username: string, fromTs: number): PointSample[] {
    return this.db
      .prepare(
        "SELECT ts, balance FROM point_snapshots WHERE streamer = ? AND ts >= ? ORDER BY ts ASC",
      )
      .all(username, fromTs) as PointSample[];
  }

  /** The outage fields ride only on the rows that have them: on every
   *  other row they would be two nulls per sample, for nothing. */
  pointsSeries(username: string, fromTs: number, toTs: number): PointSample[] {
    const rows = this.db
      .prepare(
        `SELECT ts, balance, unwatched_since AS since, unwatched_change AS change
           FROM point_snapshots WHERE streamer = ? AND ts BETWEEN ? AND ? ORDER BY ts ASC`,
      )
      .all(username, fromTs, toTs) as
        { ts: number; balance: number; since: number | null; change: number | null }[];
    return rows.map((r) => (r.since === null || r.change === null
      ? { ts: r.ts, balance: r.balance }
      : { ts: r.ts, balance: r.balance, unwatchedSince: r.since, unwatchedChange: r.change }));
  }

  /**
   * One miner event, with the facts its typed Event carried.
   *
   * `streamer` and `earned` are fields the miner set, not values read out
   * of the message. The message is display text and nothing else: balances
   * inside it are millified ("12.3k") and must never be parsed back into
   * numbers. Point history is recorded by recordPoints() from the state
   * pipeline.
   */
  recordEvent(type: string, ts = Date.now(), facts: EventFacts = {}): void {
    this.db
      .prepare(
        "INSERT INTO events (ts, type, message, streamer, earned) VALUES (?, ?, ?, ?, ?)",
      )
      .run(ts, type, facts.message ?? null, facts.streamer ?? null, facts.earned ?? null);
  }

  /**
   * The newest attributed event for a streamer, for the card's activity
   * line. Unattributed rows (streamer NULL) are invisible here by
   * design -- they are still in the feed, which shows every event.
   */
  lastActivity(streamer: string): EventSample | null {
    const row = this.db
      .prepare(
        "SELECT ts, type, message, earned FROM events WHERE streamer = ? " +
          "ORDER BY ts DESC, id DESC LIMIT 1",
      )
      .get(streamer) as EventSample | undefined;
    return row ?? null;
  }

  /**
   * Every attributed event for one streamer, newest first.
   *
   * lastActivity is this query with LIMIT 1. Unattributed rows
   * (streamer NULL) stay invisible here for the same reason they do
   * there: they belong to the roster-wide feed, not to a channel.
   */
  eventsFor(streamer: string, limit: number): EventSample[] {
    return this.db
      .prepare(
        "SELECT ts, type, message, earned FROM events WHERE streamer = ? " +
          "ORDER BY ts DESC, id DESC LIMIT ?",
      )
      .all(streamer, limit) as EventSample[];
  }

  /**
   * A streamer's stream sessions, newest first, with the anchor balance
   * each one started from.
   *
   * `anchorPoints` stays null rather than defaulting: a session opened
   * before any balance was known cannot report what it earned, and zero
   * would be a confident claim that it earned nothing.
   */
  sessionsFor(streamer: string, fromTs: number): SessionRow[] {
    return this.db
      .prepare(
        `SELECT stream_id AS streamId, start_ts AS start, end_ts AS end,
                anchor_points AS anchorPoints
           FROM streamer_sessions
          WHERE streamer = ? AND (end_ts IS NULL OR end_ts >= ?)
          ORDER BY start_ts DESC`,
      )
      .all(streamer, fromTs) as SessionRow[];
  }

  /**
   * When this streamer last earned points *for watching*, or null.
   *
   * Evidence that a channel is being mined for when the miner has not
   * announced its watch slots to this process (see StateService's
   * `watching`): Twitch sends a `WATCH` gain only for a channel we are
   * actually watching. Distinct from lastActivity, which is any event --
   * a claim or a raid says nothing about whether the miner is watching
   * *now*.
   */
  lastWatchGain(streamer: string): number | null {
    const row = this.db
      .prepare(
        "SELECT ts FROM events WHERE streamer = ? AND type = 'GAIN_FOR_WATCH' " +
          "ORDER BY ts DESC, id DESC LIMIT 1",
      )
      .get(streamer) as { ts: number } | undefined;
    return row?.ts ?? null;
  }

  /**
   * The miner's own most recent verdict on whether this channel is live.
   *
   * Upstream logs every channel's state on startup -- "is Online!" /
   * "is Offline!" -- and the doorbell records those as
   * STREAMER_ONLINE / STREAMER_OFFLINE attributed to the streamer they
   * name. The whole roster is reported within about a second of the
   * miner starting, which is well ahead of the state pass: state.py
   * issues one GQL call per streamer, sequentially.
   *
   * Returns the verdict *and* when it was made, because age is what
   * decides whether it can be trusted. A verdict has no expiry of its
   * own -- a channel offline for a week is still offline -- but the
   * miner only keeps it current while it is running, so a row left by a
   * miner that has since stopped can be arbitrarily old. The caller
   * bounds it; see LIVENESS_TRUST_MS in state/service.ts.
   */
  lastLiveness(streamer: string): { online: boolean; ts: number } | null {
    const row = this.db
      .prepare(
        "SELECT ts, type FROM events WHERE streamer = ? " +
          "AND type IN ('STREAMER_ONLINE', 'STREAMER_OFFLINE') " +
          "ORDER BY ts DESC, id DESC LIMIT 1",
      )
      .get(streamer) as { ts: number; type: string } | undefined;
    if (row === undefined) return null;
    return { online: row.type === "STREAMER_ONLINE", ts: row.ts };
  }

  /**
   * When the streamer's currently-open stream started, or null if none.
   *
   * The card counts its uptime from this. Read only alongside a fresh
   * liveness verdict: an open row on its own survives the backend
   * stopping, so it says "we never saw this stream end", not "this
   * stream is running".
   */
  openStreamerSessionStart(streamer: string): number | null {
    const row = this.db
      .prepare(
        "SELECT start_ts FROM streamer_sessions WHERE streamer = ? AND end_ts IS NULL " +
          "ORDER BY start_ts DESC LIMIT 1",
      )
      .get(streamer) as { start_ts: number } | undefined;
    return row?.start_ts ?? null;
  }

  /**
   * Records the first sighting of a stream. Idempotent per stream.
   *
   * `ON CONFLICT DO NOTHING` is what makes this restart-proof. It is
   * called on every tick a streamer is live, not on an observed
   * transition, so the second and thousandth sighting of the same stream
   * must leave the row -- and crucially its anchor balance -- untouched.
   *
   * Returns whether this sighting inserted the row: true exactly once per
   * stream, which is what makes it a restart-proof "went live" signal.
   */
  openStreamerSession(
    streamer: string,
    streamId: string,
    startTs: number,
    anchorPoints: number | null,
  ): boolean {
    return this.db
      .prepare(
        `INSERT INTO streamer_sessions (streamer, stream_id, start_ts, anchor_points)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (streamer, stream_id) DO NOTHING`,
      )
      .run(streamer, streamId, startTs, anchorPoints).changes === 1;
  }

  /**
   * Closes every open session for a streamer except the one still live.
   *
   * `lastSeen` is the poll before this one that saw the streamer. If that
   * poll was recent, the stream ended between it and `endTs`, and `endTs`
   * is the closer of the two to a doorbell-rung refresh. If it was long
   * ago, the backend was not watching in between: the stream ended at
   * some unknown point of the outage, and the last sighting is the last
   * moment it was demonstrably live. Closing at `endTs` there bills the
   * whole outage as online time.
   *
   * Not the last point snapshot: snapshots are written only on change,
   * so the boot poll's own write -- whatever the balance did while we
   * were away -- moves it to now. A null `lastSeen` (no sighting store)
   * closes at `endTs`. The MAX(start_ts, ...) floor keeps a stream
   * last seen before it opened from closing as a negative span.
   */
  closeStreamerSessionsExcept(
    streamer: string,
    liveStreamId: string | null,
    endTs: number,
    lastSeen: number | null = null,
  ): void {
    const end = lastSeen === null || endTs - lastSeen <= OBSERVATION_GAP_MS
      ? endTs
      : lastSeen;
    this.db
      .prepare(
        `UPDATE streamer_sessions
            SET end_ts = MAX(start_ts, ?)
          WHERE streamer = ? AND end_ts IS NULL
            AND (? IS NULL OR stream_id != ?)`,
      )
      .run(end, streamer, liveStreamId, liveStreamId);
  }

  /** A streamer's online spans, oldest first, limited to those
   *  overlapping `fromTs` onward. */
  streamerSpans(streamer: string, fromTs = 0): Span[] {
    return this.db
      .prepare(
        `SELECT start_ts AS start, end_ts AS end FROM streamer_sessions
          WHERE streamer = ? AND (end_ts IS NULL OR end_ts >= ?)
          ORDER BY start_ts ASC`,
      )
      .all(streamer, fromTs) as Span[];
  }

  /** The balance when we first saw this stream; the gainedStream anchor. */
  streamAnchor(streamer: string, streamId: string): number | null {
    const row = this.db
      .prepare(
        "SELECT anchor_points FROM streamer_sessions WHERE streamer = ? AND stream_id = ?",
      )
      .get(streamer, streamId) as { anchor_points: number | null } | undefined;
    return row?.anchor_points ?? null;
  }

  /** When this streamer was last live; null while live, or if never seen. */
  lastLive(streamer: string): number | null {
    const open = this.db
      .prepare(
        "SELECT 1 FROM streamer_sessions WHERE streamer = ? AND end_ts IS NULL LIMIT 1",
      )
      .get(streamer);
    if (open) return null;
    const row = this.db
      .prepare("SELECT MAX(end_ts) AS ts FROM streamer_sessions WHERE streamer = ?")
      .get(streamer) as { ts: number | null };
    return row.ts;
  }

  openMinerSession(startTs: number): void {
    this.db
      .prepare("INSERT INTO miner_sessions (start_ts, heartbeat) VALUES (?, ?)")
      .run(startTs, startTs);
  }

  /**
   * Marks the open miner session alive; the recovery point after a kill.
   *
   * A heartbeat more than OBSERVATION_GAP_MS old means this process was
   * suspended rather than running: the session is closed at that
   * heartbeat and a new one opened now, so the suspend is not counted as
   * mining.
   */
  beatMinerSession(ts: number): void {
    const open = this.db
      .prepare("SELECT id, heartbeat FROM miner_sessions WHERE end_ts IS NULL ORDER BY id DESC LIMIT 1")
      .get() as { id: number; heartbeat: number } | undefined;
    if (open === undefined) return;
    if (ts - open.heartbeat <= OBSERVATION_GAP_MS) {
      this.db.prepare("UPDATE miner_sessions SET heartbeat = ? WHERE id = ?").run(ts, open.id);
      return;
    }
    this.db.transaction(() => {
      this.db.prepare("UPDATE miner_sessions SET end_ts = heartbeat WHERE end_ts IS NULL").run();
      this.openMinerSession(ts);
    })();
  }

  closeMinerSession(endTs: number): void {
    this.db
      .prepare("UPDATE miner_sessions SET end_ts = ? WHERE end_ts IS NULL")
      .run(endTs);
  }

  minerSpans(fromTs = 0): Span[] {
    return this.db
      .prepare(
        `SELECT start_ts AS start, end_ts AS end FROM miner_sessions
          WHERE end_ts IS NULL OR end_ts >= ?
          ORDER BY start_ts ASC`,
      )
      .all(fromTs) as Span[];
  }

  /**
   * Records a poll that got Twitch's answer: extends the current watched
   * span to `ts`, or starts a new one after a gap.
   *
   * The only record of when the backend was watching at all. Without it,
   * every stretch outside a stream session reads as "offline" -- including
   * days the app was not running, when nothing was looking.
   */
  observe(ts: number): void {
    const last = this.db
      .prepare("SELECT id, end_ts AS end FROM poll_sessions ORDER BY id DESC LIMIT 1")
      .get() as { id: number; end: number } | undefined;
    if (last !== undefined && last.end >= ts) return;
    if (last !== undefined && ts - last.end <= OBSERVATION_GAP_MS) {
      this.db.prepare("UPDATE poll_sessions SET end_ts = ? WHERE id = ?").run(ts, last.id);
      return;
    }
    this.db.prepare("INSERT INTO poll_sessions (start_ts, end_ts) VALUES (?, ?)").run(ts, ts);
  }

  /**
   * When the backend was watching, overlapping `fromTs` onward, oldest
   * first. A span whose last poll is within OBSERVATION_GAP_MS of `now`
   * is still being extended, so it runs to `now` rather than stopping a
   * poll short of it.
   */
  observedSpans(fromTs: number, now: number): Span[] {
    const rows = this.db
      .prepare(
        `SELECT start_ts AS start, end_ts AS end FROM poll_sessions
          WHERE end_ts >= ? ORDER BY start_ts ASC`,
      )
      .all(fromTs) as { start: number; end: number }[];
    return rows.map((r) => (r.end >= now - OBSERVATION_GAP_MS && r.end <= now
      ? { start: r.start, end: now }
      : r));
  }

  /**
   * Closes miner sessions left open by a killed process.
   *
   * Called once on boot, before anything reads a span. An open row claims
   * the miner is still running; after a SIGKILL that claim grows
   * unattended, so an 8-hour-old row would silently become 8 hours of
   * mining that never happened. The heartbeat is the last moment we know
   * it was actually up.
   *
   * Streamer sessions deliberately need no equivalent: they are keyed on
   * Twitch's stream id, so the first post-boot poll either matches the
   * row (still live, keep it open) or does not (closed by
   * closeStreamerSessionsExcept at the last sighting before the outage).
   */
  recoverOpenSessions(): void {
    this.db.exec("UPDATE miner_sessions SET end_ts = heartbeat WHERE end_ts IS NULL");
  }

  /**
   * Every streamer's snapshots in `[fromTs, toTs)`, grouped by streamer
   * and oldest first within each: the input to a day's rollup.
   */
  samplesBetween(fromTs: number, toTs: number): DaySample[] {
    return this.db
      .prepare(
        `SELECT streamer, ts, balance, unwatched_since AS unwatchedSince FROM point_snapshots
          WHERE ts >= ? AND ts < ? ORDER BY streamer, ts, id`,
      )
      .all(fromTs, toTs) as DaySample[];
  }

  /**
   * The balance in force just before `ts`: the latest snapshot strictly
   * earlier. Strict, unlike balanceAt, because a snapshot landing exactly
   * at midnight belongs to the day it opens, not to the one before.
   */
  balanceBefore(streamer: string, ts: number): number | null {
    const row = this.db
      .prepare(
        "SELECT balance FROM point_snapshots WHERE streamer = ? AND ts < ? ORDER BY ts DESC, id DESC LIMIT 1",
      )
      .get(streamer, ts) as { balance: number } | undefined;
    return row ? row.balance : null;
  }

  /** The oldest snapshot anyone still has, or null: where a rollup starts. */
  earliestSampleTs(): number | null {
    const row = this.db
      .prepare("SELECT MIN(ts) AS ts FROM point_snapshots")
      .get() as { ts: number | null };
    return row.ts;
  }

  /** Every channel's online spans overlapping `fromTs` onward, oldest first. */
  allStreamerSpans(fromTs: number): { streamer: string; start: number; end: number | null }[] {
    return this.db
      .prepare(
        `SELECT streamer, start_ts AS start, end_ts AS end FROM streamer_sessions
          WHERE end_ts IS NULL OR end_ts >= ?
          ORDER BY start_ts ASC`,
      )
      .all(fromTs) as { streamer: string; start: number; end: number | null }[];
  }

  /** Stores claims, returning the ones not already held. */
  recordClaims(claims: readonly DropClaim[]): DropClaim[] {
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO drop_claims (id, name, campaign_id, earned_at) VALUES (?, ?, ?, ?)",
    );
    return this.db.transaction(() => claims.filter(
      (c) => insert.run(c.id, c.name, c.campaignId, c.earnedAt).changes > 0,
    ))();
  }

  hasClaims(): boolean {
    return this.db.prepare("SELECT 1 FROM drop_claims LIMIT 1").get() !== undefined;
  }

  /** Every claim on record, in no particular order. */
  allClaims(): DropClaim[] {
    return this.db
      .prepare("SELECT id, name, campaign_id AS campaignId, earned_at AS earnedAt FROM drop_claims")
      .all() as DropClaim[];
  }

  /** How many claims were earned in `[fromTs, toTs)`. */
  countClaims(fromTs: number, toTs: number): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM drop_claims WHERE earned_at >= ? AND earned_at < ?")
      .get(fromTs, toTs) as { n: number };
    return row.n;
  }

  /**
   * How many events of each asked-for type landed in `[fromTs, toTs)`.
   * Every asked-for type is in the result, at zero when none landed.
   */
  countEvents(types: readonly string[], fromTs: number, toTs: number): Record<string, number> {
    const out: Record<string, number> = Object.fromEntries(types.map((t) => [t, 0]));
    if (types.length === 0) return out;
    const holes = types.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT type, COUNT(*) AS n FROM events
          WHERE ts >= ? AND ts < ? AND type IN (${holes}) GROUP BY type`,
      )
      .all(fromTs, toTs, ...types) as { type: string; n: number }[];
    for (const row of rows) out[row.type] = row.n;
    return out;
  }

  /**
   * Deletes point snapshots older than `olderThan`. Returns rows removed.
   *
   * Only this table is pruned: it is the one that grows per tick. The
   * session tables are tiny and back the all-time mining figure, so
   * dropping rows from them would corrupt it.
   */
  prunePoints(olderThan: number): number {
    return this.db
      .prepare("DELETE FROM point_snapshots WHERE ts < ?")
      .run(olderThan).changes;
  }

  recentEvents(limit: number): EventSample[] {
    return this.db
      .prepare("SELECT ts, type, message, earned FROM events ORDER BY ts DESC, id DESC LIMIT ?")
      .all(limit) as EventSample[];
  }
}
