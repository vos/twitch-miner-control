/**
 * Who the demo is about. Everyone here is invented, and none of the names
 * belonged to a Twitch account when they were picked. Check any name you add.
 */
export const ACCOUNT = "demo_viewer_42";

export interface CastMember {
  name: string;
  /** The avatar's two gradient colours. */
  colors: [string, string];
  game: string;
  title: string;
  viewers: number;
  /** Weekdays they usually stream, 0 = Sunday. */
  days: number[];
  /** Usual local start hour and length in hours. */
  hour: number;
  hours: number;
  /** Hours into a stream when the demo starts, or null when offline. */
  liveFor: number | null;
  /** How often the miner picks this channel over the others that are live. */
  weight: number;
  startPoints: number;
  multiplier: number | null;
  goal?: { title: string; contributed: number; needed: number };
  /** Game slugs of the campaigns this channel runs. */
  campaigns?: string[];
  /** Game slug of the subscription that added this channel to the config. */
  via?: string;
  /** In the config, but switched off. */
  disabled?: true;
  /** Not in the config: a channel the drops directory can offer. */
  extra?: true;
}

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

export const CAST: readonly CastMember[] = [
  { name: "CaptainBramble", colors: ["#f97316", "#b91c1c"], game: "Baldur's Gate 3",
    title: "Honour mode, attempt 14. This time we talk to the bear.", viewers: 4120,
    days: [0, 1, 2, 4, 5], hour: 14, hours: 6, liveFor: 5.2, weight: 3,
    startPoints: 61_400, multiplier: 1.2,
    goal: { title: "Charity stream in a full suit of armour", contributed: 184_500, needed: 250_000 } },
  { name: "LumaQuill", colors: ["#a78bfa", "#6d28d9"], game: "Art",
    title: "Painting your D&D characters | commissions open", viewers: 612,
    days: [1, 3, 5, 6], hour: 18, hours: 4, liveFor: 1.4, weight: 2,
    startPoints: 22_750, multiplier: null },
  { name: "TeaAndTorque", colors: ["#22c55e", "#15803d"], game: "Euro Truck Simulator 2",
    title: "Hamburg to Lisbon, no fast travel, plenty of tea", viewers: 1385,
    days: [1, 2, 3, 4], hour: 16, hours: 5, liveFor: 3.1, weight: 2,
    startPoints: 38_900, multiplier: null },
  { name: "GlitchMarmot", colors: ["#38bdf8", "#1d4ed8"], game: "Hollow Knight: Silksong",
    title: "Any% runs until the PB falls", viewers: 0,
    days: EVERY_DAY, hour: 9, hours: 5, liveFor: null, weight: 3,
    startPoints: 104_300, multiplier: 1.4 },
  { name: "OrbitingOtto", colors: ["#818cf8", "#312e81"], game: "Kerbal Space Program",
    title: "Landing on Duna with only the parts chat picks", viewers: 238,
    days: [1, 4, 6], hour: 19, hours: 3, liveFor: 0.4, weight: 1,
    startPoints: 9_120, multiplier: null },
  { name: "PineconePilot", colors: ["#84cc16", "#3f6212"], game: "Microsoft Flight Simulator 2024",
    title: "Bush flying around Alaska", viewers: 0,
    days: [0, 3, 6], hour: 11, hours: 6, liveFor: null, weight: 1,
    startPoints: 14_480, multiplier: null },
  { name: "QuartzParade", colors: ["#f472b6", "#be185d"], game: "Minecraft",
    title: "Day 212 of the community server: the railway opens", viewers: 2870,
    days: [0, 1, 3, 5, 6], hour: 12, hours: 7, liveFor: 6.8, weight: 2,
    startPoints: 47_600, multiplier: null },
  { name: "TurboTapir", colors: ["#facc15", "#ca8a04"], game: "Rocket League",
    title: "Ranked 2s with viewers", viewers: 0,
    days: [2, 4, 5, 6], hour: 20, hours: 4, liveFor: null, weight: 2,
    startPoints: 31_250, multiplier: null },
  { name: "KettleComet", colors: ["#2dd4bf", "#0f766e"], game: "Just Chatting",
    title: "Morning coffee and the news from space", viewers: 0,
    days: [1, 2, 3, 4, 5], hour: 7, hours: 3, liveFor: null, weight: 2,
    startPoints: 18_020, multiplier: null },
  { name: "FernAndFuse", colors: ["#fb7185", "#9f1239"], game: "Satisfactory",
    title: "Un-spaghettifying the main bus", viewers: 0,
    days: [0, 2, 5], hour: 21, hours: 4, liveFor: null, weight: 1,
    startPoints: 6_340, multiplier: null },
  { name: "MidnightMuffinTV", colors: ["#94a3b8", "#334155"], game: "Phasmophobia",
    title: "Ghost hunting after dark", viewers: 0,
    days: [5, 6], hour: 22, hours: 3, liveFor: null, weight: 0,
    startPoints: 2_150, multiplier: null, disabled: true },

  { name: "LanternLynx", colors: ["#fbbf24", "#b45309"], game: "Marvel Rivals",
    title: "Climbing to Eternity | DROPS ON", viewers: 5240,
    days: EVERY_DAY, hour: 15, hours: 7, liveFor: 4.3, weight: 4,
    startPoints: 180, multiplier: null, campaigns: ["marvel-rivals"], via: "marvel-rivals" },
  { name: "CobaltCrumpet", colors: ["#60a5fa", "#1e3a8a"], game: "Marvel Rivals",
    title: "Support main diaries | drops enabled", viewers: 0,
    days: [2, 3, 6], hour: 10, hours: 5, liveFor: null, weight: 3,
    startPoints: 60, multiplier: null, campaigns: ["marvel-rivals"], via: "marvel-rivals" },
  { name: "RustyLanternGG", colors: ["#ef4444", "#7f1d1d"], game: "Rust",
    title: "Solo wipe day 3, they found the base | !drops", viewers: 3310,
    days: EVERY_DAY, hour: 13, hours: 8, liveFor: 6.1, weight: 3,
    startPoints: 240, multiplier: null, campaigns: ["rust"], via: "rust" },
  { name: "TundraTeapot", colors: ["#7dd3fc", "#0369a1"], game: "Rust",
    title: "Building the worst shop on the server | Drops", viewers: 940,
    days: EVERY_DAY, hour: 17, hours: 5, liveFor: 2.2, weight: 2,
    startPoints: 90, multiplier: null, campaigns: ["rust"], via: "rust" },

  { name: "AnvilAria", colors: ["#c084fc", "#7e22ce"], game: "Overwatch",
    title: "Drops enabled, vibes also enabled", viewers: 1760,
    days: EVERY_DAY, hour: 12, hours: 9, liveFor: 5.5, weight: 0,
    startPoints: 0, multiplier: null, extra: true },
  { name: "MarmotManor", colors: ["#a3e635", "#4d7c0f"], game: "Enshrouded",
    title: "Castle tour and drops", viewers: 820,
    days: EVERY_DAY, hour: 14, hours: 8, liveFor: 3.7, weight: 0,
    startPoints: 0, multiplier: null, extra: true },
];

/** The channels holding the miner's two watch slots when the demo starts. */
export const WATCHING = ["LanternLynx", "CaptainBramble"];

export const GIFTER = "PapayaPaladin";
/** A channel off the roster that the account holds a gift sub for. */
export const GIFTED_CHANNEL = "OttersInOrbit";

/** The login Twitch would use for a display name. */
export const login = (name: string) => name.toLowerCase();

/** A stable, made-up Twitch channel id. */
export function channelId(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) % 900_000_000;
  return String(100_000_000 + hash);
}

/** Initials on a gradient, as a data URI: no image has to be hosted. */
export function avatar(member: CastMember): string {
  const initials = (member.name.match(/[A-Z]/g) ?? []).slice(0, 2).join("");
  const [from, to] = member.colors;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80">`
    + `<defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${from}"/>`
    + `<stop offset="1" stop-color="${to}"/></linearGradient></defs>`
    + `<rect width="80" height="80" fill="url(#g)"/>`
    + `<text x="40" y="51" font-family="sans-serif" font-size="32" font-weight="700" `
    + `fill="#fff" text-anchor="middle">${initials}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
