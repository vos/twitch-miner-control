import { z } from "zod";

/** Mirrors miner_config.ALLOWED_SETTINGS. Keep both in sync. */
export const BOOL_SETTINGS = [
  "makePredictions", "followRaid", "claimMoments",
  "watchStreak", "communityGoals", "weeklyRewards",
] as const;

/**
 * Upstream's DropsMode, by name. LINKED is what the miner does with an
 * unset value: a campaign that needs a game account link progresses only
 * once it is in place.
 */
export const DROPS_MODES = ["NONE", "LINKED", "ALL"] as const;
export type DropsMode = (typeof DROPS_MODES)[number];

/**
 * Upstream also takes a bool for claim_drops and maps it onto the enum
 * itself (StreamerSettings.__init__); a config written before the enum
 * existed holds one. Read the same way, written back as the name.
 */
const claimDropsSchema = z.union([
  z.enum(DROPS_MODES),
  z.boolean().transform((on): DropsMode => (on ? "LINKED" : "NONE")),
]);

/**
 * How the miner simulates the player, onto HLSSettings.watch_all_segments
 * (see miner_config.HLS_MODES). OFF skips HLS playback altogether; DROPS,
 * upstream's default, fetches every segment only while a drop can be
 * progressed there, since that costs about ten times the requests.
 */
export const HLS_MODES = ["OFF", "DROPS", "ALL_SEGMENTS", "LAST_SEGMENT"] as const;

export const TO_PYTHON: Record<string, string> = {
  makePredictions: "make_predictions",
  followRaid: "follow_raid",
  claimDrops: "claim_drops",
  claimMoments: "claim_moments",
  watchStreak: "watch_streak",
  communityGoals: "community_goals",
  weeklyRewards: "weekly_rewards",
  pointsLimit: "points_limit",
  chat: "chat",
  bet: "bet",
  simulateHlsPlayback: "simulate_hls_playback",
};

/**
 * Key renames *inside* the nested settings objects, keyed by the camelCase
 * name of the object itself. A flat one-level rename would leave these
 * untouched and hand Python a dict whose inner keys StreamerSettings
 * rejects -- which is why the mappers below recurse.
 */
export const NESTED_TO_PYTHON: Record<string, Record<string, string>> = {
  bet: {
    strategy: "strategy",
    percentage: "percentage",
    percentageGap: "percentage_gap",
    maxPoints: "max_points",
    minimumPoints: "minimum_points",
    stealthMode: "stealth_mode",
    delay: "delay",
    delayMode: "delay_mode",
    filterCondition: "filter_condition",
  },
  filterCondition: { by: "by", where: "where", value: "value" },
};

export const OUTCOME_KEYS = [
  "percentage_users", "odds_percentage", "odds",
  "top_points", "total_users", "total_points",
  "decision_users", "decision_points",
] as const;

export const STRATEGIES = [
  "MOST_VOTED", "HIGH_ODDS", "PERCENTAGE", "SMART_MONEY", "SMART",
  "NUMBER_1", "NUMBER_2", "NUMBER_3", "NUMBER_4",
  "NUMBER_5", "NUMBER_6", "NUMBER_7", "NUMBER_8",
  "NUMBER_9", "NUMBER_10",
] as const;

const filterConditionSchema = z
  .object({
    by: z.enum(OUTCOME_KEYS),
    where: z.enum(["GT", "LT", "GTE", "LTE"]),
    value: z.number(),
  })
  .strict();

const betSchema = z
  .object({
    strategy: z.enum(STRATEGIES).optional(),
    percentage: z.number().int().min(0).max(100).optional(),
    percentageGap: z.number().int().min(0).max(100).optional(),
    maxPoints: z.number().int().nonnegative().optional(),
    minimumPoints: z.number().int().nonnegative().optional(),
    stealthMode: z.boolean().optional(),
    delay: z.number().nonnegative().optional(),
    delayMode: z.enum(["FROM_START", "FROM_END", "PERCENTAGE"]).optional(),
    filterCondition: filterConditionSchema.optional(),
  })
  .strict();

const settingsSchema = z
  .object({
    ...Object.fromEntries(BOOL_SETTINGS.map((k) => [k, z.boolean().optional()])),
    claimDrops: claimDropsSchema.optional(),
    pointsLimit: z.union([z.literal(false), z.number().int().positive()]).optional(),
    chat: z.enum(["ALWAYS", "NEVER", "ONLINE", "OFFLINE"]).optional(),
    bet: betSchema.optional(),
    simulateHlsPlayback: z.enum(HLS_MODES).optional(),
  })
  .strict();

/** Twitch login rules: 4-25 chars, letters/digits/underscore. */
export const usernameSchema = z.string().regex(/^[a-zA-Z0-9_]{4,25}$/);

/**
 * The account username, which is allowed to be *unset* on a fresh install.
 *
 * `DEFAULT_CONFIG` (config/store.ts) is what `loadConfig()` returns before
 * `config.json` exists, and the UI's first run reads that object, edits it
 * and writes it straight back. Requiring a real Twitch login here made the
 * value the API hands out a value the API refuses to take back: PUT
 * /api/config answered the untouched defaults with a 400, so a fresh
 * install could not be configured through the UI at all. The empty string
 * is therefore a legitimate stored state meaning "no Twitch account chosen
 * yet" -- `/api/status` reports `loginRequired` for it, and index.ts
 * refuses to start the miner without it. Streamer usernames keep the
 * strict rule: there is no such thing as an unnamed streamer.
 */
export const accountUsernameSchema = z.union([z.literal(""), usernameSchema]);

export const PRIORITIES = [
  "ORDER", "STREAK", "DROPS", "DROPS_ENDING_SOONEST",
  "DROPS_MOST_COMPLETE", "SUBSCRIBED", "POINTS_ASCENDING", "POINTS_DESCENDING",
  "WATCH_SESSION", "WEEKLY_REWARDS",
] as const;

/**
 * Weekly rewards and watch streak recovery: both watch a clip, then a VOD,
 * tuned by the same upstream dataclass. Field names are that dataclass's,
 * not example.py's (which are wrong).
 */
const clipVodWatcherSchema = z.union([
  z.literal(false),
  z.object({
    maxConcurrent: z.number().int().positive().optional(),
    maxClipWatchSeconds: z.number().positive().optional(),
    maxVodWatchSeconds: z.number().positive().optional(),
    intervalSeconds: z.number().positive().optional(),
    maxFailuresPerStreamer: z.number().int().nonnegative().optional(),
    failureCooldownSeconds: z.number().nonnegative().optional(),
  }).strict(),
]);

const minerSchema = z
  .object({
    priority: z.array(z.enum(PRIORITIES)).optional(),
    claimDropsStartup: z.boolean().optional(),
    disableAtInNickname: z.boolean().optional(),
    gql: z.object({
      attempts: z.number().int().positive(),
      attemptIntervalSeconds: z.number().nonnegative(),
    }).strict().optional(),
    weeklyRewards: clipVodWatcherSchema.optional(),
    watchStreakRecovery: clipVodWatcherSchema.optional(),
  })
  .strict();

export const MINER_TO_PYTHON: Record<string, string> = {
  priority: "priority",
  claimDropsStartup: "claim_drops_startup",
  disableAtInNickname: "disable_at_in_nickname",
  gql: "gql",
  weeklyRewards: "weekly_rewards",
  watchStreakRecovery: "watch_streak_recovery",
};

const CLIP_VOD_WATCHER_TO_PYTHON = {
  maxConcurrent: "max_concurrent",
  maxClipWatchSeconds: "max_clip_watch_seconds",
  maxVodWatchSeconds: "max_vod_watch_seconds",
  intervalSeconds: "interval_seconds",
  maxFailuresPerStreamer: "max_failures_per_streamer",
  failureCooldownSeconds: "failure_cooldown_seconds",
};

const MINER_NESTED_TO_PYTHON: Record<string, Record<string, string>> = {
  gql: { attempts: "attempts", attemptIntervalSeconds: "attempt_interval_seconds" },
  weeklyRewards: CLIP_VOD_WATCHER_TO_PYTHON,
  watchStreakRecovery: CLIP_VOD_WATCHER_TO_PYTHON,
};

export function minerToPython(miner: Record<string, unknown>) {
  return renameKeys(miner, MINER_TO_PYTHON, MINER_NESTED_TO_PYTHON, (k) => k);
}

export function minerFromPython(raw: Record<string, unknown>) {
  const back = invert(MINER_TO_PYTHON);
  const nestedBack = Object.fromEntries(
    Object.entries(MINER_NESTED_TO_PYTHON).map(([k, v]) => [k, invert(v)]),
  );
  return renameKeys(raw, back, nestedBack, (k) => back[k] ?? k);
}

/**
 * One standing instruction to collect a campaign's drops.
 *
 * Stores intent, never channels. The channels it currently resolves to
 * live in `streamers`, marked with `ownedBy`, and are rewritten whenever
 * resolution produces a different set -- so a subscription survives its
 * channels going offline, ending their streams, or being replaced.
 */
export const subscriptionSchema = z.object({
  id: z.string().min(1),
  /** The campaign this subscription collects. */
  targetId: z.string().min(1),
  /**
   * Display name, cached here so the subscriptions list reads correctly
   * before the campaign catalogue has loaded -- and still reads
   * correctly once a campaign ends and leaves the catalogue entirely.
   */
  label: z.string().min(1),
  /**
   * How many channels to keep in the config for this subscription.
   *
   * Three by default: enough that one channel ending its stream is
   * absorbed by the miner's own selector without a restart, few enough
   * that several subscriptions do not crowd out the roster.
   */
  poolSize: z.number().int().min(1).max(10).default(3),
  /** Lower ranks fill the miner's watch slots first. */
  rank: z.number().int().min(0),
  /**
   * The followed game that added this subscription, when one did.
   *
   * Absent means the user subscribed by hand. When a subscription with
   * this set leaves, its campaign is recorded in that game's `skipped`
   * so the game does not add it back.
   */
  viaGame: z.string().min(1).optional(),
}).strict();

export type Subscription = z.infer<typeof subscriptionSchema>;

/**
 * A Twitch game whose drop campaigns are subscribed to as they appear.
 *
 * Mines nothing itself: each pass turns its catalogue campaigns into
 * ordinary campaign subscriptions (see drops/follow.ts). Name, slug and
 * box art are what Twitch returned when it was followed.
 */
export const followedGameSchema = z.object({
  /** Twitch game id; the same id the campaign catalogue carries. */
  id: z.string().min(1),
  name: z.string().min(1),
  slug: z.string(),
  boxArtUrl: z.string().nullable(),
  /** Copied onto each campaign subscription this game adds. */
  poolSize: subscriptionSchema.shape.poolSize,
  /**
   * Campaigns this game must not subscribe to again: ones the user
   * removed, or that ended or completed. Pruned once a campaign leaves
   * a trustworthy catalogue, so it holds running campaigns only.
   */
  skipped: z.array(z.string().min(1)).default([]),
}).strict();

export type FollowedGame = z.infer<typeof followedGameSchema>;

export const configSchema = z
  .object({
    version: z.literal(1),
    miner: minerSchema,
    username: accountUsernameSchema,
    followers: z.boolean(),
    followersOrder: z.enum(["ASC", "DESC"]),
    defaults: settingsSchema,
    streamers: z
      .array(
        z.object({
          username: usernameSchema,
          enabled: z.boolean(),
          settings: settingsSchema,
          /**
           * The subscription that added this streamer, when one did.
           *
           * Absent means the user added it by hand, and the engine never
           * touches those. Python ignores the field -- build_streamers
           * reads only username/settings/enabled.
           */
          ownedBy: z.string().min(1).optional(),
        }).strict(),
      )
      .refine(
        (list) => new Set(list.map((s) => s.username.toLowerCase())).size === list.length,
        { message: "duplicate streamer" },
      ),
    subscriptions: z
      .array(subscriptionSchema)
      .default([])
      .refine(
        (list) => new Set(list.map((s) => s.id)).size === list.length,
        { message: "duplicate subscription" },
      ),
    followedGames: z
      .array(followedGameSchema)
      .default([])
      .refine(
        (list) => new Set(list.map((g) => g.id)).size === list.length,
        { message: "duplicate followed game" },
      ),
    /**
     * Collect one campaign subscription at a time, in rank order.
     *
     * The rest wait with no channels of their own, so many campaigns can
     * be queued without filling the streamer list.
     */
    campaignQueue: z.boolean().default(false),
  })
  .strict();

export type AppConfig = z.infer<typeof configSchema>;
export type StreamerSettingsInput = z.infer<typeof settingsSchema>;

/**
 * Renames one level of keys, recursing into the nested settings objects
 * named in NESTED_TO_PYTHON. Only an object is walked; any other value,
 * `false` included, is carried across as it is.
 */
function renameKeys(
  input: Record<string, unknown>,
  map: Record<string, string>,
  nested: Record<string, Record<string, string>>,
  nestedKeyOf: (camelOrSnake: string) => string,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => {
      const renamed = map[key] ?? key;
      const childMap = nested[nestedKeyOf(key)];
      if (childMap && value !== null && typeof value === "object") {
        return [renamed, renameKeys(
          value as Record<string, unknown>, childMap, nested, nestedKeyOf,
        )];
      }
      return [renamed, value];
    }),
  );
}

const invert = (map: Record<string, string>) =>
  Object.fromEntries(Object.entries(map).map(([a, b]) => [b, a]));

export function settingsToPython(settings: Record<string, unknown>) {
  return renameKeys(settings, TO_PYTHON, NESTED_TO_PYTHON, (k) => k);
}

export function settingsFromPython(raw: Record<string, unknown>) {
  const back = invert(TO_PYTHON);
  const nestedBack = Object.fromEntries(
    Object.entries(NESTED_TO_PYTHON).map(([k, v]) => [k, invert(v)]),
  );
  return renameKeys(raw, back, nestedBack, (k) => back[k] ?? k);
}
