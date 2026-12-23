<p align="center">
  <img src="docs/logo.png" alt="" width="240">
</p>

# Twitch Miner Control

A self-hosted web control panel for
[Twitch Channel Points Miner](https://github.com/mpforce1/Twitch-Channel-Points-Miner).
Collect Twitch drops without hunting for channels, track the channel points
you earn, and configure the miner from a browser instead of editing its
Python config file, `run.py`, by hand.

The miner on its own is a Python script you set up in code and follow
through its log. This app runs it for you, finds channels for the drop
campaigns you want, and keeps a history of every stream, every point and
every drop. It runs in one Docker container, on a home server or a
Raspberry Pi. The miner itself is vendored as a submodule and imported
directly, so this project tracks upstream rather than reimplementing it.

## Features

**Drops without the busywork**

- See every running drop campaign: what each drop awards, how long you
  have to watch for it, and how far along you already are.
- Subscribe to a campaign and the app finds live channels that are running
  it and keeps the miner watching one of them. A channel that stops making
  progress is swapped for another.
- Follow a game and every new campaign it runs is subscribed for you as it
  appears. The app also tells you how often the game usually runs drops.
- Warns when a campaign will not pay out because your game account is not
  linked, and links to the page that fixes it.
- A history of every campaign you made progress on, and what you earned,
  kept after the campaign ends.

**Track the channel points you earn**

- A live dashboard: each streamer's balance, what it earned in the last 24
  hours, whether the channel is live, which channels the miner is watching
  and how far along the current drop is. Gains appear about a second after
  the miner reports them.
- Open a streamer for its full history. A chart of points gained by hour or
  by day. Every stream with how long it was mined and what it earned. A
  day-by-day strip of when the channel was live and how much of that was
  mined. A grid of the hours it is usually live.
- Honest numbers: time the app was not running is shown as "not tracked"
  rather than "offline", and points earned while it was away are not
  credited to the moment it came back.
- **Insights**: a calendar of points earned per day, and weekly and
  monthly recaps with your top channels and miner uptime, exportable as an
  image.
- Every gift sub on your account, including channels you do not mine.

**Configure and control everything from the browser**

- Add, reorder and switch off streamers, or mine every channel you follow.
- Per-streamer settings for drops, watch streaks, community goals, raids,
  chat presence and predictions, including bet strategy and filters, with
  defaults for all channels.
- **Save** your changes without interrupting the miner, or **Save &
  Restart** to apply them at once.
- Sign in to Twitch with a device code, and start, stop or restart the
  miner from the sidebar.
- The miner's console output and the app's own decisions, on the **Logs**
  page.
- A command palette (Ctrl/⌘ + K) to jump to any streamer, campaign or
  screen.

**Know what happens while you are away**

- An inbox for miner crashes, an expired Twitch session, restarts, drops
  claimed and campaigns ending.
- Browser notifications with the app closed: when a streamer goes live, a
  drop is claimed, or the miner needs attention, plus an optional daily
  digest.
- A notice in the sidebar when a new release is out.

## ⚠️ Run this on your LAN only

There is no TLS and no per-user accounts. Access is a single shared
`APP_PASSWORD` sent over plain HTTP, so anyone who can reach the port can
watch it go by and then log in themselves. Failed logins are throttled, but
that does nothing about a password read straight off the wire. **Do not
port-forward this, and do not put it on a public host.** If you need it away
from home, put it behind a VPN such as WireGuard or Tailscale.

Running a points miner also violates the
[Twitch Terms of Service](https://www.twitch.tv/p/legal/terms-of-service/)
and can get the account it signs in as suspended. Use an account you are
willing to lose.

### Putting it behind a reverse proxy

A proxy such as Caddy, nginx or Traefik can terminate TLS in front of this
app, which fixes the plaintext problem — the password and session cookie stop
crossing the network in the clear. It does **not** turn this into something
safe to expose publicly. Access is still one shared password with no second
factor, and a public endpoint is reachable by people who guess passwords for
a living. **A VPN is still the better answer**; reach for a proxy when you
need real HTTPS on your own network, or when a VPN genuinely is not an
option.

If you do it, do it with both of these set (see `.env.example`):

    SECURE_COOKIE=1     # cookie never sent over plain HTTP
    TRUST_PROXY=1       # throttle sees real client IPs, not the proxy's

and bind the container to loopback so the proxy is the only way in — swap
the `ports:` entry in your `compose.yaml` for:

    ports:
      - "127.0.0.1:8080:8080"

Without that last part the app is still listening on every interface, and
the proxy is a front door next to an open window.

Two things the app does for you, and one it does not:

- Failed logins are throttled per client address — ten wrong passwords buys
  a 15 minute lockout, so the password is not open to fast guessing.
- `SECURE_COOKIE=1` marks the session cookie `Secure`, so a browser will not
  send it over plain HTTP even if something later reaches the app by HTTP.
- There is still no second factor and no per-user accounts. If the password
  is guessed, the miner and its Twitch session are gone. Adding authentication
  at the proxy — basic auth, or an SSO forward-auth — puts a second lock in
  front of the first, and is worth doing if this is reachable from outside
  your network.

## Disclaimer

Quoting
[upstream](https://github.com/mpforce1/Twitch-Channel-Points-Miner#disclaimer),
which applies to this control panel too:

> This project comes with no guarantee or warranty. You are responsible for
> whatever happens from using this project. It is possible to get soft or hard
> banned by using this project if you are not careful. This is a personal
> project and is in no way affiliated with Twitch.

## Quick start

Requires Docker with the Compose plugin. Nothing else — no clone, no
Node, no Python. The image is published to the GitHub Container Registry
and built for both `linux/amd64` and `linux/arm64`, so it runs on an
ordinary PC or server as well as on a Raspberry Pi 4/5 or Apple Silicon.

Make a directory to keep the app's data in, fetch the Compose file, and
start it:

    mkdir twitch-miner-control && cd twitch-miner-control
    curl -o compose.yaml https://raw.githubusercontent.com/vos/twitch-miner-control/main/compose.prod.yaml
    echo "APP_PASSWORD=choose-something" > .env
    docker compose up -d

Open http://localhost:8080, unlock with your password, then go to
**Twitch account** and sign in with the device code. Add streamers on the
**Streamers** screen and press **Save & Restart**. To collect drops, open
**Drops** and subscribe to a campaign or follow a game.

Config, point history and the Twitch cookies live in `./data`, next to the
Compose file and mounted into the container — back that up, and keep it out
of anywhere public, since the cookies are a signed-in Twitch session.

Log timestamps are written in UTC unless you say otherwise. To read them in
your own time, add a `TZ` line to `.env` with a tz database name and
recreate the container:

    echo "TZ=Europe/Berlin" >> .env
    docker compose up -d

This is applied when the miner writes each line, so it changes new lines
only — the ones already in the log keep the offset they were written with.

### Updating

`:latest` follows the newest release. Pull it and recreate the container;
your `./data` directory is untouched.

    docker compose pull
    docker compose up -d

To stay on a fixed version instead, replace `:latest` in your
`compose.yaml` with a release tag — `:1`, `:1.2` or `:1.2.3`. The
published tags are listed on the
[package page](https://github.com/vos/twitch-miner-control/pkgs/container/twitch-miner-control).

### Building the image yourself

Only needed if you want to change the code, or run a commit that has not
been published yet. The `--recurse-submodules` matters: the build imports
the vendored miner from `vendor/miner`, and without it the image builds
against an empty directory.

    git clone --recurse-submodules https://github.com/vos/twitch-miner-control.git
    cd twitch-miner-control
    echo "APP_PASSWORD=choose-something" > .env
    docker compose up -d

The checkout has its own `compose.yaml` with a `build:` section, so this
one compiles the image locally instead of pulling it — no download step,
and no relation to the file the quick start fetches. If you already cloned
without the submodule, `git submodule update --init` fixes it in place.

## How it works

A Fastify backend serves the API and the built frontend on one port, and
runs the miner as a Python child process it can stop and restart. The
miner reports what happens as events, which update the dashboard over
server-sent events as they arrive. Twitch is polled for what events don't
cover, and much less often while nobody has the dashboard open.

- `apps/backend` — Fastify + SQLite (`better-sqlite3`), TypeScript.
- `apps/frontend` — React 19 + Mantine, built by Vite.
- `python/` — the miner entry point (`run.py`), config translation
  (`miner_config.py`) and helpers for login and state.
- `vendor/miner` — upstream, as a git submodule, imported directly.

### Drops

The **Drops** page lists every running Twitch drop campaign, what each
drop awards, how long you have to watch for it, and how far along you
already are.

Those two halves come from two different places, and the page says so:

- **The campaign list** comes from the
  [Fenrisapps Twitch Drops Tracker](https://twitch-drops.fenrisapps.com/),
  not from Twitch. Twitch's own campaign query sits behind Kasada bot
  detection: it answers `IntegrityCheckFailed` for that one field, and
  an integrity token does not satisfy it, so a script cannot read it.
  Getting past that would mean driving a headless browser at an anti-bot
  system, which breaks on their next change and risks the account.
- **Your progress** comes from Twitch, using the session the miner
  already holds. That query is not gated.

Because the list is a third party's, it can differ from what
`twitch.tv/drops/campaigns` shows you, and it will break if they change
how their site serves data. The page reports that plainly rather than
showing an empty list: "the campaign list could not be loaded" is a
different statement from "no campaigns are running", and only one of
them is a claim about Twitch.

Campaigns are cached for 24 hours (they barely change once published)
and your progress for ten minutes; both ages are shown, and **Refresh**
re-reads both on demand.

**Following games.** *Follow games* on the Drops page searches Twitch's
category list (by name, or paste a Twitch game ID) and follows the games
you tick. Whenever a followed game has a drop campaign, the app
subscribes to it for you, marked **Auto**, and it takes its place in the
campaign queue like any other. **Skip** on an Auto subscription stops
that campaign only: it stays listed as skipped, **Unskip** brings it back,
and the game's future campaigns are still added. Unfollowing a game keeps
the subscriptions it already made. The search asks Twitch directly
and needs no login. Between campaigns, each followed game says when its
drops last ran and, where its campaigns come at regular intervals, about
how often ("usually every ~2 weeks"), from the tracker's campaign
history; the search shows when each result last ran drops.

**History.** The **History** view lists every campaign your account made
progress on, whether through this app or watching elsewhere, with what
you earned. The app keeps its own record, updated every 15 minutes while
a campaign runs, so a campaign stays listed after it ends and leaves the
campaign list.

**How a subscribed campaign is watched.** Each subscription gets a small
pool of live channels for its game, preferring ones Twitch says are
running that campaign. One of the miner's two watch slots always goes to
a live channel from the highest-ranked pool, one the miner can progress a
drop on where the pool has one; your own streamers share the other. A
pool with a live channel is kept, unless its campaign stops progressing
for 45 minutes, in which case those channels are swapped for others.
**Re-resolve now** fetches a fresh pool straight away.

**Linking your game account.** Most campaigns pay out only once your game
account is linked to Twitch (the campaign's page on Twitch has the
button). The per-streamer **Drops** setting decides what the miner does
about it: **Linked accounts**, the default, progresses only campaigns
whose account is linked; **All campaigns** progresses the rest too; **Off**
leaves drops alone on that channel. A subscription to a campaign you have
not linked therefore makes no progress under the default. The Drops page
marks such a campaign **Game account not linked**, with a **Link account**
button when Twitch gives a link, and its subscription row reads **not
linked**. Its pool is not swapped out as stalled meanwhile, since other
channels would not link the account.

### Notifications

The **bell** in the header is an inbox of what happened while you were
away: miner crashes, an expired Twitch session, restarts, drops claimed,
campaigns completed or about to end, and new releases. It needs no setup.

**Browser notifications** reach you with the app closed. Open
**Notifications** in the sidebar and press **Turn on notifications** in
each browser you want them in. Nothing is sent until you do. Every
browser has its own settings: which events, which streamers count for
"went live", quiet hours (with miner problems optionally let through),
and an optional daily digest. **Miner error** is off by default: the
miner reports every failed Twitch request, so it sends at most one an
hour and counts the rest; the activity feed lists them all.

Browsers only allow this on a secure page:

- over **HTTPS**, so put the app behind a reverse proxy (see
  [Putting it behind a reverse proxy](#putting-it-behind-a-reverse-proxy)), or
- on **localhost**, opened on the machine the app runs on.
- On **iPhone and iPad** (iOS 16.4 or later), add the app to the Home
  Screen first (Share → Add to Home Screen), then turn notifications on
  from there.

Chrome and Edge put a **Cancel restart** button on the restart notice. In
Firefox and Safari, click the notice to open the dashboard, which has the
same button. While any browser is set to receive restart notices, the
drops engine waits three minutes before restarting instead of one.

Notifications are delivered through your browser maker's push service
(Google, Mozilla or Apple), so the app needs outbound internet access.
They are end-to-end encrypted, and the push service cannot read them. The
app's key pair is `data/vapid.json`. If it is deleted, each browser
re-subscribes the next time it opens the app. If a browser stops receiving
notifications, open **Notifications** there and turn them on again.

#### Other services: Telegram, Discord, Matrix, Pushover, Gotify, webhooks

The miner itself can also push its own events to these. They are
deliberately **not** configurable from the web UI: they carry bot tokens
and webhook URLs, and this app serves a single shared password, over
plain HTTP unless you add a proxy. Set them by hand instead.

Add them to the `handlers=[...]` list in `python/run.py`:

    handlers=[
        doorbell(DOORBELL_URL, DOORBELL_TOKEN),
        telegram(
            chat_id=123456789,
            token="123456789:your-bot-token",
            events=[Events.STREAMER_ONLINE, Events.PREDICTION_LOSE],
        ),
    ],

importing whichever integrations you use from
`TwitchChannelPointsMiner.classes.events.handlers.hooks` (`telegram`,
`discord`, `webhook`, `matrix`, `pushover`, `gotify`) and `Events` from
`TwitchChannelPointsMiner.classes.events.Events`. Keep the `doorbell(...)`
entry: it is how the app's own event feed, activity lines and watch badges
hear from the miner. Upstream's
[advanced configuration guide](https://github.com/mpforce1/Twitch-Channel-Points-Miner/blob/main/docs/guides/advanced-configuration.md#handlers)
lists every option, and its
[migration notes](https://github.com/mpforce1/Twitch-Channel-Points-Miner/discussions/57)
cover an older run file: the `BET_*` events are now `PREDICTION_*`.

Restart the miner from the dashboard to pick the change up.

**If you run the published image**, `run.py` lives inside it and your edit is
lost on the next `docker compose pull`. Copy the file out once and mount your
copy over it:

    docker compose cp twitch-miner-control:/app/python/run.py ./run.py

then add to your `compose.yaml`:

    volumes:
      - ./data:/data
      - ./run.py:/app/python/run.py:ro

Re-copy the file after an upgrade that changes `run.py` upstream, or your
pinned copy will keep overriding the new one.

## Development

Runs the backend and frontend directly, without Docker. Requires
Node 24+, [pnpm](https://pnpm.io) and [uv](https://docs.astral.sh/uv/) —
or the dev container below, which comes with all three preinstalled.

    git submodule update --init      # vendor/miner
    pnpm install
    uv sync                          # creates .venv the helpers run from
    cp .env.example .env             # then set APP_PASSWORD
    pnpm dev

Open the Vite URL it prints (http://localhost:5173), **not** port 8080 —
Vite serves the UI with hot reload and proxies `/api` to the backend.

`pnpm dev` runs three watchers, named after the tool each one runs:
`dev:tsc` recompiles the backend, `dev:node` restarts it, and `dev:web`
serves the frontend through Vite. Editing backend TypeScript restarts the
server automatically. Ctrl-C stops all three.

Dev mode reads its configuration from `.env` (see `.env.example` for
what each variable does) and keeps its data in `./.devdata`, so it never
touches the `./data` volume Docker mounts.

### Miner logs

The miner writes its own log file to `<data dir>/logs`, rotated daily
with seven days kept. `MINER_LOG_LEVEL` sets how much goes into it
(`DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL`; default `INFO`) —
upstream's own default is `DEBUG`, which is mostly websocket keepalives
and connection chatter and reached 267MB in a day. Set it to `DEBUG`
while diagnosing a miner problem, then put it back.

This is separate from the **Logs** page in the UI, which shows the
miner's console output and is not affected by this setting.

### App event log

The backend keeps its own log of what *it* decided, separate from the
miner's. It records the things the miner's own output cannot show: which
channels a drop subscription resolved to and why, when a pool was left
alone because one of its streamers was still live or replaced because
its campaign stopped progressing, every automatic
restart along with the crash count that justified it, and the actions
taken through the UI.

It is written to `<data dir>/logs/app.ndjson`, one JSON object per line,
so it can be read back long after the fact:

```sh
jq -c 'select(.component=="drops")' ./data/logs/app.ndjson
```

The same events appear in the UI under **Logs → App events**, where they
can be filtered by level and component. That view survives a backend
restart — it is seeded from the file on boot — which the miner log tab
is not.

`APP_LOG_LEVEL` sets how much is recorded (`trace`, `debug`, `info`,
`warn`, `error`, `fatal`, `silent`; default `info`). At `info` a quiet
quarter-hour costs a line or two; `debug` adds every resolve pass,
including the ones that decided nothing needed doing. `silent` switches
it off completely, opening no file at all.

`APP_LOG_MAX_BYTES` (default 5 MiB) caps the file; one previous
generation is kept beside it, so the log costs at most twice that.

### Using the dev container

`.devcontainer/` describes a ready-made environment, so you do not have to
put the toolchain on your own machine. In VS Code with the Dev Containers
extension, open the cloned repository and choose **Reopen in Container** —
or use any other editor that reads `devcontainer.json`.

It is built on `node:24` and ships:

- Node 24, and pnpm through corepack — so the version follows the
  `packageManager` pin in `package.json` rather than whatever happens to
  be installed globally.
- [uv](https://docs.astral.sh/uv/) with CPython 3.12 already fetched. The
  Debian base only carries 3.11, and `pyproject.toml` requires >=3.12.
- `git`, `gh`, `jq`, `zsh` as the default shell, and the Claude Code CLI.

The repository is bind-mounted at `/workspace`, so edits appear on the
host immediately and commits are ordinary local commits. VS Code forwards
the ports, so the Vite URL opens on the host as usual.

What it installs is the toolchain, not this project's dependencies: there
is no `postCreateCommand`, so run the same setup steps above once inside
the container before `pnpm dev`. Run `uv sync` again after rebuilding the
container too: `.venv` survives on the bind mount, but the interpreter it
links to does not.

It deliberately has no Docker in it. Building the image and running
`docker compose` — `scripts/smoke.sh` included — have to happen on the
host.

## Testing

    pnpm test        # backend and frontend, via vitest
    uv run pytest    # the Python helpers and the upstream contract test

`scripts/smoke.sh` starts the stack and checks it answers, for when you
want to know the whole thing boots rather than that the units pass.

## Updating the miner

    git -C vendor/miner pull
    uv run pytest python/tests/test_contract.py

If the contract test fails, the upstream API we depend on has changed. The
failing assertion names the attribute that moved; adapt `python/run.py`,
`python/miner_config.py` or `python/helpers/` to the new surface.

## Credits

This is a control panel only — all the actual mining is upstream's work.

- [mpforce1/Twitch-Channel-Points-Miner](https://github.com/mpforce1/Twitch-Channel-Points-Miner),
  vendored at `vendor/miner`, which this project imports directly.
- [rdavydov/Twitch-Channel-Points-Miner-v2](https://github.com/rdavydov/Twitch-Channel-Points-Miner-v2),
  the now-archived project mpforce1's fork continues.
- [Fenrisapps Twitch Drops Tracker](https://twitch-drops.fenrisapps.com/),
  which the Drops page reads its campaign list from. They do the work of
  tracking campaigns; this project only displays them.

## License

[GPL-3.0-only](LICENSE), the same license as upstream. The Python adapters in
`python/` import `TwitchChannelPointsMiner` directly, so this project is a
derivative work of a GPL-3.0 program and carries that license throughout.
