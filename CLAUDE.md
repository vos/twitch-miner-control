# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Web control panel for the Python Twitch Channel Points Miner (`vendor/miner`, a git submodule). pnpm workspace: `apps/backend` (Fastify + better-sqlite3, TypeScript, ESM) and `apps/frontend` (React 19 + Mantine, Vite), plus Python adapters in `python/` (run with uv).

## Commands

    pnpm install && uv sync && git submodule update --init   # setup
    pnpm dev                    # tsc --watch + node --watch backend + Vite on :5173 (use 5173, not 8080)
    pnpm -r build               # backend tsc, frontend tsc -b + Vite (+ service worker build)
    pnpm test                   # vitest, both apps
    uv run pytest               # python/tests, including the upstream contract test
    pnpm --filter @app/backend exec vitest run src/db/history.test.ts -t "test name"
    pnpm --filter @app/frontend exec vitest run src/lib/coverageRows.test.ts
    pnpm --filter @app/backend exec tsc --noEmit -p .        # typecheck; same for @app/frontend
    pnpm demo                   # built app on simulated data, :8090, password "demo", no Twitch
    pnpm screenshots            # README images from the demo into screenshots/ (git-ignored)
    pnpm screenshots:publish    # force-pushes them as the only commit of the `screenshots` branch

There is no linter. CI runs `pnpm run build`, `pnpm test` and `uv run pytest`.

## Architecture

- **Composition root**: `apps/backend/src/index.ts` wires everything; keep logic out of it. Fastify routes live in `http/server.ts` and also serve the built frontend (`STATIC_ROOT`).
- **Three Python processes**, all importing the vendored miner directly:
  - `python/run.py`, the miner itself, run by `miner/supervisor.ts` (start/stop/restart, crash backoff). `python/miner_config.py` translates the app's `config.json` (Zod schema in `config/schema.ts`) into upstream's objects.
  - `python/helpers/state.py`, a long-lived NDJSON-over-stdio server (`helpers/ndjsonClient.ts`) that issues Twitch GQL with the miner's cookies: state, followers, lookups, drops and inventory.
  - `python/helpers/login.py`, the device-code login (`helpers/loginRunner.ts`).
- **Miner events**: a `doorbell` handler in `run.py` POSTs each event to `/internal/doorbell` (per-boot token). `state/service.ts` (`StateService`) turns events plus a 60s poll (5 min while no client is connected) into the dashboard snapshot, pushed to the browser over SSE (`http/sse.ts`).
- **History** is in SQLite (`db/`). `streamer_sessions` are keyed on Twitch's stream id and start at Twitch's `createdAt`. `miner_sessions` hold miner uptime with a heartbeat. `poll_sessions` record when the backend was watching at all. `point_snapshots` are written on change only. Mined time is the intersection: live ∩ miner up ∩ on or after `streamers.first_seen_ts` (`state/spans.ts`). Time outside `poll_sessions` is "not tracked", never "offline".
- **Drops** (`drops/engine.ts`) resolves campaign subscriptions and followed games into pools of live channels, and may schedule a miner restart (`drops/pendingRestart.ts`). The campaign catalogue comes from the Fenrisapps tracker (`state/campaignSource.ts`), because Twitch's own campaign query is bot-gated. Progress comes from Twitch.
- **Notifications**: `notify/` holds sources, then the notifier, then channels (inbox, Web Push).
- **Demo**: `apps/backend/src/demo/` seeds a data folder and starts the unmodified backend with `PYTHON_DIR=python/demo`, whose scripts stand in for the three above. An op added to `python/helpers/state.py` also needs an answer in `python/demo/helpers/state.py`; `python/tests/test_demo.py` fails otherwise.
- **Frontend**: screens are switched client-side in `app.tsx`; there is no URL routing, and nav rows are buttons. Data hooks are in `src/api/`. Pure, unit-tested logic is in `src/lib/`. `src/sw/` is the service worker, built by `vite.sw.config.ts`.

## Gotchas

- **Never edit `vendor/miner`.** When upstream's query is wrong or incomplete, reissue it from `python/helpers/` and parse the result there.
- **Schema changes go in `db/schema.ts`.** There is no migration framework: tables use `CREATE TABLE IF NOT EXISTS`, and new columns or backfills are one-time functions guarded by whether the table or column exists. The project is a prototype, so the schema and API can change without back-compat. `pnpm dev` hot-reloads, so a saved migration runs at once on `.devdata/history.db`: back it up before editing `schema.ts`.
- **Vitest hides Node ESM problems**, for example named imports from CommonJS packages. After backend changes, run the built `dist/` under plain Node once. In the same way, pytest's `pythonpath` hides `sys.path` bugs in helpers that production spawns as scripts.
- **Tests run in the machine's local timezone** (there is no TZ pin). Build day-based fixtures with local `new Date(y, m, d, h)`, not UTC epochs.
- **Mantine overlays work under vitest.** Query their options with `{ hidden: true }`.
- **Unset miner settings default to on**: check `Streamer.default()` before treating a missing boolean as off.
- **Comments describe the current code**: keep only what stops a future break, and do not narrate rejected alternatives.

## Releases

Bump `version` in the root `package.json`, commit `chore(release): vX.Y.Z`, then push an annotated tag `vX.Y.Z`. The tag message body becomes the GitHub release notes, written for users. `.github/workflows/release.yml` fails if the tag and `package.json` disagree, then publishes the multi-arch image to GHCR and creates the release. Commits use conventional messages, `type(scope): subject`.
