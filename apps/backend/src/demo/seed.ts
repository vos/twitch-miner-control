/**
 * Writes a complete data folder of simulated history, for `pnpm demo`, the
 * README screenshots and the test that boots the app.
 *
 * Everything goes through the app's own stores, so a schema change breaks
 * this at build time or in its test. The same `now` always gives the same
 * data: no clock and no randomness of its own.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig, Subscription } from "../config/schema.js";
import { DEFAULT_CONFIG, saveConfig } from "../config/store.js";
import { RETENTION_DAYS } from "../config/retention.js";
import { CampaignHistory } from "../db/campaignHistory.js";
import { DailyPoints } from "../db/dailyPoints.js";
import { History, type DropClaim } from "../db/history.js";
import { openDb, type Db } from "../db/schema.js";
import { Streamers } from "../db/streamers.js";
import { addDays, dayKey, dayStart } from "../insights/days.js";
import { rollupDays } from "../insights/rollup.js";
import { NOTIFY_KIND } from "../notify/catalogue.js";
import { NotifyStore } from "../notify/store.js";
import type { Campaign } from "../state/campaignCatalogue.js";
import { resolveCampaign } from "../state/dropState.js";
import type { GiftSub } from "../state/giftSubs.js";
import type { AccountLink } from "../state/inventory.js";
import {
  ACCOUNT, CAST, GIFTED_CHANNEL, GIFTER, WATCHING, avatar, channelId, login, type CastMember,
} from "./cast.js";
import {
  FOLLOWED, MINUTES_WATCHED, UNLINKED, pastActivity, pastCampaigns, runningCampaigns,
} from "./campaigns.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const TICK_MS = 5 * MINUTE_MS;
const HISTORY_DAYS = 300;
/** Events older than this are left out; only the monthly recap looks back that far. */
const EVENT_DAYS = 65;
/** Also what marks a folder as a demo folder. */
const WORLD_FILE = "world.json";

export interface WorldStreamer {
  channelId: string;
  displayName: string;
  avatarUrl: string;
  points: number;
  live: { streamId: string; startedAt: number } | null;
  multiplier: number | null;
  goal: { title: string; contributed: number; needed: number } | null;
  game: string;
  title: string;
  viewers: number;
  campaignIds: string[];
  /** Points for one watch interval. */
  gain: number;
}

/** What the scripts in python/demo answer from, in place of Twitch. */
export interface World {
  account: string;
  streamers: Record<string, WorldStreamer>;
  /** The logins holding the miner's watch slots. */
  watching: string[];
  giftSubs: GiftSub[];
  campaigns: Campaign[];
  /** Minutes watched so far, by campaign id. */
  progress: Record<string, number>;
  links: Record<string, AccountLink>;
  claims: DropClaim[];
  /** The live channels with drops, by game slug. */
  directory: Record<string, { login: string; channelId: string; viewers: number }[]>;
}

interface Stream {
  id: string;
  start: number;
  end: number;
  /** Five-minute steps the miner has watched it for. */
  watched: number;
  /** How much the miner favours it right now, on top of the channel's weight. */
  favour: number;
}

/** mulberry32: small, seeded, and good enough to look irregular. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const gainOf = (member: CastMember) => Math.round(10 * (member.multiplier ?? 1));
const bonusOf = (member: CastMember) => Math.round(50 * (member.multiplier ?? 1));

/** A balance the way the miner words it: 61.4k points. */
function balanceText(points: number): string {
  if (points < 1000) return `${points} points`;
  return `${Number((points / 1000).toFixed(2))}k points`;
}

export function seedDemo(dir: string, now: number): World {
  if (existsSync(dir) && readdirSync(dir).length > 0) {
    if (!existsSync(join(dir, WORLD_FILE))) {
      throw new Error(`${dir} is not a demo folder, so it was left alone`);
    }
    rmSync(dir, { recursive: true });
  }
  mkdirSync(dir, { recursive: true });
  // Marks the folder as the demo's before anything else is in it, so one that
  // was interrupted here can be replaced.
  writeJson(join(dir, WORLD_FILE), {});

  const campaigns = runningCampaigns(now);
  const db = reusingStatements(openDb(join(dir, "history.db")));
  try {
    return db.transaction(() => {
      const { points, live } = simulate(db, now);
      const claims = seedDrops(db, campaigns, now);
      seedInbox(db, campaigns, now);
      const world = buildWorld(campaigns, points, live, claims, now);
      saveConfig(join(dir, "config.json"), buildConfig(campaigns));
      writeJson(join(dir, "campaigns.json"), {
        campaigns,
        games: Object.fromEntries(Object.entries(FOLLOWED).map(([slug, everyDays]) =>
          [bySlug(campaigns, slug).game!.id, pastActivity(now, everyDays)])),
        // Fresh, so the app has no reason to fetch the real list.
        fetchedAt: now,
      });
      writeJson(join(dir, WORLD_FILE), world);
      return world;
    })();
  } finally {
    db.close();
  }
}

/**
 * The stores prepare a statement per call, which is fine at the app's pace
 * but most of the run time over months of simulated polls.
 */
function reusingStatements(db: Db): Db {
  const prepare = db.prepare.bind(db);
  const held = new Map<string, ReturnType<typeof prepare>>();
  db.prepare = ((sql: string) => {
    const statement = held.get(sql) ?? prepare(sql);
    held.set(sql, statement);
    return statement;
  }) as typeof db.prepare;
  return db;
}

const writeJson = (path: string, value: unknown) =>
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

function bySlug(campaigns: readonly Campaign[], slug: string): Campaign {
  const found = campaigns.find((c) => c.game?.slug === slug);
  if (found === undefined) throw new Error(`no demo campaign for ${slug}`);
  return found;
}

/**
 * Plays the months up to `now` in five-minute steps: streams start and end,
 * the miner watches two of them, and points follow from that. So balances,
 * charts, coverage and recaps agree with each other.
 */
function simulate(db: Db, now: number): { points: Map<string, number>; live: Map<string, Stream> } {
  const history = new History(db);
  const streamers = new Streamers(db);
  const random = seededRandom(20_261_214);
  const begin = now - HISTORY_DAYS * DAY_MS;
  // The app itself was down, so nothing is known about these stretches.
  const outages = [[212.5, 208.1], [141.3, 140.2], [71.2, 69.6], [33.4, 32.7], [16.3, 15.9], [2.7, 2.29]].map(([from, to]) =>
    ({ start: now - from! * DAY_MS, end: now - to! * DAY_MS }));
  // The app was watching, but the miner was stopped: in the evening, so that
  // the streams of that day are mined in part.
  const stopped = { start: now - 4.15 * DAY_MS, end: now - 4.07 * DAY_MS };
  const within = (ts: number, span: { start: number; end: number }) => ts >= span.start && ts < span.end;

  const cast = CAST.filter((m) => m.disabled !== true && m.extra !== true);
  const points = new Map(CAST.map((m) => [login(m.name), m.startPoints]));
  const live = new Map<string, Stream>();
  const streams = new Map<string, Stream[]>();
  let nextStreamId = 41_800_000_000;

  for (const member of cast) {
    // A subscription's channels have only been around as long as its campaign.
    const since = member.via === undefined ? begin : now - 4 * DAY_MS;
    const currentStart = member.liveFor === null ? now : now - member.liveFor * HOUR_MS;
    const list: Stream[] = [];
    for (let day = dayKey(since); day <= dayKey(now); day = addDays(day, 1)) {
      const midnight = dayStart(day);
      // Nobody skips lately: the views of the last days would look broken.
      const skipped = random() < 0.12 && midnight < now - 14 * DAY_MS;
      const start = midnight + (member.hour + random() * 1.4 - 0.7) * HOUR_MS;
      const end = start + member.hours * (0.7 + random() * 0.6) * HOUR_MS;
      if (skipped || !member.days.includes(new Date(midnight).getDay())) continue;
      if (start < since || end > currentStart - 2 * HOUR_MS) continue;
      if (outages.some((o) => start < o.end && end > o.start)) continue;
      const previous = list.at(-1);
      if (previous !== undefined && start < previous.end + HOUR_MS) continue;
      list.push({ id: String(nextStreamId++), start: Math.round(start), end: Math.round(end), watched: 0, favour: 0 });
    }
    if (member.liveFor !== null) {
      const current = {
        id: String(nextStreamId++), start: Math.round(currentStart), end: Infinity,
        watched: 0, favour: 0,
      };
      list.push(current);
      live.set(login(member.name), current);
    }
    streams.set(login(member.name), list);
    streamers.see(login(member.name), Math.round(since), member.name);
  }

  // Snapshots are kept for the days the app itself keeps them for. The ones
  // before go straight to the daily totals they would have been rolled into.
  const snapshotsFrom = dayStart(dayKey(now - (RETENTION_DAYS - 1) * DAY_MS));
  const daily = new DailyPoints(db);
  const totals = new Map<string, Map<string, number>>();
  const snapshot = (member: CastMember, ts: number) =>
    history.recordPoints(login(member.name), points.get(login(member.name))!, ts);

  const eventsFrom = now - EVENT_DAYS * DAY_MS;
  const event = (type: string, ts: number, member: CastMember, message: string, earned?: number) => {
    if (ts < eventsFrom || ts > now) return;
    history.recordEvent(type, ts, { streamer: login(member.name), message, earned });
  };
  const label = (member: CastMember) =>
    `${member.name} (${balanceText(points.get(login(member.name))!)})`;
  const gain = (type: string, ts: number, member: CastMember, amount: number) => {
    if (ts > now) return;
    const name = login(member.name);
    points.set(name, points.get(name)! + amount);
    if (ts >= snapshotsFrom) {
      snapshot(member, ts);
    } else {
      const day = totals.get(dayKey(ts)) ?? new Map<string, number>();
      totals.set(dayKey(ts), day.set(name, (day.get(name) ?? 0) + amount));
    }
    event(type, ts, member, `🚀  +${amount} → ${label(member)}`, amount);
  };

  const open = new Map<string, Stream>();
  /** A stream's pull on the miner: its watch streak first, then taste, which drifts. */
  const pull = (member: CastMember, tick: number) => {
    const stream = open.get(login(member.name))!;
    if (tick > now - 15 * MINUTE_MS && WATCHING.includes(member.name)) return 200;
    if (stream.watched < 4) return 100;
    return member.weight + stream.favour;
  };
  let mining = false;
  let opened = false;
  let step = 0;
  for (let tick = now - Math.floor((now - begin) / TICK_MS) * TICK_MS; tick <= now; tick += TICK_MS) {
    step += 1;
    if (!opened && tick >= snapshotsFrom) {
      for (const member of cast) snapshot(member, tick);
      opened = true;
    }
    const down = outages.some((o) => within(tick, o));
    const shouldMine = !down && !within(tick, stopped);
    if (mining && !shouldMine) history.closeMinerSession(tick);
    if (!mining && shouldMine) history.openMinerSession(tick);
    mining = shouldMine;
    if (down) continue;
    history.observe(tick);
    if (mining) history.beatMinerSession(tick);

    for (const member of cast) {
      const name = login(member.name);
      const current = open.get(name);
      if (current !== undefined && current.end <= tick) {
        history.closeStreamerSessionsExcept(name, null, current.end);
        event("STREAMER_OFFLINE", current.end, member, `😴  ${label(member)} is Offline!`);
        open.delete(name);
      }
      const next = streams.get(name)![0];
      if (next !== undefined && next.start <= tick) {
        streams.get(name)!.shift();
        history.openStreamerSession(name, next.id, next.start, points.get(name)!);
        event("STREAMER_ONLINE", next.start, member, `🥳  ${label(member)} is Online!`);
        open.set(name, next);
      }
    }
    if (step % 18 === 0) for (const stream of open.values()) stream.favour = random() * 5;
    if (!mining) continue;

    const slots = cast
      .filter((m) => open.has(login(m.name)))
      .sort((a, b) => pull(b, tick) - pull(a, tick))
      .slice(0, 2);
    slots.forEach((member, slot) => {
      const stream = open.get(login(member.name))!;
      const intervals = stream.watched += 1;
      // Two slots' events never share a second, and all fall in this step.
      const at = tick + slot * 40_000 + Math.floor(random() * 30_000);
      gain("GAIN_FOR_WATCH", at, member, gainOf(member));
      // Always for the streams on now, so the latest activity shows one.
      if (intervals === 2 && (random() < 0.6 || stream.end === Infinity)) {
        gain("GAIN_FOR_WATCH_STREAK", at + 100_000, member, 300 + 50 * Math.floor(random() * 4));
      }
      if (intervals % 3 === 0) {
        event("BONUS_CLAIM", at + 150_000, member, `🎁  Claiming the bonus for ${label(member)}!`);
        gain("GAIN_FOR_CLAIM", at + 151_000, member, bonusOf(member));
      }
      if (random() < 0.004) {
        const target = cast[Math.floor(random() * cast.length)]!;
        if (target !== member) {
          event("JOIN_RAID", at + 200_000, member, `🎭  Joining raid from ${label(member)} to ${target.name}!`);
          gain("GAIN_FOR_RAID", at + 201_000, member, 250);
        }
      }
    });
  }

  for (const member of cast) {
    streamers.see(login(member.name), now, member.name);
    streamers.putProfile(login(member.name), avatar(member), now);
  }
  for (const [day, earned] of totals) daily.write(day, earned);
  rollupDays({ history, daily }, now);
  return { points, live };
}

/** Records the claims and finished campaigns that MINUTES_WATCHED implies. */
function seedDrops(db: Db, campaigns: readonly Campaign[], now: number): DropClaim[] {
  const store = new CampaignHistory(db);
  const history = new History(db);
  const claims: DropClaim[] = [];
  const watched = new Set(CAST.filter((m) => WATCHING.includes(m.name)).map((m) => m.via));
  for (const campaign of [...pastCampaigns(now), ...campaigns]) {
    const minutes = MINUTES_WATCHED[campaign.game!.slug];
    if (minutes === undefined) continue;
    const until = Math.min(campaign.endsAt!, now);
    const earned = campaign.drops.filter((d) => d.requiredSubs === 0 && d.requiredMinutes <= minutes);
    // Spread over the campaign's run so far. The last one was a few hours ago,
    // or as long ago as the minutes since then if it is being watched now.
    const last = watched.has(campaign.game!.slug)
      ? now - (minutes - (earned.at(-1)?.requiredMinutes ?? 0)) * MINUTE_MS
      : until - 5 * HOUR_MS - claims.length * 23 * MINUTE_MS;
    const step = (until - campaign.startsAt!) / (earned.length + 1);
    const own = earned.map((drop, i) => ({
      id: `demo-claim-${drop.id}`,
      name: drop.benefits[0]!.name,
      campaignId: campaign.id,
      earnedAt: Math.round(last - (earned.length - 1 - i) * step),
    }));
    claims.push(...own);
    earned.forEach((drop, i) => {
      const ts = own[i]!.earnedAt;
      if (ts < now - EVENT_DAYS * DAY_MS) return;
      history.recordEvent("DROP_CLAIM", ts, {
        message: `📦  Claiming drop "${drop.name}" ${drop.requiredMinutes}/${drop.requiredMinutes}`,
      });
    });
    const progress = Object.fromEntries(campaign.drops.filter((d) => d.requiredSubs === 0).map((d) => [
      d.id,
      {
        minutes: Math.min(minutes, d.requiredMinutes), claimed: d.requiredMinutes <= minutes,
        instanceId: null, preconditionsMet: true,
      },
    ]));
    store.record(resolveCampaign(campaign, {
      progress: { [campaign.id]: progress },
      earned: {},
      links: { [campaign.id]: { linked: true, required: false, url: null } },
      fetchedAt: now,
      available: true,
    }), until);
  }
  history.recordClaims(claims);
  return claims;
}

function seedInbox(db: Db, campaigns: readonly Campaign[], now: number): void {
  const store = new NotifyStore(db);
  const dropLink = (c: Campaign) => `/?open=drops&campaign=${c.id}`;
  const rust = bySlug(campaigns, "rust");
  const finals = bySlug(campaigns, "the-finals");
  const onceHuman = bySlug(campaigns, "once-human");
  const marvel = bySlug(campaigns, "marvel-rivals");
  const warframe = bySlug(campaigns, "warframe");
  const rows = [
    { ago: 9.6 * DAY_MS, kind: NOTIFY_KIND.MINER_CRASHED, title: "Miner crashed",
      body: "The miner exited unexpectedly and is being restarted.", link: "/?open=logs" },
    { ago: 9.2 * DAY_MS, kind: NOTIFY_KIND.MINER_RECOVERED, title: "Miner running again",
      body: "It recovered after a crash.", link: "/?open=dashboard" },
    { ago: 5.1 * DAY_MS, kind: NOTIFY_KIND.GIFT_RECEIVED, title: "Gift sub received",
      body: `🎁  Tier-1 Gift Sub from ${GIFTER} for CaptainBramble`, link: "/?open=dashboard" },
    { ago: 4 * DAY_MS, kind: NOTIFY_KIND.CAMPAIGN_NEW, title: "New campaign",
      body: `"${rust.name}" for Rust was subscribed automatically.`, link: dropLink(rust) },
    { ago: 1.3 * DAY_MS, kind: NOTIFY_KIND.CAMPAIGN_NEW, title: "New campaign",
      body: `"${warframe.name}" for Warframe was subscribed automatically.`, link: dropLink(warframe) },
    { ago: 7 * HOUR_MS, kind: NOTIFY_KIND.CAMPAIGN_ENDING_SOON, title: "Campaign ending soon",
      body: `"${finals.name}" ends soon with drops still unclaimed.`, link: dropLink(finals) },
    { ago: 4.9 * HOUR_MS, kind: NOTIFY_KIND.CAMPAIGN_COMPLETED, title: "Campaign complete",
      body: `Every drop in "${onceHuman.name}" for Once Human is collected.`, link: dropLink(onceHuman) },
    { ago: 12 * MINUTE_MS, kind: NOTIFY_KIND.DROP_CLAIMED, title: "Drop claimed",
      body: marvel.drops[1]!.benefits[0]!.name, link: dropLink(marvel) },
  ];
  for (const { ago, ...row } of rows) {
    store.addInbox({ ...row, ts: Math.round(now - ago), streamer: null });
  }
  // Already announced above, so the watchers do not repeat them at boot.
  for (const key of [
    `campaign.completed:${onceHuman.id}`, `campaign.endingSoon:${finals.id}`,
    `campaign.new:${rust.id}`, `campaign.new:${warframe.id}`,
  ]) store.markSeen(key, now);
}

function buildConfig(campaigns: readonly Campaign[]): AppConfig {
  const subscription = (slug: string, rank: number): Subscription => {
    const campaign = bySlug(campaigns, slug);
    return {
      id: `demo-${slug}`, targetId: campaign.id, label: campaign.name, poolSize: 2, rank,
      ...(slug in FOLLOWED && { viaGame: campaign.game!.id }),
    };
  };
  const subscriptions = ["marvel-rivals", "rust", "warframe"].map(subscription);
  // The schema builds its boolean settings from a list, which hides them from
  // the type; saveConfig still validates every one.
  type Settings = AppConfig["defaults"];
  const settings: Record<string, Settings> = {
    captainbramble: { makePredictions: true, bet: { strategy: "SMART", percentage: 5, maxPoints: 20_000 } } as Settings,
    glitchmarmot: { followRaid: false, chat: "ALWAYS" } as Settings,
    quartzparade: { communityGoals: true, pointsLimit: 100_000 } as Settings,
  };
  return {
    ...DEFAULT_CONFIG,
    username: ACCOUNT,
    miner: { priority: ["DROPS", "STREAK", "ORDER"] },
    defaults: {
      makePredictions: false, followRaid: true, claimDrops: "LINKED", claimMoments: true,
      watchStreak: true, communityGoals: false, chat: "ONLINE",
    } as Settings,
    // Hand-added channels first, then each subscription's in rank order:
    // the order the drops engine writes, so its first pass changes nothing.
    streamers: CAST.filter((m) => m.extra !== true).map((m) => ({
      username: login(m.name),
      enabled: m.disabled !== true,
      settings: settings[login(m.name)] ?? {},
      ...(m.via !== undefined && { ownedBy: `demo-${m.via}` }),
    })),
    subscriptions,
    followedGames: Object.keys(FOLLOWED).map((slug) => {
      const game = bySlug(campaigns, slug).game!;
      return {
        id: game.id, name: game.displayName, slug: game.slug,
        boxArtUrl: game.boxArtUrl ?? null, poolSize: 2, skipped: [],
      };
    }),
  };
}

function buildWorld(
  campaigns: Campaign[],
  points: Map<string, number>,
  live: Map<string, Stream>,
  claims: DropClaim[],
  now: number,
): World {
  const extraStream = (m: CastMember) => m.extra === true && m.liveFor !== null
    ? { streamId: channelId(`${m.name}-stream`), startedAt: Math.round(now - m.liveFor * HOUR_MS) }
    : null;
  const streamers = Object.fromEntries(CAST.map((m): [string, WorldStreamer] => {
    const stream = live.get(login(m.name));
    return [login(m.name), {
      channelId: channelId(m.name),
      displayName: m.name,
      avatarUrl: avatar(m),
      points: points.get(login(m.name))!,
      live: stream === undefined ? extraStream(m) : { streamId: stream.id, startedAt: stream.start },
      multiplier: m.multiplier,
      goal: m.goal ?? null,
      game: m.game,
      title: m.title,
      viewers: m.viewers,
      campaignIds: m.extra === true
        ? campaigns.map((c) => c.id)
        : (m.campaigns ?? []).map((slug) => bySlug(campaigns, slug).id),
      gain: gainOf(m),
    }];
  }));
  const extras = CAST.filter((m) => m.extra === true);
  const directory = Object.fromEntries(campaigns.map((c) => {
    const slug = c.game!.slug;
    const listed = [...CAST.filter((m) => m.liveFor !== null && m.campaigns?.includes(slug)), ...extras];
    return [slug, listed.map((m) => ({
      login: login(m.name), channelId: channelId(m.name), viewers: m.viewers,
    }))];
  }));
  const gift = (id: string, target: string, days: number, gifter: string | null): GiftSub => ({
    id, tier: 1, product: `${target} Sub`,
    gifter: gifter === null ? null : { login: login(gifter), displayName: gifter },
    target: { channelId: channelId(target), login: login(target), displayName: target },
    endsAt: Math.round(now + days * DAY_MS),
  });
  return {
    account: ACCOUNT,
    streamers,
    watching: WATCHING.map(login),
    giftSubs: [
      gift("demo-gift-1", "CaptainBramble", 24.9, GIFTER),
      gift("demo-gift-2", "GlitchMarmot", 11.4, null),
      gift("demo-gift-3", GIFTED_CHANNEL, 2.6, GIFTER),
    ],
    campaigns,
    progress: Object.fromEntries(campaigns
      .filter((c) => MINUTES_WATCHED[c.game!.slug] !== undefined)
      .map((c) => [c.id, MINUTES_WATCHED[c.game!.slug]!])),
    links: Object.fromEntries(campaigns.map((c) => {
      const url = UNLINKED[c.game!.slug];
      return [c.id, { linked: url === undefined, required: url !== undefined, url: url ?? null }];
    })),
    claims: claims.filter((claim) => campaigns.some((c) => c.id === claim.campaignId)),
    directory,
  };
}
