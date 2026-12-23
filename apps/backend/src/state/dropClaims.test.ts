import { EventEmitter } from "node:events";
import { beforeEach, expect, test, vi } from "vitest";
import { History } from "../db/history.js";
import { openDb } from "../db/schema.js";
import {
  CLAIM_VERIFY_DELAY_MS, syncClaims, verifyClaimAttempts, withClaimTimes,
} from "./dropClaims.js";
import type { DropStatus, ResolvedCampaign } from "./dropState.js";

const claim = (id: string) => ({ id, name: `Reward ${id}`, campaignId: "c1", earnedAt: 1 });

let history: History;
beforeEach(() => {
  history = new History(openDb(":memory:"));
});

test("the first sync records the backlog silently", () => {
  // Twitch answers with every reward ever earned, none of them news.
  const publish = vi.fn();
  syncClaims({ history, notifier: { publish } }, [claim("a"), claim("b")]);
  expect(publish).not.toHaveBeenCalled();
  expect(history.countClaims(0, 10)).toBe(2);
});

test("a claim new since the last sync is announced by its reward", () => {
  const publish = vi.fn();
  syncClaims({ history, notifier: { publish } }, [claim("a")]);
  syncClaims({ history, notifier: { publish } }, [claim("a"), claim("b")]);
  expect(publish.mock.calls.map(([n]) => [n.kind, n.title, n.body, n.link])).toEqual([
    ["drop.claimed", "Drop claimed", "Reward b", "/?open=drops"],
  ]);
});

test("the same claim is never announced twice", () => {
  const publish = vi.fn();
  syncClaims({ history, notifier: { publish } }, [claim("a")]);
  syncClaims({ history, notifier: { publish } }, [claim("a"), claim("b")]);
  syncClaims({ history, notifier: { publish } }, [claim("a"), claim("b")]);
  expect(publish).toHaveBeenCalledOnce();
});

test("a claim attempt rereads the inventory once the claim has had time to land", async () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => {});
  const stateService = new EventEmitter();
  verifyClaimAttempts({ stateService, inventory: { refresh } });
  stateService.emit("event", { type: "DROP_CLAIM" });
  await vi.advanceTimersByTimeAsync(CLAIM_VERIFY_DELAY_MS - 1);
  expect(refresh).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(refresh).toHaveBeenCalledOnce();
  vi.useRealTimers();
});

test("a burst of attempts rereads the inventory once", async () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => {});
  const stateService = new EventEmitter();
  verifyClaimAttempts({ stateService, inventory: { refresh } });
  stateService.emit("event", { type: "DROP_CLAIM" });
  stateService.emit("event", { type: "DROP_CLAIM" });
  await vi.advanceTimersByTimeAsync(CLAIM_VERIFY_DELAY_MS);
  expect(refresh).toHaveBeenCalledOnce();
  vi.useRealTimers();
});

test("other events leave the inventory alone", async () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => {});
  const stateService = new EventEmitter();
  verifyClaimAttempts({ stateService, inventory: { refresh } });
  stateService.emit("event", { type: "GAIN_FOR_WATCH" });
  await vi.advanceTimersByTimeAsync(CLAIM_VERIFY_DELAY_MS);
  expect(refresh).not.toHaveBeenCalled();
  vi.useRealTimers();
});

// --- claim times ---

const resolved = (
  drops: { id: string; status: DropStatus; rewards: string[] }[],
): ResolvedCampaign => ({
  id: "c1", name: "Campaign", game: null, owner: null, startsAt: 1, endsAt: 2,
  status: "partial", complete: false, accountLink: null,
  drops: drops.map(({ id, status, rewards }) => ({
    id, status, name: id, minutes: 0, requiredMinutes: 60, subOnly: false,
    startsAt: null, endsAt: null,
    benefits: rewards.map((name) => ({ name, imageUrl: null })),
  })),
});

const earned = (name: string, earnedAt: number, campaignId = "c1") =>
  ({ id: `${campaignId}-${name}-${earnedAt}`, name, campaignId, earnedAt });

const times = (campaign: ResolvedCampaign, claims: ReturnType<typeof earned>[]) => {
  const [out] = withClaimTimes([campaign], claims);
  return { last: out.lastClaimAt, drops: out.drops.map((d) => d.claimedAt) };
};

test("each claimed drop gets its reward's time, and the campaign the latest", () => {
  const campaign = resolved([
    { id: "a", status: "claimed", rewards: ["Hat"] },
    { id: "b", status: "claimed", rewards: ["Boots", "Gloves"] },
    { id: "c", status: "in-progress", rewards: ["Cape"] },
  ]);
  expect(times(campaign, [earned("Hat", 10), earned("Boots", 20), earned("Gloves", 21)]))
    .toEqual({ last: 21, drops: [10, 21, null] });
});

test("a reward of the same name in another campaign does not count", () => {
  const campaign = resolved([{ id: "a", status: "claimed", rewards: ["Hat"] }]);
  expect(times(campaign, [earned("Hat", 10, "other")])).toEqual({ last: null, drops: [null] });
});

test("two claimed drops awarding the same reward get no time of their own", () => {
  // Claims carry the reward's name, not the drop's id: which drop each
  // came from is unknown, but the campaign's latest is not.
  const campaign = resolved([
    { id: "a", status: "claimed", rewards: ["Crate"] },
    { id: "b", status: "claimed", rewards: ["Crate"] },
  ]);
  expect(times(campaign, [earned("Crate", 10), earned("Crate", 20)]))
    .toEqual({ last: 20, drops: [null, null] });
});

test("a sub reward earned later does not move when watching finished", () => {
  const campaign = resolved([
    { id: "a", status: "claimed", rewards: ["Hat"] },
    { id: "sub", status: "unobtainable", rewards: ["Sub Hat"] },
  ]);
  expect(times(campaign, [earned("Hat", 10), earned("Sub Hat", 99)]))
    .toEqual({ last: 10, drops: [10, null] });
});
