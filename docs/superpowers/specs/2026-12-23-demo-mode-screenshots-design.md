# Demo mode and README screenshots

## Why

New visitors to the GitHub page cannot see what the app looks like. Real
screenshots would show a real account and real streamers. Simulated data
solves that, and also lets the app be tried and tested without Twitch.

## Goals

- `pnpm demo` runs the real app on simulated data, with live activity.
- `pnpm screenshots` regenerates the README images with one command.
- An automated test boots the real backend on the same data.

Non-goals: browser tests in CI, scenarios such as an expired login or a
crashed miner, a public hosted demo.

Must never happen: a demo run reading or writing `.devdata`, contacting
Twitch with a real session, or showing a real streamer's name.

## Approaches

1. **Fake Python scripts plus a seeded data folder (picked).** The backend
   reaches Twitch and the miner only by spawning scripts from `PYTHON_DIR`,
   so replacing that folder exercises everything else for real.
2. Faked API responses in the browser. Less work, but skips the backend, so
   it is of little use for testing.
3. An anonymised copy of a real database. Risks leaking something.

Image storage: a `screenshots` branch in the same repo, overwritten with a
single commit (picked), over images on `main` (every old version is kept
forever) and GitHub uploads (cannot be scripted). Older READMEs showing the
newest images is accepted.

## Design

- **Fake scripts** stand in for `run.py`, `helpers/state.py` and
  `helpers/login.py`. They use only the standard library and never open a
  connection except to the backend's own doorbell.
- **Seeder** creates the data folder through the app's own `openDb` and
  config schema, so a schema change breaks it loudly. Same seed and same
  clock give the same data.
- **Data**: about 10 invented streamers with generated avatars, a few months
  of history with gaps, gift subs, notifications, subscriptions and followed
  games. Names are checked not to be existing Twitch accounts. Campaigns are
  real ones, with dates stored relative to now.
- **Live activity**: the fake miner posts doorbell events and prints log
  lines in the miner's format. It can be held still for screenshots.
- **Screenshots**: dashboard, streamer detail, drops, insights, streamer
  settings, and a phone view, taken with Playwright at a fixed clock.
- **Publishing** the images is a separate command from taking them, since it
  force-pushes a branch.
- **Test**: runs in `pnpm test`, starts the built backend on a seeded
  temporary folder, and checks the main API responses.

## Left to the builder

File layout, exact names and numbers, and which campaigns to include.
