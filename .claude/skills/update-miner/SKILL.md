---
name: update-miner
description: Use when updating vendor/miner to a newer upstream release, checking what a new Twitch-Channel-Points-Miner version changes for this app, or integrating a feature upstream has added.
---

# Updating the miner

The version bump is one line. The work is finding out what the release means for this app, and the user decides which parts of it to take on. So there are two phases with a stop between them.

## Phase 1: triage

Change nothing in the checkout: a running `pnpm dev` starts the miner from `vendor/miner`. To confirm a break, try it in a clone in the scratchpad; the port itself belongs to phase 2.

1. `git -C vendor/miner fetch --tags`. The target is the newest tag, or the one the user named; if those differ, say so in the triage.
2. Read the release notes for every version in between (`https://api.github.com/repos/mpforce1/Twitch-Channel-Points-Miner/releases` needs no login), then the full diff: `git -C vendor/miner diff OLD NEW -- . ':!tests'`. Classify from the diff. The notes leave out behaviour changes.
3. Compare each change with the places this app touches the miner:

| Upstream area | Here |
|---|---|
| Imports, constructor, `mine()` | `python/run.py`, `python/helpers/vendor.py`, `python/helpers/_session.py` |
| GQL queries and parsers | `python/helpers/state.py` |
| Settings, enums, selectors | `python/miner_config.py`, `config/schema.ts`, `settingsFields.ts`, `PriorityList.tsx` |
| Events | `python/helpers/doorbell.py`, `SETTLED_BY_EVENT` in `state/service.ts`, `notify/catalogue.ts`, `activityLabel.ts` |
| Rules this app mirrors (what progresses, what is claimed, defaults) | `python/helpers/state.py`, `drops/engine.ts`, `state/drops.ts`, `state/dropsEligible.ts`, and the UI text about them (`Drops.tsx`, `CampaignCard.tsx`, `DropBadge.tsx`, `settingsFields.ts`) |
| Dependencies | `pyproject.toml`, `uv.lock` |

4. Send the user the triage and end the turn:
   - **Table**, one row per upstream change: what changed, class (breaks us / changes behaviour we mirror / new feature / fix we get / no effect), what it means here, what you propose.
   - **Decisions**, one question per choice the user would notice in the app (a new setting, a notification, how a state is shown), each with your recommendation.

If every row is "fix we get" or "no effect", there is nothing to decide: send the table and go on to phase 2.

## Phase 2: integrate what the user chose

1. Check out the tag in `vendor/miner` and adapt the code. Pin each upstream name or rule you newly rely on in `python/tests/test_contract.py`.
2. Run the build and all tests. `test_run.py` has two 45 s tests; run them as separate processes next to the other files. If a test fails, run it on the old code too before blaming the update.
3. Start the real processes, because tests hide import and stdout problems:
   - `run.py`, `state.py` and `login.py` as scripts, from a directory outside the repo, without `PYTHONPATH`. `login.py` requests a real device code; leave it unused.
   - `state.py` with an op that sends a GQL request. Every line on its stdout must be JSON. Fix any stray log line, even one that predates the update. Without a login Twitch answers 401, which never reaches the parsers, so check those with a faked HTTP response.
   - The built backend with a throwaway data directory.
4. Show the user the diff, and say what was not tested, such as a real account. Commit when they approve.
