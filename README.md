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

![The dashboard: total points, points gained in 24 hours, and a card for each live streamer with its balance, recent gains and drop progress](https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/dashboard.png)

[Features](#features) · [Screenshots](#screenshots) ·
[Quick start](#quick-start) · [Using the app](#using-the-app) ·
[Configuration](#configuration) · [Development](#development)

## Features

**Drops without the busywork**

- See every running drop campaign: what each drop awards, how long you
  have to watch for it, and how far along you already are.
- Subscribe to a campaign and the app finds live channels that are running
  it and keeps the miner watching one of them. A channel that stops making
  progress is swapped for another.
- Follow a game and every new campaign it runs is subscribed for you as it
  appears. The app also tells you how often the game usually runs drops.
- Rank your campaigns, and collect them all side by side or one at a time.
- Warns when a campaign will not pay out because your game account is not
  linked, and links to the page that fixes it.
- A history of every campaign you made progress on, and what you earned,
  kept after the campaign ends.

**Track the channel points you earn**

- A live dashboard: each streamer's balance, what it earned in the last 24
  hours, whether the channel is live, which channels the miner is watching
  and how far along the current drop is. Gains appear about a second after
  the miner reports them.
- Open a streamer for its details: points gained by hour or by day, every
  stream with how long it was mined and what it earned, when the channel
  was live and how much of that was mined, and the hours it is usually
  live.
- **Insights**: a calendar of points earned per day, and weekly and
  monthly recaps with your top channels and miner uptime, exportable as an
  image.
- Honest numbers: time the app was not running is shown as "not tracked"
  rather than "offline", and points earned while it was away are not
  credited to the moment it came back.
- Every gift sub on your account, including channels you do not mine. A
  browser notification can remind you before one ends.

**Configure and control everything from the browser**

- Add, reorder and switch off streamers, or mine every channel you follow.
- Settings for drops, watch streaks, community goals, raids, weekly
  rewards, chat presence, points limits and predictions, including bet
  strategy and filters. Set defaults for all channels and override them
  per streamer.
- Choose what the miner goes for first: drops, watch streaks, your list
  order and more.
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

## Screenshots

Click an image for full size. The streamers and figures are simulated; the
games and drops are real campaigns.

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/drops.png"><img src="https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/drops.png" alt="The Drops page: followed games, a ranked list of campaign subscriptions with the channels being watched, and campaign cards with progress bars"></a>
      <br><b>Drops</b>: followed games, subscribed campaigns, and progress on each drop.
    </td>
    <td width="50%" valign="top">
      <a href="https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/activity.png"><img src="https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/activity.png" alt="The end of the dashboard: gift subs with their end dates, and a list of recent events such as points gained, bonuses and drops claimed"></a>
      <br><b>Dashboard, further down</b>: gift subs and recent activity.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/insights.png"><img src="https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/insights.png" alt="The Insights page: a calendar heatmap of points earned per day and a weekly recap with top channels"></a>
      <br><b>Insights</b>: points earned per day, and a recap of the week.
    </td>
    <td width="50%" valign="top">
      <a href="https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/streamer-settings.png"><img src="https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/streamer-settings.png" alt="The settings dialog of one streamer, over the streamer list, with switches for predictions, raids, drops, moments, watch streaks and community goals"></a>
      <br><b>Settings per streamer</b>: override the defaults for one channel.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/streamer.png"><img src="https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/streamer.png" alt="A streamer's details: a bar chart of points gained over 7 days, a table of streams, a strip per day of live and mined time with a pop-up explaining a partly mined stream, and a grid of the hours it is usually live"></a>
      <br><b>Streamer details</b>: points, streams, how much of each was mined, and the hours it is usually live.
    </td>
    <td width="50%" valign="top">
      <a href="https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/settings.png"><img src="https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/settings.png" alt="The Settings page: default streamer settings such as raids, drops, watch streaks and chat presence, and an ordered list of the miner's priorities"></a>
      <br><b>Settings</b>: defaults for every streamer, and what the miner goes for first.
    </td>
  </tr>
</table>

<p align="center">
  <img src="https://raw.githubusercontent.com/vos/twitch-miner-control/screenshots/mobile.png" alt="The dashboard on a phone, with the streamer cards in one column" width="280">
  <br><b>On a phone</b>
</p>

## Before you start

⚠️ **Run this on your LAN only.** There is no TLS and there are no per-user
accounts. Access is a single shared `APP_PASSWORD` sent over plain HTTP, so
anyone on the path can read it and log in themselves. **Do not port-forward
this, and do not put it on a public host.** To reach it away from home, use a
VPN such as WireGuard or Tailscale. For HTTPS on your own network, see
[Putting it behind a reverse proxy](#putting-it-behind-a-reverse-proxy).

⚠️ **Your Twitch account can be suspended.** Running a points miner violates
the
[Twitch Terms of Service](https://www.twitch.tv/p/legal/terms-of-service/).
Use an account you are willing to lose. Quoting
[upstream](https://github.com/mpforce1/Twitch-Channel-Points-Miner#disclaimer),
which applies here too:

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

Log timestamps are in UTC unless you set your
[time zone](#configuration).

### Updating

`:latest` follows the newest release. Pull it and recreate the container;
your `./data` directory is untouched.

    docker compose pull
    docker compose up -d

To stay on a fixed version instead, replace `:latest` in your
`compose.yaml` with a release tag — `:1`, `:1.2` or `:1.2.3`. The
published tags are listed on the
[package page](https://github.com/vos/twitch-miner-control/pkgs/container/twitch-miner-control).

## Using the app

### Drops

**Where the data comes from.** The campaign list comes from the
[Fenrisapps Twitch Drops Tracker](https://twitch-drops.fenrisapps.com/),
because Twitch protects its own list against scripts. It can therefore
differ from what `twitch.tv/drops/campaigns` shows you, and it breaks if
the tracker changes how it serves its data. The page then says that the
list could not be loaded, rather than that no campaigns are running. Your
progress comes from Twitch, using the session the miner already holds.

The list is cached for 24 hours and your progress for ten minutes. The page
shows both ages, and **Refresh campaigns** and **Refresh progress** read
them again at once.

**Subscribing to a campaign.** Each subscription gets a small pool of live
channels for its game, preferring ones Twitch says are running that
campaign. One of the miner's two watch slots always goes to a live channel
from the highest-ranked pool, one the miner can progress a drop on where the
pool has one; your own streamers share the other. A pool with a live channel
is kept, unless its campaign stops progressing for 45 minutes, in which case
those channels are swapped for others. **Re-resolve now** fetches a fresh
pool straight away.

Drag subscriptions to rank them. With **One campaign at a time** on, only the
highest-ranked campaign that is running gets channels, and the next starts
when it ends, completes or is removed. That keeps a long queue from filling
your streamer list.

**Following games.** *Follow games* on the Drops page searches Twitch's
category list (by name, or paste a Twitch game ID) and follows the games
you tick. Whenever a followed game has a drop campaign, the app subscribes
to it for you, marked **Auto**, and it takes its place in the campaign
queue like any other. **Skip** on an Auto subscription stops that campaign
only: it stays listed as skipped, **Unskip** brings it back, and the
game's future campaigns are still added. Unfollowing a game keeps the
subscriptions it already made. Between campaigns, each followed game says
when its drops last ran and, where its campaigns come at regular
intervals, about how often ("usually every ~2 weeks"), from the tracker's
campaign history; the search shows when each result last ran drops.

**History.** The **History** view lists every campaign your account made
progress on, whether through this app or watching elsewhere, with what
you earned. The app keeps its own record, updated every 15 minutes while
a campaign runs, so a campaign stays listed after it ends and leaves the
campaign list.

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

The miner can also send its own events to Telegram, Discord and other
services; see [Other notification services](#other-notification-services).

### Logs

The **Logs** page has two tabs:

- **Miner** is the miner's console output.
- **App events** is what the app itself decided: which channels a
  subscription resolved to and why, when a pool was kept or replaced, every
  automatic restart and the reason for it, and actions taken in the UI. You
  can filter it by level and component, and it survives a restart.

Both also have files in `./data/logs`. The miner writes its own log file,
rotated daily with seven days kept. App events go to `app.ndjson`, one JSON
object per line:

```sh
jq -c 'select(.component=="drops")' ./data/logs/app.ndjson
```

[Configuration](#configuration) lists the settings for how much is written.

## Configuration

Streamers, drops and the miner are all configured in the browser. The
settings below belong to the app itself and are environment variables. Only
the first two are read from `.env`:

| Variable | Default | |
|---|---|---|
| `APP_PASSWORD` | required | The password that unlocks the app. |
| `TZ` | `UTC` | Time zone of the log timestamps, as a tz database name such as `Europe/Berlin`. Applies to new lines only. |
| `HISTORY_RETENTION_DAYS` | `90` | Days of detailed point history to keep; `0` keeps everything. Daily totals, streams and mined time are always kept. |
| `MINER_LOG_LEVEL` | `INFO` | How much goes into the miner's log file: `DEBUG`, `INFO`, `WARNING`, `ERROR` or `CRITICAL`. `DEBUG` can reach hundreds of MB a day, so use it only to diagnose a problem. |
| `APP_LOG_LEVEL` | `info` | How much goes into the app event log: `trace`, `debug`, `info`, `warn`, `error`, `fatal`, or `silent` for none. |
| `APP_LOG_MAX_BYTES` | `5242880` | Size at which the app event log rotates. One older file is kept, so it uses at most twice this. |
| `SECURE_COOKIE` | off | Set to `1` behind HTTPS; see below. |
| `TRUST_PROXY` | off | Set to `1` behind a reverse proxy; see below. |
| `VAPID_SUBJECT` | this project's URL | Contact address sent to browser push services, as a `mailto:` or `https:` URL. |

The Compose file does not pass the others on. Add those to its
`environment:` section instead:

    environment:
      APP_PASSWORD: ${APP_PASSWORD:?set APP_PASSWORD in .env}
      TZ: ${TZ:-UTC}
      HISTORY_RETENTION_DAYS: "365"

Then run `docker compose up -d` to apply the change.

### Putting it behind a reverse proxy

A proxy such as Caddy, nginx or Traefik can terminate TLS in front of this
app, so the password and session cookie no longer cross the network in the
clear. It does **not** make the app safe to expose publicly: access is still
one shared password with no second factor. **A VPN is still the better
answer** for access from outside. Use a proxy when you need real HTTPS on
your own network, or when a VPN is not an option.

In your `compose.yaml`, set both flags and bind the port to loopback, so the
proxy is the only way in:

    ports:
      - "127.0.0.1:8080:8080"
    environment:
      APP_PASSWORD: ${APP_PASSWORD:?set APP_PASSWORD in .env}
      TZ: ${TZ:-UTC}
      SECURE_COOKIE: "1"
      TRUST_PROXY: "1"

- `SECURE_COOKIE` stops the browser from ever sending the session cookie
  over plain HTTP. Do not set it without HTTPS, or logging in stops working.
- `TRUST_PROXY` makes the login throttle see each visitor's address instead
  of the proxy's. Ten wrong passwords lock an address out for 15 minutes. Do
  not set it without a proxy, or anyone can get around the throttle.

If the app can be reached from outside your network, also add authentication
at the proxy, such as basic auth or single sign-on, as a second lock.

### Other notification services

The miner itself can push its events to Telegram, Discord, Matrix, Pushover,
Gotify and webhooks. These are deliberately **not** configurable from the
web UI: they carry bot tokens and webhook URLs, and this app serves a single
shared password, over plain HTTP unless you add a proxy. Set them by hand
instead.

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

### Demo with simulated data

    pnpm demo

builds the app and runs it at http://localhost:8090 (password `demo`) with
invented streamers, months of history and a miner that only pretends. It
never contacts Twitch and needs no account. Its data is in `./.devdata-demo`
and is created afresh on every start. Images of games and drops still load
from Twitch's image servers. It needs `python3` 3.10 or newer on the `PATH`.

The README's screenshots come from the same data:

    pnpm exec playwright install chromium   # once
    pnpm screenshots                        # writes ./screenshots
    pnpm screenshots:publish                # replaces the screenshots branch

### Building the image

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

### Testing

    pnpm test        # backend and frontend, via vitest
    uv run pytest    # the Python helpers and the upstream contract test

Neither needs Twitch. One of the backend tests starts the whole built app on
the demo's simulated data.

`scripts/smoke.sh` starts the stack and checks it answers, for when you
want to know the whole thing boots rather than that the units pass.

### Updating the miner

The miner is pinned to an upstream release. Check out the newer tag, then
run the contract test:

    git -C vendor/miner fetch --tags
    git -C vendor/miner checkout <tag>
    uv run pytest python/tests/test_contract.py

If the contract test fails, the upstream API this app depends on has changed.
The failing assertion names the attribute that moved; adapt `python/run.py`,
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
