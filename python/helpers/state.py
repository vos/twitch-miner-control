"""Long-lived NDJSON server exposing structured miner state.

One request per stdin line, one response per stdout line. Reads go through
the miner's own GQL layer so persisted-query hashes stay upstream's problem.
"""
import datetime
import json
import os
import re
import sys
from types import SimpleNamespace

# `python/` for the helpers package, `vendor/miner` for the miner package.
# These must run at import time, not inside main(): production spawns this
# file as a script (`python <pythonDir>/helpers/state.py`, see
# apps/backend/src/index.ts), where sys.path[0] is `python/helpers/` and
# neither package is importable -- so the module-level imports below would
# fail before main() ever ran. run.py hoists the same way (run.py:12);
# helpers/login.py can keep its inserts in main() only because every one of
# its module-level imports is stdlib. The pytest suite hides the difference:
# pyproject.toml's `pythonpath` puts both on sys.path before the tests
# import anything, so state.py imported cleanly while being unrunnable.
_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(_HERE, ".."))
sys.path.insert(0, os.path.join(_HERE, "..", "..", "vendor", "miner"))

import requests

from helpers.vendor import import_miner

import_miner()

from TwitchChannelPointsMiner.JsonParser import InvalidJsonShapeError
from TwitchChannelPointsMiner.classes.entities.Campaign import Campaign
from TwitchChannelPointsMiner.classes.gql.Errors import GQLError
from TwitchChannelPointsMiner.classes.gql.data.request.Query import (
    PersistedQuery,
    operations,
)

# The most requests one GQL batch holds, the size upstream itself sends.
_BATCH_SIZE = 20

# Word-boundary match for a bare status code, e.g. "401 Client Error" or
# "HTTP 403" -- but NOT "40100ms" or "8401f" (word boundaries require a
# transition into/out of a run of digits, and "40100"/"8401f" never have
# a non-digit/non-word character directly touching "401"/"403" at the
# right spot). Deliberately excludes a status code immediately preceded
# by "=" (e.g. "retry-after=403") -- see docstring on
# _text_looks_like_auth for why.
_STATUS_RE = re.compile(r"(?<!=)\b(401|403)\b")
_WORD_MARKERS = ("unauthorized", "authentication")


def _text_looks_like_auth(text: str) -> bool:
    """Last-resort text fallback -- the structural HTTPError/status_code
    check is the reliable path (see _is_http_auth_error) and always runs
    first. This fallback exists only for exceptions that never carry a
    structured status code at all (e.g. a plain RuntimeError from a fake,
    or a genuinely worded but non-HTTPError failure).

    A bare substring match on "401"/"403" is dangerously loose: it also
    matches inside "40100ms", "8401f" (a request id), or
    "retry-after=403" (a rate-limit parameter value, not a status code).
    A false positive here causes a spurious logout, which is exactly as
    damaging as never detecting a real auth failure -- so this errs
    conservative rather than broad:
      - the status code must sit on a word boundary (rules out "40100",
        "8401f"), AND
      - must not be immediately preceded by "=" (rules out
        "retry-after=403", which `\\b` alone does not exclude since "="
        counts as a non-word boundary too).
    This means some exotic phrasings (e.g. "code=401") will be missed by
    the fallback and fall through to `code: "GQL"` -- an acceptable
    false negative, since the structural check remains the primary,
    reliable path for anything that's actually an HTTPError.
    """
    lowered = text.lower()
    if _STATUS_RE.search(lowered):
        return True
    return any(marker in lowered for marker in _WORD_MARKERS)


def _is_http_auth_error(exc) -> bool:
    """Exact: an HTTP 401/403 from the transport layer."""
    if isinstance(exc, requests.exceptions.HTTPError):
        response = getattr(exc, "response", None)
        if response is not None and response.status_code in (401, 403):
            return True
    return False


def _is_auth_error(exc: Exception) -> bool:
    if _is_http_auth_error(exc):
        return True
    # The miner wraps failures (post_gql_request_single retries and re-raises
    # as RetryError/GQLResponseErrors); a 401 can be buried in the nested
    # error list rather than in this exception's own str(). RetryError wraps
    # each attempt's failure in an AttemptStrategy.ExceptionContext, whose
    # `.exception` holds the real underlying exception (e.g. the HTTPError
    # itself) -- so the exact status_code check must recurse into that, not
    # just re-run the text fallback on its repr(). See
    # vendor/miner/.../classes/gql/Errors.py and utils/AttemptStrategy.py.
    if isinstance(exc, GQLError):
        nested = getattr(exc, "errors", None) or []
        for item in nested:
            inner = getattr(item, "exception", item)
            if _is_http_auth_error(inner):
                return True
            if _text_looks_like_auth(repr(item)):
                return True
    return _text_looks_like_auth(str(exc))


def _is_missing_user_error(exc: Exception) -> bool:
    """True for the GQL failure that means "this login has no Twitch user".

    `GetIDFromLogin` parses `data.user` with expect_dict; Twitch returns
    `data.user: null` for an unknown login, so the failure arrives as a
    RetryError wrapping an InvalidJsonShapeError whose `path` is
    ["user", "data"] (JsonParentContext appends parents innermost-first).
    Checked on that structured path, not on str(exc), so an unrelated parse
    failure elsewhere in the response is still reported as a real error.
    """
    for item in getattr(exc, "errors", None) or []:
        inner = getattr(item, "exception", item)
        if isinstance(inner, InvalidJsonShapeError) and list(inner.path)[:2] == [
            "user", "data",
        ]:
            return True
    return False


def _multiplier(points) -> float | None:
    """The combined factor of every active channel-points multiplier.

    None rather than 1.0 when there is none: 1.0 reads as "a neutral
    multiplier is active", and the card needs to tell "no multiplier"
    from "a multiplier that happens to be 1x" to decide whether to show
    the badge at all.

    Deliberately NOT reported as a subscription flag. Upstream's
    is_subscribed() is exactly this "has any multiplier" test, but
    multipliers have other sources, so a boolean called `subscribed`
    would be an inference we cannot back up.
    """
    factors = getattr(points, "active_multipliers", None) or []
    total = sum(f.factor for f in factors)
    return round(total, 2) if total else None


def _goal(settings) -> dict | None:
    """The one community goal worth showing, or None.

    Filtered to goals a viewer can still contribute to -- an ended or
    out-of-stock goal would render a dead progress bar. Where a channel
    runs several, the least complete is chosen: it is the one with the
    most room left to contribute to.
    """
    goals = getattr(settings, "goals", None) or []
    live = [
        g for g in goals
        if getattr(g, "status", None) == "STARTED"
        and getattr(g, "is_in_stock", False)
        and getattr(g, "amount_needed", 0) > 0
    ]
    if not live:
        return None
    pick = min(live, key=lambda g: g.points_contributed / g.amount_needed)
    return {
        "title": pick.title,
        "contributed": pick.points_contributed,
        "needed": pick.amount_needed,
    }

_EMPTY_PROFILE = {"avatarUrl": None, "game": None, "title": None, "viewers": None}


def _profile(user) -> dict:
    """Flatten one VideoPlayerStreamInfoOverlayChannel user into a row.

    Every field is read with getattr: a miner build whose parser predates
    broadcastSettings must still yield an avatar rather than failing the
    whole profile batch.

    `viewers` is None rather than 0 when the channel is offline. Zero is
    a claim that a running stream has nobody watching it, which is a
    different fact from there being no stream at all.
    """
    settings = getattr(user, "broadcast_settings", None)
    game = getattr(settings, "game", None) if settings is not None else None
    stream = getattr(user, "stream", None)
    return {
        "avatarUrl": getattr(user, "profile_image_url", None) or None,
        "game": getattr(game, "display_name", None) if game is not None else None,
        "title": getattr(settings, "title", None) if settings is not None else None,
        "viewers": (
            getattr(stream, "viewers_count", None) if stream is not None else None
        ),
    }

def _is_linked(campaign) -> bool:
    """Whether the game account behind a campaign is connected.

    Connections are per reward; one is enough for the whole campaign, the
    same reading as upstream's Campaign.from_gql_stream.
    """
    return any(
        reward.is_account_connected
        for group in campaign.reward_groups
        for reward in group.rewards
    )


def _link_url(campaign) -> str | None:
    """Where to connect the game account behind a campaign, when Twitch says."""
    return next(
        (
            reward.account_link_url
            for group in campaign.reward_groups
            for reward in group.rewards
            if reward.account_link_url
        ),
        None,
    )


def _link_required(connected: bool, url: str | None) -> bool:
    """Whether the miner holds a campaign back until its account is linked.

    Twitch reports a campaign unconnected even when there is nothing to
    link: no link URL, or one on twitch.tv. The miner progresses those
    whatever claim_drops says, so the rule is upstream's own
    (Campaign.requires_account_link), applied to the campaign's real link
    URL.
    """
    return Campaign.requires_account_link(
        SimpleNamespace(is_account_connected=connected, account_link_url=url)
    )


def _next_drop(campaigns: list, allow_unlinked: bool) -> dict | None:
    """The nearest unclaimed drop across a channel's campaigns.

    `campaigns` is DropChannelCampaignsProgress's answer, in which a
    reward group is one drop and its `self_edge` this account's progress.

    A campaign ladders its drops -- 30, 60, 120 minutes -- so "the drop"
    for a channel is the next one still to earn. Ordered by minutes left
    so the answer is the one worth waiting for rather than whichever the
    API happened to list first.

    Only what the miner can progress qualifies, or the card shows a bar
    that never moves: a campaign that needs a link it lacks outside ALL
    mode, a drop earned by subscribing, and one that needs a subscription
    on top of the watch time all stay off it.

    A drop is skipped once claimed: it is no longer something the viewer
    can earn, and reporting it would put a finished bar on the card.
    `claimable` marks the other end -- the minutes are met and it is
    sitting there to be collected.

    None when the channel has no campaign, or every drop in it is done.
    """
    remaining = []
    for campaign in campaigns:
        if not allow_unlinked and _link_required(
            _is_linked(campaign), _link_url(campaign)
        ):
            continue
        for group in campaign.reward_groups:
            edge = group.self_edge
            if edge is None or edge.status == "CLAIMED":
                continue
            needed = group.progress_criteria.requirements
            if needed.minutes_watched <= 0 or needed.subs > edge.current_subs:
                continue
            remaining.append((needed.minutes_watched, campaign, group, edge))

    if not remaining:
        return None
    required, campaign, group, edge = min(
        remaining, key=lambda r: r[0] - r[3].current_minutes_watched
    )
    return {
        # The id the miner's progress events name this drop by.
        "id": group.id,
        "name": group.name or "Drop",
        # Clamped: Twitch keeps counting past the requirement, and a bar
        # reporting 71/60 reads as a bug rather than a finished drop.
        "minutes": min(edge.current_minutes_watched, required),
        "required": required,
        "claimable": edge.status == "CLAIMABLE",
        # The miner claims only on a connected account, so the card says
        # when a drop it earns will wait for one.
        "linked": _is_linked(campaign),
        "linkRequired": _link_required(_is_linked(campaign), _link_url(campaign)),
        "linkUrl": _link_url(campaign),
        # What the drop actually awards. Twitch lists one reward per
        # benefit instance, so a drop granting two of an item repeats the
        # name -- deduped while keeping order, since "Crate, Crate" reads
        # as a bug.
        "benefits": list(dict.fromkeys(reward.name for reward in group.rewards)),
        # Epoch ms: end_at is a timezone-aware datetime from upstream's
        # expect_iso_8601, and datetime is not JSON serialisable, so it
        # would raise in serve()'s json.dumps if passed through.
        "endsAt": int(campaign.end_at.timestamp() * 1000),
    }


# The directory query, which lists live channels for a game.
#
# THIS HASH IS OURS, NOT UPSTREAM'S. The vendored miner has no
# directory operation, so unlike every other query in this file the
# persisted-query hash below is not maintained for us and Twitch will
# eventually rotate it. When that happens this op starts failing and the
# TypeScript side reports subscriptions as degraded (see resolution.ts),
# keeping whatever pool it already had rather than emptying it. Replacing
# the hash is the fix, and this is the only place it appears.
#
# Replacing it means matching the variables too: Twitch rejects a query
# missing one its hash declares, and this one finds the game by `slug`
# alone, so a wrong slug answers with no channels rather than an error.
#
# `systemFilters: ["DROPS_ENABLED"]` makes Twitch do the drops filtering
# server-side, and is what a directory link with `?filter=drops` sends.
# Matching the stream's tags, as `?tl=DropsEnabled` does through
# `freeformTags`, does not work: the drops tag is localised per channel
# ("DropsAktiviert", "DropyZapnute"), so it silently misses most of them
# and can empty a pool for a game whose channels do carry the campaign.
class DirectoryPageGame(PersistedQuery):
    name = "DirectoryPage_Game"
    sha256_hash = "86bcceb4e8b1a51256ff8eed8bd8aae4acacf80d737efe904f84f3aeadf8cafd"

    def prepare(self, slug: str, limit: int):
        return self.with_variables({
            "imageWidth": 50,
            "slug": slug,
            "options": {
                "sort": "RELEVANCE",
                "recommendationsContext": {"platform": "web"},
                "requestID": "JIRA-VXP-2397",
                "freeformTags": None,
                "tags": [],
                "broadcasterLanguages": [],
                "systemFilters": ["DROPS_ENABLED"],
            },
            "sortTypeIsRecency": False,
            "limit": limit,
            "includeCostreaming": True,
        })


_DIRECTORY = DirectoryPageGame()


def _epoch_ms(iso: object) -> int | None:
    """Epoch ms from one of Twitch's timestamps, or None if it isn't one."""
    try:
        return int(datetime.datetime.fromisoformat(str(iso)).timestamp() * 1000)
    except ValueError:
        return None


def _claimed_rewards(payload) -> list[dict] | None:
    """Every reward Twitch says was claimed, from a raw Inventory response.

    None when Twitch could not say. It reports a timeout on this field in a
    successful response, with the field null and the reason in `errors`, and
    an account with no rewards must not be confused with that.

    The vendored parser keeps only `dropCampaignsInProgress` and discards
    the rest of the response (gql/data/Parser.py), so this reads the raw
    payload the way _directory does -- the session for transport, our own
    parse for the shape.

    A reward missing either its campaign or its name is skipped: it cannot
    be attributed to a drop, and a guess here marks the wrong drop claimed.
    Only CLAIMED counts: an unlinked campaign's rewards stay CLAIMABLE
    however often the miner tries, and those attempts are not claims.
    """
    data = (payload or {}).get("data") or {}
    inventory = (data.get("currentUser") or {}).get("inventory") or {}
    earned = inventory.get("earnedDropRewards")
    if earned is None or (payload or {}).get("errors"):
        return None
    edges = earned.get("edges") or []
    out = []
    for edge in edges:
        node = edge.get("node") if isinstance(edge, dict) else None
        if not isinstance(node, dict) or node.get("status") != "CLAIMED":
            continue
        campaign_id = (node.get("campaign") or {}).get("id")
        name = (node.get("item") or {}).get("name")
        if not campaign_id or not name:
            continue
        out.append({
            "id": node.get("id"),
            "name": name,
            "campaignId": campaign_id,
            "earnedAt": _epoch_ms(node.get("earnedAt")),
        })
    return out


def _by_campaign(rewards: list[dict]) -> dict:
    """Reward names grouped by campaign id."""
    out: dict = {}
    for reward in rewards:
        out.setdefault(reward["campaignId"], []).append(reward["name"])
    return out


def _directory_channel(edge) -> dict | None:
    """One live channel from a directory edge, or None when unusable.

    A node without a broadcaster cannot be watched, so it is dropped
    rather than reported with an empty login.
    """
    node = edge.get("node") if isinstance(edge, dict) else None
    if not isinstance(node, dict):
        return None
    caster = node.get("broadcaster")
    if not isinstance(caster, dict) or not caster.get("login"):
        return None
    return {
        "login": caster["login"],
        "channelId": caster.get("id") or "",
        # Zero rather than dropping the channel: an unreported audience
        # is a missing figure, not a reason to ignore a live stream.
        "viewers": node.get("viewersCount") or 0,
    }


def _gift_sub(gift) -> dict:
    """One upstream GiftSub as plain JSON.

    Both people are optional on Twitch's side: an anonymous gift has no
    gifter, and a non-channel gift (Turbo) has no target channel. The
    account-wide list keeps both, so neither may be treated as required.
    """
    gifter = gift.gifter
    target = gift.target
    return {
        "id": gift.id,
        # 1/2/3, or "Custom" where the product tier is not a number.
        "tier": gift.tier,
        "product": gift.display_name,
        "gifter": (
            {"login": gifter.username, "displayName": gifter.display_name}
            if gifter is not None
            else None
        ),
        "target": (
            {"channelId": target.id, "login": target.username,
             "displayName": target.display_name}
            if target is not None
            else None
        ),
        "endsAt": int(gift.ends_at.timestamp() * 1000),
    }


class Handler:
    def __init__(self, session):
        self.session = session

    def handle(self, req: dict) -> dict:
        req_id = req.get("id")
        op = req.get("op")
        try:
            if op == "ping":
                return {"id": req_id, "ok": True, "data": {"pong": True}}
            if op == "check_login":
                return {"id": req_id, "ok": True,
                        "data": {"loggedIn": self.session.is_logged_in()}}
            if op == "lookup":
                self._ensure_token()
                return {"id": req_id, "ok": True, "data": self._lookup(req["username"])}
            if op == "followers":
                # Unconditional, unlike _ensure_token() below: `followers`
                # is a user-initiated action where the pickle may well have
                # been rewritten since the last poll, and one extra file
                # read is free next to the GQL round trip that follows.
                self.session.reload_cookies()
                return {"id": req_id, "ok": True,
                        "data": {"followers": self.session.gql.channel_follows()}}
            if op == "state":
                self._ensure_token()
                return {"id": req_id, "ok": True,
                        "data": {"streamers": self._state(req["streamers"])}}
            if op == "profiles":
                self._ensure_token()
                return {"id": req_id, "ok": True,
                        "data": {"profiles": self._profiles(req["streamers"])}}
            if op == "drops":
                self._ensure_token()
                return {"id": req_id, "ok": True,
                        "data": {"drops": self._drops(
                            req["streamers"],
                            set(req.get("allowUnlinked") or []))}}
            if op == "inventory":
                self._ensure_token()
                inventory = self.session.gql.get_inventory()
                rewards = self._earned()
                return {"id": req_id, "ok": True,
                        "data": {"inventory": self._inventory(inventory),
                                 "links": self._links(
                                     inventory, req.get("channelIds") or []),
                                 # None when Twitch could not say: unknown,
                                 # not "nothing claimed".
                                 "earned": (
                                     None if rewards is None
                                     else _by_campaign(rewards)
                                 ),
                                 "claims": None if rewards is None else [
                                     r for r in rewards
                                     if r["id"] and r["earnedAt"] is not None
                                 ]}}
            if op == "gift_subs":
                self._ensure_token()
                return {"id": req_id, "ok": True,
                        "data": {"giftSubs": [
                            _gift_sub(g) for g in self.session.gql.gift_subs()
                        ]}}
            if op == "directory":
                self._ensure_token()
                return {"id": req_id, "ok": True,
                        "data": {"channels": self._directory(
                            req["slug"], req.get("limit", 30))}}
            if op == "channel_campaigns":
                self._ensure_token()
                return {"id": req_id, "ok": True,
                        "data": {"campaigns": self._channel_campaigns(
                            req["channelIds"])}}
            return {"id": req_id, "ok": False, "error": f"unknown op: {op}",
                    "code": "BAD_REQUEST"}
        except KeyError as exc:
            return {"id": req_id, "ok": False, "error": f"missing field: {exc}",
                    "code": "BAD_REQUEST"}
        except Exception as exc:
            if _is_auth_error(exc):
                self.session.reload_cookies()
                if not self.session.is_logged_in():
                    return {"id": req_id, "ok": False, "error": str(exc),
                            "code": "AUTH"}
            return {"id": req_id, "ok": False, "error": str(exc), "code": "GQL"}

    def _ensure_token(self) -> None:
        """Loads the cookie pickle when the session is holding no token.

        build_session() leaves the session tokenless, and the GQL ops below
        reach Twitch without going through is_logged_in(). That was harmless
        while the only tokenless helper was one spawned before the very
        first login -- but logging out of Twitch deletes the pickle and
        recycles the helper, so its replacement now routinely starts
        tokenless while the user is midway through signing back in. The
        login writes a good pickle, and without this nothing on these paths
        ever re-read it: every request sent `Authorization: OAuth None` and
        took a 401 through all three retries, permanently.

        Guarded on the token rather than called unconditionally so the
        steady state stays one GQL round trip per poll instead of a pickle
        read every 60 seconds. A token that is present but *expired* is a
        different failure and still handled where it always was -- by the
        AUTH classification in handle()'s except block.
        """
        if getattr(self.session, "login", None) is None:
            return
        if self.session.login.get_auth_token() is None:
            self.session.reload_cookies()

    def _lookup(self, username: str) -> dict:
        try:
            response = self.session.gql.get_id_from_login(username)
        except GQLError as exc:
            # "No such user" is a normal answer here, not a failure, but
            # upstream cannot express it: get_id_from_login's docstring
            # promises "an empty string if the user doesn't exist", while the
            # parser it delegates to runs expect_dict over `data.user`. Twitch
            # answers `data.user: null` for an unknown login, so the parse
            # raises InvalidJsonShapeError and post_gql_request_single rethrows
            # it as RetryError. Reporting that as an error puts "Internal
            # Server Error" in front of anyone who fumbles a username.
            #
            # Matched structurally on the parse path rather than on message
            # text so a real outage still surfaces as an error: only a
            # null/absent `data.user` means the user does not exist. Anything
            # else (network reset, 5xx, an auth failure) propagates to
            # handle(), which keeps its AUTH/GQL classification.
            if not _is_missing_user_error(exc):
                raise
            return {"username": username, "channelId": "", "exists": False}
        channel_id = getattr(response, "id", "") or ""
        return {"username": username, "channelId": channel_id,
                "exists": bool(channel_id)}

    def _fetch_all(self, items, query: PersistedQuery, parser, single) -> dict:
        """One answer per item, as few requests as Twitch will take.

        `query` is one of the miner's operations, whose prepare() takes
        the item, `parser` names the miner's parser for one answer, and
        `single` names the GQL method that asks about one item.

        Twitch answers a batch as a whole, and one unparseable answer fails
        it, so a refused chunk is asked again item by item: one bad channel
        must not cost the rest. A failed item's value is the exception. An
        auth failure is about the session and always propagates, so
        handle() can report it as AUTH.
        """
        gql = self.session.gql
        out: dict = {}
        for start in range(0, len(items), _BATCH_SIZE):
            chunk = items[start:start + _BATCH_SIZE]
            try:
                answers = gql.post_gql_request_batch(
                    [query.prepare(item) for item in chunk],
                    getattr(gql.parser, parser),
                )
                if len(answers) != len(chunk):
                    raise ValueError("batch answered a different number of requests")
                out.update(zip(chunk, answers))
            except Exception as exc:
                if _is_auth_error(exc):
                    raise
                for item in chunk:
                    try:
                        out[item] = getattr(gql, single)(item)
                    except Exception as failure:
                        if _is_auth_error(failure):
                            raise
                        out[item] = failure
        return out

    def _campaign_progress(self, channel_ids: list) -> dict:
        """DropChannelCampaignsProgress per channel id; see _fetch_all."""
        return self._fetch_all(
            channel_ids,
            operations.drop_channel_campaigns_progress,
            "parse_drop_channel_campaigns_progress",
            "drop_channel_campaigns_progress",
        )

    def _state(self, usernames: list[str]) -> list[dict]:
        contexts = self._fetch_all(
            usernames,
            operations.channel_points_context,
            "parse_channel_points_context_response",
            "get_channel_points_context",
        )
        channel_ids = list({
            context.community.channel.id
            for context in contexts.values()
            if not isinstance(context, Exception)
            and getattr(context, "community", None) is not None
        })
        streams = self._fetch_all(
            channel_ids,
            operations.with_is_stream_live,
            "parse_with_is_stream_live_query",
            "with_is_stream_live_query",
        )
        return [self._row(u, contexts[u], streams) for u in usernames]

    def _profiles(self, usernames: list[str]) -> dict:
        """Avatar, category, stream title and viewer count per login.

        All four come off ONE GQL call. This started as an avatar-only
        lookup, but the response it was already making carries the
        broadcast settings and the running stream too, so the category
        and viewer count cost nothing beyond what the avatar refresh
        already spent.

        Shaped like _state's loop for the same reason: one unreachable
        channel must not cost the whole batch, but an auth failure is
        about the session rather than the channel and has to reach
        handle() so it can be reported as AUTH. Degrading that to a null
        avatar would leave a signed-out user staring at monograms with no
        prompt to sign in again.
        """
        answers = self._fetch_all(
            usernames,
            operations.video_player_stream_info_overlay_channel,
            "parse_video_player_stream_info_overlay_channel_data",
            "video_player_stream_info_overlay_channel",
        )
        return {
            username: (
                _EMPTY_PROFILE.copy()
                if isinstance(answer, Exception)
                else _profile(answer.user)
            )
            for username, answer in answers.items()
        }

    def _drops(self, streamers: dict, allow_unlinked: set) -> dict:
        """The next unclaimed drop per channel, or None where there is none.

        DropChannelCampaignsProgress is the one query that answers this,
        and the one the miner itself syncs a stream's campaigns from: every
        campaign the channel runs, with this account's progress, started
        or not. The neighbouring queries each see only part of that. The
        Inventory holds campaigns already started, and
        DropsHighlightService_AvailableDrops only those Twitch highlights,
        which can leave out a campaign the miner is progressing right now.

        `streamers` maps login -> channel id, since the query is keyed by
        channel id while everything the caller holds is keyed by login.
        `allow_unlinked` holds the logins whose claim_drops mode is ALL.
        """
        answers = self._campaign_progress(list(set(streamers.values())))
        out = {}
        for login, channel_id in streamers.items():
            answer = answers[channel_id]
            # One unreachable channel must not cost the whole batch -- the
            # same contract as _state and _profiles.
            out[login] = None if isinstance(answer, Exception) else _next_drop(
                answer.campaigns or [], login in allow_unlinked
            )
        return out

    def _channel_campaigns(self, channel_ids: list) -> dict:
        """The drop campaign ids each channel runs, by channel id.

        Twitch's directory filter says only that a channel has drops for
        its game; this says which campaign, so a pool is not filled with
        channels running another campaign of the same game.

        DropChannelCampaignsProgress for the reason given on _drops: a
        channel left out of the highlight query's answer may still run
        the campaign, and a checked channel that lacks it is dropped from
        the pool.

        None for a channel whose lookup failed: unknown, not "runs
        nothing", so one bad channel neither costs the batch nor reads as
        proof against it. An auth failure still propagates.
        """
        return {
            channel_id: (
                None if isinstance(answer, Exception)
                else [campaign.id for campaign in answer.campaigns or []]
            )
            for channel_id, answer in self._campaign_progress(channel_ids).items()
        }

    def _inventory(self, inventory) -> dict:
        """Global drop progress, keyed campaign id -> drop id.

        One call, covering every campaign we have started across all
        channels -- which is why the Drops page needs no per-channel
        query to show progress.

        A campaign absent from here is NOT necessarily one never started:
        the underlying field is `dropCampaignsInProgress`, and a campaign
        whose drops are all claimed leaves it entirely. Absence alone
        cannot tell a finished campaign from an untouched one, which is
        why _earned() is fetched beside it.

        Absence is only meaningful at all when the call SUCCEEDED: a
        failure makes everything absent, so the caller distinguishes the
        two with `available` rather than inferring from an empty map
        (see inventory.ts).

        Carries `preconditionsMet` beside the progress: it is the only
        authoritative signal for a drop gated behind a subscription, and
        it exists ONLY here -- the campaign catalogue's source never
        marks such a drop (see campaignSource.ts).
        """
        out: dict = {}
        for campaign in getattr(inventory, "campaigns", None) or []:
            drops: dict = {}
            for drop in getattr(campaign, "time_based_drops", None) or []:
                edge = getattr(drop, "self_edge", None)
                drop_id = getattr(drop, "id", None)
                if edge is None or drop_id is None:
                    continue
                drops[drop_id] = {
                    "minutes": getattr(edge, "current_minutes_watched", 0) or 0,
                    "claimed": bool(getattr(edge, "is_claimed", False)),
                    # Set once Twitch mints an instance: the drop is
                    # earned and sitting there to be collected.
                    "instanceId": getattr(edge, "drop_instance_id", None),
                    # Twitch's own verdict on whether this drop's gate is
                    # open: false on one blocked behind a subscription or
                    # a gift sub, which no amount of watching satisfies.
                    # The catalogue cannot see this -- the public tracker
                    # leaves requiresSub false on every drop it lists --
                    # so without forwarding it the backend has no
                    # authoritative way to tell a gated drop from a
                    # merely unstarted one.
                    #
                    # Defaults to None, NOT False: the attribute is
                    # absent on an older vendored parser, and reporting
                    # "gate shut" for every drop would mark a whole
                    # inventory unobtainable. dropState.ts treats only a
                    # strict false as blocking.
                    "preconditionsMet": getattr(
                        edge, "has_preconditions_met", None),
                }
            campaign_id = getattr(campaign, "id", None)
            if campaign_id is not None:
                out[campaign_id] = drops
        return out

    def _links(self, inventory, channel_ids: list) -> dict:
        """Whether each campaign's game account is linked, by campaign id.

        {"linked": bool, "required": bool, "url": str | None}. Upstream's
        default drops mode (LINKED) skips a campaign whose link is
        `required` and missing, so it makes no progress however long its
        channel is watched; see _link_required. The miner claims only where
        `linked`.

        The inventory says so for every campaign in progress. A campaign
        never started is not in it -- and an unlinked campaign is exactly
        the one that never starts -- so `channel_ids` are asked as well,
        through the per-channel query upstream itself reads unstarted
        campaigns from. That query reports it per reward; a campaign counts
        as linked when any reward is, which is upstream's own rule
        (Campaign.from_gql_stream). The inventory wins where both answer.

        A failed channel is skipped: unknown is not "unlinked". An auth
        failure still propagates.
        """
        out: dict = {}
        for response in self._campaign_progress(channel_ids).values():
            if isinstance(response, Exception):
                continue
            for campaign in getattr(response, "campaigns", None) or []:
                rewards = [
                    r for g in campaign.reward_groups for r in g.rewards
                ]
                urls = [r.account_link_url for r in rewards if r.account_link_url]
                linked = any(r.is_account_connected for r in rewards)
                url = urls[0] if urls else None
                out[campaign.id] = {
                    "linked": linked,
                    "required": _link_required(linked, url),
                    "url": url,
                }
        for campaign in getattr(inventory, "campaigns", None) or []:
            campaign_id = getattr(campaign, "id", None)
            linked = getattr(campaign, "is_account_connected", None)
            if campaign_id is None or linked is None:
                continue
            url = getattr(campaign, "account_link_url", None)
            out[campaign_id] = {
                "linked": bool(linked),
                "required": _link_required(bool(linked), url),
                "url": url,
            }
        return out

    def _earned(self) -> list[dict] | None:
        """Every claimed reward, or None when the query failed.

        The other half of the Inventory response, and the only thing that
        still knows about a campaign finished and gone from
        `dropCampaignsInProgress`, and the only proof a claim happened: the
        miner announces one before attempting it. Rewards carry reward and
        item ids rather than drop ids, which is why the Drops page matches
        them by name (see dropState.ts).

        Raw rather than through the vendored parser, which keeps only the
        in-progress campaigns; _directory does the same for the same
        reason. One request, so the extra half costs no extra round trip.

        None rather than raising: progress is the half the page is mostly
        read for, and losing it because this half broke turns a partial
        answer into none. The caller keeps the rewards it already holds,
        while an auth failure still propagates, since that is about the
        session rather than about this query.
        """
        try:
            # The flag is explicit: helpers/vendor.py turns it off by
            # default for the miner's own inventory sync.
            return self.session.gql.post_gql_request_single(
                operations.inventory.prepare(fetch_reward_campaigns=True),
                _claimed_rewards,
            )
        except Exception as exc:
            if _is_auth_error(exc):
                raise
            return None

    def _directory(self, slug: str, limit: int) -> list:
        """Live channels streaming a game with drops enabled, by viewers.

        Raises rather than returning [] on failure. An empty list is the
        claim that nobody is streaming this game, and a query that did
        not complete is in no position to make it -- the caller turns the
        raise into a degraded resolution that keeps its existing pool.
        """
        def parse(payload):
            data = (payload or {}).get("data") or {}
            game_node = data.get("game")
            if game_node is None:
                return None
            streams = game_node.get("streams") or {}
            return streams.get("edges") or []

        edges = self.session.gql.post_gql_request_single(
            _DIRECTORY.prepare(slug, limit), parse
        )
        # No game at all: a rejected query, such as a rotated hash, or an
        # unknown slug. A game nobody is streaming still answers with one.
        if edges is None:
            raise ValueError(f"Twitch returned no game for slug {slug!r}")
        channels = [_directory_channel(e) for e in edges]
        return [c for c in channels if c is not None]

    def _row(self, username: str, context, streams: dict) -> dict:
        """One streamer's state, from its context and the live lookups."""
        if isinstance(context, Exception):
            return {"username": username, "points": None, "isOnline": None,
                    "error": str(context)}
        community = getattr(context, "community", None)
        if community is None:
            return {"username": username, "channelId": None, "displayName": None,
                    "points": None, "isOnline": None, "pointsEnabled": None,
                    "streamId": None, "streamStartedAt": None,
                    "multiplier": None, "claimPending": False, "goal": None}
        channel = community.channel
        live = streams[channel.id]
        if isinstance(live, Exception):
            return {"username": username, "points": None, "isOnline": None,
                    "error": str(live)}
        stream = live.user.stream
        points = channel.edge.community_points
        return {
            "username": username,
            "channelId": channel.id,
            "displayName": community.display_name,
            "points": channel.edge.community_points.balance,
            "isOnline": stream is not None,
            "pointsEnabled": channel.community_points_settings.is_enabled,
            # Twitch's own stream identity and start time. This query
            # already returned both and we reduced the whole response to a
            # boolean; the start time is authoritative in a way an
            # observed transition is not, since it is right the first time
            # we look at a stream already in progress.
            #
            # created_at arrives as a timezone-aware datetime (upstream
            # parses the Z-suffixed UTC string with expect_iso_8601), so
            # .timestamp() is unambiguous. It is converted here rather
            # than passed through because datetime is not JSON
            # serialisable and would raise in serve()'s json.dumps.
            "streamId": stream.id if stream is not None else None,
            "streamStartedAt": (
                int(stream.created_at.timestamp() * 1000)
                if stream is not None
                else None
            ),
            # All three ride the response this method already fetched --
            # no extra GQL call. Every one is read with getattr so a miner
            # build whose parser predates the field degrades to a card
            # without the badge instead of failing the whole state poll.
            "multiplier": _multiplier(points),
            "claimPending": getattr(points, "available_claim", None) is not None,
            "goal": _goal(channel.community_points_settings),
        }


def serve(handler: Handler, stdin=sys.stdin, stdout=sys.stdout) -> None:
    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            response = {"id": None, "ok": False, "error": f"bad json: {exc}",
                        "code": "BAD_REQUEST"}
        else:
            response = handler.handle(req)
        stdout.write(json.dumps(response) + "\n")
        stdout.flush()


def main() -> None:
    # Imported here rather than at module scope so that importing this
    # module (the unit tests do) does not build a Twitch client session.
    from helpers._session import build_session

    session = build_session(os.environ["TWITCH_USERNAME"],
                            os.environ.get("COOKIES_DIR", "cookies"))
    serve(Handler(session))


if __name__ == "__main__":
    main()
