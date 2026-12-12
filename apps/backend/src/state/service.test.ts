import { beforeEach, expect, test, vi } from "vitest";
import { History } from "../db/history.js";
import { Streamers } from "../db/streamers.js";
import { openDb } from "../db/schema.js";
import { StateService } from "./service.js";
import { GiftSubsCache, type GiftSub } from "./giftSubs.js";

let history: History;
let streamers: Streamers;
let clock: number;
beforeEach(() => {
  // One database behind both: the sighting floor and the spans it clips
  // are read together on every refresh.
  const db = openDb(":memory:");
  history = new History(db);
  streamers = new Streamers(db);
  clock = 10_000;
});

function make(responses: unknown[], roster = ["alpha"]) {
  const queue = [...responses];
  const request = vi.fn(async () => {
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  const service = new StateService({
    client: { request } as never,
    history,
    streamers,
    getStreamers: () => roster,
    staleAfterMs: 1000,
    debounceMs: 50,
    now: () => clock,
  });
  return { service, request };
}

const alpha = (points: number, isOnline = true, stream = "S1", startedAt = 1000) => ({
  streamers: [{
    username: "alpha", channelId: "42", displayName: "Alpha",
    points, isOnline, pointsEnabled: true,
    streamId: isOnline ? stream : null,
    streamStartedAt: isOnline ? startedAt : null,
  }],
});

/** A manually-controlled promise, used to hold a request open so a test
 * can deterministically arrange "another refresh arrives while the first
 * is still in flight" without relying on microtask-timing luck. */
/**
 * Flushes pending microtasks. StateService resolves its streamer roster
 * with `await` before issuing a request, so a round trip is in flight one
 * microtask after refresh() returns, not synchronously.
 */
function tick(): Promise<void> {
  return Promise.resolve();
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("refresh publishes streamer state with a timestamp", async () => {
  const { service } = make([alpha(100)]);
  await service.refresh();
  const snap = service.snapshot();
  expect(snap.streamers[0].points).toBe(100);
  expect(snap.lastUpdated).toBe(10_000);
  expect(snap.stale).toBe(false);
});

test("refresh writes a point snapshot to history", async () => {
  const { service } = make([alpha(100)]);
  await service.refresh();
  expect(history.latest("alpha")).toBe(100);
});

test("emits change only when something actually changed", async () => {
  const { service } = make([alpha(100), alpha(100), alpha(150)]);
  const changes: number[] = [];
  service.on("change", () => changes.push(1));
  await service.refresh();
  await service.refresh();
  await service.refresh();
  // Three frames, not two: the first refresh paints from the database
  // before its round trip (see deriveLocal), then the derived frame
  // follows. The middle refresh changes nothing and stays silent, which
  // is what this test is really about.
  expect(changes.length).toBe(3);
});

test("state goes stale once the refresh is older than staleAfterMs", async () => {
  const { service } = make([alpha(100)]);
  await service.refresh();
  expect(service.snapshot().stale).toBe(false);
  clock += 5000;
  expect(service.snapshot().stale).toBe(true);
});

test("a failed refresh keeps the last good numbers but marks them stale", async () => {
  const { service } = make([alpha(100), new Error("gql exploded")]);
  await service.refresh();
  clock += 1;
  await service.refresh();
  const snap = service.snapshot();
  expect(snap.streamers[0].points).toBe(100);
  expect(snap.stale).toBe(true);
  expect(snap.error).toContain("gql exploded");
});

test("a successful refresh clears a previous error", async () => {
  const { service } = make([new Error("boom"), alpha(100)]);
  await service.refresh();
  await service.refresh();
  expect(service.snapshot().error).toBe(null);
});

// I3: `code: "AUTH"` is state.py's verdict that it reloaded the cookie
// pickle and still could not authenticate -- the session is dead, not
// merely a flaky request. The HTTP layer needs its own event to turn this
// into a visible "sign in again" prompt, distinct from ordinary refresh
// failures (a GQL hiccup must not send the user back to the login screen).
test("a refresh failure carrying code AUTH emits auth-error", async () => {
  const authError = Object.assign(new Error("session dead"), { code: "AUTH" });
  const { service } = make([authError]);
  const seen: unknown[] = [];
  service.on("auth-error", (err) => seen.push(err));
  await service.refresh();
  expect(seen).toEqual([authError]);
});

// A dead session is not a failed request: the dashboard has a purpose-built
// "Twitch sign-in needed" notice for it, so repeating the helper's raw GQL
// traceback in the error alert is both unreadable and redundant. Reported by
// the user after logging out of Twitch, which is exactly this state on
// demand.
test("a dead session reports no error text, because the sign-in notice covers it", async () => {
  const authError = Object.assign(
    new Error("GQL Operation 'ChannelPointsContext' failed all 3 attempts, errors: [Traceback..."),
    { code: "AUTH" },
  );
  const { service } = make([authError]);
  await service.refresh();
  expect(service.snapshot().error).toBe(null);
});

test("a dead session clears the roster instead of leaving stale cards", async () => {
  // Points read against a session that no longer exists are unverifiable,
  // and a refresh cannot correct them -- so leaving the cards up shows
  // numbers nothing will ever update, beside a notice saying we are signed
  // out. The user saw exactly this: cards that survived a page reload.
  const { service } = make([
    alpha(100),
    Object.assign(new Error("401 Client Error: Unauthorized"), { code: "AUTH" }),
  ]);
  await service.refresh();
  expect(service.snapshot().streamers).toHaveLength(1);
  await service.refresh();
  expect(service.snapshot().streamers).toEqual([]);
});

test("a dead session still marks the snapshot stale", async () => {
  // Clearing the error must not make a signed-out dashboard look healthy.
  const authError = Object.assign(new Error("401"), { code: "AUTH" });
  const { service } = make([authError]);
  await service.refresh();
  expect(service.snapshot().stale).toBe(true);
});

test("an ordinary refresh failure keeps its error text and the last numbers", async () => {
  // The contrast case: a GQL hiccup is transient, the next refresh may well
  // succeed, and the numbers on screen are still the best known -- so this
  // path must keep reporting both.
  const { service } = make([alpha(100), new Error("gql exploded")]);
  await service.refresh();
  await service.refresh();
  expect(service.snapshot().error).toBe("gql exploded");
  expect(service.snapshot().streamers).toHaveLength(1);
});

test("an ordinary refresh failure does not emit auth-error", async () => {
  const { service } = make([new Error("gql exploded")]);
  const seen: unknown[] = [];
  service.on("auth-error", (err) => seen.push(err));
  await service.refresh();
  expect(seen).toEqual([]);
});

// I5: arming the interval alone left the first tick a full period away, so
// for 60s after every restart the dashboard rendered a confident "Total
// channel points: 0" built from no data at all, beside a badge nobody was
// looking at. start() must kick a refresh immediately so the snapshot is
// either real or explicitly "never updated" -- never a fabricated zero.
test("start() kicks an immediate refresh instead of waiting for the first interval tick", async () => {
  vi.useFakeTimers();
  const { service, request } = make([alpha(100)]);
  expect(service.snapshot().lastUpdated).toBeNull();

  service.start();
  // Zero time has elapsed: if start() only armed setInterval, nothing
  // would have been requested yet.
  await vi.advanceTimersByTimeAsync(0);

  expect(request).toHaveBeenCalledTimes(1);
  expect(service.snapshot().lastUpdated).not.toBeNull();

  service.stop();
  vi.useRealTimers();
});

test("ring coalesces a burst into a single refresh", async () => {
  vi.useFakeTimers();
  const { service, request } = make([alpha(100), alpha(100), alpha(100)]);
  for (let i = 0; i < 5; i++) service.ring("GAIN_FOR_RAID");
  await vi.advanceTimersByTimeAsync(200);
  expect(request).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});

test("ring records the event type in history", () => {
  const { service } = make([alpha(100)]);
  service.ring("STREAMER_ONLINE");
  expect(history.recentEvents(1)[0].type).toBe("STREAMER_ONLINE");
});

test("requests exactly the configured streamers", async () => {
  const { service, request } = make([{ streamers: [] }], ["a", "b"]);
  await service.refresh();
  expect(request).toHaveBeenCalledWith("state", { streamers: ["a", "b"] });
});

test("skips the round trip when no streamers are configured", async () => {
  const { service, request } = make([], []);
  await service.refresh();
  expect(request).not.toHaveBeenCalled();
});

// Correction 1: an empty streamer list is a fully up-to-date state, not a
// stale leftover. Removing the last configured streamer must still update
// lastUpdated (fresh, not stale), clear any previous error, and notify
// listeners exactly once -- not on every subsequent empty refresh.
test("removing the last streamer clears state, is not stale, and emits change once", async () => {
  let roster = ["alpha"];
  const queue: unknown[] = [alpha(100)];
  const request = vi.fn(async () => queue.shift());
  const service = new StateService({
    client: { request } as never,
    history,
    streamers,
    getStreamers: () => roster,
    staleAfterMs: 1000,
    debounceMs: 50,
    now: () => clock,
  });

  const changes: number[] = [];
  service.on("change", () => changes.push(1));

  await service.refresh();
  // Two: the cold-start frame painted from the database, then the
  // derived one. What this test guards is the count *after* the roster
  // empties, below.
  expect(changes.length).toBe(2);
  const beforeEmptying = changes.length;

  roster = [];
  clock += 1;
  await service.refresh();

  const snap = service.snapshot();
  expect(snap.streamers).toEqual([]);
  expect(snap.stale).toBe(false);
  expect(snap.lastUpdated).toBe(clock);
  // Exactly one frame for the emptying itself.
  expect(changes.length).toBe(beforeEmptying + 1);

  // A second empty refresh must not emit again -- nothing changed.
  clock += 1;
  await service.refresh();
  expect(changes.length).toBe(beforeEmptying + 1);
});

// Fix round 1: a refresh() (or the ring() debounce firing) arriving while
// an earlier refresh is still in flight must not be silently dropped.
// Before the fix, refresh() just returned the stale in-flight promise and
// never scheduled a follow-up -- the new event's data was never fetched
// until the next unrelated trigger (next ring() or the 60s tick), which
// silently degrades the doorbell to plain polling.

test("a refresh arriving during an in-flight refresh triggers exactly one follow-up round trip", async () => {
  const d1 = deferred<unknown>();
  const request = vi.fn()
    .mockImplementationOnce(() => d1.promise)
    .mockImplementation(async () => alpha(100));
  const service = new StateService({
    client: { request } as never,
    history,
    getStreamers: () => ["alpha"],
    staleAfterMs: 1000,
    debounceMs: 50,
    now: () => clock,
  });

  const p1 = service.refresh();
  // getStreamers is awaited (it may fetch the follow list), so the round
  // trip is dispatched a microtask after refresh() returns rather than
  // synchronously within it. Let that settle before counting requests --
  // the coalescing this test is about is unaffected, since `inFlight` is
  // still assigned synchronously inside refresh().
  await tick();
  expect(request).toHaveBeenCalledTimes(1);

  // A second arrival while the first request is still outstanding.
  service.refresh();
  await tick();
  expect(request).toHaveBeenCalledTimes(1); // coalesced, no new request yet

  d1.resolve(alpha(100));
  await p1;

  // The follow-up must have actually been dispatched, not just "no error
  // was thrown" -- assert the real second round trip happened.
  expect(request).toHaveBeenCalledTimes(2);
});

test("several arrivals during one in-flight window produce exactly one follow-up, not one per arrival", async () => {
  const d1 = deferred<unknown>();
  const request = vi.fn()
    .mockImplementationOnce(() => d1.promise)
    .mockImplementation(async () => alpha(100));
  const service = new StateService({
    client: { request } as never,
    history,
    getStreamers: () => ["alpha"],
    staleAfterMs: 1000,
    debounceMs: 50,
    now: () => clock,
  });

  const p1 = service.refresh();
  service.refresh();
  service.refresh();
  service.refresh();
  service.refresh();
  await tick(); // see the note on dispatch timing above
  expect(request).toHaveBeenCalledTimes(1);

  d1.resolve(alpha(100));
  await p1;

  // Five arrivals during the same in-flight window collapse into a
  // single follow-up -- a thundering burst must not become a burst of
  // follow-up requests.
  expect(request).toHaveBeenCalledTimes(2);
});

test("the follow-up still runs when the in-flight refresh rejects", async () => {
  const d1 = deferred<unknown>();
  const d2 = deferred<unknown>();
  const request = vi.fn()
    .mockImplementationOnce(() => d1.promise)
    .mockImplementationOnce(() => d2.promise);
  const service = new StateService({
    client: { request } as never,
    history,
    getStreamers: () => ["alpha"],
    staleAfterMs: 1000,
    debounceMs: 50,
    now: () => clock,
  });

  const p1 = service.refresh();
  service.refresh(); // arrives during the in-flight (soon-to-fail) request
  d1.reject(new Error("gql exploded"));
  await p1; // doRefresh() catches internally, so p1 resolves, not rejects

  // An error on the in-flight refresh must not strand the pending update
  // -- the follow-up still fires (the second round trip is dispatched
  // synchronously once the first settles, whether it succeeded or not).
  expect(request).toHaveBeenCalledTimes(2);

  // Let the follow-up's own request resolve, and wait deterministically
  // (via the "change" event it emits on success, rather than guessing at
  // microtask timing) for it to finish updating state.
  const secondSettled = new Promise<void>((resolve) => {
    service.once("change", () => resolve());
  });
  d2.resolve(alpha(100));
  await secondSettled;

  expect(service.snapshot().error).toBe(null);
  expect(service.snapshot().streamers[0].points).toBe(100);
});

test("stop() during an in-flight refresh clears a pending dirty flag so no follow-up fires", async () => {
  const d1 = deferred<unknown>();
  const request = vi.fn()
    .mockImplementationOnce(() => d1.promise)
    .mockImplementation(async () => alpha(100));
  const service = new StateService({
    client: { request } as never,
    history,
    getStreamers: () => ["alpha"],
    staleAfterMs: 1000,
    debounceMs: 50,
    now: () => clock,
  });

  const p1 = service.refresh();
  service.refresh(); // sets the dirty flag
  service.stop();
  d1.resolve(alpha(100));
  await p1;

  // stop() must leave nothing pending -- the dirty flag must not
  // resurrect a refresh once the in-flight request settles.
  expect(request).toHaveBeenCalledTimes(1);
});

test("reports 24h gain against the balance in force a day ago", async () => {
  clock = 90_000_000;
  history.recordPoints("alpha", 1000, clock - 86_400_000);
  const { service } = make([alpha(1500)]);
  await service.refresh();
  expect(service.snapshot().streamers[0].gained24h).toBe(500);
});

test("reports null 24h gain when there is no prior balance to compare", async () => {
  // A fresh install must not claim a confident "+0" it cannot know.
  const { service } = make([alpha(1500)]);
  await service.refresh();
  expect(service.snapshot().streamers[0].gained24h).toBe(null);
  expect(service.snapshot().streamers[0].gainedSince).toBe(null);
});

test("falls back to the earliest balance when history is younger than 24h", async () => {
  // Three hours of history is a real number over a real window. Hiding it
  // until the 24h mark withheld a gain the backend already knew.
  clock = 90_000_000;
  history.recordPoints("alpha", 1000, clock - 3 * 3_600_000);
  const { service } = make([alpha(1200)]);
  await service.refresh();
  const s = service.snapshot().streamers[0];
  expect(s.gained24h).toBe(200);
  // The window actually covered, so the UI can label it "3h" not "24h".
  expect(s.gainedSince).toBe(clock - 3 * 3_600_000);
});

test("reports the full window when history reaches back past 24h", async () => {
  clock = 90_000_000;
  history.recordPoints("alpha", 800, clock - 40 * 3_600_000);
  history.recordPoints("alpha", 1000, clock - 86_400_000);
  const { service } = make([alpha(1500)]);
  await service.refresh();
  const s = service.snapshot().streamers[0];
  expect(s.gained24h).toBe(500);
  // A full window reports no span: the label is simply "24h". Reporting
  // the cutoff would encode "now" and make every tick a fresh SSE frame.
  expect(s.gainedSince).toBe(null);
});

test("anchors stream gain to the moment a streamer came online", async () => {
  const { service } = make([alpha(100, false), alpha(100, true), alpha(340, true)]);
  await service.refresh();                       // offline, no anchor
  await service.refresh();                       // false -> true: anchor at 100
  await service.refresh();                       // still live, now 340
  expect(service.snapshot().streamers[0].gainedStream).toBe(240);
});

test("reports null stream gain for an offline streamer", async () => {
  const { service } = make([alpha(100, false)]);
  await service.refresh();
  expect(service.snapshot().streamers[0].gainedStream).toBe(null);
});

test("drops the stream anchor when a streamer goes offline", async () => {
  const { service } = make([alpha(100, false), alpha(100, true), alpha(500, false)]);
  await service.refresh();
  await service.refresh();
  await service.refresh();
  expect(service.snapshot().streamers[0].gainedStream).toBe(null);
});

test("attaches a sparkline series", async () => {
  clock = 90_000_000;
  history.recordPoints("alpha", 900, clock - 3_600_000);
  const { service } = make([alpha(1000)]);
  await service.refresh();
  expect(service.snapshot().streamers[0].spark.length).toBeGreaterThan(0);
});

test("does not emit a change frame when only wall-clock time has passed", async () => {
  // Derived fields must not encode "now", or every refresh would wake
  // every SSE client with an identical payload.
  //
  // Subscribed from the *second* refresh on: the first tick is the only
  // sample there is, so gained24h is null; the second gives it an earlier
  // balance to measure against and it becomes 0. That single transition is
  // a real change in what we know, and is what the partial-window
  // fallback exists to report. From there the payload must go quiet.
  const { service } = make([alpha(100), alpha(100), alpha(100)]);
  await service.refresh();
  clock += 60_000;
  await service.refresh();
  const changes = vi.fn();
  service.on("change", changes);
  clock += 60_000;
  await service.refresh();
  expect(changes).not.toHaveBeenCalled();
});

test("attaches the resolved avatar url to each streamer", async () => {
  const { service } = make([alpha(100)]);
  stubProfiles(service, { avatarUrl: "https://cdn/a.png" });
  await service.refresh();
  expect(service.snapshot().streamers[0].avatarUrl).toBe("https://cdn/a.png");
});

/** Points the service at a profile cache yielding one row for alpha. */
function stubProfiles(service: unknown, over: Record<string, unknown> = {}): void {
  (service as { deps: { profiles: unknown } }).deps.profiles = {
    resolve: async () => new Map([["alpha", {
      avatarUrl: null, game: null, title: null, viewers: null, ...over,
    }]]),
  };
}

test("carries the category and stream title through to the snapshot", async () => {
  const { service } = make([alpha(100)]);
  stubProfiles(service, { game: "Just Chatting", title: "chill stream" });
  await service.refresh();
  const streamer = service.snapshot().streamers[0];
  expect(streamer.game).toBe("Just Chatting");
  expect(streamer.streamTitle).toBe("chill stream");
});

test("rounds the viewer count before it reaches a client", async () => {
  // Exact counts drift every poll, and the snapshot comparison that
  // gates SSE frames is a whole-object compare.
  const { service } = make([alpha(100)]);
  stubProfiles(service, { viewers: 18_432 });
  await service.refresh();
  expect(service.snapshot().streamers[0].viewers).toBe(18_400);
});

test("a drifting viewer count does not emit a change event", async () => {
  const { service } = make([alpha(100), alpha(100)]);
  stubProfiles(service, { viewers: 18_432 });
  await service.refresh();
  const changes = vi.fn();
  service.on("change", changes);
  stubProfiles(service, { viewers: 18_449 });
  await service.refresh();
  expect(changes).not.toHaveBeenCalled();
});

test("avatarUrl is null when no avatar cache is wired in", async () => {
  const { service } = make([alpha(100)]);
  await service.refresh();
  expect(service.snapshot().streamers[0].avatarUrl).toBe(null);
});

test("a rejecting avatar cache leaves the balances intact and the state clean", async () => {
  // The dashboard's actual job is the numbers. An avatar lookup that
  // blows up must not mark the snapshot stale or blank the roster.
  const { service } = make([alpha(100)]);
  (service as never as { deps: { avatars: unknown } }).deps.avatars = {
    resolve: async () => { throw new Error("cache exploded"); },
  };
  await service.refresh();
  const snapshot = service.snapshot();
  expect(snapshot.streamers[0].points).toBe(100);
  expect(snapshot.streamers[0].avatarUrl).toBe(null);
  expect(snapshot.error).toBe(null);
  expect(snapshot.stale).toBe(false);
});

test("a stable avatar url does not emit a change frame on every tick", async () => {
  // avatarUrl joins the JSON.stringify change comparison, so a value that
  // varied per tick would wake every SSE client once a minute forever.
  const { service } = make([alpha(100), alpha(100)]);
  (service as never as { deps: { avatars: unknown } }).deps.avatars = {
    resolve: async () => new Map([["alpha", "https://cdn/a.png"]]),
  };
  const changes = vi.fn();
  await service.refresh();
  service.on("change", changes);
  await service.refresh();
  expect(changes).not.toHaveBeenCalled();
});

const gain = (streamer: string | null, earned: number) =>
  ({ message: `+${earned} -> ${streamer}`, streamer, earned });

test("records a doorbell event against the streamer the miner named", async () => {
  const { service } = make([alpha(100)], ["alpha"]);
  await service.refresh();
  service.ring("GAIN_FOR_CLAIM", gain("alpha", 50));
  expect(history.lastActivity("alpha")).toEqual({
    ts: clock, type: "GAIN_FOR_CLAIM", message: "+50 -> alpha", earned: 50,
  });
});

test("leaves an event about no one channel off every card", async () => {
  const { service } = make([alpha(100)], ["alpha"]);
  await service.refresh();
  // The message naming alpha does not matter: the event said no streamer.
  service.ring("DROP_CLAIM", { message: "Claiming drop for alpha", streamer: null });
  expect(history.lastActivity("alpha")).toBeNull();
  // Still recorded for the feed, which shows every event.
  expect(history.recentEvents(10)).toHaveLength(1);
});

test("marks a streamer watched after a watch gain lands", async () => {
  // Before the miner has announced its watch slots, a GAIN_FOR_WATCH is
  // the evidence this side has.
  const { service } = make([alpha(100), alpha(100)], ["alpha"]);
  await service.refresh();
  expect(service.snapshot().streamers[0].watching).toBe(false);

  service.ring("GAIN_FOR_WATCH", gain("alpha", 10));
  await service.refresh();
  expect(service.snapshot().streamers[0].watching).toBe(true);
});

test("stops calling a streamer watched once the gain goes stale", async () => {
  const { service } = make([alpha(100), alpha(100)], ["alpha"]);
  await service.refresh();
  service.ring("GAIN_FOR_WATCH", gain("alpha", 10));

  // Past the ten-minute window: the miner has moved the slot elsewhere and
  // the badge must not keep claiming this channel is being mined.
  clock += 11 * 60_000;
  await service.refresh();
  expect(service.snapshot().streamers[0].watching).toBe(false);
});

test("an offline streamer is never watched, however recent the gain", async () => {
  // Guards a channel that drops inside the window: the stream ended, so
  // the gain it produced says nothing about now.
  const { service } = make([alpha(100), alpha(100, false)], ["alpha"]);
  await service.refresh();
  service.ring("GAIN_FOR_WATCH", gain("alpha", 10));
  await service.refresh();
  expect(service.snapshot().streamers[0].watching).toBe(false);
});

test("a claim alone does not mark a streamer watched", async () => {
  // Points can arrive from a claim on a channel the miner is not watching.
  const { service } = make([alpha(100), alpha(100)], ["alpha"]);
  await service.refresh();
  service.ring("GAIN_FOR_CLAIM", gain("alpha", 50));
  await service.refresh();
  expect(service.snapshot().streamers[0].watching).toBe(false);
});

test("the miner's announced watch slots decide who is watched", async () => {
  const { service } = make([alpha(100), alpha(100), alpha(100)], ["alpha"]);
  await service.refresh();
  service.ring("CHANGING_WATCH_SLOTS", { watching: ["alpha"] });
  await service.refresh();
  expect(service.snapshot().streamers[0].watching).toBe(true);

  // Dropped from the slots: no lingering on the strength of a recent gain.
  service.ring("GAIN_FOR_WATCH", gain("alpha", 10));
  service.ring("CHANGING_WATCH_SLOTS", { watching: [] });
  await service.refresh();
  expect(service.snapshot().streamers[0].watching).toBe(false);
});

test("announced slots are matched case-insensitively", async () => {
  const { service } = make([alpha(100), alpha(100)], ["alpha"]);
  await service.refresh();
  service.ring("CHANGING_WATCH_SLOTS", { watching: ["ALPHA"] });
  await service.refresh();
  expect(service.snapshot().streamers[0].watching).toBe(true);
});

test("a stopped miner watches nothing, a restarted one falls back to gains", async () => {
  const { service } = make([alpha(100), alpha(100), alpha(100)], ["alpha"]);
  await service.refresh();
  service.ring("GAIN_FOR_WATCH", gain("alpha", 10));
  service.minerRunning(false);
  await service.refresh();
  expect(service.snapshot().streamers[0].watching).toBe(false);

  // Running again, before it has announced anything.
  service.minerRunning(true);
  await service.refresh();
  expect(service.snapshot().streamers[0].watching).toBe(true);
});

test("reports the stream start from Twitch, not from when we looked", async () => {
  clock = 3_600_000;
  const { service } = make([alpha(100, true, "S1", 1000)]);
  await service.refresh();
  // Twitch says the stream began at 1000; we first looked an hour in.
  expect(service.snapshot().streamers[0].liveSince).toBe(1000);
});

test("keeps the stream gain across a restart", async () => {
  // Two services sharing only the database, as a restart would. The old
  // in-memory anchor map lost this and silently reset the gain to zero.
  const first = make([alpha(100)]).service;
  await first.refresh();
  const second = make([alpha(150)]).service;
  await second.refresh();
  expect(second.snapshot().streamers[0].gainedStream).toBe(50);
});

test("reports a stream gain for a streamer added mid-stream", async () => {
  // No false->true transition was ever observed, so the old map had no
  // anchor and reported null forever.
  const { service } = make([alpha(100), alpha(180)]);
  await service.refresh();
  clock += 60_000;
  await service.refresh();
  expect(service.snapshot().streamers[0].gainedStream).toBe(80);
});

test("resets the stream gain when a new stream starts", async () => {
  const { service } = make([alpha(100, true, "S1"), alpha(180, true, "S2", 500_000)]);
  await service.refresh();
  clock += 60_000;
  await service.refresh();
  // A new stream id is a new anchor, not a continuation of the old one.
  expect(service.snapshot().streamers[0].gainedStream).toBe(0);
});

test("reports no stream gain when offline", async () => {
  const { service } = make([alpha(100, false)]);
  await service.refresh();
  expect(service.snapshot().streamers[0].gainedStream).toBeNull();
  expect(service.snapshot().streamers[0].liveSince).toBeNull();
});

test("suppresses points per hour below the mining floor", async () => {
  const { service } = make([alpha(100)]);
  await service.refresh();
  // A single tick of mining time is far under 15 minutes; a rate here
  // would be a confident four-digit number contradicted next tick.
  expect(service.snapshot().streamers[0].pointsPerHour).toBeNull();
});

test("quantises durations to whole minutes", async () => {
  clock = 10_000_000;
  const { service } = make([alpha(100)]);
  await service.refresh();
  const s = service.snapshot().streamers[0];
  for (const value of [s.online24h, s.mined24h, s.minedTotal]) {
    // Unrounded values change every tick by definition -- an open span
    // always grows -- and would make every SSE frame a broadcast.
    expect(value % 60_000).toBe(0);
  }
});

test("counts no mining time when the miner never ran", async () => {
  // A closed stream, so there is history to measure. The live stream's
  // own duration is deliberately excluded -- see the next test.
  clock = 10_000_000;
  history.openStreamerSession("alpha", "S0", clock - 7_200_000, 0);
  history.recordPoints("alpha", 1, clock - 3_600_000);
  history.closeStreamerSessionsExcept("alpha", null, clock - 3_600_000);
  const { service } = make([alpha(100, true, "S1", clock - 60_000)]);
  await service.refresh();
  const s = service.snapshot().streamers[0];
  // Online but unmined: the whole point of two clocks.
  expect(s.online24h).toBe(3_600_000);
  expect(s.mined24h).toBe(0);
});

test("counts only the miner's own uptime inside a much longer stream", () => {
  // The bug from the dashboard: a miner started minutes into a day-long
  // stream must report minutes, not the stream's whole length.
  clock = 10_000_000;
  history.openStreamerSession("alpha", "S1", clock - 26 * 3_600_000, 0);
  history.openMinerSession(clock - 13 * 60_000);
  // We have had this channel on the roster since before the stream: the
  // figure under test is the miner's late start, not a late roster add.
  streamers.see("alpha", clock - 26 * 3_600_000);
  const { service } = make([alpha(100, true, "S1", clock - 26 * 3_600_000)]);
  return service.refresh().then(() => {
    const s = service.snapshot().streamers[0];
    expect(s.mined24h).toBe(10 * 60_000);   // 13 min, quantised down to 10
    expect(s.online24h).toBe(86_400_000);   // the window's full width
  });
});

test("counts mining time only while the miner was up", async () => {
  // A two-hour closed stream with the miner up for only the last hour of
  // it: the gap between the clocks is the figure that matters.
  clock = 10_000_000;
  const streamStart = clock - 7_200_000;
  const streamEnd = clock - 3_600_000;
  history.openStreamerSession("alpha", "S0", streamStart, 0);
  history.recordPoints("alpha", 1, streamEnd);
  history.closeStreamerSessionsExcept("alpha", null, streamEnd);
  history.openMinerSession(streamStart + 1_800_000);
  history.closeMinerSession(streamEnd);
  // On the roster since before the closed stream -- the gap under test is
  // between the two older clocks, not our arrival.
  streamers.see("alpha", streamStart);
  const { service } = make([alpha(100, true, "S1", clock - 60_000)]);
  await service.refresh();
  const s = service.snapshot().streamers[0];
  // The closed stream's hour, plus the minute the live one has run.
  expect(s.online24h).toBe(3_600_000);
  expect(s.mined24h).toBe(1_800_000);
});

test("quantises live figures so a poll rarely changes the payload", async () => {
  // These grow with the wall clock while a stream runs, so they are
  // rounded down to a coarse step rather than cut off -- cutting them
  // off is what under-reported mining time to zero. One poll's worth of
  // elapsed time must not move them.
  clock = 10_000_000;
  const { service } = make([alpha(100), alpha(100)]);
  await service.refresh();
  const first = service.snapshot().streamers[0].online24h;
  clock += 60_000;
  await service.refresh();
  expect(service.snapshot().streamers[0].online24h).toBe(first);
});

test("beats the miner heartbeat on every refresh", async () => {
  const { service } = make([alpha(100)]);
  history.openMinerSession(500);
  await service.refresh();
  history.recoverOpenSessions();
  // The heartbeat advanced to the refresh, so recovery closes there
  // rather than back at the session's start.
  expect(history.minerSpans()).toEqual([{ start: 500, end: clock }]);
});

test("emits the recorded row so the stream can push it to clients", async () => {
  const { service } = make([alpha(100)], ["alpha"]);
  await service.refresh();
  const events = vi.fn();
  service.on("event", events);
  service.ring("GAIN_FOR_CLAIM", gain("alpha", 50));
  // The same shape /api/events serves, so a client can append a pushed row
  // to the list it fetched on mount without reconciling two formats.
  expect(events).toHaveBeenCalledWith({
    ts: clock, type: "GAIN_FOR_CLAIM", message: "+50 -> alpha", earned: 50,
  });
});

test("emits an event per ring, even while the refresh debounce coalesces", async () => {
  const { service } = make([alpha(100)], ["alpha"]);
  await service.refresh();
  const events = vi.fn();
  service.on("event", events);
  // Bursts coalesce into one refresh -- but every event is a distinct feed
  // row, so none may be dropped along the way.
  service.ring("GAIN_FOR_CLAIM", gain("alpha", 50));
  service.ring("GAIN_FOR_CLAIM", gain("alpha", 60));
  expect(events).toHaveBeenCalledTimes(2);
});

test("a dead session is stale even right after a successful refresh", async () => {
  // Guards the interaction between the two: clearing lastError removes one
  // of the two things snapshot() derives staleness from, so a session that
  // dies seconds after a good refresh must not read as fresh on the age
  // check alone.
  const { service } = make([
    alpha(100),
    Object.assign(new Error("401"), { code: "AUTH" }),
  ]);
  await service.refresh();
  expect(service.snapshot().stale).toBe(false);
  await service.refresh();
  expect(service.snapshot().stale).toBe(true);
});

test("signing back in clears the dead-session state", async () => {
  // The recovery path: without this the dashboard would stay stale forever
  // after a successful re-login, since nothing else resets the flag.
  const { service } = make([
    Object.assign(new Error("401"), { code: "AUTH" }),
    alpha(100),
  ]);
  await service.refresh();
  expect(service.snapshot().stale).toBe(true);
  await service.refresh();
  expect(service.snapshot().stale).toBe(false);
  expect(service.snapshot().streamers).toHaveLength(1);
});

test("a fresh login drops an error left over from the signed-out session", async () => {
  // The race the user hit: a refresh was already in flight against the old
  // session when the login completed, so its 401 landed *after*
  // markLoggedIn(). state.py classifies that one as GQL rather than AUTH --
  // by the time it re-checks, the new pickle is on disk and the session
  // reads as healthy -- so the AUTH suppression does not apply and the raw
  // traceback reached the dashboard, clearing only when the next refresh
  // happened to succeed seconds later.
  const { service } = make([new Error("GQL Operation 'ChannelPointsContext' failed...")]);
  await service.refresh();
  expect(service.snapshot().error).not.toBeNull();

  service.clearError();

  expect(service.snapshot().error).toBeNull();
});

test("clearing the error announces the change to connected clients", async () => {
  // The dashboard renders from pushed snapshots; without a frame the stale
  // traceback would sit on screen until some unrelated refresh redrew it.
  const { service } = make([new Error("boom")]);
  await service.refresh();
  const seen: unknown[] = [];
  service.on("change", (s) => seen.push(s));
  service.clearError();
  expect(seen).toHaveLength(1);
});

test("clearing the error on a healthy service changes nothing", async () => {
  const { service } = make([alpha(100)]);
  await service.refresh();
  const seen: unknown[] = [];
  service.on("change", (s) => seen.push(s));
  service.clearError();
  expect(seen).toEqual([]);
  expect(service.snapshot().streamers).toHaveLength(1);
});

test("a 401 answered by the old helper cannot re-post itself after a login", async () => {
  // The remaining half of the race: clearError() runs at login, but the
  // in-flight request it was meant to discard may not have rejected yet.
  // When it does, doRefresh's catch must not write the traceback back.
  let rejectInFlight!: (e: Error) => void;
  const request = vi.fn(() => new Promise((_, reject) => { rejectInFlight = reject; }));
  const service = new StateService({
    client: { request } as never,
    history,
    getStreamers: () => ["alpha"],
    staleAfterMs: 1000,
    now: () => clock,
  });

  const inFlight = service.refresh();
  await Promise.resolve();
  // The login lands while that request is still open.
  service.clearError();
  // Only now does the old helper's 401 come back.
  rejectInFlight(new Error("401 Client Error: Unauthorized for url: https://gql.twitch.tv/gql"));
  await inFlight;

  expect(service.snapshot().error).toBeNull();
});

/** A miner running from `from` to `to`, beating as the 60s tick would --
 *  a session left unbeaten that long reads as a suspended process. */
function minerUp(from: number, to: number) {
  history.openMinerSession(from);
  beatThrough(from, to);
}

function beatThrough(from: number, to: number) {
  for (let t = from; t <= to; t += 10 * 60_000) history.beatMinerSession(t);
}

test("counts no mining time for a streamer added mid-stream", async () => {
  // The bug from the dashboard: a channel added to the roster 8 hours
  // into its stream reported all 8 hours as mined. The miner was up for
  // every one of them and Twitch's createdAt is a genuine 8h ago, so the
  // two existing clocks agree -- and are both wrong. Only "when did we
  // first see this channel" can say we were not there for any of it.
  clock = 100 * 3_600_000;
  const streamStart = clock - 8 * 3_600_000;
  minerUp(clock - 72 * 3_600_000, clock);
  const { service } = make([alpha(100, true, "S1", streamStart)]);
  await service.refresh();
  const s = service.snapshot().streamers[0];
  expect(s.mined24h).toBe(0);
  expect(s.minedTotal).toBe(0);
  // The stream's own length is untouched: the LIVE badge still needs it.
  expect(s.liveSince).toBe(streamStart);
});

test("counts mining time from our arrival for a streamer added mid-stream", async () => {
  // One hour after the add above, the figure is that hour -- not nine.
  clock = 100 * 3_600_000;
  const streamStart = clock - 8 * 3_600_000;
  minerUp(clock - 72 * 3_600_000, clock);
  const { service } = make(
    [alpha(100, true, "S1", streamStart), alpha(150, true, "S1", streamStart)],
  );
  await service.refresh();
  beatThrough(clock, clock + 3_600_000);
  clock += 3_600_000;
  await service.refresh();
  const s = service.snapshot().streamers[0];
  expect(s.mined24h).toBe(3_600_000);
  expect(s.minedTotal).toBe(3_600_000);
});

/** A poll that could not resolve the channel's community block: state.py
 *  reports every descriptive field as null, the display name included. */
const nameless = (points: number) => ({
  streamers: [{
    username: "alpha", channelId: null, displayName: null,
    points, isOnline: true, pointsEnabled: true,
    streamId: "S1", streamStartedAt: 1000,
  }],
});

test("keeps the last known display name when a poll reports none", async () => {
  // Without the fallback the card renames itself to the lowercase login
  // for as long as the channel fails to resolve.
  const { service } = make([alpha(100), nameless(100)]);
  await service.refresh();
  clock += 1000;
  await service.refresh();
  expect(service.snapshot().streamers[0].displayName).toBe("Alpha");
});

test("reports a null display name when none was ever resolved", async () => {
  // Nothing stored and nothing polled: the card's own fallback to the
  // login is correct here, so this must not invent a name.
  const { service } = make([nameless(100)]);
  await service.refresh();
  expect(service.snapshot().streamers[0].displayName).toBeNull();
});

// --- Idle refresh: no client connected ------------------------------------
//
// The deployment this ships into runs the miner for days with nobody
// watching. These cover the split: every write that feeds an all-time
// figure still happens on the idle path, and everything that exists only
// to be rendered does not.

/** A service whose client-connected answer the test drives. */
function idle(responses: unknown[], connected: () => boolean) {
  const queue = [...responses];
  const request = vi.fn(async () => {
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  const profiles = { resolve: vi.fn(async () => new Map()) };
  const drops = { resolve: vi.fn(async () => new Map()) };
  const service = new StateService({
    client: { request } as never,
    history,
    streamers,
    getStreamers: () => ["alpha"],
    staleAfterMs: 1000,
    now: () => clock,
    profiles: profiles as never,
    drops: drops as never,
    clientsConnected: connected,
  });
  return { service, request, profiles, drops };
}

test("idle refresh still records the points history a later client will read", async () => {
  const { service } = idle([alpha(100), alpha(180)], () => false);
  await service.refresh();
  clock += 60_000;
  await service.refresh();

  // The snapshot is deliberately empty while idle, but the history behind
  // it is whole: both balances are on disk, so the gain is computable.
  expect(history.seriesSince("alpha", 0).map((p) => p.balance)).toEqual([100, 180]);
});

test("idle refresh still opens and closes streamer sessions", async () => {
  // Skipping these while idle would leave a stream that ended open for
  // however long nobody was watching, then close it at the last sighting.
  const { service } = idle([alpha(100, true, "S1"), alpha(120, false)], () => false);
  await service.refresh();
  clock += 60_000;
  await service.refresh();

  const spans = history.streamerSpans("alpha");
  expect(spans).toHaveLength(1);
  expect(spans[0].start).toBe(1000);
  // Closed at our last evidence, not left open.
  expect(spans[0].end).toBe(clock);
});

test("a stream that ended during an outage closes at its last sighting", async () => {
  // The bug from the coverage strip: live when the backend stopped, and
  // the balance moved while it was down (another instance mined it). The
  // boot poll finds the channel offline and must not bill the outage as
  // live -- it ended at some point we never saw.
  const { service } = make([alpha(100, true, "S1"), alpha(900, false)]);
  await service.refresh();
  const lastSighting = clock;
  clock += 80 * 3_600_000;
  await service.refresh();

  expect(history.streamerSpans("alpha")).toEqual([{ start: 1000, end: lastSighting }]);
  // The 800 points arrived during the outage, not in the last 24 hours.
  expect(history.undatedChange("alpha", clock - 60_000, clock)).toBe(800);
  expect(service.snapshot().streamers[0].gained24h).toBe(0);
  // And the outage is not watched time either.
  expect(history.observedSpans(0, clock)).toEqual([
    { start: lastSighting, end: lastSighting },
    { start: clock, end: clock },
  ]);
});

test("idle refresh still beats the miner session heartbeat", async () => {
  // recoverOpenSessions() sets end_ts = heartbeat after a SIGKILL. A
  // heartbeat that stalls while idle would discard every minute of real
  // mining since the last client disconnected.
  history.openMinerSession(0);
  const { service } = idle([alpha(100)], () => false);
  clock = 500_000;
  await service.refresh();

  history.recoverOpenSessions();
  expect(history.minerSpans()[0].end).toBe(500_000);
});

test("idle refresh skips profile and drops lookups", async () => {
  const { service, profiles, drops } = idle([alpha(100)], () => false);
  await service.refresh();

  expect(profiles.resolve).not.toHaveBeenCalled();
  expect(drops.resolve).not.toHaveBeenCalled();
});

test("idle refresh emits no change event", async () => {
  const { service } = idle([alpha(100), alpha(200)], () => false);
  const seen: unknown[] = [];
  service.on("change", (s) => seen.push(s));
  await service.refresh();
  clock += 60_000;
  await service.refresh();

  expect(seen).toEqual([]);
});

test("a client connecting gets a full snapshot built from idle history", async () => {
  // The whole point of the split: the rendered fields are rebuilt on
  // demand from what the idle path persisted, so days of not watching
  // cost nothing but the derivation.
  let connected = false;
  history.openMinerSession(0);
  const { service, profiles } = idle(
    [alpha(100), alpha(180), alpha(260)],
    () => connected,
  );
  await service.refresh();
  clock += 3_600_000;
  await service.refresh();

  // Nothing rendered yet.
  expect(service.snapshot().streamers).toEqual([]);

  // Someone opens the dashboard.
  connected = true;
  clock += 60_000;
  await service.refresh();

  const s = service.snapshot().streamers[0];
  expect(s.points).toBe(260);
  // Computed against the balance the *idle* passes recorded, not from
  // this one poll alone.
  expect(s.gained24h).toBe(160);
  expect(s.spark.length).toBeGreaterThan(0);
  expect(profiles.resolve).toHaveBeenCalledTimes(1);
});

test("a service with no clientsConnected dep always does the full pass", async () => {
  // Every existing caller and test omits it; absent, nothing changes.
  const { service, profiles } = idle([alpha(100)], undefined as never);
  await service.refresh();
  expect(service.snapshot().streamers).toHaveLength(1);
  expect(profiles.resolve).toHaveBeenCalled();
});

test("an idle refresh still reports a dead session", async () => {
  // Staleness and auth state drive the header the moment a client
  // connects, so they must stay truthful while idle.
  const authError = Object.assign(new Error("auth"), { code: "AUTH" });
  const { service } = idle([authError], () => false);
  const seen: unknown[] = [];
  service.on("auth-error", () => seen.push(true));
  await service.refresh();

  expect(seen).toHaveLength(1);
  expect(service.snapshot().stale).toBe(true);
});

test("start() resolves when the boot refresh has settled", async () => {
  // index.ts holds its "derive even with nobody connected" flag open
  // until this promise settles, so a start() that resolved early would
  // send the first poll of the session down the idle path.
  const { service } = make([alpha(100)]);
  await service.start();
  service.stop();
  expect(service.snapshot().streamers[0].points).toBe(100);
});

test("start() on an already-running service issues no second boot pass", async () => {
  const { service, request } = make([alpha(100), alpha(100)]);
  await service.start();
  const after = request.mock.calls.length;
  await service.start();
  service.stop();
  expect(request.mock.calls.length).toBe(after);
});

test("needsDerive flags a snapshot an idle pass left undrawn", async () => {
  let connected = true;
  const { service } = idle([alpha(100), alpha(140), alpha(180)], () => connected);
  await service.refresh();
  // A full pass leaves it drawable.
  expect(service.needsDerive).toBe(false);

  connected = false;
  await service.refresh();
  expect(service.needsDerive).toBe(true);

  // And the next full pass clears it again.
  connected = true;
  await service.refresh();
  expect(service.needsDerive).toBe(false);
});

test("needsDerive stays false for a roster that is simply empty", async () => {
  // An empty dashboard is a correct rendering of no streamers, so the
  // route must not stall on a refresh to "fix" it.
  const service = new StateService({
    client: { request: vi.fn() } as never,
    history,
    getStreamers: () => [],
    now: () => clock,
    clientsConnected: () => false,
  });
  await service.refresh();
  expect(service.needsDerive).toBe(false);
});

test("needsDerive is true before the first refresh has landed", async () => {
  // Cold start: the empty array means "we have not looked yet", not "no
  // streamers". Served as a finished answer it made the dashboard leave
  // its loading skeleton and render a complete-looking empty page for
  // the whole of a slow boot.
  const { service } = idle([alpha(100)], () => true);
  expect(service.needsDerive).toBe(true);
  await service.refresh();
  expect(service.needsDerive).toBe(false);
});

// --- Local-first frame -----------------------------------------------------
//
// A cold start waits 3-4s on state.py's per-streamer GQL loop, for data
// that is mostly already in SQLite. deriveLocal builds the card set from
// the database alone so the dashboard can paint immediately.

/** Seeds the history a real streamer would have accumulated. */
function seedHistory(username: string, at: number) {
  history.openMinerSession(at - DAY);
  streamers.see(username, at - DAY, "Alpha");
  history.recordPoints(username, 1000, at - DAY);
  history.recordPoints(username, 1200, at - DAY / 2);
  history.recordPoints(username, 1500, at - 60_000);
  history.openStreamerSession(username, "S1", at - DAY, 1000);
  history.closeStreamerSessionsExcept(username, null, at - 60_000);
}

const DAY = 86_400_000;

test("deriveLocal builds cards from the database with no helper call", async () => {
  clock = 100 * DAY;
  seedHistory("alpha", clock);
  const request = vi.fn();
  const service = new StateService({
    client: { request } as never,
    history, streamers,
    getStreamers: () => ["alpha"],
    now: () => clock,
  });

  const cards = service.deriveLocal(["alpha"]);
  expect(request).not.toHaveBeenCalled();
  expect(cards).toHaveLength(1);
  const s = cards[0];
  expect(s.username).toBe("alpha");
  expect(s.displayName).toBe("Alpha");
  expect(s.points).toBe(1500);
  expect(s.gained24h).toBe(500);
  expect(s.spark.length).toBeGreaterThan(0);
  expect(s.minedTotal).toBeGreaterThan(0);
});

test("deriveLocal does not infer liveness from an open session alone", async () => {
  // An open session row survives the backend stopping, so on its own it
  // means "we never saw this stream end", not "this stream is running".
  // The dev database held three such rows for channels that had left the
  // roster entirely. Only a *fresh* verdict from the miner promotes a
  // channel to live; see the LIVENESS_TRUST_MS tests below.
  clock = 100 * DAY;
  streamers.see("alpha", clock - DAY, "Alpha");
  history.recordPoints("alpha", 500, clock - DAY);
  // Left open: as far as the database knows, alpha is live right now.
  history.openStreamerSession("alpha", "S1", clock - DAY, 500);

  const service = new StateService({
    client: { request: vi.fn() } as never,
    history, streamers, getStreamers: () => ["alpha"], now: () => clock,
  });

  const s = service.deriveLocal(["alpha"])[0];
  expect(s.isOnline).toBeNull();
  expect(s.liveSince).toBeNull();
  expect(s.streamId).toBeNull();
  // Follows from isOnline: the miner cannot be watching a channel we
  // cannot confirm is live.
  expect(s.watching).toBe(false);
});

test("deriveLocal leaves every Twitch-only field empty", async () => {
  clock = 100 * DAY;
  seedHistory("alpha", clock);
  const service = new StateService({
    client: { request: vi.fn() } as never,
    history, streamers, getStreamers: () => ["alpha"], now: () => clock,
  });

  const s = service.deriveLocal(["alpha"])[0];
  expect(s.viewers).toBeNull();
  expect(s.game).toBeNull();
  expect(s.streamTitle).toBeNull();
  expect(s.drop).toBeNull();
  expect(s.multiplier).toBeNull();
  expect(s.goal).toBeNull();
  expect(s.claimPending).toBe(false);
  expect(s.pointsEnabled).toBeNull();
  expect(s.gainedStream).toBeNull();
});

test("deriveLocal serves a cached avatar", async () => {
  // Cached with a 7-day TTL, so a warm restart needs no network for these.
  clock = 100 * DAY;
  seedHistory("alpha", clock);
  streamers.putProfile("alpha", "https://cdn/alpha.png", clock - 1000);
  const service = new StateService({
    client: { request: vi.fn() } as never,
    history, streamers, getStreamers: () => ["alpha"], now: () => clock,
  });
  expect(service.deriveLocal(["alpha"])[0].avatarUrl).toBe("https://cdn/alpha.png");
});

test("deriveLocal yields a card for a streamer it has never seen", async () => {
  // A channel added to the roster seconds ago has no rows at all. It must
  // still get a card -- dropping it would make the roster look shorter
  // than it is until the Twitch pass lands.
  clock = 100 * DAY;
  const service = new StateService({
    client: { request: vi.fn() } as never,
    history, streamers, getStreamers: () => ["ghost"], now: () => clock,
  });
  const s = service.deriveLocal(["ghost"])[0];
  expect(s.username).toBe("ghost");
  expect(s.points).toBeNull();
  expect(s.gained24h).toBeNull();
  expect(s.spark).toEqual([]);
});

test("a cold refresh emits the local frame before the derived one", async () => {
  clock = 100 * DAY;
  seedHistory("alpha", clock);
  const { service } = idle([alpha(1600)], () => true);
  const frames: number[] = [];
  service.on("change", (s) => {
    frames.push(s.streamers[0]?.points ?? -1);
  });

  await service.refresh();

  // Local first (the stored 1500), then the live figure (1600).
  expect(frames).toEqual([1500, 1600]);
});

test("a warm refresh emits no local frame", async () => {
  // Only a snapshot that has nothing to draw needs the early paint; a
  // client already holding real cards must not be sent backwards.
  clock = 100 * DAY;
  seedHistory("alpha", clock);
  const { service } = idle([alpha(1600), alpha(1700)], () => true);
  await service.refresh();

  const frames: number[] = [];
  service.on("change", (s) => frames.push(s.streamers[0]?.points ?? -1));
  clock += 60_000;
  await service.refresh();

  expect(frames).toEqual([1700]);
});

test("deriveLocal trusts a fresh liveness verdict from the miner", async () => {
  // Upstream announces every channel's state about a second after the
  // miner starts, which beats the state pass by seconds on a cold start.
  clock = 100 * DAY;
  seedHistory("alpha", clock);
  history.recordEvent("STREAMER_ONLINE", clock - 60_000, { message: "is Online!", streamer: "alpha" });
  history.openStreamerSession("alpha", "S2", clock - 120_000, 1500);

  const service = new StateService({
    client: { request: vi.fn() } as never,
    history, streamers, getStreamers: () => ["alpha"], now: () => clock,
  });
  const s = service.deriveLocal(["alpha"])[0];
  expect(s.isOnline).toBe(true);
  expect(s.liveSince).toBe(clock - 120_000);
});

test("deriveLocal trusts a fresh offline verdict too", async () => {
  clock = 100 * DAY;
  seedHistory("alpha", clock);
  history.recordEvent("STREAMER_OFFLINE", clock - 60_000, { message: "is Offline!", streamer: "alpha" });

  const service = new StateService({
    client: { request: vi.fn() } as never,
    history, streamers, getStreamers: () => ["alpha"], now: () => clock,
  });
  const s = service.deriveLocal(["alpha"])[0];
  expect(s.isOnline).toBe(false);
  expect(s.liveSince).toBeNull();
});

test("deriveLocal ignores a liveness verdict that has gone stale", async () => {
  // Nothing retracts the last verdict when the miner stops, so an old
  // ONLINE row can sit there indefinitely. The dev database held
  // ten-day-old ones for channels that had left the roster entirely.
  clock = 100 * DAY;
  seedHistory("alpha", clock);
  history.recordEvent("STREAMER_ONLINE", clock - 10 * DAY, { message: "is Online!", streamer: "alpha" });
  history.openStreamerSession("alpha", "S2", clock - 10 * DAY, 1500);

  const service = new StateService({
    client: { request: vi.fn() } as never,
    history, streamers, getStreamers: () => ["alpha"], now: () => clock,
  });
  const s = service.deriveLocal(["alpha"])[0];
  // Unknown, not offline -- we have not looked, and the UI says nothing.
  expect(s.isOnline).toBeNull();
  expect(s.liveSince).toBeNull();
});

test("deriveLocal takes the newest verdict when a channel has flipped", async () => {
  clock = 100 * DAY;
  seedHistory("alpha", clock);
  history.recordEvent("STREAMER_ONLINE", clock - 300_000, { message: "is Online!", streamer: "alpha" });
  history.recordEvent("STREAMER_OFFLINE", clock - 30_000, { message: "is Offline!", streamer: "alpha" });

  const service = new StateService({
    client: { request: vi.fn() } as never,
    history, streamers, getStreamers: () => ["alpha"], now: () => clock,
  });
  expect(service.deriveLocal(["alpha"])[0].isOnline).toBe(false);
});

// --- stream transitions, for notifications ---

test("a new stream and its end are each announced once", async () => {
  const { service } = make([
    alpha(100, true, "S1", 5_000), alpha(110, true, "S1", 5_000), alpha(120, false),
  ]);
  const frames: unknown[] = [];
  service.on("streams", (f) => frames.push(f));
  await service.refresh();
  await service.refresh();
  await service.refresh();
  expect(frames).toEqual([
    { at: 10_000, started: [{ login: "alpha", name: "Alpha", startedAt: 5_000 }], ended: [] },
    { at: 10_000, started: [], ended: [{ login: "alpha", name: "Alpha" }] },
  ]);
});

test("the first pass never announces an end", async () => {
  const { service } = make([alpha(100, false)]);
  const frames: unknown[] = [];
  service.on("streams", (f) => frames.push(f));
  await service.refresh();
  expect(frames).toEqual([]);
});

test("a stream recorded before a restart is not announced again", async () => {
  history.openStreamerSession("alpha", "S1", 5_000, 90);
  const { service } = make([alpha(100, true, "S1", 5_000)]);
  const frames: unknown[] = [];
  service.on("streams", (f) => frames.push(f));
  await service.refresh();
  expect(frames).toEqual([]);
});

test("reports the campaign a subscription-owned channel came from", async () => {
  const { service } = make([alpha(100)]);
  // Not wired by `make`, so the default is the one every existing test
  // exercises: no owner lookup at all, and no label on any card.
  const owned = new StateService({
    client: { request: vi.fn(async () => alpha(100)) } as never,
    history, streamers, getStreamers: () => ["alpha"], now: () => clock,
    ownerLabel: (login) => (login === "alpha"
      ? { label: "Rust Twitch Drops", game: "Rust" } : null),
  });
  await owned.refresh();
  expect(owned.snapshot().streamers[0].ownedByLabel).toBe("Rust Twitch Drops");
  expect(owned.snapshot().streamers[0].ownedByGame).toBe("Rust");

  await service.refresh();
  // A hand-added channel, and a service with no lookup wired, both say
  // null rather than inventing an owner.
  expect(service.snapshot().streamers[0].ownedByLabel).toBeNull();
});

test("deriveLocal carries the owning campaign onto the first paint", () => {
  // The database-only paint is what the dashboard shows for its first
  // couple of seconds; a badge that appeared only once the live pass
  // landed would flicker in on every load.
  seedHistory("alpha", clock);
  const service = new StateService({
    client: { request: vi.fn() } as never,
    history, streamers, getStreamers: () => ["alpha"], now: () => clock,
    ownerLabel: () => ({ label: "Rust Twitch Drops", game: "Rust" }),
  });
  expect(service.deriveLocal(["alpha"])[0].ownedByLabel).toBe("Rust Twitch Drops");
  expect(service.deriveLocal(["alpha"])[0].ownedByGame).toBe("Rust");
});

test("an owning campaign with no known game reports a null game", () => {
  // The campaign has left the catalogue, or never carried one. The label
  // still identifies it, and the card falls back to that -- a guessed
  // game would be worse than none.
  seedHistory("alpha", clock);
  const service = new StateService({
    client: { request: vi.fn() } as never,
    history, streamers, getStreamers: () => ["alpha"], now: () => clock,
    ownerLabel: () => ({ label: "Rust Twitch Drops", game: null }),
  });
  expect(service.deriveLocal(["alpha"])[0].ownedByGame).toBeNull();
});

const kittenGift = (endsAt: number): GiftSub => ({
  id: "g1", tier: 1, product: "Alpha Sub",
  gifter: { login: "badbeard95", displayName: "BadBeard95" },
  target: { channelId: "42", login: "alpha", displayName: "Alpha" },
  endsAt,
});
const turboGift = (endsAt: number): GiftSub => ({
  id: "g2", tier: "Custom", product: "Twitch Turbo", gifter: null, target: null, endsAt,
});

/** A service whose gift list comes from a real cache behind a stub op. */
async function withGifts(initial: GiftSub[], responses: unknown[]) {
  let gifts = initial;
  const giftSubs = new GiftSubsCache({
    client: { request: vi.fn(async () => ({ giftSubs: gifts })) } as never,
    now: () => clock,
  });
  await giftSubs.refresh();
  const queue = [...responses];
  const service = new StateService({
    client: { request: vi.fn(async () => queue.shift()) } as never,
    history,
    streamers,
    getStreamers: () => ["alpha"],
    giftSubs,
    now: () => clock,
  });
  const setGifts = (next: GiftSub[]) => { gifts = next; };
  return { service, giftSubs, setGifts };
}

test("the snapshot carries every active gift, channel or not", async () => {
  const { service } = await withGifts(
    [kittenGift(clock + 1000), turboGift(clock + 1000)], [alpha(100)],
  );
  await service.refresh();
  expect(service.snapshot().giftSubs.map((g) => g.id)).toEqual(["g1", "g2"]);
});

test("each card carries the gift for its own channel", async () => {
  const { service } = await withGifts([kittenGift(clock + 1000)], [alpha(100)]);
  await service.refresh();
  expect(service.snapshot().streamers[0].giftSub?.id).toBe("g1");
});

test("a card with no gift reports null", async () => {
  const { service } = await withGifts([turboGift(clock + 1000)], [alpha(100)]);
  await service.refresh();
  expect(service.snapshot().streamers[0].giftSub).toBeNull();
});

test("a changed gift list is pushed without a state pass", async () => {
  // A new gift must reach an open dashboard at once, not on the next
  // 60s tick -- and must not cost a per-streamer GQL loop to get there.
  const { service, giftSubs, setGifts } = await withGifts([], [alpha(100)]);
  await service.refresh();
  const frames: unknown[] = [];
  service.on("change", (s) => frames.push(s));
  setGifts([kittenGift(clock + 1000)]);
  await giftSubs.refresh();
  expect(frames).toHaveLength(1);
  expect(service.snapshot().streamers[0].giftSub?.id).toBe("g1");
});

test("a changed gift list is not pushed before the first paint", async () => {
  // A frame here would carry an empty roster, which the dashboard reads
  // as a finished answer rather than "not loaded yet".
  const { service, giftSubs, setGifts } = await withGifts([], []);
  const frames: unknown[] = [];
  service.on("change", (s) => frames.push(s));
  setGifts([kittenGift(clock + 1000)]);
  await giftSubs.refresh();
  expect(frames).toHaveLength(0);
});

test("a gift expiring between polls is pushed by the next poll", async () => {
  const { service } = await withGifts([kittenGift(clock + 1000)], [alpha(100), alpha(100)]);
  await service.refresh();
  const frames: unknown[] = [];
  service.on("change", (s) => frames.push(s));
  clock += 1000;
  await service.refresh();
  expect(frames).toHaveLength(1);
  expect(service.snapshot().streamers[0].giftSub).toBeNull();
  expect(service.snapshot().giftSubs).toEqual([]);
});

// --- the miner's events carry the facts ---

test("a gain moves the balance at once, without asking Twitch", async () => {
  const { service, request } = make([alpha(100)]);
  await service.refresh();
  const changes = vi.fn();
  service.on("change", changes);
  service.ring("GAIN_FOR_WATCH", { ...gain("alpha", 10), balance: 110 });
  expect(service.snapshot().streamers[0].points).toBe(110);
  expect(changes).toHaveBeenCalledOnce();
  await new Promise((r) => setTimeout(r, 80));
  expect(request).toHaveBeenCalledOnce();
});

test("a gain lands in the point history", async () => {
  const { service } = make([alpha(100)]);
  await service.refresh();
  clock += 1000;
  service.ring("GAIN_FOR_WATCH", { ...gain("alpha", 10), balance: 110 });
  expect(history.latest("alpha")).toBe(110);
});

test("a gain lands in the point history with nobody watching", async () => {
  const { service } = make([]);
  service.ring("GAIN_FOR_WATCH", { ...gain("alpha", 10), balance: 110 });
  expect(history.latest("alpha")).toBe(110);
});

test("a gain updates what the card derives from the balance", async () => {
  const { service } = make([alpha(100)]);
  clock = 10_000;
  await service.refresh();
  clock += 60_000;
  service.ring("GAIN_FOR_WATCH", { ...gain("alpha", 25), balance: 125 });
  const card = service.snapshot().streamers[0];
  expect(card.gainedStream).toBe(25);
  expect(card.lastActivity?.type).toBe("GAIN_FOR_WATCH");
});

test("a gain leaves everything only a poll can know alone", async () => {
  const raw = alpha(100);
  Object.assign(raw.streamers[0], { multiplier: 1.2, claimPending: true, goal: null });
  const { service } = make([raw]);
  await service.refresh();
  service.ring("GAIN_FOR_WATCH", { ...gain("alpha", 10), balance: 110 });
  const card = service.snapshot().streamers[0];
  expect(card.multiplier).toBe(1.2);
  expect(card.displayName).toBe("Alpha");
  expect(card.liveSince).toBe(1000);
});

test("a gain with no balance still falls back to a refresh", async () => {
  vi.useFakeTimers();
  const { service, request } = make([alpha(100), alpha(110)]);
  await service.refresh();
  service.ring("GAIN_FOR_WATCH", gain("alpha", 10));
  await vi.advanceTimersByTimeAsync(200);
  expect(request).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});

test("a stale poll cannot put a balance back that an event moved on", async () => {
  // The poll was sent before the gain, so it answers with the old balance.
  // A follow-up pass has to correct the card, and the old figure must not
  // reach the history as a dip.
  const held = deferred<unknown>();
  const queue: unknown[] = [alpha(110)];
  const request = vi.fn(async () => (request.mock.calls.length === 1 ? held.promise : queue.shift()));
  const service = new StateService({
    client: { request } as never, history, streamers,
    getStreamers: () => ["alpha"], debounceMs: 1, now: () => clock,
  });
  const first = service.refresh();
  await tick();
  await tick();
  clock += 500;
  service.ring("GAIN_FOR_WATCH", { ...gain("alpha", 10), balance: 110 });
  held.resolve(alpha(100));
  await first;
  await new Promise((r) => setTimeout(r, 20));
  expect(history.seriesSince("alpha", 0).map((p) => p.balance)).toEqual([110]);
  expect(service.snapshot().streamers[0].points).toBe(110);
});

test("a channel configured with capitals keeps one point history", async () => {
  // The roster keeps a name as typed and the miner's events are lower-cased,
  // so the two have to land on the same series.
  const raw = alpha(100);
  raw.streamers[0].username = "Alpha";
  const { service } = make([raw], ["Alpha"]);
  await service.refresh();
  clock += 1000;
  service.ring("GAIN_FOR_WATCH", { ...gain("alpha", 10), balance: 110 });
  expect(history.latest("Alpha")).toBe(110);
  expect(history.latest("alpha")).toBeNull();
  expect(service.snapshot().streamers[0].points).toBe(110);
});

test("an error row says which part of the miner reported it", async () => {
  const { service } = make([alpha(100)]);
  await service.refresh();
  const events = vi.fn();
  service.on("event", events);
  service.ring("ERROR", { message: "boom", context: "Drops Claimer" });
  expect(events.mock.calls[0][0].context).toBe("Drops Claimer");
});

test("spending points moves the balance the same way", async () => {
  const { service, request } = make([alpha(100)]);
  await service.refresh();
  service.ring("POINTS_SPENT", { streamer: "alpha", balance: 40 });
  expect(service.snapshot().streamers[0].points).toBe(40);
  expect(request).toHaveBeenCalledOnce();
});

test("a claimed bonus clears the card's claim flag without a poll", async () => {
  const raw = alpha(100);
  Object.assign(raw.streamers[0], { claimPending: true });
  const { service, request } = make([raw]);
  await service.refresh();
  service.ring("BONUS_CLAIM", { streamer: "alpha" });
  await new Promise((r) => setTimeout(r, 80));
  expect(service.snapshot().streamers[0].claimPending).toBe(false);
  expect(request).toHaveBeenCalledOnce();
});

test("an announced watch slot moves the badge without a poll", async () => {
  const { service, request } = make([alpha(100)]);
  await service.refresh();
  service.ring("CHANGING_WATCH_SLOTS", { watching: ["alpha"] });
  await new Promise((r) => setTimeout(r, 80));
  expect(service.snapshot().streamers[0].watching).toBe(true);
  expect(request).toHaveBeenCalledOnce();
});

test("an event that only adds to the feed asks Twitch for nothing", async () => {
  const { service, request } = make([alpha(100)]);
  await service.refresh();
  service.ring("JOIN_RAID", { streamer: "alpha", message: "raid" });
  await new Promise((r) => setTimeout(r, 80));
  expect(request).toHaveBeenCalledOnce();
  expect(service.snapshot().streamers[0].lastActivity?.type).toBe("JOIN_RAID");
});

test("a watch streak milestone adds to the feed and asks Twitch for nothing", async () => {
  const { service, request } = make([alpha(100)]);
  await service.refresh();
  service.ring("WATCH_STREAK_MILESTONE_PROGRESS", { streamer: "alpha", message: "3/5" });
  await new Promise((r) => setTimeout(r, 80));
  expect(request).toHaveBeenCalledOnce();
  expect(service.snapshot().streamers[0].lastActivity?.type)
    .toBe("WATCH_STREAK_MILESTONE_PROGRESS");
});

test("a stream going live still refreshes, for the stream id only Twitch has", async () => {
  vi.useFakeTimers();
  const { service, request } = make([alpha(100, false), alpha(100)]);
  await service.refresh();
  service.ring("STREAMER_ONLINE", { streamer: "alpha" });
  await vi.advanceTimersByTimeAsync(200);
  expect(request).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});

test("an event type this side has never heard of refreshes to be safe", async () => {
  vi.useFakeTimers();
  const { service, request } = make([alpha(100), alpha(100)]);
  await service.refresh();
  service.ring("SOMETHING_NEW", { streamer: "alpha" });
  await vi.advanceTimersByTimeAsync(200);
  expect(request).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});

function withDrops(drops: object, roster = ["alpha"], responses: unknown[] = [alpha(100)]) {
  const queue = [...responses];
  const request = vi.fn(async () => queue.shift());
  const service = new StateService({
    client: { request } as never, history, streamers,
    getStreamers: () => roster, debounceMs: 50, now: () => clock, drops: drops as never,
  });
  return { service, request };
}

const moving = {
  id: "d1", name: "Crate", minutes: 21, required: 60, claimable: false,
  benefits: [], endsAt: null, linked: true, linkRequired: false, linkUrl: null,
};
const seenDrop = {
  id: "d1", name: "Crate", minutes: 21, required: 60, benefits: [], endsAt: null,
};

test("drop progress moves the badge at once, without asking Twitch", async () => {
  const observe = vi.fn(() => moving);
  const { service, request } = withDrops({
    resolve: async () => new Map([["alpha", { ...moving, minutes: 20 }]]), observe, forget: vi.fn(),
  });
  await service.refresh();
  service.ring("DROP_STATUS", { streamer: "alpha", drop: seenDrop });
  await new Promise((r) => setTimeout(r, 80));
  expect(observe).toHaveBeenCalledWith("alpha", seenDrop);
  expect(service.snapshot().streamers[0].drop?.minutes).toBe(21);
  expect(request).toHaveBeenCalledOnce();
});

test("drop progress reaches the cache with nobody watching", async () => {
  const observe = vi.fn(() => moving);
  const { service } = withDrops({ resolve: async () => new Map(), observe, forget: vi.fn() });
  service.ring("DROP_STATUS", { streamer: "alpha", drop: seenDrop });
  expect(observe).toHaveBeenCalledOnce();
});

test("drop progress stays out of the feed and the card's activity line", async () => {
  const { service } = withDrops({
    resolve: async () => new Map(), observe: () => moving, forget: vi.fn(),
  });
  await service.refresh();
  const events = vi.fn();
  service.on("event", events);
  service.ring("DROP_STATUS", { streamer: "alpha", message: "1/60", drop: seenDrop });
  expect(events).not.toHaveBeenCalled();
  expect(history.recentEvents(10)).toEqual([]);
});

test("a claim attempt forgets the drop and refreshes for the next one", async () => {
  vi.useFakeTimers();
  const forget = vi.fn();
  const { service, request } = withDrops(
    { resolve: async () => new Map(), observe: vi.fn(), forget }, ["alpha"], [alpha(100), alpha(100)],
  );
  await service.refresh();
  service.ring("DROP_CLAIM", { streamer: null, drop: seenDrop });
  await vi.advanceTimersByTimeAsync(200);
  expect(forget).toHaveBeenCalledWith("d1");
  expect(request).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});

// --- polling backs off while events carry the state ---

function polling(connected: () => boolean, responses: unknown[]) {
  const queue = [...responses];
  const request = vi.fn(async () => queue.shift() ?? alpha(100));
  const service = new StateService({
    client: { request } as never, history, streamers,
    getStreamers: () => ["alpha"], intervalMs: 60_000, clientsConnected: connected,
    now: () => clock,
  });
  return { service, request };
}

test("with the miner running and nobody watching, polls drop to the slow clock", async () => {
  vi.useFakeTimers();
  const { service, request } = polling(() => false, [alpha(100)]);
  service.minerRunning(true);
  await service.start();
  expect(request).toHaveBeenCalledOnce();
  for (let minute = 1; minute < 5; minute++) {
    clock += 60_000;
    await vi.advanceTimersByTimeAsync(60_000);
  }
  expect(request).toHaveBeenCalledOnce();
  clock += 60_000;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(request).toHaveBeenCalledTimes(2);
  service.stop();
  vi.useRealTimers();
});

test("a skipped poll still marks the miner session alive", async () => {
  vi.useFakeTimers();
  const { service } = polling(() => false, [alpha(100)]);
  history.openMinerSession(clock);
  service.minerRunning(true);
  await service.start();
  const beat = vi.spyOn(history, "beatMinerSession");
  clock += 60_000;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(beat).toHaveBeenCalledWith(clock);
  service.stop();
  vi.useRealTimers();
});

test("a stopped miner keeps the ordinary poll, since no events are coming", async () => {
  vi.useFakeTimers();
  const { service, request } = polling(() => false, [alpha(100)]);
  service.minerRunning(false);
  await service.start();
  clock += 60_000;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(request).toHaveBeenCalledTimes(2);
  service.stop();
  vi.useRealTimers();
});

test("an open dashboard keeps the ordinary poll, for what no event reports", async () => {
  vi.useFakeTimers();
  const { service, request } = polling(() => true, [alpha(100)]);
  service.minerRunning(true);
  await service.start();
  clock += 60_000;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(request).toHaveBeenCalledTimes(2);
  service.stop();
  vi.useRealTimers();
});

test("a failing poll is retried on the ordinary clock", async () => {
  vi.useFakeTimers();
  const { service, request } = polling(() => false, [new Error("x"), new Error("x")]);
  // The error objects resolve rather than throw through this queue, so
  // make the failure real.
  request.mockRejectedValue(new Error("down"));
  service.minerRunning(true);
  await service.start();
  clock += 60_000;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(request).toHaveBeenCalledTimes(2);
  service.stop();
  vi.useRealTimers();
});
