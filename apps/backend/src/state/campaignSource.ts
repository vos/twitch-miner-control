import type {
  Campaign, CampaignBenefit, CampaignDrop, CampaignOwner, GameActivity,
  PastWindow, SourceSnapshot,
} from "./campaignCatalogue.js";

/**
 * Where the campaign list comes from, and why it is not Twitch.
 *
 * Twitch's own ViewerDropsDashboard query -- the one behind
 * twitch.tv/drops/campaigns -- is gated behind Kasada bot detection. It
 * answers HTTP 200 with the campaigns field nulled and a partial error:
 *
 *   {"message":"failed integrity check",
 *    "path":["currentUser","dropCampaigns"],
 *    "extensions":{"code":"IntegrityCheckFailed"}}
 *
 * An integrity token from gql.twitch.tv/integrity does not satisfy it:
 * the endpoint is fronted by Kasada (X-Kpsdk-* response headers), whose
 * challenge needs a browser to execute. Upstream hit the same wall --
 * their post_integrity is commented out in Twitch.py. Beating it means
 * driving a headless browser at an anti-bot system, which is fragile
 * and a good way to get the account banned.
 *
 * So the catalogue comes from a public tracker instead, and progress
 * still comes from Twitch: the Inventory query is NOT gated and works
 * with the session the miner already holds. That split is deliberate --
 * see docs/superpowers/specs/2026-09-17-drop-campaigns-design.md.
 */
const SOURCE_ORIGIN = "https://twitch-drops.fenrisapps.com";

/** Long enough for a cold render, short enough not to hang a refresh. */
const TIMEOUT_MS = 20_000;

/**
 * The tracker sits behind a Cloudflare rate limit (HTTP 429, "error code:
 * 1015"). Eight pages at once tripped it; one request started every
 * 500ms -- 100 pages in a row -- did not. So requests start at that pace
 * however fast pages answer, and a sweep of ~125 pages takes about a
 * minute.
 */
const SPACING_MS = 500;

/**
 * Game pages in flight at once. Only for the long tail -- most pages
 * answer in ~100ms, a few take 2-4s -- since SPACING_MS sets the rate.
 */
const CONCURRENCY = 4;

/**
 * How long to wait out a 429 before each retry, at least what its
 * Retry-After asks. Longer than that header says: a block outlasted the
 * "3" it advertised by over a minute. Past the last, the sweep fails and
 * the catalogue keeps serving its previous list.
 */
const RATE_LIMIT_WAITS_MS = [15_000, 30_000, 60_000];

/**
 * The source is a React Server Component stream, not an API. Asking for
 * it with this header returns the data payload; without it the server
 * renders HTML with the campaigns baked into markup instead.
 *
 * This is an undocumented internal format with no stability promise. It
 * will break when they redeploy their frontend -- which is why every
 * failure here throws rather than returning an empty list, so the
 * catalogue can report itself unavailable instead of claiming that no
 * campaigns are running.
 */
const RSC_HEADERS = { RSC: "1", "User-Agent": "twitch-miner-control" };

interface SourceBenefit {
  name?: string;
  /** The reward's own artwork, shown on the drop tile. */
  imageAssetUrl?: string;
}

/**
 * A drop as a game page lists it.
 *
 * No window of its own: the game pages carry only the campaign's, so a
 * drop narrower than its campaign is shown with the campaign's dates.
 * Rare in practice -- the last source that did carry drop windows had
 * every one of 95 drops matching its campaign exactly.
 */
interface SourceDrop {
  id?: string;
  name?: string;
  requiredMinutesWatched?: number;
  requiresSub?: boolean;
  benefits?: SourceBenefit[];
}

interface SourceCampaign {
  id?: string;
  name?: string;
  startAt?: string;
  endAt?: string;
  drops?: SourceDrop[];
}

/**
 * A game from the /games index.
 *
 * Its campaigns are summaries -- rewards flattened across drops, no drop
 * ids -- so they say only which games are worth fetching. Progress is
 * joined to drops by id, which only the game page has.
 */
interface SourceGame {
  id?: string;
  /** The tracker's own slug, for its URLs. Not always Twitch's. */
  urlSlug?: string;
  displayName?: string;
  boxArtUrl?: string;
  /**
   * The tracker's guess at the studio behind the game's campaigns; the
   * last resort for a campaign's owner -- see extractFeatured.
   */
  publisher?: string;
  /** When the game's most recent finished campaign ended. */
  lastEndedAt?: string;
  campaigns?: { id?: string }[];
}

/** What a game page contributes beyond the index. */
export interface GamePage {
  /**
   * Twitch's category slug, which the directory query needs.
   *
   * Differs from the tracker's urlSlug when Twitch's is taken -- FELLOWSHIP
   * is "fellowship" on the tracker and "fellowship-1" on Twitch -- so the
   * urlSlug is only a fallback for a page that omits this.
   */
  twitchSlug: string | null;
  campaigns: SourceCampaign[];
  /** Past campaigns' windows, newest first, as the page lists them. */
  history: PastWindow[];
}

/**
 * Finds the end of the JSON value starting at `open`.
 *
 * String-aware, because campaign names contain brackets ("Drops [Week
 * 2]") and a naive bracket count truncates the array at the first one.
 */
function endOfValue(text: string, open: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "[" || ch === "{") depth += 1;
    else if (ch === "]" || ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  throw new Error("array is not terminated");
}

/** The JSON value starting at `open` in an RSC stream, parsed. */
function parseValue(body: string, open: number): unknown {
  const raw = body.slice(open, endOfValue(body, open) + 1);
  // RSC prefixes dates with "$D", which no JSON date parser accepts.
  return JSON.parse(raw.replace(
    /"\$D(\d{4}-\d{2}-\d{2}T[^"]*)"/g,
    (_whole, iso: string) => `"${iso}"`,
  ));
}

/**
 * Every array embedded under `key` in an RSC stream, parsed.
 *
 * All of them rather than the first, because a page repeats a key with
 * different shapes -- a game page has a dozen "campaigns" arrays, most
 * holding only a window for a badge -- and the caller picks by shape.
 */
function arraysAt(body: string, key: string): unknown[][] {
  const needle = `"${key}":[`;
  const out: unknown[][] = [];
  for (let at = body.indexOf(needle); at !== -1; at = body.indexOf(needle, at + 1)) {
    const open = at + needle.length - 1;
    out.push(parseValue(body, open) as unknown[]);
  }
  return out;
}

/**
 * Every array in an RSC stream whose entries carry `field`, under any key.
 *
 * For data found by its shape where the key it sits under is the
 * source's own naming, which has changed before. An array that does not
 * parse is not one of them: the stream also holds rendered markup.
 */
function arraysHolding(body: string, field: string): unknown[][] {
  const out: unknown[][] = [];
  for (const match of body.matchAll(/"[^"\\]+":\[/g)) {
    const open = match.index + match[0].length - 1;
    let list: unknown;
    try {
      list = parseValue(body, open);
    } catch {
      continue;
    }
    if (Array.isArray(list)
        && list.some((c) => typeof c === "object" && c !== null && field in c)) {
      out.push(list);
    }
  }
  return out;
}

/** Epoch ms from an RSC date, or null when absent or unparseable. */
function epochMs(value: string | undefined): number | null {
  if (value === undefined) return null;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : at;
}

const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value !== "";

/**
 * A drop's awards, deduped, each keeping its own artwork.
 *
 * Deduped on name *and* image rather than name alone: a drop granting
 * two of an item repeats the name, but two genuinely different rewards
 * sharing a name are distinct tiles and collapsing them would drop one
 * from the gallery. A benefit with no name is skipped entirely -- an
 * unnamed tile is not something the card can label.
 */
function toBenefits(benefits: SourceBenefit[] | undefined): CampaignBenefit[] {
  const seen = new Set<string>();
  const out: CampaignBenefit[] = [];
  for (const b of benefits ?? []) {
    if (!nonEmpty(b.name)) continue;
    const imageUrl = nonEmpty(b.imageAssetUrl) ? b.imageAssetUrl : null;
    const key = `${b.name}\u0000${imageUrl ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: b.name, imageUrl });
  }
  return out;
}

function toDrop(drop: SourceDrop): CampaignDrop {
  return {
    id: drop.id ?? "",
    name: drop.name ?? "Drop",
    benefits: toBenefits(drop.benefits),
    requiredMinutes: drop.requiredMinutesWatched ?? 0,
    // A boolean upstream, a count here: the rest of the app reads
    // requiredSubs > 0 as unobtainable, matching Twitch's own field.
    requiredSubs: drop.requiresSub === true ? 1 : 0,
    startsAt: null,
    endsAt: null,
  };
}

/**
 * Parses the game list out of the /games index.
 *
 * Exported separately from the fetch so the parsing -- the part that
 * breaks when the source changes -- is testable against a fixture with
 * no network. Throws on anything unexpected; see fetchCampaigns.
 */
export function extractGames(body: string): SourceGame[] {
  const [games] = arraysAt(body, "games");
  if (games === undefined) {
    throw new Error("no games array in the index; the source format changed");
  }
  return games as SourceGame[];
}

/** What the home page adds: games the index omits, and real owners. */
export interface Featured {
  /** Tracker slugs of the featured games, scheduled ones included. */
  slugs: string[];
  /** Each featured campaign's own owner, by campaign id. */
  owners: Map<string, CampaignOwner>;
  /** The owner featured for each game, by tracker slug. */
  gameOwners: Map<string, CampaignOwner>;
}

const NOTHING_FEATURED: Featured = {
  slugs: [], owners: new Map(), gameOwners: new Map(),
};

interface FeaturedCampaign {
  id?: string;
  endAt?: string;
  game?: { urlSlug?: string } | null;
  owner?: { name?: string; type?: string } | null;
}

/**
 * The games and owners the home page features.
 *
 * The index lists a game's campaigns only once one is running, so a game
 * whose next campaign has not opened yet shows there with none. The home
 * page's "Scheduled campaigns" section is the only place those appear.
 *
 * It is also the only place naming a campaign's owner, as the home page
 * alone still uses Twitch's own shape. The game pages name none, and the
 * index's game-level publisher is the tracker's guess -- right for all
 * but one of 31 featured campaigns checked, but that one, Hunt:
 * Showdown, reads "Twitch Gaming" for a campaign Crytek runs.
 *
 * The campaigns are the entries carrying timeBasedDrops, whatever the
 * section holding them is called: running, scheduled and recently ended
 * ones sit in sections of their own. An ended campaign adds no game to
 * sweep, as its page would add nothing, but still names the studio
 * behind its game where no running or scheduled campaign does.
 */
export function extractFeatured(body: string, now: number): Featured {
  const featured = arraysHolding(body, "timeBasedDrops").flat() as FeaturedCampaign[];
  if (featured.length === 0) {
    throw new Error("no campaigns on the home page; the source format changed");
  }
  const ended = (c: FeaturedCampaign) => (epochMs(c.endAt) ?? Infinity) <= now;
  const slugs = new Set<string>();
  const owners = new Map<string, CampaignOwner>();
  const gameOwners = new Map<string, CampaignOwner>();
  for (const c of [...featured.filter((c) => !ended(c)), ...featured.filter(ended)]) {
    const slug = c.game?.urlSlug;
    if (nonEmpty(slug) && !ended(c)) slugs.add(slug);
    if (!nonEmpty(c.owner?.name)) continue;
    const owner = { name: c.owner.name, type: c.owner.type ?? "" };
    if (nonEmpty(c.id)) owners.set(c.id, owner);
    if (nonEmpty(slug) && !gameOwners.has(slug)) gameOwners.set(slug, owner);
  }
  return { slugs: [...slugs], owners, gameOwners };
}

/**
 * Parses a game page for its full campaigns, Twitch slug and history.
 *
 * The full campaigns are the one "campaigns" array whose entries carry
 * drops; the others on the page are window-only stubs for badges, and
 * "history" holds past campaigns in the index's summary shape.
 *
 * A game with nothing running has an empty full list, which no shape
 * test can pick out from the stubs. Its history is what proves the page
 * is a game page at all, so an empty list beside a history reads as "no
 * campaigns"; with neither, the format changed and this throws.
 */
export function extractGamePage(body: string): GamePage {
  const [history] = arraysAt(body, "history") as (SourceCampaign[] | undefined)[];
  let campaigns = arraysAt(body, "campaigns").find((list) =>
    list.some((c) => typeof c === "object" && c !== null && "drops" in c),
  ) as SourceCampaign[] | undefined;
  if (campaigns === undefined && history !== undefined
      && body.includes('"campaigns":[]')) {
    campaigns = [];
  }
  if (campaigns === undefined) {
    throw new Error("no campaigns with drops on a game page; the source format changed");
  }
  const slug = /"twitchSlug":"([^"]+)"/.exec(body)?.[1];
  return {
    twitchSlug: slug ?? null,
    campaigns,
    history: (history ?? []).flatMap((c) => {
      const startsAt = epochMs(c.startAt);
      const endsAt = epochMs(c.endAt);
      return startsAt === null || endsAt === null ? [] : [{ startsAt, endsAt }];
    }),
  };
}

/**
 * One game page's campaigns, in the catalogue's shape.
 *
 * Campaigns that have ended are dropped. The page is served from an edge
 * cache and keeps a campaign for a while after it closes, and an ended
 * campaign in the catalogue would be offered for subscribing. Upcoming
 * ones are kept -- the page lists them days further ahead than the
 * index does, which is notice the subscription queue can use.
 */
export function toCampaigns(
  game: SourceGame,
  page: GamePage,
  now: number,
  featured: Featured = NOTHING_FEATURED,
): Campaign[] {
  const gameRef = game.id === undefined
    ? null
    : {
        id: game.id,
        slug: page.twitchSlug ?? game.urlSlug ?? "",
        displayName: game.displayName ?? "",
        boxArtUrl: nonEmpty(game.boxArtUrl) ? game.boxArtUrl : null,
      };
  // Best evidence first: the campaign's own owner, then the owner of
  // another campaign of this game -- the same studio in all but the odd
  // co-promotion -- and only then the tracker's publisher guess.
  const gameOwner = (nonEmpty(game.urlSlug) ? featured.gameOwners.get(game.urlSlug) : undefined)
    ?? (nonEmpty(game.publisher) ? { name: game.publisher, type: "" } : null);
  return page.campaigns
    .filter((c) => {
      const endsAt = epochMs(c.endAt);
      return endsAt === null || endsAt > now;
    })
    .map((c) => ({
      id: c.id ?? "",
      name: c.name ?? "Campaign",
      game: gameRef,
      owner: featured.owners.get(c.id ?? "") ?? gameOwner,
      startsAt: epochMs(c.startAt),
      endsAt: epochMs(c.endAt),
      drops: (c.drops ?? []).map(toDrop),
    }));
}

export interface FetchCampaignsOptions {
  fetchImpl?: typeof fetch;
  origin?: string;
  now?: () => number;
  /**
   * Twitch game ids to sweep even with nothing running -- the followed
   * games, whose history is wanted most when they are between campaigns.
   */
  alsoGameIds?: readonly string[];
  sleep?: (ms: number) => Promise<void>;
}

/** When each request of one sweep may start; see SPACING_MS. */
interface Pacer {
  /** Resolves when the next request may start. */
  turn(): Promise<void>;
  /**
   * Holds back every request not yet started, after a 429. Requests
   * already in flight when it hit are refused too; they join this hold
   * rather than adding their own.
   */
  hold(ms: number): void;
}

function pacer(sleep: (ms: number) => Promise<void>): Pacer {
  let next = Promise.resolve();
  let holding = false;
  return {
    turn() {
      const slot = next;
      next = slot.then(() => sleep(SPACING_MS));
      return slot;
    },
    hold(ms) {
      if (holding) return;
      holding = true;
      next = next.then(() => sleep(ms)).then(() => { holding = false; });
    },
  };
}

class RateLimited extends Error {}

/** Seconds from a Retry-After header, in ms; 0 when absent or a date. */
function retryAfterMs(res: Response): number {
  const seconds = Number(res.headers?.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
}

async function fetchRsc(fetchImpl: typeof fetch, url: string, pace: Pacer): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    await pace.turn();
    const res = await fetchImpl(url, {
      headers: RSC_HEADERS,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 429) {
      if (attempt === RATE_LIMIT_WAITS_MS.length) {
        throw new RateLimited(`campaign source is rate-limiting requests (HTTP 429 for ${url})`);
      }
      pace.hold(Math.max(RATE_LIMIT_WAITS_MS[attempt]!, retryAfterMs(res)));
      continue;
    }
    if (!res.ok) {
      throw new Error(`campaign source returned HTTP ${res.status} for ${url}`);
    }
    return res.text();
  }
}

/**
 * Every tracked campaign. Throws on any failure -- never returns [].
 *
 * The index names the games with current campaigns and the home page
 * adds those with only scheduled ones; each game's page then supplies
 * the drop detail. All or nothing: a sweep missing one
 * game's campaigns would read downstream as those campaigns ending, so a
 * single failed page fails the whole fetch and the catalogue keeps
 * serving its previous list.
 */
export async function fetchCampaigns(
  {
    fetchImpl = fetch, origin = SOURCE_ORIGIN, now = Date.now, alsoGameIds = [],
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: FetchCampaignsOptions = {},
): Promise<SourceSnapshot> {
  const pace = pacer(sleep);
  const [index, home] = await Promise.all([
    fetchRsc(fetchImpl, `${origin}/games`, pace),
    fetchRsc(fetchImpl, `${origin}/`, pace),
  ]);
  const featured = extractFeatured(home, now());
  const featuredSlugs = new Set(featured.slugs);
  const also = new Set(alsoGameIds);
  const listed = extractGames(index);
  const games = listed.filter((g) =>
    nonEmpty(g.urlSlug)
    && ((g.campaigns?.length ?? 0) > 0 || featuredSlugs.has(g.urlSlug)
      || (g.id !== undefined && also.has(g.id))));

  // Every game gets its last end date, which the index has for all of
  // them; only swept games get their past windows.
  const activity: Record<string, GameActivity> = {};
  for (const g of listed) {
    if (g.id !== undefined) activity[g.id] = { lastEndedAt: epochMs(g.lastEndedAt) };
  }

  const perGame: Campaign[][] = new Array(games.length);
  let next = 0;
  const worker = async () => {
    while (next < games.length) {
      const i = next;
      next += 1;
      const game = games[i]!;
      const url = `${origin}/games/${encodeURIComponent(game.urlSlug!)}`;
      const read = async () => extractGamePage(await fetchRsc(fetchImpl, url, pace));
      // One retry: across ~90 pages the odd one comes back without its
      // data, once in a few sweeps, and one bad page fails the sweep.
      const page = await read().catch((err: unknown) => {
        if (err instanceof RateLimited) throw err;
        return read();
      });
      perGame[i] = toCampaigns(game, page, now(), featured);
      if (game.id !== undefined) {
        activity[game.id] = { lastEndedAt: epochMs(game.lastEndedAt), past: page.history };
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, games.length) }, worker),
  );

  // A campaign can sit under two games on the tracker; keep the first.
  const seen = new Set<string>();
  const campaigns = perGame.flat().filter((c) => !seen.has(c.id) && seen.add(c.id));
  // Twitch is never without a drop campaign, so none at all is a parse
  // that matched the wrong thing -- the last redesign made an empty
  // array parse as the whole list, and every subscription ended as its
  // campaign went "gone". Thrown so the previous list keeps serving.
  if (campaigns.length === 0) {
    throw new Error("the source listed no campaigns at all; its format probably changed");
  }
  return { campaigns, games: activity };
}
