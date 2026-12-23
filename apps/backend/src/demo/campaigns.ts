/**
 * The demo's drop campaigns: real ones, frozen as they looked in December
 * 2026, with windows counted in days from whenever the demo starts so they
 * never run out.
 */
import type { Campaign, GameActivity } from "../state/campaignCatalogue.js";

const DAY_MS = 86_400_000;
/** Campaigns open and close at 17:00 UTC. */
const CHANGEOVER_MS = 17 * 3_600_000;

interface DemoCampaign {
  id: string;
  name: string;
  game: { id: string; slug: string; displayName: string };
  boxArt: string;
  owner: string;
  /** Whole days from now. */
  starts: number;
  ends: number;
  drops: { id: string; name: string; minutes: number; subs: number; reward: string; image: string }[];
}

const RUNNING: readonly DemoCampaign[] = [
  {
    id: "91ed9c9a-2ba6-4ded-8eed-292a36dd9e56",
    name: "Season 11.5 Twitch Drops",
    game: { id: "1264310518", slug: "marvel-rivals", displayName: "Marvel Rivals" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/1264310518_IGDB-285x380.jpg",
    owner: "Marvel Rivals",
    starts: -8, ends: 7,
    drops: [
      { id: "913dc0a6-ec9a-11f1-b5bd-0a58a9feac02", name: "Moon Knight Spray", minutes: 30, subs: 0,
        reward: "Moon Knight Spray",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/a43a884f-1fca-4615-9a27-f9485a94f445.png" },
      { id: "956aa2f9-ec9a-11f1-9e7a-0a58a9feac02", name: "Moon Knight Nameplate", minutes: 60, subs: 0,
        reward: "Moon Knight Nameplate",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/88a9d8b0-c4aa-4712-848c-7df426c316d3.png" },
      { id: "99f46c4d-ec9a-11f1-a1e0-0a58a9feac02", name: "Moon Knight Emotes", minutes: 120, subs: 0,
        reward: "Moon Knight Emote",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/ee4ff336-0eaf-4f63-adfd-e25cda0c73b2.png" },
      { id: "9e1dc9ad-ec9a-11f1-96a5-0a58a9feac02", name: "Moon Knight Costume", minutes: 240, subs: 0,
        reward: "Moon Knight Costume",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/f591994e-79d9-4380-9d45-901588941242.png" },
    ],
  },
  {
    id: "f7bc6f24-22e9-4c97-a700-ef2703a4e424",
    name: "Rustmas 2026",
    game: { id: "263490", slug: "rust", displayName: "Rust" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/263490_IGDB-285x380.jpg",
    owner: "Twitch Gaming",
    starts: -4, ends: 12,
    drops: [
      { id: "2e3d22ad-f8c2-11f1-841e-0a58a9feac02", name: "Polar Bear Hammer", minutes: 60, subs: 0,
        reward: "Polar Bear Hammer",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/17ebadd2-fe47-492a-8222-2ebe93ae6b73.jpeg" },
      { id: "3a292e75-f8c2-11f1-840d-0a58a9feac02", name: "Snowfall Box", minutes: 120, subs: 0,
        reward: "Snowfall Box",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/dc795ccd-34ab-4324-bb16-02ce9f5e42c0.jpeg" },
      { id: "62a10a90-f8c2-11f1-ba40-0a58a9feac02", name: "Snowstorm Door", minutes: 180, subs: 0,
        reward: "Snowstorm Door",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/ac142eda-e37e-4160-87eb-a2c10776e122.jpeg" },
      { id: "6ded9dc4-f8c2-11f1-b4a3-0a58a9feac02", name: "Snowy MP5", minutes: 240, subs: 0,
        reward: "Snowy MP5",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/a9d84dfa-ea0c-4382-a67f-4e888ad7d44a.jpeg" },
      { id: "7ce20094-f8c2-11f1-aa0f-0a58a9feac02", name: "Frozen Garage Door", minutes: 300, subs: 0,
        reward: "Frozen Garage Door",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/d0a09426-ef2f-44b3-a346-9b312086bf9c.jpeg" },
      { id: "8ad95001-f8c2-11f1-b95f-0a58a9feac02", name: "Snowman AR", minutes: 360, subs: 0,
        reward: "Snowman AR",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/b0bf7abd-41ad-467f-b4c4-8814b8c17ffa.jpeg" },
    ],
  },
  {
    id: "36aac427-202e-4045-bf6b-ce4e92dab027",
    name: "Season 22 Launch Drops!",
    game: { id: "490377", slug: "sea-of-thieves", displayName: "Sea of Thieves" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/490377-285x380.jpg",
    owner: "Twitch Gaming",
    starts: -6, ends: 9,
    drops: [
      { id: "9ca15bad-d39e-11f1-8f02-0a58a9feac02", name: "75k Gold Dec 26", minutes: 30, subs: 0,
        reward: "75k Gold Dec 26",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/bbca5590-7876-43b2-8b3d-f2f239950ae9.png" },
      { id: "a4b690cc-d39e-11f1-af7c-0a58a9feac02", name: "+1 Renown Dec 26", minutes: 60, subs: 0,
        reward: "+1 Renown Dec 26",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/85cd6e46-1607-4387-b213-e57d7491a97d.png" },
      { id: "0ad2e6e0-d39f-11f1-8e90-0a58a9feac02", name: "Spirit of the Season Title", minutes: 180, subs: 0,
        reward: "SpiritoftheSeason Title",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/0a4fc0f1-1067-4e00-84a1-94b39ec11395.png" },
      { id: "1a7fcf99-d39f-11f1-bbc0-0a58a9feac02", name: "Twilight Hunter Concertina", minutes: 240, subs: 0,
        reward: "TwilightHunter Concertina",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/0292f83e-691f-4437-b97b-0dde3d07fba2.png" },
      { id: "22342c17-d39f-11f1-a7f6-0a58a9feac02", name: "Frozen Horizon Drum", minutes: 300, subs: 0,
        reward: "Frozen Horizon Drum",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/8a7e4f7d-1be5-4285-bdc0-ccd1473e0dfe.png" },
      { id: "75fcdbac-d3a3-11f1-b785-0a58a9feac02", name: "Feline Gloves", minutes: 360, subs: 0,
        reward: "Feline Gloves",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/e06212eb-6681-40a8-aeef-317caca2e1ba.png" },
    ],
  },
  {
    id: "abb89506-5a29-4496-9c7d-97f439c91f95",
    name: "Tau Twitch Drops Campaign",
    game: { id: "66170", slug: "warframe", displayName: "Warframe" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/66170_IGDB-285x380.jpg",
    owner: "Digital Extremes",
    starts: 2, ends: 16,
    drops: [
      { id: "d27ac687-fb41-11f1-ae46-0a58a9feac02", name: "The Fornax Drowners Display", minutes: 60, subs: 0,
        reward: "Fornax Drowners Display",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/ff673ac6-9b9d-4c57-907b-91c7a3bc9bd4.jpeg" },
      { id: "d91b4e68-fb41-11f1-8dcb-0a58a9feac02", name: "Brysko and Laika Display", minutes: 120, subs: 0,
        reward: "Brysko and Laika Display",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/3990294b-4d60-408b-b0dc-670b14f90188.jpeg" },
      { id: "df86a4f6-fb41-11f1-8bfa-0a58a9feac02", name: "Fornax Card Grab Bag", minutes: 180, subs: 0,
        reward: "Fornax Card Grab Bag",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/8dd2b3f4-f977-4c98-8c11-cbbf3b986b70.jpeg" },
    ],
  },
  {
    id: "37b3b49a-03ff-4ead-8b9f-d3f71e01fac6",
    name: "Christmas Drops",
    game: { id: "1441208453", slug: "once-human", displayName: "Once Human" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/1441208453_IGDB-285x380.jpg",
    owner: "Starry",
    starts: -9, ends: 5,
    drops: [
      { id: "ddf640b9-f92a-11f1-a751-0a58a9feac02", name: "Sticker: No Fear of Cold", minutes: 60, subs: 0,
        reward: "Nice & Warm",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/28c0e38b-655c-47c3-a632-4e7d8b3482f6.jpeg" },
      { id: "e8ed995a-f92a-11f1-a560-0a58a9feac02", name: "Everlasting Starlight Tree", minutes: 120, subs: 0,
        reward: "Weapon Charm: Evergreen S",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/874a82a7-51db-4fec-b1b7-dccc5dc3cca1.jpeg" },
      { id: "f17c814f-f92a-11f1-9072-0a58a9feac02", name: "Red Winter Hat", minutes: 240, subs: 0,
        reward: "Warm Red Cap",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/901a9be1-6d75-4824-8151-80e5d9bce5ee.jpeg" },
    ],
  },
  {
    id: "371b719b-9b5f-4ebc-aef0-fd7e813c0110",
    name: "St. Trina ELDEN RING",
    game: { id: "512953", slug: "elden-ring", displayName: "ELDEN RING" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/512953_IGDB-285x380.jpg",
    owner: "Twitch Gaming",
    starts: -10, ends: 9,
    drops: [
      { id: "8b79c4c2-eded-11f1-8a28-0a58a9feac02", name: "St. Trina ELDEN RING", minutes: 0, subs: 1,
        reward: "St. Trina ELDEN RING",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/40a84676-3955-40ce-b6d5-a408a3460569.png" },
    ],
  },
  {
    id: "b628888b-9887-46b8-b3b0-e4492cc09dce",
    name: "HOLIDAYS GIFTS '26",
    game: { id: "1910103699", slug: "the-finals", displayName: "THE FINALS" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/1910103699_IGDB-285x380.jpg",
    owner: "Embark Studios",
    starts: -6, ends: 1,
    drops: [
      { id: "60013c55-f25f-11f1-8aa4-0a58a9feac02", name: "Fir the Record", minutes: 60, subs: 0,
        reward: "Fir the Record Spray",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/b3f07c8d-9bf0-4558-9faf-ff5bdbd91851.png" },
      { id: "5bfd178f-f25f-11f1-ad3d-0a58a9feac02", name: "Ring Responsibly", minutes: 120, subs: 0,
        reward: "Ring Responsibly Charm",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/c3d30206-3f05-4700-99e0-f989bb182dc7.png" },
      { id: "4b6340f0-f25e-11f1-8886-0a58a9feac02", name: "Plaid Company", minutes: 240, subs: 0,
        reward: "Plaid Company Lower Back",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/02ef3d95-e402-4aef-a910-dde3ada6f2d9.png" },
    ],
  },
  {
    id: "3c16e53c-747b-4e89-9ceb-0c947abc618a",
    name: "V4.8 Honkai: Star Rail",
    game: { id: "213930085", slug: "honkai-star-rail", displayName: "Honkai: Star Rail" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/213930085_IGDB-285x380.jpg",
    owner: "Cognosphere",
    starts: -1, ends: 20,
    drops: [
      { id: "051b4ece-f541-11f1-89c9-0a58a9feac02", name: "Credit*20000", minutes: 15, subs: 0,
        reward: "Credit*20000",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/bdf2a93f-96e5-4544-9972-4b4d8eabddc9.png" },
      { id: "11308425-f541-11f1-9a4a-0a58a9feac02", name: "Lost Gold Fragment*4", minutes: 30, subs: 0,
        reward: "Lost Gold Fragment*4",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/e8254bd0-87ab-491a-b5bf-2ba99d9ecf6f.png" },
      { id: "159ab464-f541-11f1-bfc2-0a58a9feac02", name: "Condensed Aether*5", minutes: 45, subs: 0,
        reward: "Condensed Aether*5",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/f5cb5327-04fc-4537-ad6a-142b9bfa89fe.png" },
      { id: "1ff118b4-f541-11f1-9b2d-0a58a9feac02", name: "Traveler's Guide*3", minutes: 60, subs: 0,
        reward: "Traveler's Guide*3",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/10953670-5011-471e-b873-b1ef4901ba6e.png" },
      { id: "32188369-f541-11f1-9abf-0a58a9feac02", name: "Stellar Jade*30", minutes: 120, subs: 0,
        reward: "Stellar Jade*30",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/35243e27-46dd-438a-b460-7bfafe547f18.png" },
    ],
  },
  {
    id: "fab4deeb-303d-44cb-84db-a077475dd537",
    name: "S6: Chasing Shadows",
    game: { id: "515025", slug: "overwatch-2", displayName: "Overwatch" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/515025-285x380.jpg",
    owner: "Blizzard",
    starts: -5, ends: 16,
    drops: [
      { id: "bcc359fa-f336-11f1-883a-0a58a9feac02", name: "Kirimari Avatar", minutes: 60, subs: 0,
        reward: "Kirimari Avatar",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/05e247bb-6e68-446e-a870-953b7195a848.png" },
      { id: "7234bcd3-f337-11f1-ad03-0a58a9feac02", name: "Pachiqueen Avatar", minutes: 180, subs: 0,
        reward: "Pachiqueen Avatar",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/c6b90eb2-24bf-4a18-8141-9a4e757e36ed.png" },
      { id: "bcd6a7cf-f337-11f1-87d6-0a58a9feac02", name: "Lootbox", minutes: 360, subs: 0,
        reward: "RoT Lootbox",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/ee0d34d7-fab4-4d5b-b751-b98b3bbc4ea4.png" },
      { id: "7f00a147-f337-11f1-85f0-0a58a9feac02", name: "Pachimattra Avatar", minutes: 600, subs: 0,
        reward: "Pachimattra Avatar",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/5760085a-8544-459f-86bb-3e53743efa87.png" },
      { id: "c4b156df-f337-11f1-95c9-0a58a9feac02", name: "Epic Lootbox", minutes: 900, subs: 0,
        reward: "RoT Epic Lootbox",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/15b7dce8-26a2-4b27-91a2-892551834013.jpeg" },
    ],
  },
  {
    id: "a00d75a9-e29b-48bc-8bd1-c95c9a819fc3",
    name: "Galore 2 Holidays",
    game: { id: "1780647523", slug: "hitman-world-of-assassination", displayName: "HITMAN World of Assassination" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/1780647523_IGDB-285x380.jpg",
    owner: "IO Interactive",
    starts: -2, ends: 10,
    drops: [
      { id: "d2445da3-effa-11f1-9075-0a58a9feac02", name: "The Solstice Suit", minutes: 60, subs: 0,
        reward: "The Solstice Suit",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/732d75c2-cd78-4702-8c52-aa89ab4460f8.jpeg" },
      { id: "dcfcc46d-effa-11f1-bdcd-0a58a9feac02", name: "The Purple Streak Explosive Duck", minutes: 120, subs: 0,
        reward: "The Purple Streak Duck",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/f660d6be-4047-4f2d-903a-cf15092647b9.png" },
      { id: "00e98324-effb-11f1-9d08-0a58a9feac02", name: "The \"Casino Monarchique\" Chip", minutes: 180, subs: 0,
        reward: "The Casino M Chip",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/03f894ce-d334-4236-880e-41f4008e0cd9.png" },
      { id: "073ea63e-effb-11f1-8ac3-0a58a9feac02", name: "The Purple Streak Baseball Bat", minutes: 240, subs: 0,
        reward: "Purple Streak Baseball",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/7ca36501-fc10-4a46-84ec-9959d7aac15a.png" },
    ],
  },
  {
    id: "1a1d232c-5459-4fc7-95df-112928339a2e",
    name: "DbD | Terrifier",
    game: { id: "491487", slug: "dead-by-daylight", displayName: "Dead by Daylight" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/491487-285x380.jpg",
    owner: "Behaviour Interactive Inc.",
    starts: -1, ends: 9,
    drops: [
      { id: "8c9efb59-e785-11f1-beef-0a58a9feac02", name: "Season's Beatings Badge", minutes: 60, subs: 0,
        reward: "Season's Beatings Badge",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/b1b96f69-ef32-400b-b609-49c533785209.png" },
      { id: "99018b31-e785-11f1-9c07-0a58a9feac02", name: "Christmas Clown Charm", minutes: 180, subs: 0,
        reward: "Christmas Clown Charm",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/f9e1f2f2-1ba1-4157-b7de-778f5f08a11c.png" },
      { id: "a47a637d-e785-11f1-ab91-0a58a9feac02", name: "Art Claus' Wonderland Banner", minutes: 360, subs: 0,
        reward: "Art Claus Banner",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/9475979e-b08b-400d-8051-69045bb2d775.png" },
    ],
  },
  {
    id: "56a88752-5893-48df-aae1-e3ae685e62fe",
    name: "Enshrouded Fae Deer",
    game: { id: "737987407", slug: "enshrouded", displayName: "Enshrouded" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/737987407_IGDB-285x380.jpg",
    owner: "Keen Games",
    starts: -1, ends: 12,
    drops: [
      { id: "68f7be08-c241-11f1-8a95-0a58a9feac02", name: "Fae Deer Farmer Boots & Pants", minutes: 60, subs: 0,
        reward: "Fae Deer Farmer Bottom",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/8371e424-23e6-489f-b4f8-113a5bb59728.png" },
      { id: "7ee73438-c241-11f1-999d-0a58a9feac02", name: "Fae Deer Farmer Gloves", minutes: 90, subs: 0,
        reward: "Fae Deer Farmer Gloves",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/f7e5e372-52fd-4585-88c8-474d7a66330f.png" },
      { id: "8ae7ad62-c241-11f1-9703-0a58a9feac02", name: "Fae Deer Farmer Chest", minutes: 120, subs: 0,
        reward: "Fae Deer Farmer Shirt",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/d8a1bc06-885b-4d53-a9f6-35827b07b39d.png" },
      { id: "99bef7fa-c241-11f1-aee1-0a58a9feac02", name: "Cylindric Pillow", minutes: 180, subs: 0,
        reward: "Cylinder Pillow",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/6a3c0680-c63f-43bc-8637-eaa6e6eea7b8.png" },
      { id: "ae5d2946-c241-11f1-9884-0a58a9feac02", name: "Fae Deer Farmer Hood", minutes: 240, subs: 0,
        reward: "Fae Deer Farmer Hood",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/9f73bbe6-fb5d-4479-8711-48ae5153a9f1.png" },
      { id: "c144fde2-c241-11f1-a4f6-0a58a9feac02", name: "Animal Pillow Set", minutes: 300, subs: 0,
        reward: "Animal Pillow Trio",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/be8be908-a7aa-4177-a166-811aed60e44e.png" },
    ],
  },
  {
    id: "026b7dde-3029-4829-a2cc-099fe42b3697",
    name: "Holiday 2026",
    game: { id: "71375", slug: "star-citizen", displayName: "Star Citizen" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/71375_IGDB-285x380.jpg",
    owner: "Cloud Imperium Games",
    starts: -7, ends: 11,
    drops: [
      { id: "116b0d0d-e2c2-11f1-8539-0a58a9feac02", name: "Myondo Knife", minutes: 0, subs: 1,
        reward: "Myondo Knife",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/db52f3d8-3e7c-487b-b882-4e9140254de6.png" },
      { id: "23642e34-e2c2-11f1-99a9-0a58a9feac02", name: "Piconalia Sweater", minutes: 120, subs: 0,
        reward: "Piconalia Sweater",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/b194a078-77e2-4459-b71b-b3fc89d95d30.png" },
      { id: "31b5b9c1-e2c2-11f1-aa92-0a58a9feac02", name: "Good Gift Sweater", minutes: 240, subs: 0,
        reward: "Good Gift Sweater",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/6c875400-e728-44cf-b76c-18eb50e95ffa.png" },
    ],
  },
];

/** Over by now, so only the campaign history still knows them. */
const PAST: readonly DemoCampaign[] = [
  {
    id: "b46bee93-d30a-459c-b004-a8a7f44a93cd",
    name: "SAB - Y3S3",
    game: { id: "497431", slug: "skull-and-bones", displayName: "Skull and Bones" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/497431_IGDB-285x380.jpg",
    owner: "Ubisoft",
    starts: -33, ends: -12,
    drops: [
      { id: "a36fe2f6-f25c-11f1-ad3d-0a58a9feac02", name: "Ashen Husk", minutes: 30, subs: 0,
        reward: "Ashen Husk",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/1b56b99e-83be-4507-8016-c6099ddfee88.png" },
      { id: "a6ef4ae1-f25c-11f1-9eab-0a58a9feac02", name: "Clotweave", minutes: 60, subs: 0,
        reward: "Clotweave",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/392aee76-540f-4f77-964b-b77178687514.png" },
      { id: "ab3f62f4-f25c-11f1-9eff-0a58a9feac02", name: "Agony's Reach", minutes: 120, subs: 0,
        reward: "Agony's Reach",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/8a659d76-38ac-4b02-b549-379610d607ac.png" },
      { id: "b17f57b4-f25c-11f1-849d-0a58a9feac02", name: "Jawrend", minutes: 180, subs: 0,
        reward: "Jawrend",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/c117d497-7e96-48d6-ad77-c6309f061d54.png" },
    ],
  },
  {
    id: "9bf36109-df42-4cb5-99fe-966e88f3830d",
    name: "Astartes II Celebration",
    game: { id: "223869970", slug: "warhammer-40-000-space-marine-ii", displayName: "Warhammer 40,000: Space Marine II" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/223869970_IGDB-285x380.jpg",
    owner: "Saber Interactive",
    starts: -50, ends: -24,
    drops: [
      { id: "5a7b729b-f225-11f1-bba1-0a58a9feac02", name: "Retributors Left Pauldron", minutes: 30, subs: 0,
        reward: "Retributors Left Pauldron",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/bbd6e02c-e907-4318-9b85-fb600fa3828c.jpeg" },
      { id: "04f80e4f-f226-11f1-98ba-0a58a9feac02", name: "Retributors Breastplate", minutes: 60, subs: 0,
        reward: "Retributors Breastplate",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/3f4dd6ae-313d-4445-a311-e08b24c854eb.jpeg" },
      { id: "0be93f7b-f226-11f1-941f-0a58a9feac02", name: "Retributors Helmet", minutes: 120, subs: 0,
        reward: "Retributors Mk VII Helmet",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/6d2a8f26-f639-4d52-9c0d-4a2b3dd58f2a.jpeg" },
    ],
  },
  {
    id: "dbd7a3e1-735b-438c-8795-fd45448aa712",
    name: "New Life Festival",
    game: { id: "65654", slug: "the-elder-scrolls-online", displayName: "The Elder Scrolls Online" },
    boxArt: "https://static-cdn.jtvnw.net/ttv-boxart/65654_IGDB-285x380.jpg",
    owner: "ZeniMax Online Studios",
    starts: -19, ends: -4,
    drops: [
      { id: "48becb2d-f7dd-11f1-94eb-0a58a9feac02", name: "100x Trade Bars", minutes: 60, subs: 0,
        reward: "100x Trade Bars",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/41ebc7f3-bb30-48db-8e61-913f86f18220.jpeg" },
      { id: "6843f62d-f7dd-11f1-b4b4-0a58a9feac02", name: "100x Trade Bars", minutes: 180, subs: 0,
        reward: "100x Trade Bars",
        image: "https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/41ebc7f3-bb30-48db-8e61-913f86f18220.jpeg" },
    ],
  },
];

function changeover(now: number, days: number): number {
  return Math.floor((now + days * DAY_MS) / DAY_MS) * DAY_MS + CHANGEOVER_MS;
}

function toCampaign(c: DemoCampaign, now: number): Campaign {
  return {
    id: c.id,
    name: c.name,
    game: { ...c.game, boxArtUrl: c.boxArt },
    owner: { name: c.owner, type: "" },
    startsAt: changeover(now, c.starts),
    endsAt: changeover(now, c.ends),
    drops: c.drops.map((d) => ({
      id: d.id,
      name: d.name,
      benefits: [{ name: d.reward, imageUrl: d.image }],
      requiredMinutes: d.minutes,
      requiredSubs: d.subs,
      startsAt: null,
      endsAt: null,
    })),
  };
}

export const runningCampaigns = (now: number) => RUNNING.map((c) => toCampaign(c, now));
export const pastCampaigns = (now: number) => PAST.map((c) => toCampaign(c, now));

/** Minutes watched so far, by game slug. Every campaign not listed is untouched. */
export const MINUTES_WATCHED: Readonly<Record<string, number>> = {
  "marvel-rivals": 72,
  "rust": 205,
  "once-human": 240,
  "the-finals": 48,
  "star-citizen": 35,
  "skull-and-bones": 180,
  "warhammer-40-000-space-marine-ii": 75,
  "the-elder-scrolls-online": 180,
};

/** The one campaign that waits for a game account, by game slug. */
export const UNLINKED: Readonly<Record<string, string>> = {
  "sea-of-thieves": "https://www.seaofthieves.com/",
};

/** Games followed for their drops, and how many days apart they usually run them. */
export const FOLLOWED: Readonly<Record<string, number>> = { "rust": 14, "warframe": 21 };

/** A regular past for one game, so its card can say how often it runs drops. */
export function pastActivity(now: number, everyDays: number): GameActivity {
  const past = Array.from({ length: 8 }, (_, i) => {
    const startsAt = changeover(now, -(i + 1) * everyDays - 4);
    return { startsAt, endsAt: startsAt + 7 * DAY_MS };
  });
  return { lastEndedAt: past[0]!.endsAt, past };
}
