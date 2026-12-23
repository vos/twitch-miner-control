import { expect, test } from "vitest";
import {
  campaignCounts, countLabel, dropsLastRan, followSummary, idleActivity, rhythmLabel,
  skippedCampaigns, viaGameName,
} from "./followedGames.js";

const NOW = 10_000;
const c = (id: string, gameId: string | null, endsAt: number | null = NOW + 1, startsAt = 1) => ({
  id, name: id,
  game: gameId === null ? null : { id: gameId, slug: gameId, displayName: `Game ${gameId}` },
  startsAt, endsAt, drops: [], status: "untouched", complete: false,
}) as never;

test("campaignCounts tells a game's running campaigns from its scheduled ones", () => {
  const campaigns = [
    c("running", "g1"), c("ended", "g1", NOW), c("scheduled", "g1", NOW + 9, NOW + 1),
    c("opening now", "g1", NOW + 9, NOW), c("other game", "g2"),
  ];
  expect(campaignCounts("g1", campaigns, NOW)).toEqual({ running: 2, scheduled: 1 });
});

test("countLabel names only what there is", () => {
  expect(countLabel({ running: 1, scheduled: 0 })).toBe("1 campaign running");
  expect(countLabel({ running: 2, scheduled: 1 })).toBe("2 campaigns running, 1 scheduled");
  expect(countLabel({ running: 0, scheduled: 1 })).toBe("1 campaign scheduled");
  expect(countLabel({ running: 0, scheduled: 2 })).toBe("2 campaigns scheduled");
  expect(countLabel({ running: 0, scheduled: 0 })).toBeNull();
});

test("followSummary says what following did", () => {
  const rust = { id: "1", name: "Rust", slug: "rust", boxArtUrl: null };
  expect(followSummary({ added: [rust], alreadyFollowed: [], notFound: [] }, 2, { running: 2, scheduled: 0 }))
    .toBe("Following Rust · 2 campaigns subscribed");
  expect(followSummary({ added: [rust, { ...rust, id: "2" }], alreadyFollowed: [], notFound: ["9"] }, 0, { running: 0, scheduled: 0 }))
    .toBe("Following 2 games · no campaigns running right now · 1 not found on Twitch");
  expect(followSummary({ added: [], alreadyFollowed: ["1"], notFound: [] }, 0, { running: 0, scheduled: 0 }))
    .toBe("Already following");
});

test("followSummary tells running campaigns with nothing to add from none running", () => {
  // Already collected, not earned by watching, or subscribed by hand: they
  // run, but following adds nothing -- which is not "none running".
  const rust = { id: "1", name: "Rust", slug: "rust", boxArtUrl: null };
  expect(followSummary({ added: [rust], alreadyFollowed: [], notFound: [] }, 0, { running: 2, scheduled: 0 }))
    .toBe("Following Rust · 2 campaigns running, none left to subscribe to");
  expect(followSummary({ added: [rust], alreadyFollowed: [], notFound: [] }, 0, { running: 1, scheduled: 0 }))
    .toBe("Following Rust · 1 campaign running, none left to subscribe to");
  expect(followSummary({ added: [rust], alreadyFollowed: [], notFound: [] }, 0, { running: 0, scheduled: 1 }))
    .toBe("Following Rust · 1 campaign scheduled, none left to subscribe to");
});

test("viaGameName prefers the followed game, then the catalogue", () => {
  const followed = [{ id: "g1", name: "ELDEN RING", slug: "", boxArtUrl: null, poolSize: 3, skipped: [] }];
  expect(viaGameName("g1", followed, [])).toBe("ELDEN RING");
  expect(viaGameName("g2", followed, [c("a", "g2")])).toBe("Game g2");
  expect(viaGameName("g3", followed, [])).toBeNull();
});

test("skippedCampaigns lists what a followed game skipped and could still collect", () => {
  const followed = [{
    id: "g1", name: "ELDEN RING", slug: "", boxArtUrl: null, poolSize: 3,
    skipped: ["live", "ended", "done", "subbed", "gone"],
  }];
  const campaigns = [
    c("live", "g1"),
    c("ended", "g1", NOW),
    { ...(c("done", "g1") as object), complete: true },
    c("subbed", "g1"),
  ] as never[];
  const out = skippedCampaigns(followed, campaigns, [{ targetId: "subbed" }], NOW);
  // Ended and complete campaigns are skipped for good, a subscribed one is
  // already being collected, and one gone from the catalogue has no name.
  expect(out.map((s) => [s.game.id, s.campaign.id])).toEqual([["g1", "live"]]);
});

const DAY = 86_400_000;

test("rhythmLabel says how often in the unit that reads best", () => {
  expect(rhythmLabel(1)).toBe("almost daily");
  expect(rhythmLabel(3)).toBe("usually every ~3 days");
  expect(rhythmLabel(7)).toBe("usually weekly");
  expect(rhythmLabel(14)).toBe("usually every ~2 weeks");
  expect(rhythmLabel(60)).toBe("usually every ~2 months");
});

test("idleActivity says when a game between campaigns last ran, and how often", () => {
  expect(idleActivity({ lastEndedAt: NOW - 21 * DAY, everyDays: 14 }, NOW))
    .toBe("last ran 21d ago · usually every ~2 weeks");
});

test("idleActivity leaves out what the tracker does not know", () => {
  // No rhythm is the honest answer for an irregular game, and a game the
  // tracker never saw has nothing to say at all.
  expect(idleActivity({ lastEndedAt: NOW - 21 * DAY, everyDays: null }, NOW))
    .toBe("last ran 21d ago");
  expect(idleActivity({ lastEndedAt: null, everyDays: null }, NOW)).toBeNull();
  expect(idleActivity(undefined, NOW)).toBeNull();
});

test("dropsLastRan labels a search result's last campaign", () => {
  expect(dropsLastRan(NOW - 3 * DAY, NOW)).toBe("drops last ran 3d ago");
  expect(dropsLastRan(null, NOW)).toBeNull();
  expect(dropsLastRan(undefined, NOW)).toBeNull();
});
