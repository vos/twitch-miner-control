# Demo Mode and README Screenshots Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the real app on simulated data with `pnpm demo`, take the README screenshots from it with `pnpm screenshots`, and boot it in `pnpm test`.

**Architecture:** A seeder writes a complete `DATA_DIR` (config, campaign cache, SQLite history, `world.json`). The unmodified backend then runs against it with `PYTHON_DIR=python/demo`, whose three scripts read `world.json` instead of talking to Twitch. A Node preload shifts the clock and blocks outbound `fetch`.

**Tech Stack:** TypeScript (ESM, NodeNext), better-sqlite3, vitest, Python 3 standard library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-23-demo-mode-screenshots-design.md`

## Global Constraints

- No change to existing files in `apps/*/src`, `python/*.py`, `python/helpers` or `vendor/miner`.
- The fake Python scripts import only the standard library (CI's Node job has no uv environment) and connect only to `DOORBELL_URL`.
- Never read or write `.devdata`. The demo folder is `.devdata-demo` (already ignored by `.devdata*/`).
- Seeded data is written through `openDb`, `History`, `Streamers`, `DailyPoints`, `NotifyStore`, `CampaignHistory` and validated by `configSchema`; raw SQL only where none of them has a writer.
- `seedDemo` never calls `Date.now()` or `Math.random()`: the same `now` gives the same data.
- Demo password `demo`, default port `8090`, so it runs beside `pnpm dev`.
- Show changes and wait for the user's approval before each commit, unless they choose another rhythm. Commit to `main`. Pushing `screenshots` needs its own go-ahead.

## Review Focus

- Pointing the seeder at a folder that is not a demo folder: it must refuse and delete nothing (Task 1).
- An invented name that is a real Twitch account: replaced before anything is published (Task 1).
- The backend trying to reach the internet, for example the update check: blocked, app still works (Task 3).
- Stopping `pnpm demo` with Ctrl+C: no backend or Python process left behind (Task 3).
- An image from the CDN failing to load: the screenshot run fails instead of saving a gap (Task 4).

## Files

| File | Responsibility |
|---|---|
| `apps/backend/src/demo/cast.ts` | The invented account, streamers and gift subs |
| `apps/backend/src/demo/campaigns.ts` | Real campaigns with windows relative to now, and the demo progress |
| `apps/backend/src/demo/seed.ts` | `seedDemo`: writes the data folder |
| `apps/backend/src/demo/preload.ts` | Clock shift and `fetch` block, loaded with `--import` |
| `apps/backend/src/demo/launch.ts` | `startDemo`: seeds, spawns the backend, waits for it |
| `apps/backend/src/demo/cli.ts` | `pnpm demo` |
| `python/demo/world.py` | Reads `world.json`, keeps live balances in `live.json` |
| `python/demo/helpers/state.py`, `login.py`, `python/demo/run.py` | The three fakes |
| `scripts/screenshots.mjs`, `scripts/publish-screenshots.sh` | Take and publish the images |

---

### Task 1: Seeded data folder

**Files:**
- Create: `apps/backend/src/demo/cast.ts`, `campaigns.ts`, `seed.ts`
- Test: `apps/backend/src/demo/seed.test.ts`

**Interfaces:**
- Produces: `seedDemo(dir: string, now: number): World`, also written to `<dir>/world.json`.
- Produces `World` (exported from `seed.ts`, all JSON):
  - `account: string`
  - `streamers: Record<login, { channelId, displayName, avatarUrl, points: number, live: { streamId, startedAt: number } | null, multiplier: number | null, goal: { title, contributed, needed } | null, game: string | null, title: string | null, viewers: number | null, campaignIds: string[], gain: number }>` (`gain` is what one watch tick earns)
  - `watching: string[]` (two live logins)
  - `giftSubs`: rows in the shape `_gift_sub` returns in `python/helpers/state.py`
  - `inventory`, `links`, `earned`, `claims`: the shapes the real `inventory` op returns
  - `campaigns: Campaign[]` and `directory: Record<slug, { login, channelId, viewers }[]>`

- [ ] **Step 1: Write the failing tests**, each on a fresh `mkdtemp` folder with `NOW = new Date(2026, 11, 14, 19, 40).getTime()`:

```ts
it("writes a config the app accepts", () => {
  seedDemo(dir, NOW);
  const config = configSchema.parse(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")));
  expect(config.streamers.length).toBeGreaterThanOrEqual(10);
  expect(config.subscriptions.length).toBeGreaterThanOrEqual(2);
  expect(config.followedGames.length).toBeGreaterThanOrEqual(1);
});
it("gives the same data for the same time", () => {
  expect(seedDemo(dir, NOW)).toEqual(seedDemo(otherDir, NOW));
});
it("ends history at the balances the fake Twitch reports", () => {
  const world = seedDemo(dir, NOW);
  const history = new History(openDb(join(dir, "history.db")));
  for (const [login, s] of Object.entries(world.streamers)) {
    expect(history.latest(login)).toBe(s.points);
  }
});
it("covers months of days, with untracked gaps", () => {
  seedDemo(dir, NOW);
  const db = openDb(join(dir, "history.db"));
  const days = db.prepare("SELECT COUNT(DISTINCT day) AS n FROM daily_points").get() as { n: number };
  expect(days.n).toBeGreaterThan(80);
  expect(new History(db).observedSpans(NOW - 90 * 86_400_000, NOW).length).toBeGreaterThan(1);
});
it("refuses a folder that is not a demo folder", () => {
  writeFileSync(join(dir, "config.json"), "{}");
  expect(() => seedDemo(dir, NOW)).toThrow(/not a demo folder/);
  expect(readFileSync(join(dir, "config.json"), "utf8")).toBe("{}");
});
it("reseeds its own folder", () => {
  seedDemo(dir, NOW);
  expect(() => seedDemo(dir, NOW + 86_400_000)).not.toThrow();
});
```

- [ ] **Step 2:** Run `pnpm --filter @app/backend exec vitest run src/demo/seed.test.ts`. Expected: FAIL, cannot find `./seed.js`.
- [ ] **Step 3: Write `cast.ts`.** 10 to 12 streamers with varied games, schedules and earning rates; about half live at `now`; one with a community goal, one with a multiplier, one disabled in the config. Avatars are `data:image/svg+xml` strings: initials on a two-colour gradient. Three gift subs, one of them on a channel not in the roster.
- [ ] **Step 4: Check the names.** Query `user(login:)` on `https://gql.twitch.tv/gql` without a session, using the Client-Id in `twitch/categories.ts`, for every login including the account, gifters and directory channels. Expected: `null` for all. Replace any that exist.
- [ ] **Step 5: Write `campaigns.ts`.** About 12 real campaigns over 8 games from `.devdata/campaigns.json`, copied as literals with `startsAt`/`endsAt` as day offsets from `now`. Copy only campaign data. The demo progress covers: one nearly finished, one partly claimed, one fully collected, one needing an account link, one sub-only. Three past campaigns go to `CampaignHistory`.
- [ ] **Step 6: Write `seed.ts`.** Marker for "demo folder" is an existing `world.json`; an empty or missing folder is fine. 120 days of `daily_points`, 21 days of `point_snapshots` and sessions, two multi-hour outages, one stopped-miner stretch, 25 events, 8 inbox notifications of different kinds. Randomness comes from a small seeded generator. `campaigns.json` gets `fetchedAt: now`, so nothing is fetched.
- [ ] **Step 7:** Run the tests from Step 2. Expected: PASS. Then `pnpm --filter @app/backend exec tsc --noEmit -p .`, no errors.
- [ ] **Step 8: Commit** `feat(demo): seed a data folder with simulated data`

### Task 2: Fake Python scripts

**Files:**
- Create: `python/demo/world.py`, `python/demo/run.py`, `python/demo/helpers/state.py`, `python/demo/helpers/login.py`
- Test: `python/tests/test_demo.py`

**Interfaces:**
- Consumes: `world.json` from the working directory (Task 1). Tests use a small hand-written one.
- Produces: the ops of the real helper (`ping`, `check_login`, `lookup`, `followers`, `state`, `profiles`, `drops`, `inventory`, `gift_subs`, `directory`, `channel_campaigns`) with the same response keys.
- Produces environment variables: `DEMO_FROZEN_AT_MS` holds the clock at one time and stops all activity after startup.

- [ ] **Step 1: Write the failing tests.** Run the scripts as subprocesses with `sys.executable`, the way production spawns them:

```python
def test_answers_every_op_the_real_helper_has(world_dir):
    real = set(re.findall(r'op == "(\w+)"', REAL_STATE.read_text()))
    for op in real:
        assert ask(world_dir, {"id": 1, "op": op, **ARGS.get(op, {})})["ok"], op

def test_state_row_has_the_real_keys(world_dir):
    row = ask(world_dir, {"id": 1, "op": "state", "streamers": ["demo_one"]})["data"]["streamers"][0]
    assert set(row) == {"username", "channelId", "displayName", "points", "isOnline",
                        "pointsEnabled", "streamId", "streamStartedAt", "multiplier",
                        "claimPending", "goal"}

def test_unknown_streamer_does_not_exist(world_dir):
    assert ask(world_dir, {"id": 1, "op": "lookup", "username": "nobody_here"})["data"]["exists"] is False

def test_miner_gain_shows_in_the_next_state(world_dir, doorbell_server):
    ring = run_miner_until(world_dir, doorbell_server, "GAIN_FOR_WATCH")
    row = ask(world_dir, {"id": 1, "op": "state", "streamers": [ring["streamer"]]})["data"]["streamers"][0]
    assert row["points"] == ring["balance"]

def test_scripts_use_only_the_standard_library():
    for path in DEMO.rglob("*.py"):
        assert imported_modules(path) <= sys.stdlib_module_names | {"world"}
```

- [ ] **Step 2:** Run `uv run pytest python/tests/test_demo.py`. Expected: FAIL, scripts missing.
- [ ] **Step 3: Write `world.py` and `helpers/state.py`.** `drops` returns the dict `_next_drop` documents, computed from `campaigns` and `inventory`. `live.json` holds balances and drop minutes that changed since seeding, and is replaced atomically.
- [ ] **Step 4: Write `run.py`.** On start it prints a short startup log and rings `CHANGING_WATCH_SLOTS` with `watching`. Then, unless the clock is frozen, it ticks every 10 seconds: watch gains, sometimes a claimed bonus, and a minute of drop progress. Event names come from upstream's `Events`; payload keys are those in `DoorbellHandler.handle`. Log lines carry ` - LEVEL - `, which the Logs page reads. It exits promptly on SIGTERM. `DEMO_TICK_SECONDS` overrides the interval for tests.
- [ ] **Step 5: Write `login.py`:** one `code` frame with the code `DEMO-CODE`, then `ok` after 5 seconds, with the fields the real script sends.
- [ ] **Step 6:** Run `uv run pytest`. Expected: PASS, existing tests included.
- [ ] **Step 7: Commit** `feat(demo): add stand-ins for the miner and Twitch helpers`

### Task 3: `pnpm demo` and the automated test

**Files:**
- Create: `apps/backend/src/demo/preload.ts`, `launch.ts`, `cli.ts`
- Test: `apps/backend/src/demo/launch.test.ts`
- Modify: `package.json` (script `demo`), `.gitignore` and `.dockerignore` (`.dist-test`)

**Interfaces:**
- Consumes: `seedDemo` (Task 1), `python/demo` and its variables (Task 2).
- Produces: `startDemo(o: { distDir: string; dataDir: string; port: number; staticRoot?: string; now?: number }): Promise<{ url: string; password: string; stop(): Promise<void> }>`. It resolves once `/api/status` reports the miner `RUNNING`.

- [ ] **Step 1: Write the failing test.** `beforeAll` builds with `tsc -p tsconfig.json --outDir .dist-test`, so it neither depends on nor restarts a running `pnpm dev`; it then calls `startDemo` with a fixed `now` and a free port, and signs in through `/api/session`.

```ts
it("serves the seeded streamers", async () => {
  const { streamers } = await get("/api/streamers");
  expect(streamers.map((s) => s.username)).toEqual(expect.arrayContaining(enabledLogins));
  expect(streamers.some((s) => s.isOnline)).toBe(true);
});
it("runs the miner signed in", async () => {
  expect(await get("/api/status")).toMatchObject({ miner: "RUNNING", loginRequired: false });
});
it("shows campaigns with progress", async () => {
  const { campaigns } = await get("/api/campaigns");
  const statuses = campaigns.flatMap((c) => c.drops.map((d) => d.status));
  expect(statuses).toEqual(expect.arrayContaining(["in-progress", "claimed", "not-started"]));
});
it("has points in the insights calendar", async () => {
  expect(JSON.stringify(await get("/api/insights/calendar"))).toMatch(/"earned":[1-9]/);
});
it("reports no newer release, since outbound requests are blocked", async () => {
  expect((await get("/api/status")).latestVersion ?? null).toBeNull();
});
it("leaves no process behind", async () => {
  await demo.stop();
  await expect(fetch(demo.url)).rejects.toThrow();
  expect(pythonProcessesIn(dataDir)).toEqual([]);   // by /proc/*/cwd
});
```

  Adjust field names to the actual responses, not the assertions' meaning.

- [ ] **Step 2:** Run `pnpm --filter @app/backend exec vitest run src/demo/launch.test.ts`. Expected: FAIL, cannot find `./launch.js`.
- [ ] **Step 3: Write `preload.ts`.** If `DEMO_FROZEN_AT_MS` is set, replace `Date` with a subclass that returns it from `now()` and `new Date()` without arguments. Replace `fetch` with one that rejects any host other than `127.0.0.1`.
- [ ] **Step 4: Write `launch.ts` and `cli.ts`.** Spawn `node --import <preload> <distDir>/index.js` with an explicit environment: inherit only `PATH`, `HOME`, `TZ` and `LANG`, so a user's `.env` cannot leak in. `cli.ts` uses `.devdata-demo`, honours `PORT`, prints the URL and password, and stops the demo on SIGINT and SIGTERM. Root script: `"demo": "pnpm run build && node apps/backend/dist/demo/cli.js"`.
- [ ] **Step 5:** Run Step 2's command, then `pnpm test`. Expected: PASS.
- [ ] **Step 6: Try it.** Run `pnpm demo`, visit every screen with Playwright, check for console errors and that points tick up. Press Ctrl+C and confirm with `ps` that nothing is left.
- [ ] **Step 7: Commit** `feat(demo): run the app on simulated data with pnpm demo`

### Task 4: Screenshots and README

**Files:**
- Create: `scripts/screenshots.mjs`, `scripts/publish-screenshots.sh`
- Modify: `package.json` (scripts `screenshots`, `screenshots:publish`; dev dependency `playwright`), `.gitignore` (`/screenshots/`), `README.md`, `CLAUDE.md`

**Interfaces:**
- Consumes: `startDemo` from `apps/backend/dist/demo/launch.js`.
- Produces: `screenshots/{dashboard,activity,streamer,drops,insights,settings,streamer-settings,mobile}.png`.

- [ ] **Step 1: Add Playwright** with `pnpm add -Dw playwright@^1.63.0`, the version whose browser this container already has. Installing it downloads no browser.
- [ ] **Step 2: Write `screenshots.mjs`.** Run with `TZ=UTC`, `now` = 2026-12-18 19:40 UTC. Desktop 1440x900, phone 390x844, both at scale 2, locale `en-US`, reduced motion, `page.clock.setFixedTime`. An init script pins the uptime and the CPU and memory readings in status responses and frames, since those come from the real process. Before each shot, wait for fonts and images; exit with an error naming the URL if any image failed.
- [ ] **Step 3: Verify.** Run `pnpm screenshots` twice and compare `sha256sum screenshots/*`. Expected: identical. Look at every image: no cut-off content, no real streamer or account name.
- [ ] **Step 4: Show the images to the user** and adjust until they approve.
- [ ] **Step 5: Write `publish-screenshots.sh`.** With a temporary `GIT_INDEX_FILE`, add only `screenshots/*.png` at the tree root, `git commit-tree` without a parent, and force-push that commit to `refs/heads/screenshots`. The working tree, index and current branch stay untouched. Fail if there are none; `screenshots.mjs` replaces the images only once every shot has worked, so the folder always holds a full set. `--dry-run` prints the commit's file list and pushes nothing.
- [ ] **Step 6: Verify** with `--dry-run`: eight files listed, `git status` unchanged.
- [ ] **Step 7: Update the docs.** README: the dashboard image under the introduction, the others in a "Screenshots" section, with alt text, from `https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/<name>.png`, noting that the data is simulated. CLAUDE.md: the three commands, and that a new helper op also needs one in `python/demo`.
- [ ] **Step 8: Commit** `docs: add screenshots of the app to the README`
- [ ] **Step 9: Publish, only when the user says so.** Push the `screenshots` branch before `main`, so the README never shows broken images. Check that each URL returns 200.
