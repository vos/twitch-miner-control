"""Asserts the upstream miner API surface we depend on still exists.

A failure here means `vendor/miner` changed something we import or call --
not that our code is wrong. Find the upstream commit that moved it, then
adapt the adapters in `python/` (run.py, miner_config.py, helpers/) to the
new surface. The assertions below name every attribute we rely on, so the
failing one tells you exactly what moved.
"""
import datetime
import inspect
import os
import pathlib
import subprocess
import sys

from TwitchChannelPointsMiner import TwitchChannelPointsMiner
from TwitchChannelPointsMiner.TwitchChannelPointsMiner import Factories
from TwitchChannelPointsMiner.classes import StreamerSelector as selectors
from TwitchChannelPointsMiner.classes.Chat import ChatPresence
from TwitchChannelPointsMiner.classes.Twitch import Twitch
from TwitchChannelPointsMiner.classes.ClientSession import (
    ClientSession,
    client_session_factory,
)
from TwitchChannelPointsMiner.classes.Settings import Settings
from TwitchChannelPointsMiner.classes.StreamerSelector import (
    StreamerSelector,
    StreamerSelectorFactory,
)
from TwitchChannelPointsMiner.classes.Translator import Translator
from TwitchChannelPointsMiner.classes.TwitchLogin import TwitchLogin
from TwitchChannelPointsMiner.classes.entities.Streamer import (
    DropsMode,
    HLSSettings,
    Streamer,
    StreamerSettings,
)
from TwitchChannelPointsMiner.classes.events import Event
from TwitchChannelPointsMiner.classes.events.Events import Events
from TwitchChannelPointsMiner.classes.events.Handler import EventHandler
from TwitchChannelPointsMiner.logger import LoggerSettings
from TwitchChannelPointsMiner.classes.gql.Errors import GQLError, RetryError
from TwitchChannelPointsMiner.classes.gql import Integration
from TwitchChannelPointsMiner.classes.gql.Integration import GQL, GQLFactory
from TwitchChannelPointsMiner.classes.gql.data.Parser import Parser
from TwitchChannelPointsMiner.classes.gql.data.request.Query import (
    GQLQuery,
    Inventory,
    operations,
)
from TwitchChannelPointsMiner.constants import CLIENT_ID, CLIENT_VERSION

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]


def params(fn):
    return list(inspect.signature(fn).parameters)


def test_event_handler_surface():
    """helpers/doorbell.py is an EventHandler, built by an
    EventHandlerFactory that the constructor calls with these four."""
    assert params(EventHandler.handles) == ["self"]
    assert params(EventHandler.handle) == ["self", "event"]
    assert params(EventHandler.shutdown) == ["self"]
    assert "handlers" in params(TwitchChannelPointsMiner.__init__)
    source = inspect.getsource(TwitchChannelPointsMiner.__init__)
    assert "isinstance(handler, EventHandlerFactory)" in source


def test_event_fields_the_doorbell_reads():
    """Every field the doorbell sends instead of parsing display text."""
    fields = lambda cls: set(cls.__dataclass_fields__)
    assert {"type", "timestamp"} <= fields(Event.Event)
    assert "streamer" in fields(Event.ChannelEvent)
    assert {"amount", "balance", "reason"} <= fields(Event.GainPoints)
    assert issubclass(Event.GainForWatch, Event.GainPoints)
    assert {"adding", "dropping"} <= fields(Event.ChangingWatchSlots)


def test_miner_takes_a_translator_and_a_selector_factory():
    """run.py passes both; see helpers/vendor.py for why the translator
    cannot be left to its default."""
    assert "translator" in params(LoggerSettings.__init__)
    assert params(Translator.__init__)[:2] == ["self", "locales_directory"]
    assert "factories" in params(TwitchChannelPointsMiner.__init__)
    assert "streamer_selector" in params(Factories.__init__)
    assert params(StreamerSelectorFactory.create) == ["self", "priority"]
    assert params(StreamerSelector.select) == [
        "self", "campaigns", "streamers", "max_amount",
    ]


def test_selector_builders_we_map_priorities_onto():
    """miner_config.PRIORITY_SELECTORS calls each with no arguments, and
    drops() with an explicit sort."""
    for name in ("order", "watch_streak", "drops", "subscribed", "points_ascending",
                 "points_descending", "watch_session", "weekly_rewards"):
        assert params(getattr(selectors, name)) == ["sorting"]
    assert selectors.sort_campaign_ending_soonest
    assert selectors.sort_drop_progress_descending


def test_operations_we_batch():
    """state.py batches these, preparing each from the one item it asks
    about, and falls back to the single call of the same name."""
    for operation, name, parser, single in (
        (operations.channel_points_context, "ChannelPointsContext",
         "parse_channel_points_context_response", "get_channel_points_context"),
        (operations.with_is_stream_live, "WithIsStreamLiveQuery",
         "parse_with_is_stream_live_query", "with_is_stream_live_query"),
        (operations.drop_channel_campaigns_progress, "DropChannelCampaignsProgress",
         "parse_drop_channel_campaigns_progress", "drop_channel_campaigns_progress"),
        (operations.video_player_stream_info_overlay_channel,
         "VideoPlayerStreamInfoOverlayChannel",
         "parse_video_player_stream_info_overlay_channel_data",
         "video_player_stream_info_overlay_channel"),
    ):
        assert operation.name == name
        assert len(params(operation.prepare)) == 1, name
        assert callable(getattr(Parser, parser))
        assert len(params(getattr(GQL, single))) == 2, single
    assert params(GQL.post_gql_request_batch) == ["self", "queries", "parser"]


def test_our_own_queries_are_built_like_the_miners():
    """state.py's directory query subclasses PersistedQuery, so the GQL
    layer sends and logs it like any of its own."""
    from helpers.state import DirectoryPageGame

    query = DirectoryPageGame().prepare("some-game", 30)
    assert isinstance(query, GQLQuery)
    assert query.data["operationName"] == query.name == "DirectoryPage_Game"
    assert query.data["variables"]["slug"] == "some-game"


def test_processes_ask_for_the_inventory_without_earned_rewards():
    """import_miner() turns this off; the miner reads only campaigns in
    progress, and a timeout on the rewards fails its whole parse. The miner
    prepares the query with no arguments, so changing the default is enough."""
    assert "operations.inventory.prepare()" in inspect.getsource(GQL)
    assert operations.inventory.prepare().data["variables"] == {
        "fetchRewardCampaigns": False,
    }


def test_our_inventory_query_is_the_miners_with_rewards_on():
    """state.py asks the miner's own Inventory operation for the rewards."""
    assert params(Inventory.prepare) == ["self", "fetch_reward_campaigns"]
    query = operations.inventory.prepare(fetch_reward_campaigns=True)
    assert query.data["variables"] == {"fetchRewardCampaigns": True}


def test_the_account_link_rule_state_py_reuses():
    """helpers/state.py's _link_required calls Campaign.requires_account_link
    on a namespace holding only the two attributes it reads, and reports
    the answer as whether the miner holds a campaign back."""
    from types import SimpleNamespace

    from TwitchChannelPointsMiner.classes.entities.Campaign import Campaign

    def required(connected, url):
        return Campaign.requires_account_link(
            SimpleNamespace(is_account_connected=connected, account_link_url=url)
        )

    assert required(False, "https://example.com/link") is True
    assert required(False, None) is False
    assert required(False, "") is False
    assert required(False, "https://www.twitch.tv/drops") is False
    assert required(True, "https://example.com/link") is False
    assert "requires_account_link" in inspect.getsource(Campaign.progressable)


def test_the_miner_claims_only_on_a_connected_account():
    """The `linked` the helper reports is the miner's claim gate."""
    from TwitchChannelPointsMiner.classes.systems.Drops import DropsSystem

    assert "campaign.is_account_connected" in inspect.getsource(DropsSystem.claim_all_drops)


def test_inventory_parser_needs_only_the_campaigns_in_progress():
    source = inspect.getsource(Parser.parse_inventory_response)
    assert "dropCampaignsInProgress" in source
    assert "earnedDropRewards" not in source


def test_miner_takes_defaults_and_a_blacklist():
    assert "streamer_settings" in params(TwitchChannelPointsMiner.__init__)
    assert "blacklist" in params(TwitchChannelPointsMiner.mine)


def test_miner_takes_the_mention_option():
    assert "disable_at_in_nickname" in params(TwitchChannelPointsMiner.__init__)


def test_error_events_name_their_source():
    assert "context" in Event.Error.__dataclass_fields__


def test_drop_and_playback_settings_we_map():
    """miner_config.py writes DropsMode members by name and the three
    HLS playback modes."""
    assert {m.name for m in DropsMode} == {"NONE", "LINKED", "ALL"}
    assert StreamerSettings(claim_drops=True).claim_drops == DropsMode.LINKED
    assert params(HLSSettings.__init__) == [
        "self", "refresh_before", "watch_all_segments",
    ]
    source = inspect.getsource(Streamer.watch_all_segments)
    for mode in ('"disable"', '"enable"', '"drops"'):
        assert mode in source
    assert params(Streamer.any_campaign_has_progressable_drop) == ["self", "campaigns"]


def test_weekly_rewards_basic_configuration_field_names():
    """example.py documents max_concurrent_watch/max_seconds_clips/
    max_seconds_vods/loop_interval_seconds, none of which exist on the
    dataclass -- passing them raises TypeError. Pin the real names so an
    upstream rename fails here by name instead of at miner startup."""
    from TwitchChannelPointsMiner.classes.ClipVodWatcher import BasicConfiguration
    assert set(BasicConfiguration.__dataclass_fields__) == {
        "max_concurrent", "max_clip_watch_seconds", "max_vod_watch_seconds",
        "interval_seconds", "max_failures_per_streamer", "failure_cooldown_seconds",
    }


def test_account_link_fields_we_read():
    """helpers/state.py _links reads these off the inventory and the
    per-channel campaigns query."""
    from TwitchChannelPointsMiner.classes.gql.Integration import GQL
    from TwitchChannelPointsMiner.classes.gql.data.response import Drops
    assert params(GQL.drop_channel_campaigns_progress) == ["self", "channel_id"]
    assert {"is_account_connected", "account_link_url"} <= set(
        params(Drops.DropCampaignInProgress.__init__))
    assert {"id", "reward_groups"} <= set(Drops.DropsCampaign.__dataclass_fields__)
    assert "rewards" in Drops.DropsRewardGroup.__dataclass_fields__
    assert {"is_account_connected", "account_link_url"} <= set(
        Drops.DropsReward.__dataclass_fields__)
    assert "campaigns" in Drops.DropChannelCampaignsProgressResponse.__dataclass_fields__


def test_watch_streak_recovery_takes_the_same_configuration():
    """run.py builds both options from one dataclass, and the Settings
    page offers the same fields for each."""
    from TwitchChannelPointsMiner.classes import WatchStreakRecovery
    from TwitchChannelPointsMiner.classes.ClipVodWatcher import BasicConfiguration
    assert WatchStreakRecovery.BasicConfiguration is BasicConfiguration
    assert "watch_streak_recovery" in params(TwitchChannelPointsMiner.__init__)


def test_events_we_rely_on_exist():
    """The backend reads these by name: history queries, the recap, and
    the notification map in notify/sources/doorbell.ts."""
    for name in [
        "STREAMER_ONLINE",
        "STREAMER_OFFLINE",
        "GAIN_FOR_WATCH",
        "GAIN_FOR_CLAIM",
        "GAIN_FOR_RAID",
        "GAIN_FOR_WATCH_STREAK",
        "BONUS_CLAIM",
        "JOIN_RAID",
        "DROP_CLAIM",
        "PREDICTION_WIN",
        "PREDICTION_LOSE",
        "CHAT_MENTION",
        "GIFT_SUB_RECEIVED",
        "CHANGING_WATCH_SLOTS",
        # state/service.ts settles these without asking Twitch.
        "WATCH_STREAK_PROGRESS",
        "WATCH_STREAK_MISSING",
        "WATCH_STREAK_RECOVERY",
        "WATCH_STREAK_MILESTONE_PROGRESS",
    ]:
        assert Events.has_name(name), name


def test_twitch_login_surface():
    assert params(TwitchLogin.__init__) == [
        "self", "client_id", "device_id", "username", "user_agent", "password",
    ]
    assert params(TwitchLogin.save_cookies) == ["self", "cookies_file"]
    assert params(TwitchLogin.load_cookies) == ["self", "cookies_file"]
    assert params(TwitchLogin.check_login) == ["self"]
    assert params(TwitchLogin.set_token) == ["self", "new_token"]


def test_client_session_and_gql_construction():
    assert "login" in params(ClientSession.__init__)
    assert "session" in params(ClientSession.__init__)
    assert params(client_session_factory) == ["username", "password", "config"]
    assert params(GQLFactory.create) == [
        "self", "client_session", "strategy", "request_timeout",
    ]
    assert params(GQL.get_channel_points_context) == ["self", "username"]
    assert params(GQL.with_is_stream_live_query) == ["self", "channel_id"]
    assert params(GQL.get_id_from_login) == ["self", "streamer_username"]
    assert params(GQL.channel_follows) == ["self", "limit", "order"]
    assert params(GQL.gift_subs) == ["self", "limit"]
    assert params(GQL.post_gql_request_single) == ["self", "prepared_query", "parse"]
    assert params(GQL.post_gql_request_batch) == ["self", "queries", "parser"]


def test_streamer_settings_fields_we_expose():
    exposed = {
        "make_predictions", "follow_raid", "claim_drops", "claim_moments",
        "watch_streak", "community_goals", "weekly_rewards", "points_limit",
        "chat",
    }
    assert exposed.issubset(set(StreamerSettings.__slots__))
    assert exposed.issubset(set(params(StreamerSettings.__init__)))
    assert params(Streamer.__init__)[1] == "username"
    assert "settings" in params(Streamer.__init__)
    assert {"ALWAYS", "NEVER", "ONLINE", "OFFLINE"}.issubset(
        {m.name for m in ChatPresence}
    )


def test_constants_used_by_the_session_bootstrap():
    assert isinstance(CLIENT_ID, str) and CLIENT_ID
    assert isinstance(CLIENT_VERSION, str) and CLIENT_VERSION


def test_gql_error_surface_used_by_auth_detection():
    """helpers/state.py's _is_auth_error walks RetryError.errors (a
    list[AttemptStrategy.ExceptionContext], each with an `.exception`
    attribute) looking for a wrapped HTTPError/401. Pin the surface it
    depends on beyond the four named GQL methods."""
    assert issubclass(RetryError, GQLError)
    assert "errors" in params(RetryError.__init__)


def test_settings_logger_is_not_populated_by_merely_importing_the_miner():
    """Pins the trap that produced "Internal Server Error" on every lookup.

    `Settings` is a __slots__ class used as a bare namespace. Upstream's only
    writer of `Settings.logger` is TwitchChannelPointsMiner.__init__, which
    the read-only helpers never run -- and an unset slot read off the class
    silently yields a member_descriptor instead of raising, so the failure
    surfaces far away as `'member_descriptor' object has no attribute
    'anonymiser'`. helpers/_session.py must therefore set it explicitly.

    If this ever starts failing, upstream began populating Settings.logger on
    import and `_configure_settings` may be reconsidered.
    """
    proc = subprocess.run(
        [sys.executable, "-c",
         "from TwitchChannelPointsMiner.classes.Settings import Settings;"
         "print(type(Settings.__dict__['logger']).__name__)"],
        capture_output=True, text=True,
        env={**os.environ, "PYTHONPATH": str(REPO_ROOT / "vendor" / "miner")},
        # Importing any submodule runs the package __init__, which needs
        # ./locales; see helpers/vendor.py.
        cwd=REPO_ROOT / "vendor" / "miner",
    )
    assert proc.returncode == 0, proc.stderr
    assert proc.stdout.strip() == "member_descriptor"
    assert "logger" in Settings.__slots__


def test_gql_redaction_depends_on_settings_logger():
    """The specific upstream coupling the fix exists to satisfy: preparing a
    query and posting it both read `Settings.logger.anonymiser`. Pinned as
    source text because the post happens inside a private method that
    cannot be called without a live session."""
    from TwitchChannelPointsMiner.classes.gql.data.request import Query

    assert "Settings.logger.anonymiser" in inspect.getsource(Query)
    assert "Settings.logger.anonymiser" in inspect.getsource(Integration)


def test_get_id_from_login_cannot_report_a_missing_user_as_an_empty_id():
    """`GQL.get_id_from_login`'s docstring promises "an empty string if the
    user doesn't exist", but its parser runs expect_dict over `data.user`,
    and Twitch answers `data.user: null` for an unknown login -- so a missing
    user always arrives as a raised error, never an empty id. helpers/state.py
    translates that into `exists: False`.

    If this fails, upstream fixed the parser to honour its docstring and
    `_is_missing_user_error` can be revisited.
    """
    source = inspect.getsource(Parser.parse_get_id_from_login_response)
    assert 'parse_expected_value(data, "user", expect_dict)' in source


def test_miner_constructor_still_rejects_a_missing_password():
    """Pins why run.py passes a placeholder `password`.

    TwitchChannelPointsMiner.__init__ rejects a falsy password with
    sys.exit(0) before Twitch.login() -- and therefore before the cookie
    branch this app relies on -- is ever reached. run.py works around that
    with COOKIE_AUTH_PLACEHOLDER.

    Pinned as source text because triggering the check for real would
    sys.exit the test process. If this fails, upstream reworked the
    credential validation and the placeholder may no longer be needed.
    """
    source = inspect.getsource(TwitchChannelPointsMiner.__init__)
    assert 'startup_error = "No password"' in source
    assert "sys.exit(0)" in source


def test_password_is_not_used_for_authentication():
    """The placeholder in run.py is safe only because `password` never
    authenticates anything: it reaches TwitchLogin.password, whose sole
    consumer is the Selenium `login_flow_backup`, and upstream's only call
    site passes no password at all.

    If this fails, `password` gained a real consumer and run.py's
    placeholder must be re-examined rather than left in place.
    """
    source = inspect.getsource(TwitchLogin)
    assert "self.login_flow_backup()" in source
    assert params(TwitchLogin.login_flow) == ["self"]


def test_login_prefers_saved_cookies_over_any_login_flow():
    """The branch that makes cookie-based auth work: when
    `<cwd>/cookies/<username>.pkl` exists, Twitch.login() loads it and never
    runs a login flow. This is the path every signed-in install takes."""
    source = inspect.getsource(Twitch.login)
    assert "os.path.isfile(self.cookies_file)" in source
    assert "load_cookies" in source


def test_stream_response_exposes_id_and_created_at():
    """helpers/state.py:_one() reads both off the live query's response.

    If this fails after bumping vendor/miner, the response shape changed
    and the streamer cards' uptime figures are affected. created_at must
    stay a parsed datetime, not a raw string: state.py converts it with
    .timestamp(), which a str does not have.
    """
    from TwitchChannelPointsMiner.classes.gql.data.response.WithIsStreamLiveQuery import (
        Stream,
    )

    assert params(Stream.__init__) == ["self", "_id", "created_at"]
    stream = Stream(_id="s1", created_at=datetime.datetime.now(datetime.timezone.utc))
    assert isinstance(stream.created_at, datetime.datetime)
